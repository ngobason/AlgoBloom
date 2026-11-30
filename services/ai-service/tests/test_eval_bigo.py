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
    ],
)
def test_normalize(text, expected):
    assert normalize(text) == expected


def test_matches_uses_the_accepted_list():
    assert matches("O(n^2)", ["O(N^2)", "O(N*Q)"])
    assert matches("O(N Q)", ["O(N^2)", "O(N*Q)"])
    assert not matches("O(N log N)", ["O(N^2)"])


def test_notation_only_not_mathematics():
    # Lower-order terms and different variables stay different; cases list what they accept.
    assert not matches("O(N + Q)", ["O(N)"])
    assert not matches("O(N^2 log N)", ["O(N^2)"])
    assert not matches("O(log N)", ["O(N log N)"])
