# Sandbox for running model-written programs (generate-problem output) during evaluation.
# Build:  docker build -t algobloom-eval-sandbox evaluation/sandbox
# run.py starts it with no network, a read-only root, limited CPU/memory/pids and a non-root user.
FROM python:3.12.14-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends g++ \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 10002 --no-create-home --shell /usr/sbin/nologin sandbox
USER sandbox
WORKDIR /w
