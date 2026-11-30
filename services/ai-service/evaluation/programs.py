"""Compile and run small programs with a time limit, measuring wall time and peak memory.

Every run goes through a tiny C launcher that forks the program and reports the child's own
wait4() usage. Measuring from Python directly is wrong on Linux: a child's ru_maxrss starts
from the parent's peak (the Python process), not from zero.

Used for team-written evaluation code. Model-written programs (generate-problem output) go
through the same functions, but run.py only does that inside the sandbox container.
"""

import atexit
import os
import shutil
import signal
import subprocess
import tempfile
import threading
from dataclasses import dataclass
from functools import cache
from pathlib import Path

# Only for compilers without <bits/stdc++.h> (clang/libc++); GCC keeps its real header.
_SHIM_HEADERS = ["algorithm", "array", "bitset", "cassert", "cctype", "chrono", "climits", "cmath", "complex",
                 "cstdint", "cstdio", "cstdlib", "cstring", "ctime", "deque", "fstream", "functional", "iomanip",
                 "iostream", "iterator", "limits", "list", "map", "numeric", "queue", "random", "set", "sstream",
                 "stack", "string", "tuple", "unordered_map", "unordered_set", "utility", "vector"]
_KILL_GRACE_S = 0.1
MAX_OUTPUT_BYTES = 64 * 1024 * 1024
MAX_TIME_LIMIT_MS = 10_000  # model-chosen limits are clamped to this
COMPILE_TIMEOUT_S = 120

_LAUNCHER_C = r"""
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
/* launcher [-t MS] [-c CPU_S] [-f BYTES] REPORT PROGRAM [ARGS...]
   Runs PROGRAM in its own process group with the given limits, kills the group when the wall
   limit passes or the program ends, and writes "maxrss signal exitcode wall_us timed_out" to
   REPORT ("-" = stderr; the program's own stderr then goes to /dev/null). */
static volatile sig_atomic_t expired = 0;
static void on_alarm(int sig) { (void)sig; expired = 1; }
int main(int argc, char **argv) {
    long limit_ms = 0, cpu_s = 0, fsize = 0;
    int i = 1;
    for (; i + 1 < argc && argv[i][0] == '-' && argv[i][1] && !argv[i][2]; i += 2) {
        if (argv[i][1] == 't') limit_ms = atol(argv[i + 1]);
        else if (argv[i][1] == 'c') cpu_s = atol(argv[i + 1]);
        else if (argv[i][1] == 'f') fsize = atol(argv[i + 1]);
        else return 125;
    }
    if (argc - i < 2) return 125;
    const char *report = argv[i];
    char **cmd = argv + i + 1;
    int to_stderr = strcmp(report, "-") == 0;
    struct timespec t0, t1;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    pid_t pid = fork();
    if (pid < 0) return 125;
    if (pid == 0) {
        setpgid(0, 0);
        if (cpu_s > 0) { struct rlimit r = {cpu_s, cpu_s + 1}; setrlimit(RLIMIT_CPU, &r); }
        if (fsize > 0) { struct rlimit r = {fsize, fsize}; setrlimit(RLIMIT_FSIZE, &r); }
        if (to_stderr) { int fd = open("/dev/null", O_WRONLY); if (fd >= 0) dup2(fd, 2); }
        execvp(cmd[0], cmd);
        _exit(127);
    }
    setpgid(pid, pid);
    if (limit_ms > 0) {
        struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_handler = on_alarm; sigaction(SIGALRM, &sa, 0);
        struct itimerval it = {{0, 0}, {limit_ms / 1000, (limit_ms % 1000) * 1000}};
        setitimer(ITIMER_REAL, &it, 0);
    }
    int status = 0; struct rusage ru;
    while (wait4(pid, &status, 0, &ru) < 0) {
        if (errno != EINTR) return 125;
        if (expired) kill(-pid, SIGKILL);
    }
    clock_gettime(CLOCK_MONOTONIC, &t1);
    kill(-pid, SIGKILL); /* background children of the program do not outlive it */
    long wall_us = (t1.tv_sec - t0.tv_sec) * 1000000L + (t1.tv_nsec - t0.tv_nsec) / 1000;
    FILE *f = to_stderr ? stderr : fopen(report, "w");
    if (!f) return 125;
    fprintf(f, "\nREPORT %ld %d %d %ld %d\n", (long)ru.ru_maxrss, WIFSIGNALED(status) ? WTERMSIG(status) : 0,
            WIFEXITED(status) ? WEXITSTATUS(status) : -1, wall_us, (int)expired);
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
    path = Path(tempfile.mkdtemp(prefix="algobloom-eval-"))
    atexit.register(shutil.rmtree, path, ignore_errors=True)
    return path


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
    proc = subprocess.Popen([compiler(), f"-std={std}", "-O2", *include, str(src), "-o", str(binary)],
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        _, stderr = proc.communicate(timeout=COMPILE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        _kill_group(proc.pid)  # g++ runs cc1plus as a child; kill both
        proc.communicate()
        raise CompileError(f"compilation took longer than {COMPILE_TIMEOUT_S} s") from None
    if proc.returncode != 0:
        raise CompileError(stderr[-2000:])
    return binary


def _kill_group(pid: int) -> None:
    try:
        os.killpg(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def launcher_args(time_limit_ms: int) -> list[str]:
    """Limits for the launcher: wall limit, CPU limit, output file size."""
    return ["-t", str(time_limit_ms + round(_KILL_GRACE_S * 1000)), "-c", str(time_limit_ms // 1000 + 2),
            "-f", str(MAX_OUTPUT_BYTES)]


def parse_report(text: str, time_limit_ms: int, stdout: bytes) -> RunResult:
    """Turn the launcher's REPORT line (the last one) into a RunResult."""
    lines = [line for line in text.splitlines() if line.startswith("REPORT ")]
    fields = lines[-1].split()[1:] if lines else []
    if len(fields) != 5 or not all(f.lstrip("-").isdigit() for f in fields):
        return RunResult("TLE", time_limit_ms + 1, 0, b"")
    maxrss, term_signal, exit_code, wall_us, expired = (int(f) for f in fields)
    memory_kb = maxrss // _rss_unit()
    if expired or term_signal == signal.SIGXCPU or wall_us > time_limit_ms * 1000:
        return RunResult("TLE", time_limit_ms + 1, memory_kb, b"")
    status = "OK" if term_signal == 0 and exit_code == 0 else "RE"
    return RunResult(status, max(1, round(wall_us / 1000)), memory_kb, stdout)


def run(cmd: list[str], stdin: bytes, time_limit_ms: int, cwd: Path | None = None) -> RunResult:
    """Run on this machine with a wall-clock limit, in a fresh temporary directory by default.

    The launcher kills the program's process group when it ends or runs out of time; a timer
    here is the backstop. Output past MAX_OUTPUT_BYTES makes the run fail (RE); CPU-limit kills
    count as TLE. No isolation: only for team-written code and the mock's fixture.
    """
    time_limit_ms = min(time_limit_ms, 60_000)
    with tempfile.TemporaryDirectory() as tmp:
        in_path, out_path, report = Path(tmp, "in"), Path(tmp, "out"), Path(tmp, "report")
        in_path.write_bytes(stdin)
        with in_path.open("rb") as fin, out_path.open("wb") as fout:
            proc = subprocess.Popen([str(_launcher()), *launcher_args(time_limit_ms), str(report), *cmd],
                                    stdin=fin, stdout=fout, stderr=subprocess.DEVNULL, cwd=cwd or tmp,
                                    start_new_session=True, env={"PATH": "/usr/local/bin:/usr/bin:/bin", "LC_ALL": "C"})
            timer = threading.Timer(time_limit_ms / 1000 + 2, _kill_group, args=(proc.pid,))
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
        text = report.read_text() if report.exists() else ""
        return parse_report(text, time_limit_ms, out_path.read_bytes())


def _rss_unit() -> int:
    """ru_maxrss is bytes on macOS and kilobytes on Linux."""
    return 1024 if os.uname().sysname == "Darwin" else 1


def same_tokens(a: bytes, b: bytes) -> bool:
    return a.split() == b.split()
