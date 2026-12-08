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

    status is the provider HTTP status, or None for a connection error. 429, transient 5xx
    (500/502/503/504, as the provider recommends) and connection errors are retried; anything
    else (400/401/403/404, misconfiguration) fails the request immediately. `retryable` can be
    forced to False for local errors that would never succeed on retry.
    """

    RETRYABLE_STATUSES = frozenset({429, 500, 502, 503, 504})

    def __init__(
        self,
        status: int | None,
        message: str,
        retry_after_s: float | None = None,
        *,
        retryable: bool | None = None,
    ):
        super().__init__(message)
        self.status = status
        self.retry_after_s = retry_after_s
        self._retryable = retryable

    @property
    def retryable(self) -> bool:
        if self._retryable is not None:
            return self._retryable
        return self.status is None or self.status in self.RETRYABLE_STATUSES


class ModelOutputError(Exception):
    """The provider answered, but not with usable output (blocked, truncated, empty).

    The message is a short reason without prompt or answer content; it becomes an
    INVALID_MODEL_OUTPUT detail.
    """


class LLMClient(Protocol):
    model_version: str

    async def complete_json(self, request: LLMRequest) -> str:
        """Return the model's raw text answer, expected to be a JSON document."""
        ...
