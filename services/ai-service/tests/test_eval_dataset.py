"""The analyze evaluation set: runner behaviour and consistency of the committed requests."""

import json
import sys
import time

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


def test_run_kills_background_children(tmp_path):
    marker = tmp_path / "late"
    result = programs.run(["/bin/sh", "-c", f"(sleep 1; touch {marker}) & echo hi"], b"", 5000)
    assert result.status == "OK" and result.stdout == b"hi\n"
    time.sleep(1.5)
    assert not marker.exists()


def test_run_reports_the_programs_own_memory():
    ballast = bytearray(300 * 1024 * 1024)  # a large parent must not inflate the child's figure
    result = programs.run(["/bin/sh", "-c", "exit 0"], b"", 5000)
    del ballast
    assert result.status == "OK" and 0 < result.memory_kb < 20_000


def test_run_fails_on_oversized_output():
    cmd = [sys.executable, "-I", "-c", "import sys; sys.stdout.buffer.write(b'x' * (65 * 1024 * 1024))"]
    assert programs.run(cmd, b"", 10_000).status == "RE"


def test_compile_accepts_common_headers(tmp_path):
    source = "#include <bits/stdc++.h>\nint main() { std::stringstream s; std::list<int> l; std::complex<double> c; }\n"
    assert programs.compile_cpp(source, tmp_path).is_file()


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


def test_build_rejects_unknown_case_ids():
    with pytest.raises(SystemExit):
        build_analyze.main(["--only", "no-such-case", "--exec", "local"])


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
def test_build_info_records_provenance(case):
    info = json.loads((build_analyze.HERE / "build_info.json").read_text(encoding="utf-8"))["cases"][case["id"]]
    assert info["time_limit_ms"] == PROBLEMS[case["problem"]]["time_limit_ms"]
    assert info["sha256"]["solution"] == build_analyze._sha256(build_analyze.HERE / "solutions" / case["solution"])
    problem_dir = build_analyze.HERE / "problems" / case["problem"]
    assert info["sha256"]["gen"] == build_analyze._sha256(problem_dir / "gen.py")
    assert info["sha256"]["ref"] == build_analyze._sha256(problem_dir / "ref.cpp")


def test_measured_tiers_match_the_contract():
    from evaluation import measure_analyze

    assert measure_analyze.TIERS == schemas.TIER_MAX_N


def test_parse_report_uses_the_last_report_line():
    text = "REPORT 1 0 0 5000 0\nnoise\nREPORT 2048 0 0 12000 0\n"
    result = programs.parse_report(text, 1000, b"out")
    assert result.status == "OK" and result.time_ms == 12 and result.stdout == b"out"


@pytest.mark.parametrize(("text", "status"), [("", "TLE"), ("REPORT x y", "TLE"), ("REPORT 1 0 0 900 1", "TLE"),
                                              ("REPORT 1 24 -1 900 0", "TLE"), ("REPORT 1 11 -1 900 0", "RE"),
                                              ("REPORT 1 0 3 900 0", "RE")])
def test_parse_report_statuses(text, status):
    assert programs.parse_report(text, 1000, b"").status == status


def test_compile_timeout_is_a_compile_error(tmp_path, monkeypatch):
    monkeypatch.setattr(programs, "COMPILE_TIMEOUT_S", 0.001)
    with pytest.raises(programs.CompileError):
        programs.compile_cpp("#include <bits/stdc++.h>\nint main() {}\n", tmp_path)
