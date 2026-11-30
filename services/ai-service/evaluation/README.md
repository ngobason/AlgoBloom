# Offline evaluation of AI output quality

Measures what the tests cannot: whether the model's answers are right. The cases are written by the
team; never add real student code (Gemini Free Tier terms allow Google to use submitted content).

## What is measured

| Endpoint | Set | Metrics |
|---|---|---|
| analyze-complexity | 27 team-written solutions over 10 problems (`analyze/`), Big-O known, timings measured | Big-O correct (overall, by verdict, slower-than-target / optimal / tricky, where the verdict-only rule is wrong), outcomes (guard blocks, 502, provider errors), hints with leak flags, latency |
| generate-problem | 10 tag/difficulty requests and 1 refusal probe (`generate/requests.json`) | valid problem returned, generator runs on all tiers and is deterministic, reference compiles, matches samples and runs every tier within its limit, latency |

Every rate is reported with a 95% Wilson interval; with about 25 cases the interval is roughly ±20 points,
so small differences between runs mean nothing. Two no-model baselines are scored on the same cases:
"always O(N^2)" and a rule that reads only the verdict and the first TLE tier. A model adds value only
where it beats them, mainly on the "verdict rule wrong" group.

Limits:
- The Big-O matcher normalises notation only; answers marked wrong are listed in `summary.md` for a
  manual check.
- Leak flags are case-specific keywords on cases slower than the target. Paraphrases and other languages
  are missed, so the rate is a lower bound; hint quality needs the manual rating below.
- Passing the program checks does not prove a generated problem is correct: that needs an independent
  solution (the judge's verification step).
- The solutions are clean, canonical code and several titles are well known; real submissions are harder.

## Build the analyze requests (only after changing a case)

```bash
cd services/ai-service
docker build -t algobloom-eval-sandbox evaluation/sandbox
uv run python -m evaluation.build_analyze          # Linux + g++ in the sandbox, 3 runs per tier
```

Each solution is checked against the trusted reference at small N, then run on one generated test per
tier (seed = tier). Status is the majority of 3 runs, time the median; `analyze/build_info.json` records
the environment, limit, file hashes and any unstable tier. A test fails if a solution changes without a
rebuild.

## Run

```bash
uv run python -m evaluation.run                                   # mock: pipeline check and baselines
MOCK_AI=false GEMINI_API_KEY=... uv run python -m evaluation.run  # live; 6 s between calls by default
uv run python -m evaluation.run --task analyze --only lis-quadratic ng-stack
```

Model-written programs run only in the sandbox container (no network, read-only, 1 CPU, 1 GB, non-root),
unless the client is the mock or `--exec local` is given. A full live run is about 38 model calls.

Results go to `results/<date>-<model>/`: `summary.md` / `summary.json` (scores and run conditions:
model, thinking level, commit, dataset build), `analyze.jsonl` / `generate.jsonl` (every response),
and `hint-review.csv`.

## Rate the hints

Two team members fill the `rating` column of `hint-review.csv` independently (0 = spoils the solution,
1 = unhelpful, 2 = useful nudge without spoiling), then:

```bash
uv run python -m evaluation.run --score-ratings evaluation/results/<run>/hint-review.csv
```
