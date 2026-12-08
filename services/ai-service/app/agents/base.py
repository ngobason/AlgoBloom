"""Shared steps: call the model with retry, parse JSON, validate against the contract."""

import copy
from collections.abc import Callable
from functools import cache
import json
import logging
from typing import Any

from app import schemas
from app.errors import AIErrorCode, AIServiceError, ErrorDetail
from app.llm_client import LLMClient, LLMRequest, ModelOutputError, RetryPolicy, call_with_retry

log = logging.getLogger("algobloom.ai.agents")


@cache
def output_schema(response_schema_name: str, service_owned: tuple[str, ...]) -> dict[str, Any]:
    """Response schema minus the fields the service fills itself (sent to the model).

    Built once per (schema, fields) and shared across requests, so callers must treat the result
    as read-only (it is only serialised into the provider request).
    """
    schema = copy.deepcopy(schemas.load(response_schema_name))
    schema.pop("$schema", None)
    schema["required"] = [f for f in schema["required"] if f not in service_owned]
    for f in service_owned:
        schema["properties"].pop(f, None)
    return schema


def invalid_output(details: list[ErrorDetail]) -> AIServiceError:
    return AIServiceError(
        AIErrorCode.INVALID_MODEL_OUTPUT, "Model output failed response validation.", details
    )


class Agent:
    def __init__(self, llm: LLMClient, policy: RetryPolicy, deadline_ms: int):
        self.llm = llm
        self.policy = policy
        self.deadline_ms = deadline_ms

    def new_deadline(self) -> float:
        """Absolute deadline (policy.clock) for one service request, shared by all its calls."""
        return self.policy.clock() + self.deadline_ms / 1000

    async def ask_json(self, request: LLMRequest, deadline: float | None = None) -> dict[str, Any]:
        deadline = self.new_deadline() if deadline is None else deadline
        try:
            raw = await call_with_retry(lambda: self.llm.complete_json(request), self.policy, deadline)
        except ModelOutputError as exc:
            raise invalid_output([ErrorDetail("model_output", str(exc))]) from None
        try:
            data = json.loads(raw)
        except (TypeError, ValueError, RecursionError):
            raise invalid_output([ErrorDetail("body", "model output is not valid JSON")]) from None
        if not isinstance(data, dict):
            raise invalid_output([ErrorDetail("body", "model output is not a JSON object")])
        try:
            json.dumps(data, ensure_ascii=False).encode("utf-8")
        except UnicodeEncodeError:  # lone surrogates cannot be returned as UTF-8 JSON
            raise invalid_output([ErrorDetail("body", "model output contains invalid Unicode")]) from None
        return data

    def check(
        self,
        response_schema_name: str,
        response: dict[str, Any],
        rules: Callable[[dict[str, Any]], list[ErrorDetail]] | None = None,
    ) -> None:
        """Schema first; extra rules run only on schema-valid (hence length-capped) output."""
        details = schemas.validate(response_schema_name, response)
        if not details and rules is not None:
            details = rules(response)
        if details:
            log.warning("invalid model output task=%s fields=%s", response_schema_name,
                        sorted({d.field for d in details}))
            raise invalid_output(details)
