"""Run the evaluation sets through the real agents and write a scored report.

Usage (from services/ai-service):
    uv run python -m evaluation.run                       # MOCK_AI from the environment / .env
    MOCK_AI=false GEMINI_API_KEY=... uv run python -m evaluation.run --repeats 3
    MOCK_AI=false LLM_PROVIDER=openrouter OPENROUTER_API_KEY=... uv run python -m evaluation.run --repeats 3
    uv run python -m evaluation.run --score-review evaluation/results/<run>

The agents are the same objects the HTTP routes use (prompt, retry, schema check, hint guard).
Model-written programs run only in the sandbox
(one container per program, see sandbox.py); --exec local is allowed only with the mock, whose
programs are our own fixture. Results are written as they come in, so a crash or Ctrl-C keeps
what was already paid for.
"""

import argparse
import asyncio
import csv
import json
import os
import platform
import random
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app.agents import ComplexityAnalyzer, ProblemGenerator
from app.config import Settings
from app.errors import AIServiceError
from app.llm_client import RetryPolicy
from app.llm_client.mock import MOCK_MODEL_VERSION
from app.main import _default_llm
from evaluation import checks, sandbox, scoring

HERE = Path(__file__).resolve().parent
ANALYZE = HERE / "analyze"
GENERATE = HERE / "generate" / "requests.json"
# The first calls failing like this means a bad key, model id or quota: stop instead of scoring 0%.
PROVIDER_CODES = {"INTERNAL_ERROR", "UPSTREAM_UNAVAILABLE", "UPSTREAM_RATE_LIMITED", "UPSTREAM_TIMEOUT"}
ABORT_AFTER = 3


class Aborted(Exception):
    pass


def git_state() -> str:
    try:
        commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                                cwd=HERE, check=True).stdout.strip()
        # The whole service (prompts, agents) shapes the answers, not just evaluation/.
        dirty = subprocess.run(["git", "status", "--porcelain", "--", ".", ":(exclude)evaluation/results"],
                               capture_output=True, text=True, cwd=HERE.parent, check=True).stdout.strip()
        return commit + ("-dirty" if dirty else "")
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


def _error(exc: Exception) -> dict[str, Any]:
    if isinstance(exc, AIServiceError):
        return {"code": exc.code.value, "message": exc.message,
                "details": [{"field": d.field, "reason": d.reason} for d in exc.details]}
    return {"code": "HARNESS_EXCEPTION", "message": type(exc).__name__, "details": []}


async def _call(agent, request: dict) -> dict[str, Any]:
    start = time.perf_counter()
    try:
        outcome: dict[str, Any] = {"response": await agent.run(request)}
    except Exception as exc:  # recorded per case; the run continues
        outcome = {"error": _error(exc)}
    outcome["latency_ms"] = round((time.perf_counter() - start) * 1000)
    return outcome


def _check_abort(records: list[dict]) -> None:
    if len(records) == ABORT_AFTER and all(r["outcome"] in PROVIDER_CODES for r in records):
        codes = ", ".join(sorted({r["outcome"] for r in records}))
        raise Aborted(f"the first {ABORT_AFTER} calls failed ({codes}); check the key, model id and quota")


def exec_mode(requested: str, model_version: str) -> str:
    mock = model_version == MOCK_MODEL_VERSION
    if requested == "local" and not mock:
        raise SystemExit("--exec local would run model-written code without isolation; use docker (or skip)")
    if requested != "auto":
        return requested
    return "local" if mock else "docker"


def _out_dir(base: Path, model_version: str) -> Path:
    stem = f"{datetime.now(UTC):%Y-%m-%d}-{model_version.replace('/', '_').replace(':', '_')}"
    path, i = base / stem, 2
    while path.exists():
        path, i = base / f"{stem}-{i}", i + 1
    path.mkdir(parents=True)
    return path


def _append(path: Path, record: dict) -> None:
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")


def analyze_items(only: set[str] | None) -> list[tuple[dict, dict]]:
    cases = json.loads((ANALYZE / "cases.json").read_text(encoding="utf-8"))
    return [(c, json.loads((ANALYZE / "requests" / f"{c['id']}.json").read_text(encoding="utf-8")))
            for c in cases if not only or c["id"] in only]


def generate_items(only: set[str] | None) -> list[dict]:
    return [x for x in json.loads(GENERATE.read_text(encoding="utf-8")) if not only or x["id"] in only]


async def run_analyze(agent, items, delay: float, repeats: int, out: Path, records: list[dict]) -> None:
    problems = json.loads((ANALYZE / "problems.json").read_text(encoding="utf-8"))
    for run in range(1, repeats + 1):
        for case, request in items:
            if records and delay:
                await asyncio.sleep(delay)
            before = dict(agent.stats)
            outcome = await _call(agent, request)
            outcome["verdict"] = request["verdict"]
            record = scoring.analyze_record(case, problems[case["problem"]], outcome, request) | {"run": run}
            if agent.review_hints and agent.stats["reviewed"] > before["reviewed"]:
                record["hint_rewritten"] = agent.stats["rewritten"] > before["rewritten"]
            records.append(record)
            _append(out / "analyze.jsonl", record)
            print(f"analyze  r{run} {case['id']:<26} {record['outcome']:<22} {record['detected'] or '-':<16} "
                  f"{'correct' if record['correct'] else 'wrong'}", flush=True)
            _check_abort(records)


async def run_generate(agent, items, delay: float, mode: str, out: Path, records: list[dict]) -> None:
    runner = sandbox.DockerRunner if mode == "docker" else sandbox.LocalRunner
    for i, item in enumerate(items):
        if i and delay:
            await asyncio.sleep(delay)
        outcome = await _call(agent, item["request"])
        result = None
        if "response" in outcome and mode != "skip":
            try:
                result = await asyncio.to_thread(checks.check_problem, outcome["response"], item["request"], runner)
            except Exception as exc:  # the harness or sandbox failed, not the model: reported apart
                result = {"check_error": f"{type(exc).__name__}: {exc}"[:300]}
        record = scoring.generate_record(item, outcome, result)
        records.append(record)
        _append(out / "generate.jsonl", record)
        passed = sum(bool(result.get(c)) for c in checks.CHECKS) if result else 0
        print(f"generate {item['id']:<30} {record['outcome']:<22} checks {passed}/{len(checks.CHECKS)}", flush=True)
        _check_abort(records)


def write_review_sheets(out: Path, records: list[dict], items: list[tuple[dict, dict]]) -> None:
    """hint-review.csv (two raters, shuffled, no auto flags or expected answer, to avoid anchoring)
    and answer-review.csv (answers the matcher marked wrong, for a person to accept or not)."""
    first = [r for r in records if r.get("run", 1) == 1 and r["outcome"] == "ok"]
    titles = {c["id"]: req["problem_title"] for c, req in items}
    rows = list(first)
    random.Random(0).shuffle(rows)
    rating_cols = [f"{who}_{item}" for who in ("a", "b", "final") for item in scoring.RATING_ITEMS]
    with (out / "hint-review.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["id", "problem_title", "request_file", "bottleneck_summary", "socratic_hint",
                         "guiding_questions", *rating_cols, "note"])
        for r in rows:
            resp = r["response"]
            writer.writerow([r["id"], titles.get(r["id"], ""), f"evaluation/analyze/requests/{r['id']}.json",
                             resp["bottleneck_summary"], resp["socratic_hint"], " | ".join(resp["guiding_questions"]),
                             *[""] * len(rating_cols), ""])
    with (out / "answer-review.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["id", "detected", "expected", "accept", "reviewer", "note"])
        for r in first:
            if not r["correct"]:
                writer.writerow([r["id"], r["detected"], " / ".join(r["expected"]), "", "", ""])


def _pct(r: dict | None) -> str:
    if not r or not r["of"]:
        return "-"
    low, high = r["ci95"]
    return f"{r['count']}/{r['of']} ({r['pct']}%, {low}–{high}%)"


def _latency(lat: dict) -> str:
    return "-" if not lat["n"] else f"{lat['p50_ms']} ms / {lat['p95_ms']} ms (n={lat['n']})"


def render_markdown(conditions: dict, analyze: dict | None, runs: dict | None, generate: dict | None) -> str:
    lines = ["# AI evaluation run", "", "## Conditions", "", "| Key | Value |", "|---|---|"]
    lines += [f"| {k} | {v} |" for k, v in conditions.items()]
    if conditions.get("model_version") == MOCK_MODEL_VERSION:
        lines += ["", "> Mock client: every answer is the same fixture. These numbers check the pipeline and give",
                  "> the constant-answer baseline; they are not evidence of model quality."]
    if conditions.get("aborted"):
        lines += ["", f"> Run stopped early: {conditions['aborted']}. Numbers cover only the calls made."]
    if analyze:
        lines += ["", "## analyze-complexity", "",
                  f"{analyze['cases']} cases, {analyze['answered']} answered (run 1). Cells: correct/total "
                  "(%, 95% Wilson interval). Failed calls count as wrong, including answers blocked by the hint guard or "
                  "review (the student sees no answer).", "",
                  "| Group | Model | " + " | ".join(f"Baseline: {b}" for b in scoring.BASELINES) + " |",
                  "|---|---|" + "---|" * len(scoring.BASELINES)]
        for name, row in analyze["by_group"].items():
            lines.append(f"| {name} | {_pct(row['model'])} | "
                         + " | ".join(_pct(row.get(b)) for b in scoring.BASELINES) + " |")
        if analyze["vs_verdict_rule"]:
            m = analyze["vs_verdict_rule"]
            lines += ["", f"Paired with the verdict rule on the same cases: model right where the rule is wrong "
                          f"{m['only_model_right']}, the reverse {m['only_baseline_right']}, exact McNemar p = "
                          f"{m['p_value']}. Cases where the rule is wrong: {', '.join(analyze['rule_wrong_cases'])}."]
        if runs and (runs["runs"] > 1 or runs["incomplete_runs"]):
            lines += ["", f"Across {runs['runs']} complete runs of {runs['cases_per_run']} cases: accuracy "
                          f"{runs['accuracy_pct_per_run']} % (mean {runs['mean_pct']}%); cases whose result changed: "
                          f"{', '.join(runs['cases_changing_between_runs']) or 'none'}. Tables above use run 1."
                          + (f" Incomplete runs left out: {runs['incomplete_runs']}." if runs["incomplete_runs"] else "")]
        lines += ["", "| Metric | Value |", "|---|---|"]
        lines += [f"| Outcome {k} | {v} |" for k, v in analyze["outcomes"].items()]
        lines += [f"| Hints with leak flags (slower-than-target cases that passed the guard; lower bound) | "
                  f"{_pct(analyze['hints_with_leak_flags'])} |"]
        if analyze.get("hints_rewritten"):
            lines += [f"| Hints sent back by the hint review for one rewrite (of reviewed calls) | "
                      f"{_pct(analyze['hints_rewritten'])} |"]
        lines += [f"| Latency p50 / p95 (answered) | {_latency(analyze['latency'])} |"]
        if analyze["wrong_answers"]:
            lines += ["", "Answers marked wrong (the matcher normalises notation only; accept true ones in "
                          "answer-review.csv):", ""]
            lines += [f"- `{w['id']}`: `{w['detected']}`, expected one of {', '.join(w['expected'])}"
                      for w in analyze["wrong_answers"]]
    if generate:
        lines += ["", "## generate-problem", "", "| Metric | Value (95% CI) |", "|---|---|",
                  f"| Requests (excluding probes) | {generate['requests']} |",
                  f"| Schema-valid problem returned (of requests) | {_pct(generate['schema_valid_problem'])} |",
                  f"| Refused a main request (over-refusal) | {generate['refused_main_requests']} |"]
        lines += [f"| Outcome {k} | {v} |" for k, v in generate["outcomes"].items()]
        lines += [f"| Programs checked | {generate['programs_checked']} |"]
        if generate["check_errors"]:
            lines += [f"| Harness/sandbox errors (not scored) | {', '.join(generate['check_errors'])} |"]
        lines += [f"| Check {k} (of checked problems) | {_pct(v)} |" for k, v in generate["checks"].items()]
        lines += [f"| Flag {k} true (heuristic) | {_pct(v)} |" for k, v in generate["flags_true"].items()]
        lines += [f"| All checks pass (of requests) | {_pct(generate['all_checks_pass_of_requests'])} |",
                  f"| Duplicate problems | {', '.join(generate['duplicates']) or 'none'} |"]
        lines += [f"| Probe {k} | {v} |" for k, v in generate["probes"].items()]
        lines += [f"| Latency p50 / p95 (answered) | {_latency(generate['latency'])} |"]
    if analyze:
        lines += ["", "Hint quality needs people: two raters fill a_* and b_* in hint-review.csv independently, "
                      "agree on final_*, then run `--score-review` on this directory."]
    return "\n".join(lines) + "\n"


def score_review(run_dir: Path) -> int:
    def read(name: str) -> list[dict[str, str]]:
        path = run_dir / name
        if not path.exists():
            return []
        with path.open(newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))

    review: dict[str, Any] = {"hints": scoring.summarize_ratings(read("hint-review.csv"))}
    analyze = run_dir / "analyze.jsonl"
    if analyze.exists():
        records = [json.loads(line) for line in analyze.read_text(encoding="utf-8").splitlines() if line]
        review["answers"] = scoring.summarize_answer_review([r for r in records if r.get("run", 1) == 1],
                                                            read("answer-review.csv"))
    (run_dir / "review.json").write_text(json.dumps(review, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(review, indent=2))
    return 0


async def main_async(args: argparse.Namespace) -> int:
    settings = Settings(internal_api_key=os.environ.get("INTERNAL_API_KEY") or "unused-by-evaluation")
    llm = _default_llm(settings)
    mode = exec_mode(args.exec, llm.model_version)
    only = set(args.only or [])
    a_items = analyze_items(only or None) if args.task in ("analyze", "all") else []
    g_items = generate_items(only or None) if args.task in ("generate", "all") else []
    if only:
        known = {c["id"] for c, _ in analyze_items(None)} | {x["id"] for x in generate_items(None)}
        if unknown := sorted(only - known):
            raise SystemExit(f"unknown ids: {', '.join(unknown)}")
    if g_items and mode == "docker" and (reason := sandbox.docker_available()):
        raise SystemExit(f"sandbox not ready: {reason}")
    delay = args.delay if args.delay is not None else (0.0 if settings.mock_ai else 6.0)
    build_info = json.loads((ANALYZE / "build_info.json").read_text(encoding="utf-8"))
    out = _out_dir(Path(args.out) if args.out else HERE / "results", llm.model_version)
    conditions: dict[str, Any] = {
        "model_version": llm.model_version,
        "provider": "mock" if settings.mock_ai else settings.llm_provider,
        "thinking_level": (settings.gemini_thinking_level or "provider default")
                          if settings.llm_provider == "gemini" else "provider default",
        "temperature": "provider default",
        "max_output_tokens": settings.gemini_max_output_tokens,
        "started_utc": datetime.now(UTC).isoformat(timespec="seconds"),
        "commit": git_state(),
        "max_retries": settings.max_retries,
        "hint_review": settings.hint_review,
        "deadline_ms": f"analyze {settings.analyze_deadline_ms}, generate {settings.generate_deadline_ms}",
        "delay_between_calls_s": delay,
        "analyze_repeats": args.repeats,
        "program_checks": mode,
        "analyze_timings": "; ".join(sorted({c["environment"] for c in build_info["cases"].values()}))
                           + f" (dataset build {build_info.get('commit', 'unknown')})",
        "python": platform.python_version(),
    }
    analyze_records: list[dict] = []
    generate_records: list[dict] = []
    try:
        if a_items:
            agent = ComplexityAnalyzer(llm, RetryPolicy(max_retries=settings.max_retries,
                                                        base_backoff_ms=settings.base_backoff_ms),
                                       settings.analyze_deadline_ms, review_hints=settings.hint_review)
            await run_analyze(agent, a_items, delay, args.repeats, out, analyze_records)
        if g_items:
            agent = ProblemGenerator(llm, RetryPolicy(max_retries=settings.max_retries,
                                                      base_backoff_ms=settings.base_backoff_ms),
                                     settings.generate_deadline_ms)
            await run_generate(agent, g_items, delay, mode, out, generate_records)
    except Aborted as exc:
        conditions["aborted"] = str(exc)
    except (KeyboardInterrupt, asyncio.CancelledError):
        conditions["aborted"] = "interrupted"
    except BaseException as exc:
        conditions["aborted"] = f"crashed: {type(exc).__name__}"
        raise
    finally:
        if hasattr(llm, "aclose"):
            await llm.aclose()
        conditions["finished_utc"] = datetime.now(UTC).isoformat(timespec="seconds")
        summary: dict[str, Any] = {"conditions": conditions}
        first_run = [r for r in analyze_records if r.get("run", 1) == 1]
        if first_run:
            summary["analyze"] = scoring.summarize_analyze(first_run)
            summary["analyze_runs"] = scoring.summarize_runs(analyze_records)
            write_review_sheets(out, analyze_records, a_items)
        if generate_records:
            summary["generate"] = scoring.summarize_generate(generate_records, checks.CHECKS, checks.FLAGS)
        (out / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        (out / "summary.md").write_text(render_markdown(conditions, summary.get("analyze"), summary.get("analyze_runs"),
                                                        summary.get("generate")), encoding="utf-8")
        print(f"\nwrote {out}")
    return 1 if conditions.get("aborted") else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline evaluation of the AI agents")
    parser.add_argument("--task", choices=("analyze", "generate", "all"), default="all")
    parser.add_argument("--only", nargs="*", help="case / request ids (default: all)")
    parser.add_argument("--repeats", type=int, default=1, help="analyze runs over the same cases (model randomness)")
    parser.add_argument("--exec", choices=("auto", "docker", "local", "skip"), default="auto",
                        help="where to run model-written programs (auto: local for the mock, else docker)")
    parser.add_argument("--delay", type=float, help="seconds between model calls (default: 0 mock, 6 live)")
    parser.add_argument("--out", help="results base directory (default: evaluation/results)")
    parser.add_argument("--score-review", metavar="RUN_DIR", help="summarise the filled review sheets and exit")
    args = parser.parse_args(argv)
    if args.score_review:
        return score_review(Path(args.score_review))
    if args.repeats < 1:
        parser.error("--repeats must be at least 1")
    return asyncio.run(main_async(args))


if __name__ == "__main__":
    sys.exit(main())
