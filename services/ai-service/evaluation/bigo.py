"""Compare Big-O strings written in different styles.

"O(N log N)", "O(n·log₂n)", "O(n \\log n)" and "Θ(N lg N)" all normalise to "nlogn". Only the
notation is normalised, not the mathematics: "O(N + Q)" and "O(N)" stay different, so each case
lists every form it accepts (e.g. Q = N makes "O(N*Q)" and "O(N^2)" equivalent).
"""

import re

_WRAPPER_RE = re.compile(r"(?<![a-z])(?:o|θ|ω|theta|omega)\(")
_SUPERSCRIPTS = str.maketrans({"²": "^2", "³": "^3", "₂": "2", "−": "-", "{": "(", "}": ")", "[": "(", "]": ")"})
_REMOVE = ("\\cdot", "\\times", "\\left", "\\right", "*", "·", "×", "⋅", " ", "\t", "\\", "big-")
_RENAMES = (
    ("√", "sqrt"), ("φ", "phi"), ("ϕ", "phi"),
    ("log_2", "log"), ("log2", "log"), ("lg", "log"), ("ln", "log"),
    ("^(1/2)", "^0.5"), ("^(3/2)", "^1.5"),
)
_SINGLE_PAREN_RE = re.compile(r"\((\w+|\w+\^\w+)\)")
_POWER_RULES = (
    (re.compile(r"(?<![\w^.])(\w)\^0\.5"), r"sqrt\1"),
    (re.compile(r"(?<![\w^.])(\w)\^1\.5"), r"\1sqrt\1"),
    (re.compile(r"^(\w)\1\1$"), r"\1^3"),
    (re.compile(r"^(\w)\1$"), r"\1^2"),
)
_LOG_POWER_RE = re.compile(r"\(log(\w)\)\^(\d)")


def _inside_wrapper(s: str) -> str:
    """Text inside the first O(...)/Θ(...), so "O(N^2) worst case" becomes "N^2"."""
    m = _WRAPPER_RE.search(s)
    if not m:
        return s
    depth, start = 1, m.end()
    for i in range(start, len(s)):
        depth += {"(": 1, ")": -1}.get(s[i], 0)
        if depth == 0:
            return s[start:i]
    return s[start:]


def normalize(text: str) -> str:
    s = _inside_wrapper(text.lower().translate(_SUPERSCRIPTS))
    for token in _REMOVE:
        s = s.replace(token, "")
    for old, new in _RENAMES:
        s = s.replace(old, new)
    s = _LOG_POWER_RE.sub(r"log^\2\1", s)  # "(log n)^2" -> "log^2n", before parentheses go
    previous = None
    while previous != s:  # "log(n)" -> "logn", "sqrt((n))" -> "sqrtn"
        previous, s = s, _SINGLE_PAREN_RE.sub(r"\1", s)
    for pattern, repl in _POWER_RULES:
        s = pattern.sub(repl, s)
    return s


def matches(detected: str, accepted: list[str]) -> bool:
    return normalize(detected) in {normalize(a) for a in accepted}
