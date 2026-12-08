"""Closed-loop load test for the AI service: N workers send requests back to back.

Reports p50/p95/p99 latency, throughput and error rate, plus the conditions T15 asks for
(commit, MOCK_AI state from /health, endpoint, concurrency, warm-up, duration).

Usage (from services/ai-service):
    INTERNAL_API_KEY=... uv run python loadtest/run.py --endpoint analyze -c 10 -d 30
    uv run python loadtest/run.py --endpoint health -c 50 -d 20 --out results.json

Mock numbers measure the service itself (parsing, validation, middleware); they say nothing about
Gemini latency or quota. Run live-provider tests separately and label them as such.

Closed loop means latency and throughput are coupled (mean latency = concurrency / throughput) and
a slow server receives less load; compare configurations at the same concurrency, repeat runs and
report the median.
"""

import argparse
import asyncio
import json
import os
import platform
import statistics
import subprocess
import sys
import time
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import httpx2 as httpx

HERE = Path(__file__).resolve().parent
PAYLOADS = {
    "analyze": ("/internal/ai/analyze-complexity", HERE / "payloads" / "analyze.json"),
    "generate": ("/internal/ai/generate-problem", HERE / "payloads" / "generate.json"),
    "health": ("/health", None),
}


def percentile(sorted_ms: list[float], q: float) -> float:
    if not sorted_ms:
        return float("nan")
    k = (len(sorted_ms) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(sorted_ms) - 1)
    return sorted_ms[lo] + (sorted_ms[hi] - sorted_ms[lo]) * (k - lo)


def git_commit() -> str:
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                              cwd=HERE, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


async def worker(client, method, path, body, headers, stop_at, record_from, samples, statuses, last_end):
    while (now := time.perf_counter()) < stop_at:
        started = now
        try:
            r = await client.request(method, path, content=body, headers=headers)
            code = r.status_code
        except httpx.HTTPError as exc:
            code = type(exc).__name__
        ended = time.perf_counter()
        if started >= record_from:  # drop warm-up requests
            statuses[code] += 1
            if isinstance(code, int) and 200 <= code < 300:  # latency of successful requests only
                samples.append((ended - started) * 1000)
            last_end[0] = max(last_end[0], ended)


async def run(args) -> dict:
    path, payload_file = PAYLOADS[args.endpoint]
    method = "GET" if payload_file is None else "POST"
    body = payload_file.read_bytes() if payload_file else None
    headers = {"Content-Type": "application/json"}
    key = os.environ.get("INTERNAL_API_KEY")
    if method == "POST":
        if not key:
            sys.exit("INTERNAL_API_KEY is required for POST endpoints")
        headers["X-Internal-API-Key"] = key

    limits = httpx.Limits(max_connections=args.concurrency, max_keepalive_connections=args.concurrency)
    started_utc = datetime.now(UTC).isoformat(timespec="seconds")
    async with httpx.AsyncClient(base_url=args.base_url, limits=limits, timeout=args.timeout) as client:
        health = (await client.get("/health")).json()
        samples: list[float] = []
        statuses: Counter = Counter()
        last_end = [0.0]
        start = time.perf_counter()
        record_from = start + args.warmup
        stop_at = record_from + args.duration
        await asyncio.gather(*(worker(client, method, path, body, headers, stop_at, record_from, samples, statuses,
                                      last_end) for _ in range(args.concurrency)))
    measured_s = max(last_end[0] - record_from, 1e-9)

    ms = sorted(samples)
    ok = sum(n for code, n in statuses.items() if isinstance(code, int) and 200 <= code < 300)
    total = sum(statuses.values())
    return {
        "conditions": {
            "started_utc": started_utc,
            "commit": git_commit(),
            "base_url": args.base_url,
            "endpoint": f"{method} {path}",
            "mock_ai": health.get("mock_ai"),
            "concurrency": args.concurrency,
            "server_workers": args.server_workers,
            "server_cpus": args.server_cpus,
            "warmup_s": args.warmup,
            "duration_s": args.duration,
            "measured_s": round(measured_s, 2),
            "request_bytes": len(body) if body else 0,
            "client_host": f"{platform.system()} {platform.machine()}, Python {platform.python_version()}",
            "note": args.note,
        },
        "results": {
            "requests": total,
            "throughput_rps": round(total / measured_s, 1),
            "successful": ok,
            "error_rate": round(1 - ok / total, 4) if total else None,
            "latency_ms": {  # successful requests only
                "p50": round(percentile(ms, 0.50), 2),
                "p95": round(percentile(ms, 0.95), 2),
                "p99": round(percentile(ms, 0.99), 2),
                "mean": round(statistics.fmean(ms), 2) if ms else None,
                "max": round(ms[-1], 2) if ms else None,
            },
            "status_counts": {str(k): v for k, v in sorted(statuses.items(), key=lambda kv: str(kv[0]))},
        },
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--base-url", default="http://localhost:8001")
    p.add_argument("--endpoint", choices=sorted(PAYLOADS), default="analyze")
    p.add_argument("-c", "--concurrency", type=int, default=10)
    p.add_argument("-d", "--duration", type=float, default=30, help="measured seconds")
    p.add_argument("--warmup", type=float, default=5, help="seconds discarded before measuring")
    p.add_argument("--timeout", type=float, default=60)
    p.add_argument("--server-workers", type=int, help="uvicorn workers of the server under test (recorded)")
    p.add_argument("--server-cpus", type=float, help="CPU limit of the server under test (recorded)")
    p.add_argument("--note", default="", help="free text, e.g. 'docker, MOCK_AI=true, laptop on battery'")
    p.add_argument("--out", type=Path, help="also write the JSON result here")
    args = p.parse_args()

    result = asyncio.run(run(args))
    text = json.dumps(result, indent=2)
    print(text)
    if args.out:
        args.out.write_text(text + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
