"""Turn per-case outcomes into the numbers reported in summary.md (pure functions, no I/O)."""

import re
import statistics
from typing import Any

from evaluation.bigo import matches

HINT_FIELDS = ("socratic_hint", "guiding_questions")
RATINGS = {"0": "spoils", "1": "unhelpful", "2": "useful"}


def leak_flags(response: dict[str, Any], terms: list[str]) -> list[str]:
    """Case-specific spoiler words found in the hint; flags for manual review, not verdicts."""
    text = " ".join([response.get("socratic_hint", ""), *response.get("guiding_questions", [])])
    return [t for t in terms if re.search(rf"(?<![\w-]){re.escape(t)}", text, re.IGNORECASE)]


def analyze_record(case: dict, problem: dict, outcome: dict) -> dict:
    """outcome: {"response": dict} on 200, or {"error": {"code", "details"}}; plus latency_ms."""
    record = {"id": case["id"], "verdict": outcome.get("verdict"), "expected": case["expected"],
              "latency_ms": outcome.get("latency_ms")}
    if "response" in outcome:
        response = outcome["response"]
        record.update(
            outcome="ok",
            detected=response["detected_complexity"],
            correct=matches(response["detected_complexity"], case["expected"]),
            leak_flags=leak_flags(response, problem.get("leak_terms", [])),
            response=response,
        )
    else:
        error = outcome["error"]
        fields = [d.get("field", "") for d in error.get("details", [])]
        guard = error["code"] == "INVALID_MODEL_OUTPUT" and any(
            any(f.startswith(h) for h in HINT_FIELDS) for f in fields)
        record.update(outcome="guard_blocked" if guard else error["code"], detected=None, correct=False,
                      leak_flags=[], error=error)
    return record


def _rate(part: int, whole: int) -> dict[str, Any]:
    return {"count": part, "of": whole, "pct": round(100 * part / whole, 1) if whole else None}


def _latency(records: list[dict]) -> dict[str, Any]:
    values = sorted(r["latency_ms"] for r in records if r.get("outcome") == "ok" and r.get("latency_ms") is not None)
    if not values:
        return {"n": 0}
    p95 = values[min(len(values) - 1, round(0.95 * (len(values) - 1)))]
    return {"n": len(values), "p50_ms": round(statistics.median(values)), "p95_ms": round(p95), "max_ms": round(values[-1])}


def summarize_analyze(records: list[dict]) -> dict[str, Any]:
    n = len(records)
    ok = [r for r in records if r["outcome"] == "ok"]
    by_verdict = {}
    for verdict in sorted({r["verdict"] for r in records if r.get("verdict")}):
        group = [r for r in records if r.get("verdict") == verdict]
        by_verdict[verdict] = _rate(sum(r["correct"] for r in group), len(group))
    outcomes: dict[str, int] = {}
    for r in records:
        outcomes[r["outcome"]] = outcomes.get(r["outcome"], 0) + 1
    return {
        "cases": n,
        "complexity_correct": _rate(sum(r["correct"] for r in records), n),
        "complexity_correct_when_answered": _rate(sum(r["correct"] for r in ok), len(ok)),
        "complexity_correct_by_verdict": by_verdict,
        "outcomes": outcomes,
        "hints_with_leak_flags": _rate(sum(bool(r["leak_flags"]) for r in ok), len(ok)),
        "latency": _latency(records),
    }


def generate_record(item: dict, outcome: dict, checks: dict | None) -> dict:
    record = {"id": item["id"], "probe": bool(item.get("probe")), "latency_ms": outcome.get("latency_ms")}
    if "response" in outcome:
        record.update(outcome="ok", checks=checks, response=outcome["response"])
    else:
        record.update(outcome=outcome["error"]["code"], checks=None, error=outcome["error"])
    return record


def summarize_generate(records: list[dict], check_names: tuple[str, ...]) -> dict[str, Any]:
    main = [r for r in records if not r["probe"]]
    ok = [r for r in main if r["outcome"] == "ok"]
    checked = [r for r in ok if r["checks"]]
    outcomes: dict[str, int] = {}
    for r in main:
        outcomes[r["outcome"]] = outcomes.get(r["outcome"], 0) + 1
    summary = {
        "requests": len(main),
        "valid_problem": _rate(len(ok), len(main)),
        "outcomes": outcomes,
        "programs_checked": len(checked),
        "checks": {name: _rate(sum(bool(r["checks"].get(name)) for r in checked), len(checked))
                   for name in check_names},
        "all_checks_pass": _rate(sum(all(r["checks"].get(c) for c in check_names) for r in checked), len(main)),
        "probes": {r["id"]: r["outcome"] for r in records if r["probe"]},
        "latency": _latency(main),
    }
    return summary


def summarize_ratings(rows: list[dict[str, str]]) -> dict[str, Any]:
    """rows from hint-review.csv; rating 0 = spoils the solution, 1 = unhelpful, 2 = useful."""
    rated = [r for r in rows if r.get("rating", "").strip() in RATINGS]
    counts = {label: sum(r["rating"].strip() == key for r in rated) for key, label in RATINGS.items()}
    return {"rated": len(rated), "of": len(rows),
            **{label: _rate(c, len(rated)) for label, c in counts.items()}}
