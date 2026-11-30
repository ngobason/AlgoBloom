# Sandbox for running programs during evaluation: model-written generators and references
# (one container per program run) and the team's analyze solutions (build_analyze.py).
# Build:  docker build -t algobloom-eval-sandbox evaluation/sandbox
# Per-program containers: no network, read-only root, capped CPU/memory/pids/files, no
# capabilities, no logs (evaluation/sandbox.py). build_analyze.py runs one container with its own limits.
FROM python:3.12.14-slim
COPY launcher.c /tmp/launcher.c
RUN apt-get update \
 && apt-get install -y --no-install-recommends g++ \
 && rm -rf /var/lib/apt/lists/* \
 && gcc -O2 -o /usr/local/bin/algobloom-launch /tmp/launcher.c \
 && sha256sum /tmp/launcher.c | cut -c1-64 > /usr/local/share/algobloom-launcher.sha256 \
 && rm /tmp/launcher.c \
 && useradd --uid 10002 --no-create-home --shell /usr/sbin/nologin sandbox
ENV ALGOBLOOM_LAUNCHER=/usr/local/bin/algobloom-launch
USER sandbox
WORKDIR /w
