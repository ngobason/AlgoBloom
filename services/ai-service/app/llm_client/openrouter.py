"""OpenRouter chat-completions client (REST, no SDK), selected by LLM_PROVIDER=openrouter.

- Same Gemini models through a paid route when the Free Tier is overloaded or out of quota.
- The key goes in the `Authorization: Bearer` header; env proxies are ignored and redirects are
  not followed, so the key only goes to openrouter.ai.
- Structured output: `response_format: json_schema` with the agent's output schema;
  `provider.require_parameters` skips upstreams that would ignore it, and
  `provider.data_collection: deny` skips upstreams that store or train on prompts.
- The service re-validates every answer against the full response schema anyway.
"""

import re
from typing import Any

import httpx2 as httpx

from app.llm_client.base import LLMRequest, ModelOutputError, ProviderError

BASE_URL = "https://openrouter.ai/api/v1"
CONNECT_TIMEOUT_S = 5.0
_MAX_MESSAGE_LEN = 200
_ENUM_RE = re.compile(r"^[a-z_]{1,40}$")
_FENCE_RE = re.compile(r"^\s*```(?:json)?\s*\n(.*)\n\s*```\s*$", re.DOTALL)


def _enum(value: Any) -> str:
    return value if isinstance(value, str) and _ENUM_RE.match(value) else "other"


def _retry_after_s(response: httpx.Response) -> float | None:
    header = response.headers.get("retry-after", "").strip()
    return float(header) if header.isascii() and header.isdigit() else None


def _error_text(error: Any, fallback: str) -> str:
    if isinstance(error, dict):
        return f"{error.get('code', '')}: {error.get('message', '')}"[:_MAX_MESSAGE_LEN]
    return fallback


def _status_of(error: Any) -> int | None:
    code = error.get("code") if isinstance(error, dict) else None
    return code if isinstance(code, int) and 400 <= code <= 599 else None


def extract_text(payload: Any) -> str:
    """Return the answer text or raise; reasons carry no prompt or answer content."""
    if not isinstance(payload, dict):
        raise ModelOutputError("provider response is not a JSON object")
    if "error" in payload:  # upstream failure reported with HTTP 200
        error = payload["error"]
        raise ProviderError(_status_of(error) or 502, _error_text(error, "upstream error"))
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ModelOutputError("provider returned no choices")
    choice = choices[0]
    if "error" in choice:
        error = choice["error"]
        raise ProviderError(_status_of(error) or 502, _error_text(error, "upstream error"))
    finish = choice.get("finish_reason") or "stop"
    if finish == "error":
        raise ProviderError(502, "upstream stopped with an error")
    if finish != "stop":
        raise ModelOutputError(f"generation stopped early ({_enum(finish)})")
    message = choice.get("message")
    text = message.get("content") if isinstance(message, dict) else None
    if not isinstance(text, str) or not text.strip():
        raise ModelOutputError("provider returned an empty answer")
    fenced = _FENCE_RE.match(text)
    return fenced.group(1) if fenced else text


class OpenRouterClient:
    def __init__(
        self,
        api_key: str,
        model: str,
        *,
        max_output_tokens: int | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.model_version = model
        self._max_output_tokens = max_output_tokens
        self._client = httpx.AsyncClient(
            base_url=BASE_URL,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            timeout=httpx.Timeout(None, connect=CONNECT_TIMEOUT_S),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        )

    @property
    def closed(self) -> bool:
        return self._client.is_closed

    def build_body(self, request: LLMRequest) -> dict[str, Any]:
        body: dict[str, Any] = {
            "model": self.model_version,
            "messages": [{"role": "system", "content": request.system}, {"role": "user", "content": request.user}],
            "provider": {"require_parameters": True, "data_collection": "deny"},
        }
        if request.output_schema:
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": request.task, "strict": False, "schema": request.output_schema},
            }
        else:
            body["response_format"] = {"type": "json_object"}
        if self._max_output_tokens:
            body["max_tokens"] = self._max_output_tokens
        return body

    async def complete_json(self, request: LLMRequest) -> str:
        try:
            response = await self._client.post("/chat/completions", json=self.build_body(request))
        except (httpx.UnsupportedProtocol, httpx.LocalProtocolError) as exc:
            raise ProviderError(None, f"invalid provider request ({type(exc).__name__})", retryable=False) from None
        except httpx.DecodingError:
            raise ModelOutputError("provider response could not be decoded") from None
        except httpx.TransportError as exc:
            raise ProviderError(None, f"connection error ({type(exc).__name__})") from None
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if response.status_code != 200:
            error = payload.get("error") if isinstance(payload, dict) else None
            raise ProviderError(
                response.status_code,
                _error_text(error, f"HTTP {response.status_code}"),
                retry_after_s=_retry_after_s(response),
                # 408: upstream timed out; worth one more try within the deadline.
                retryable=True if response.status_code == 408 else None,
            )
        return extract_text(payload)

    async def aclose(self) -> None:
        await self._client.aclose()
