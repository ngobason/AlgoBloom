# AlgoBloom AI Pedagogical Service — internal only, reached by Gateway on port 8001.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /app
COPY --from=ghcr.io/astral-sh/uv:0.12 /uv /usr/local/bin/uv

# Dependencies first (cached layer), exactly as pinned in uv.lock, without dev tools.
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen --no-dev

RUN useradd --system --uid 10001 --no-create-home aiservice
# --chown: source files may be mode 700 on the host (e.g. exFAT drives), which the
# non-root user could not read if copied as root.
COPY --chown=aiservice:aiservice app ./app
COPY --chown=aiservice:aiservice schemas ./schemas
USER aiservice

ENV PATH="/app/.venv/bin:$PATH" \
    PORT=8001 \
    MOCK_AI=true
EXPOSE 8001

# python:3.12-slim has no curl; probe /health with the standard library.
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/health' % os.environ.get('PORT', '8001'), timeout=2)"]

# INTERNAL_API_KEY (and GEMINI_API_KEY when MOCK_AI=false) come from the environment at run time.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port \"$PORT\" --no-access-log"]
