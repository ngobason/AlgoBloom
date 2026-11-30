import socket

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.llm_client import RetryPolicy
from app.main import create_app

API_KEY = "test-internal-key-123"
AUTH = {"X-Internal-API-Key": API_KEY}

GENERATE_REQUEST = {
    "tags": ["dp", "binary-search"],
    "difficulty": 1600,
    "time_limit_ms": 2000,
    "memory_limit_mb": 256,
    "student_weakness_context": {"weak_tags": ["dp"], "recommended_difficulty": 1600},
}

ANALYZE_REQUEST = {
    "problem_title": "Longest Increasing Subsequence",
    "target_complexity": "O(N log N)",
    "language": "cpp20",
    "source_code": "int main() { /* O(N^2) LIS */ }",
    "verdict": "TLE",
    "subtask_timings": [
        {"tier": 1, "max_n": 100, "status": "AC", "time_ms": 4, "memory_kb": 3200},
        {"tier": 2, "max_n": 1000, "status": "AC", "time_ms": 48, "memory_kb": 3456},
        {"tier": 3, "max_n": 10000, "status": "TLE", "time_ms": 2001, "memory_kb": 4096},
        {"tier": 4, "max_n": 100000, "status": "TLE", "time_ms": 2001, "memory_kb": 4096},
    ],
}


class FixedLLM:
    """Answers every request with the same text (stand-in for a model)."""

    model_version = "fixed-test"

    def __init__(self, text: str):
        self.text = text

    async def complete_json(self, request):
        return self.text


class FakeClock:
    """Monotonic clock advanced only by the fake sleep, so backoff tests run instantly."""

    def __init__(self) -> None:
        self.now = 1000.0
        self.sleeps: list[float] = []

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


@pytest.fixture
def settings() -> Settings:
    # Most tests use a stand-in model that gives one answer to every call; the hint review
    # (a second call) is covered in tests/test_hint_review.py.
    return Settings(internal_api_key=API_KEY, mock_ai=True, hint_review=False, _env_file=None)


@pytest.fixture
def make_client(settings):
    def _make(llm=None, policy=None, **overrides) -> TestClient:
        s = settings.model_copy(update=overrides) if overrides else settings
        return TestClient(create_app(s, llm=llm, policy=policy), raise_server_exceptions=False)

    return _make


@pytest.fixture
def client(make_client) -> TestClient:
    return make_client()


@pytest.fixture
def fake_clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def policy(fake_clock) -> RetryPolicy:
    return RetryPolicy(max_retries=3, base_backoff_ms=1000, sleep=fake_clock.sleep,
                       rand=lambda: 1.0, clock=fake_clock)


@pytest.fixture
def no_network(monkeypatch):
    """Fail the test if anything tries to open a network connection."""

    def _blocked(*args, **kwargs):
        raise AssertionError("network access attempted in a MOCK_AI test")

    monkeypatch.setattr(socket.socket, "connect", _blocked)
    monkeypatch.setattr(socket, "create_connection", _blocked)
