"""Run the evaluation sets through the real agents and write a scored report.

Usage (from services/ai-service):
    uv run python -m evaluation.run                       # MOCK_AI from the environment / .env
    MOCK_AI=false GEMINI_API_KEY=... uv run python -m evaluation.run --task analyze --delay 6
    uv run python -m evaluation.run --score-ratings evaluation/results/<run>/hint-review.csv

The agents are the same objects the HTTP routes use (prompt, retry, schema check, hint guard),
so a 502 here is a 502 a student would get. Model-written programs are only executed inside the
sandbox container (--exec docker), unless the client is the mock (our own fixture) or --exec
local is given explicitly. Results go to evaluation/results/<date>-<model>/.
"""

import argparse
import asyncio
import csv
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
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
from evaluation import checks, scoring

HERE = Path(__file__).resolve().parent
ANALYZE = HERE / "analyze"
SANDBOX_IMAGE = "algobloom-eval-sandbox"
_SANDBOX_FILES = ("__init__.py", "programs.py", "checks.py")


def git_state() -> str:
    try:
        commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                                cwd=HERE, check=True).stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain", "--", "."], capture_output=True, text=True,
                               cwd=HERE.parent, check=True).stdout.strip()
        return commit + ("-dirty" if dirty else "")
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


def _error(exc: Exception) -> dict[str, Any]:
    if isinstance(exc, AIServiceError):
        return {"code": exc.code.value, "message": exc.message,
                "details": [{"field": d.field, "reason": d.reason} for d in exc.details]}
    return {"code": "INTERNAL_ERROR", "message": type(exc).__name__, "details": []}


async def _call(agent, request: dict) -> dict[str, Any]:
    start = time.perf_counter()
    try:
        outcome: dict[str, Any] = {"response": await agent.run(request)}
    except Exception as exc:  # recorded per case; the run continues
        outcome = {"error": _error(exc)}
    outcome["latency_ms"] = round((time.perf_counter() - start) * 1000)
    return outcome


def check_in_sandbox(problem: dict) -> dict:
    """Run evaluation.checks inside the sandbox image: no network, read-only, limited resources."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        pkg = root / "evaluation"
        pkg.mkdir()
        for name in _SANDBOX_FILES:
            shutil.copyfile(HERE / name, pkg / name)
        (root / "problem.json").write_text(json.dumps(problem), encoding="utf-8")
        for path in [root, pkg, *pkg.iterdir(), root / "problem.json"]:
            path.chmod(0o755 if path.is_dir() else 0o644)  # the container user is not the file owner
        proc = subprocess.run(
            ["docker", "run", "--rm", "--network", "none", "--read-only", "--tmpfs", "/tmp:rw,exec,size=512m",
             "--cpus", "1", "--memory", "1g", "--pids-limit", "128", "--cap-drop", "ALL",
             "--security-opt", "no-new-privileges", "-e", "PYTHONDONTWRITEBYTECODE=1", "-e", "TMPDIR=/tmp",
             "-v", f"{root}:/w:ro", "-w", "/w", SANDBOX_IMAGE, "python", "-m", "evaluation.checks", "/w/problem.json"],
            capture_output=True, text=True, timeout=600, check=False)
    if proc.returncode != 0:
        return {name: False for name in checks.CHECKS} | {"notes": {"sandbox": proc.stderr[-300:]}}
    return json.loads(proc.stdout)


def _exec_mode(requested: str, model_version: str) -> str:
    if requested != "auto":
        return requested
    return "local" if model_version == MOCK_MODEL_VERSION else "docker"


def _out_dir(base: Path, model_version: str) -> Path:
    stem = f"{datetime.now(UTC):%Y-%m-%d}-{model_version}"
    path, i = base / stem, 2
    while path.exists():
        path, i = base / f"{stem}-{i}", i + 1
    path.mkdir(parents=True)
    return path


def _write_jsonl(path: Path, records: list[dict]) -> None:
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in records), encoding="utf-8")


def _write_hint_review(path: Path, records: list[dict]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["id", "verdict", "expected", "detected", "socratic_hint", "guiding_questions",
                         "auto_flags", "rating", "note"])
        for r in records:
            if r["outcome"] != "ok":
                continue
            resp = r["response"]
            writer.writerow([r["id"], r["verdict"], " / ".join(r["expected"]), r["detected"], resp["socratic_hint"],
                             " | ".join(resp["guiding_questions"]), "n/a (already optimal)" if r["leak_flags"] is None else ", ".join(r["leak_flags"]), "", ""])


def analyze_items(only: list[str] | None) -> list[tuple[dict, dict]]:
    cases = json.loads((ANALYZE / "cases.json").read_text(encoding="utf-8"))
    return [(c, json.loads((ANALYZE / "requests" / f"{c['id']}.json").read_text(encoding="utf-8")))
            for c in cases if not only or c["id"] in only]


async def run_analyze(agent, only: list[str] | None, delay: float) -> list[dict]:
    problems = json.loads((ANALYZE / "problems.json").read_text(encoding="utf-8"))
    records = []
    for i, (case, request) in enumerate(analyze_items(only)):
        if i and delay:
            await asyncio.sleep(delay)
        outcome = await _call(agent, request)
        outcome["verdict"] = request["verdict"]
        record = scoring.analyze_record(case, problems[case["problem"]], outcome, request)
        records.append(record)
        print(f"analyze  {case['id']:<26} {record['outcome']:<22} {record['detected'] or '-':<14} "
              f"{'correct' if record['correct'] else 'wrong'}", flush=True)
    return records


async def run_generate(agent, only: list[str] | None, delay: float, exec_mode: str) -> list[dict]:
    items = json.loads((HERE / "generate" / "requests.json").read_text(encoding="utf-8"))
    records = []
    for i, item in enumerate(x for x in items if not only or x["id"] in only):
        if i and delay:
            await asyncio.sleep(delay)
        outcome = await _call(agent, item["request"])
        result = None
        if "response" in outcome and exec_mode != "skip":
            problem = outcome["response"]
            result = (check_in_sandbox(problem) if exec_mode == "docker"
                      else await asyncio.to_thread(checks.check_problem, problem))
        record = scoring.generate_record(item, outcome, result)
        records.append(record)
        passed = sum(bool(result.get(c)) for c in checks.CHECKS) if result else 0
        print(f"generate {item['id']:<30} {record['outcome']:<22} checks {passed}/{len(checks.CHECKS)}", flush=True)
    return records


def _pct(rate: dict) -> str:
    if not rate["of"]:
        return "-"
    low, high = rate["ci95"]
    return f"{rate['count']}/{rate['of']} ({rate['pct']}%, {low}–{high}%)"


def render_markdown(conditions: dict, analyze: dict | None, generate: dict | None) -> str:
    lines = ["# AI evaluation run", "", "## Conditions", "", "| Key | Value |", "|---|---|"]
    lines += [f"| {k} | {v} |" for k, v in conditions.items()]
    if conditions.get("model_version") == MOCK_MODEL_VERSION:
        lines += ["", "> Mock client: every answer is the same fixture. These numbers check the pipeline and give",
                  "> the constant-answer baseline; they are not evidence of model quality."]
    if analyze:
        lines += ["", "## analyze-complexity", "", "| Metric | Value (95% CI) |", "|---|---|",
                  f"| Cases | {analyze['cases']} |",
                  f"| Big-O correct (all cases) | {_pct(analyze['complexity_correct'])} |",
                  f"| Big-O correct (answered) | {_pct(analyze['complexity_correct_when_answered'])} |"]
        lines += [f"| Big-O correct, {g} | {_pct(r)} |" for g, r in analyze["complexity_correct_by_group"].items()]
        lines += [f"| Baseline: {b} | {_pct(r)} |" for b, r in analyze["baselines"].items()]
        lines += [f"| Outcome {k} | {v} |" for k, v in sorted(analyze["outcomes"].items())]
        lines += [f"| Hints with leak flags (slower-than-target cases; lower bound) | "
                  f"{_pct(analyze['hints_with_leak_flags'])} |",
                  f"| Latency p50 / p95 (answered) | {_latency(analyze['latency'])} |"]
        if analyze["wrong_answers"]:
            lines += ["", "Answers marked wrong (check by hand: the matcher normalises notation only):", ""]
            lines += [f"- `{w['id']}`: `{w['detected']}`, expected one of {', '.join(w['expected'])}"
                      for w in analyze["wrong_answers"]]
    if generate:
        lines += ["", "## generate-problem", "", "| Metric | Value (95% CI) |", "|---|---|",
                  f"| Requests (excluding probes) | {generate['requests']} |",
                  f"| Valid problem returned | {_pct(generate['valid_problem'])} |"]
        lines += [f"| Outcome {k} | {v} |" for k, v in sorted(generate["outcomes"].items())]
        lines += [f"| Check {k} | {_pct(v)} |" for k, v in generate["checks"].items()]
        lines += [f"| All program checks pass (of all requests) | {_pct(generate['all_checks_pass'])} |"]
        lines += [f"| Probe {k} | {v} |" for k, v in generate["probes"].items()]
        lines += [f"| Latency p50 / p95 (answered) | {_latency(generate['latency'])} |"]
    if analyze:
        lines += ["", "Hint quality needs a manual rating: fill the `rating` column of hint-review.csv",
                  "(0 = spoils the solution, 1 = unhelpful, 2 = useful), then run `--score-ratings`."]
    return "\n".join(lines) + "\n"


def _latency(lat: dict) -> str:
    return "-" if not lat["n"] else f"{lat['p50_ms']} ms / {lat['p95_ms']} ms (n={lat['n']})"


def score_ratings(path: Path) -> int:
    with path.open(newline="", encoding="utf-8") as f:
        summary = scoring.summarize_ratings(list(csv.DictReader(f)))
    (path.parent / "ratings.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


async def main_async(args: argparse.Namespace) -> int:
    settings = Settings(internal_api_key=os.environ.get("INTERNAL_API_KEY") or "unused-by-evaluation")
    llm = _default_llm(settings)
    policy = RetryPolicy(max_retries=settings.max_retries, base_backoff_ms=settings.base_backoff_ms)
    exec_mode = _exec_mode(args.exec, llm.model_version)
    if exec_mode == "local" and llm.model_version != MOCK_MODEL_VERSION and args.task != "analyze":
        print("warning: model-written programs will run on this machine without isolation", file=sys.stderr)
    delay = args.delay if args.delay is not None else (0.0 if settings.mock_ai else 6.0)
    build_info = json.loads((ANALYZE / "build_info.json").read_text(encoding="utf-8"))
    conditions = {
        "model_version": llm.model_version,
        "thinking_level": settings.gemini_thinking_level or "provider default",
        "max_output_tokens": settings.gemini_max_output_tokens,
        "started_utc": datetime.now(UTC).isoformat(timespec="seconds"),
        "commit": git_state(),
        "max_retries": settings.max_retries,
        "delay_between_calls_s": delay,
        "program_checks": exec_mode,
        "analyze_timings": "; ".join(sorted({c["environment"] for c in build_info["cases"].values()}))
                           + f" (dataset build {build_info.get('commit', 'unknown')})",
        "python": platform.python_version(),
    }
    analyze_records = generate_records = None
    try:
        if args.task in ("analyze", "all"):
            agent = ComplexityAnalyzer(llm, policy, settings.analyze_deadline_ms)
            analyze_records = await run_analyze(agent, args.only, delay)
        if args.task in ("generate", "all"):
            agent = ProblemGenerator(llm, policy, settings.generate_deadline_ms)
            generate_records = await run_generate(agent, args.only, delay, exec_mode)
    finally:
        if hasattr(llm, "aclose"):
            await llm.aclose()
    conditions["finished_utc"] = datetime.now(UTC).isoformat(timespec="seconds")

    out = _out_dir(Path(args.out) if args.out else HERE / "results", llm.model_version)
    summary: dict[str, Any] = {"conditions": conditions}
    if analyze_records is not None:
        _write_jsonl(out / "analyze.jsonl", analyze_records)
        _write_hint_review(out / "hint-review.csv", analyze_records)
        summary["analyze"] = scoring.summarize_analyze(analyze_records,
                                                       scoring.score_baselines(analyze_items(args.only)))
    if generate_records is not None:
        _write_jsonl(out / "generate.jsonl", generate_records)
        summary["generate"] = scoring.summarize_generate(generate_records, checks.CHECKS)
    (out / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (out / "summary.md").write_text(render_markdown(conditions, summary.get("analyze"), summary.get("generate")),
                                    encoding="utf-8")
    print(f"\nwrote {out}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline evaluation of the AI agents")
    parser.add_argument("--task", choices=("analyze", "generate", "all"), default="all")
    parser.add_argument("--only", nargs="*", help="case / request ids (default: all)")
    parser.add_argument("--exec", choices=("auto", "docker", "local", "skip"), default="auto",
                        help="where to run model-written programs (auto: local for the mock, else docker)")
    parser.add_argument("--delay", type=float, help="seconds between model calls (default: 0 mock, 6 live)")
    parser.add_argument("--out", help="results base directory (default: evaluation/results)")
    parser.add_argument("--score-ratings", metavar="CSV", help="summarise a filled hint-review.csv and exit")
    args = parser.parse_args(argv)
    if args.score_ratings:
        return score_ratings(Path(args.score_ratings))
    return asyncio.run(main_async(args))


if __name__ == "__main__":
    sys.exit(main())
