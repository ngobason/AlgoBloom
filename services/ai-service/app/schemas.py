"""JSON Schema validation against services/ai-service/schemas/*.json.

The JSON files are the single source of truth for the contract with Gateway; this module only
loads and applies them, plus the business rules that JSON Schema cannot express.
"""

import json
import os
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError

from app.errors import ErrorDetail

SCHEMA_DIR = Path(os.environ.get("AI_SCHEMA_DIR", Path(__file__).resolve().parent.parent / "schemas"))

GENERATE_REQUEST = "generate-problem.request"
GENERATE_RESPONSE = "generate-problem.response"
ANALYZE_REQUEST = "analyze-complexity.request"
ANALYZE_RESPONSE = "analyze-complexity.response"

TIER_MAX_N = (100, 1_000, 10_000, 100_000)

_MAX_DETAILS = 20
_MAX_REASON_LEN = 200
_REQUIRED_RE = re.compile(r"^'(?P<name>[^']+)' is a required property$")


@lru_cache
def load(name: str) -> dict[str, Any]:
    return json.loads((SCHEMA_DIR / f"{name}.schema.json").read_text(encoding="utf-8"))


@lru_cache
def _validator(name: str) -> Draft202012Validator:
    schema = load(name)
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


def _field_of(error: ValidationError) -> str:
    parts: list[str] = []
    for p in error.absolute_path:
        if isinstance(p, int):
            parts.append(f"[{p}]")
        else:
            parts.append(("." if parts else "") + str(p))
    path = "".join(parts)
    if error.validator == "required":
        m = _REQUIRED_RE.match(error.message)
        if m:
            return f"{path}.{m['name']}" if path else m["name"]
    return path or "body"


def _reason_of(error: ValidationError) -> str:
    if error.validator == "required":
        return "is required"
    reason = error.message
    return reason if len(reason) <= _MAX_REASON_LEN else reason[: _MAX_REASON_LEN - 3] + "..."


def validate(name: str, instance: Any) -> list[ErrorDetail]:
    """Return schema violations as ErrorDetail(field, reason); empty list means valid."""
    errors = sorted(_validator(name).iter_errors(instance), key=lambda e: list(map(str, e.absolute_path)))
    return [ErrorDetail(_field_of(e), _reason_of(e)) for e in errors[:_MAX_DETAILS]]


def generate_business_rules(problem: dict[str, Any]) -> list[ErrorDetail]:
    """Rules from openapi.yaml that the response schema cannot express."""
    tiers = problem.get("subtask_tiers", [])
    details: list[ErrorDetail] = []
    if [t.get("tier") for t in tiers] != [1, 2, 3, 4]:
        details.append(ErrorDetail("subtask_tiers", "tiers must be 1, 2, 3, 4 in order"))
    if tuple(t.get("max_n") for t in tiers) != TIER_MAX_N:
        details.append(ErrorDetail("subtask_tiers", "max_n must be 100, 1000, 10000, 100000 in tier order"))
    if sum(t.get("points", 0) for t in tiers) != 100:
        details.append(ErrorDetail("subtask_tiers", "points must sum to 100"))
    generator = problem.get("generator_code")
    if isinstance(generator, str) and "sys.argv" not in generator:
        details.append(ErrorDetail("generator_code", "must read N and seed from sys.argv"))
    return details


def preload() -> None:
    """Fail fast at startup if a schema file is missing or invalid."""
    for name in (GENERATE_REQUEST, GENERATE_RESPONSE, ANALYZE_REQUEST, ANALYZE_RESPONSE):
        _validator(name)
