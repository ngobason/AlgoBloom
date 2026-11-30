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


@pytest.mark.parametrize(
    ("patch", "field"),
    [
        ({"source_code": "x" * 65537}, "source_code"),
        ({"problem_title": "t" * 201}, "problem_title"),
        ({"target_complexity": "O(" + "N" * 70 + ")"}, "target_complexity"),
        ({"subtask_timings": ANALYZE_REQUEST["subtask_timings"] * 2}, "subtask_timings"),
    ],
)
def test_analyze_size_limits(client, patch, field):
    err = _err(client.post("/internal/ai/analyze-complexity", headers=AUTH, json={**ANALYZE_REQUEST, **patch}))
    assert field in [d["field"] for d in err["details"]]


def test_source_code_at_limit_is_accepted(client):
    r = client.post("/internal/ai/analyze-complexity", headers=AUTH,
                    json={**ANALYZE_REQUEST, "source_code": "x" * 65536})
    assert r.status_code == 200


def test_generate_tag_length_limits(client):
    req = {**GENERATE_REQUEST, "tags": ["t" * 65],
           "student_weakness_context": {"weak_tags": ["dp"] * 21}}
    err = _err(client.post("/internal/ai/generate-problem", headers=AUTH, json=req))
    fields = {d["field"] for d in err["details"]}
    assert "tags[0]" in fields and "student_weakness_context.weak_tags" in fields
