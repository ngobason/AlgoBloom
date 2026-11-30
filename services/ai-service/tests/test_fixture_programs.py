"""Run the programs inside the generate-problem fixture (= the openapi.yaml example).

#12 DoD: generator_code takes N and seed from sys.argv and works for the 4 tiers. The fixture is
what MOCK_AI returns and what Gateway/Judge integrate against first, so it must actually run:
the generator is deterministic per seed and emits valid tests for N = 10^2..10^5, and the C++
reference matches every sample output.
"""

import json
import shutil
import subprocess
import sys

import pytest

from app.llm_client.mock import _fixture

PROBLEM = json.loads(_fixture("generate_problem"))
TIERS = [t["max_n"] for t in PROBLEM["subtask_tiers"]]


@pytest.fixture(scope="module")
def generator(tmp_path_factory):
    path = tmp_path_factory.mktemp("gen") / "generator.py"
    path.write_text(PROBLEM["generator_code"], encoding="utf-8")
    return path


def _generate(generator, n: int, seed: int) -> str:
    out = subprocess.run([sys.executable, "-I", str(generator), str(n), str(seed)], capture_output=True,
                         text=True, timeout=30, check=True)
    return out.stdout


@pytest.mark.parametrize("n", TIERS)
def test_generator_emits_valid_test_for_each_tier(generator, n):
    lines = _generate(generator, n, seed=7).split("\n")
    assert int(lines[0]) == n
    values = [int(v) for v in lines[1].split()]
    assert len(values) == n and all(1 <= v <= 10**9 for v in values)


def test_generator_is_deterministic_per_seed(generator):
    assert _generate(generator, 1000, 42) == _generate(generator, 1000, 42)
    assert _generate(generator, 1000, 42) != _generate(generator, 1000, 43)


# The reference uses <bits/stdc++.h>, which GCC provides; clang (macOS) does not, so a tiny shim
# header is supplied for local runs. The judge itself compiles with GCC.
_SHIM = "\n".join(f"#include <{h}>" for h in
                  ["algorithm", "iostream", "vector", "string", "map", "set", "queue", "cstdio", "cstring",
                   "climits", "cmath", "numeric", "utility", "functional", "deque", "stack", "unordered_map"])


@pytest.fixture(scope="module")
def reference_binary(tmp_path_factory):
    cxx = shutil.which("g++") or shutil.which("clang++")
    if cxx is None:
        pytest.skip("no C++ compiler available")
    work = tmp_path_factory.mktemp("ref")
    (work / "bits").mkdir()
    (work / "bits" / "stdc++.h").write_text(_SHIM + "\n", encoding="utf-8")
    src = work / "ref.cpp"
    src.write_text(PROBLEM["reference_solution_cpp"], encoding="utf-8")
    binary = work / "ref"
    subprocess.run([cxx, "-std=c++17", "-O2", "-I", str(work), str(src), "-o", str(binary)], check=True,
                   capture_output=True, timeout=120)
    return binary


@pytest.mark.parametrize("case", PROBLEM["sample_cases"], ids=lambda c: c["input"].split("\n")[0])
def test_reference_matches_samples(reference_binary, case):
    out = subprocess.run([str(reference_binary)], input=case["input"], capture_output=True, text=True,
                         timeout=10, check=True)
    assert out.stdout.split() == case["output"].split()


def test_reference_handles_largest_tier(reference_binary, generator):
    test_input = _generate(generator, TIERS[-1], seed=1)
    out = subprocess.run([str(reference_binary)], input=test_input, capture_output=True, text=True,
                         timeout=10, check=True)
    answer = int(out.stdout)
    assert 0 <= answer < TIERS[-1]
