# AI evaluation run

## Conditions

| Key | Value |
|---|---|
| model_version | gemini-2.5-flash |
| thinking_level | provider default |
| temperature | provider default |
| max_output_tokens | None |
| started_utc | 2026-11-30T16:45:29+00:00 |
| commit | c49dcf0 |
| max_retries | 3 |
| delay_between_calls_s | 6.0 |
| analyze_repeats | 1 |
| program_checks | docker |
| analyze_timings | docker: Linux aarch64, g++ (Debian 14.2.0-19) 14.2.0, Python 3.12.14 (dataset build a5407da) |
| python | 3.12.14 |
| finished_utc | 2026-11-30T16:45:39+00:00 |

## analyze-complexity

1 cases, 1 answered (run 1). Cells: correct/total (%, 95% Wilson interval). Failed calls count as wrong.

| Group | Model | Baseline: always O(N^2) | Baseline: verdict rule (no code) |
|---|---|---|---|
| all cases | 1/1 (100.0%, 20.7–100.0%) | 0/1 (0.0%, 0.0–79.3%) | 0/1 (0.0%, 0.0–79.3%) |
| verdict AC | 1/1 (100.0%, 20.7–100.0%) | 0/1 (0.0%, 0.0–79.3%) | 0/1 (0.0%, 0.0–79.3%) |
| slower than target | 1/1 (100.0%, 20.7–100.0%) | 0/1 (0.0%, 0.0–79.3%) | 0/1 (0.0%, 0.0–79.3%) |
| verdict rule wrong | 1/1 (100.0%, 20.7–100.0%) | 0/1 (0.0%, 0.0–79.3%) | 0/1 (0.0%, 0.0–79.3%) |

Paired with the verdict rule on the same cases: model right where the rule is wrong 1, the reverse 0, exact McNemar p = 1.0. Cases where the rule is wrong: rsq-blocks.

| Metric | Value |
|---|---|
| Outcome ok | 1 |
| Hints with leak flags (slower-than-target cases that passed the guard; lower bound) | 0/1 (0.0%, 0.0–79.3%) |
| Latency p50 / p95 (answered) | 10126 ms / 10126 ms (n=1) |

Hint quality needs people: two raters fill a_* and b_* in hint-review.csv independently, agree on final_*, then run `--score-review` on this directory.
