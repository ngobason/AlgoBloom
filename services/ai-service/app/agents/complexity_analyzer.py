from typing import Any

from app import schemas
from app.agents import prompts
from app.agents.base import Agent, output_schema
from app.agents.guards import hint_leaks
from app.llm_client import LLMRequest

TASK = "analyze_complexity"
# target_complexity is echoed from the request so the model cannot rewrite the goal.
_SERVICE_OWNED = ("model_version", "target_complexity")


class ComplexityAnalyzer(Agent):
    async def run(self, request: dict[str, Any]) -> dict[str, Any]:
        data = await self.ask_json(
            LLMRequest(
                task=TASK,
                system=prompts.ANALYZE_SYSTEM,
                user=prompts.analyze_user(request),
                output_schema=output_schema(schemas.ANALYZE_RESPONSE, _SERVICE_OWNED),
            )
        )
        data["target_complexity"] = request["target_complexity"]
        data["model_version"] = self.llm.model_version
        # Hints that contain code or name the technique would spoil the exercise.
        self.check(schemas.ANALYZE_RESPONSE, data, hint_leaks)
        return data
