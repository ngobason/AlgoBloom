"""Deterministic offline client for MOCK_AI=true: no network, no provider quota.

Returns the fixtures in app/fixtures/, which are the 200 examples of openapi.yaml minus the
service-owned fields. They go through the same parsing and validation path as live output.
"""

import json
from functools import cache
from pathlib import Path

from app.llm_client.base import LLMRequest

FIXTURE_DIR = Path(__file__).resolve().parent.parent / "fixtures"
MOCK_MODEL_VERSION = "mock-fixture-v1"


@cache
def _fixture(task: str) -> str:
    path = FIXTURE_DIR / f"{task}.json"
    # Round-trip so the mock returns compact JSON text like a provider would.
    return json.dumps(json.loads(path.read_text(encoding="utf-8")), ensure_ascii=False)


class MockLLMClient:
    model_version = MOCK_MODEL_VERSION

    async def complete_json(self, request: LLMRequest) -> str:
        return _fixture(request.task)
