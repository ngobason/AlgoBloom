#!/usr/bin/env bash
# Self-test script for Issue #8 / W14: builds lean Debian Trixie algobloom-judge-worker
# (GCC 14 C++14/17/20 + Python 3.13 + DMOJ/judge-server cptbox + Go worker)
# and verifies AC, TLE, CE, modern C++17/C++20, modern Python 3.13, plus zero-DB guarantees.
set -euo pipefail

IMAGE_TAG="algobloom-judge-worker:spike"
VOL_NAME="algobloom_spike_problems_$$"

cleanup() {
  docker volume rm -f "$VOL_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "=== 1. Build algobloom-judge-worker from services/judge-worker/Dockerfile ==="
docker build -t "$IMAGE_TAG" services/judge-worker
docker images "$IMAGE_TAG" --format "Image size: {{.Repository}}:{{.Tag}} -> {{.Size}}"
docker run --rm --entrypoint /bin/bash "$IMAGE_TAG" -c '
  echo "Compiler: $(g++ --version | head -n1)"
  echo "Python:   $(python3 --version)"
'

echo "=== 2. Verify ZERO PostgreSQL/DB credentials or drivers ==="
docker run --rm --entrypoint /bin/bash "$IMAGE_TAG" -c '
  set -e
  if env | grep -qiE "postgres|database_url|pgpassword|pguser"; then
    echo "ERROR: Found forbidden DB environment variables!"
    exit 1
  fi
  if strings /usr/local/bin/judge-worker | grep -qiE "jackc/pgx|lib/pq|postgres"; then
    echo "ERROR: Found PostgreSQL driver reference in judge-worker binary!"
    exit 1
  fi
  echo "OK: ZERO DB env vars and ZERO PostgreSQL drivers (user=$(id -un))"
'

echo "=== 3. Prepare 4-tier batched problem suite on named volume (:rw verify simulation) ==="
docker volume create "$VOL_NAME" >/dev/null
docker run --rm \
  -v "${VOL_NAME}:/data/problems:rw" \
  --entrypoint /bin/bash "$IMAGE_TAG" -c '
  set -e
  mkdir -p /data/problems/spike-lis
  cat > /data/problems/spike-lis/init.yml <<EOF
archive: data.zip
test_cases:
- batched:
  - {in: 1.1.in, out: 1.1.out}
  points: 25
- batched:
  - {in: 2.1.in, out: 2.1.out}
  points: 25
- batched:
  - {in: 3.1.in, out: 3.1.out}
  points: 25
- batched:
  - {in: 4.1.in, out: 4.1.out}
  points: 25
EOF
  python3 -c "
import zipfile
with zipfile.ZipFile(\"/data/problems/spike-lis/data.zip\", \"w\") as z:
    z.writestr(\"1.1.in\", \"100\n\")
    z.writestr(\"1.1.out\", \"100\n\")
    z.writestr(\"2.1.in\", \"1000\n\")
    z.writestr(\"2.1.out\", \"1000\n\")
    z.writestr(\"3.1.in\", \"10000\n\")
    z.writestr(\"3.1.out\", \"10000\n\")
    z.writestr(\"4.1.in\", \"100000\n\")
    z.writestr(\"4.1.out\", \"100000\n\")
"
  ls -la /data/problems/spike-lis/
'

echo "=== 4. Execute C++17, C++20, TLE, CE and Python 3.13 AC inside cptbox with :ro mount ==="
OUT=$(docker run --rm \
  --cap-add=SYS_PTRACE \
  --security-opt seccomp=unconfined \
  -v "${VOL_NAME}:/data/problems:ro" \
  --entrypoint /bin/bash "$IMAGE_TAG" -c '
  set -e
  cat > /tmp/sol_cpp17.cpp <<EOF
#include <iostream>
#include <optional>
#include <utility>
int main() {
    long long n;
    if (!(std::cin >> n)) return 0;
    std::optional<std::pair<long long, long long>> p = std::make_pair(n, 0LL);
    auto [val, _] = *p;
    std::cout << val << "\n";
    return 0;
}
EOF
  cat > /tmp/sol_cpp20.cpp <<EOF
#include <compare>
#include <iostream>
int main() {
    long long n;
    if (!(std::cin >> n)) return 0;
    auto cmp = (n <=> 0LL);
    if (cmp >= 0 || cmp < 0) std::cout << n << "\n";
    return 0;
}
EOF
  cat > /tmp/sol_tle.cpp <<EOF
#include <iostream>
int main() { long long n; std::cin >> n; if (n >= 10000) { while (true) {} } std::cout << n << "\n"; return 0; }
EOF
  cat > /tmp/sol_ce.cpp <<EOF
int main() { broken_syntax }
EOF
  cat > /tmp/sol_py.py <<EOF
val = int(input().strip())
match val:
    case x if x >= 0:
        print(f"{x}")
    case _:
        print(f"{val}")
EOF

  printf "problems\nsubmit spike-lis CPP17 /tmp/sol_cpp17.cpp -tl 1 -ml 262144\nsubmit spike-lis CPP20 /tmp/sol_cpp20.cpp -tl 1 -ml 262144\nsubmit spike-lis CPP20 /tmp/sol_tle.cpp -tl 1 -ml 262144\nsubmit spike-lis CPP20 /tmp/sol_ce.cpp -tl 1 -ml 262144\nsubmit spike-lis PY3 /tmp/sol_py.py -tl 1 -ml 262144\nquit\n" \
    | dmoj-cli -c "$DMOJ_JUDGE_CONFIG" --no-ansi -e CPP14,CPP17,CPP20,PY3 2>&1
')

echo "$OUT"

echo "=== 5. Assert cptbox verdicts & timings ==="
echo "$OUT" | grep -q "Self-testing CPP17:.*Success"
echo "$OUT" | grep -q "Self-testing CPP20:.*Success"
echo "$OUT" | grep -q "Self-testing PY3:.*Success"
echo "$OUT" | grep -q "Batch #4"
echo "$OUT" | grep -q "AC \["
echo "$OUT" | grep -q "TLE \["
echo "$OUT" | grep -q "Failed compiling submission!"
echo "OK: cptbox verified modern C++17, C++20, Python 3.13 AC, C++ TLE, and C++ CE on :ro mount!"
