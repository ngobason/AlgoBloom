import json

import pytest

from app.agents.guards import hint_leaks
from app.llm_client.mock import _fixture
from tests.conftest import ANALYZE_REQUEST, AUTH, FixedLLM


def _hint(text):
    return [d.reason for d in hint_leaks({"socratic_hint": text, "guiding_questions": []})]


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        ("```cpp\nint x;\n```", "contains code (code block)"),
        ("Start with #include <algorithm>", "contains code (preprocessor directive)"),
        ("Think about std::lower_bound", "contains code (C++ library call)"),
        ("Keep a vector<int> of tails", "contains code (C++ library call)"),
        ("Try for (int j = 0; j < i; ++j)", "contains code (loop header)"),
        ("def solve(a): return 0", "contains code (function definition)"),
        ("int best(int i) { return 0", "contains code (function definition)"),
        ("Then write ans = 0; and loop", "contains code (assignment statement)"),
        ("Close it with return ans;", "contains code (statement terminator)"),
        ("How many times does i++ run?", "contains code (increment operator)"),
        ("dp[i] = max(dp[i], dp[j] + 1) is slow", "contains code (indexed assignment)"),
        ("tails[len] += 1 each time", "contains code (indexed assignment)"),
        ("Use Binary Search on the tails.", "names a solution technique (binary search)"),
        ("Could a Fenwick tree help?", "names a solution technique (fenwick)"),
        ("A segment tree answers this.", "names a solution technique (segment tree)"),
        ("Try the two-pointer idea", "names a solution technique (two pointer)"),
        ("Precompute a prefix sum", "names a solution technique (prefix sum)"),
        ("Precompute prefix sums.", "names a solution technique (prefix sum)"),
        ("Use segment trees", "names a solution technique (segment tree)"),
        ("binary-search it", "names a solution technique (binary search)"),
        ("Two-pointers would do", "names a solution technique (two pointer)"),
        ("A prefix-sum array helps", "names a solution technique (prefix sum)"),
        ("call bisect_left(a, x)", "names a solution technique (bisect left)"),
        ("Build a BIT over values", "names a solution technique (bit)"),
        ("Hãy thử tìm kiếm nhị phân", "names a solution technique (tìm kiếm nhị phân)"),
        ("Dùng mảng cộng dồn", "names a solution technique (mảng cộng dồn)"),
        ("for i in range(n): best = max(best, a[i])", "contains code (Python loop)"),
        ("while lo < hi: mid = (lo + hi) // 2", "contains code (Python loop)"),
        ("Is your map<int,int> lookup the bottleneck?", "contains code (C++ library call)"),
    ],
)
def test_leaks_are_detected(text, reason):
    assert _hint(text) == [reason]


@pytest.mark.parametrize(
    "text",
    [
        "For every i, your inner loop re-scans all earlier positions. Is that work repeated?",
        "Is O(N log N) reachable? What if a[j] < a[i]?",
        "What does j <= i imply for the comparisons you make?",
        "Among subsequences of equal length, which ending value is most useful to keep?",
        "How does runtime grow from N=1,000 to N=10,000; what does that suggest?",
        "Could the order of the kept values let you search faster?",
        "A searchable structure might help; which property would it need?",
        "Your loops compare every pair; that is N^2 / 2 checks.",
        "At N=1000; the run took 48 ms, at N = 10000; it hit the limit.",
        "Your C++ solution is fine, but the loop is quadratic.",
        "This costs O(N) for (almost) every query.",
        "It is fast while (roughly) N < 1000.",
        "What happens for (very) large N?",
        "Is the set < N in size?",
        "sum = O(N) per query; total O(NQ).",
        "At N=1e5, x = 10^10; too slow.",
        "If the values were sorted: what could you skip?",
        "A bit of extra memory per length might help.",
        "Vòng lặp trong của bạn lặp lại công việc nào?",
    ],
)
def test_socratic_prose_passes(text):
    assert _hint(text) == []


def test_fixture_hint_is_clean():
    assert hint_leaks(json.loads(_fixture("analyze_complexity"))) == []


def test_question_index_is_reported():
    details = hint_leaks({"socratic_hint": "ok hint text", "guiding_questions": ["fine?", "use lower_bound?"]})
    assert [(d.field, d.reason) for d in details] == [("guiding_questions[1]", "names a solution technique (lower bound)")]


def test_hint_and_question_leaks_are_all_reported():
    details = hint_leaks({"socratic_hint": "use a Fenwick tree", "guiding_questions": ["ok?", "for (int i=0;;)", "fine"]})
    assert [d.field for d in details] == ["socratic_hint", "guiding_questions[1]"]


def test_bottleneck_summary_is_not_guarded(make_client):
    analysis = json.loads(_fixture("analyze_complexity"))
    analysis["bottleneck_summary"] = "The loop for (int j = 0; j < i; ++j) makes it O(N^2); no binary search."
    r = make_client(llm=FixedLLM(json.dumps(analysis))).post("/internal/ai/analyze-complexity", headers=AUTH,
                                                             json=ANALYZE_REQUEST)
    assert r.status_code == 200


def test_guard_stays_linear_on_adversarial_input():
    import time

    for chunk in ("int a(", "auto x (", "for (", "a[", "x = ", "while ("):
        text = chunk * 50_000
        started = time.perf_counter()
        hint_leaks({"socratic_hint": text, "guiding_questions": [text]})
        assert time.perf_counter() - started < 1.0, chunk


def test_leaky_model_answer_is_502(make_client):
    analysis = json.loads(_fixture("analyze_complexity"))
    analysis["socratic_hint"] = "Maintain tails and use binary search to place each element."
    r = make_client(llm=FixedLLM(json.dumps(analysis))).post("/internal/ai/analyze-complexity", headers=AUTH,
                                                             json=ANALYZE_REQUEST)
    assert r.status_code == 502
    err = r.json()["error"]
    assert err["code"] == "INVALID_MODEL_OUTPUT"
    assert {"field": "socratic_hint", "reason": "names a solution technique (binary search)"} in err["details"]
