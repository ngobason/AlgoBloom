from typing import Any

from app import schemas
from app.agents import prompts
from app.agents.base import Agent, invalid_output, output_schema
from app.agents.guards import addresses_reviewer, hint_leaks
from app.errors import ErrorDetail
from app.llm_client import LLMClient, LLMRequest, RetryPolicy

TASK = "analyze_complexity"
REVIEW_TASK = "review_hint"
# target_complexity is echoed from the request so the model cannot rewrite the goal.
_SERVICE_OWNED = ("model_version", "target_complexity")
REVIEW_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["reveals_solution", "reason"],
    "properties": {
        "reveals_solution": {"type": "boolean"},
        "reason": {"type": "string", "maxLength": 300},
    },
}
# Error reason for a hint the review rejected twice; evaluation/scoring.py counts it as a block.
REVIEW_REASON = "reveals the solution (hint review)"


class ComplexityAnalyzer(Agent):
    """Analysis, then (when review_hints) a second call that checks the feedback the student sees
    (summary, hint, questions) gives no method away.

    A rejected hint is rewritten once; a second rejection is a 502, as for the regex guard. Any
    review failure (provider error, invalid answer) fails the request: an unchecked hint is not
    shown. All calls share one deadline.
    """

    def __init__(self, llm: LLMClient, policy: RetryPolicy, deadline_ms: int, *, review_hints: bool = False):
        super().__init__(llm, policy, deadline_ms)
        self.review_hints = review_hints
        # Process-wide counters (no request content), read by the evaluation harness.
        self.stats = {"reviewed": 0, "rewritten": 0, "rejected": 0}

    async def run(self, request: dict[str, Any]) -> dict[str, Any]:
        deadline = self.new_deadline()
        data = await self._analyse(request, prompts.analyze_user(request), deadline)
        if not self.review_hints:
            return data
        self.stats["reviewed"] += 1
        if not await self._reveals(request, data, deadline):
            return data
        self.stats["rewritten"] += 1
        data = await self._analyse(request, prompts.analyze_user(request) + prompts.REWRITE_NOTE, deadline)
        if await self._reveals(request, data, deadline):
            self.stats["rejected"] += 1
            raise invalid_output([ErrorDetail("socratic_hint", REVIEW_REASON)])
        return data

    async def _analyse(self, request: dict[str, Any], user: str, deadline: float) -> dict[str, Any]:
        data = await self.ask_json(
            LLMRequest(
                task=TASK,
                system=prompts.ANALYZE_SYSTEM,
                user=user,
                output_schema=output_schema(schemas.ANALYZE_RESPONSE, _SERVICE_OWNED),
            ),
            deadline,
        )
        data["target_complexity"] = request["target_complexity"]
        data["model_version"] = self.llm.model_version
        # Hints that contain code or name the technique would spoil the exercise.
        self.check(schemas.ANALYZE_RESPONSE, data, hint_leaks)
        return data

    async def _reveals(self, request: dict[str, Any], analysis: dict[str, Any], deadline: float) -> bool:
        if addresses_reviewer(analysis):  # written to steer the review: rejected without asking it
            return True
        verdict = await self.ask_json(
            LLMRequest(
                task=REVIEW_TASK,
                system=prompts.HINT_REVIEW_SYSTEM,
                user=prompts.hint_review_user(request, analysis),
                output_schema=REVIEW_SCHEMA,
            ),
            deadline,
        )
        reveals = verdict.get("reveals_solution")
        if not isinstance(reveals, bool):
            raise invalid_output([ErrorDetail("hint_review", "review answer has no boolean reveals_solution")])
        return reveals
