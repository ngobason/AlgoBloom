"""POST /internal/ai/* — validate the request, run the agent, return the validated result."""

import json
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app import schemas
from app.errors import AIErrorCode, AIServiceError, ErrorDetail

router = APIRouter(prefix="/internal/ai")


async def _validated_body(request: Request, schema_name: str) -> dict[str, Any]:
    try:
        body = json.loads(await request.body())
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
