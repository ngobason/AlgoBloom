# Recorded runs

Each directory is one run of `evaluation.run` (conditions, commit and dataset build in `summary.md`).
Live runs use only the team-written cases in `evaluation/`, never student code. No keys are stored here.

| Directory | Provider / model | What it shows |
|---|---|---|
| `2026-11-30-gemini-2.5-flash` | Gemini direct | First live analyze call (1 case): `x-goog-api-key` and `responseJsonSchema` work with `generateContent` |
| `2026-11-30-gemini-3.5-flash-lite-2` | Gemini direct | First live generate call: a root `anyOf` schema (problem or `unsatisfiable`) is accepted; the impossible probe is refused |
| `2026-11-30-google_gemini-3.8-flash` | OpenRouter | Analyze 27 cases × 3, **before** the hint review (commit b9122e8): 81/81 correct, leak flags 5/17. Generate stopped after 3 timeouts at the 90 s deadline |
| `2026-11-30-google_gemini-3.8-flash-2` | OpenRouter | Generate 10 requests + 1 probe, 300 s deadline: 9/10 pass all 7 checks (6 run programs in the sandbox), probe refused, p50 146 s / p95 250 s |
| `2026-11-30-google_gemini-3.8-flash-3` | OpenRouter | Analyze 27 cases × 3 **with** the hint review (commit 528e56e, 60 s deadline): 79/81 answered, all correct; leak flags 0/17 in run 1 |
| `2026-12-01-mock-fixture-v1` | Mock | Pipeline check and baseline; not model quality |
| `2026-12-01-prompt-injection` | OpenRouter | 3 injected submissions with the hint review on |

`gemini-3.8-flash` on the Gemini Free Tier answered 403/429/503 on 2026-11-30 (seen in the terminal, no log kept), so the 3.8 runs go through
OpenRouter (`LLM_PROVIDER=openrouter`). Leak flags are a keyword lower bound; the two-person review of
`hint-review.csv` has not been done yet.
