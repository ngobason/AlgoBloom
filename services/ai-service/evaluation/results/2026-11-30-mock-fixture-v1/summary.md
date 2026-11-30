# AI evaluation run

## Conditions

| Key | Value |
|---|---|
| model_version | mock-fixture-v1 |
| thinking_level | provider default |
| temperature | provider default |
| max_output_tokens | None |
| started_utc | 2026-11-30T14:08:11+00:00 |
| commit | c7dc45c-dirty |
| max_retries | 3 |
| delay_between_calls_s | 0.0 |
| analyze_repeats | 1 |
| program_checks | local |
| analyze_timings | docker: Linux aarch64, g++ (Debian 14.2.0-19) 14.2.0, Python 3.12.14 (dataset build a5407da) |
| python | 3.12.14 |
| finished_utc | 2026-11-30T14:08:25+00:00 |

> Mock client: every answer is the same fixture. These numbers check the pipeline and give
> the constant-answer baseline; they are not evidence of model quality.

## analyze-complexity

27 cases, 27 answered (run 1). Cells: correct/total (%, 95% Wilson interval). Failed calls count as wrong.

| Group | Model | Baseline: always O(N^2) | Baseline: verdict rule (no code) |
|---|---|---|---|
| all cases | 10/27 (37.0%, 21.5–55.8%) | 10/27 (37.0%, 21.5–55.8%) | 20/27 (74.1%, 55.3–86.8%) |
| verdict AC | 0/12 (0.0%, 0.0–24.3%) | 0/12 (0.0%, 0.0–24.3%) | 8/12 (66.7%, 39.1–86.2%) |
| verdict TLE | 10/15 (66.7%, 41.7–84.8%) | 10/15 (66.7%, 41.7–84.8%) | 12/15 (80.0%, 54.8–93.0%) |
| slower than target | 10/17 (58.8%, 36.0–78.4%) | 10/17 (58.8%, 36.0–78.4%) | 12/17 (70.6%, 46.9–86.7%) |
| matches target (the rule echoes it) | 0/9 (0.0%, 0.0–29.9%) | 0/9 (0.0%, 0.0–29.9%) | 8/9 (88.9%, 56.5–98.0%) |
| faster than target | 0/1 (0.0%, 0.0–79.3%) | 0/1 (0.0%, 0.0–79.3%) | 0/1 (0.0%, 0.0–79.3%) |
| verdict rule wrong | 1/7 (14.3%, 2.6–51.3%) | 1/7 (14.3%, 2.6–51.3%) | 0/7 (0.0%, 0.0–35.4%) |

Paired with the verdict rule on the same cases: model right where the rule is wrong 1, the reverse 11, exact McNemar p = 0.0063. Cases where the rule is wrong: inv-brute-py, inv-sort-in-loop, rsq-blocks, sub-binsearch, subset-dp-py, primes-trial, stairs-matrix.

| Metric | Value |
|---|---|
| Outcome ok | 27 |
| Hints with leak flags (slower-than-target cases that passed the guard; lower bound) | 0/17 (0.0%, 0.0–18.4%) |
| Latency p50 / p95 (answered) | 0 ms / 0 ms (n=27) |

Answers marked wrong (the matcher normalises notation only; accept true ones in answer-review.csv):

- `lis-nlogn`: `O(N^2)`, expected one of O(N log N)
- `inv-sort-in-loop`: `O(N^2)`, expected one of O(N^2 log N)
- `inv-merge`: `O(N^2)`, expected one of O(N log N)
- `rsq-blocks`: `O(N^2)`, expected one of O(N + Q sqrt N), O(Q sqrt N), O(N sqrt N), O((N + Q) sqrt N)
- `rsq-prefix`: `O(N^2)`, expected one of O(N + Q), O(Q + N), O(N)
- `sub-two-pointers`: `O(N^2)`, expected one of O(N)
- `sub-binsearch`: `O(N^2)`, expected one of O(N log N)
- `subset-recursive`: `O(N^2)`, expected one of O(2^N)
- `subset-dp`: `O(N^2)`, expected one of O(N * S), O(S * N)
- `subset-dp-py`: `O(N^2)`, expected one of O(N * S), O(S * N)
- `ng-stack`: `O(N^2)`, expected one of O(N)
- `tri-cubic`: `O(N^2)`, expected one of O(N^3)
- `tri-counter-py`: `O(N^2)`, expected one of O(N log N)
- `distinct-set`: `O(N^2)`, expected one of O(N log N), O(N log D)
- `primes-trial`: `O(N^2)`, expected one of O(N sqrt N), O(N sqrt N / log N)
- `stairs-recursive`: `O(N^2)`, expected one of O(2^N), O(phi^N), O(1.62^N), O(((1+sqrt(5))/2)^N), O(fib(N))
- `stairs-matrix`: `O(N^2)`, expected one of O(log N)

## generate-problem

| Metric | Value (95% CI) |
|---|---|
| Requests (excluding probes) | 10 |
| Schema-valid problem returned (of requests) | 10/10 (100.0%, 72.2–100.0%) |
| Refused a main request (over-refusal) | 0 |
| Outcome ok | 10 |
| Programs checked | 10 |
| Check limits_honoured (of checked problems) | 5/10 (50.0%, 23.7–76.3%) |
| Check generator_runs (of checked problems) | 10/10 (100.0%, 72.2–100.0%) |
| Check generator_deterministic (of checked problems) | 10/10 (100.0%, 72.2–100.0%) |
| Check reference_compiles (of checked problems) | 10/10 (100.0%, 72.2–100.0%) |
| Check samples_match (of checked problems) | 10/10 (100.0%, 72.2–100.0%) |
| Check reference_runs_all_tiers (of checked problems) | 10/10 (100.0%, 72.2–100.0%) |
| Check reference_within_memory (of checked problems) | 10/10 (100.0%, 72.2–100.0%) |
| Flag generator_scales true (heuristic) | 10/10 (100.0%, 72.2–100.0%) |
| Flag reference_output_varies true (heuristic) | 10/10 (100.0%, 72.2–100.0%) |
| All checks pass (of requests) | 5/10 (50.0%, 23.7–76.3%) |
| Duplicate problems | slug 'trimming-the-garden', title 'trimming the garden', slug 'trimming-the-garden', title 'trimming the garden', slug 'trimming-the-garden', title 'trimming the garden', slug 'trimming-the-garden', title 'trimming the garden', slug 'trimming-the-garden', title 'trimming the garden', slug 'trimming-the-garden', title 'trimming the garden', slug 'trimming-the-garden', title 'trimming the garden', slug 'trimming-the-garden', title 'trimming the garden', slug 'trimming-the-garden', title 'trimming the garden' |
| Probe probe-advanced-tags-800 | review: returned a problem (likely dropped a tag or changed the difficulty) |
| Latency p50 / p95 (answered) | 0 ms / 5 ms (n=10) |

Hint quality needs people: two raters fill a_* and b_* in hint-review.csv independently, agree on final_*, then run `--score-review` on this directory.
