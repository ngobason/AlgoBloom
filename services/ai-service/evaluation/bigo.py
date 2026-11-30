"""Compare Big-O strings written in different styles.

"O(N log N)", "O(n·log₂n)", "O(n \\log n)", "Θ(log N · N)" and "O(n*log(n))" all normalise to
"nlogn". Notation is normalised (spelling, factor and term order, N·N -> N^2, constant
factors), and a term contained in another term of the same sum is dropped (Q + NQ -> NQ);
nothing else of the mathematics: "O(N + Q)" and "O(N)" stay different, so each case lists every
form it accepts (e.g. Q = N makes "O(N*Q)" and "O(N^2)" equivalent). Bounds joined by + or ×
combine, a bound labelled space is ignored, other multi-bound answers never match (manual review).
A lower bound (Ω) never matches.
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
# Parentheses around one token only: "log(n)", "(n)", "n^(1.5)"; never "(nm)", which is a product.
_SINGLE_PAREN_RE = re.compile(r"\(([a-z]|[\d.]+|[a-z]\^[\d.]+|log[a-z]|sqrt[a-z])\)")
_POWER_RULES = (
    (re.compile(r"(?<![\w^.])(\w)\^0\.5"), r"sqrt\1"),
    (re.compile(r"(?<![\w^.])(\w)\^1\.5"), r"\1sqrt\1"),
    (re.compile(r"^(\w)\1\1$"), r"\1^3"),
    (re.compile(r"^(\w)\1$"), r"\1^2"),
)
_GROUP_POWER_RE = re.compile(r"\^(?:\d+(?:\.\d+)?|[a-z])")
_FACTOR_RE = re.compile(r"phi\^\w|log(?:\^\d+)?(?:log)*\w|sqrt\w|[\d.]+\^\w|[a-z]\^[\d.]+|\w")


_PRODUCT_SEPARATORS = {"", "*", "×", "·", "⋅", "\\cdot", "\\times"}
_CLAUSE_RE = re.compile(r"[,;]|\band\b|\bwhile\b")
_SPACE_WORDS = ("space", "memory", "bộ nhớ")


def _bounds(s: str) -> list[tuple[str, str]]:
    """(separator before it, contents) of every O(...)/Θ(...)/Ω(...) in s."""
    found, pos = [], 0
    while m := _WRAPPER_RE.search(s, pos):
        depth, start, end = 1, m.end(), len(s)
        for i in range(start, len(s)):
            depth += {"(": 1, ")": -1}.get(s[i], 0)
            if depth == 0:
                end = i
                break
        found.append((s[pos:m.start()] if found else "", m.group(1), s[start:end]))
        pos = end + 1
    return found


def _wrapped(s: str) -> str:
    """The bound being claimed, as one expression; no wrapper: s as is.

    "O(N) + O(Q)" -> "(N)+(Q)", "O(N) * O(log N)" -> "(N)(log N)", "time O(N log N), space O(N)"
    -> "N log N". Several bounds joined some other way ("O(N) build, O(Q log N) queries") are
    ambiguous and returned unparsed, so they never match and go to manual review.
    """
    clauses = [c for c in _CLAUSE_RE.split(s) if _WRAPPER_RE.search(c)]
    if len(clauses) > 1:
        timed = [c for c in clauses if not any(w in c for w in _SPACE_WORDS)]
        if len(timed) != 1:
            return "unparsed:" + s
        s = timed[0]
    if "=" in s:  # "O(N*Q) = O(N^2)", "time = O(N)": the last form is the answer
        s = s.rsplit("=", 1)[1]
    bounds = _bounds(s)
    if not bounds:
        return s
    if bounds[0][1] in ("ω", "omega"):
        return "omega:" + s  # a lower bound is not an answer to "what is the complexity"
    if len(bounds) == 1:
        return bounds[0][2]
    out = f"({bounds[0][2]})"
    for sep, _, body in bounds[1:]:
        sep = sep.strip()
        if sep == "+":
            out += f"+({body})"
        elif sep in _PRODUCT_SEPARATORS:
            out += f"({body})"
        else:
            return "unparsed:" + s
    return out


def _factor_kind(token: str) -> int:
    if token.startswith("sqrt"):
        return 1
    if token.startswith("log"):
        return 2
    if "^" in token and not token[0].isalpha() or token.startswith("phi"):
        return 3
    return 0


def _split_top(s: str, sep: str) -> list[str]:
    parts, depth, start = [], 0, 0
    for i, c in enumerate(s):
        depth += {"(": 1, ")": -1}.get(c, 0)
        if c == sep and depth == 0:
            parts.append(s[start:i])
            start = i + 1
    return [*parts, s[start:]]


def _factors(term: str) -> list[str] | None:
    """Factors of one product ("nlogn" -> ["n", "logn"]); a group "(n+q)" is one factor."""
    tokens, pos = [], 0
    while pos < len(term):
        prefix = next((f for f in ("log(", "sqrt(") if term.startswith(f, pos)), "")
        if prefix:  # log(nm), sqrt(nq): one opaque factor
            pos += len(prefix) - 1
        if term[pos] == "(":
            depth, end = 0, pos
            for end in range(pos, len(term)):
                depth += {"(": 1, ")": -1}.get(term[end], 0)
                if depth == 0:
                    break
            if depth:
                return None
            inner = _canonical(term[pos + 1:end])
            pos = end + 1
            power = _GROUP_POWER_RE.match(term, pos)
            if not prefix and not power and "+" not in inner:
                sub = _factors(inner)  # (n log n) is just n·log n
                if sub is None:
                    return None
                tokens += sub
                continue
            tokens.append((prefix or "(") + inner + ")" + (power.group() if power else ""))
            if power:  # (nm)^2: the power belongs to the group
                pos = power.end()
            continue
        m = _FACTOR_RE.match(term, pos)
        if not m:
            return None
        tokens.append(m.group())
        pos = m.end()
    # constant factors do not change a bound (2n -> n); x^0.5 -> sqrt x, x^1.5 -> x sqrt x
    expanded = []
    for t in tokens:
        if re.fullmatch(r"([a-z])\^0\.5", t):
            expanded.append("sqrt" + t[0])
        elif re.fullmatch(r"([a-z])\^1\.5", t):
            expanded += [t[0], "sqrt" + t[0]]
        elif not re.fullmatch(r"[\d.]+", t) or len(tokens) == 1:
            expanded.append(t)
    tokens = expanded
    # n·n -> n^2 (single-letter factors only)
    merged = []
    for t in dict.fromkeys(tokens):
        count = tokens.count(t)
        merged += [f"{t}^{count}"] if count > 1 and len(t) == 1 and t.isalpha() else [t] * count
    return merged


def _factor_key(token: str) -> tuple[int, str]:
    return (4 if "(" in token else _factor_kind(token), token)


def _canonical(s: str) -> str:
    """Sorted factors in each term, sorted terms, and terms dominated by another term dropped:
    "q+nq" -> "nq" (N <= N*Q), "qsqrtn+n" -> "n+qsqrtn". Anything unparsed stays as it is."""
    terms = []
    for term in _split_top(s, "+"):
        term = re.sub(r"/[\d.]+$", "", term)  # n^2/2 -> n^2
        factors = _factors(term) if term and not any(c in term for c in "-/") else None
        terms.append((term, None) if factors is None else ("".join(sorted(factors, key=_factor_key)), factors))
    kept = []
    for text, factors in terms:
        dominated = factors is not None and any(
            other is not None and len(other) > len(factors) and all(other.count(f) >= factors.count(f) for f in factors)
            for _, other in terms)
        if not dominated and text not in kept:
            kept.append(text)
    return "+".join(sorted(kept))


def normalize(text: str) -> str:
    s = text.lower()
    s = s.replace("\\mathcal(o)", "o").replace("\\mathcal{o}", "o").replace("\\mathcal o", "o")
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
    return _canonical(s)


def matches(detected: str, accepted: list[str]) -> bool:
    return normalize(detected) in {normalize(a) for a in accepted}
