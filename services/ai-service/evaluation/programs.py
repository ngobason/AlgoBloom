"""Compile and run small programs with a time limit, measuring wall time and peak memory.

Every run goes through a tiny C launcher that forks the program and reports the child's own
wait4() usage. Measuring from Python directly is wrong on Linux: a child's ru_maxrss starts
from the parent's peak (the Python process), not from zero.

Used for team-written evaluation code. Model-written programs (generate-problem output) go
through the same functions, but run.py only does that inside the sandbox container.
"""

import os
import resource
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass
from functools import cache
from pathlib import Path

# Only for compilers without <bits/stdc++.h> (clang/libc++); GCC keeps its real header.
_SHIM_HEADERS = ["algorithm", "array", "bitset", "cassert", "cctype", "chrono", "climits", "cmath", "complex",
                 "cstdint", "cstdio", "cstdlib", "cstring", "ctime", "deque", "fstream", "functional", "iomanip",
                 "iostream", "iterator", "limits", "list", "map", "numeric", "queue", "random", "set", "sstream",
                 "stack", "string", "tuple", "unordered_map", "unordered_set", "utility", "vector"]
_KILL_GRACE_S = 0.1
_MAX_OUTPUT_BYTES = 64 * 1024 * 1024

_LAUNCHER_C = r"""
#include <signal.h>
#include <stdio.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
/* launcher REPORT_FILE PROGRAM [ARGS...]: run PROGRAM, write "maxrss signal exitcode wall_us". */
int main(int argc, char **argv) {
    if (argc < 3) return 125;
    struct timespec t0, t1;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    pid_t pid = fork();
    if (pid < 0) return 125;
    if (pid == 0) { execvp(argv[2], argv + 2); _exit(127); }
    int status; struct rusage ru;
    if (wait4(pid, &status, 0, &ru) < 0) return 125;
    clock_gettime(CLOCK_MONOTONIC, &t1);
    long wall_us = (t1.tv_sec - t0.tv_sec) * 1000000L + (t1.tv_nsec - t0.tv_nsec) / 1000;
    FILE *f = fopen(argv[1], "w");
    if (!f) return 125;
    fprintf(f, "%ld %d %d %ld\n", (long)ru.ru_maxrss, WIFSIGNALED(status) ? WTERMSIG(status) : 0,
            WIFEXITED(status) ? WEXITSTATUS(status) : -1, wall_us);
    fclose(f);
    return 0;
}
"""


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


@cache
def _scratch() -> Path:
    return Path(tempfile.mkdtemp(prefix="algobloom-eval-"))


@cache
def _needs_shim() -> bool:
    probe = _scratch() / "probe.cpp"
    probe.write_text("#include <bits/stdc++.h>\nint main() {}\n", encoding="utf-8")
    proc = subprocess.run([compiler(), "-fsyntax-only", str(probe)], capture_output=True, check=False, timeout=60)
    return proc.returncode != 0


@cache
def _shim_dir() -> Path:
    shim = _scratch() / "shim"
    (shim / "bits").mkdir(parents=True, exist_ok=True)
    (shim / "bits" / "stdc++.h").write_text("".join(f"#include <{h}>\n" for h in _SHIM_HEADERS), encoding="utf-8")
    return shim


@cache
def _launcher() -> Path:
    cc = os.environ.get("CC") or shutil.which("cc") or shutil.which("gcc") or shutil.which("clang")
    if not cc:
        raise CompileError("no C compiler found for the launcher (set CC)")
    src, binary = _scratch() / "launcher.c", _scratch() / "launcher"
    src.write_text(_LAUNCHER_C, encoding="utf-8")
    proc = subprocess.run([cc, "-O2", str(src), "-o", str(binary)], capture_output=True, text=True, check=False,
                          timeout=60)
    if proc.returncode != 0:
        raise CompileError(f"launcher: {proc.stderr[-500:]}")
    return binary


def compile_cpp(source: str, workdir: Path, name: str = "prog", std: str = "c++17") -> Path:
    src = workdir / f"{name}.cpp"
    src.write_text(source, encoding="utf-8")
    binary = workdir / name
    include = ["-I", str(_shim_dir())] if _needs_shim() else []
    proc = subprocess.run([compiler(), f"-std={std}", "-O2", *include, str(src), "-o", str(binary)],
                          capture_output=True, text=True, timeout=120, check=False)
    if proc.returncode != 0:
        raise CompileError(proc.stderr[-2000:])
    return binary


def _limits(cpu_s: int):
    def apply() -> None:  # runs between fork and exec: only async-signal-safe-ish setrlimit calls
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_s, cpu_s + 1))
        resource.setrlimit(resource.RLIMIT_FSIZE, (_MAX_OUTPUT_BYTES, _MAX_OUTPUT_BYTES))

    return apply


def _kill_group(pid: int) -> None:
    try:
        os.killpg(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def run(cmd: list[str], stdin: bytes, time_limit_ms: int, cwd: Path | None = None) -> RunResult:
    """Run with a wall-clock limit in a fresh temporary directory (unless cwd is given).

    The whole process group is killed afterwards, so background children do not outlive the run.
    Output past _MAX_OUTPUT_BYTES makes the run fail (RE); CPU-limit kills count as TLE.
    """
    limit_s = time_limit_ms / 1000
    launcher = _launcher()
    with tempfile.TemporaryDirectory() as tmp:
        in_path, out_path, report = Path(tmp, "in"), Path(tmp, "out"), Path(tmp, "report")
        in_path.write_bytes(stdin)
        with in_path.open("rb") as fin, out_path.open("wb") as fout:
            start = time.perf_counter()
            proc = subprocess.Popen([str(launcher), str(report), *cmd], stdin=fin, stdout=fout,
                                    stderr=subprocess.DEVNULL, cwd=cwd or tmp, start_new_session=True,
                                    env={"PATH": "/usr/local/bin:/usr/bin:/bin", "LC_ALL": "C"},
                                    preexec_fn=_limits(int(limit_s) + 2))
            timer = threading.Timer(limit_s + _KILL_GRACE_S, _kill_group, args=(proc.pid,))
            timer.start()
            try:
                proc.wait()
            except BaseException:
                _kill_group(proc.pid)
                proc.wait()
                raise
            finally:
                timer.cancel()
                _kill_group(proc.pid)
            elapsed = time.perf_counter() - start
        fields = report.read_text().split() if report.exists() else []
        if len(fields) != 4 or elapsed > limit_s:
            return RunResult("TLE", time_limit_ms + 1, int(fields[0]) // _rss_unit() if fields else 0, b"")
        maxrss, term_signal, exit_code, wall_us = (int(f) for f in fields)
        memory_kb = maxrss // _rss_unit()
        if term_signal == signal.SIGXCPU or wall_us > time_limit_ms * 1000:
            return RunResult("TLE", time_limit_ms + 1, memory_kb, b"")
        status = "OK" if term_signal == 0 and exit_code == 0 else "RE"
        return RunResult(status, max(1, round(wall_us / 1000)), memory_kb, out_path.read_bytes())


def _rss_unit() -> int:
    """ru_maxrss is bytes on macOS and kilobytes on Linux."""
    return 1024 if os.uname().sysname == "Darwin" else 1


def same_tokens(a: bytes, b: bytes) -> bool:
    return a.split() == b.split()
