"""Compare Big-O strings written in different styles.

"O(N log N)", "O(n·log₂n)", "O(n \\log n)", "Θ(log N · N)" and "O(n*log(n))" all normalise to
"nlogn". Only the notation is normalised, not the mathematics: "O(N + Q)" and "O(N)" stay
different, so each case lists every form it accepts (e.g. Q = N makes "O(N*Q)" and "O(N^2)"
equivalent). A lower bound (Ω) never matches an expected O/Θ answer.
"""

import re

_SUPER = {"⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
          "ⁿ": "n", "ᵏ": "k", "ᵐ": "m", "ˣ": "x", "⁺": "+", "⁻": "-", "⁽": "(", "⁾": ")", "·": "."}
_SUPER_RUN_RE = re.compile("[" + "".join(k for k in _SUPER if k != "·") + "]+")
_CHARS = str.maketrans({"₂": "2", "−": "-", "{": "(", "}": ")", "[": "(", "]": ")"})
_WRAPPER_RE = re.compile(r"(?<![a-z])(o|θ|theta|ω|omega)\s*\(")
_REMOVE = ("\\cdot", "\\times", "\\left", "\\right", "\\,", "\\;", "\\!", "~", "*", "·", "×", "⋅", " ", "\t", "\\",
           "big-")
_RENAMES = (
    ("√", "sqrt"), ("φ", "phi"), ("ϕ", "phi"),
    ("log_2", "log"), ("log2", "log"), ("lg", "log"), ("ln", "log"),
    ("^(1/2)", "^0.5"), ("^(3/2)", "^1.5"),
)
_LOG_CALL_POWER_RE = re.compile(r"\(?log\((\w)\)\)?\^(\d)")  # log(n)^2, (log(n))^2
_LOG_POWER_RE = re.compile(r"\(log(\w)\)\^(\d)")  # (logn)^2
_SINGLE_PAREN_RE = re.compile(r"\(([\w.]+|\w+\^[\w.]+)\)")
_POWER_RULES = (
    (re.compile(r"(?<![\w^.])(\w)\^0\.5"), r"sqrt\1"),
    (re.compile(r"(?<![\w^.])(\w)\^1\.5"), r"\1sqrt\1"),
    (re.compile(r"^(\w)\1\1$"), r"\1^3"),
    (re.compile(r"^(\w)\1$"), r"\1^2"),
)
_FACTOR_RE = re.compile(r"phi\^\w|log(?:\^\d+)?(?:log)*\w|sqrt\w|[\d.]+\^\w|[a-z]\^[\d.]+|\w")


def _wrapped(s: str) -> str:
    """Contents of every O(...)/Θ(...) joined with '+': "O(N) + O(Q)" -> "N+Q"; no wrapper: as is."""
    parts, pos = [], 0
    while m := _WRAPPER_RE.search(s, pos):
        if not parts and m.group(1) in ("ω", "omega"):
            return "omega:" + s  # a lower bound is not an answer to "what is the complexity"
        depth, start, end = 1, m.end(), len(s)
        for i in range(start, len(s)):
            depth += {"(": 1, ")": -1}.get(s[i], 0)
            if depth == 0:
                end = i
                break
        parts.append(s[start:end])
        pos = end + 1
    return "+".join(parts) if parts else s


def _factor_kind(token: str) -> int:
    if token.startswith("sqrt"):
        return 1
    if token.startswith("log"):
        return 2
    if "^" in token and not token[0].isalpha() or token.startswith("phi"):
        return 3
    return 0


def _sorted_factors(s: str) -> str:
    """Order the factors of a single product: "lognn" and "nlogn" are the same."""
    if any(c in s for c in "+-/()"):
        return s
    tokens = _FACTOR_RE.findall(s)
    if "".join(tokens) != s:
        return s
    return "".join(sorted(tokens, key=lambda t: (_factor_kind(t), t)))


def normalize(text: str) -> str:
    s = text.lower().replace("\\mathcal(o)", "o").replace("\\mathcal{o}", "o").replace("\\mathcal o", "o")
    s = s.replace("**", "^")
    s = _SUPER_RUN_RE.sub(lambda m: "^(" + "".join(_SUPER[c] for c in m.group()) + ")", s)
    s = _wrapped(s.translate(_CHARS))
    for token in _REMOVE:
        s = s.replace(token, "")
    for old, new in _RENAMES:
        s = s.replace(old, new)
    previous = None
    while previous != s:  # "log(n)" -> "logn", "sqrt((n))" -> "sqrtn", "(log n)^2" -> "log^2n"
        previous = s
        s = _LOG_CALL_POWER_RE.sub(r"log^\2\1", s)
        s = _LOG_POWER_RE.sub(r"log^\2\1", s)
        s = _SINGLE_PAREN_RE.sub(r"\1", s)
    for pattern, repl in _POWER_RULES:
        s = pattern.sub(repl, s)
    return _sorted_factors(s)


def matches(detected: str, accepted: list[str]) -> bool:
    return normalize(detected) in {normalize(a) for a in accepted}
