# AlgoBloom Judge Worker (`services/judge-worker`)

Owner: **Nam** (`@thep1ckaxe91`) — Judge Infra & Redis Broker

## Responsibilities
- Pull-based competing consumer reading jobs from Redis Streams (`XREADGROUP` / `XACK`) — **NO HTTP load balancer**.
- Executes untrusted code and test generators inside `dmoj/judge-small` (`dmoj-cli` + `cptbox`).
- **Zero Database Credentials:** Never connects to PostgreSQL, contains no PostgreSQL drivers or DB env vars, and runs on isolated `broker_net` (`internal: true`). Communicates exclusively via Redis Streams defined in `contracts/redis-schemas.json`.

## Operating Modes & Volume Permissions
| `WORKER_MODE` | Consumes Stream | Produces Stream | `/data/problems` Mount |
| :--- | :--- | :--- | :--- |
| `verify` | `verify_jobs` (`cg_verify_workers`) | `verify_results` | `:rw` (writes generated 4-tier test suites + `init.yml` + `data.zip`) |
| `judge` | `judge_jobs` (`cg_judge_workers`) | `judge_results` | `:ro` (read-only judging against verified test suites) |

## Issue #8 Spike Verification Findings (`dmoj/judge-small:latest` + `cptbox`)
Verified directly via `./scripts/verify-cptbox-spike.sh`:
1. **Image & User:** `dmoj/judge-small:latest` (Debian 8 jessie, 588 MB) runs as non-root `uid=999(judge)`. `/data/problems` is pre-created and owned by `judge:judge` in `Dockerfile` so named Docker volumes work cleanly in both `:rw` and `:ro` modes.
2. **Required Docker Flags:** Keep `--cap-add=SYS_PTRACE --security-opt seccomp=unconfined` (applied in `docker-compose.yml`) so `cptbox` (`ptrace` + `Shocker` watchdog + `setrlimit`) works consistently across both Docker Desktop and strict native Linux seccomp/AppArmor kernels.
3. **Problem Discovery Config (`judge.yml`):** `dmoj/judgeenv.py` treats a string `problem_storage_root` as a directory of subdirectories; setting `problem_storage_root: [/data/problems]` as a **YAML list** is required so `dmoj-cli` discovers `/data/problems/<problem_id>/init.yml` directly.
4. **Compiler & Language Mapping Constraint (Important for #9 / #10):**
   - `dmoj/judge-small:latest` ships **`g++ 4.9.2`** (`CPP11` / `CPP14` executors, `#include <bits/stdc++.h>` works) and **`Python 3.4.2`** (`PY3` executor).
   - `-std=c++17` / `-std=c++20` flags are **not** supported by `g++ 4.9.2` (`unrecognized command line option`).
   - Action for #9/#10: map `python3 -> PY3`, and map `cpp17`/`cpp20` either to `CPP14` (if compatible) or upgrade the C++ toolchain/executor inside `Dockerfile` if strict C++17/20 syntax is required.
5. **Zero DB Isolation:** Confirmed image binary + container environment contain zero `PG*` / `DATABASE_URL` / `postgres` symbols or credentials.

## Self-Test (`Issue #8`)
```bash
./scripts/verify-cptbox-spike.sh
```

## Week 13 Implementation Checklist
- [x] **#8:** Verify `dmoj/judge-small` Docker build & `cptbox` execution (`AC`, `TLE`, `CE`, `PY3`) + ZERO DB credentials.
- [ ] **#9:** Implement `verify_jobs -> verify_results` pipeline (`generator.py` across $N \in \{10^2, 10^3, 10^4, 10^5\}$, `init.yml` + `data.zip`, verify `reference.cpp` gets `AC` on all 4 tiers).
- [ ] **#10:** Implement `judge_jobs -> judge_results` pipeline (invoke `dmoj` / `cptbox`, collect tiered `subtask_timings[]`, fail fast on `CE` with `compiler_output`).
