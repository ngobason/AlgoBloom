# Offline evaluation of AI output quality

Measures, on a small fixed set written by the team, how often the agents' answers are right. Never add real
student code: the Gemini Free Tier terms allow Google to use submitted content.

## What is measured, and what is not

| Endpoint | Set | Measured automatically | Needs people |
|---|---|---|---|
| analyze-complexity | 27 team-written solutions over 10 problems (`analyze/`); Big-O known; timings measured on Linux/g++ | Big-O label accuracy per group, next to two no-model baselines; outcomes (guard blocks, invalid output, provider errors); keyword leak flags; latency | Hint quality (spoils / diagnosis correct / helpful), answers the matcher rejected |
| generate-problem | 10 tag/difficulty requests and 1 refusal probe (`generate/requests.json`) | Schema-valid problem returned; every tier keeps the teacher's time limit; generator runs on every tier (seeds 1, 2) and repeats its output for a seed (checked on tier 2); reference compiles, matches the samples and runs every generated test within the teacher's time and memory limits; heuristic flags; duplicates | Statement and samples agree, tags actually used, difficulty plausible |

How to read the numbers:
- **Baselines.** "always O(N^2)" and a verdict rule that reads no code (AC: echo the target; TLE: guess from
  the first TLE tier) are scored per group. On AC cases that match the target the rule echoes the target and
  is right by construction (8 of the 9 "matches target" cases; subset-dp-py is TLE), so the model's score
  there is not skill. The "verdict rule wrong" group (7 cases, listed in
  the report) is where reading the code matters; the report also gives a paired McNemar test against the rule.
- **Uncertainty.** Each rate has a 95% Wilson interval: up to about ±18 points on all 27 cases and ±20–30
  within groups (about ±30 for the 7 rule-wrong cases). It covers sampling of cases only: the cases come
  from 10 problems (not independent), and the model samples at its default temperature, so use
  `--repeats 3`. Group tables and review sheets use run 1; other runs add per-run accuracy and the cases
  whose result changed (incomplete runs are left out).
- **Matcher.** Big-O answers are compared after normalising notation (spelling, factor and term order,
  N·N = N^2, constant factors) and dropping a term contained in another term of the same sum (Q + NQ = NQ).
  Bounds joined by + or × combine; a bound labelled space is ignored ("O(N) time, O(1) space" is O(N)); other
  multi-bound answers ("O(N) build, O(log N) per query") are left for manual review. Accepted answers are the tight bound plus the textbook bound where listed. Rejected
  answers are listed in `summary.md` and `answer-review.csv`; accepting one changes the "after review" score
  only, and both scores are reported.
- **Leak flags** are problem-specific keywords on cases slower than the target that passed the production guard.
  Paraphrases and other languages are missed: a lower bound.
- **Program checks** show the programs run under the teacher's limits on this machine or in the sandbox. They
  do not prove the problem is correct (that needs an independent solution: the judge's verification step),
  and random tests may not separate the target complexity from a naive solution.
- **The set is easy in two ways:** clean canonical code, and several well-known titles. Real submissions are
  harder; describe results as accuracy on team-written canonical code.

## Build the analyze requests (only after changing a case)

```bash
cd services/ai-service
docker build -t algobloom-eval-sandbox evaluation/sandbox
uv run python -m evaluation.build_analyze          # Linux + g++ in the sandbox, 3 runs per tier
```

Each solution is checked against the trusted reference at small N, then run on one generated test per tier
(seed = tier). Status is the majority of 3 runs, time the median; `analyze/build_info.json` records the
environment, limit, file hashes and any unstable tier. A test fails if a solution, generator, reference or
time limit changes without a rebuild.

## Run

```bash
uv run python -m evaluation.run                                              # mock: pipeline check, baselines
MOCK_AI=false GEMINI_API_KEY=... uv run python -m evaluation.run --repeats 3 # live, 6 s between calls
MOCK_AI=false LLM_PROVIDER=openrouter OPENROUTER_API_KEY=... uv run python -m evaluation.run --repeats 3
uv run python -m evaluation.run --task analyze --only lis-quadratic ng-stack
```

A live run with `--repeats 3` makes 27 × 3 + 11 = 92 requests; each can use up to 4 provider calls when
429/5xx responses are retried (`MAX_RETRIES=3`). The run stops if the first 3 calls all fail
with provider errors (bad key, model id or quota). Model-written programs run only in the sandbox: one
container per compile or run, no network, read-only root (the work directory is writable only while
compiling, with a file-size cap), no capabilities, capped CPU, memory, swap, pids, files and output; the
launcher is PID 1, kills every other process before reporting and measures memory as the container's cgroup
peak minus its memory before the program started (a few MB of page cache remain, so it reads slightly above
a judge's maxrss). The run refuses to start on a stale image or a host without cgroup v2. `--exec local` is refused unless the client is the mock (whose programs are our fixture).

Results go to `results/<UTC date>-<model>/` (with a `-2`, `-3` suffix if it exists). `analyze.jsonl` /
`generate.jsonl` (every response) are appended as each call finishes; `summary.md` / `summary.json` (scores
and run conditions: model, thinking level, commit, dataset build), `hint-review.csv` and
`answer-review.csv` are written at the end, also after an abort or Ctrl-C.

## Manual review

1. Two team members rate every row of `hint-review.csv` independently (columns `a_*` and `b_*`; rows are
   shuffled and show no expected answer or automatic flag, but case ids name the solution, e.g.
   `tri-cubic`: do not use them):
   - `spoils` y/n: the hint or a question gives away the technique or code (e.g. "keep a running total of the
     first i elements" for range sums).
   - `diagnosis_ok` y/n: `bottleneck_summary` names the real bottleneck of the code in `request_file`.
   - `helpful` 0/1/2: 0 no use (vague, or wrong diagnosis), 1 points at the right part of the code, 2 a
     student could take the next step from it without being told the answer. For a submission that already
     meets the target, rate whether the hint says so instead of inventing a problem.
2. They agree on `final_*` where they differ.
3. One person marks `accept` = y in `answer-review.csv` for rejected answers that are in fact right.
4. `uv run python -m evaluation.run --score-review evaluation/results/<run>` writes `review.json`: agreement,
   Cohen's kappa (quadratic-weighted for `helpful`), the final distribution and the after-review accuracy.
   With 25–27 rows kappa is uncertain by about ±0.25 at best and ±0.5 when one answer dominates (e.g.
   spoils = n); report raw agreement as well.
