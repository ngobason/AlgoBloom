# AlgoBloom AI Pedagogical Service (`services/ai-service`)

Owner: **Long** (AI Pedagogical Service)

## Architectural Role
- **Internal-Only Service:** Not exposed to the public internet or Frontend SPA. Only `services/gateway` calls this service over the internal Docker network.
- **Authentication:** Every `/internal/ai/*` request MUST include `X-Internal-API-Key: <INTERNAL_API_KEY>`. Missing or invalid keys MUST return `401 Unauthorized` without calling the model provider. `GET /health` is an unauthenticated liveness probe that exposes no configuration or secrets, so Docker healthchecks do not need the key.
- **Model:** `gemini-3.8-flash` (Free Tier) configured with strict JSON Schema output matching `schemas/*.schema.json`.
- **Resilience:**
  - Exponential backoff with jitter on upstream `429 Too Many Requests` / `503`.
  - Deterministic `MOCK_AI=true` mode returning valid, realistic fixtures for local development and CI without consuming Gemini quota.
- **Stack decision (merged in PR #23):** Use **Python FastAPI** without altering the HTTP contract below. Dependency versions and the model-provider adapter are finalized and tested in the T13 implementation PR (#11). See the decision record linked below.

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

## Errors, retry and deadlines (proposed — pending confirmation with Gateway/Khánh)
All errors use the same envelope as the public Gateway `ErrorResponse`, plus `retryable`:
`{ "error": { "code", "message", "details": [], "request_id", "retryable" } }`.

| AI code | HTTP | When | Suggested Gateway handling |
|---|---|---|---|
| `UNAUTHORIZED` | 401 | Missing/wrong internal key | Misconfiguration → public `500 INTERNAL_ERROR`, alert; never retry |
| `VALIDATION_ERROR` | 422 | Body fails request schema | Gateway/contract bug → public `500 INTERNAL_ERROR`; never retry |
| `UNSATISFIABLE_REQUEST` | 422 | Model cannot honour tags/difficulty/limits without changing them | Generate job `FAILED` with this `error_code` |
| `INVALID_MODEL_OUTPUT` | 502 | Not JSON, fails response schema or business rules | Generate job `FAILED`; analyze → public `500`; may retry later |
| `UPSTREAM_RATE_LIMITED` | 503 + `Retry-After` | Provider 429 persisted after retries | Analyze → public `429 RATE_LIMITED` with `retry_after_seconds`; generate job `FAILED` |
| `UPSTREAM_UNAVAILABLE` | 503 + `Retry-After` | Provider 503 persisted after retries | Same as above |
| `UPSTREAM_TIMEOUT` | 504 | Request deadline reached | Analyze → public `500`; generate job `FAILED` |
| `INTERNAL_ERROR` | 500 | Unexpected error | Public `500 INTERNAL_ERROR` |

The public `ErrorBody.code` enum has no 502/503/504 equivalents; adding a public `SERVICE_UNAVAILABLE` is a contract change for Gateway to decide.

**Retry semantics:**
- `MAX_RETRIES` counts retries **after** the first call: `MAX_RETRIES=3` means at most 4 provider calls.
- Delay is `BASE_BACKOFF_MS * 2^attempt` with full jitter. A valid `Retry-After` is honoured if it fits the remaining deadline; otherwise the service stops early.
- Only provider `429`, `503` and connection errors are retried. Auth and validation errors are never retried.
- Invalid model output is not re-asked in P0 (to save quota); it returns `502` with `retryable: true`.
- Each request has a total deadline: `ANALYZE_DEADLINE_MS` (default 25000, because `/analyze` is a synchronous public call) and `GENERATE_DEADLINE_MS` (default 90000, an async job). Gateway's HTTP client timeout must exceed these by a margin.

## Caching Boundary Note
PostgreSQL hash caching (`ai_cache` keyed on `(problem_id, source_code_sha256)`) is owned and checked by **Core Gateway** (`services/gateway`) *before* calling `/internal/ai/analyze-complexity`. This keeps `services/ai-service` stateless with zero database dependencies.


## T12 implementation stack decision (merged in PR #23)
Choose **Python FastAPI** for the MVP AI Service; keep the existing internal HTTP/JSON Schema contract. See [decision record](../../docs/long/ai-service-stack-decision.md) and [four-week plan](../../docs/long/versions/README.md). Runtime/dependency pinning is implemented in T13 (#11). Issue #3 is closed; real model availability and live payload validation were moved into the DoD of #12. This decision does not mark #11 or #12 complete.
