import logging

import pytest

from tests.conftest import API_KEY, AUTH, GENERATE_REQUEST

AI_PATHS = ["/internal/ai/generate-problem", "/internal/ai/analyze-complexity"]


def test_health_needs_no_key_and_exposes_no_config(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "service": "algobloom-ai-service", "mock_ai": True}


@pytest.mark.parametrize("path", AI_PATHS)
@pytest.mark.parametrize("headers", [{}, {"X-Internal-API-Key": ""}, {"X-Internal-API-Key": "wrong"},
                                     {"X-Internal-API-Key": API_KEY + "x"}])
def test_missing_or_wrong_key_is_401(client, path, headers):
    r = client.post(path, headers=headers, json=GENERATE_REQUEST)
    assert r.status_code == 401
    err = r.json()["error"]
    assert err["code"] == "UNAUTHORIZED"
    assert err["retryable"] is False
    assert err["details"] == []


def test_401_happens_before_body_validation(client):
    r = client.post(AI_PATHS[0], content=b"not json")
    assert r.status_code == 401


def test_request_id_is_reused_or_generated(client):
    r = client.get("/health", headers={"X-Request-ID": "req-gw-42"})
    assert r.headers["X-Request-ID"] == "req-gw-42"

    r = client.post(AI_PATHS[0], headers={"X-Request-ID": "bad id with spaces"})
    rid = r.json()["error"]["request_id"]
    assert rid.startswith("req-") and rid != "bad id with spaces"
    assert r.headers["X-Request-ID"] == rid


def test_api_key_never_logged(client, caplog):
    caplog.set_level(logging.DEBUG)
    client.post(AI_PATHS[0], headers=AUTH, json=GENERATE_REQUEST)
    client.post(AI_PATHS[0], headers={"X-Internal-API-Key": "leaked-guess"}, json=GENERATE_REQUEST)
    assert caplog.records, "expected access log lines"
    assert API_KEY not in caplog.text
    assert "leaked-guess" not in caplog.text


def test_settings_repr_hides_secrets(settings):
    assert API_KEY not in repr(settings)
