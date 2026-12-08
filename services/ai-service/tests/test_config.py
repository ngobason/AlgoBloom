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


def test_live_mode_wires_all_gemini_settings(no_network):
    from fastapi.testclient import TestClient

    from app.llm_client import LLMRequest
    from app.llm_client.gemini import GeminiClient

    s = Settings(internal_api_key="k", mock_ai=False, gemini_api_key="g", gemini_model="gemini-3.6-flash",
                 gemini_base_url="https://proxy.example.internal/", gemini_thinking_level="LOW",
                 gemini_max_output_tokens=4096, _env_file=None)
    app = create_app(s)
    gen = app.state.problem_generator.llm
    assert isinstance(gen, GeminiClient) and gen.model_version == "gemini-3.6-flash"
    assert str(gen._client.base_url) == "https://proxy.example.internal"
    cfg = gen.build_body(LLMRequest(task="t", system="s", user="u"))["generationConfig"]
    assert cfg["thinkingConfig"] == {"thinkingLevel": "LOW"} and cfg["maxOutputTokens"] == 4096
    with TestClient(app) as c:
        assert c.get("/health").json()["mock_ai"] is False
    assert gen.closed, "lifespan must close the client the app created"


def test_injected_client_is_not_closed_by_lifespan(settings):
    from fastapi.testclient import TestClient

    from app.llm_client.gemini import GeminiClient

    llm = GeminiClient("g", "gemini-3.8-flash")
    with TestClient(create_app(settings, llm=llm)):
        pass
    assert not llm.closed


@pytest.mark.parametrize("url", ["http://generativelanguage.googleapis.com", "ftp://x", "generativelanguage.googleapis.com",
                                 "https://"])
def test_base_url_must_be_https(url):
    with pytest.raises(ValidationError):
        Settings(internal_api_key="k", gemini_base_url=url, _env_file=None)


@pytest.mark.parametrize("url", ["http://localhost:9000", "http://127.0.0.1:8080/"])
def test_base_url_http_allowed_for_localhost(url):
    assert Settings(internal_api_key="k", gemini_base_url=url, _env_file=None).gemini_base_url.startswith("http://")


def test_empty_base_url_uses_default():
    s = Settings(internal_api_key="k", gemini_base_url="", _env_file=None)
    assert s.gemini_base_url == "https://generativelanguage.googleapis.com"


@pytest.mark.parametrize("model", ["../v1/files", "gemini 3", "gemini-3.8-flash?key=x", ""])
def test_model_id_is_restricted(model):
    with pytest.raises(ValidationError):
        Settings(internal_api_key="k", gemini_model=model, _env_file=None)


def test_max_output_tokens_lower_bound():
    with pytest.raises(ValidationError):
        Settings(internal_api_key="k", gemini_max_output_tokens=10, _env_file=None)


def test_env_example_keys_are_real_settings():
    from pathlib import Path

    env = Path(__file__).resolve().parent.parent / ".env.example"
    keys = {line.split("=", 1)[0].strip().lower() for line in env.read_text().splitlines()
            if line.strip() and not line.lstrip().startswith("#") and "=" in line}
    assert keys == set(Settings.model_fields), keys ^ set(Settings.model_fields)


def test_empty_optional_gemini_settings_are_unset():
    s = Settings(internal_api_key="k", gemini_thinking_level="", gemini_max_output_tokens="", _env_file=None)
    assert s.gemini_thinking_level is None and s.gemini_max_output_tokens is None


def test_invalid_thinking_level_rejected():
    with pytest.raises(ValidationError):
        Settings(internal_api_key="k", gemini_thinking_level="TURBO", _env_file=None)


def test_defaults_match_env_example():
    s = Settings(internal_api_key="k", _env_file=None)
    assert (s.port, s.max_retries, s.base_backoff_ms) == (8001, 3, 1000)
    assert (s.analyze_deadline_ms, s.generate_deadline_ms) == (45_000, 300_000)
    assert s.mock_ai is True


def test_config_errors_do_not_echo_secrets():
    with pytest.raises(ValidationError) as exc:
        Settings(internal_api_key="super-secret-internal", mock_ai=False, _env_file=None)
    assert "super-secret-internal" not in str(exc.value)


def test_preflight_rejects_bad_config_without_printing_secrets(monkeypatch, capsys):
    from app import config, preflight

    config.get_settings.cache_clear()
    monkeypatch.setenv("INTERNAL_API_KEY", "preflight-secret-value")
    monkeypatch.setenv("MOCK_AI", "false")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.chdir("/")  # no .env file
    try:
        assert preflight.main() == 3
    finally:
        config.get_settings.cache_clear()
    err = capsys.readouterr().err
    assert "invalid configuration" in err and "GEMINI_API_KEY" in err
    assert "preflight-secret-value" not in err


def test_preflight_accepts_good_config(monkeypatch):
    from app import config, preflight

    config.get_settings.cache_clear()
    monkeypatch.setenv("INTERNAL_API_KEY", "k")
    monkeypatch.setenv("MOCK_AI", "true")
    monkeypatch.chdir("/")
    try:
        assert preflight.main() == 0
    finally:
        config.get_settings.cache_clear()


def test_env_built_app_startup_failure_exits_with_code_3(monkeypatch):
    from app import config, main

    config.get_settings.cache_clear()
    main._app_from_env.cache_clear()
    monkeypatch.delenv("INTERNAL_API_KEY", raising=False)
    monkeypatch.chdir("/")
    try:
        with pytest.raises(SystemExit) as exc:
            main._app_from_env()
        assert exc.value.code == 3
    finally:
        config.get_settings.cache_clear()
        main._app_from_env.cache_clear()
