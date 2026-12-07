# AlgoBloom Client SPA (`frontend`)

Owner: **Sơn** (Client SPA & Presentation)

## Architectural Constraints (Locked)
- **API Boundary:** Communicates **ONLY** with Core Gateway (`/api/v1/*`). Never calls AI Service or Redis directly.
- **Code Editor:** Plain `@monaco-editor/react` (syntax highlighting for C++/Python). **NO LSP** (`clangd`/`pyright`) integration.
- **Async Updates & Caching:**
  - Use bounded HTTP polling on `GET /api/v1/jobs/{jobId}` with manual resume after an eligible interruption.
  - Leverage browser HTTP `ETag` caching on `GET /api/v1/problems/{problemId}` and `GET /api/v1/submissions/{submissionId}`.
- **On-Demand AI Hint:** Never auto-call `POST /api/v1/submissions/{submissionId}/analyze` after judging finishes. Require an explicit user button click ("Analyze Big-O & Hint").

## Live Gateway quickstart

Use Node.js 22.13 or later in the 22.x series, or Node.js 24 or later, with npm. Start Docker with the Compose plugin (`docker compose`) and `dockerfile_inline` support. For the browser checks below, install a local Chromium browser and set `ALGOBLOOM_BROWSER_PATH` if the harness does not find Chrome or Edge.

From the repository root in PowerShell, copy the root environment template only if `.env` is missing. Keep backend credentials in the local root `.env`. Variables prefixed with `VITE_` are public in the browser bundle.

```powershell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
docker compose up -d --build --wait postgres redis gateway
docker compose ps postgres redis gateway
curl.exe --fail http://localhost:8000/health
```

Wait for HTTP `200` with `"status":"ok"`. The health endpoint checks PostgreSQL and Redis.

From a second terminal at the repository root, install dependencies from the lockfile and start the SPA.

```powershell
cd frontend
npm ci
npm run dev -- --host localhost --port 5173 --strictPort
```

Open `http://localhost:5173`. The SPA uses `http://localhost:8000` when `VITE_API_BASE_URL` is unset. If the Gateway host port is changed with `GATEWAY_PORT` in the root `.env`, use the new port for both the health check and `VITE_API_BASE_URL` in `frontend/.env.local`. The API client accepts an HTTP(S) origin with an optional `/api/v1` suffix and adds the prefix where needed. Restart Vite after changing frontend env values. For production preview, rebuild to apply them.

### Choose the test mode

| Mode | What it exercises |
| --- | --- |
| Live Gateway quickstart | React calls Go Gateway backed by PostgreSQL and Redis. Auth, RBAC, Tags, Problem Detail and ETag/`304` were verified in this mode. |
| Browser HTTP mock acceptance | Chrome or Edge runs the SPA, while the harness intercepts API calls and serves fixtures locally. The harness sets the mock API URL and builds a separate preview. |
| Full E2E | The Compose `full` profile includes Verify and Judge Workers and the AI Service. Generate/Verify, real judging and live Big-O require the T14 backend integration and have not been accepted on this baseline. The AI Service on this baseline defaults to `MOCK_AI=true`. |

To try Prism interactively, start only its service from the repository root with `docker compose -f docker-compose.mock.yml up -d prism-mock`. Set `VITE_API_BASE_URL=http://localhost:4010` in `frontend/.env.local` and restart Vite. Use `http://localhost:8000` or remove the override to return to the default Gateway. The SPA stores sessions separately by normalized API URL, so a Prism session is not restored against Gateway. Sessions from older builds that used unscoped keys require a fresh sign-in.

### Frontend checks

Run these commands from `frontend/`. The Formatter smoke test uses a dedicated production build and runs the actual Formatter WASM in Chromium.

```powershell
npm run lint
npm test
npm run build
npm run build:formatter-spike
npm run smoke:formatter
node tests/browser/monaco-smoke.mjs --preview --judge-acceptance
node tests/browser/monaco-smoke.mjs --preview --big-o-acceptance
```

Run the browser commands sequentially. Judge and Big-O share preview port `4176`, and Formatter uses `4177`. The `--preview` commands build their own mock bundle. Unset `ALGOBLOOM_SMOKE_ORIGIN` to let the harness start its own server. Judge and Big-O reports are written to `frontend/test-results/`.

### Troubleshooting and shutdown

- **CORS.** Gateway defaults to allowing all origins on this baseline. If Gateway is configured with an allowlist, include the SPA's exact scheme, host and port. `localhost` and `127.0.0.1` are distinct origins. The current Compose file does not forward `CORS_ALLOWED_ORIGINS` from the root `.env` to Gateway.
- **Port conflicts.** The dev command uses strict port `5173`. If a dev server is already running, reuse it if it targets the intended API, or pick a free dev port. For Compose host port conflicts, adjust the corresponding port in the root `.env`.
- **Cancelled requests in dev.** React StrictMode can run effect setup and cleanup again, so a GET may appear cancelled before its replacement succeeds. Check the replacement request and Gateway health if the UI stays in an error state.
- **Stale session.** If the correct API is selected and the session is no longer valid, sign out and sign in again for that API.
- **Stop services.** Press Ctrl+C in the Vite terminal. From the repository root, use `docker compose stop gateway postgres redis` to stop the live quickstart services and keep the PostgreSQL and Redis volumes. If Prism was started separately, use `docker compose -f docker-compose.mock.yml stop prism-mock`.

## 3 MVP Screens
1. **Tag-Combiner Studio (`TEACHER`):**
   - Loads tags from `GET /api/v1/tags` and optional student weakness profile from `GET /api/v1/students/{studentId}/weaknesses`.
   - Submits structured intent (`tags[]`, `difficulty`) to `POST /api/v1/problems/generate`, polls `GET /api/v1/jobs/{jobId}` and opens the verified `PUBLISHED` problem in Studio.
2. **Code Workspace (`STUDENT`):**
   - Split pane: Problem statement + 4 subtask tiers (`GET /api/v1/problems/{problemId}`) on the left; plain `@monaco-editor/react` + language selector (`cpp17`, `cpp20`, `python3`) on the right.
   - Submits via `POST /api/v1/submissions`, polls `GET /api/v1/jobs/{jobId}`, and renders tiered `subtask_timings[]` table showing runtime / TLE cliff.
3. **Big-O & Socratic Hint Drawer (`STUDENT`):**
   - Slide-over drawer triggered strictly by explicit button click calling `POST /api/v1/submissions/{submissionId}/analyze`.
   - Displays `detected_complexity` vs `target_complexity`, `bottleneck_summary`, `socratic_hint`, `guiding_questions[]`, and a subtle `Cached` badge when `cached: true`.
