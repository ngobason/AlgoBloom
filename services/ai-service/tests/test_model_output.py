"""Model output is never returned as 200 unless it passes schema and business rules."""

import json

import pytest

from app.llm_client.mock import _fixture
from tests.conftest import ANALYZE_REQUEST, AUTH, GENERATE_REQUEST, FixedLLM


def _generate_with(make_client, text):
    return make_client(llm=FixedLLM(text)).post("/internal/ai/generate-problem", headers=AUTH,
                                                json=GENERATE_REQUEST)


def _bad_output(r):
    assert r.status_code == 502, r.text
    err = r.json()["error"]
    assert err["code"] == "INVALID_MODEL_OUTPUT" and err["retryable"] is True
    return err


@pytest.mark.parametrize("text", ["", "not json", "```json\n{}\n```", "[1, 2]", "null"])
def test_non_object_output_is_502(make_client, text):
    _bad_output(_generate_with(make_client, text))


def test_missing_field_is_502(make_client):
    problem = json.loads(_fixture("generate_problem"))
    del problem["generator_code"]
    err = _bad_output(_generate_with(make_client, json.dumps(problem)))
    assert {"field": "generator_code", "reason": "is required"} in err["details"]


def test_points_not_summing_to_100_is_502(make_client):
    problem = json.loads(_fixture("generate_problem"))
    problem["subtask_tiers"][3]["points"] = 10
    err = _bad_output(_generate_with(make_client, json.dumps(problem)))
    assert {"field": "subtask_tiers", "reason": "points must sum to 100"} in err["details"]


def test_tiers_out_of_order_is_502(make_client):
    problem = json.loads(_fixture("generate_problem"))
    problem["subtask_tiers"].reverse()
    err = _bad_output(_generate_with(make_client, json.dumps(problem)))
    assert any(d["reason"].startswith("tiers must be") for d in err["details"])


def test_model_cannot_override_service_fields(make_client):
    analysis = json.loads(_fixture("analyze_complexity"))
    analysis.update(model_version="spoofed", target_complexity="O(1)")
    r = make_client(llm=FixedLLM(json.dumps(analysis))).post(
        "/internal/ai/analyze-complexity", headers=AUTH, json=ANALYZE_REQUEST)
    assert r.status_code == 200
    assert r.json()["model_version"] == "fixed-test"
    assert r.json()["target_complexity"] == ANALYZE_REQUEST["target_complexity"]


def test_too_many_guiding_questions_is_502(make_client):
    analysis = json.loads(_fixture("analyze_complexity"))
    analysis["guiding_questions"] = ["q?"] * 5
    r = make_client(llm=FixedLLM(json.dumps(analysis))).post(
        "/internal/ai/analyze-complexity", headers=AUTH, json=ANALYZE_REQUEST)
    _bad_output(r)


def test_unexpected_exception_is_500_envelope(make_client):
    class Boom:
        model_version = "boom"

        async def complete_json(self, request):
            raise RuntimeError("secret internal detail")

    r = make_client(llm=Boom()).post("/internal/ai/generate-problem", headers=AUTH, json=GENERATE_REQUEST)
    assert r.status_code == 500
    err = r.json()["error"]
    assert err["code"] == "INTERNAL_ERROR" and "secret" not in err["message"]


def test_model_refusal_is_422_unsatisfiable(make_client):
    refusal = {"unsatisfiable": {"field": "difficulty", "reason": "Flows plus geometry cannot be rated 800."}}
    r = _generate_with(make_client, json.dumps(refusal))
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "UNSATISFIABLE_REQUEST" and err["retryable"] is False
    assert err["details"] == [{"field": "difficulty", "reason": "Flows plus geometry cannot be rated 800."}]


@pytest.mark.parametrize(
    "refusal",
    [
        {"unsatisfiable": {"field": "title", "reason": "not a request field"}},
        {"unsatisfiable": {"field": "tags"}},
        {"unsatisfiable": "nope"},
        {"unsatisfiable": {"field": "tags", "reason": "x" * 301}},
        {"unsatisfiable": {"field": "tags", "reason": "fine reason"}, "slug": "mixed-answer"},
    ],
)
def test_malformed_refusal_is_502(make_client, refusal):
    err = _bad_output(_generate_with(make_client, json.dumps(refusal)))
    assert err["details"] == [{"field": "unsatisfiable", "reason": "refusal does not match the expected shape"}]


def test_generate_output_schema_allows_refusal():
    import asyncio

    from app.agents import ProblemGenerator
    from app.llm_client import RetryPolicy

    seen = []

    class Capture(FixedLLM):
        async def complete_json(self, request):
            seen.append(request)
            return _fixture("generate_problem")

    asyncio.run(ProblemGenerator(Capture(""), RetryPolicy(), 90_000).run(GENERATE_REQUEST))
    branches = seen[0].output_schema["anyOf"]
    assert "slug" in branches[0]["properties"] and "model_version" not in branches[0]["properties"]
    assert branches[1]["required"] == ["unsatisfiable"]


def test_refusal_reason_is_flattened_to_plain_text(make_client):
    refusal = {"unsatisfiable": {"field": "tags", "reason": "  Too many\n\ttags\x07 at once.  "}}
    err = _generate_with(make_client, json.dumps(refusal)).json()["error"]
    assert err["code"] == "UNSATISFIABLE_REQUEST"
    assert err["details"] == [{"field": "tags", "reason": "Too many tags at once."}]


def test_whitespace_only_refusal_reason_is_502(make_client):
    refusal = {"unsatisfiable": {"field": "tags", "reason": "\n\n\t   \n"}}
    _bad_output(_generate_with(make_client, json.dumps(refusal)))


def test_null_unsatisfiable_key_on_valid_problem_is_ignored(make_client):
    problem = json.loads(_fixture("generate_problem"))
    problem["unsatisfiable"] = None
    assert _generate_with(make_client, json.dumps(problem)).status_code == 200


def test_refusal_from_analyze_is_502_not_422(make_client):
    refusal = {"unsatisfiable": {"field": "tags", "reason": "not applicable here"}}
    r = make_client(llm=FixedLLM(json.dumps(refusal))).post("/internal/ai/analyze-complexity", headers=AUTH,
                                                            json=ANALYZE_REQUEST)
    assert r.status_code == 502 and r.json()["error"]["code"] == "INVALID_MODEL_OUTPUT"


@pytest.mark.parametrize(
    ("field", "value"),
    [("socratic_hint", "x" * 601), ("bottleneck_summary", "x" * 801), ("detected_complexity", "O(" + "N" * 70 + ")")],
)
def test_oversized_analysis_fields_are_502(make_client, field, value):
    analysis = json.loads(_fixture("analyze_complexity"))
    analysis[field] = value
    r = make_client(llm=FixedLLM(json.dumps(analysis))).post("/internal/ai/analyze-complexity", headers=AUTH,
                                                             json=ANALYZE_REQUEST)
    assert r.status_code == 502
    assert field in [d["field"] for d in r.json()["error"]["details"]]


@pytest.mark.parametrize(("field", "value"), [("slug", "Bad Slug!"), ("slug", "a" * 81), ("generator_code", "x" * 8001)])
def test_oversized_or_malformed_problem_fields_are_502(make_client, field, value):
    problem = json.loads(_fixture("generate_problem"))
    problem[field] = value
    err = _bad_output(_generate_with(make_client, json.dumps(problem)))
    assert field in [d["field"] for d in err["details"]]


def test_model_output_schemas_are_built_once_and_not_mutated(make_client):
    from app.agents.base import output_schema
    from app.agents.problem_generator import _model_output_schema

    a = output_schema("analyze-complexity.response", ("model_version", "target_complexity"))
    assert a is output_schema("analyze-complexity.response", ("model_version", "target_complexity"))
    before = json.dumps(_model_output_schema(), sort_keys=True)
    c = make_client()
    for _ in range(3):
        assert c.post("/internal/ai/generate-problem", headers=AUTH, json=GENERATE_REQUEST).status_code == 200
        assert c.post("/internal/ai/analyze-complexity", headers=AUTH, json=ANALYZE_REQUEST).status_code == 200
    assert json.dumps(_model_output_schema(), sort_keys=True) == before
    assert "$schema" not in a and "model_version" not in a["properties"]


@pytest.mark.parametrize(
    "mutate",
    [
        lambda p: p.update(sample_cases=p["sample_cases"] * 6),  # 12 > 10 cases
        lambda p: p["sample_cases"][0].update(input="1\n" * 1001),
        lambda p: p["sample_cases"][0].update(explanation="x" * 1001),
    ],
)
def test_oversized_sample_cases_are_502(make_client, mutate):
    problem = json.loads(_fixture("generate_problem"))
    mutate(problem)
    err = _bad_output(_generate_with(make_client, json.dumps(problem)))
    assert any(d["field"].startswith("sample_cases") for d in err["details"])


def test_deeply_nested_model_output_is_502(make_client):
    _bad_output(_generate_with(make_client, "[" * 100_000 + "]" * 100_000))


def test_model_output_with_lone_surrogate_is_502(make_client):
    analysis = json.loads(_fixture("analyze_complexity"))
    text = json.dumps(analysis).replace('"O(N^2)"', '"O(N^2\\udfff)"')
    r = make_client(llm=FixedLLM(text)).post("/internal/ai/analyze-complexity", headers=AUTH, json=ANALYZE_REQUEST)
    assert r.status_code == 502
    assert r.json()["error"]["details"] == [{"field": "body", "reason": "model output contains invalid Unicode"}]


def test_generator_without_sys_argv_is_502(make_client):
    problem = json.loads(_fixture("generate_problem"))
    problem["generator_code"] = "import random\nprint(5)\nprint(' '.join('1' for _ in range(5)))\n"
    err = _bad_output(_generate_with(make_client, json.dumps(problem)))
    assert {"field": "generator_code", "reason": "must read N and seed from sys.argv"} in err["details"]


def test_unexpected_exception_is_access_logged_once(make_client, caplog):
    import logging

    class Boom:
        model_version = "boom"

        async def complete_json(self, request):
            raise RuntimeError("secret internal detail")

    caplog.set_level(logging.INFO)
    r = make_client(llm=Boom()).post("/internal/ai/generate-problem", headers=AUTH,
                                     json=GENERATE_REQUEST)
    assert r.status_code == 500 and r.headers["X-Request-ID"] == r.json()["error"]["request_id"]
    access = [rec for rec in caplog.records if rec.name == "algobloom.ai.access"]
    assert len(access) == 1 and "-> 500" in access[0].getMessage()
    assert sum(1 for rec in caplog.records if rec.exc_info) == 1
