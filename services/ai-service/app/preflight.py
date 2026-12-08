"""Validate configuration once, in the parent process, before uvicorn starts.

With WEB_CONCURRENCY > 1, a worker that fails to build the app exits with code 1, which uvicorn's
supervisor treats as a crash to restart forever. Checking here first makes a bad configuration
stop the container with a clear message and a non-zero exit code, whatever the worker count.
Secrets are never printed (Settings hides input in errors).
"""

import sys

from pydantic import ValidationError


def main() -> int:
    from app.config import get_settings
    from app.schemas import preload

    try:
        get_settings()
        preload()
    except ValidationError as exc:
        print(f"ai-service: invalid configuration\n{exc}", file=sys.stderr)
        return 3
    except (OSError, ValueError) as exc:
        print(f"ai-service: cannot load JSON schemas: {exc}", file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
