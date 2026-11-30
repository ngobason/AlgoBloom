"""Run untrusted (model-written) programs, one short-lived container per compile or run.

The checking logic stays on the host; a container only ever holds one program, so a program
cannot touch the checker, forge its result or outlive its run (the launcher is PID 1 and the
container goes away with it). Containers have no network, a read-only root, no capabilities,
limited CPU/memory/swap/pids/open files and no log storage; output is read with a size cap.
"""

import subprocess
import threading
import uuid
from pathlib import Path

from evaluation import programs

IMAGE = "algobloom-eval-sandbox"
STARTUP_ALLOWANCE_S = 20  # container start/stop on top of the program's own limit
_STDERR_TAIL = 64 * 1024


class SandboxError(Exception):
    """The sandbox itself failed (no Docker, image missing, daemon error); not the program's fault."""


def docker_available(image: str = IMAGE) -> str | None:
    """None if usable, else the reason."""
    try:
        proc = subprocess.run(["docker", "image", "inspect", image], capture_output=True, timeout=30, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return f"docker not usable ({type(exc).__name__})"
    return None if proc.returncode == 0 else f"image {image} not found (docker build -t {image} evaluation/sandbox)"


def _base_args(name: str, workdir: Path, writable: bool) -> list[str]:
    return ["docker", "run", "-i", "--rm", "--name", name, "--network", "none", "--read-only",
            "--tmpfs", "/tmp:rw,exec,size=256m", "--cpus", "1", "--memory", "1g", "--memory-swap", "1g",
            "--pids-limit", "64", "--ulimit", "nofile=256", "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges", "--log-driver", "none", "--user", "10002:10002",
            "-e", "TMPDIR=/tmp", "-v", f"{workdir}:/w:{'rw' if writable else 'ro'}", "-w", "/w", IMAGE]


def _remove(name: str) -> None:
    subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=60, check=False)


def _execute(args: list[str], name: str, stdin: bytes, timeout_s: float, max_stdout: int) -> tuple[bytes, str, bool]:
    """Run docker with capped output; returns (stdout, stderr tail, killed)."""
    try:
        proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as exc:
        raise SandboxError(f"docker not usable ({type(exc).__name__})") from None
    out, err = bytearray(), bytearray()
    killed, overflow = threading.Event(), threading.Event()

    def pump(stream, buf, limit, keep_tail):
        while chunk := stream.read(65536):
            if killed.is_set() and not keep_tail:
                continue  # keep draining so the docker CLI can exit
            buf.extend(chunk)
            if len(buf) > limit:
                if keep_tail:
                    del buf[:-limit]
                else:
                    killed.set()
                    overflow.set()
                    _remove(name)
                    proc.kill()

    readers = [threading.Thread(target=pump, args=(proc.stdout, out, max_stdout, False), daemon=True),
               threading.Thread(target=pump, args=(proc.stderr, err, _STDERR_TAIL, True), daemon=True)]
    for t in readers:
        t.start()
    try:
        try:
            proc.stdin.write(stdin)
        except BrokenPipeError:
            pass
        proc.stdin.close()
        proc.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        killed.set()
    finally:
        _remove(name)
        proc.kill()
        proc.wait()
        for t in readers:
            t.join(timeout=10)
    return bytes(out), err.decode("utf-8", "replace"), killed.is_set() or overflow.is_set()


class DockerRunner:
    """Compile and run inside per-program containers; files live in a host work directory."""

    def __init__(self, workdir: Path):
        self.workdir = workdir
        workdir.chmod(0o777)  # the container user (10002) writes the compiled binary here

    def path(self, host_path: Path) -> str:
        return "/w/" + host_path.relative_to(self.workdir).as_posix()

    python = "python"

    def compile(self, source: str, name: str) -> str:
        src = self.workdir / f"{name}.cpp"
        src.write_text(source, encoding="utf-8")
        src.chmod(0o644)
        cname = f"algobloom-eval-{uuid.uuid4().hex[:12]}"
        args = [*_base_args(cname, self.workdir, writable=True), "timeout", "-s", "KILL",
                str(programs.COMPILE_TIMEOUT_S), "g++", "-std=c++17", "-O2", self.path(src), "-o", f"/w/{name}"]
        _, err, killed = _execute(args, cname, b"", programs.COMPILE_TIMEOUT_S + STARTUP_ALLOWANCE_S, 1 << 20)
        if killed or not (self.workdir / name).is_file():
            raise programs.CompileError(("compilation timed out" if killed else err[-2000:]) or "compilation failed")
        return f"/w/{name}"

    def run(self, cmd: list[str], stdin: bytes, time_limit_ms: int) -> programs.RunResult:
        time_limit_ms = min(time_limit_ms, programs.MAX_TIME_LIMIT_MS)
        cname = f"algobloom-eval-{uuid.uuid4().hex[:12]}"
        args = [*_base_args(cname, self.workdir, writable=False), "algobloom-launch",
                *programs.launcher_args(time_limit_ms), "-", *cmd]
        out, err, killed = _execute(args, cname, stdin, time_limit_ms / 1000 + STARTUP_ALLOWANCE_S,
                                    programs.MAX_OUTPUT_BYTES)
        if killed:
            if len(out) > programs.MAX_OUTPUT_BYTES:  # stopped for flooding its output
                return programs.RunResult("RE", 0, 0, b"")
            return programs.RunResult("TLE", time_limit_ms + 1, 0, b"")
        if "REPORT " not in err:
            raise SandboxError(f"container produced no report: {err[-300:]}")
        return programs.parse_report(err, time_limit_ms, out)


class LocalRunner:
    """Same interface on this machine, no isolation: only for team-written code and the mock fixture."""

    def __init__(self, workdir: Path):
        self.workdir = workdir

    def path(self, host_path: Path) -> str:
        return str(host_path)

    @property
    def python(self) -> str:
        import sys

        return sys.executable

    def compile(self, source: str, name: str) -> str:
        return str(programs.compile_cpp(source, self.workdir, name))

    def run(self, cmd: list[str], stdin: bytes, time_limit_ms: int) -> programs.RunResult:
        return programs.run(cmd, stdin, min(time_limit_ms, programs.MAX_TIME_LIMIT_MS), cwd=self.workdir)
