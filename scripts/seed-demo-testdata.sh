#!/usr/bin/env bash
# Idempotently populates and self-verifies testdata (init.yml + data.zip) on the Docker
# `problems_data` volume for the seeded problem in `002_seed.sql`:
#   Longest Increasing Energy Chain (33333333-3333-4333-8333-333333333301)
#
# Run after `docker compose --profile full up -d --build` (or `--profile workers`) so
# Frontend/Swagger demos can submit directly against the seeded problem without `IE`.
set -euo pipefail

PROBLEM_ID="33333333-3333-4333-8333-333333333301"
CASES_PER_TIER="${VERIFY_CASES_PER_TIER:-3}"

docker compose --profile workers run --rm --no-deps --entrypoint /opt/dmoj-venv/bin/python3 -e PROBLEM_ID="$PROBLEM_ID" -e CASES_PER_TIER="$CASES_PER_TIER" judge-verify-worker - <<'PY'
import os
import subprocess
import tempfile
import zipfile
from pathlib import Path
import yaml

problem_id = os.environ["PROBLEM_ID"]
cases_per_tier = int(os.environ.get("CASES_PER_TIER", "3"))
target_dir = Path("/data/problems") / problem_id
init_path = target_dir / "init.yml"
zip_path = target_dir / "data.zip"

if init_path.is_file() and zip_path.is_file():
    print(f"OK: Seed testdata already present at {target_dir}")
    raise SystemExit(0)

gen_code = """import random, sys
n = int(sys.argv[1])
seed = int(sys.argv[2])
rng = random.Random(seed)
print(n)
print(" ".join(str(rng.randint(1, 10**9)) for _ in range(n)))
"""

ref_cpp = """#include <bits/stdc++.h>
using namespace std;
int main(){ios::sync_with_stdio(false);cin.tie(nullptr);int n;cin>>n;vector<int> t;for(int i=0;i<n;i++){int x;cin>>x;auto it=lower_bound(t.begin(),t.end(),x);if(it==t.end())t.push_back(x);else *it=x;}cout<<t.size()<<"\\n";}
"""

tiers = [
    {"tier": 1, "max_n": 100, "points": 25},
    {"tier": 2, "max_n": 1000, "points": 25},
    {"tier": 3, "max_n": 10000, "points": 25},
    {"tier": 4, "max_n": 100000, "points": 25},
]

with tempfile.TemporaryDirectory(prefix="algobloom-seed-") as tmp:
    tmp_path = Path(tmp)
    gen_file = tmp_path / "generator.py"
    ref_file = tmp_path / "reference.cpp"
    ref_bin = tmp_path / "reference_bin"
    gen_file.write_text(gen_code, encoding="utf-8")
    ref_file.write_text(ref_cpp, encoding="utf-8")

    subprocess.run(["g++", "-O2", "-std=c++20", str(ref_file), "-o", str(ref_bin)], check=True)

    target_dir.mkdir(parents=True, exist_ok=True)
    batches = []
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for t in tiers:
            batched = []
            for k in range(1, cases_per_tier + 1):
                seed = t["tier"] * 1000 + k
                inp = subprocess.check_output(["python3", str(gen_file), str(t["max_n"]), str(seed)])
                out = subprocess.check_output([str(ref_bin)], input=inp)
                in_name = f"{t['tier']}.{k}.in"
                out_name = f"{t['tier']}.{k}.out"
                zf.writestr(in_name, inp)
                zf.writestr(out_name, out)
                batched.append({"in": in_name, "out": out_name})
            batches.append({"batched": batched, "points": t["points"]})

    init_path.write_text(yaml.safe_dump({"archive": "data.zip", "test_cases": batches}, sort_keys=False), encoding="utf-8")

    verify_cmd = f"submit {problem_id} CPP20 {ref_file} -tl 2.000 -ml 262144\nquit\n"
    res = subprocess.run(
        ["dmoj-cli", "-c", os.environ["DMOJ_JUDGE_CONFIG"], "--no-ansi", "-e", "CPP20"],
        input=verify_cmd,
        text=True,
        capture_output=True,
        check=True,
    )
    if "AC [" not in res.stdout or "TLE [" in res.stdout or "WA [" in res.stdout:
        raise RuntimeError(f"Self-verification failed:\n{res.stdout}\n{res.stderr}")

print(f"OK: Generated and cptbox-verified seeded testdata at {target_dir} ({len(tiers)} tiers x {cases_per_tier} cases)")
PY
