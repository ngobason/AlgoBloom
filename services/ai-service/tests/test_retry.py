"""Exponential backoff with jitter for upstream 429/503 (issue #11 DoD)."""

import asyncio
import json

import pytest

from app.errors import AIErrorCode, AIServiceError
from app.llm_client import LLMRequest, ProviderError, RetryPolicy, call_with_retry
from app.llm_client.mock import MockLLMClient
from tests.conftest import ANALYZE_REQUEST, AUTH, GENERATE_REQUEST


class ScriptedLLM:
    """Raises the scripted errors in order, then answers like the mock."""

    model_version = "scripted-test"

    def __init__(self, *errors: ProviderError):
        self.errors = list(errors)
        self.calls = 0
        self._mock = MockLLMClient()

    async def complete_json(self, request):
        self.calls += 1
        if self.errors:
            raise self.errors.pop(0)
        return await self._mock.complete_json(request)


REQ = LLMRequest(task="generate_problem", system="", user="")


def run(coro):
    return asyncio.run(coro)


def test_429_then_success_backs_off_exponentially(policy, fake_clock):
    llm = ScriptedLLM(ProviderError(429, "rl"), ProviderError(429, "rl"))
    out = run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 60))
    assert json.loads(out)["slug"]
    assert llm.calls == 3
    assert fake_clock.sleeps == [1.0, 2.0]  # base * 2^k with rand()=1.0


def test_jitter_is_full_range(fake_clock):
    values = iter([0.0, 0.5, 0.25])
    policy = RetryPolicy(max_retries=3, base_backoff_ms=1000, sleep=fake_clock.sleep,
                         rand=lambda: next(values), clock=fake_clock)
    llm = ScriptedLLM(*[ProviderError(503, "down")] * 3)
    run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 60))
    assert fake_clock.sleeps == [0.0, 1.0, 1.0]  # 0*1s, 0.5*2s, 0.25*4s


def test_retry_after_is_honoured(policy, fake_clock):
    llm = ScriptedLLM(ProviderError(429, "rl", retry_after_s=7))
    run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 60))
    assert fake_clock.sleeps == [7]


def test_connection_error_is_retried(policy, fake_clock):
    llm = ScriptedLLM(ProviderError(None, "reset"))
    run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 60))
    assert llm.calls == 2


def test_max_retries_counts_retries_after_first_call(policy, fake_clock):
    llm = ScriptedLLM(*[ProviderError(429, "rl")] * 10)
    with pytest.raises(AIServiceError) as exc:
        run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 600))
    assert llm.calls == 4  # MAX_RETRIES=3 -> 1 call + 3 retries
    assert fake_clock.sleeps == [1.0, 2.0, 4.0]
    assert exc.value.code is AIErrorCode.UPSTREAM_RATE_LIMITED
    assert exc.value.status_code == 503 and exc.value.retryable


@pytest.mark.parametrize("status", [400, 401, 403, 404])
def test_non_retryable_status_fails_fast(policy, fake_clock, status):
    llm = ScriptedLLM(ProviderError(status, "nope"))
    with pytest.raises(AIServiceError) as exc:
        run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 60))
    assert llm.calls == 1 and fake_clock.sleeps == []
    assert exc.value.code is AIErrorCode.INTERNAL_ERROR


def test_wait_that_crosses_deadline_is_not_started(policy, fake_clock):
    llm = ScriptedLLM(ProviderError(429, "rl", retry_after_s=30))
    with pytest.raises(AIServiceError) as exc:
        run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 25))
    assert llm.calls == 1 and fake_clock.sleeps == []
    assert exc.value.code is AIErrorCode.UPSTREAM_RATE_LIMITED
    assert exc.value.retry_after_s == 30


def test_slow_provider_hits_upstream_timeout():
    async def slow():
        await asyncio.sleep(5)

    policy = RetryPolicy()
    with pytest.raises(AIServiceError) as exc:
        run(call_with_retry(slow, policy, policy.clock() + 0.05))
    assert exc.value.code is AIErrorCode.UPSTREAM_TIMEOUT
    assert exc.value.status_code == 504


# --- end to end through the HTTP layer ---------------------------------------------------

def test_endpoint_recovers_after_429(make_client, policy, fake_clock):
    llm = ScriptedLLM(ProviderError(429, "rl"))
    r = make_client(llm=llm, policy=policy).post("/internal/ai/analyze-complexity", headers=AUTH,
                                                 json=ANALYZE_REQUEST)
    assert r.status_code == 200
    assert r.json()["model_version"] == "scripted-test"
    assert fake_clock.sleeps == [1.0]


def test_endpoint_returns_503_with_retry_after_when_exhausted(make_client, policy):
    llm = ScriptedLLM(*[ProviderError(429, "rl", retry_after_s=2)] * 10)
    r = make_client(llm=llm, policy=policy).post("/internal/ai/generate-problem", headers=AUTH,
                                                 json=GENERATE_REQUEST)
    assert r.status_code == 503
    assert r.headers["Retry-After"] == "2"  # the provider's own Retry-After is passed on
    err = r.json()["error"]
    assert err["code"] == "UPSTREAM_RATE_LIMITED" and err["retryable"] is True
    assert err["details"] == [{"field": "retry_after_seconds", "reason": "2"}]
    assert llm.calls == 4


def test_endpoint_503_unavailable(make_client, policy):
    llm = ScriptedLLM(*[ProviderError(503, "down")] * 10)
    r = make_client(llm=llm, policy=policy).post("/internal/ai/generate-problem", headers=AUTH,
                                                 json=GENERATE_REQUEST)
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "UPSTREAM_UNAVAILABLE"
    assert "Retry-After" in r.headers


@pytest.mark.parametrize("status", [500, 502, 504])
def test_transient_5xx_is_retried(policy, fake_clock, status):
    llm = ScriptedLLM(ProviderError(status, "transient"))
    run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 60))
    assert llm.calls == 2


def test_forced_non_retryable_fails_fast(policy, fake_clock):
    llm = ScriptedLLM(ProviderError(None, "bad config", retryable=False))
    with pytest.raises(AIServiceError) as exc:
        run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 60))
    assert llm.calls == 1 and exc.value.code is AIErrorCode.INTERNAL_ERROR


def test_provider_rejection_is_logged_without_secrets(policy, fake_clock, caplog):
    import logging
    caplog.set_level(logging.WARNING)
    llm = ScriptedLLM(ProviderError(403, "PERMISSION_DENIED: key revoked"))
    with pytest.raises(AIServiceError):
        run(call_with_retry(lambda: llm.complete_json(REQ), policy, fake_clock() + 60))
    assert "status=403" in caplog.text and "PERMISSION_DENIED" in caplog.text
