"""Model output is never returned as 200 unless it passes schema and business rules."""

import json

import pytest

from app.llm_client.mock import _fixture
from tests.conftest import ANALYZE_REQUEST, AUTH, GENERATE_REQUEST


class FixedLLM:
    model_version = "fixed-test"

    def __init__(self, text: str):
        self.text = text

    async def complete_json(self, request):
        return self.text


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
