"""Build the analyze-complexity evaluation requests from team-written solutions.

For every case: check the solution against the trusted reference at small N, then run it on one
generated test per tier (N = 10^2..10^5, seed = tier) several times and record the majority
status, median time and peak memory, as the judge would report them. The result is a request
body that matches the contract. By default the runs happen in the sandbox image (Linux, g++)
because the judge runs Linux and g++; --exec local uses this machine instead.

Usage (from services/ai-service; build the image first, see evaluation/README.md):
    uv run python -m evaluation.build_analyze [--repeats 3] [--exec docker|local] [--only ID ...]
"""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import uuid
from datetime import UTC, datetime
from pathlib import Path

from app import schemas
from evaluation import measure_analyze

HERE = Path(__file__).resolve().parent / "analyze"
TIERS = schemas.TIER_MAX_N
PROBLEMS = json.loads((HERE / "problems.json").read_text(encoding="utf-8"))
CASES = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
SANDBOX_IMAGE = "algobloom-eval-sandbox"
_SANDBOX_CODE = ("__init__.py", "programs.py", "measure_analyze.py")


def git_describe() -> str:
    try:
        return subprocess.run(["git", "describe", "--always", "--dirty"], capture_output=True, text=True,
                              cwd=HERE, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:16]


def _measure_in_docker(ids: list[str], repeats: int) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "evaluation").mkdir()
        for name in _SANDBOX_CODE:
            shutil.copyfile(HERE.parent / name, root / "evaluation" / name)
        shutil.copytree(HERE, root / "analyze", ignore=shutil.ignore_patterns("requests", "build_info.json"))
        for path in [root, *root.rglob("*")]:
            path.chmod(0o755 if path.is_dir() else 0o644)  # the container user is not the file owner
        name = f"algobloom-eval-build-{uuid.uuid4().hex[:12]}"
        try:
            proc = subprocess.run(
                ["docker", "run", "--rm", "--name", name, "--network", "none", "--read-only",
                 "--tmpfs", "/tmp:rw,exec,size=512m", "--cpus", "1", "--memory", "2g", "--memory-swap", "2g",
                 "--pids-limit", "128", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
                 "--log-driver", "none", "-e", "PYTHONDONTWRITEBYTECODE=1", "-e", "TMPDIR=/tmp",
                 "-v", f"{root}:/w:ro", "-w", "/w", SANDBOX_IMAGE,
                 "python", "-m", "evaluation.measure_analyze", "/w/analyze", str(repeats), *ids],
                stdout=subprocess.PIPE, text=True, timeout=3600, check=False)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise SystemExit(f"measurement in the sandbox failed ({type(exc).__name__})") from None
        finally:
            subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=60, check=False)
    if proc.returncode != 0:
        raise SystemExit("measurement in the sandbox failed (is the image built? see evaluation/README.md)")
    try:
        return json.loads(proc.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise SystemExit("measurement in the sandbox returned no result") from None


def request_body(case: dict, measured: dict) -> dict:
    timings = [{k: t[k] for k in ("tier", "max_n", "status", "time_ms", "memory_kb")} for t in measured["tiers"]]
    problem = PROBLEMS[case["problem"]]
    return {
        "problem_title": problem["title"],
        "target_complexity": problem["target_complexity"],
        "language": case["language"],
        "source_code": (HERE / "solutions" / case["solution"]).read_text(encoding="utf-8"),
        "verdict": next((t["status"] for t in timings if t["status"] != "AC"), "AC"),
        "subtask_timings": timings,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--exec", choices=("docker", "local"), default="docker")
    parser.add_argument("--only", nargs="*", default=[], help="case ids to rebuild (default: all)")
    args = parser.parse_args(argv)

    known = {c["id"] for c in CASES}
    if unknown := sorted(set(args.only) - known):
        parser.error(f"unknown case ids: {', '.join(unknown)}")
    cases = [c for c in CASES if not args.only or c["id"] in args.only]
    commit = git_describe()  # before any request file is rewritten
    if args.exec == "docker":
        result = _measure_in_docker([c["id"] for c in cases] if args.only else [], args.repeats)
    else:
        result = measure_analyze.measure(HERE, cases, PROBLEMS, args.repeats)

    out_dir = HERE / "requests"
    out_dir.mkdir(exist_ok=True)
    info_path = HERE / "build_info.json"
    info = json.loads(info_path.read_text(encoding="utf-8")) if args.only and info_path.exists() else {"cases": {}}
    built = datetime.now(UTC).isoformat(timespec="seconds")
    environment = f"{args.exec}: {result['platform']}, {result['compiler']}, Python {result['python']}"
    for case in cases:
        measured = result["cases"][case["id"]]
        if not measured["small_n_ok"]:
            raise SystemExit(f"{case['id']}: wrong answer at small N; the case is invalid")
        body = request_body(case, measured)
        if errors := schemas.validate(schemas.ANALYZE_REQUEST, body):
            raise SystemExit(f"{case['id']}: request does not match the contract: {errors}")
        (out_dir / f"{case['id']}.json").write_text(json.dumps(body, indent=2) + "\n", encoding="utf-8")
        problem_dir = HERE / "problems" / case["problem"]
        info["cases"][case["id"]] = {
            "built_utc": built,
            "environment": environment,
            "repeats": args.repeats,
            "time_limit_ms": measured["time_limit_ms"],
            "tiers": [f"{t['status']} {t['time_ms']}ms {t['runs_ms']}" for t in measured["tiers"]],
            "unstable_tiers": measured["unstable_tiers"],
            "sha256": {"solution": _sha256(HERE / "solutions" / case["solution"]),
                       "gen": _sha256(problem_dir / "gen.py"), "ref": _sha256(problem_dir / "ref.cpp")},
        }
        flag = f"  unstable tiers {measured['unstable_tiers']}" if measured["unstable_tiers"] else ""
        print(f"{case['id']:<26} {body['verdict']:<4} "
              + " | ".join(f"{t['status']} {t['time_ms']}ms" for t in body["subtask_timings"]) + flag, flush=True)
    info["commit"] = commit
    info["cases"] = dict(sorted(info["cases"].items()))
    info_path.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
