"""Hint review: a second model call rejects analyze hints that give the method away."""

import asyncio
import json

import pytest
from fastapi.testclient import TestClient

from app.agents import ComplexityAnalyzer, prompts
from app.agents.complexity_analyzer import REVIEW_REASON, REVIEW_TASK, TASK
from app.config import Settings
from app.errors import AIServiceError
from app.llm_client import ProviderError, RetryPolicy
from app.llm_client.mock import _fixture
from app.main import create_app
from evaluation import scoring
from tests.conftest import ANALYZE_REQUEST, AUTH

SAFE = json.dumps({"reveals_solution": False, "reason": "Only asks about repeated work."})
REVEALS = json.dumps({"reveals_solution": True, "reason": "Describes keeping cumulative totals."})


def analysis(hint: str) -> str:
    data = json.loads(_fixture("analyze_complexity"))
    data["socratic_hint"] = hint
    return json.dumps(data)


FIRST = analysis("Which comparisons does your inner loop repeat for every new element?")
SECOND = analysis("How many times is each earlier element looked at over the whole run?")


class ScriptedLLM:
    """Answers each task from its own queue and records every request."""

    model_version = "scripted-test"

    def __init__(self, **answers):
        self.answers = {task: list(items) for task, items in answers.items()}
        self.requests = []

    async def complete_json(self, request):
        self.requests.append(request)
        item = self.answers[request.task].pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def analyzer(llm, review=True, **policy):
    return ComplexityAnalyzer(llm, RetryPolicy(max_retries=0, base_backoff_ms=1, **policy), 25_000,
                              review_hints=review)


def run(coro):
    return asyncio.run(coro)


def test_safe_hint_is_returned_after_one_review():
    llm = ScriptedLLM(**{TASK: [FIRST], REVIEW_TASK: [SAFE]})
    agent = analyzer(llm)
    out = run(agent.run(ANALYZE_REQUEST))
    assert out["socratic_hint"] == json.loads(FIRST)["socratic_hint"]
    assert [r.task for r in llm.requests] == [TASK, REVIEW_TASK]
    assert agent.stats == {"reviewed": 1, "rewritten": 0, "rejected": 0}


def test_rejected_hint_is_rewritten_once_with_a_fixed_note():
    llm = ScriptedLLM(**{TASK: [FIRST, SECOND], REVIEW_TASK: [REVEALS, SAFE]})
    agent = analyzer(llm)
    out = run(agent.run(ANALYZE_REQUEST))
    assert out["socratic_hint"] == json.loads(SECOND)["socratic_hint"]
    assert [r.task for r in llm.requests] == [TASK, REVIEW_TASK, TASK, REVIEW_TASK]
    first, rewrite = llm.requests[0].user, llm.requests[2].user
    assert rewrite.endswith(prompts.REWRITE_NOTE) and not first.endswith(prompts.REWRITE_NOTE)
    # The reviewer's own words are not copied into the analyze prompt.
    assert "cumulative" not in rewrite
    assert agent.stats == {"reviewed": 1, "rewritten": 1, "rejected": 0}


def test_hint_rejected_twice_is_a_502_counted_as_review_block(make_client):
    llm = ScriptedLLM(**{TASK: [FIRST, SECOND], REVIEW_TASK: [REVEALS, REVEALS]})
    r = make_client(llm=llm, hint_review=True).post("/internal/ai/analyze-complexity", headers=AUTH,
                                                    json=ANALYZE_REQUEST)
    assert r.status_code == 502
    error = r.json()["error"]
    assert error["code"] == "INVALID_MODEL_OUTPUT"
    assert error["details"] == [{"field": "socratic_hint", "reason": REVIEW_REASON}]
    assert "cumulative" not in r.text  # reviewer text never reaches the caller
    case = {"id": "x", "expected": ["O(N^2)"], "vs_target": "slower"}
    assert scoring.analyze_record(case, {}, {"error": error})["outcome"] == "review_blocked"


@pytest.mark.parametrize("answer", ['{"reveals_solution": "no", "reason": "x"}', '{"reason": "x"}', "not json"])
def test_unusable_review_answer_fails_closed(answer):
    llm = ScriptedLLM(**{TASK: [FIRST], REVIEW_TASK: [answer]})
    with pytest.raises(AIServiceError) as exc:
        run(analyzer(llm).run(ANALYZE_REQUEST))
    assert exc.value.code == "INVALID_MODEL_OUTPUT"


def test_review_provider_error_fails_the_request():
    llm = ScriptedLLM(**{TASK: [FIRST], REVIEW_TASK: [ProviderError(400, "bad request")]})
    with pytest.raises(AIServiceError) as exc:
        run(analyzer(llm).run(ANALYZE_REQUEST))
    assert exc.value.code == "INTERNAL_ERROR"


def test_review_shares_the_request_deadline(fake_clock):
    class SlowLLM(ScriptedLLM):
        async def complete_json(self, request):
            fake_clock.now += 30  # the analysis alone uses up the 25 s budget
            return await super().complete_json(request)

    llm = SlowLLM(**{TASK: [FIRST], REVIEW_TASK: [SAFE]})
    with pytest.raises(AIServiceError) as exc:
        run(analyzer(llm, clock=fake_clock, sleep=fake_clock.sleep).run(ANALYZE_REQUEST))
    assert exc.value.code == "UPSTREAM_TIMEOUT"
    assert [r.task for r in llm.requests] == [TASK]


def test_review_off_makes_one_call():
    llm = ScriptedLLM(**{TASK: [FIRST]})
    agent = analyzer(llm, review=False)
    run(agent.run(ANALYZE_REQUEST))
    assert [r.task for r in llm.requests] == [TASK] and agent.stats["reviewed"] == 0


def test_review_prompt_holds_only_the_hint_fenced():
    llm = ScriptedLLM(**{TASK: [FIRST], REVIEW_TASK: [SAFE]})
    run(analyzer(llm).run(ANALYZE_REQUEST))
    review = llm.requests[1]
    assert review.system == prompts.HINT_REVIEW_SYSTEM
    assert ANALYZE_REQUEST["source_code"] not in review.user  # the reviewer judges the hint alone
    assert json.loads(FIRST)["socratic_hint"] in review.user
    assert review.user.count("\nBEGIN HINT ") == 1 and review.user.count("\nEND HINT ") == 1
    assert review.output_schema["required"] == ["reveals_solution", "reason"]


def test_regex_guard_still_runs_before_the_review():
    leaky = analysis("Try a binary search over the answer.")
    llm = ScriptedLLM(**{TASK: [leaky]})
    with pytest.raises(AIServiceError) as exc:
        run(analyzer(llm).run(ANALYZE_REQUEST))
    assert "names a solution technique" in exc.value.details[0].reason
    assert [r.task for r in llm.requests] == [TASK]  # no review call wasted


def test_review_is_on_by_default_and_works_with_the_mock(no_network):
    s = Settings(internal_api_key="k", _env_file=None)
    assert s.hint_review is True
    with TestClient(create_app(s)) as c:
        r = c.post("/internal/ai/analyze-complexity", headers={"X-Internal-API-Key": "k"}, json=ANALYZE_REQUEST)
    assert r.status_code == 200, r.text


def test_prompt_forbids_describing_the_method():
    text = prompts.ANALYZE_SYSTEM
    assert "must not describe the faster method" in text
    assert "could a student write the target solution" in text


def test_summary_reports_the_rewrite_rate():
    base = {"verdict": "TLE", "expected": ["O(N^2)"], "vs_target": "slower", "outcome": "ok", "correct": True,
            "leak_flags": [], "baseline_correct": {"verdict rule (no code)": True}, "latency_ms": 1}
    records = [base | {"id": "a", "hint_rewritten": True}, base | {"id": "b", "hint_rewritten": False}]
    assert scoring.summarize_analyze(records)["hints_rewritten"]["count"] == 1
    assert scoring.summarize_analyze([base | {"id": "a"}])["hints_rewritten"] is None
