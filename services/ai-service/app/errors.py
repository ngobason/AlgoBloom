"""AIErrorResponse envelope and error codes (services/ai-service/openapi.yaml)."""

from dataclasses import dataclass, field
from enum import StrEnum

from fastapi import Request
from fastapi.responses import JSONResponse


class AIErrorCode(StrEnum):
    UNAUTHORIZED = "UNAUTHORIZED"
    VALIDATION_ERROR = "VALIDATION_ERROR"
    PAYLOAD_TOO_LARGE = "PAYLOAD_TOO_LARGE"
    UNSATISFIABLE_REQUEST = "UNSATISFIABLE_REQUEST"
    UPSTREAM_RATE_LIMITED = "UPSTREAM_RATE_LIMITED"
    UPSTREAM_UNAVAILABLE = "UPSTREAM_UNAVAILABLE"
    UPSTREAM_TIMEOUT = "UPSTREAM_TIMEOUT"
    INVALID_MODEL_OUTPUT = "INVALID_MODEL_OUTPUT"
    INTERNAL_ERROR = "INTERNAL_ERROR"


# code -> (HTTP status, retryable)
_ERROR_TABLE: dict[AIErrorCode, tuple[int, bool]] = {
    AIErrorCode.UNAUTHORIZED: (401, False),
    AIErrorCode.VALIDATION_ERROR: (422, False),
    AIErrorCode.PAYLOAD_TOO_LARGE: (413, False),
    AIErrorCode.UNSATISFIABLE_REQUEST: (422, False),
    AIErrorCode.INVALID_MODEL_OUTPUT: (502, True),
    AIErrorCode.UPSTREAM_RATE_LIMITED: (503, True),
    AIErrorCode.UPSTREAM_UNAVAILABLE: (503, True),
    AIErrorCode.UPSTREAM_TIMEOUT: (504, True),
    AIErrorCode.INTERNAL_ERROR: (500, False),
}


@dataclass
class ErrorDetail:
    field: str
    reason: str


@dataclass
class AIServiceError(Exception):
    """Raised anywhere in the service; rendered as AIErrorResponse by the app handler."""

    code: AIErrorCode
    message: str
    details: list[ErrorDetail] = field(default_factory=list)
    retry_after_s: int | None = None

    @property
    def status_code(self) -> int:
        return _ERROR_TABLE[self.code][0]

    @property
    def retryable(self) -> bool:
        return _ERROR_TABLE[self.code][1]


def error_response(err: AIServiceError, request_id: str) -> JSONResponse:
    body = {
        "error": {
            "code": err.code.value,
            "message": err.message,
            "details": [{"field": d.field, "reason": d.reason} for d in err.details],
            "request_id": request_id,
            "retryable": err.retryable,
        }
    }
    headers = {"X-Request-ID": request_id}
    if err.retry_after_s is not None and err.status_code == 503:
        headers["Retry-After"] = str(max(1, err.retry_after_s))
    return JSONResponse(status_code=err.status_code, content=body, headers=headers)


def request_id_of(request: Request) -> str:
    return getattr(request.state, "request_id", "unknown")
