"""OpenRouterClient against a mocked HTTP transport (no network, no real key)."""

import asyncio
import json
import logging

import httpx2 as httpx
import pytest
from pydantic import ValidationError

from app.agents.base import output_schema
from app.config import Settings
from app.llm_client import LLMRequest, ModelOutputError, ProviderError
from app.llm_client.mock import _fixture
from app.llm_client.openrouter import OpenRouterClient, extract_text
from app.main import create_app
from tests.conftest import ANALYZE_REQUEST, AUTH, GENERATE_REQUEST

KEY = "sk-or-v1-FAKE-test-key-0123456789"
MODEL = "google/gemini-3.8-flash"
REQ = LLMRequest(task="analyze_complexity", system="SYS", user="USER",
                 output_schema=output_schema("analyze-complexity.response", ("model_version", "target_complexity")))


def ok_payload(text: str, finish: str | None = "stop") -> dict:
    return {"id": "gen-1", "model": MODEL,
            "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": finish}]}


def client_with(handler, **kw) -> tuple[OpenRouterClient, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def _h(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    return OpenRouterClient(KEY, MODEL, transport=httpx.MockTransport(_h), **kw), seen


def run(coro):
    return asyncio.run(coro)


def test_request_shape_key_in_header_not_url():
    c, seen = client_with(lambda r: httpx.Response(200, json=ok_payload('{"a": 1}')))
    assert run(c.complete_json(REQ)) == '{"a": 1}'
    req = seen[0]
    assert req.method == "POST" and str(req.url) == "https://openrouter.ai/api/v1/chat/completions"
    assert KEY not in str(req.url)
    assert req.headers["authorization"] == f"Bearer {KEY}"
    body = json.loads(req.content)
    assert body["model"] == MODEL
    assert body["messages"] == [{"role": "system", "content": "SYS"}, {"role": "user", "content": "USER"}]
    assert body["provider"] == {"require_parameters": True, "data_collection": "deny"}
    fmt = body["response_format"]
    assert fmt["type"] == "json_schema" and fmt["json_schema"]["name"] == "analyze_complexity"
    assert fmt["json_schema"]["schema"]["required"] == ["detected_complexity", "bottleneck_summary",
                                                        "socratic_hint", "guiding_questions"]
    assert "max_tokens" not in body and "temperature" not in body


def test_optional_max_tokens_and_no_schema():
    c, seen = client_with(lambda r: httpx.Response(200, json=ok_payload("{}")), max_output_tokens=4096)
    run(c.complete_json(LLMRequest(task="t", system="s", user="u")))
    body = json.loads(seen[0].content)
    assert body["max_tokens"] == 4096 and body["response_format"] == {"type": "json_object"}


@pytest.mark.parametrize("text", ['{"a": 1}', '```json\n{"a": 1}\n```'])
def test_answer_text_is_returned_unchanged(text):
    # No fence stripping: the same answer must count the same on both providers.
    assert extract_text(ok_payload(text)) == text


def test_content_parts_joined_and_reasoning_skipped():
    payload = {"choices": [{"finish_reason": "stop", "message": {"content": [
        {"type": "reasoning", "text": "thinking..."}, {"type": "text", "text": '{"a": '},
        {"type": "text", "text": "1}"}, {"type": "image_url", "image_url": {}}]}}]}
    assert extract_text(payload) == '{"a": 1}'


def test_null_error_next_to_a_valid_answer_is_not_an_error():
    payload = ok_payload('{"a": 1}') | {"error": None}
    payload["choices"][0]["error"] = None
    assert extract_text(payload) == '{"a": 1}'


@pytest.mark.parametrize("payload, reason", [
    ([], "not a JSON object"),
    ({"choices": []}, "no choices"),
    (ok_payload("   "), "empty answer"),
    ({"choices": [{"message": {"content": None}, "finish_reason": "stop"}]}, "empty answer"),
    (ok_payload('{"a"', finish="length"), r"stopped early \(length\)"),
    (ok_payload("", finish="content_filter"), r"stopped early \(content_filter\)"),
    (ok_payload("", finish="Weird Reason!"), r"stopped early \(other\)"),
])
def test_unusable_answers_raise_model_output_error(payload, reason):
    with pytest.raises(ModelOutputError, match=reason):
        extract_text(payload)


@pytest.mark.parametrize("payload, status", [
    ({"error": {"code": 503, "message": "upstream overloaded"}}, 503),
    ({"error": {"code": "weird", "message": "x"}}, 502),
    ({"choices": [{"error": {"code": 429, "message": "rate limited"}, "finish_reason": "error"}]}, 429),
    ({"error": {"code": 408, "message": "upstream timeout"}}, 408),
    (ok_payload("", finish="error"), 502),
])
def test_errors_reported_with_http_200_are_retryable_provider_errors(payload, status):
    with pytest.raises(ProviderError) as exc:
        extract_text(payload)
    assert exc.value.status == status and exc.value.retryable


def test_error_in_http_200_body_follows_status_retry_rules():
    with pytest.raises(ProviderError) as exc:
        extract_text({"error": {"code": 402, "message": "Insufficient credits"}})
    assert not exc.value.retryable


def test_http_200_with_non_json_body_is_model_output_error():
    c, _ = client_with(lambda r: httpx.Response(200, text="<html>oops</html>"))
    with pytest.raises(ModelOutputError, match="not a JSON object"):
        run(c.complete_json(REQ))


@pytest.mark.parametrize("status", [408, 429, 500, 502, 503, 504])
def test_retryable_statuses(status):
    c, _ = client_with(lambda r: httpx.Response(status, headers={"retry-after": "7"},
                                                json={"error": {"code": status, "message": "busy"}}))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert exc.value.retryable and exc.value.status == status and exc.value.retry_after_s == 7.0


@pytest.mark.parametrize("status", [400, 401, 402, 403, 404])
def test_non_retryable_statuses(status):
    c, _ = client_with(lambda r: httpx.Response(status, json={"error": {"code": status, "message": "no"}}))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert not exc.value.retryable


def test_error_message_is_truncated_and_non_json_error_is_safe():
    c, _ = client_with(lambda r: httpx.Response(500, json={"error": {"code": 500, "message": "x" * 5000}}))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert len(str(exc.value)) <= 200
    c, _ = client_with(lambda r: httpx.Response(502, text="<html>bad gateway</html>"))
    with pytest.raises(ProviderError, match="HTTP 502"):
        run(c.complete_json(REQ))


def test_connection_error_is_retryable_and_hides_details():
    def fail(request):
        raise httpx.ConnectError(f"failed to connect with {KEY}")

    c, _ = client_with(fail)
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert exc.value.retryable and KEY not in str(exc.value)


def test_client_transport_settings():
    c = OpenRouterClient(KEY, MODEL)
    inner = c._client
    assert inner.trust_env is False and inner.follow_redirects is False
    assert inner.timeout.connect == 5.0 and inner.timeout.read is None
    assert KEY not in repr(c) and KEY not in repr(inner)


# --- settings and app wiring ---------------------------------------------------------------

def test_openrouter_needs_its_own_key():
    with pytest.raises(ValidationError, match="OPENROUTER_API_KEY"):
        Settings(internal_api_key="k", mock_ai=False, llm_provider="openrouter", gemini_api_key="g", _env_file=None)
    Settings(internal_api_key="k", mock_ai=False, llm_provider="openrouter", openrouter_api_key="o", _env_file=None)


@pytest.mark.parametrize("model", ["gemini-3.8-flash", "google/../x", "google/a b", "/gemini", "google/",
                                   "openrouter/auto", "google/gemini-3.8-flash:online",
                                   "google/gemini-3.8-flash:free", "google/gemini-3.8-flash:nitro"])
def test_openrouter_model_id_is_restricted(model):
    with pytest.raises(ValidationError):
        Settings(internal_api_key="k", openrouter_model=model, _env_file=None)


def test_live_openrouter_settings_build_openrouter_client(no_network):
    from fastapi.testclient import TestClient

    s = Settings(internal_api_key="k", mock_ai=False, llm_provider="openrouter", openrouter_api_key="o",
                 openrouter_model="google/gemini-3.7-flash", gemini_max_output_tokens=4096, _env_file=None)
    app = create_app(s)
    llm = app.state.complexity_analyzer.llm
    assert isinstance(llm, OpenRouterClient) and llm.model_version == "google/gemini-3.7-flash"
    assert llm.build_body(LLMRequest(task="t", system="s", user="u"))["max_tokens"] == 4096
    with TestClient(app):
        pass
    assert llm.closed


def _answering(items):
    items = list(items)

    def handler(request):
        item = items.pop(0) if len(items) > 1 else items[0]
        return item if isinstance(item, httpx.Response) else httpx.Response(200, json=ok_payload(item))

    return OpenRouterClient(KEY, MODEL, transport=httpx.MockTransport(handler))


def test_app_with_openrouter_returns_validated_analysis(make_client, caplog):
    caplog.set_level(logging.DEBUG)
    r = make_client(llm=_answering([_fixture("analyze_complexity")])).post(
        "/internal/ai/analyze-complexity", headers=AUTH, json=ANALYZE_REQUEST)
    assert r.status_code == 200, r.text
    assert r.json()["model_version"] == MODEL
    assert KEY not in caplog.text


def test_app_with_openrouter_503_then_ok(make_client, policy, fake_clock):
    busy = httpx.Response(503, json={"error": {"code": 503, "message": "overloaded"}})
    r = make_client(llm=_answering([busy, _fixture("generate_problem")]), policy=policy).post(
        "/internal/ai/generate-problem", headers=AUTH, json=GENERATE_REQUEST)
    assert r.status_code == 200 and len(fake_clock.sleeps) == 1


def test_app_with_openrouter_no_credits_is_500_and_key_not_echoed(make_client, caplog):
    caplog.set_level(logging.DEBUG)
    broke = httpx.Response(402, json={"error": {"code": 402, "message": "Insufficient credits"}})
    r = make_client(llm=_answering([broke])).post("/internal/ai/analyze-complexity", headers=AUTH,
                                                  json=ANALYZE_REQUEST)
    assert r.status_code == 500 and r.json()["error"]["code"] == "INTERNAL_ERROR"
    assert KEY not in r.text and KEY not in caplog.text
