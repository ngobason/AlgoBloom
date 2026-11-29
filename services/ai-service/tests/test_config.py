import pytest
from pydantic import ValidationError

from app.config import Settings
from app.main import create_app


def test_live_mode_requires_provider_key():
    with pytest.raises(ValidationError):
        Settings(internal_api_key="k", mock_ai=False, gemini_api_key=None, _env_file=None)


def test_internal_key_is_required(monkeypatch):
    monkeypatch.delenv("INTERNAL_API_KEY", raising=False)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_live_mode_refuses_to_start_without_client():
    s = Settings(internal_api_key="k", mock_ai=False, gemini_api_key="g", _env_file=None)
    with pytest.raises(RuntimeError, match="#12"):
        create_app(s)


def test_defaults_match_env_example():
    s = Settings(internal_api_key="k", _env_file=None)
    assert (s.port, s.max_retries, s.base_backoff_ms) == (8001, 3, 1000)
    assert (s.analyze_deadline_ms, s.generate_deadline_ms) == (25_000, 90_000)
    assert s.mock_ai is True


def test_config_errors_do_not_echo_secrets():
    with pytest.raises(ValidationError) as exc:
        Settings(internal_api_key="super-secret-internal", mock_ai=False, _env_file=None)
    assert "super-secret-internal" not in str(exc.value)
