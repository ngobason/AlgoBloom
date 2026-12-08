"""Request ID, internal API key check and access log.

The API key is compared in constant time and is never logged; logs carry only method, path,
status, duration and request ID.
"""

import hmac
import logging
import re
import time
import uuid
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response

from app.errors import AIErrorCode, AIServiceError, error_response

error_log = logging.getLogger("algobloom.ai")

API_KEY_HEADER = "X-Internal-API-Key"
REQUEST_ID_HEADER = "X-Request-ID"
PUBLIC_PATHS = frozenset({"/health"})

_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._:\-]{1,128}$")

log = logging.getLogger("algobloom.ai.access")


def _request_id(request: Request) -> str:
    incoming = request.headers.get(REQUEST_ID_HEADER, "")
    return incoming if _REQUEST_ID_RE.match(incoming) else f"req-{uuid.uuid4().hex}"


def _key_ok(presented: str | None, expected: str) -> bool:
    if not presented:
        return False
    return hmac.compare_digest(presented.encode(), expected.encode())


def install(app: FastAPI, internal_api_key: str) -> None:
    @app.middleware("http")
    async def auth_and_access_log(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        request_id = _request_id(request)
        request.state.request_id = request_id
        started = time.perf_counter()

        if request.url.path not in PUBLIC_PATHS and not _key_ok(
            request.headers.get(API_KEY_HEADER), internal_api_key
        ):
            response: Response = error_response(
                AIServiceError(AIErrorCode.UNAUTHORIZED, "Missing or invalid internal API key."),
                request_id,
            )
        else:
            try:
                response = await call_next(request)
            except Exception:
                # Handled here (not only by the app-level handler) so the failure gets an access-log
                # line and is not re-raised to the server, which would log a second traceback.
                error_log.exception("unhandled error request_id=%s", request_id)
                response = error_response(
                    AIServiceError(AIErrorCode.INTERNAL_ERROR, "An unexpected internal error occurred."),
                    request_id,
                )
            response.headers[REQUEST_ID_HEADER] = request_id

        log.info(
            "%s %s -> %d in %.0fms request_id=%s",
            request.method,
            request.url.path,
            response.status_code,
            (time.perf_counter() - started) * 1000,
            request_id,
        )
        return response
