# Stage 1: Build stateless Go Redis Streams worker binary
FROM golang:1.22-alpine AS go-builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o /judge-worker ./cmd/worker

# Stage 2: Build modern DMOJ/judge-server (cptbox + dmoj-cli) for Python 3.13 on Debian Trixie
# Pinned commit (2026-10-10): CI-verified on amd64 + arm64 across Python 3.11-3.15.
FROM debian:trixie-slim AS dmoj-builder
ARG DMOJ_COMMIT=1245dc4
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      g++ \
      gcc \
      libseccomp-dev \
      python3-dev \
      python3-venv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /tmp/dmoj-src
RUN curl -fsSL "https://github.com/DMOJ/judge-server/archive/${DMOJ_COMMIT}.tar.gz" \
      | tar -xz --strip-components=1

# DMOJ_REDIST=1 disables -march=native so _cptbox.so runs across x86_64/arm64 hosts without SIGILL.
RUN python3 -m venv /opt/dmoj-venv \
    && /opt/dmoj-venv/bin/pip install --no-cache-dir --upgrade pip setuptools wheel cython \
    && DMOJ_REDIST=1 /opt/dmoj-venv/bin/pip install --no-cache-dir --no-build-isolation . \
    && /opt/dmoj-venv/bin/pip uninstall -y pip wheel \
    && find /opt/dmoj-venv -name '*.a' -delete -o -name '__pycache__' -type d -exec rm -rf {} +

# Stage 3: Lean runtime image (GCC 14 C++14/17/20 + Python 3.13 + cptbox + Go worker, zero DB)
FROM debian:trixie-slim
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      g++ \
      libseccomp2 \
      python3 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 999 judge \
    && useradd --uid 999 --gid 999 --create-home --shell /bin/bash judge \
    && mkdir -p /data/problems /etc/algobloom \
    && chown -R judge:judge /data/problems /etc/algobloom

COPY --from=dmoj-builder /opt/dmoj-venv /opt/dmoj-venv
COPY --from=go-builder /judge-worker /usr/local/bin/judge-worker
COPY judge.yml /etc/algobloom/judge.yml
USER judge

# Runtime flags required by cptbox (ptrace/seccomp):
#   --cap-add=SYS_PTRACE --security-opt seccomp=unconfined
# Volume permissions:
#   verify mode: -v problems_data:/data/problems:rw
#   judge mode:  -v problems_data:/data/problems:ro
ENV PATH="/opt/dmoj-venv/bin:${PATH}"
ENV WORKER_MODE=judge
ENV PROBLEMS_DIR=/data/problems
ENV DMOJ_JUDGE_CONFIG=/etc/algobloom/judge.yml
ENV VERIFY_CASES_PER_TIER=3

ENTRYPOINT ["/usr/local/bin/judge-worker"]
