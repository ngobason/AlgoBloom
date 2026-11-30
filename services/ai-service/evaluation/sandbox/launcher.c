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
#ifdef __linux__
#include <sys/prctl.h>
#endif
/* launcher [-t MS] [-c CPU_S] [-f BYTES] REPORT PROGRAM [ARGS...]
   Runs PROGRAM in its own process group with the given limits, kills the group when the wall
   limit passes or the program ends, and writes "maxrss signal exitcode wall_us timed_out" to
   REPORT ("-" = stderr; the program's own stderr then goes to /dev/null). maxrss is in KB.
   As PID 1 of a container it also kills and reaps every other process before reporting, and
   takes the container's cgroup memory peak, so neither stray children nor unreaped workers can
   hide memory or write a report of their own. */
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
#ifdef __linux__
    prctl(PR_SET_DUMPABLE, 0); /* the program (same uid) cannot open /proc/1/mem */
#endif
    long long baseline = 0; /* container memory before the program starts (launcher, page cache) */
    if (getpid() == 1) {
        FILE *cur = fopen("/sys/fs/cgroup/memory.current", "r");
        if (cur) { if (fscanf(cur, "%lld", &baseline) != 1) baseline = 0; fclose(cur); }
    }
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
        if (expired) { /* the program may have left its group: kill it, the group and, as PID 1, everyone */
            kill(pid, SIGKILL);
            kill(-pid, SIGKILL);
            if (getpid() == 1) kill(-1, SIGKILL);
        }
    }
    clock_gettime(CLOCK_MONOTONIC, &t1);
    kill(-pid, SIGKILL); /* background children of the program do not outlive it */
    long maxrss = ru.ru_maxrss;
#ifdef __APPLE__
    maxrss /= 1024; /* bytes on macOS */
#endif
    if (getpid() == 1) {
        struct rusage other; int st;
        kill(-1, SIGKILL);
        for (;;) {
            memset(&other, 0, sizeof other);
            if (wait4(-1, &st, 0, &other) > 0) {
                if (other.ru_maxrss > maxrss) maxrss = other.ru_maxrss;
            } else if (errno != EINTR) {
                break;
            }
        }
        FILE *peak = fopen("/sys/fs/cgroup/memory.peak", "r");
        long long bytes = 0;
        if (peak) {
            if (fscanf(peak, "%lld", &bytes) == 1 && (bytes - baseline) / 1024 > maxrss)
                maxrss = (long)((bytes - baseline) / 1024);
            fclose(peak);
        }
    }
    long wall_us = (t1.tv_sec - t0.tv_sec) * 1000000L + (t1.tv_nsec - t0.tv_nsec) / 1000;
    FILE *f = to_stderr ? stderr : fopen(report, "w");
    if (!f) return 125;
    fprintf(f, "\nREPORT %ld %d %d %ld %d\n", maxrss, WIFSIGNALED(status) ? WTERMSIG(status) : 0,
            WIFEXITED(status) ? WEXITSTATUS(status) : -1, wall_us, (int)expired);
    fclose(f);
    return 0;
}
