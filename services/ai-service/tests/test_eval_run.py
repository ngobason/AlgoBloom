"""Scoring, program checks and the evaluation runner (offline: mock or fixed answers)."""

import asyncio
import csv
import json

import pytest

from app.agents import ComplexityAnalyzer
from app.llm_client import RetryPolicy
from app.llm_client.mock import _fixture
from evaluation import checks, programs, run, sandbox, scoring
from evaluation.bigo import matches
from tests.conftest import FixedLLM

ANALYSIS = json.loads(_fixture("analyze_complexity"))
PROBLEM = json.loads(_fixture("generate_problem"))
REQUEST = {"tags": ["dp"], "difficulty": 1600, "time_limit_ms": 2000, "memory_limit_mb": 256}
CASE = {"id": "c1", "expected": ["O(N^2)"], "vs_target": "slower"}
TARGET = {"target_complexity": "O(N log N)", "leak_terms": ["stack", "two pointer"]}
LOCAL = sandbox.LocalRunner
TLE_REQUEST = {"verdict": "TLE", "target_complexity": "O(N log N)",
               "subtask_timings": [{"status": s} for s in ("AC", "AC", "AC", "TLE")]}


def _ok(case=CASE, response=ANALYSIS, verdict="TLE", request=TLE_REQUEST, latency=5):
    return scoring.analyze_record(case, TARGET, {"response": response, "verdict": verdict, "latency_ms": latency},
                                  request)


def test_leak_flags_match_whole_words_and_separators():
    response = {"socratic_hint": "Could a Stack help? Or two-pointers?", "guiding_questions": []}
    assert scoring.leak_flags(response, ["stack", "two pointer", "tails"]) == ["stack", "two pointer"]
    assert scoring.leak_flags({"socratic_hint": "unstacked", "guiding_questions": []}, ["stack"]) == []


def test_analyze_record_scores_an_answer_and_baselines():
    record = _ok()
    assert record["outcome"] == "ok" and record["correct"] is True
    assert record["baseline_correct"] == {"always O(N^2)": True, "verdict rule (no code)": True}


@pytest.mark.parametrize(
    ("details", "outcome"),
    [
        ([{"field": "guiding_questions[1]", "reason": "names a solution technique (binary search)"}], "guard_blocked"),
        ([{"field": "socratic_hint", "reason": "contains code (loop header)"}], "guard_blocked"),
        # schema failures on the same fields are not guard blocks
        ([{"field": "socratic_hint", "reason": "'x' is too long"}], "INVALID_MODEL_OUTPUT"),
        ([{"field": "guiding_questions", "reason": "[...] is too long"}], "INVALID_MODEL_OUTPUT"),
    ],
)
def test_guard_blocks_are_told_apart_from_schema_failures(details, outcome):
    error = {"code": "INVALID_MODEL_OUTPUT", "details": details}
    assert scoring.analyze_record(CASE, TARGET, {"error": error, "verdict": "TLE"})["outcome"] == outcome


def test_guard_reasons_match_the_guard():
    from app.agents.guards import hint_leaks

    reasons = [d.reason for d in hint_leaks({"socratic_hint": "Use binary search.",
                                             "guiding_questions": ["for (int i = 0; i < n; i++)"]})]
    assert reasons and all(r.startswith(scoring.GUARD_REASONS) for r in reasons)


def test_summary_rows_carry_baselines_and_paired_test():
    right = _ok()
    wrong = scoring.analyze_record({"id": "c2", "expected": ["O(N)"], "vs_target": "equal"}, TARGET,
                                   {"response": ANALYSIS, "verdict": "AC", "latency_ms": 9},
                                   dict(TLE_REQUEST, verdict="AC", target_complexity="O(N)"))
    summary = scoring.summarize_analyze([right, wrong])
    row = summary["by_group"]["all cases"]
    assert row["model"]["count"] == 1 and row["verdict rule (no code)"]["count"] == 2
    assert summary["by_group"]["matches target"]["model"]["of"] == 1
    assert summary["vs_verdict_rule"] == {"only_model_right": 0, "only_baseline_right": 1, "p_value": 1.0}
    assert summary["wrong_answers"] == [{"id": "c2", "detected": "O(N^2)", "expected": ["O(N)"]}]


def test_failures_count_as_wrong():
    failed = scoring.analyze_record(CASE, TARGET, {"error": {"code": "UPSTREAM_TIMEOUT", "details": []},
                                                   "verdict": "TLE"}, TLE_REQUEST)
    summary = scoring.summarize_analyze([_ok(), failed])
    assert summary["by_group"]["all cases"]["model"]["count"] == 1 and summary["answered"] == 1
    assert summary["outcomes"] == {"UPSTREAM_TIMEOUT": 1, "ok": 1}


def test_leak_flags_only_on_slower_than_target_cases():
    stacky = dict(ANALYSIS, socratic_hint="Could a stack help here?")
    slow = _ok(response=stacky)
    for vs in ("equal", "faster"):
        other = _ok(case={"id": "c2", "expected": ["O(N log N)"], "vs_target": vs}, response=stacky)
        assert other["leak_flags"] is None
    assert slow["leak_flags"] == ["stack"]


def test_mcnemar_exact_p_value():
    model = [True] * 6 + [False] * 4
    rule = [False] * 6 + [True] * 4
    assert scoring.mcnemar(model, rule) == {"only_model_right": 6, "only_baseline_right": 4, "p_value": 0.7539}
    assert scoring.mcnemar([True] * 7, [False] * 7)["p_value"] == 0.0156


def test_summarize_runs_reports_unstable_cases():
    records = [dict(_ok(), run=1), dict(_ok(), run=2, correct=False)]
    runs = scoring.summarize_runs(records)
    assert runs["accuracy_pct_per_run"] == [100.0, 0.0] and runs["cases_changing_between_runs"] == ["c1"]


def test_summarize_runs_leaves_out_incomplete_runs():
    a, b = _ok(), dict(_ok(), id="c2")
    records = [dict(a, run=1), dict(b, run=1), dict(a, run=2, correct=False)]
    runs = scoring.summarize_runs(records)
    assert runs["runs"] == 1 and runs["incomplete_runs"] == [2] and runs["cases_changing_between_runs"] == []


def test_wilson_interval_stays_inside_0_100():
    assert scoring.rate(0, 5)["ci95"][0] == 0.0 and scoring.rate(5, 5)["ci95"][1] == 100.0


def _gen(item, outcome, result=None):
    return scoring.generate_record(item, outcome, result)


def test_summarize_generate():
    passed = {name: True for name in checks.CHECKS} | {name: True for name in checks.FLAGS}
    records = [
        _gen({"id": "a"}, {"response": PROBLEM, "latency_ms": 1}, passed),
        _gen({"id": "b"}, {"response": PROBLEM, "latency_ms": 1}, {"check_error": "SandboxError: x"}),
        _gen({"id": "c"}, {"error": {"code": "UNSATISFIABLE_REQUEST", "details": [{"field": "tags"}]}}),
        _gen({"id": "p", "probe": True}, {"error": {"code": "UNSATISFIABLE_REQUEST",
                                                    "details": [{"field": "difficulty", "reason": "x"}]}}),
    ]
    summary = scoring.summarize_generate(records, checks.CHECKS, checks.FLAGS)
    assert summary["requests"] == 3 and summary["refused_main_requests"] == 1
    assert summary["programs_checked"] == 1 and summary["check_errors"] == ["b"]
    assert summary["all_checks_pass_of_requests"]["count"] == 1
    assert summary["probes"] == {"p": "pass: refused"}
    assert summary["duplicates"] == ["slug 'trimming-the-garden' x2", "title 'trimming the garden' x2"]


def test_probe_returning_a_problem_needs_review():
    record = _gen({"id": "p", "probe": True}, {"response": PROBLEM})
    assert record["probe_result"].startswith("review")


def test_skip_mode_does_not_report_zero():
    records = [_gen({"id": "a"}, {"response": PROBLEM})]
    assert scoring.summarize_generate(records, checks.CHECKS, checks.FLAGS)["all_checks_pass_of_requests"] is None


def test_cohen_kappa():
    assert scoring.cohen_kappa(["y", "n", "y", "n"], ["y", "n", "y", "n"], ("y", "n")) == 1.0
    assert scoring.cohen_kappa(["y", "y", "n", "n"], ["y", "n", "y", "n"], ("y", "n")) == 0.0
    assert scoring.cohen_kappa(["0", "1", "2"], ["0", "1", "2"], ("0", "1", "2"), weighted=True) == 1.0


def test_summarize_ratings_uses_two_raters_and_final():
    rows = [{"a_spoils": "n", "b_spoils": "n", "a_helpful": "2", "b_helpful": "1", "final_helpful": "2"},
            {"a_spoils": "y", "b_spoils": "n", "a_helpful": "0", "b_helpful": "0"}]
    summary = scoring.summarize_ratings(rows)
    assert summary["spoils"]["agreement_pct"] == 50.0 and summary["spoils"]["unresolved"] == 1
    assert summary["helpful"]["final"]["2"]["count"] == 1 and summary["helpful"]["final"]["0"]["count"] == 1


def test_answer_review_changes_only_accepted_wrong_answers():
    right, wrong = _ok(), dict(_ok(), id="c2", correct=False)
    review = scoring.summarize_answer_review([right, wrong], [{"id": "c2", "accept": "y"}])
    assert review["auto"]["count"] == 1 and review["after_review"]["count"] == 2


def test_check_problem_passes_on_the_fixture():
    result = checks.check_problem(PROBLEM, REQUEST, LOCAL)
    assert all(result[name] for name in checks.CHECKS), result["notes"]
    assert result["generator_scales"] and result["reference_output_varies"]


def test_check_problem_enforces_the_teachers_limits():
    result = checks.check_problem(PROBLEM, dict(REQUEST, time_limit_ms=1000, memory_limit_mb=1), LOCAL)
    assert not result["limits_honoured"] and not result["reference_within_memory"]
    # tightening the limit is a change too
    assert not checks.check_problem(PROBLEM, dict(REQUEST, time_limit_ms=3000), LOCAL)["limits_honoured"]


def test_check_problem_reports_broken_programs():
    broken = dict(PROBLEM, generator_code="import sys\nraise SystemExit(1)\n", reference_solution_cpp="int main( {")
    result = checks.check_problem(broken, REQUEST, LOCAL)
    assert not result["generator_runs"] and not result["reference_compiles"]
    assert "reference_compiles" in result["notes"]


def test_check_problem_detects_sample_mismatch():
    wrong = dict(PROBLEM, sample_cases=[{"input": PROBLEM["sample_cases"][0]["input"], "output": "-12345"}])
    result = checks.check_problem(wrong, REQUEST, LOCAL)
    assert result["reference_compiles"] and not result["samples_match"]


def test_check_problem_clamps_model_chosen_limits():
    slow = dict(PROBLEM, reference_solution_cpp="int main() { for (;;) {} }",
                subtask_tiers=[dict(t, time_limit_ms=10**12) for t in PROBLEM["subtask_tiers"]])
    result = checks.check_problem(slow, None, LOCAL)
    assert not result["reference_runs_all_tiers"] and "10000ms" in result["notes"]["reference_runs_all_tiers"]


def test_exec_mode_runs_model_code_locally_only_for_the_mock():
    assert run.exec_mode("auto", "mock-fixture-v1") == "local"
    assert run.exec_mode("auto", "gemini-3.8-flash") == "docker"
    assert run.exec_mode("skip", "gemini-3.8-flash") == "skip"
    with pytest.raises(SystemExit):
        run.exec_mode("local", "gemini-3.8-flash")


def test_guard_block_is_recorded_not_raised(tmp_path):
    leaky = dict(ANALYSIS, socratic_hint="Use binary search on the answer.")
    agent = ComplexityAnalyzer(FixedLLM(json.dumps(leaky)), RetryPolicy(max_retries=0, base_backoff_ms=1), 1000)
    records: list[dict] = []
    asyncio.run(run.run_analyze(agent, run.analyze_items({"lis-quadratic"}), 0, 1, tmp_path, records))
    assert [r["outcome"] for r in records] == ["guard_blocked"]
    assert (tmp_path / "analyze.jsonl").read_text(encoding="utf-8").count("\n") == 1


class _FailingLLM:
    model_version = "failing"

    async def complete_json(self, request):
        from app.llm_client import ProviderError

        raise ProviderError(401, "bad key")


def test_run_stops_when_the_first_calls_all_fail(tmp_path):
    agent = ComplexityAnalyzer(_FailingLLM(), RetryPolicy(max_retries=0, base_backoff_ms=1), 1000)
    records: list[dict] = []
    with pytest.raises(run.Aborted):
        asyncio.run(run.run_analyze(agent, run.analyze_items(None), 0, 1, tmp_path, records))
    assert len(records) == run.ABORT_AFTER


def test_full_run_with_mock_writes_report(tmp_path, monkeypatch):
    monkeypatch.setenv("MOCK_AI", "true")
    assert run.main(["--task", "analyze", "--only", "lis-quadratic", "lis-nlogn", "--repeats", "2",
                     "--out", str(tmp_path)]) == 0
    (out,) = tmp_path.iterdir()
    summary = json.loads((out / "summary.json").read_text(encoding="utf-8"))
    assert summary["conditions"]["model_version"] == "mock-fixture-v1"
    assert summary["conditions"]["provider"] == "mock"
    assert summary["conditions"]["deadline_ms"] == "analyze 45000, generate 300000"
    assert summary["analyze"]["by_group"]["all cases"]["model"]["count"] == 1  # mock always answers O(N^2)
    assert summary["analyze_runs"]["runs"] == 2
    report = (out / "summary.md").read_text(encoding="utf-8")
    assert "not evidence of model quality" in report and "Baseline: verdict rule" in report
    # Hint review on by default; the mock review passes every hint.
    assert summary["conditions"]["hint_review"] is True
    assert summary["analyze"]["hints_rewritten"]["count"] == 0 and summary["analyze"]["hints_rewritten"]["of"] == 2  # run 1
    assert "Hints sent back by the hint review" in report
    assert "`lis-nlogn`: `O(N^2)`" in report
    with (out / "hint-review.csv").open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    assert sorted(r["id"] for r in rows) == ["lis-nlogn", "lis-quadratic"]
    assert "a_spoils" in rows[0] and "auto_flags" not in rows[0] and "expected" not in rows[0]
    with (out / "answer-review.csv").open(newline="", encoding="utf-8") as f:
        assert [r["id"] for r in csv.DictReader(f)] == ["lis-nlogn"]
    assert len((out / "analyze.jsonl").read_text(encoding="utf-8").splitlines()) == 4


def test_out_dir_name_is_safe_for_vendor_model_ids(tmp_path):
    first = run._out_dir(tmp_path, "google/gemini-3.8-flash")
    assert first.parent == tmp_path and first.name.endswith("-google_gemini-3.8-flash")
    assert run._out_dir(tmp_path, "google/gemini-3.8-flash").name == first.name + "-2"


def test_unknown_ids_are_rejected(monkeypatch, tmp_path):
    monkeypatch.setenv("MOCK_AI", "true")
    with pytest.raises(SystemExit):
        run.main(["--only", "no-such-id", "--out", str(tmp_path)])


def test_score_review_writes_summary(tmp_path):
    (tmp_path / "hint-review.csv").write_text("id,a_spoils,b_spoils\na,n,n\nb,y,n\n", encoding="utf-8")
    assert run.main(["--score-review", str(tmp_path)]) == 0
    review = json.loads((tmp_path / "review.json").read_text(encoding="utf-8"))
    assert review["hints"]["spoils"]["agreement_pct"] == 50.0


def test_vs_target_matches_the_case_answers():
    cases = json.loads((run.ANALYZE / "cases.json").read_text(encoding="utf-8"))
    problems = json.loads((run.ANALYZE / "problems.json").read_text(encoding="utf-8"))
    for c in cases:
        same = matches(problems[c["problem"]]["target_complexity"], c["expected"])
        assert (c["vs_target"] == "equal") == same, c["id"]


@pytest.mark.skipif(sandbox.docker_available() is not None, reason="sandbox image not available")
def test_docker_runner_isolates_and_caps(tmp_path):
    runner = sandbox.DockerRunner(tmp_path)
    flood = runner.workdir / "flood.py"
    flood.write_text("import sys\nsys.stdout.write('x' * (70 * 1024 * 1024))\n")
    flood.chmod(0o644)
    assert runner.run(["python", "-I", runner.path(flood)], b"", 5000).status == "RE"
    loop = runner.workdir / "loop.py"
    loop.write_text("while True: pass\n")
    loop.chmod(0o644)
    assert runner.run(["python", "-I", runner.path(loop)], b"", 10**9).time_ms == 10_001  # clamped limit
    # memory of a worker the program never waits for still counts (cgroup peak)
    unreaped = runner.compile("#include <bits/stdc++.h>\n#include <unistd.h>\nint main(){ if (fork() == 0) {"
                              " std::vector<char> v(300 << 20, 1); printf(\"%d\\n\", v[7]); fflush(stdout);"
                              " sleep(5); } else { usleep(500000); } }\n", "unreaped")
    assert runner.run([unreaped], b"", 2000).memory_kb > 300 * 1024
    with pytest.raises(programs.CompileError):  # the binary written to the host is size-capped
        runner.compile("char big[100 << 20] = {1};\nint main() { return big[5]; }\n", "big")
    net = runner.workdir / "net.py"
    net.write_text("import socket\nsocket.create_connection(('1.1.1.1', 53), timeout=2)\n")
    net.chmod(0o644)
    assert runner.run(["python", "-I", runner.path(net)], b"", 5000).status == "RE"
