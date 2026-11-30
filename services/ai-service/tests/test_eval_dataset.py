"""The analyze evaluation set: runner behaviour and consistency of the committed requests."""

import json
import sys

import pytest

from app import schemas
from evaluation import build_analyze, programs
from evaluation.bigo import normalize

CASES = build_analyze.CASES
PROBLEMS = build_analyze.PROBLEMS
REQUESTS = build_analyze.HERE / "requests"


def test_run_reports_ok_with_output():
    result = programs.run([sys.executable, "-I", "-c", "print(input()[::-1])"], b"abc\n", 5000)
    assert result.status == "OK" and result.stdout == b"cba\n" and result.time_ms >= 1


def test_run_reports_runtime_error():
    assert programs.run([sys.executable, "-I", "-c", "raise SystemExit(3)"], b"", 5000).status == "RE"


def test_run_stops_at_the_time_limit():
    result = programs.run([sys.executable, "-I", "-c", "while True: pass"], b"", 300)
    assert result.status == "TLE" and result.time_ms == 301 and result.stdout == b""


def test_same_tokens_ignores_whitespace_layout():
    assert programs.same_tokens(b"1 2\n3\n", b"1\n2 3")
    assert not programs.same_tokens(b"1 2", b"1 3")


def test_case_ids_are_unique_and_point_to_files():
    ids = [c["id"] for c in CASES]
    assert len(ids) == len(set(ids))
    for case in CASES:
        assert case["problem"] in PROBLEMS
        assert (build_analyze.HERE / "solutions" / case["solution"]).is_file()
        assert (build_analyze.HERE / "problems" / case["problem"] / "gen.py").is_file()
        assert all(normalize(e) for e in case["expected"])


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
def test_committed_request_matches_case_and_contract(case):
    body = json.loads((REQUESTS / f"{case['id']}.json").read_text(encoding="utf-8"))
    assert schemas.validate(schemas.ANALYZE_REQUEST, body) == []
    assert body["source_code"] == (build_analyze.HERE / "solutions" / case["solution"]).read_text(encoding="utf-8")
    assert body["target_complexity"] == PROBLEMS[case["problem"]]["target_complexity"]
    assert body["language"] == case["language"]
    statuses = [t["status"] for t in body["subtask_timings"]]
    assert [t["max_n"] for t in body["subtask_timings"]] == list(schemas.TIER_MAX_N)
    # Every solution is correct: it only ever fails by running out of time.
    assert set(statuses) <= {"AC", "TLE"}
    assert body["verdict"] == next((s for s in statuses if s != "AC"), "AC")


def test_no_stray_request_files():
    assert {p.stem for p in REQUESTS.glob("*.json")} == {c["id"] for c in CASES}
