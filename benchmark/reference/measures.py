"""Independent descriptive references to the equations in Methods.

Inputs are complete token sequences, not outputs of the functions being tested.
For an absent term or a denominator of zero return None, not a numerical zero.
"""
from collections import Counter
from itertools import combinations, product
from math import comb, log2, fsum
from typing import Sequence

from scipy.stats import binom

Text = Sequence[str]


def frequency(texts: Sequence[Text]) -> Counter[str]:
    return Counter(word for text in texts for word in text)


def text_range(texts: Sequence[Text]) -> Counter[str]:
    return Counter(word for text in texts for word in set(text))


def dp(counts: Sequence[int], sizes: Sequence[int]) -> float | None:
    """Gries (2008), half the L1 distance between two discrete distributions."""
    total, size = sum(counts), sum(sizes)
    if not total or not size:
        return None
    return fsum(abs(c / total - n / size)
                for c, n in zip(counts, sizes, strict=True)) / 2


def dp_minimum(total: int, sizes: Sequence[int]) -> float | None:
    """Exact discrete allocation: largest fractional remainders after flooring."""
    if not total or not sum(sizes):
        return None
    size = sum(sizes)
    floors, remainders = zip(*(divmod(total * n, size) for n in sizes))
    allocation = list(floors)
    for i in sorted(range(len(sizes)), key=lambda i: -remainders[i])[:total - sum(floors)]:
        allocation[i] += 1
    return dp(allocation, sizes)


def dp_expected(total: int, sizes: Sequence[int]) -> float | None:
    """Binomial placement reference, using the truncated first moment identity.

    E|X-np| = 2np(1-p) P(Bin(n-1,p)=floor(np)). Handles p=0 and p=1.
    """
    if not total or not sum(sizes):
        return None
    probabilities = [n / sum(sizes) for n in sizes]
    return fsum(p * (1-p) * binom.pmf(int(total * p), total - 1, p)
                for p in probabilities)


def gini(sizes: Sequence[int]) -> float | None:
    if not sum(sizes):
        return None
    # Pairwise definition, independent of the sorted-rank implementation.
    return fsum(abs(x - y) for x in sizes for y in sizes) / (2 * len(sizes) * sum(sizes))


def ttr(text: Text) -> float | None:
    return len(set(text)) / len(text) if text else None


def mattr(text: Text, window: int = 100) -> float | None:
    if window <= 0:
        raise ValueError("window must be positive")
    if len(text) < window:
        return None
    return fsum(len(set(text[i:i + window])) / window
                for i in range(len(text) - window + 1)) / (len(text) - window + 1)


def mtld_direction(text: Text, threshold: float = .72) -> float | None:
    factors = 0.0
    start = 0
    for end in range(1, len(text) + 1):
        if len(set(text[start:end])) / (end - start) <= threshold:
            factors += 1
            start = end
    if start < len(text):
        factors += (1 - len(set(text[start:])) / (len(text) - start)) / (1 - threshold)
    return len(text) / factors if factors else None


def mtld(text: Text) -> float | None:
    forward, backward = mtld_direction(text), mtld_direction(text[::-1])
    return (forward + backward) / 2 if forward is not None and backward is not None else None


def spectrum(texts: Sequence[Text]) -> Counter[int]:
    return Counter(frequency(texts).values())


def ranked_frequencies(texts: Sequence[Text]) -> list[int]:
    return sorted(frequency(texts).values(), reverse=True)


def growth(texts: Sequence[Text], k: int) -> float:
    """Colwell, Mao & Chang (2004), incidence-based rarefaction."""
    n = len(texts)
    if not 0 <= k <= n:
        raise ValueError("invalid sample size")
    return fsum(1 - (comb(n - count, k) / comb(n, k) if k <= n - count else 0)
                for count in text_range(texts).values())


def entropy(texts: Sequence[Text]) -> float | None:
    counts = frequency(texts)
    n = sum(counts.values())
    return -fsum((c / n) * log2(c / n) for c in counts.values()) if n else None


def relative_rate(count: int, exposure: int, base: int = 1_000_000) -> float | None:
    return count * base / exposure if exposure else None


def sequences(texts: Sequence[Text], length: int) -> Counter[tuple[str, ...]]:
    return Counter(tuple(t[i:i + length]) for t in texts
                   for i in range(len(t) - length + 1))


def window_counts(texts: Sequence[Text], query: Text, left: int, right: int):
    """Enumerate unique, non-query-occurrence token positions, including repeats nearby.

    A query type that recurs outside the matched span remains eligible.
    """
    inside, outside = Counter(), Counter()
    for text in texts:
        matches = [i for i in range(len(text) - len(query) + 1)
                   if list(text[i:i + len(query)]) == list(query)]
        nodes = {position for i in matches for position in range(i, i + len(query))}
        windows = {position for i in matches
                   for position in range(max(0, i-left), min(len(text), i+len(query)+right))}
        inside.update(text[i] for i in windows - nodes)
        outside.update(text[i] for i in range(len(text)) if i not in windows)
    return inside, outside


def collocation_scores(c: int, w: int, f: int, n: int) -> dict[str, float | None]:
    from math import log, sqrt
    if not (0 < w <= n and 0 <= c <= w and c <= f <= n and f-c <= n-w):
        raise ValueError("invalid contingency table")
    expected = w*f/n
    observed = [c, w-c, f-c, n-w-f+c]
    expectations = [expected, w-expected, f-expected, n-w-f+expected]
    g2 = 2 * fsum(o*log(o/e) for o,e in zip(observed, expectations, strict=True) if o)
    return {
        "expected": expected, "g2": g2,
        "log_ratio": log2((c/w)/((f-c)/(n-w))) if c and f>c and n>w else None,
        "mi": log2(c/expected) if c and expected else None,
        "mi3": log2(c**3/expected) if c and expected else None,
        "z": (c-expected)/sqrt(expected) if expected else None,
        "t": (c-expected)/sqrt(c) if c else None,
    }


def association(count: int, first: int, second: int, positions: int):
    expected = first*second/positions
    return {"mi": log2(count/expected), "logdice": 14 + log2(2*count/(first+second))}


def brute_dp_minimum(total: int, sizes: Sequence[int]):
    return min(dp(c, sizes) for c in product(range(total+1), repeat=len(sizes))
               if sum(c) == total)


def brute_growth(texts: Sequence[Text], k: int) -> float:
    samples = list(combinations(texts, k))
    return fsum(len({w for t in sample for w in t}) for sample in samples)/len(samples)
