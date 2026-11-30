"""GeminiClient against a mocked HTTP transport (no network, no real key)."""

import asyncio
import json
import logging

import httpx2 as httpx
import pytest

from app.agents.base import output_schema
from app.llm_client import LLMRequest, ModelOutputError, ProviderError
from app.llm_client.gemini import GeminiClient, extract_text
from app.llm_client.mock import _fixture
from tests.conftest import ANALYZE_REQUEST, AUTH, GENERATE_REQUEST

KEY = "AIzaFAKE-test-key-0123456789"
REQ = LLMRequest(task="analyze_complexity", system="SYS", user="USER",
                 output_schema=output_schema("analyze-complexity.response", ("model_version", "target_complexity")))


def ok_payload(text: str, **candidate) -> dict:
    return {"candidates": [{"content": {"role": "model", "parts": [{"text": text}]}, "finishReason": "STOP", **candidate}],
            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 20}}


def client_with(handler, **kw) -> tuple[GeminiClient, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def _h(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    return GeminiClient(KEY, "gemini-3.8-flash", transport=httpx.MockTransport(_h), **kw), seen


def run(coro):
    return asyncio.run(coro)


def test_request_shape_key_in_header_not_url():
    c, seen = client_with(lambda r: httpx.Response(200, json=ok_payload('{"a": 1}')))
    assert run(c.complete_json(REQ)) == '{"a": 1}'
    req = seen[0]
    assert req.method == "POST"
    assert str(req.url) == "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent"
    assert KEY not in str(req.url) and "key=" not in str(req.url)
    assert req.headers["x-goog-api-key"] == KEY
    body = json.loads(req.content)
    assert body["systemInstruction"] == {"parts": [{"text": "SYS"}]}
    assert body["contents"] == [{"role": "user", "parts": [{"text": "USER"}]}]
    cfg = body["generationConfig"]
    assert cfg["responseMimeType"] == "application/json"
    assert cfg["responseJsonSchema"]["required"] == ["detected_complexity", "bottleneck_summary",
                                                     "socratic_hint", "guiding_questions"]
    assert "$schema" not in cfg["responseJsonSchema"]
    assert "thinkingConfig" not in cfg and "temperature" not in cfg


def test_optional_generation_config():
    c, seen = client_with(lambda r: httpx.Response(200, json=ok_payload("{}")), thinking_level="LOW",
                          max_output_tokens=4096)
    run(c.complete_json(REQ))
    cfg = json.loads(seen[0].content)["generationConfig"]
    assert cfg["thinkingConfig"] == {"thinkingLevel": "LOW"} and cfg["maxOutputTokens"] == 4096


def test_text_parts_joined_and_thoughts_skipped():
    payload = {"candidates": [{"finishReason": "STOP", "content": {"parts": [
        {"text": "thinking...", "thought": True}, {"text": '{"a":'}, {"text": " 1}"}]}}]}
    assert extract_text(payload) == '{"a": 1}'


@pytest.mark.parametrize(
    ("payload", "reason"),
    [
        ({"promptFeedback": {"blockReason": "SAFETY"}}, "prompt blocked by provider (SAFETY)"),
        ({"candidates": []}, "provider returned no candidates"),
        (ok_payload('{"a":', finishReason="MAX_TOKENS"), "generation stopped early (MAX_TOKENS)"),
        (ok_payload("x", finishReason="SAFETY"), "generation stopped early (SAFETY)"),
        (ok_payload("   "), "provider returned an empty answer"),
        ([1, 2], "provider response is not a JSON object"),
        ({"promptFeedback": {"blockReason": "<script>leak student code</script>"}}, "prompt blocked by provider (OTHER)"),
        (ok_payload("x", finishReason="free text from a proxy"), "generation stopped early (OTHER)"),
        ({"promptFeedback": "x", "candidates": {"0": {}}}, "provider returned no candidates"),
        ({"candidates": ["not-a-dict"]}, "provider returned no candidates"),
        ({"candidates": [{"finishReason": "STOP", "content": ["x"]}]}, "provider returned an empty answer"),
        ({"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": None}]}}]},
         "provider returned an empty answer"),
    ],
)
def test_unusable_answers_raise_model_output_error(payload, reason):
    with pytest.raises(ModelOutputError, match=reason.replace("(", r"\(").replace(")", r"\)")):
        extract_text(payload)


def test_429_retry_info_is_parsed():
    err = {"error": {"code": 429, "status": "RESOURCE_EXHAUSTED", "message": "Quota exceeded",
                     "details": [{"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "15s"}]}}
    c, _ = client_with(lambda r: httpx.Response(429, json=err))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert exc.value.status == 429 and exc.value.retry_after_s == 15 and exc.value.retryable
    assert str(exc.value) == "RESOURCE_EXHAUSTED: Quota exceeded"


def test_retry_after_header_wins_over_body_retry_info():
    err = {"error": {"code": 429, "details": [{"@type": "google.rpc.RetryInfo", "retryDelay": "15s"}]}}
    c, _ = client_with(lambda r: httpx.Response(429, headers={"Retry-After": "7"}, json=err))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert exc.value.retry_after_s == 7


@pytest.mark.parametrize(
    ("headers", "details"),
    [
        ({}, [{"@type": "google.rpc.ErrorInfo", "reason": "RATE_LIMIT"}]),  # not RetryInfo
        ({}, [{"@type": "google.rpc.RetryInfo", "retryDelay": "soon"}]),  # malformed delay
        ({}, "not-a-list"),
        ([(b"Retry-After", b"\xb2")], []),  # latin-1 superscript digit must not crash float()
        ({"Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT"}, []),  # HTTP-date form is ignored
    ],
)
def test_unusable_retry_hints_are_ignored(headers, details):
    c, _ = client_with(lambda r: httpx.Response(429, headers=headers, json={"error": {"code": 429, "details": details}}))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert exc.value.retry_after_s is None


def test_retry_after_header_wins_and_fractional_delay():
    c, _ = client_with(lambda r: httpx.Response(503, headers={"Retry-After": "7"}, text="busy"))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert (exc.value.status, exc.value.retry_after_s) == (503, 7)

    err = {"error": {"code": 429, "details": [{"@type": "x.RetryInfo", "retryDelay": "1.5s"}]}}
    c, _ = client_with(lambda r: httpx.Response(429, json=err))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert exc.value.retry_after_s == 1.5


@pytest.mark.parametrize("status", [500, 502, 503, 504, 429])
def test_retryable_statuses(status):
    c, _ = client_with(lambda r: httpx.Response(status, json={"error": {"code": status, "message": "m"}}))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert exc.value.status == status and exc.value.retryable


@pytest.mark.parametrize("status", [400, 401, 403, 404])
def test_non_retryable_statuses(status):
    c, _ = client_with(lambda r: httpx.Response(status, json={"error": {"code": status, "message": "m"}}))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert exc.value.status == status and not exc.value.retryable


def test_connection_error_is_retryable_and_hides_details():
    def boom(request):
        raise httpx.ConnectError(f"cannot reach {request.url}", request=request)

    c, _ = client_with(boom)
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert exc.value.status is None and exc.value.retryable
    assert str(exc.value) == "connection error (ConnectError)"


def test_error_message_is_truncated():
    c, _ = client_with(lambda r: httpx.Response(400, json={"error": {"message": "x" * 5000}}))
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert len(str(exc.value)) <= 200


# --- end to end through the app ------------------------------------------------------------

def _gemini_answering(texts):
    texts = list(texts)

    def handler(request):
        item = texts.pop(0) if len(texts) > 1 else texts[0]
        return item if isinstance(item, httpx.Response) else httpx.Response(200, json=ok_payload(item))

    return GeminiClient(KEY, "gemini-3.8-flash", transport=httpx.MockTransport(handler))


def test_app_with_gemini_returns_validated_analysis(make_client, caplog):
    caplog.set_level(logging.DEBUG)
    llm = _gemini_answering([_fixture("analyze_complexity")])
    r = make_client(llm=llm).post("/internal/ai/analyze-complexity", headers=AUTH, json=ANALYZE_REQUEST)
    assert r.status_code == 200, r.text
    assert r.json()["model_version"] == "gemini-3.8-flash"
    assert KEY not in caplog.text


def test_app_with_gemini_429_then_ok(make_client, policy, fake_clock):
    rl = httpx.Response(429, json={"error": {"code": 429, "status": "RESOURCE_EXHAUSTED", "message": "q"}})
    llm = _gemini_answering([rl, _fixture("generate_problem")])
    r = make_client(llm=llm, policy=policy).post("/internal/ai/generate-problem", headers=AUTH, json=GENERATE_REQUEST)
    assert r.status_code == 200 and len(fake_clock.sleeps) == 1


def test_app_with_gemini_blocked_prompt_is_502_without_content(make_client):
    blocked = httpx.Response(200, json={"promptFeedback": {"blockReason": "PROHIBITED_CONTENT"}})
    r = make_client(llm=_gemini_answering([blocked])).post("/internal/ai/analyze-complexity", headers=AUTH,
                                                         json=ANALYZE_REQUEST)
    assert r.status_code == 502
    err = r.json()["error"]
    assert err["code"] == "INVALID_MODEL_OUTPUT"
    assert err["details"] == [{"field": "model_output", "reason": "prompt blocked by provider (PROHIBITED_CONTENT)"}]


def test_app_with_gemini_bad_key_is_500_and_key_not_echoed(make_client, caplog):
    caplog.set_level(logging.DEBUG)
    denied = httpx.Response(400, json={"error": {"code": 400, "status": "INVALID_ARGUMENT",
                                                 "message": "API key not valid. Please pass a valid API key."}})
    r = make_client(llm=_gemini_answering([denied])).post("/internal/ai/generate-problem", headers=AUTH,
                                                        json=GENERATE_REQUEST)
    assert r.status_code == 500
    assert r.json()["error"]["code"] == "INTERNAL_ERROR"
    assert KEY not in r.text and KEY not in caplog.text


@pytest.mark.parametrize("finish", [None, "FINISH_REASON_UNSPECIFIED"])
def test_missing_or_unspecified_finish_reason_is_accepted(finish):
    payload = {"candidates": [{"content": {"parts": [{"text": "{}"}]}, "finishReason": finish}]}
    assert extract_text(payload) == "{}"


def test_request_without_output_schema_omits_response_schema():
    c, seen = client_with(lambda r: httpx.Response(200, json=ok_payload("{}")))
    run(c.complete_json(LLMRequest(task="t", system="s", user="u")))
    cfg = json.loads(seen[0].content)["generationConfig"]
    assert cfg == {"responseMimeType": "application/json"}


def test_client_transport_settings():
    c = GeminiClient(KEY, "gemini-3.8-flash")
    inner = c._client
    assert inner.trust_env is False and inner.follow_redirects is False
    assert inner.timeout.connect == 5.0 and inner.timeout.read is None and inner.timeout.pool is None
    assert KEY not in repr(c) and KEY not in repr(inner)


def test_protocol_errors_are_not_retried():
    def bad(request):
        raise httpx.UnsupportedProtocol("Request URL is missing an 'http://' or 'https://' protocol.")

    c, _ = client_with(bad)
    with pytest.raises(ProviderError) as exc:
        run(c.complete_json(REQ))
    assert not exc.value.retryable


def test_undecodable_response_is_model_output_error():
    def corrupt(request):
        raise httpx.DecodingError("bad gzip", request=request)

    c, _ = client_with(corrupt)
    with pytest.raises(ModelOutputError, match="could not be decoded"):
        run(c.complete_json(REQ))
