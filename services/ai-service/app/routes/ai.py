"""POST /internal/ai/* — validate the request, run the agent, return the validated result."""

import json
from typing import Any

from fastapi import APIRouter, Request
from starlette.requests import ClientDisconnect
from fastapi.responses import JSONResponse

from app import schemas
from app.errors import AIErrorCode, AIServiceError, ErrorDetail

router = APIRouter(prefix="/internal/ai")


def _too_large(limit: int) -> AIServiceError:
    return AIServiceError(
        AIErrorCode.PAYLOAD_TOO_LARGE,
        "Request body is too large.",
        [ErrorDetail("body", f"must be at most {limit} bytes")],
    )


async def _read_capped(request: Request, limit: int) -> bytes:
    """Read the body without buffering more than limit bytes (also for chunked requests)."""
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise _too_large(limit)
    chunks: list[bytes] = []
    size = 0
    try:
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit:
                raise _too_large(limit)
            chunks.append(chunk)
    except ClientDisconnect:
        raise AIServiceError(AIErrorCode.VALIDATION_ERROR, "Client disconnected before the body was complete.") from None
    return b"".join(chunks)


def encodable(value: Any) -> bool:
    """False for strings with lone UTF-16 surrogates, which JSON allows but UTF-8 cannot encode."""
    try:
        json.dumps(value, ensure_ascii=False).encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


async def _validated_body(request: Request, schema_name: str) -> dict[str, Any]:
    raw = await _read_capped(request, request.app.state.settings.max_body_bytes)
    try:
        body = json.loads(raw)
    except (UnicodeDecodeError, ValueError, RecursionError):  # RecursionError: absurdly deep nesting
        body = None
        details = [ErrorDetail("body", "must be a JSON document")]
    else:
        details = schemas.validate(schema_name, body)
        if not details and not encodable(body):
            details = [ErrorDetail("body", "contains invalid Unicode (lone surrogate)")]
    if details:
        raise AIServiceError(AIErrorCode.VALIDATION_ERROR, "Request body failed schema validation.", details)
    return body


@router.post("/generate-problem")
async def generate_problem(request: Request) -> JSONResponse:
    body = await _validated_body(request, schemas.GENERATE_REQUEST)
    return JSONResponse(await request.app.state.problem_generator.run(body))


@router.post("/analyze-complexity")
async def analyze_complexity(request: Request) -> JSONResponse:
    body = await _validated_body(request, schemas.ANALYZE_REQUEST)
    return JSONResponse(await request.app.state.complexity_analyzer.run(body))
