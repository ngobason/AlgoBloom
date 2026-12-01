import json
from pathlib import Path

import pytest

from app import schemas
from tests.conftest import ANALYZE_REQUEST, AUTH, GENERATE_REQUEST

SPEC = Path(__file__).resolve().parent.parent / "openapi.yaml"


@pytest.mark.usefixtures("no_network")
def test_generate_mock_matches_schema_and_rules(client):
    r = client.post("/internal/ai/generate-problem", headers=AUTH, json=GENERATE_REQUEST)
    assert r.status_code == 200, r.text
    body = r.json()
    assert schemas.validate(schemas.GENERATE_RESPONSE, body) == []
    assert schemas.generate_business_rules(body) == []
    assert body["model_version"] == "mock-fixture-v1"


@pytest.mark.usefixtures("no_network")
def test_analyze_mock_matches_schema_and_echoes_target(client):
    req = dict(ANALYZE_REQUEST, target_complexity="O(N)")
    r = client.post("/internal/ai/analyze-complexity", headers=AUTH, json=req)
    assert r.status_code == 200, r.text
    body = r.json()
    assert schemas.validate(schemas.ANALYZE_RESPONSE, body) == []
    assert body["target_complexity"] == "O(N)"
    assert body["model_version"] == "mock-fixture-v1"


def test_mock_is_deterministic(client):
    a = client.post("/internal/ai/generate-problem", headers=AUTH, json=GENERATE_REQUEST).json()
    b = client.post("/internal/ai/generate-problem", headers=AUTH, json=GENERATE_REQUEST).json()
    assert a == b


def test_fixtures_match_openapi_examples(client):
    """The running mock and the Prism mock (openapi.yaml examples) must return the same data."""
    yaml = pytest.importorskip("yaml")
    spec = yaml.safe_load(SPEC.read_text(encoding="utf-8"))

    def example(path):
        return spec["paths"][path]["post"]["responses"]["200"]["content"]["application/json"]["example"]

    gen = client.post("/internal/ai/generate-problem", headers=AUTH, json=GENERATE_REQUEST).json()
    assert gen == example("/internal/ai/generate-problem")

    ana = client.post("/internal/ai/analyze-complexity", headers=AUTH, json=ANALYZE_REQUEST).json()
    assert ana == example("/internal/ai/analyze-complexity")


def test_hint_fixture_has_no_code(client):
    body = client.post("/internal/ai/analyze-complexity", headers=AUTH, json=ANALYZE_REQUEST).json()
    text = json.dumps([body["socratic_hint"], *body["guiding_questions"]]).lower()
    for marker in ("#include", "lower_bound", "binary search", "for (", "```"):
        assert marker not in text
