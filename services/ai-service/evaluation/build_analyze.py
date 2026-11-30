"""Build the analyze-complexity evaluation requests from team-written solutions.

For every case: compile the solution, run it on one generated test per tier (N = 10^2..10^5,
seed = tier), compare with the trusted reference, and record status, time and memory exactly
as the judge would report them. The result is a request body that matches the contract.

Usage (from services/ai-service):
    uv run python -m evaluation.build_analyze [--time-limit-ms 1000] [--only lis-quadratic ...]

Timings depend on the machine; build_info.json records which one was used.
"""

import argparse
import json
import platform
import subprocess
import sys
import tempfile
from datetime import UTC, datetime
from pathlib import Path

from app import schemas
from evaluation import programs

HERE = Path(__file__).resolve().parent / "analyze"
TIERS = schemas.TIER_MAX_N
PROBLEMS = json.loads((HERE / "problems.json").read_text(encoding="utf-8"))
CASES = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))


def git_commit() -> str:
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                              cwd=HERE, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


def generate_input(problem: str, n: int, seed: int) -> bytes:
    gen = HERE / "problems" / problem / "gen.py"
    return subprocess.run([sys.executable, "-I", str(gen), str(n), str(seed)], capture_output=True,
                          check=True, timeout=60).stdout


def command_for(case: dict, workdir: Path) -> list[str]:
    path = HERE / "solutions" / case["solution"]
    if case["language"] == "python3":
        return [sys.executable, "-I", str(path)]
    std = "c++20" if case["language"] == "cpp20" else "c++17"
    return [str(programs.compile_cpp(path.read_text(encoding="utf-8"), workdir, case["id"], std))]


def build_case(case: dict, tests: list[tuple[bytes, bytes]], workdir: Path, time_limit_ms: int) -> dict:
    cmd = command_for(case, workdir)
    # The first run of a new binary pays one-off OS costs (macOS scans it, ~250 ms); not measured.
    programs.run(cmd, tests[0][0], time_limit_ms)
    timings = []
    for tier, (n, (test_input, expected)) in enumerate(zip(TIERS, tests), start=1):
        result = programs.run(cmd, test_input, time_limit_ms)
        status = result.status if result.status != "OK" else (
            "AC" if programs.same_tokens(result.stdout, expected) else "WA")
        timings.append({"tier": tier, "max_n": n, "status": status, "time_ms": result.time_ms,
                        "memory_kb": result.memory_kb})
    verdict = next((t["status"] for t in timings if t["status"] != "AC"), "AC")
    problem = PROBLEMS[case["problem"]]
    return {
        "problem_title": problem["title"],
        "target_complexity": problem["target_complexity"],
        "language": case["language"],
        "source_code": (HERE / "solutions" / case["solution"]).read_text(encoding="utf-8"),
        "verdict": verdict,
        "subtask_timings": timings,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--time-limit-ms", type=int, default=1000)
    parser.add_argument("--only", nargs="*", help="case ids to rebuild (default: all)")
    args = parser.parse_args(argv)

    cases = [c for c in CASES if not args.only or c["id"] in args.only]
    out_dir = HERE / "requests"
    out_dir.mkdir(exist_ok=True)
    tests: dict[str, list[tuple[bytes, bytes]]] = {}
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        for problem in sorted({c["problem"] for c in cases}):
            ref = programs.compile_cpp((HERE / "problems" / problem / "ref.cpp").read_text(encoding="utf-8"),
                                       work, f"ref-{problem}")
            pairs = []
            for tier, n in enumerate(TIERS, start=1):
                test_input = generate_input(problem, n, seed=tier)
                expected = programs.run([str(ref)], test_input, 10_000)
                if expected.status != "OK":
                    raise SystemExit(f"reference for {problem} failed at N={n}: {expected.status}")
                pairs.append((test_input, expected.stdout))
            tests[problem] = pairs
        summary = {}
        for case in cases:
            body = build_case(case, tests[case["problem"]], work, args.time_limit_ms)
            errors = schemas.validate(schemas.ANALYZE_REQUEST, body)
            if errors:
                raise SystemExit(f"{case['id']}: request does not match the contract: {errors}")
            (out_dir / f"{case['id']}.json").write_text(json.dumps(body, indent=2) + "\n", encoding="utf-8")
            summary[case["id"]] = [f"{t['status']} {t['time_ms']}ms" for t in body["subtask_timings"]]
            print(f"{case['id']:<26} {body['verdict']:<4} " + " | ".join(summary[case["id"]]), flush=True)

    info_path = HERE / "build_info.json"
    info = json.loads(info_path.read_text(encoding="utf-8")) if args.only and info_path.exists() else {}
    info.update({
        "built_utc": datetime.now(UTC).isoformat(timespec="seconds"),
        "commit": git_commit(),
        "machine": f"{platform.system()} {platform.release()} {platform.machine()}",
        "compiler": programs.compiler_version(),
        "python": platform.python_version(),
        "time_limit_ms": args.time_limit_ms,
        "seeds": "seed = tier number",
    })
    info.setdefault("cases", {}).update(summary)
    info_path.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
