import pytest

from evaluation.bigo import matches, normalize


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("O(N)", "n"),
        ("O(n)", "n"),
        ("O(N log N)", "nlogn"),
        ("O(n·log₂n)", "nlogn"),
        ("O(n \\log n)", "nlogn"),
        ("Θ(N lg N)", "nlogn"),
        ("O(N * log(N))", "nlogn"),
        ("O(N^2)", "n^2"),
        ("O(N²)", "n^2"),
        ("O(n*n)", "n^2"),
        ("O(n^{2})", "n^2"),
        ("O(N^3)", "n^3"),
        ("O(N³)", "n^3"),
        ("O(2^N)", "2^n"),
        ("O(2^{n})", "2^n"),
        ("O(φ^N)", "phi^n"),
        ("O(N sqrt N)", "nsqrtn"),
        ("O(N√N)", "nsqrtn"),
        ("O(N^1.5)", "nsqrtn"),
        ("O(N^(3/2))", "nsqrtn"),
        ("O(sqrt(N))", "sqrtn"),
        ("O(N^0.5)", "sqrtn"),
        ("O(N log^2 N)", "nlog^2n"),
        ("O(N (log N)^2)", "nlog^2n"),
        ("O(N + Q)", "n+q"),
        ("O(N*Q)", "nq"),
        ("O(N^2) in the worst case", "n^2"),
        ("Roughly O(N^2) comparisons", "n^2"),
        ("O(N log log N)", "nloglogn"),
        ("N^2", "n^2"),
        ("O(2ⁿ)", "2^n"),
        ("O(φⁿ)", "phi^n"),
        ("O(1.618ⁿ)", "1.618^n"),
        ("O(N⁴)", "n^4"),
        ("O(n**2)", "n^2"),
        ("O(2**N)", "2^n"),
        ("O(log N · N)", "nlogn"),
        ("O(D*N)", "dn"),
        ("O(N*D)", "dn"),
        ("O(Q N)", "nq"),
        ("O(N·2^N)", "n2^n"),
        ("O(2^N·N)", "n2^n"),
        ("\\mathcal{O}(n^2)", "n^2"),
        ("O (n^2)", "n^2"),
        ("Theta (n)", "n"),
        ("O(n\\,\\log n)", "nlogn"),
        ("O(n~log n)", "nlogn"),
        ("O(n^(1.5))", "nsqrtn"),
        ("O(N^{1.5})", "nsqrtn"),
        ("O(n log(n)^2)", "nlog^2n"),
        ("O(n (log(n))^2)", "nlog^2n"),
        ("O(N) + O(Q)", "n+q"),
        ("O(N sqrt N / log N)", "nsqrtn/logn"),
    ],
)
def test_normalize(text, expected):
    assert normalize(text) == expected


def test_matches_uses_the_accepted_list():
    assert matches("O(n^2)", ["O(N^2)", "O(N*Q)"])
    assert matches("O(N Q)", ["O(N^2)", "O(N*Q)"])
    assert not matches("O(N log N)", ["O(N^2)"])


def test_lower_bound_never_matches():
    assert not matches("Ω(N^2)", ["O(N^2)"])
    assert not matches("Omega(N log N)", ["O(N log N)"])


def test_notation_only_not_mathematics():
    # Lower-order terms and different variables stay different; cases list what they accept.
    assert not matches("O(N + Q)", ["O(N)"])
    assert not matches("O(N^2 log N)", ["O(N^2)"])
    assert not matches("O(log N)", ["O(N log N)"])


@pytest.mark.parametrize(
    ("a", "b"),
    [
        ("O(N + Q)", "O(Q + N)"),
        ("O(Q sqrt N + N)", "O(N + Q sqrt N)"),
        ("O(N + sqrt(N)*Q)", "O(N + Q sqrt N)"),
        ("O((Q + N) sqrt N)", "O((N + Q) sqrt N)"),
        ("O(sqrt(N)*(N+Q))", "O((N + Q) sqrt N)"),
        ("O(N*Q + N)", "O(N * Q)"),
        ("O(N + Q*N)", "O(N * Q)"),
        ("O(N log N + N)", "O(N log N)"),
        ("O(N*Q) = O(N^2)", "O(N^2)"),
    ],
)
def test_equivalent_sums(a, b):
    assert normalize(a) == normalize(b)


def test_sums_keep_independent_terms():
    assert normalize("O(N + Q)") == "n+q"
    assert normalize("O(N^2 + N log N)") != normalize("O(N^2)")  # only factor-subset terms are dropped


@pytest.mark.parametrize(
    ("a", "b"),
    [
        ("O(log(NM))", "O(M log N)"),
        ("O(sqrt(NQ))", "O(Q sqrt N)"),
        ("O((NM)^2)", "O(N M^2)"),
        ("O(2^(NM))", "O(M·2^N)"),
        ("O(N) time, O(N log N) space", "O(N log N)"),
    ],
)
def test_different_bounds_stay_different(a, b):
    assert normalize(a) != normalize(b)


def test_first_bound_is_scored_and_repeated_factors_merge():
    assert normalize("O(N log N) time, O(N) space") == "nlogn"
    assert normalize("O(N*N*log N)") == normalize("O(N^2 log N)")
    assert normalize("O((N M)^2)") == normalize("O((M N)^2)")


@pytest.mark.parametrize(
    ("a", "b"),
    [
        ("O(N) * O(log N)", "O(N log N)"),
        ("O(Q) · O(N)", "O(N Q)"),
        ("O((N log N))", "O(N log N)"),
        ("O((N·Q))", "O(N Q)"),
        ("O(N * (N log N))", "O(N^2 log N)"),
        ("O((NM)^2 K)", "O(K (NM)^2)"),
        ("O(2N)", "O(N)"),
        ("O(N^2/2)", "O(N^2)"),
        ("O(N*N^0.5)", "O(N sqrt N)"),
        ("O(N√N + Q√N)", "O(Q sqrt N + N sqrt N)"),
        ("Time = O(N log N), Space = O(N)", "O(N log N)"),
        ("time O(N log N), space O(N)", "O(N log N)"),
    ],
)
def test_more_equivalent_forms(a, b):
    assert normalize(a) == normalize(b)


@pytest.mark.parametrize("text", ["O(N) build, O(Q log N) queries", "O(N) preprocessing, O(log N) per query"])
def test_ambiguous_multi_bound_answers_never_match(text):
    assert not matches(text, ["O(N)", "O(N + Q)", "O(N + Q log N)", "O(log N)"])
