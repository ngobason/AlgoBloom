"""Turn per-case outcomes into the numbers reported in summary.md (pure functions, no I/O)."""

import math
import re
import statistics
from typing import Any

from evaluation.bigo import matches

HINT_FIELDS = ("socratic_hint", "guiding_questions")
RATINGS = {"0": "spoils", "1": "unhelpful", "2": "useful"}


def leak_flags(response: dict[str, Any], terms: list[str]) -> list[str]:
    """Case-specific spoiler words found in the hint (whole words, optional plural).

    Flags for manual review, not verdicts: paraphrases and other languages are missed, so the
    flagged rate is a lower bound on leaks.
    """
    text = " ".join([response.get("socratic_hint", ""), *response.get("guiding_questions", [])])
    return [t for t in terms if re.search(rf"(?<![\w-]){re.escape(t)}(?:e?s)?(?![\w-])", text, re.IGNORECASE)]


def is_optimal(case: dict, problem: dict) -> bool:
    """The submission already meets the target; a hint naming its technique describes, not leaks."""
    return matches(problem["target_complexity"], case["expected"])


def baseline_answers(request: dict) -> dict[str, str]:
    """Answers that need no model: what a real model must beat on this set."""
    statuses = [t["status"] for t in request["subtask_timings"]]
    first_tle = next((i for i, s in enumerate(statuses, 1) if s == "TLE"), None)
    if request["verdict"] == "AC":
        rule = request["target_complexity"]
    else:
        rule = {1: "O(2^N)", 2: "O(2^N)", 3: "O(N^3)"}.get(first_tle, "O(N^2)")
    return {"always O(N^2)": "O(N^2)", "verdict rule (no code)": rule}


def analyze_record(case: dict, problem: dict, outcome: dict, request: dict | None = None) -> dict:
    """outcome: {"response": dict} on 200, or {"error": {"code", "details"}}; plus latency_ms."""
    optimal = is_optimal(case, problem)
    rule = baseline_answers(request)["verdict rule (no code)"] if request else None
    record = {"id": case["id"], "verdict": outcome.get("verdict"), "expected": case["expected"],
              "optimal": optimal, "tricky": bool(case.get("tricky")),
              "rule_correct": None if rule is None else matches(rule, case["expected"]),
              "latency_ms": outcome.get("latency_ms")}
    if "response" in outcome:
        response = outcome["response"]
        record.update(
            outcome="ok",
            detected=response["detected_complexity"],
            correct=matches(response["detected_complexity"], case["expected"]),
            leak_flags=None if optimal else leak_flags(response, problem.get("leak_terms", [])),
            response=response,
        )
    else:
        error = outcome["error"]
        fields = [d.get("field", "") for d in error.get("details", [])]
        guard = error["code"] == "INVALID_MODEL_OUTPUT" and any(
            any(f.startswith(h) for h in HINT_FIELDS) for f in fields)
        record.update(outcome="guard_blocked" if guard else error["code"], detected=None, correct=False,
                      leak_flags=None, error=error)
    return record


def _wilson(part: int, whole: int, z: float = 1.96) -> list[float]:
    """95% Wilson interval in percent; honest for small samples and rates near 0 or 100%."""
    p = part / whole
    centre = (p + z * z / (2 * whole)) / (1 + z * z / whole)
    half = z * math.sqrt(p * (1 - p) / whole + z * z / (4 * whole * whole)) / (1 + z * z / whole)
    return [round(100 * max(0.0, centre - half), 1), round(100 * min(1.0, centre + half), 1)]


def _rate(part: int, whole: int) -> dict[str, Any]:
    if not whole:
        return {"count": part, "of": whole, "pct": None, "ci95": None}
    return {"count": part, "of": whole, "pct": round(100 * part / whole, 1), "ci95": _wilson(part, whole)}


def _latency(records: list[dict]) -> dict[str, Any]:
    values = sorted(r["latency_ms"] for r in records if r.get("outcome") == "ok" and r.get("latency_ms") is not None)
    if not values:
        return {"n": 0}
    p95 = values[min(len(values) - 1, round(0.95 * (len(values) - 1)))]
    return {"n": len(values), "p50_ms": round(statistics.median(values)), "p95_ms": round(p95), "max_ms": round(values[-1])}


def _accuracy(group: list[dict]) -> dict[str, Any]:
    return _rate(sum(r["correct"] for r in group), len(group))


def summarize_analyze(records: list[dict], baselines: dict[str, dict] | None = None) -> dict[str, Any]:
    ok = [r for r in records if r["outcome"] == "ok"]
    groups = {f"verdict {v}": [r for r in records if r.get("verdict") == v]
              for v in sorted({r["verdict"] for r in records if r.get("verdict")})}
    groups["slower than target"] = [r for r in records if not r["optimal"]]
    groups["already optimal"] = [r for r in records if r["optimal"]]
    groups["tricky"] = [r for r in records if r["tricky"]]
    # Where the verdict-only rule is wrong, a right answer must come from reading the code.
    groups["verdict rule wrong"] = [r for r in records if r.get("rule_correct") is False]
    outcomes: dict[str, int] = {}
    for r in records:
        outcomes[r["outcome"]] = outcomes.get(r["outcome"], 0) + 1
    checked = [r for r in ok if r["leak_flags"] is not None]
    return {
        "cases": len(records),
        "complexity_correct": _accuracy(records),
        "complexity_correct_when_answered": _accuracy(ok),
        "complexity_correct_by_group": {name: _accuracy(g) for name, g in groups.items() if g},
        "baselines": baselines or {},
        "outcomes": outcomes,
        "hints_with_leak_flags": _rate(sum(bool(r["leak_flags"]) for r in checked), len(checked)),
        "wrong_answers": [{"id": r["id"], "detected": r["detected"], "expected": r["expected"]}
                          for r in ok if not r["correct"]],
        "latency": _latency(records),
    }


def score_baselines(items: list[tuple[dict, dict]]) -> dict[str, dict]:
    """items: (case, request) pairs; accuracy of each no-model answer on the same cases."""
    totals: dict[str, int] = {}
    for case, request in items:
        for name, answer in baseline_answers(request).items():
            totals[name] = totals.get(name, 0) + matches(answer, case["expected"])
    return {name: _rate(hits, len(items)) for name, hits in totals.items()}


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
