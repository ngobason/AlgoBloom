"""Contract tests: the running app and services/ai-service/openapi.yaml must agree.

- every route exists in the spec and every spec operation is served;
- the error-code enum and HTTP statuses match the code;
- a real response for each documented status validates against the spec schema for that status;
- every example in the spec validates against its schema.
"""

import json
from pathlib import Path
from urllib.parse import quote

import pytest
import yaml
from jsonschema import Draft202012Validator
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from app.errors import _ERROR_TABLE, AIErrorCode
from app.llm_client import ProviderError
from app.llm_client.mock import MockLLMClient, _fixture
from tests.conftest import ANALYZE_REQUEST, AUTH, GENERATE_REQUEST, FixedLLM

ROOT = Path(__file__).resolve().parent.parent
SPEC_PATH = ROOT / "openapi.yaml"
SPEC = yaml.safe_load(SPEC_PATH.read_text(encoding="utf-8"))
SPEC_URI = "file:///ai-service/openapi.yaml"
GENERATE = "/internal/ai/generate-problem"
ANALYZE = "/internal/ai/analyze-complexity"


def _registry() -> Registry:
    resources = [(SPEC_URI, Resource.from_contents(SPEC, default_specification=DRAFT202012))]
    for f in (ROOT / "schemas").glob("*.json"):
        resources.append((f"file:///ai-service/schemas/{f.name}", Resource.from_contents(json.loads(f.read_text()))))
    return Registry().with_resources(resources)


REGISTRY = _registry()


def _pointer(*parts: str) -> str:
    return "#/" + "/".join(quote(p.replace("~", "~0").replace("/", "~1"), safe="~") for p in parts)


def _response(path: str, status: int) -> tuple[dict, tuple[str, ...]]:
    """Return the (resolved) response object and its JSON pointer parts in the spec."""
    parts = ("paths", path, "post" if path != "/health" else "get", "responses", str(status))
    resp = SPEC
    for p in parts:
        resp = resp[p]
    if "$ref" in resp:
        name = resp["$ref"].rsplit("/", 1)[-1]
        return SPEC["components"]["responses"][name], ("components", "responses", name)
    return resp, parts


def _validator_for(path: str, status: int) -> Draft202012Validator:
    _, parts = _response(path, status)
    ref = SPEC_URI + _pointer(*parts, "content", "application/json", "schema")
    return Draft202012Validator({"$ref": ref}, registry=REGISTRY)


def _assert_matches_spec(path: str, r) -> None:
    status = r.status_code
    declared = SPEC["paths"][path]["post" if path != "/health" else "get"]["responses"]
    assert str(status) in declared, f"{path} returned undeclared status {status}"
    errors = [e.message for e in _validator_for(path, status).iter_errors(r.json())]
    assert errors == [], f"{path} {status} body does not match the spec: {errors[:3]}"
    resp, _ = _response(path, status)
    for header in resp.get("headers", {}):
        assert header in r.headers, f"{path} {status} is missing documented header {header}"


# --- structure -------------------------------------------------------------------------------

def test_routes_match_spec_operations(client):
    # FastAPI's own route table (its generated docs are disabled, the generator is not).
    served = {(p, m) for p, ops in client.app.openapi()["paths"].items() for m in ops}
    documented = {(p, m) for p, ops in SPEC["paths"].items() for m in ops if m in {"get", "post", "put", "patch", "delete"}}
    assert served == documented


def test_error_codes_match_spec_enum():
    assert {c.value for c in AIErrorCode} == set(SPEC["components"]["schemas"]["AIErrorCode"]["enum"])


@pytest.mark.parametrize("path", [GENERATE, ANALYZE])
def test_every_error_status_is_declared(path):
    declared = set(SPEC["paths"][path]["post"]["responses"])
    used = {str(status) for code, (status, _) in _ERROR_TABLE.items()
            if code is not AIErrorCode.UNSATISFIABLE_REQUEST or path == GENERATE}
    assert used <= declared, f"{path} lacks {sorted(used - declared)}"


def _examples():
    """Yield (id, schema_ref, example) for every request/response example in the spec."""
    for path, ops in SPEC["paths"].items():
        for method, op in ops.items():
            body = op.get("requestBody", {}).get("content", {}).get("application/json")
            if body and "example" in body:
                yield (f"{method} {path} request",
                       SPEC_URI + _pointer("paths", path, method, "requestBody", "content", "application/json", "schema"),
                       body["example"])
            for status in op["responses"]:
                resp, parts = _response(path, int(status))
                content = resp.get("content", {}).get("application/json", {})
                ref = SPEC_URI + _pointer(*parts, "content", "application/json", "schema")
                if "example" in content:
                    yield f"{method} {path} {status}", ref, content["example"]
                for name, ex in content.get("examples", {}).items():
                    yield f"{method} {path} {status} {name}", ref, ex["value"]


EXAMPLES = list(_examples())


@pytest.mark.parametrize(("ref", "example"), [(r, e) for _, r, e in EXAMPLES], ids=[i for i, _, _ in EXAMPLES])
def test_spec_examples_validate(ref, example):
    errors = [e.message for e in Draft202012Validator({"$ref": ref}, registry=REGISTRY).iter_errors(example)]
    assert errors == []


# --- live responses against the spec, one per documented status ------------------------------

class _Raises:
    def __init__(self, exc: Exception):
        self.exc = exc
        self.model_version = "contract-test"

    async def complete_json(self, request):
        raise self.exc


def test_health_matches_spec(client):
    _assert_matches_spec("/health", client.get("/health"))


@pytest.mark.parametrize(("path", "body"), [(GENERATE, GENERATE_REQUEST), (ANALYZE, ANALYZE_REQUEST)])
def test_200_matches_spec(client, path, body):
    _assert_matches_spec(path, client.post(path, headers=AUTH, json=body))


@pytest.mark.parametrize("path", [GENERATE, ANALYZE])
def test_4xx_match_spec(make_client, path):
    c = make_client(max_body_bytes=2048)
    _assert_matches_spec(path, c.post(path, json={}))  # 401
    _assert_matches_spec(path, c.post(path, headers=AUTH, json={}))  # 422
    _assert_matches_spec(path, c.post(path, headers=AUTH, content=b" " * 4096))  # 413


@pytest.mark.parametrize(
    ("llm", "status"),
    [
        (FixedLLM("not json"), 502),
        (_Raises(ProviderError(429, "rl", retry_after_s=1)), 503),
        (_Raises(TimeoutError()), 504),
        (_Raises(RuntimeError("boom")), 500),
    ],
)
@pytest.mark.parametrize(("path", "body"), [(GENERATE, GENERATE_REQUEST), (ANALYZE, ANALYZE_REQUEST)])
def test_5xx_match_spec(make_client, policy, llm, status, path, body):
    r = make_client(llm=llm, policy=policy).post(path, headers=AUTH, json=body)
    assert r.status_code == status
    _assert_matches_spec(path, r)


def test_unsatisfiable_422_matches_spec(make_client):
    refusal = json.dumps({"unsatisfiable": {"field": "tags", "reason": "These tags cannot be combined at 800."}})
    r = make_client(llm=FixedLLM(refusal)).post(GENERATE, headers=AUTH, json=GENERATE_REQUEST)
    assert r.status_code == 422 and r.json()["error"]["code"] == "UNSATISFIABLE_REQUEST"
    _assert_matches_spec(GENERATE, r)
    example = SPEC["components"]["responses"]["GenerateUnprocessable"]["content"]["application/json"]["examples"]
    assert r.json()["error"]["message"] == example["unsatisfiable"]["value"]["error"]["message"]


def test_mock_fixtures_are_the_spec_examples():
    """MOCK_AI output equals the Prism mock, so Gateway can switch between them."""
    assert MockLLMClient.model_version == SPEC["paths"][GENERATE]["post"]["responses"]["200"]["content"][
        "application/json"]["example"]["model_version"]
    for task, path in (("generate_problem", GENERATE), ("analyze_complexity", ANALYZE)):
        example = SPEC["paths"][path]["post"]["responses"]["200"]["content"]["application/json"]["example"]
        fixture = json.loads(_fixture(task))
        assert fixture == {k: v for k, v in example.items() if k in fixture}
