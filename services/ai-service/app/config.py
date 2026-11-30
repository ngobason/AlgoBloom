"""Service configuration, read from environment variables (see .env.example)."""

from functools import lru_cache

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # hide_input_in_errors: a config error must not print raw env values (API keys) in logs.
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    port: int = 8001
    internal_api_key: SecretStr = Field(min_length=1)
    gemini_api_key: SecretStr | None = None
    gemini_model: str = "gemini-3.8-flash"
    mock_ai: bool = True

    # MAX_RETRIES counts retries after the first call: 3 means up to 4 provider calls.
    max_retries: int = Field(default=3, ge=0, le=10)
    base_backoff_ms: int = Field(default=1000, ge=1)

    # Raw request body cap, checked before JSON parsing (413 PAYLOAD_TOO_LARGE).
    max_body_bytes: int = Field(default=524_288, ge=1_024)

    # Total per-request budget, retries included.
    analyze_deadline_ms: int = Field(default=25_000, ge=1_000)
    generate_deadline_ms: int = Field(default=90_000, ge=1_000)

    @model_validator(mode="after")
    def _live_mode_needs_provider_key(self) -> "Settings":
        if not self.mock_ai and not (self.gemini_api_key and self.gemini_api_key.get_secret_value()):
            raise ValueError("GEMINI_API_KEY is required when MOCK_AI=false")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
