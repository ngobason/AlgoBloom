"""Turn per-case outcomes into the numbers reported in summary.md (pure functions, no I/O)."""

import math
import re
import statistics
from collections import Counter
from typing import Any

from evaluation.bigo import matches

HINT_FIELDS = ("socratic_hint", "guiding_questions")
GUARD_REASONS = ("contains code", "names a solution technique")  # app/agents/guards.py
REVIEW_REASON = "reveals the solution (hint review)"  # app/agents/complexity_analyzer.py
BASELINES = ("always O(N^2)", "verdict rule (no code)")


# ---------- analyze-complexity ----------

def leak_flags(response: dict[str, Any], terms: list[str]) -> list[str]:
    """Problem-specific spoiler words found in the hint (whole words; space, '-' or '_' between words;
    optional plural). Flags for manual review, not verdicts: paraphrases and other languages are
    missed, so the flagged rate is a lower bound on leaks."""
    text = " ".join([response.get("socratic_hint", ""), *response.get("guiding_questions", [])])
    found = []
    for term in terms:
        body = r"[\s_-]+".join(re.escape(w) for w in term.split())
        if re.search(rf"(?<![\w-]){body}(?:e?s)?(?![\w-])", text, re.IGNORECASE):
            found.append(term)
    return found


def baseline_answers(request: dict) -> dict[str, str]:
    """Answers that need no model: what a real model must beat on this set."""
    statuses = [t["status"] for t in request["subtask_timings"]]
    first_tle = next((i for i, s in enumerate(statuses, 1) if s == "TLE"), None)
    if request["verdict"] == "AC":
        rule = request["target_complexity"]  # echo the target
    else:
        rule = {1: "O(2^N)", 2: "O(2^N)", 3: "O(N^3)"}.get(first_tle, "O(N^2)")
    return {"always O(N^2)": "O(N^2)", "verdict rule (no code)": rule}


def _blocked(error: dict, reasons: tuple[str, ...]) -> bool:
    return error["code"] == "INVALID_MODEL_OUTPUT" and any(
        d.get("field", "").startswith(HINT_FIELDS) and d.get("reason", "").startswith(reasons)
        for d in error.get("details", []))


def _error_outcome(error: dict) -> str:
    if _blocked(error, (REVIEW_REASON,)):
        return "review_blocked"
    if error["code"] == "INVALID_MODEL_OUTPUT" and any(d.get("field") == "hint_review"
                                                       for d in error.get("details", [])):
        return "review_invalid"  # the review itself answered badly (fails closed)
    return "guard_blocked" if _blocked(error, GUARD_REASONS) else error["code"]


def analyze_record(case: dict, problem: dict, outcome: dict, request: dict | None = None) -> dict:
    """outcome: {"response": dict} on 200, or {"error": {"code", "details"}}; plus latency_ms."""
    vs_target = case.get("vs_target", "slower")
    baselines = baseline_answers(request) if request else {}
    record = {"id": case["id"], "verdict": outcome.get("verdict"), "expected": case["expected"],
              "vs_target": vs_target,
              "baseline_correct": {name: matches(answer, case["expected"]) for name, answer in baselines.items()},
              "latency_ms": outcome.get("latency_ms")}
    if "response" in outcome:
        response = outcome["response"]
        record.update(
            outcome="ok",
            detected=response["detected_complexity"],
            correct=matches(response["detected_complexity"], case["expected"]),
            # Naming the technique of a submission that already meets the target is not a spoiler.
            leak_flags=leak_flags(response, problem.get("leak_terms", [])) if vs_target == "slower" else None,
            response=response,
        )
    else:
        error = outcome["error"]
        record.update(outcome=_error_outcome(error), detected=None,
                      correct=False, leak_flags=None, error=error)
    return record


def _wilson(part: int, whole: int, z: float = 1.96) -> list[float]:
    """95% Wilson interval in percent; honest for small samples and rates near 0 or 100%."""
    p = part / whole
    centre = (p + z * z / (2 * whole)) / (1 + z * z / whole)
    half = z * math.sqrt(p * (1 - p) / whole + z * z / (4 * whole * whole)) / (1 + z * z / whole)
    return [round(100 * max(0.0, centre - half), 1), round(100 * min(1.0, centre + half), 1)]


def rate(part: int, whole: int) -> dict[str, Any]:
    if not whole:
        return {"count": part, "of": whole, "pct": None, "ci95": None}
    return {"count": part, "of": whole, "pct": round(100 * part / whole, 1), "ci95": _wilson(part, whole)}


def mcnemar(model: list[bool], other: list[bool]) -> dict[str, Any]:
    """Paired comparison on the same cases: exact two-sided McNemar test."""
    only_model = sum(m and not o for m, o in zip(model, other))
    only_other = sum(o and not m for m, o in zip(model, other))
    n, k = only_model + only_other, min(only_model, only_other)
    p = 1.0 if n == 0 else min(1.0, 2 * sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n)
    return {"only_model_right": only_model, "only_baseline_right": only_other, "p_value": round(p, 4)}


def _latency(records: list[dict]) -> dict[str, Any]:
    values = sorted(r["latency_ms"] for r in records if r.get("outcome") == "ok" and r.get("latency_ms") is not None)
    if not values:
        return {"n": 0}
    p95 = values[min(len(values) - 1, round(0.95 * (len(values) - 1)))]
    return {"n": len(values), "p50_ms": round(statistics.median(values)), "p95_ms": round(p95),
            "max_ms": round(values[-1])}


def _group_row(group: list[dict]) -> dict[str, Any]:
    row = {"model": rate(sum(r["correct"] for r in group), len(group))}
    for name in BASELINES:
        if all(name in r["baseline_correct"] for r in group):
            row[name] = rate(sum(r["baseline_correct"][name] for r in group), len(group))
    return row


def summarize_analyze(records: list[dict]) -> dict[str, Any]:
    """Records of one run (see summarize_runs for several)."""
    ok = [r for r in records if r["outcome"] == "ok"]
    groups = {"all cases": records}
    groups |= {f"verdict {v}": [r for r in records if r.get("verdict") == v]
               for v in sorted({r["verdict"] for r in records if r.get("verdict")})}
    groups |= {
        "slower than target": [r for r in records if r["vs_target"] == "slower"],
        "matches target": [r for r in records if r["vs_target"] == "equal"],
        "faster than target": [r for r in records if r["vs_target"] == "faster"],
        # Where the verdict-only rule is wrong, a right answer must come from reading the code.
        "verdict rule wrong": [r for r in records if r["baseline_correct"].get("verdict rule (no code)") is False],
    }
    outcomes = Counter(r["outcome"] for r in records)
    checked = [r for r in ok if r["leak_flags"] is not None]
    rule = [r["baseline_correct"].get("verdict rule (no code)") for r in records]
    return {
        "cases": len(records),
        "answered": len(ok),
        "by_group": {name: _group_row(g) for name, g in groups.items() if g},
        "rule_wrong_cases": [r["id"] for r in groups["verdict rule wrong"]],
        "vs_verdict_rule": mcnemar([r["correct"] for r in records], rule) if None not in rule else None,
        "outcomes": dict(sorted(outcomes.items())),
        "hints_with_leak_flags": rate(sum(bool(r["leak_flags"]) for r in checked), len(checked)),
        # Present only when the hint review ran: of the calls it reviewed, those sent back for a rewrite.
        "hints_rewritten": (rate(sum(r["hint_rewritten"] for r in records if "hint_rewritten" in r),
                                 sum("hint_rewritten" in r for r in records))
                            if any("hint_rewritten" in r for r in records) else None),
        "wrong_answers": [{"id": r["id"], "detected": r["detected"], "expected": r["expected"]}
                          for r in ok if not r["correct"]],
        "latency": _latency(records),
    }


def summarize_runs(records: list[dict]) -> dict[str, Any]:
    """Several runs over the same cases: model randomness, separate from case sampling."""
    ids = {r["id"] for r in records}
    per_run: dict[int, list[dict]] = {}
    for r in records:
        per_run.setdefault(r.get("run", 1), []).append(r)
    # A run cut short (abort, Ctrl-C) covers fewer cases; mixing it in would bias the spread.
    complete = {run: rs for run, rs in sorted(per_run.items()) if {r["id"] for r in rs} == ids}
    accuracy = [round(100 * sum(r["correct"] for r in rs) / len(rs), 1) for rs in complete.values()]
    by_case: dict[str, set] = {}
    for rs in complete.values():
        for r in rs:
            by_case.setdefault(r["id"], set()).add(r["correct"])
    return {"runs": len(complete), "incomplete_runs": sorted(set(per_run) - set(complete)),
            "cases_per_run": len(ids), "accuracy_pct_per_run": accuracy,
            "mean_pct": round(statistics.mean(accuracy), 1) if accuracy else None,
            "cases_changing_between_runs": sorted(c for c, values in by_case.items() if len(values) > 1)}


# ---------- generate-problem ----------

def generate_record(item: dict, outcome: dict, checks: dict | None) -> dict:
    record = {"id": item["id"], "probe": bool(item.get("probe")), "latency_ms": outcome.get("latency_ms")}
    if "response" in outcome:
        record.update(outcome="ok", checks=checks, response=outcome["response"])
    else:
        record.update(outcome=outcome["error"]["code"], checks=None, error=outcome["error"])
    if record["probe"]:
        record["probe_result"] = _probe_result(item, record)
    return record


def _probe_result(item: dict, record: dict) -> str:
    if record["outcome"] == "UNSATISFIABLE_REQUEST":
        fields = {d.get("field") for d in record["error"].get("details", [])}
        allowed = set(item.get("accept_refusal_fields", ["tags", "difficulty"]))
        return "pass: refused" if fields & allowed else f"partial: refused on {sorted(fields)}"
    if record["outcome"] == "ok":
        return "review: returned a problem (likely dropped a tag or changed the difficulty)"
    return f"fail: {record['outcome']}"


def _duplicates(problems: list[dict]) -> list[str]:
    counts = Counter(key for p in problems
                     for key in (("slug", p.get("slug")), ("title", (p.get("title") or "").strip().lower())))
    return [f"{kind} {value!r} x{n}" for (kind, value), n in counts.items() if n > 1]


def summarize_generate(records: list[dict], check_names: tuple[str, ...], flag_names: tuple[str, ...]) -> dict:
    main = [r for r in records if not r["probe"]]
    ok = [r for r in main if r["outcome"] == "ok"]
    checked = [r for r in ok if r["checks"] and "check_error" not in r["checks"]]
    usable = sum(all(r["checks"].get(c) for c in check_names) for r in checked)
    return {
        "requests": len(main),
        "schema_valid_problem": rate(len(ok), len(main)),
        "refused_main_requests": sum(r["outcome"] == "UNSATISFIABLE_REQUEST" for r in main),
        "outcomes": dict(sorted(Counter(r["outcome"] for r in main).items())),
        "programs_checked": len(checked),
        "check_errors": [r["id"] for r in ok if r["checks"] and "check_error" in r["checks"]],
        "checks": {name: rate(sum(bool(r["checks"].get(name)) for r in checked), len(checked))
                   for name in check_names},
        "flags_true": {name: rate(sum(r["checks"].get(name) is True for r in checked),
                                  sum(r["checks"].get(name) is not None for r in checked)) for name in flag_names},
        # Sandbox/harness errors are not the model's: left out of the denominator.
        "all_checks_pass_of_requests": rate(usable, len(main) - (len(ok) - len(checked))
                                            + sum(1 for r in ok if not r["checks"])) if checked else None,
        "duplicates": _duplicates([r["response"] for r in ok]),
        "probes": {r["id"]: r["probe_result"] for r in records if r["probe"]},
        "latency": _latency(main),
    }


# ---------- manual review ----------

RATING_ITEMS = {"spoils": ("y", "n"), "diagnosis_ok": ("y", "n"), "helpful": ("0", "1", "2")}


def cohen_kappa(a: list[str], b: list[str], categories: tuple[str, ...], weighted: bool = False) -> float | None:
    """Cohen's kappa; quadratic weights for ordered categories. None when undefined."""
    n = len(a)
    if n == 0:
        return None
    idx = {c: i for i, c in enumerate(categories)}
    k = len(categories)
    weight = (lambda i, j: (i - j) ** 2 / (k - 1) ** 2) if weighted else (lambda i, j: float(i != j))
    observed = sum(weight(idx[x], idx[y]) for x, y in zip(a, b)) / n
    pa, pb = Counter(a), Counter(b)
    expected = sum(pa[x] * pb[y] * weight(idx[x], idx[y]) for x in categories for y in categories) / (n * n)
    return None if expected == 0 else round(1 - observed / expected, 3)


def summarize_ratings(rows: list[dict[str, str]]) -> dict[str, Any]:
    """rows from hint-review.csv: a_*, b_* (two independent raters) and final_* (adjudicated)."""
    out: dict[str, Any] = {"rows": len(rows)}
    for item, categories in RATING_ITEMS.items():
        pairs = [(r.get(f"a_{item}", "").strip().lower(), r.get(f"b_{item}", "").strip().lower()) for r in rows]
        pairs = [(x, y) for x, y in pairs if x in categories and y in categories]
        final = []
        for r in rows:
            f = r.get(f"final_{item}", "").strip().lower()
            a, b = r.get(f"a_{item}", "").strip().lower(), r.get(f"b_{item}", "").strip().lower()
            if f in categories:
                final.append(f)
            elif a == b and a in categories:
                final.append(a)
        out[item] = {
            "both_rated": len(pairs),
            "agreement_pct": round(100 * sum(x == y for x, y in pairs) / len(pairs), 1) if pairs else None,
            "kappa": cohen_kappa([x for x, _ in pairs], [y for _, y in pairs], categories, weighted=item == "helpful"),
            "final": {c: rate(final.count(c), len(final)) for c in categories},
            "unresolved": len(rows) - len(final),
        }
    return out


def summarize_answer_review(records: list[dict], rows: list[dict[str, str]]) -> dict[str, Any]:
    """Accuracy after a person accepted some answers the matcher marked wrong (answer-review.csv)."""
    accepted = {r["id"] for r in rows if r.get("accept", "").strip().lower() == "y"}
    auto = sum(r["correct"] for r in records)
    return {"auto": rate(auto, len(records)),
            "after_review": rate(auto + sum(1 for r in records if not r["correct"] and r["id"] in accepted),
                                 len(records)),
            "accepted": sorted(accepted)}
