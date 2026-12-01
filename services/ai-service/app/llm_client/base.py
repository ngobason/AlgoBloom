"""Provider-neutral interface used by the agents."""

from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass(frozen=True)
class LLMRequest:
    task: str  # "generate_problem" | "analyze_complexity"
    system: str
    user: str
    # JSON Schema of what the model must return (structured output); may be a subset of the
    # final response, the agent fills service-owned fields such as model_version.
    output_schema: dict[str, Any] = field(default_factory=dict)


class ProviderError(Exception):
    """A failed provider call.

    status is the provider HTTP status, or None for a connection error. Only 429, 503 and
    connection errors are retried; anything else fails the request immediately.
    """

    RETRYABLE_STATUSES = frozenset({429, 503})

    def __init__(self, status: int | None, message: str, retry_after_s: float | None = None):
        super().__init__(message)
        self.status = status
        self.retry_after_s = retry_after_s

    @property
    def retryable(self) -> bool:
        return self.status is None or self.status in self.RETRYABLE_STATUSES


class LLMClient(Protocol):
    model_version: str

    async def complete_json(self, request: LLMRequest) -> str:
        """Return the model's raw text answer, expected to be a JSON document."""
        ...
