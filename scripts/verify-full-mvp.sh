#!/usr/bin/env bash
# AlgoBloom Week 14 Full-Stack End-to-End MVP Verification Script
# Verifies ALL 4 services working together end-to-end with ZERO simulated Redis results:
#   PostgreSQL 16 + Redis 7 + Go Core Gateway (:8000) + Python FastAPI AI (:8001)
#   + Go Judge Verify Worker (:rw cptbox) + Go Judge Worker (:ro cptbox) + Swagger UI (:8080)
#
# Usage:
#   ./scripts/verify-full-mvp.sh             # uses existing running stack or boots compose --profile full
#   KEEP_UP=1 ./scripts/verify-full-mvp.sh   # keep containers running after verification
set -euo pipefail

GATEWAY_URL="${GATEWAY_URL:-http://127.0.0.1:8000}"
SWAGGER_URL="${SWAGGER_URL:-http://127.0.0.1:8080}"
KEEP_UP="${KEEP_UP:-0}"
BOOT_COMPOSE="${BOOT_COMPOSE:-1}"

cleanup() {
  if [ "$BOOT_COMPOSE" = "1" ] && [ "$KEEP_UP" != "1" ]; then
    echo "=== Tearing down full-stack verification containers ==="
    docker compose --profile full down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [ "$BOOT_COMPOSE" = "1" ]; then
  echo "=== [0/7] Booting full AlgoBloom stack (docker compose --profile full up -d --build --wait) ==="
  docker compose --profile full up -d --build --wait
  docker compose --profile full ps
fi

poll_job() {
  local token="$1"
  local job_id="$2"
  local timeout_sec="${3:-60}"
  local elapsed=0
  while [ "$elapsed" -lt "$timeout_sec" ]; do
    local resp
    resp=$(curl -sf -H "Authorization: Bearer $token" "$GATEWAY_URL/api/v1/jobs/$job_id")
    local st
    st=$(echo "$resp" | python3 -c 'import sys,json; print(json.load(sys.stdin)["status"])')
    if [ "$st" = "COMPLETED" ] || [ "$st" = "FAILED" ]; then
      echo "$resp"
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  echo "ERROR: Job $job_id timed out after ${timeout_sec}s" >&2
  return 1
}

echo "=== [1/7] Health checks & negative 401 check ==="
curl -sf "$GATEWAY_URL/health" | grep -q '"status":"ok"'
curl -sfI "$SWAGGER_URL/" | grep -q "200"
CODE_401=$(curl -sS -o /dev/null -w "%{http_code}" "$GATEWAY_URL/api/v1/auth/me")
[ "$CODE_401" = "401" ]
echo "OK: Gateway /health=200, Swagger=200, unauth /auth/me=401"

echo "=== [2/7] Register Teacher & Student + RBAC 403 check ==="
SUFFIX="$(date +%s)"
T_TOKEN=$(curl -sf -X POST "$GATEWAY_URL/api/v1/auth/register" -H "Content-Type: application/json" \
  -d "{\"email\":\"mvp.teacher.${SUFFIX}@algobloom.edu.vn\",\"password\":\"StrongPass123!\",\"full_name\":\"MVP Teacher\",\"role\":\"TEACHER\"}" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["access_token"])')

S_REG=$(curl -sf -X POST "$GATEWAY_URL/api/v1/auth/register" -H "Content-Type: application/json" \
  -d "{\"email\":\"mvp.student.${SUFFIX}@algobloom.edu.vn\",\"password\":\"StrongPass123!\",\"full_name\":\"MVP Student\",\"role\":\"STUDENT\"}")
S_TOKEN=$(echo "$S_REG" | python3 -c 'import sys,json; print(json.load(sys.stdin)["access_token"])')

CODE_403=$(curl -sS -o /dev/null -w "%{http_code}" -X POST "$GATEWAY_URL/api/v1/problems/generate" \
  -H "Authorization: Bearer $S_TOKEN" -H "Content-Type: application/json" \
  -d '{"tags":["dp"],"difficulty":1600}')
[ "$CODE_403" = "403" ]
echo "OK: Teacher & Student registered; STUDENT POST /problems/generate blocked with 403"

echo "=== [3/7] Real Async Problem Generation + Real cptbox 4-Tier Self-Verification (#9) ==="
GEN_RESP=$(curl -sS -w "\n%{http_code}" -X POST "$GATEWAY_URL/api/v1/problems/generate" \
  -H "Authorization: Bearer $T_TOKEN" -H "Content-Type: application/json" \
  -d '{"tags":["dp","binary-search"],"difficulty":1600,"time_limit_ms":1000,"memory_limit_mb":256}')
[ "$(echo "$GEN_RESP" | tail -n1)" = "202" ]
GEN_JOB=$(echo "$GEN_RESP" | sed '$d' | python3 -c 'import sys,json; print(json.load(sys.stdin)["job_id"])')
echo "Enqueued PROBLEM_GENERATE job=$GEN_JOB — waiting for judge-verify-worker (cptbox :rw)..."

GEN_DONE=$(poll_job "$T_TOKEN" "$GEN_JOB" 90)
echo "Job result: $GEN_DONE"
PROB_ID=$(echo "$GEN_DONE" | python3 -c '
import sys, json
d = json.load(sys.stdin)
assert d["status"] == "COMPLETED", f"Expected COMPLETED, got {d}"
assert d["result"]["verified"] is True, f"Expected verified=True, got {d}"
assert d["result"]["tiers_passed"] == 4, f"Expected 4 verified tiers, got {d}"
print(d["resource_id"])
')
echo "OK: Problem $PROB_ID verified across all 4 tiers in cptbox and PUBLISHED!"

echo "=== [4/7] Problem Detail ETag -> 304 & Zero Secret Leak ==="
HDR=$(mktemp)
PROB_BODY=$(curl -sf -D "$HDR" -H "Authorization: Bearer $S_TOKEN" "$GATEWAY_URL/api/v1/problems/$PROB_ID")
ETAG=$(grep -i '^etag:' "$HDR" | tr -d '\r' | awk '{print $2}')
rm -f "$HDR"
echo "$PROB_BODY" | python3 -c 'import sys,json; d=json.load(sys.stdin); assert "generator_code" not in d and "reference_solution_cpp" not in d and "storage_path" not in d'
CODE_304=$(curl -sS -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $S_TOKEN" -H "If-None-Match: $ETAG" "$GATEWAY_URL/api/v1/problems/$PROB_ID")
[ "$CODE_304" = "304" ]
echo "OK: ETag=$ETAG -> HTTP 304 Not Modified, zero internal secret leak"

echo "=== [5/7] Real cptbox Grading (#10): O(N^2) TLE + O(N log N) AC + Syntax Error CE ==="
# 5a. O(N^2) solution for Trimming the Garden -> must pass small tiers and TLE on large tiers!
CODE_ON2='#include <bits/stdc++.h>
using namespace std;
int main(){ios::sync_with_stdio(false);cin.tie(NULL);int n;if(!(cin>>n))return 0;vector<long long> a(n);for(int i=0;i<n;i++)cin>>a[i];vector<int> dp(n,1);int best=0;for(int i=0;i<n;i++){for(int j=0;j<i;j++)if(a[j]<a[i])dp[i]=max(dp[i],dp[j]+1);best=max(best,dp[i]);}cout<<n-best<<"\n";}'
SUB_TLE_PAYLOAD=$(python3 -c 'import json,sys; print(json.dumps({"problem_id":sys.argv[1],"language":"cpp20","source_code":sys.argv[2]}))' "$PROB_ID" "$CODE_ON2")
SUB_TLE_RESP=$(curl -sf -X POST "$GATEWAY_URL/api/v1/submissions" -H "Authorization: Bearer $S_TOKEN" -H "Content-Type: application/json" -d "$SUB_TLE_PAYLOAD")
SUB_TLE_ID=$(echo "$SUB_TLE_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["submission_id"])')
SUB_TLE_JOB=$(echo "$SUB_TLE_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["job_id"])')
echo "Grading O(N^2) submission=$SUB_TLE_ID in real cptbox..."
TLE_JOB_DONE=$(poll_job "$S_TOKEN" "$SUB_TLE_JOB" 90)
TLE_SUB=$(curl -sf -H "Authorization: Bearer $S_TOKEN" "$GATEWAY_URL/api/v1/submissions/$SUB_TLE_ID")
echo "$TLE_SUB" | python3 -c '
import sys, json
d = json.load(sys.stdin)
st = d["status"]
sc = d["score"]
timings = d.get("subtask_timings") or []
assert st == "TLE", f"Expected TLE for O(N^2), got {st} (timings={timings})"
assert 0 < sc < 100, f"Expected partial score, got {sc}"
assert len(timings) == 4, f"Expected 4 tiers, got {timings}"
summary = [(t["tier"], t["status"], t["time_ms"]) for t in timings]
print(f"OK: O(N^2) graded live -> status={st} score={sc} tiers={summary}")
'

# 5b. O(N log N) C++20 solution (with real C++20 syntax) -> must get AC (100)!
CODE_AC='#include <bits/stdc++.h>
#include <compare>
using namespace std;
int main(){ios::sync_with_stdio(false);cin.tie(NULL);int n;if(!(cin>>n))return 0;auto cmp=(n<=>0);vector<long long> t;for(int i=0;i<n;i++){long long x;cin>>x;auto it=lower_bound(t.begin(),t.end(),x);if(it==t.end())t.push_back(x);else *it=x;}if(cmp>=0)cout<<n-(long long)t.size()<<"\n";}'
SUB_AC_PAYLOAD=$(python3 -c 'import json,sys; print(json.dumps({"problem_id":sys.argv[1],"language":"cpp20","source_code":sys.argv[2]}))' "$PROB_ID" "$CODE_AC")
SUB_AC_RESP=$(curl -sf -X POST "$GATEWAY_URL/api/v1/submissions" -H "Authorization: Bearer $S_TOKEN" -H "Content-Type: application/json" -d "$SUB_AC_PAYLOAD")
SUB_AC_ID=$(echo "$SUB_AC_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["submission_id"])')
SUB_AC_JOB=$(echo "$SUB_AC_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["job_id"])')
poll_job "$S_TOKEN" "$SUB_AC_JOB" 90 >/dev/null
AC_SUB=$(curl -sf -H "Authorization: Bearer $S_TOKEN" "$GATEWAY_URL/api/v1/submissions/$SUB_AC_ID")
echo "$AC_SUB" | python3 -c '
import sys, json
d = json.load(sys.stdin)
st = d["status"]
sc = d["score"]
mx = d["max_time_ms"]
assert st == "AC" and sc == 100, f"Expected AC/100, got {d}"
print(f"OK: O(N log N) C++20 graded live -> status={st} score={sc} max_ms={mx}")
'

# 5c. Python 3.13 solution (with f-string) -> must get AC (100)!
CODE_PY='import bisect, sys
data = sys.stdin.buffer.read().split()
n = int(data[0])
t = []
for tok in data[1:1 + n]:
    x = int(tok)
    idx = bisect.bisect_left(t, x)
    if idx == len(t):
        t.append(x)
    else:
        t[idx] = x
print(f"{n - len(t)}")'
SUB_PY_PAYLOAD=$(python3 -c 'import json,sys; print(json.dumps({"problem_id":sys.argv[1],"language":"python3","source_code":sys.argv[2]}))' "$PROB_ID" "$CODE_PY")
SUB_PY_RESP=$(curl -sf -X POST "$GATEWAY_URL/api/v1/submissions" -H "Authorization: Bearer $S_TOKEN" -H "Content-Type: application/json" -d "$SUB_PY_PAYLOAD")
SUB_PY_ID=$(echo "$SUB_PY_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["submission_id"])')
SUB_PY_JOB=$(echo "$SUB_PY_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["job_id"])')
poll_job "$S_TOKEN" "$SUB_PY_JOB" 90 >/dev/null
PY_SUB=$(curl -sf -H "Authorization: Bearer $S_TOKEN" "$GATEWAY_URL/api/v1/submissions/$SUB_PY_ID")
echo "$PY_SUB" | python3 -c '
import sys, json
d = json.load(sys.stdin)
st = d["status"]
sc = d["score"]
mx = d["max_time_ms"]
assert st == "AC" and sc == 100, f"Expected Python3 AC/100, got {d}"
print(f"OK: O(N log N) Python 3.13 graded live -> status={st} score={sc} max_ms={mx}")
'

# 5d. Broken syntax -> CE -> analyze blocked with 422!
SUB_CE_RESP=$(curl -sf -X POST "$GATEWAY_URL/api/v1/submissions" -H "Authorization: Bearer $S_TOKEN" -H "Content-Type: application/json" \
  -d "{\"problem_id\":\"$PROB_ID\",\"language\":\"cpp20\",\"source_code\":\"int main(){ broken_syntax }\"}")
SUB_CE_ID=$(echo "$SUB_CE_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["submission_id"])')
SUB_CE_JOB=$(echo "$SUB_CE_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["job_id"])')
poll_job "$S_TOKEN" "$SUB_CE_JOB" 60 >/dev/null
CE_SUB=$(curl -sf -H "Authorization: Bearer $S_TOKEN" "$GATEWAY_URL/api/v1/submissions/$SUB_CE_ID")
echo "$CE_SUB" | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["status"]=="CE" and d.get("compiler_output"), d'
CODE_CE_GATE=$(curl -sS -o /dev/null -w "%{http_code}" -X POST -H "Authorization: Bearer $S_TOKEN" "$GATEWAY_URL/api/v1/submissions/$SUB_CE_ID/analyze")
[ "$CODE_CE_GATE" = "422" ]
echo "OK: Broken C++ graded live -> CE; POST /analyze blocked by Hard 422 CE Gate"

echo "=== [6/7] On-Demand Big-O Hint + Server Canonicalizer ai_cache Hit ==="
A1=$(curl -sf -X POST -H "Authorization: Bearer $S_TOKEN" "$GATEWAY_URL/api/v1/submissions/$SUB_TLE_ID/analyze")
echo "$A1" | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["cached"] is False and d["detected_complexity"]; print("Analyze #1 OK: cached=False detected=", d["detected_complexity"])'

CODE_ON2_COMMENTED="// student added comment to try bypassing cache"$'\n'"${CODE_ON2}"$'\n'"/* trailing block */"
SUB_TLE2_PAYLOAD=$(python3 -c 'import json,sys; print(json.dumps({"problem_id":sys.argv[1],"language":"cpp20","source_code":sys.argv[2]}))' "$PROB_ID" "$CODE_ON2_COMMENTED")
SUB_TLE2_RESP=$(curl -sf -X POST "$GATEWAY_URL/api/v1/submissions" -H "Authorization: Bearer $S_TOKEN" -H "Content-Type: application/json" -d "$SUB_TLE2_PAYLOAD")
SUB_TLE2_ID=$(echo "$SUB_TLE2_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["submission_id"])')
SUB_TLE2_JOB=$(echo "$SUB_TLE2_RESP" | python3 -c 'import sys,json; print(json.load(sys.stdin)["job_id"])')
poll_job "$S_TOKEN" "$SUB_TLE2_JOB" 90 >/dev/null

A2=$(curl -sf -X POST -H "Authorization: Bearer $S_TOKEN" "$GATEWAY_URL/api/v1/submissions/$SUB_TLE2_ID/analyze")
echo "$A2" | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["cached"] is True, d; print("Analyze #2 (commented variant) OK: cached=True (0 extra LLM calls!)")'

echo "=== [7/7] ALL FULL-STACK E2E MVP ASSERTIONS PASSED ==="
