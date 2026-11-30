"""Compile and run small programs with a time limit, measuring wall time and peak memory.

Used for team-written evaluation code. Model-written programs (generate-problem output) are run
through the same functions but only inside the sandbox container (see run.py --exec).
"""

import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path

# <bits/stdc++.h> is GCC-only; clang (macOS) gets a shim with the headers these programs use.
_SHIM_HEADERS = ["algorithm", "cmath", "cstdio", "cstring", "climits", "deque", "functional", "iostream",
                 "map", "numeric", "queue", "random", "set", "stack", "string", "unordered_map",
                 "unordered_set", "utility", "vector", "bitset", "array", "tuple", "iomanip", "cassert"]
_KILL_GRACE_S = 0.1
_MAX_OUTPUT_BYTES = 64 * 1024 * 1024


class CompileError(Exception):
    pass


@dataclass(frozen=True)
class RunResult:
    status: str  # OK, TLE, RE
    time_ms: int
    memory_kb: int
    stdout: bytes


def compiler() -> str:
    cxx = os.environ.get("CXX") or shutil.which("g++") or shutil.which("clang++")
    if not cxx:
        raise CompileError("no C++ compiler found (set CXX)")
    return cxx


def compiler_version() -> str:
    out = subprocess.run([compiler(), "--version"], capture_output=True, text=True, check=False).stdout
    return out.splitlines()[0] if out else "unknown"


def compile_cpp(source: str, workdir: Path, name: str = "prog", std: str = "c++17") -> Path:
    shim = workdir / "shim" / "bits"
    shim.mkdir(parents=True, exist_ok=True)
    (shim / "stdc++.h").write_text("".join(f"#include <{h}>\n" for h in _SHIM_HEADERS), encoding="utf-8")
    src = workdir / f"{name}.cpp"
    src.write_text(source, encoding="utf-8")
    binary = workdir / name
    proc = subprocess.run([compiler(), f"-std={std}", "-O2", "-I", str(shim.parent), str(src), "-o", str(binary)],
                          capture_output=True, text=True, timeout=120, check=False)
    if proc.returncode != 0:
        raise CompileError(proc.stderr[-2000:])
    return binary


def _limit_resources(cpu_s: int, file_bytes: int):
    def apply() -> None:
        import resource

        resource.setrlimit(resource.RLIMIT_CPU, (cpu_s, cpu_s + 1))
        resource.setrlimit(resource.RLIMIT_FSIZE, (file_bytes, file_bytes))
        os.setsid()

    return apply


def run(cmd: list[str], stdin: bytes, time_limit_ms: int, cwd: Path | None = None) -> RunResult:
    """Run with a wall-clock limit; output past _MAX_OUTPUT_BYTES makes the run fail (RE)."""
    limit_s = time_limit_ms / 1000
    with tempfile.TemporaryDirectory() as tmp:
        in_path, out_path = Path(tmp, "in"), Path(tmp, "out")
        in_path.write_bytes(stdin)
        with in_path.open("rb") as fin, out_path.open("wb") as fout:
            start = time.perf_counter()
            proc = subprocess.Popen(cmd, stdin=fin, stdout=fout, stderr=subprocess.DEVNULL, cwd=cwd,
                                    env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                                    preexec_fn=_limit_resources(int(limit_s) + 2, _MAX_OUTPUT_BYTES))
            timer = threading.Timer(limit_s + _KILL_GRACE_S, _kill_group, args=(proc.pid,))
            timer.start()
            try:
                _, status, usage = os.wait4(proc.pid, 0)
            finally:
                timer.cancel()
            elapsed = time.perf_counter() - start
            proc.returncode = os.waitstatus_to_exitcode(status)
        # ru_maxrss is bytes on macOS and kilobytes on Linux.
        memory_kb = usage.ru_maxrss // 1024 if sys.platform == "darwin" else usage.ru_maxrss
        if elapsed > limit_s:
            return RunResult("TLE", time_limit_ms + 1, memory_kb, b"")
        stdout = out_path.read_bytes()
        result = "OK" if proc.returncode == 0 else "RE"
        return RunResult(result, max(1, round(elapsed * 1000)), memory_kb, stdout)


def _kill_group(pid: int) -> None:
    try:
        os.killpg(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def same_tokens(a: bytes, b: bytes) -> bool:
    return a.split() == b.split()
