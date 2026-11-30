"""Bounded retry with exponential backoff and full jitter for 429/5xx/connection errors.

delay_k = uniform(0, BASE_BACKOFF_MS * 2^k), raised to the provider's Retry-After when given.
MAX_RETRIES counts retries after the first call. The whole loop, waits included, must finish
before the request deadline; a wait that would cross it is not started.
"""

import asyncio
import logging
import math
import random
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import TypeVar

from app.errors import AIErrorCode, AIServiceError, ErrorDetail
from app.llm_client.base import ProviderError

T = TypeVar("T")

log = logging.getLogger("algobloom.ai.provider")


@dataclass
class RetryPolicy:
    max_retries: int = 3
    base_backoff_ms: int = 1000
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep
    rand: Callable[[], float] = random.random
    clock: Callable[[], float] = time.monotonic

    def backoff_s(self, retry_index: int, retry_after_s: float | None) -> float:
        delay = self.rand() * self.base_backoff_ms * (2**retry_index) / 1000
        if retry_after_s is not None:
            delay = max(delay, retry_after_s)
        return delay


def _exhausted(err: ProviderError, retries: int, suggested_wait_s: float) -> AIServiceError:
    wait = max(1, math.ceil(err.retry_after_s if err.retry_after_s is not None else suggested_wait_s))
    if err.status == 429:
        return AIServiceError(
            AIErrorCode.UPSTREAM_RATE_LIMITED,
            f"Model provider rate limit persisted after {retries} retries.",
            [ErrorDetail("retry_after_seconds", str(wait))],
            retry_after_s=wait,
        )
    return AIServiceError(
        AIErrorCode.UPSTREAM_UNAVAILABLE,
        f"Model provider unavailable after {retries} retries.",
        retry_after_s=wait,
    )


def _timeout() -> AIServiceError:
    return AIServiceError(
        AIErrorCode.UPSTREAM_TIMEOUT, "Model provider did not answer within the request deadline."
    )


async def call_with_retry(
    call: Callable[[], Awaitable[T]], policy: RetryPolicy, deadline: float
) -> T:
    """Run call() until it succeeds, a non-retryable error occurs, retries or time run out.

    deadline is an absolute value of policy.clock().
    """
    retries = 0
    while True:
        remaining = deadline - policy.clock()
        if remaining <= 0:
            raise _timeout()
        try:
            return await asyncio.wait_for(call(), timeout=remaining)
        except TimeoutError:
            raise _timeout() from None
        except ProviderError as err:
            if not err.retryable:
                # Provider messages carry no secrets; truncated so a misbehaving proxy cannot flood logs.
                log.warning("provider rejected request status=%s msg=%s", err.status, str(err)[:200])
                raise AIServiceError(
                    AIErrorCode.INTERNAL_ERROR,
                    f"Model provider rejected the request (status {err.status}).",
                ) from err
            delay = policy.backoff_s(retries, err.retry_after_s)
            if retries >= policy.max_retries or policy.clock() + delay >= deadline:
                log.warning("provider unavailable after %d retries status=%s", retries, err.status)
                raise _exhausted(err, retries, delay) from err
            await policy.sleep(delay)
            retries += 1
