import re
from functools import cache
from typing import Any

from jsonschema import Draft202012Validator

from app import schemas
from app.agents import prompts
from app.agents.prompts import REFUSAL_FIELDS
from app.agents.base import Agent, invalid_output, output_schema
from app.errors import AIErrorCode, AIServiceError, ErrorDetail
from app.llm_client import LLMRequest

TASK = "generate_problem"
_SERVICE_OWNED = ("model_version",)

UNSATISFIABLE_MESSAGE = "The requested combination cannot be honoured without changing it."

# The model may refuse instead of silently changing the teacher's constraints (422 UNSATISFIABLE_REQUEST).
UNSATISFIABLE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["unsatisfiable"],
    "additionalProperties": False,
    "properties": {
        "unsatisfiable": {
            "type": "object",
            "required": ["field", "reason"],
            "additionalProperties": False,
            "properties": {
                "field": {"type": "string", "enum": list(REFUSAL_FIELDS)},
                "reason": {"type": "string", "minLength": 5, "maxLength": 300},
            },
        }
    },
}
_UNSATISFIABLE = Draft202012Validator(UNSATISFIABLE_SCHEMA)
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]+")


def _plain(reason: str) -> str:
    """Model-written text for Gateway: one line, no control characters."""
    return " ".join(_CONTROL_RE.sub(" ", reason).split())


@cache
def _model_output_schema() -> dict[str, Any]:
    """What the model may return: a problem or a refusal. Shared, read-only."""
    return {"anyOf": [output_schema(schemas.GENERATE_RESPONSE, _SERVICE_OWNED), UNSATISFIABLE_SCHEMA]}


class ProblemGenerator(Agent):
    async def run(self, request: dict[str, Any]) -> dict[str, Any]:
        data = await self.ask_json(
            LLMRequest(
                task=TASK,
                system=prompts.GENERATE_SYSTEM,
                user=prompts.generate_user(request),
                output_schema=_model_output_schema(),
            )
        )
        if data.get("unsatisfiable") is not None:
            self._refuse(data)
        data["model_version"] = self.llm.model_version
        self.check(schemas.GENERATE_RESPONSE, data, schemas.generate_business_rules)
        return data

    @staticmethod
    def _refuse(data: dict[str, Any]) -> None:
        reason = data["unsatisfiable"].get("reason") if isinstance(data["unsatisfiable"], dict) else None
        if not _UNSATISFIABLE.is_valid(data) or len(_plain(reason)) < 5:
            raise invalid_output([ErrorDetail("unsatisfiable", "refusal does not match the expected shape")])
        refusal = data["unsatisfiable"]
        raise AIServiceError(
            AIErrorCode.UNSATISFIABLE_REQUEST, UNSATISFIABLE_MESSAGE, [ErrorDetail(refusal["field"], _plain(reason))]
        )
