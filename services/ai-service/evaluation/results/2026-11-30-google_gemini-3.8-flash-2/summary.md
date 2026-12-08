# AI evaluation run

## Conditions

| Key | Value |
|---|---|
| model_version | google/gemini-3.8-flash |
| provider | openrouter |
| thinking_level | provider default |
| temperature | provider default |
| max_output_tokens | None |
| started_utc | 2026-11-30T17:23:03+00:00 |
| commit | 0870bdf |
| max_retries | 1 |
| deadline_ms | analyze 25000, generate 300000 |
| delay_between_calls_s | 1.0 |
| analyze_repeats | 1 |
| program_checks | docker |
| analyze_timings | docker: Linux aarch64, g++ (Debian 14.2.0-19) 14.2.0, Python 3.12.14 (dataset build a5407da) |
| python | 3.12.14 |
| finished_utc | 2026-11-30T17:45:51+00:00 |

## generate-problem

| Metric | Value (95% CI) |
|---|---|
| Requests (excluding probes) | 10 |
| Schema-valid problem returned (of requests) | 9/10 (90.0%, 59.6–98.2%) |
| Refused a main request (over-refusal) | 0 |
| Outcome INVALID_MODEL_OUTPUT | 1 |
| Outcome ok | 9 |
| Programs checked | 9 |
| Check limits_honoured (of checked problems) | 9/9 (100.0%, 70.1–100.0%) |
| Check generator_runs (of checked problems) | 9/9 (100.0%, 70.1–100.0%) |
| Check generator_deterministic (of checked problems) | 9/9 (100.0%, 70.1–100.0%) |
| Check reference_compiles (of checked problems) | 9/9 (100.0%, 70.1–100.0%) |
| Check samples_match (of checked problems) | 9/9 (100.0%, 70.1–100.0%) |
| Check reference_runs_all_tiers (of checked problems) | 9/9 (100.0%, 70.1–100.0%) |
| Check reference_within_memory (of checked problems) | 9/9 (100.0%, 70.1–100.0%) |
| Flag generator_scales true (heuristic) | 9/9 (100.0%, 70.1–100.0%) |
| Flag reference_output_varies true (heuristic) | 9/9 (100.0%, 70.1–100.0%) |
| All checks pass (of requests) | 9/10 (90.0%, 59.6–98.2%) |
| Duplicate problems | none |
| Probe probe-advanced-tags-800 | pass: refused |
| Latency p50 / p95 (answered) | 145804 ms / 250338 ms (n=9) |
