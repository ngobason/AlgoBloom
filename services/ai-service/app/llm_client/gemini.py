"""Gemini generateContent client (REST, no SDK) for MOCK_AI=false.

- The API key goes in the `x-goog-api-key` header, never in the URL, so it cannot leak through
  URLs in logs, tracebacks or proxies. Environment proxies/.netrc are ignored (trust_env=False)
  and redirects are not followed, so the key only goes to the configured host.
- Structured output: `responseMimeType: application/json` + `responseJsonSchema` (the agent's
  output schema). Gemini ignores keywords it does not support (e.g. minLength); the service
  re-validates every answer against the full response schema anyway.
- Only connecting is time-boxed here (so a stalled connection is retried); the overall request
  deadline is enforced by call_with_retry.
"""

import re
from typing import Any

import httpx2 as httpx

from app.llm_client.base import LLMRequest, ModelOutputError, ProviderError

DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com"
CONNECT_TIMEOUT_S = 5.0
_MAX_MESSAGE_LEN = 200
_DURATION_RE = re.compile(r"^\s*(\d+(?:\.\d+)?)s\s*$")
_ENUM_RE = re.compile(r"^[A-Z_]{1,40}$")


def _enum(value: Any) -> str:
    """Provider enum names only; anything else (e.g. text from a misbehaving proxy) becomes OTHER."""
    return value if isinstance(value, str) and _ENUM_RE.match(value) else "OTHER"


def _retry_after_s(response: httpx.Response, payload: Any) -> float | None:
    header = response.headers.get("retry-after", "").strip()
    if header.isascii() and header.isdigit():
        return float(header)
    error = payload.get("error") if isinstance(payload, dict) else None
    details = error.get("details") if isinstance(error, dict) else None
    for d in details if isinstance(details, list) else []:
        if isinstance(d, dict) and str(d.get("@type", "")).endswith("RetryInfo"):
            m = _DURATION_RE.match(str(d.get("retryDelay", "")))
            if m:
                return float(m.group(1))
    return None


def _error_message(response: httpx.Response, payload: Any) -> str:
    error = payload.get("error") if isinstance(payload, dict) else None
    if isinstance(error, dict):
        label = error.get("status") or error.get("code") or response.status_code
        text = f"{label}: {error.get('message', '')}"
    else:
        text = f"HTTP {response.status_code}"
    return text[:_MAX_MESSAGE_LEN]


def _json_or_none(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def extract_text(payload: Any) -> str:
    """Return the answer text or raise ModelOutputError with a reason safe to show Gateway."""
    if not isinstance(payload, dict):
        raise ModelOutputError("provider response is not a JSON object")
    feedback = payload.get("promptFeedback")
    if isinstance(feedback, dict) and feedback.get("blockReason"):
        raise ModelOutputError(f"prompt blocked by provider ({_enum(feedback['blockReason'])})")
    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not candidates or not isinstance(candidates[0], dict):
        raise ModelOutputError("provider returned no candidates")
    candidate = candidates[0]
    finish = candidate.get("finishReason") or "STOP"
    if finish not in ("STOP", "FINISH_REASON_UNSPECIFIED"):
        raise ModelOutputError(f"generation stopped early ({_enum(finish)})")
    content = candidate.get("content")
    parts = content.get("parts") if isinstance(content, dict) else None
    if not isinstance(parts, list):
        raise ModelOutputError("provider returned an empty answer")
    # Thought summaries (if any) are flagged with "thought": true and are not part of the answer.
    text = "".join(
        p["text"] for p in parts if isinstance(p, dict) and isinstance(p.get("text"), str) and not p.get("thought")
    )
    if not text.strip():
        raise ModelOutputError("provider returned an empty answer")
    return text


class GeminiClient:
    def __init__(
        self,
        api_key: str,
        model: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        thinking_level: str | None = None,
        max_output_tokens: int | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.model_version = model
        self._thinking_level = thinking_level
        self._max_output_tokens = max_output_tokens
        self._client = httpx.AsyncClient(
            base_url=base_url,
            headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
            # pool=None: under load, wait for a free connection (bounded by the request deadline)
            # instead of misreporting a busy local pool as a provider outage.
            timeout=httpx.Timeout(None, connect=CONNECT_TIMEOUT_S),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        )

    @property
    def closed(self) -> bool:
        return self._client.is_closed

    def build_body(self, request: LLMRequest) -> dict[str, Any]:
        config: dict[str, Any] = {"responseMimeType": "application/json"}
        if request.output_schema:
            config["responseJsonSchema"] = request.output_schema
        if self._max_output_tokens:
            config["maxOutputTokens"] = self._max_output_tokens
        if self._thinking_level:
            config["thinkingConfig"] = {"thinkingLevel": self._thinking_level}
        return {
            "systemInstruction": {"parts": [{"text": request.system}]},
            "contents": [{"role": "user", "parts": [{"text": request.user}]}],
            "generationConfig": config,
        }

    async def complete_json(self, request: LLMRequest) -> str:
        try:
            response = await self._client.post(
                f"/v1beta/models/{self.model_version}:generateContent", json=self.build_body(request)
            )
        except (httpx.UnsupportedProtocol, httpx.LocalProtocolError) as exc:
            # Misconfiguration on our side: retrying cannot help.
            raise ProviderError(None, f"invalid provider request ({type(exc).__name__})", retryable=False) from None
        except httpx.DecodingError:
            raise ModelOutputError("provider response could not be decoded") from None
        except httpx.TransportError as exc:
            # Connection-level failure (incl. connect timeout): retried by call_with_retry.
            raise ProviderError(None, f"connection error ({type(exc).__name__})") from None
        payload = _json_or_none(response)
        if response.status_code != 200:
            raise ProviderError(
                response.status_code,
                _error_message(response, payload),
                retry_after_s=_retry_after_s(response, payload),
            )
        return extract_text(payload)

    async def aclose(self) -> None:
        await self._client.aclose()
