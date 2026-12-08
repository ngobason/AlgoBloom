"""Measure the analyze cases: run each solution on one generated test per tier, several times.

Stdlib only, so it runs inside the sandbox image (Linux, g++), which is closer to the judge than
the developer's machine. build_analyze.py calls it and turns the result into request bodies.

    python -m evaluation.measure_analyze ANALYZE_DIR REPEATS [CASE_ID ...]   # JSON on stdout
"""

import json
import platform
import statistics
import sys
import tempfile
from collections import Counter
from pathlib import Path

from evaluation import programs

TIERS = (100, 1_000, 10_000, 100_000)
SMALL_N, SMALL_SEEDS = 12, (101, 102, 103)
NEAR_LIMIT = 0.8  # a median above 80% of the limit may flip AC/TLE on another run or machine


def _generate(root: Path, problem: str, n: int, seed: int) -> bytes:
    gen = root / "problems" / problem / "gen.py"
    result = programs.run([sys.executable, "-I", str(gen), str(n), str(seed)], b"", 60_000)
    if result.status != "OK":
        raise SystemExit(f"generator {problem} failed at N={n}: {result.status}")
    return result.stdout


def _command(root: Path, case: dict, work: Path) -> list[str]:
    path = root / "solutions" / case["solution"]
    if case["language"] == "python3":
        return [sys.executable, "-I", str(path)]
    std = "c++20" if case["language"] == "cpp20" else "c++17"
    return [str(programs.compile_cpp(path.read_text(encoding="utf-8"), work, case["id"], std))]


def _status(result: programs.RunResult, expected: bytes) -> str:
    if result.status != "OK":
        return result.status
    return "AC" if programs.same_tokens(result.stdout, expected) else "WA"


def measure(root: Path, cases: list[dict], problems: dict, repeats: int) -> dict:
    out: dict = {"platform": f"{platform.system()} {platform.machine()}", "compiler": programs.compiler_version(),
                 "python": platform.python_version(), "cases": {}}
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        tests: dict[str, dict] = {}
        for problem in sorted({c["problem"] for c in cases}):
            ref = [str(programs.compile_cpp((root / "problems" / problem / "ref.cpp").read_text(encoding="utf-8"),
                                            work, f"ref-{problem}"))]
            pairs = {}
            for key, n, seed in [*((f"tier{t}", n, t) for t, n in enumerate(TIERS, 1)),
                                 *((f"small{s}", SMALL_N, s) for s in SMALL_SEEDS)]:
                test = _generate(root, problem, n, seed)
                expected = programs.run(ref, test, 10_000)
                if expected.status != "OK":
                    raise SystemExit(f"reference {problem} failed at N={n}: {expected.status}")
                pairs[key] = (test, expected.stdout)
            tests[problem] = pairs

        for case in cases:
            pairs, limit = tests[case["problem"]], problems[case["problem"]]["time_limit_ms"]
            cmd = _command(root, case, work)
            # Correctness at small N, where even exponential solutions finish.
            small = [_status(programs.run(cmd, *pairs[f"small{s}"][:1], 10_000), pairs[f"small{s}"][1])
                     for s in SMALL_SEEDS]
            programs.run(cmd, pairs["tier1"][0], limit)  # warm-up: first run of a new binary pays OS costs
            tiers, unstable = [], []
            for t, n in enumerate(TIERS, 1):
                test, expected = pairs[f"tier{t}"]
                runs = [programs.run(cmd, test, limit) for _ in range(repeats)]
                statuses = [_status(r, expected) for r in runs]
                status = Counter(statuses).most_common(1)[0][0]
                time_ms = round(statistics.median(r.time_ms for r in runs))
                memory_kb = max(r.memory_kb for r in runs)
                if len(set(statuses)) > 1 or (status == "AC" and time_ms > NEAR_LIMIT * limit):
                    unstable.append(t)
                tiers.append({"tier": t, "max_n": n, "status": status, "time_ms": time_ms, "memory_kb": memory_kb,
                              "runs_ms": [r.time_ms for r in runs]})
            out["cases"][case["id"]] = {"small_n_ok": small == ["AC"] * len(SMALL_SEEDS), "tiers": tiers,
                                        "unstable_tiers": unstable, "time_limit_ms": limit}
            print(f"measured {case['id']}", file=sys.stderr, flush=True)
    return out


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    root, repeats, only = Path(args[0]), int(args[1]), set(args[2:])
    cases = [c for c in json.loads((root / "cases.json").read_text(encoding="utf-8")) if not only or c["id"] in only]
    problems = json.loads((root / "problems.json").read_text(encoding="utf-8"))
    print(json.dumps(measure(root, cases, problems, repeats)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
