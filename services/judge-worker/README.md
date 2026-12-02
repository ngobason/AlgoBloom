# AlgoBloom Judge Worker (`services/judge-worker`)

Owner: **Nam** (`@thep1ckaxe91`) — Judge Infra & Redis Broker

## Responsibilities
- Pull-based competing consumer reading jobs from Redis Streams (`XREADGROUP` / `XACK`) — **NO HTTP load balancer**.
- Executes untrusted code and test generators inside `dmoj/judge-small` (`dmoj-cli` + `cptbox`).
- **Zero Database Credentials:** Never connects to PostgreSQL, contains no PostgreSQL drivers (`go.mod` only imports `go-redis/v9` and `yaml.v3`), and runs on isolated `broker_net` (`internal: true`). Communicates exclusively via Redis Streams defined in `contracts/redis-schemas.json`.

## Operating Modes & Volume Permissions
| `WORKER_MODE` | Consumes Stream | Produces Stream | `/data/problems` Mount |
| :--- | :--- | :--- | :--- |
| `verify` | `verify_jobs` (`cg_verify_workers`) | `verify_results` | `:rw` (writes generated 4-tier test suites + `init.yml` + `data.zip`) |
| `judge` | `judge_jobs` (`cg_judge_workers`) | `judge_results` | `:ro` (read-only judging against verified test suites) |

## Package Structure
- `cmd/worker/main.go`: Graceful-shutdown (`SIGINT`/`SIGTERM`) worker entrypoint switching cleanly between `verify` and `judge` modes.
- `internal/contracts/`: Wire-exact JSON structs & validators matching `contracts/redis-schemas.json` (including path-traversal protection on `problem_id`).
- `internal/broker/`: Generic Redis Streams worker loop (`XGROUP CREATE MKSTREAM`, startup PEL drain `0-0`, `XREADGROUP`, poison-entry protection, `XADD` result strictly before `XACK`).
- `internal/runner/`: Deterministic `dmoj-cli --no-ansi` output parser (`AC`, `WA`, `TLE`, `MLE`, `RE`/`RTE`, `CE` with `compiler_output`, `IE`), DMOJ `init.yml` builder, and `cptbox` execution wrapper.
- `internal/verify/`: Issue `#9` handler — executes `generator.py <max_n> <seed>` across all tiers, compiles & runs `reference.cpp` to create `.out` files, atomically stages `init.yml` + `data.zip`, and self-verifies `reference.cpp` inside `cptbox` (`AC` on all tiers required).
- `internal/judge/`: Issue `#10` handler — validates `:ro` testdata presence, grades student code in `cptbox`, and emits tiered `subtask_timings[]`.

## Compiler & Language Mapping (W14 Option A Trade-off)
- `dmoj/judge-small:latest` (Debian 8 jessie) ships **`g++ 4.9.2`** (`CPP11`/`CPP14`, `#include <bits/stdc++.h>`) and **`Python 3.4.2`** (`PY3`).
- In Week 14, `runner.MapLanguageToDMOJ` maps `cpp17` / `cpp20` / `cpp14` → `CPP14` and `python3` → `PY3` so `cptbox` remains rock-solid without rebuilding DMOJ's C++ sandbox extension. Upgrading the base image to `g++ 12` for native C++20 syntax is tracked as a post-MVP hardening option.

## Testing & Verification
```bash
# 1. Unit tests with race detector & coverage (no Docker required)
cd services/judge-worker && go vet ./... && go test -v -race -cover ./...

# 2. Docker cptbox sandbox & Zero-DB security audit (#8)
./scripts/verify-cptbox-spike.sh

# 3. Full-stack live MVP E2E (#9 + #10 + Gateway + Postgres + Redis + AI)
./scripts/verify-full-mvp.sh
```

## Implementation Checklist
- [x] **#8:** Verify `dmoj/judge-small` Docker build & `cptbox` execution (`AC`, `TLE`, `CE`, `PY3`) + ZERO DB credentials.
- [x] **#9:** Implement `verify_jobs -> verify_results` pipeline (`generator.py` across 4 tiers, atomic `init.yml` + `data.zip`, `cptbox` self-verification of `reference.cpp`).
- [x] **#10:** Implement `judge_jobs -> judge_results` pipeline (invoke `dmoj-cli` / `cptbox` on `:ro` mount, collect tiered `subtask_timings[]`, fast-fail `CE` with `compiler_output`).
