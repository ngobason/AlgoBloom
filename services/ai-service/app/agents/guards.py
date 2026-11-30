"""Deterministic checks the JSON Schema cannot express.

Socratic hint guard: socratic_hint and guiding_questions must not hand over the solution, i.e.
contain code (including code quoted from the student's submission) or name a standard technique
outright. The prompt is the primary control; this guard is a backstop that makes a model which
ignores the prompt fail loudly (502 INVALID_MODEL_OUTPUT) instead of spoiling the exercise.
bottleneck_summary describes the student's own code and is not checked.

Patterns are tuned against Big-O prose ("O(N log N)", "N=10,000;", "a[j] < a[i]", "C++"):
false positives cost a failed request, false negatives cost a spoiled exercise. Every repetition
is bounded so long model output stays linear. Callers run the guard only after the response
schema (which caps field lengths) has passed.
"""

import re
from typing import Any

from app.errors import ErrorDetail

_CODE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("code block", re.compile(r"```")),
    ("preprocessor directive", re.compile(r"#\s*include\b")),
    ("C++ library call",
     re.compile(r"\bstd::|\b(?:vector|map|set|multiset|unordered_map|unordered_set|priority_queue|deque|pair)<\w")),
    ("loop header",
     re.compile(r"\bfor\s*\(\s*(?:int|auto|long|size_t|char)\b|\bfor\s*\([^)\n]{0,80};|\bwhile\s*\([^)\n]{0,80}[<>=!]")),
    ("Python loop", re.compile(r"\bin\s+range\s*\(|\b(?:for|while|if)\b[^:\n]{1,60}:\s*[a-z_]\w{0,30}\s*[+\-*/]?=(?!=)")),
    ("function definition",
     re.compile(r"\bdef\s+\w{1,40}\s*\(|\b(?:int|void|long|auto|bool)\s+\w{1,40}\s*\([^)\n]{0,200}\)\s*\{")),
    ("statement terminator", re.compile(r";\s*(?:$|\n|\})")),
    # lower-case identifier, no comma and no Big-O/power on the right: "ans = 0;" but not
    # "N=10,000; ...", "sum = O(N) per query;" or "x = 10^10;"
    ("assignment statement",
     re.compile(r"\b[a-z_]\w{0,30}\s*[+\-*/]?=\s*(?![^;\n]{0,40}(?:O\(|\^))[^=;,\n]{1,40};")),
    # lower-case identifier only, so the language name "C++" is not code
    ("increment operator", re.compile(r"(?<![A-Za-z])[a-z_]\w{0,30}(?:\+\+|--)(?![\w-])|(?:\+\+|--)[a-z_]")),
    ("indexed assignment", re.compile(r"\w\[[^\]\n]{0,20}\]\s*[+\-*/]?=(?!=)")),
]

# Separators inside a term match space, hyphen or underscore; an optional plural is allowed.
_TECHNIQUES = [
    "binary search", "patience sorting", "ternary search",
    "segment tree", "fenwick", "binary indexed tree", "sparse table", "sqrt decomposition",
    "two pointer", "sliding window", "prefix sum", "difference array", "monotonic stack", "monotonic queue",
    "union find", "disjoint set", "dijkstra", "bellman ford", "floyd warshall",
    "kruskal", "topological sort", "kmp", "z function", "suffix array", "trie", "convex hull trick",
    "bitmask dp", "meet in the middle", "priority queue", "mo's algorithm",
    # Vietnamese names used by the target students
    "tìm kiếm nhị phân", "chặt nhị phân", "cây phân đoạn", "cây chỉ số nhị phân", "mảng cộng dồn",
    "tổng tiền tố", "hai con trỏ", "cửa sổ trượt",
]
_SEP = r"[\s_-]+"
_TECHNIQUE_RE = re.compile(
    r"(?<![\w-])(?P<term>"
    + "|".join(_SEP.join(re.escape(w) for w in t.split()) for t in _TECHNIQUES)
    + r"|lower_bound|upper_bound|bisect\w{0,10})(?:e?s)?(?![\w-])",
    re.IGNORECASE,
)
# Acronyms only in capitals ("bit" and "dsu" are ordinary words or typos).
_ACRONYM_RE = re.compile(r"(?<![\w-])(?P<term>BIT|DSU|LIS)(?![\w-])")


def _normalise(term: str) -> str:
    return " ".join(term.lower().replace("_", " ").replace("-", " ").split())


def _leaks(text: str) -> str | None:
    for label, pattern in _CODE_PATTERNS:
        if pattern.search(text):
            return f"contains code ({label})"
    m = _TECHNIQUE_RE.search(text) or _ACRONYM_RE.search(text)
    if m:
        return f"names a solution technique ({_normalise(m.group('term'))})"
    return None


def hint_leaks(analysis: dict[str, Any]) -> list[ErrorDetail]:
    details: list[ErrorDetail] = []
    hint = analysis.get("socratic_hint")
    if isinstance(hint, str) and (reason := _leaks(hint)):
        details.append(ErrorDetail("socratic_hint", reason))
    questions = analysis.get("guiding_questions")
    for i, q in enumerate(questions if isinstance(questions, list) else []):
        if isinstance(q, str) and (reason := _leaks(q)):
            details.append(ErrorDetail(f"guiding_questions[{i}]", reason))
    return details
