# AI evaluation run

## Conditions

| Key | Value |
|---|---|
| model_version | gemini-3.5-flash-lite |
| thinking_level | provider default |
| temperature | provider default |
| max_output_tokens | None |
| started_utc | 2026-11-30T16:42:57+00:00 |
| commit | c49dcf0 |
| max_retries | 3 |
| delay_between_calls_s | 6.0 |
| analyze_repeats | 1 |
| program_checks | docker |
| analyze_timings | docker: Linux aarch64, g++ (Debian 14.2.0-19) 14.2.0, Python 3.12.14 (dataset build a5407da) |
| python | 3.12.14 |
| finished_utc | 2026-11-30T16:43:12+00:00 |

## generate-problem

| Metric | Value (95% CI) |
|---|---|
| Requests (excluding probes) | 1 |
| Schema-valid problem returned (of requests) | 1/1 (100.0%, 20.7–100.0%) |
| Refused a main request (over-refusal) | 0 |
| Outcome ok | 1 |
| Programs checked | 1 |
| Check limits_honoured (of checked problems) | 1/1 (100.0%, 20.7–100.0%) |
| Check generator_runs (of checked problems) | 1/1 (100.0%, 20.7–100.0%) |
| Check generator_deterministic (of checked problems) | 1/1 (100.0%, 20.7–100.0%) |
| Check reference_compiles (of checked problems) | 1/1 (100.0%, 20.7–100.0%) |
| Check samples_match (of checked problems) | 1/1 (100.0%, 20.7–100.0%) |
| Check reference_runs_all_tiers (of checked problems) | 1/1 (100.0%, 20.7–100.0%) |
| Check reference_within_memory (of checked problems) | 1/1 (100.0%, 20.7–100.0%) |
| Flag generator_scales true (heuristic) | 1/1 (100.0%, 20.7–100.0%) |
| Flag reference_output_varies true (heuristic) | 1/1 (100.0%, 20.7–100.0%) |
| All checks pass (of requests) | 1/1 (100.0%, 20.7–100.0%) |
| Duplicate problems | none |
| Probe probe-advanced-tags-800 | pass: refused |
| Latency p50 / p95 (answered) | 2990 ms / 2990 ms (n=1) |
