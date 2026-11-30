"""POST /internal/ai/* — validate the request, run the agent, return the validated result."""

import json
from typing import Any

from fastapi import APIRouter, Request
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
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise _too_large(limit)
        chunks.append(chunk)
    return b"".join(chunks)


async def _validated_body(request: Request, schema_name: str) -> dict[str, Any]:
    raw = await _read_capped(request, request.app.state.settings.max_body_bytes)
    try:
        body = json.loads(raw)
    except (UnicodeDecodeError, ValueError):
        body = None
        details = [ErrorDetail("body", "must be a JSON document")]
    else:
        details = schemas.validate(schema_name, body)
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
