from typing import Any

from app import schemas
from app.agents import prompts
from app.agents.base import Agent, output_schema
from app.llm_client import LLMRequest

TASK = "generate_problem"
_SERVICE_OWNED = ("model_version",)


class ProblemGenerator(Agent):
    async def run(self, request: dict[str, Any]) -> dict[str, Any]:
        data = await self.ask_json(
            LLMRequest(
                task=TASK,
                system=prompts.GENERATE_SYSTEM,
                user=prompts.generate_user(request),
                output_schema=output_schema(schemas.GENERATE_RESPONSE, _SERVICE_OWNED),
            )
        )
        data["model_version"] = self.llm.model_version
        self.check(schemas.GENERATE_RESPONSE, data, schemas.generate_business_rules(data))
        return data
