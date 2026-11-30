"""Run the programs inside one generate-problem response and report what works.

Checks (each true/false, with a short note when false):
- generator_runs: generator_code exits 0 with non-empty output for every tier's max_n (seeds 1, 2)
- generator_deterministic: same seed twice gives the same test
- reference_compiles: reference_solution_cpp compiles as C++17
- samples_match: the reference reproduces every sample output
- reference_runs_all_tiers: the reference exits 0 on each tier's generated test within that tier's
  time_limit_ms (measured on this machine)

Passing all checks does not prove the reference is correct; that needs an independent solution
(the judge's verification step). Stdlib only, so it also runs inside the sandbox image:
    python -m evaluation.checks problem.json   # prints the result as JSON
"""

import json
import sys
import tempfile
from pathlib import Path

from evaluation import programs

GENERATOR_LIMIT_MS = 10_000
SEEDS = (1, 2)
CHECKS = ("generator_runs", "generator_deterministic", "reference_compiles", "samples_match",
          "reference_runs_all_tiers")


def _generate(generator: Path, n: int, seed: int) -> programs.RunResult:
    return programs.run([sys.executable, "-I", str(generator), str(n), str(seed)], b"", GENERATOR_LIMIT_MS,
                        cwd=generator.parent)


def check_problem(problem: dict) -> dict:
    result: dict = {name: False for name in CHECKS}
    notes: dict[str, str] = {}
    tiers = sorted(problem["subtask_tiers"], key=lambda t: t["tier"])
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        generator = work / "generator.py"
        generator.write_text(problem["generator_code"], encoding="utf-8")

        tests: dict[int, bytes] = {}
        failures = []
        for tier in tiers:
            for seed in SEEDS:
                run = _generate(generator, tier["max_n"], seed)
                if run.status != "OK" or not run.stdout.strip():
                    failures.append(f"N={tier['max_n']} seed={seed}: {run.status if run.status != 'OK' else 'empty'}")
                elif seed == SEEDS[0]:
                    tests[tier["tier"]] = run.stdout
        result["generator_runs"] = not failures
        if failures:
            notes["generator_runs"] = "; ".join(failures)[:300]

        if tiers:
            again = _generate(generator, tiers[1 if len(tiers) > 1 else 0]["max_n"], SEEDS[0])
            first = tests.get(tiers[1 if len(tiers) > 1 else 0]["tier"])
            result["generator_deterministic"] = first is not None and again.stdout == first

        try:
            binary = programs.compile_cpp(problem["reference_solution_cpp"], work, "reference")
        except programs.CompileError as exc:
            notes["reference_compiles"] = str(exc)[-300:]
            return {**result, "notes": notes}
        result["reference_compiles"] = True

        mismatched = []
        for i, case in enumerate(problem["sample_cases"]):
            run = programs.run([str(binary)], case["input"].encode(), 5000)
            if run.status != "OK" or not programs.same_tokens(run.stdout, case["output"].encode()):
                mismatched.append(f"sample {i + 1}: {run.status}")
        result["samples_match"] = not mismatched
        if mismatched:
            notes["samples_match"] = "; ".join(mismatched)[:300]

        slow = []
        for tier in tiers:
            test = tests.get(tier["tier"])
            if test is None:
                slow.append(f"tier {tier['tier']}: no test")
                continue
            run = programs.run([str(binary)], test, tier["time_limit_ms"])
            if run.status != "OK" or not run.stdout.strip():
                slow.append(f"tier {tier['tier']}: {run.status if run.status != 'OK' else 'empty'} {run.time_ms}ms")
        result["reference_runs_all_tiers"] = not slow
        if slow:
            notes["reference_runs_all_tiers"] = "; ".join(slow)[:300]
    return {**result, "notes": notes}


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    problem = json.loads(Path(args[0]).read_text(encoding="utf-8"))
    print(json.dumps(check_problem(problem)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
