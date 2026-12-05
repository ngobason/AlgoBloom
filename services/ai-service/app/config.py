"""Service configuration, read from environment variables (see .env.example)."""

from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.llm_client.gemini import DEFAULT_BASE_URL


class Settings(BaseSettings):
    # hide_input_in_errors: a config error must not print raw env values (API keys) in logs.
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    port: int = 8001
    internal_api_key: SecretStr = Field(min_length=1)
    gemini_api_key: SecretStr | None = None
    # Model ID goes into the request path, so only plain ID characters are allowed.
    gemini_model: str = Field(default="gemini-3.8-flash", pattern=r"^[A-Za-z0-9][A-Za-z0-9.\-]{0,63}$")
    # The API key is sent to this host: https only (plain http allowed for localhost stubs).
    gemini_base_url: str = DEFAULT_BASE_URL
    # Optional Gemini 3+ thinking level (MINIMAL/LOW/MEDIUM/HIGH); empty = provider default.
    gemini_thinking_level: Literal["MINIMAL", "LOW", "MEDIUM", "HIGH"] | None = None
    gemini_max_output_tokens: int | None = Field(default=None, ge=256)
    mock_ai: bool = True

    # Live provider when MOCK_AI=false. openrouter: same models through a paid route.
    llm_provider: Literal["gemini", "openrouter"] = "gemini"
    openrouter_api_key: SecretStr | None = None
    # Plain vendor/model only: no openrouter/* routers and no :variants (web search, other
    # models), so the model_version recorded is the model that answered.
    openrouter_model: str = Field(
        default="google/gemini-3.8-flash",
        pattern=r"^[a-z0-9][a-z0-9.\-]{0,39}/[A-Za-z0-9][A-Za-z0-9.\-]{0,63}$",
    )

    # Second model call that rejects analyze hints describing the faster method (rewritten once).
    hint_review: bool = True

    # MAX_RETRIES counts retries after the first call: 3 means up to 4 provider calls.
    max_retries: int = Field(default=3, ge=0, le=10)
    base_backoff_ms: int = Field(default=1000, ge=1)

    # Raw request body cap, checked before JSON parsing (413 PAYLOAD_TOO_LARGE).
    max_body_bytes: int = Field(default=524_288, ge=1_024)

    # Total per-request budget, retries included.
    analyze_deadline_ms: int = Field(default=45_000, ge=1_000)
    generate_deadline_ms: int = Field(default=300_000, ge=1_000)

    @field_validator("gemini_thinking_level", "gemini_max_output_tokens", mode="before")
    @classmethod
    def _empty_is_unset(cls, value: object) -> object:
        return None if value == "" else value

    @field_validator("openrouter_model")
    @classmethod
    def _no_router_model(cls, value: str) -> str:
        if value.startswith("openrouter/"):
            raise ValueError("OPENROUTER_MODEL must name one model, not an openrouter/* router")
        return value

    @field_validator("gemini_base_url", mode="before")
    @classmethod
    def _base_url(cls, value: object) -> object:
        if value in ("", None):
            return DEFAULT_BASE_URL
        parts = urlsplit(str(value))
        local = parts.hostname in ("localhost", "127.0.0.1", "::1")
        if not parts.hostname or not (parts.scheme == "https" or (parts.scheme == "http" and local)):
            raise ValueError("GEMINI_BASE_URL must be an https:// URL (http:// only for localhost)")
        return str(value).rstrip("/")

    @model_validator(mode="after")
    def _live_mode_needs_provider_key(self) -> "Settings":
        if self.mock_ai:
            return self
        key, name = (
            (self.openrouter_api_key, "OPENROUTER_API_KEY")
            if self.llm_provider == "openrouter"
            else (self.gemini_api_key, "GEMINI_API_KEY")
        )
        if not (key and key.get_secret_value()):
            raise ValueError(f"{name} is required when MOCK_AI=false and LLM_PROVIDER={self.llm_provider}")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
