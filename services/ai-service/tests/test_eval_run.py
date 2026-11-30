"""Scoring, program checks and the evaluation runner (offline: mock or fixed answers)."""

import asyncio
import csv
import json

import pytest

from app.agents import ComplexityAnalyzer
from app.llm_client import RetryPolicy
from app.llm_client.mock import _fixture
from evaluation import checks, run, scoring
from tests.conftest import FixedLLM

ANALYSIS = json.loads(_fixture("analyze_complexity"))
PROBLEM = json.loads(_fixture("generate_problem"))
CASE = {"id": "c1", "expected": ["O(N^2)"]}


def test_leak_flags_match_whole_words_case_insensitively():
    response = {"socratic_hint": "Could a Stack help?", "guiding_questions": ["What about prefixes?"]}
    assert scoring.leak_flags(response, ["stack", "prefix", "tails"]) == ["stack", "prefix"]
    assert scoring.leak_flags({"socratic_hint": "unstacked", "guiding_questions": []}, ["stack"]) == []


def test_analyze_record_scores_an_answer():
    record = scoring.analyze_record(CASE, {"leak_terms": []}, {"response": ANALYSIS, "verdict": "TLE",
                                                                  "latency_ms": 5})
    assert record["outcome"] == "ok" and record["correct"] is True and record["detected"] == "O(N^2)"


@pytest.mark.parametrize(
    ("error", "outcome"),
    [
        ({"code": "INVALID_MODEL_OUTPUT", "details": [{"field": "guiding_questions[1]", "reason": "x"}]},
         "guard_blocked"),
        ({"code": "INVALID_MODEL_OUTPUT", "details": [{"field": "detected_complexity", "reason": "x"}]},
         "INVALID_MODEL_OUTPUT"),
        ({"code": "UPSTREAM_RATE_LIMITED", "details": []}, "UPSTREAM_RATE_LIMITED"),
    ],
)
def test_analyze_record_classifies_errors(error, outcome):
    record = scoring.analyze_record(CASE, {}, {"error": error, "verdict": "TLE"})
    assert record["outcome"] == outcome and record["correct"] is False


def test_summarize_analyze_counts_failures_as_wrong():
    ok = scoring.analyze_record(CASE, {}, {"response": ANALYSIS, "verdict": "TLE", "latency_ms": 10})
    failed = scoring.analyze_record(CASE, {}, {"error": {"code": "UPSTREAM_TIMEOUT", "details": []},
                                               "verdict": "AC", "latency_ms": 99})
    summary = scoring.summarize_analyze([ok, failed])
    assert summary["complexity_correct"] == {"count": 1, "of": 2, "pct": 50.0}
    assert summary["complexity_correct_when_answered"]["pct"] == 100.0
    assert summary["complexity_correct_by_verdict"]["AC"]["count"] == 0
    assert summary["outcomes"] == {"ok": 1, "UPSTREAM_TIMEOUT": 1}
    assert summary["latency"] == {"n": 1, "p50_ms": 10, "p95_ms": 10, "max_ms": 10}


def test_summarize_generate_excludes_probes_and_uses_all_requests_as_denominator():
    passed = {name: True for name in checks.CHECKS}
    records = [
        scoring.generate_record({"id": "a"}, {"response": PROBLEM, "latency_ms": 1}, passed),
        scoring.generate_record({"id": "b"}, {"error": {"code": "INVALID_MODEL_OUTPUT", "details": []}}, None),
        scoring.generate_record({"id": "p", "probe": True}, {"error": {"code": "UNSATISFIABLE_REQUEST"}}, None),
    ]
    summary = scoring.summarize_generate(records, checks.CHECKS)
    assert summary["requests"] == 2
    assert summary["all_checks_pass"] == {"count": 1, "of": 2, "pct": 50.0}
    assert summary["probes"] == {"p": "UNSATISFIABLE_REQUEST"}


def test_summarize_ratings_ignores_blank_rows():
    rows = [{"rating": "2"}, {"rating": "0"}, {"rating": " "}, {"rating": "2"}]
    summary = scoring.summarize_ratings(rows)
    assert summary["rated"] == 3 and summary["of"] == 4
    assert summary["useful"]["count"] == 2 and summary["spoils"]["count"] == 1


def test_check_problem_passes_on_the_fixture():
    result = checks.check_problem(PROBLEM)
    assert all(result[name] for name in checks.CHECKS), result["notes"]


def test_check_problem_reports_broken_programs():
    broken = dict(PROBLEM, generator_code="import sys\nraise SystemExit(1)\n", reference_solution_cpp="int main( {")
    result = checks.check_problem(broken)
    assert not result["generator_runs"] and not result["reference_compiles"]
    assert "reference_compiles" in result["notes"]


def test_check_problem_detects_sample_mismatch():
    wrong = dict(PROBLEM, sample_cases=[{"input": PROBLEM["sample_cases"][0]["input"], "output": "-12345"}])
    result = checks.check_problem(wrong)
    assert result["reference_compiles"] and not result["samples_match"]


def test_exec_mode_runs_model_code_locally_only_for_the_mock():
    assert run._exec_mode("auto", "mock-fixture-v1") == "local"
    assert run._exec_mode("auto", "gemini-3.8-flash") == "docker"
    assert run._exec_mode("skip", "gemini-3.8-flash") == "skip"


def test_guard_block_is_recorded_not_raised():
    leaky = dict(ANALYSIS, socratic_hint="Use binary search on the answer.")
    agent = ComplexityAnalyzer(FixedLLM(json.dumps(leaky)), RetryPolicy(max_retries=0, base_backoff_ms=1), 1000)
    records = asyncio.run(run.run_analyze(agent, ["lis-quadratic"], 0))
    assert [r["outcome"] for r in records] == ["guard_blocked"]


def test_full_run_with_mock_writes_report(tmp_path, monkeypatch):
    monkeypatch.setenv("MOCK_AI", "true")
    assert run.main(["--task", "analyze", "--only", "lis-quadratic", "lis-nlogn", "--out", str(tmp_path)]) == 0
    (out,) = tmp_path.iterdir()
    summary = json.loads((out / "summary.json").read_text(encoding="utf-8"))
    assert summary["conditions"]["model_version"] == "mock-fixture-v1"
    assert summary["analyze"]["complexity_correct"]["count"] == 1  # mock always answers O(N^2)
    assert "not evidence of model quality" in (out / "summary.md").read_text(encoding="utf-8")
    with (out / "hint-review.csv").open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    assert [r["id"] for r in rows] == ["lis-quadratic", "lis-nlogn"] and rows[0]["rating"] == ""


def test_score_ratings_writes_summary(tmp_path):
    path = tmp_path / "hint-review.csv"
    path.write_text("id,rating\na,2\nb,1\n", encoding="utf-8")
    assert run.main(["--score-ratings", str(path)]) == 0
    assert json.loads((tmp_path / "ratings.json").read_text(encoding="utf-8"))["useful"]["count"] == 1
