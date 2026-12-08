# AlgoBloom AI Pedagogical Service (`services/ai-service`)

Owner: **Long** (AI Pedagogical Service)

## Architectural Role
- **Internal-Only Service:** Not exposed to the public internet or Frontend SPA. Only `services/gateway` calls this service over the internal Docker network.
- **Authentication:** Every `/internal/ai/*` request MUST include `X-Internal-API-Key: <INTERNAL_API_KEY>`. Missing or invalid keys MUST return `401 Unauthorized` without calling the model provider. `GET /health` is an unauthenticated liveness probe that exposes no configuration or secrets, so Docker healthchecks do not need the key.
- **Model:** set by `GEMINI_MODEL` (default `gemini-3.8-flash`, listed as stable in the Gemini docs on 2026-11-30). With `MOCK_AI=false` the service calls Gemini `generateContent` over REST with `responseJsonSchema` structured output; the key travels only in the `x-goog-api-key` header. First live calls on 2026-11-30: the key and structured output work (`gemini-2.5-flash`, `gemini-3.5-flash-lite`); `gemini-3.8-flash` answered 403/429/503 on the Free Tier, so the 3.8 runs use OpenRouter. Recorded runs: [`evaluation/results/`](evaluation/results/README.md).
- **Second provider:** `LLM_PROVIDER=openrouter` with `OPENROUTER_API_KEY` sends the same prompts and schema to `OPENROUTER_MODEL` (default `google/gemini-3.8-flash`) through OpenRouter's paid route (`app/llm_client/openrouter.py`): Bearer key header, `response_format: json_schema`, and only upstreams that honour the schema and do not store prompts (`provider.require_parameters`, `data_collection: deny`).
- **Resilience:**
  - Exponential backoff with jitter on upstream `429`, transient `5xx` and connection errors.
  - Deterministic `MOCK_AI=true` mode returning valid, realistic fixtures for local development and CI without consuming Gemini quota.
- **Stack decision (merged in PR #23):** Use **Python FastAPI** without altering the HTTP contract below. Dependency versions and the model-provider adapter are finalized and tested in the T13 implementation (issue #11, PR #24). See the decision record linked below.

## Internal HTTP Contract

Full contract: [`openapi.yaml`](openapi.yaml) (OpenAPI 3.1, `$ref`s the JSON Schemas in `schemas/`). Mock it from the
repo root with `npx @stoplight/prism-cli@5 mock services/ai-service/openapi.yaml -p 4011` → http://localhost:4011.
(Adding it to `docker-compose.mock.yml` is up to Nam; a ready-to-paste snippet is proposed to him in a comment.)
Response examples there are labelled mock fixtures (`model_version: mock-fixture-v1`).

### 1. `POST /internal/ai/generate-problem`
- **Headers:** `Content-Type: application/json`, `X-Internal-API-Key: <secret>`
- **Request Schema:** `schemas/generate-problem.request.schema.json`
- **Response Schema (`200 OK`):** `schemas/generate-problem.response.schema.json`
  - Returns structured problem statement, `sample_cases`, 4-tier `subtask_tiers` ($N = 10^2, 10^3, 10^4, 10^5$), Python `generator_code`, and optimal C++ `reference_solution_cpp`.

### 2. `POST /internal/ai/analyze-complexity`
- **Headers:** `Content-Type: application/json`, `X-Internal-API-Key: <secret>`
- **Request Schema:** `schemas/analyze-complexity.request.schema.json`
- **Response Schema (`200 OK`):** `schemas/analyze-complexity.response.schema.json`
  - Combines student `source_code` + empirical `subtask_timings[]` + `target_complexity` to diagnose `detected_complexity`, explain the TLE cliff (`bottleneck_summary`), and provide a non-spoiler `socratic_hint` + `guiding_questions[]`.

### 3. `GET /health`
- No API key. Returns `200 OK` `{ "status": "ok", "service": "algobloom-ai-service", "mock_ai": true|false }`.

## Errors, retry and deadlines (implemented in #11; codes and Gateway mapping still pending confirmation with Khánh)
All errors use the same envelope as the public Gateway `ErrorResponse`, plus `retryable`:
`{ "error": { "code", "message", "details": [], "request_id", "retryable" } }`.

| AI code | HTTP | When | Suggested Gateway handling |
|---|---|---|---|
| `UNAUTHORIZED` | 401 | Missing/wrong internal key | Misconfiguration → public `500 INTERNAL_ERROR`, alert; never retry |
| `VALIDATION_ERROR` | 422 | Body fails request schema | Gateway/contract bug → public `500 INTERNAL_ERROR`; never retry |
| `PAYLOAD_TOO_LARGE` | 413 | Raw body over `MAX_BODY_BYTES` (default 512 KiB) | Gateway should cap student input first (e.g. public `422`); if it still happens → public `500`; never retry |
| `UNSATISFIABLE_REQUEST` | 422 | Model refuses (`{"unsatisfiable": {"field", "reason"}}`) because tags/difficulty/limits cannot be honoured without changing them | Generate job `FAILED` with this `error_code` |
| `INVALID_MODEL_OUTPUT` | 502 | Not JSON, fails response schema or business rules; or the provider blocked, truncated (`MAX_TOKENS`/`SAFETY`) or returned an empty answer (detail field `model_output`); or the analyze hint contains code or names a solution technique (`app/agents/guards.py`); response fields are length-capped in the schemas | Generate job `FAILED`; analyze → public `500`. Do not auto-retry analyze (a student's code can steer the model into it repeatedly) and keep these 502s out of any circuit breaker |
| `UPSTREAM_RATE_LIMITED` | 503 + `Retry-After` | Provider 429 persisted after retries | Analyze → public `429 RATE_LIMITED` with `retry_after_seconds`; generate job `FAILED` |
| `UPSTREAM_UNAVAILABLE` | 503 + `Retry-After` | Provider 503 persisted after retries | Same as above |
| `UPSTREAM_TIMEOUT` | 504 | Request deadline reached | Analyze → public `500`; generate job `FAILED` |
| `INTERNAL_ERROR` | 500 | Unexpected error, or the provider rejected the request (400/401/402/403/404: bad key, bad model ID, no credits, bad request) | Public `500 INTERNAL_ERROR`; alert, since it usually means misconfiguration |

Gateway should map any code it does not recognise by HTTP status (4xx/5xx → public `500 INTERNAL_ERROR`), so adding an AI error code is not a breaking change. The public `ErrorBody.code` enum has no 502/503/504 equivalents; adding a public `SERVICE_UNAVAILABLE` is a contract change for Gateway to decide.

**Retry semantics:**
- `MAX_RETRIES` counts retries **after** the first call: `MAX_RETRIES=3` means at most 4 provider calls.
- Delay is `BASE_BACKOFF_MS * 2^attempt` with full jitter. A valid `Retry-After` is honoured if it fits the remaining deadline; otherwise the service stops early.
- Provider `429`, transient `5xx` (`500/502/503/504`, as the provider recommends) and connection errors (incl. a 5 s connect timeout) are retried. Provider `400/401/403/404`, misconfiguration and our own auth/validation errors are never retried.
- Invalid model output is not re-asked in P0 (to save quota); it returns `502` with `retryable: true`.
- Each request has a total deadline: `ANALYZE_DEADLINE_MS` (default 45000, because `/analyze` is a synchronous public call) and `GENERATE_DEADLINE_MS` (default 300000, an async job). Gateway's HTTP client timeout must exceed these by a margin.

## Run, test and build (#11)
Requires [uv](https://docs.astral.sh/uv/); dependencies are pinned in `uv.lock` and installed into a local `.venv`, never globally.

```bash
cd services/ai-service
uv sync                                   # Python 3.12 + locked dependencies (dev included)
uv run pytest -q                          # 544 tests, offline (incl. contract tests vs openapi.yaml; one sandbox test needs Docker)
uv run pytest -q --cov                    # + line/branch coverage of app/
cp .env.example .env                      # then set INTERNAL_API_KEY (and GEMINI_API_KEY or LLM_PROVIDER=openrouter + OPENROUTER_API_KEY, with MOCK_AI=false, for live)
uv run uvicorn app.main:app --port 8001   # GET http://localhost:8001/health

docker build -t algobloom-ai-service .
docker run --rm -p 8001:8001 -e INTERNAL_API_KEY=change-me algobloom-ai-service
docker run --rm -p 8001:8001 -e INTERNAL_API_KEY=change-me -e MOCK_AI=false -e GEMINI_API_KEY=... algobloom-ai-service
```

Workers: `WEB_CONCURRENCY` (default 1, read by uvicorn) sets worker processes. One async worker
already serves many concurrent requests while they wait on the model; raise it only when CPU is
saturated. Each worker has its own Gemini HTTP client and caches, and any per-process limit added
later would multiply by N. Provider quota must be protected by Gateway (per-user limits, `ai_cache`)
and `MAX_RETRIES`, not per worker. The container validates config before uvicorn starts
(`python -m app.preflight`), so a bad config exits with code 3 instead of respawning workers.
Compose should set `stop_grace_period` above `GENERATE_DEADLINE_MS` (300 s) if in-flight generate
requests must finish on shutdown.

Load test (closed loop, N workers back to back; prints p50/p95/p99, throughput, error rate and the run conditions):

```bash
INTERNAL_API_KEY=change-me uv run python loadtest/run.py --endpoint analyze -c 10 -d 30 --warmup 5 --out result.json
```
With `MOCK_AI=true` the numbers measure the service itself, not Gemini; label live-provider runs separately.

Quality evaluation (Big-O accuracy on team-written submissions against no-model baselines, generated-problem
checks in a sandbox, two-rater hint review): see [`evaluation/README.md`](evaluation/README.md).

Code layout, kept so P1 (#16 self-revision, #17 adversarial review) can wrap the agents without touching routes:

| Module | Responsibility |
|---|---|
| `app/config.py` | Settings from the environment; secrets as `SecretStr`; `app/preflight.py` validates them before uvicorn starts |
| `app/schemas.py` | Loads `schemas/*.schema.json`, field-level errors, tier business rules |
| `app/security.py` | `X-Internal-API-Key` check (constant time), `X-Request-ID`, access log without headers |
| `app/llm_client/` | `LLMClient` interface, retry/backoff policy, `MockLLMClient` (fixtures = `openapi.yaml` examples), `GeminiClient` (REST, header key, no env proxies, no redirects) |
| `app/agents/` | Prompts, one model call per request, output validation; fills `model_version` and echoes `target_complexity` |
| `app/routes/` | `/health`, `/internal/ai/*`; request validation before any model call |
| `app/errors.py` | `AIErrorResponse` envelope and code → HTTP status / `retryable` |
| `evaluation/`, `loadtest/` | Offline quality evaluation and load test; not part of the image |

`MOCK_AI=true` returns the same JSON as the Prism mock on port 4011, so Gateway can switch between them without changes.

## Caching Boundary Note
PostgreSQL hash caching (`ai_cache` keyed on `(problem_id, source_code_sha256)`) is owned and checked by **Core Gateway** (`services/gateway`) *before* calling `/internal/ai/analyze-complexity`. This keeps `services/ai-service` stateless with zero database dependencies.


## T12 implementation stack decision (merged in PR #23)
Choose **Python FastAPI** for the MVP AI Service; keep the existing internal HTTP/JSON Schema contract. See [decision record](../../docs/long/ai-service-stack-decision.md) and [four-week plan](../../docs/long/versions/README.md). Runtime and dependencies are pinned in `pyproject.toml` / `uv.lock` (#11). Issue #3 is closed; real model availability and live payload validation were moved into the DoD of #12. This decision does not mark #11 or #12 complete.
