import pytest

from tests.conftest import ANALYZE_REQUEST, AUTH, GENERATE_REQUEST


def _err(r):
    assert r.status_code == 422, r.text
    err = r.json()["error"]
    assert err["code"] == "VALIDATION_ERROR"
    assert err["retryable"] is False
    return err


@pytest.mark.parametrize("raw", [b"", b"not json", b"{", "{\"tags\": [\"dp\"]".encode()])
def test_malformed_json_is_422(client, raw):
    err = _err(client.post("/internal/ai/generate-problem", headers=AUTH, content=raw))
    assert err["details"] == [{"field": "body", "reason": "must be a JSON document"}]


def test_non_object_body_is_422(client):
    err = _err(client.post("/internal/ai/generate-problem", headers=AUTH, json=[1, 2]))
    assert err["details"][0]["field"] == "body"


@pytest.mark.parametrize(
    ("patch", "field"),
    [
        ({"difficulty": 5000}, "difficulty"),
        ({"difficulty": 799}, "difficulty"),
        ({"tags": []}, "tags"),
        ({"tags": ["a", "b", "c", "d", "e"]}, "tags"),
        ({"time_limit_ms": 100}, "time_limit_ms"),
        ({"memory_limit_mb": "256"}, "memory_limit_mb"),
    ],
)
def test_generate_field_errors(client, patch, field):
    err = _err(client.post("/internal/ai/generate-problem", headers=AUTH, json={**GENERATE_REQUEST, **patch}))
    assert field in [d["field"] for d in err["details"]]


def test_generate_missing_required(client):
    req = {k: v for k, v in GENERATE_REQUEST.items() if k != "tags"}
    err = _err(client.post("/internal/ai/generate-problem", headers=AUTH, json=req))
    assert {"field": "tags", "reason": "is required"} in err["details"]


def test_analyze_empty_timings_and_bad_language(client):
    req = {**ANALYZE_REQUEST, "subtask_timings": [], "language": "go"}
    err = _err(client.post("/internal/ai/analyze-complexity", headers=AUTH, json=req))
    assert {d["field"] for d in err["details"]} == {"subtask_timings", "language"}


def test_analyze_nested_field_path(client):
    req = {**ANALYZE_REQUEST, "subtask_timings": [{"tier": "1", "max_n": 100, "status": "AC",
                                                    "time_ms": 1, "memory_kb": 1}]}
    err = _err(client.post("/internal/ai/analyze-complexity", headers=AUTH, json=req))
    assert err["details"][0]["field"] == "subtask_timings[0].tier"


def test_empty_source_code_rejected(client):
    err = _err(client.post("/internal/ai/analyze-complexity", headers=AUTH,
                           json={**ANALYZE_REQUEST, "source_code": ""}))
    assert err["details"][0]["field"] == "source_code"
