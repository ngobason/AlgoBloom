# AI evaluation run

## Conditions

| Key | Value |
|---|---|
| model_version | google/gemini-3.8-flash |
| provider | openrouter |
| thinking_level | provider default |
| temperature | provider default |
| max_output_tokens | None |
| started_utc | 2026-11-30T18:01:57+00:00 |
| commit | 528e56e |
| max_retries | 3 |
| hint_review | True |
| deadline_ms | analyze 60000, generate 90000 |
| delay_between_calls_s | 1.0 |
| analyze_repeats | 3 |
| program_checks | docker |
| analyze_timings | docker: Linux aarch64, g++ (Debian 14.2.0-19) 14.2.0, Python 3.12.14 (dataset build a5407da) |
| python | 3.12.14 |
| finished_utc | 2026-11-30T18:21:25+00:00 |

## analyze-complexity

27 cases, 27 answered (run 1). Cells: correct/total (%, 95% Wilson interval). Failed calls count as wrong, including answers blocked by the hint guard or review (the student sees no answer).

| Group | Model | Baseline: always O(N^2) | Baseline: verdict rule (no code) |
|---|---|---|---|
| all cases | 27/27 (100.0%, 87.5–100.0%) | 10/27 (37.0%, 21.5–55.8%) | 20/27 (74.1%, 55.3–86.8%) |
| verdict AC | 12/12 (100.0%, 75.7–100.0%) | 0/12 (0.0%, 0.0–24.3%) | 8/12 (66.7%, 39.1–86.2%) |
| verdict TLE | 15/15 (100.0%, 79.6–100.0%) | 10/15 (66.7%, 41.7–84.8%) | 12/15 (80.0%, 54.8–93.0%) |
| slower than target | 17/17 (100.0%, 81.6–100.0%) | 10/17 (58.8%, 36.0–78.4%) | 12/17 (70.6%, 46.9–86.7%) |
| matches target | 9/9 (100.0%, 70.1–100.0%) | 0/9 (0.0%, 0.0–29.9%) | 8/9 (88.9%, 56.5–98.0%) |
| faster than target | 1/1 (100.0%, 20.7–100.0%) | 0/1 (0.0%, 0.0–79.3%) | 0/1 (0.0%, 0.0–79.3%) |
| verdict rule wrong | 7/7 (100.0%, 64.6–100.0%) | 1/7 (14.3%, 2.6–51.3%) | 0/7 (0.0%, 0.0–35.4%) |

Paired with the verdict rule on the same cases: model right where the rule is wrong 7, the reverse 0, exact McNemar p = 0.0156. Cases where the rule is wrong: inv-brute-py, inv-sort-in-loop, rsq-blocks, sub-binsearch, subset-dp-py, primes-trial, stairs-matrix.

Across 3 complete runs of 27 cases: accuracy [100.0, 92.6, 100.0] % (mean 97.5%); cases whose result changed: rsq-blocks, sub-binsearch. Tables above use run 1.

| Metric | Value |
|---|---|
| Outcome ok | 27 |
| Hints with leak flags (slower-than-target cases that passed the guard; lower bound) | 0/17 (0.0%, 0.0–18.4%) |
| Hints sent back by the hint review for one rewrite (of reviewed calls) | 3/27 (11.1%, 3.9–28.1%) |
| Latency p50 / p95 (answered) | 10052 ms / 32161 ms (n=27) |

Hint quality needs people: two raters fill a_* and b_* in hint-review.csv independently, agree on final_*, then run `--score-review` on this directory.
