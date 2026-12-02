# Stage 1: Build stateless Go Redis Streams worker binary
FROM golang:1.22-alpine AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o /judge-worker ./cmd/worker

# Stage 2: Extend headless dmoj/judge-small runtime (cptbox + g++ + python3 + dmoj-cli)
# Verified in Issue #8 spike:
#   - Base image runs as non-root `judge` (uid=999).
#   - Recommended runtime flags for cptbox (`ptrace` / `setrlimit`):
#       --cap-add=SYS_PTRACE --security-opt seccomp=unconfined
#   - Volume permissions:
#       verify mode: -v problems_data:/data/problems:rw
#       judge mode:  -v problems_data:/data/problems:ro
FROM dmoj/judge-small:latest

USER root
RUN mkdir -p /data/problems /etc/algobloom && chown -R judge:judge /data/problems /etc/algobloom
COPY --from=builder /judge-worker /usr/local/bin/judge-worker
COPY judge.yml /etc/algobloom/judge.yml
USER judge

ENV WORKER_MODE=judge
ENV PROBLEMS_DIR=/data/problems
ENV DMOJ_JUDGE_CONFIG=/etc/algobloom/judge.yml
ENV VERIFY_CASES_PER_TIER=3

ENTRYPOINT ["/usr/local/bin/judge-worker"]
