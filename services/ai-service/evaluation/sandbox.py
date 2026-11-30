"""Run untrusted (model-written) programs, one short-lived container per compile or run.

The checking logic stays on the host; a container only ever holds one program, so a program
cannot touch the checker, forge its result or outlive its run (the launcher is PID 1 and the
container goes away with it). Containers have no network, a read-only root, no capabilities,
limited CPU/memory/swap/pids/open files and no log storage; output is read with a size cap.
"""

import hashlib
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
    """None if usable, else the reason. Fails closed on a stale image (built from another
    launcher.c) or a host where the container's cgroup memory peak cannot be read."""
    rebuild = f"docker build -t {image} evaluation/sandbox"
    try:
        proc = subprocess.run(["docker", "run", "--rm", "--network", "none", "--log-driver", "none", image, "sh", "-c",
                               "cat /usr/local/share/algobloom-launcher.sha256 && test -r /sys/fs/cgroup/memory.peak"],
                              capture_output=True, text=True, timeout=120, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return f"docker not usable ({type(exc).__name__})"
    if proc.returncode == 125 or "Unable to find image" in proc.stderr:
        return f"image {image} not found ({rebuild})"
    expected = hashlib.sha256(programs.LAUNCHER_SOURCE.read_bytes()).hexdigest()
    lines = proc.stdout.split()
    if not lines or lines[0] != expected:
        return f"image {image} is stale ({rebuild})"
    if proc.returncode != 0:
        return "the container cannot read its cgroup memory peak (cgroup v2 needed); memory checks would fail open"
    return None


def _base_args(name: str, workdir: Path, writable: bool, fsize: int | None = None) -> list[str]:
    limits = ["--ulimit", f"fsize={fsize}"] if fsize else []
    return ["docker", "run", "-i", "--rm", "--name", name, "--network", "none", "--read-only",
            "--tmpfs", "/tmp:rw,exec,size=256m", "--cpus", "1", "--memory", "1g", "--memory-swap", "1g",
            "--pids-limit", "64", "--ulimit", "nofile=256", *limits, "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges", "--log-driver", "none", "--user", "10002:10002",
            "-e", "TMPDIR=/tmp", "-v", f"{workdir}:/w:{'rw' if writable else 'ro'}", "-w", "/w", IMAGE]


def _remove(name: str) -> None:
    try:
        subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=60, check=False)
    except (OSError, subprocess.TimeoutExpired):
        pass  # the container still ends by itself: the launcher or `timeout` is its PID 1


def _execute(args: list[str], name: str, stdin: bytes, timeout_s: float,
             max_stdout: int) -> tuple[bytes, str, bool, int | None]:
    """Run docker with capped output; returns (stdout, stderr tail, stopped early, docker exit code)."""
    try:
        proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as exc:
        raise SandboxError(f"docker not usable ({type(exc).__name__})") from None
    out, err = bytearray(), bytearray()
    stopped = threading.Event()

    def pump(stream, buf, limit, keep_tail):
        while chunk := stream.read(65536):
            if stopped.is_set() and not keep_tail:
                continue  # keep draining so docker can shut the container down
            buf.extend(chunk)
            if len(buf) > limit:
                if keep_tail:
                    del buf[:-limit]
                else:
                    stopped.set()
                    proc.kill()  # never block in this thread; the container is removed below

    def feed():
        try:
            proc.stdin.write(stdin)
            proc.stdin.close()
        except (BrokenPipeError, ValueError, OSError):
            pass

    threads = [threading.Thread(target=pump, args=(proc.stdout, out, max_stdout, False), daemon=True),
               threading.Thread(target=pump, args=(proc.stderr, err, _STDERR_TAIL, True), daemon=True),
               threading.Thread(target=feed, daemon=True)]
    for t in threads:
        t.start()
    try:
        proc.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        stopped.set()
    finally:
        proc.kill()
        proc.wait()
        _remove(name)
        for t in threads:
            t.join(timeout=10)
    code = None if stopped.is_set() else proc.returncode
    return bytes(out[:max_stdout + 1]), err.decode("utf-8", "replace"), stopped.is_set(), code


def _daemon_failed(code: int | None, err: str) -> bool:
    """docker run exits 125 when the daemon could not start the container (126/127: the command
    could not run). Program output alone (e.g. g++ diagnostics under '#line 1 "docker:"') never counts."""
    return code == 125 or (code in (126, 127) and err.lstrip().startswith("docker:"))


class DockerRunner:
    """Compile and run inside per-program containers; files live in a host work directory."""

    def __init__(self, workdir: Path):
        # The container user (10002) writes the compiled binary into a world-writable directory,
        # so it lives inside the caller's private (0700) temporary directory.
        self.workdir = workdir / "w"
        self.workdir.mkdir()
        self.workdir.chmod(0o777)

    def path(self, host_path: Path) -> str:
        return "/w/" + host_path.relative_to(self.workdir).as_posix()

    python = "python"

    def compile(self, source: str, name: str) -> str:
        src = self.workdir / f"{name}.cpp"
        src.write_text(source, encoding="utf-8")
        src.chmod(0o644)
        cname = f"algobloom-eval-{uuid.uuid4().hex[:12]}"
        # fsize caps the binary the linker writes into the host work directory.
        args = [*_base_args(cname, self.workdir, writable=True, fsize=programs.MAX_OUTPUT_BYTES), "timeout",
                "-s", "KILL", str(programs.COMPILE_TIMEOUT_S), "g++", "-std=c++17", "-O2", self.path(src),
                "-o", f"/w/{name}"]
        _, err, killed, code = _execute(args, cname, b"", programs.COMPILE_TIMEOUT_S + STARTUP_ALLOWANCE_S, 1 << 20)
        if _daemon_failed(code, err):
            raise SandboxError(f"docker failed to compile: {err[-300:]}")
        timed_out = killed or code in (124, 137)  # 124/137: `timeout -s KILL` fired
        if timed_out or code != 0 or not (self.workdir / name).is_file():  # a killed linker can leave a partial file
            raise programs.CompileError(("compilation timed out" if timed_out else err[-2000:]) or "compilation failed")
        return f"/w/{name}"

    def run(self, cmd: list[str], stdin: bytes, time_limit_ms: int) -> programs.RunResult:
        time_limit_ms = min(time_limit_ms, programs.MAX_TIME_LIMIT_MS)
        cname = f"algobloom-eval-{uuid.uuid4().hex[:12]}"
        args = [*_base_args(cname, self.workdir, writable=False), "algobloom-launch",
                *programs.launcher_args(time_limit_ms), "-", *cmd]
        out, err, killed, code = _execute(args, cname, stdin, time_limit_ms / 1000 + STARTUP_ALLOWANCE_S,
                                          programs.MAX_OUTPUT_BYTES)
        if killed:
            if len(out) > programs.MAX_OUTPUT_BYTES:  # stopped for flooding its output
                return programs.RunResult("RE", 0, 0, b"")
            return programs.RunResult("TLE", time_limit_ms + 1, 0, b"")
        if _daemon_failed(code, err):
            raise SandboxError(f"docker failed to run: {err[-300:]}")
        # Anything else without a report was caused by the program: a failed run, not a harness error.
        return programs.parse_report(err, time_limit_ms, out) if "REPORT " in err else programs.RunResult("RE", 0, 0, b"")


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
