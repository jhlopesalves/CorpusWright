"""Render the Methods figures and values from a core measurement file.

Run python website/render-methods.py target/methods.json after collect-methods.py.
The scripts use the dependencies pinned in benchmark/pyproject.toml.
"""

import argparse
import json
import math
import re
import sys
from collections import Counter, defaultdict
from itertools import accumulate
from pathlib import Path
from statistics import median

import numpy as np
from PIL import Image, ImageChops, ImageDraw
from scipy.stats import chi2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "benchmark"))
from reference.measures import dp_expected, dp_minimum, mattr, mtld

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("measurements", type=Path)
args = parser.parse_args()
site = ROOT / "website"
v = json.loads((site / "values.json").read_text())
old = v["numbers"]
d = json.loads(args.measurements.read_text())
ov = d["overview"]
spec = ov["lexicalSpectrum"]
rf = ov["rankFrequency"]
gr = ov["vocabularyGrowth"]
ec = ov["frequencyConcentration"]
dis = ov["dispersion"]
full = d["full"]
D = len(full)
N = sum(len(t) for _, t in full)
counts = Counter(w for _, t in full for w in t)
V = len(counts)
lens = [len(t) for _, t in full]
freq_counts = Counter(counts.values())
ranked = sorted(counts.items(), key=lambda x: (-x[1], x[0]))
positions = defaultdict(list)
for i, (_, t) in enumerate(full):
    for w, f in Counter(t).items():
        positions[w].append((i, f))


def dispersion(w):
    f = counts[w]
    p = positions[w]
    return 0.5 * (
        sum(abs(c / f - lens[i] / N) for i, c in p) + 1 - sum(lens[i] for i, c in p) / N
    )


def fmt(x, decimal=0):
    return f"{x:,.{decimal}f}"


number = {}


def setv(k, x, dec=0):
    number[k] = fmt(x, dec)


for k, x in [
    ("D", D),
    ("N", N),
    ("V", V),
    ("D-10", D - 10),
    ("pf", counts["original"]),
    ("pa", len(positions["original"])),
    ("pb", len(positions["transmission"])),
    ("pda", dispersion("original")),
    ("pdb", dispersion("transmission")),
    ("prnd", dp_expected(counts["original"], lens)),
    ("low10", dp_minimum(10, lens)),
    ("low100", dp_minimum(100, lens)),
    ("low1000", dp_minimum(1000, lens)),
    ("mdp", dis["medianDp"]),
    ("mrnd", dis["medianRandomDp"]),
    ("medf", median([f for f in counts.values() if f >= 10])),
    ("deff", ov["balance"]["effectiveDocuments"]),
    ("gini", ov["balance"]["gini"]),
    ("cv", np.std(lens) / np.mean(lens)),
]:
    setv(
        k,
        x,
        2
        if k
        in ["pda", "pdb", "prnd", "low10", "low100", "low1000", "mdp", "mrnd", "gini", "cv"]
        else 0,
    )
# Collocations are from the public command, with its own ordering and defaults.
v["collocates"] = {
    m: [[r["surface"], r["o11"]] for r in x["associationRows"][:6]]
    for m, x in d["collocates"].items()
}
mi_words = [x[0] for x in v["collocates"]["mi"][:5]]
setv("mi5", sum(x[1] for x in v["collocates"]["mi"][:5]))
setv(
    "mi5r",
    sum(r["o11"] for r in d["meetingsCollocates"]["rows"] if r["surface"] in mi_words),
)
setv(
    "wrow",
    sum(
        min(5, i) + min(5, len(t) - i - 1)
        for _, t in full
        for i, w in enumerate(t)
        if w == "the"
    ),
)
setv("wthe", d["theCollocates"]["r1"])
# The corpus is already tokenised by the production core. These prefix curves and the
# independent exact reference formulae retain the method of the original figures.
kipps = next(t for n, t in full if n.endswith("/39162.txt"))
bn = len(kipps)
for k, x, dec in [
    ("bn", bn, 0),
    ("bm1", mattr(kipps[:1000]), 2),
    ("bm2", mattr(kipps), 2),
    ("bt1", len(set(kipps[:1000])) / 1000, 2),
    ("bt2", len(set(kipps)) / bn, 2),
    ("bmtld", mtld(kipps), 1),
    ("hap", spec["hapaxCount"], 0),
    ("haps", spec["hapaxShare"] * 100, 1),
    ("hn", spec["hapaxCount"] / N, 4),
    ("r10", ranked[9][1], 0),
    ("r100", ranked[99][1], 0),
    ("zend", rf["fittedRankEnd"], 0),
    (
        "zshare",
        sum(n for f, n in freq_counts.items() if 2 <= f <= 9)
        / (rf["fittedRankEnd"] - rf["fittedRankStart"] + 1)
        * 100,
        0,
    ),
    ("zs", rf["zipfExponent"], 2),
    ("z4p", rf["zipfCoefficient"] * 4 ** (-rf["zipfExponent"]), 0),
    ("z4o", ranked[3][1], 0),
    ("zr", rf["rSquared"], 2),
    ("gk", gr["heapsK"], 2),
    ("gb", gr["heapsBeta"], 3),
    ("gr", gr["rSquared"], 3),
    ("gend", gr["heapsK"] * N ** gr["heapsBeta"], 0),
    ("H", ec["shannonEntropyBits"], 2),
    ("H2", ec["effectiveVocabularyEntropy"], 0),
    ("HJ", ec["evennessJ"], 2),
]:
    setv(k, x, dec)
setv(
    "zs1",
    -np.polyfit(np.log(np.arange(4, 1001)), np.log([x[1] for x in ranked[3:1000]]), 1)[
        0
    ],
    2,
)
# Exact incidence expectation, not interpolation of the bounded display points.
incidence = Counter(len(x) for x in positions.values())
for k in (1, 10, 100):
    setv(
        f"g{k}",
        math.fsum(
            n * (1 - math.comb(D - r, k) / math.comb(D, k) if D - r >= k else 1)
            for r, n in incidence.items()
        ),
    )
ng = {q["text"]: q for p in (d["ngram"], d["ngram2"]) for q in p["queries"]}
for k, w in [
    ("left", "left"),
    ("sof", "sort of"),
    ("kof", "kind of"),
    ("seq1", "my hon friend"),
    ("seq2", "secretary of state"),
    ("seq3", "the secretary of"),
    ("seq4", "the secretary of state"),
]:
    setv(k, ng[w]["stats"]["count"])
ratio = ng["kind of"]["ratioToFirst"]
setv("ksr", 1 / ratio["ratio"], 2)
setv("ksia", 1 / ratio["high"], 2)
setv("ksib", 1 / ratio["low"], 2)
st = ng["sort of"]["stats"]
setv("sofl", st["lowPerMillion"] * N / 1e6)
setv("sofh", st["highPerMillion"] * N / 1e6)
per_text = d["profiles"]["sort of"]["documentCounts"]
setv("sofn", D - len(per_text))
setv("sofx", max(per_text))
meet = next(g for g in d["groups"] if g["name"] == "meetings")
setv("mtok", meet["tokenCount"])
setv("mshare", meet["tokenCount"] / N * 100, 1)
setv("sofe", ng["sort of"]["stats"]["count"] * meet["tokenCount"] / N)
meet_row = next(r for r in d["ngram"]["rows"] if r["name"].lower() == "meetings")
setv("sofm", meet_row["queries"][0]["count"])
afr = [(c, i) for i, c in positions["afraid"]]
a, ai = max(afr, key=lambda x: x[0] / lens[x[1]])
b, bi = max(afr)
spell = {3: "three", 7: "seven"}
number["afk"] = spell.get(a, str(a))
number["amk"] = spell.get(b, str(b))
setv("aft", lens[ai])
setv("amt", lens[bi])
setv("afr", a / lens[ai] * 1e4, 1)
setv("amr", b / lens[bi] * 1e4, 1)
for word in ["look", "at", "after", "for"]:
    setv("f" + word, counts[word])
ks = d["keyness"]
rows = {r["word"]: r for r in ks["rows"]}
for k, x in [
    ("kwa", ks["a"]["tokens"]),
    ("kwb", ks["b"]["tokens"]),
    ("kwk", ks["keyWords"]),
    ("kwn", ks["wordsCompared"]),
]:
    setv(k, x)
for word, p in [("yes", "ky"), ("nature", "kn"), ("of", "ko")]:
    row = rows[word]
    ratio = row["ratio"]
    for k, x, dec in [
        ("a", row["a"]["occurrences"], 0),
        ("b", row["b"]["occurrences"], 0),
        ("r", ratio if ratio >= 1 else 1 / ratio, 1),
        ("l", row["low"] if ratio >= 1 else 1 / row["high"], 1),
        ("h", row["high"] if ratio >= 1 else 1 / row["low"], 1),
        ("e", row["evidence"], 0),
    ]:
        if p + k in old and x is not None:
            setv(p + k, x, dec)
setv("knt", max(r["occurrences"] for r in d["keynessDetail"]["nature"]["b"]))
setv("lab", d["labelTokens"])
setv("labt", d["labelTexts"])
# The unused historical measurements are removed rather than kept without current evidence.
# Record the exact core and the checksum of the annotation used by the table.
assert d["source"]["packageSha256"] == v["source"]["packageSha256"]
v["source"]["core"] = d["revision"]
v["source"]["annotationSha256"] = d["source"]["annotationSha256"]
v["keyWordsSource"]["core"] = v["source"]["core"]
# Intervals used in the old (currently unlinked) comparative plot.
intervals = {}
for word, lo, hi in [("original", "oa", "ob"), ("transmission", "ta", "tb")]:
    st = ng[word]["stats"]
    ll = st["lowPerMillion"] * N / 1e6
    hh = st["highPerMillion"] * N / 1e6
    setv(lo, ll)
    setv(hi, hh)
    intervals[word] = (ll, hh)
# Keep the published numeric keys that are actively referenced. Keep additional current keyness examples where calculated.
used = set(
    re.findall(r"\{\{([\w-]+)\}\}", (site / "pages/methods.html").read_text())
) - {"collocates"}
assert not used - number.keys(), used - number.keys()
v["numbers"] = {k: number[k] for k in old if k in number}
print(
    "Changed values:",
    {k: [old.get(k), x] for k, x in v["numbers"].items() if old.get(k) != x},
)
print("removed unused", old.keys() - number.keys())
print("Kipps", bn, number["bm2"], number["bt2"])
print("pairs", [(w, ng[w]["pair"]) for w in ["look at", "look after", "look for"]])
print("parts", [r for r in d["parts"]["rows"] if r["upos"] in ["PRON", "AUX", "NOUN"]])
print("afraid", full[ai][0], full[bi][0])
print("nature", max(d["keynessDetail"]["nature"]["b"], key=lambda x: x["occurrences"]))
(site / "values.json").write_text(json.dumps(v, ensure_ascii=False, indent=2) + "\n")
from html import escape


class Figure:
    def __init__(self, name, size, alt, height=320):
        self.name = name
        self.size = size
        self.w = 843 if size == "wide" else 358
        self.h = height
        self.lines = [
            f'<svg role="img" aria-label="{escape(alt, quote=True)}" viewBox="0 0 {self.w} {height}">'
        ]

    def line(self, cl, x1, y1, x2, y2):
        self.lines.append(
            f'<line class="{cl}" x1="{x1:.1f}" x2="{x2:.1f}" y1="{y1:.1f}" y2="{y2:.1f}"/>'
        )

    def text(self, x, y, s, anchor="start", cl=""):
        css = f' class="{cl}"' if cl else ""
        self.lines.append(
            f'<text x="{x:.1f}" y="{y:.1f}" text-anchor="{anchor}"{css}>{escape(str(s))}</text>'
        )

    def rect(self, cl, x, y, w, h):
        self.lines.append(
            f'<rect class="{cl}" x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}"/>'
        )

    def dot(self, cl, x, y, r=4.2):
        self.lines.append(
            f'<circle class="{cl}" cx="{x:.1f}" cy="{y:.1f}" r="{r:.1f}"/>'
        )

    def path(self, cl, points, close=False):
        pts = list(points)
        assert pts
        self.lines.append(
            f'<path class="{cl}" d="'
            + "".join(
                ("M" if i == 0 else "L") + f"{x:.1f} {y:.1f}"
                for i, (x, y) in enumerate(pts)
            )
            + ("Z" if close else "")
            + '"/>'
        )

    def axes(self, x, y, xticks, yticks, xname, yname, left=64, bottom=272, top=30):
        for value, label in yticks:
            self.line("grid", left, y(value), self.w - 18, y(value))
            self.text(left - 9, y(value) + 4, label, "end")
        for value, label in xticks:
            self.line("tick", x(value), bottom, x(value), bottom + 5)
            self.text(x(value), bottom + 20, label, "middle")
        self.line("base", left, bottom, self.w - 18, bottom)
        self.text(left, 14, yname)
        self.text(self.w - 18, self.h - 6, xname, "end")

    def save(self):
        (site / "figures" / f"{self.name}-{self.size}.svg").write_text(
            "\n".join(self.lines + ["</svg>"]) + "\n"
        )


def linear(a, b, c, e):
    return lambda z: c + (e - c) * (z - a) / (b - a)


def logmap(a, b, c, e):
    f = linear(math.log10(a), math.log10(b), c, e)
    return lambda z: f(math.log10(z))


def ticks(vals, formatter=fmt):
    return [(x, formatter(x)) for x in vals]


def pts(x, y, values):
    return [(x(a), y(b)) for a, b in values]


def spectrum_fig(size):
    f = Figure(
        "spectrum",
        size,
        f"Frequency spectrum: {fmt(freq_counts[1])} types occur once and {fmt(freq_counts[2])} twice. The number of types falls as frequency rises.",
    )
    x = logmap(1, max(counts.values()), 74, f.w - 28)
    y = logmap(1, 50000, 266, 30)
    f.axes(
        x,
        y,
        ticks(
            [1, 10, 100, 1000, 10000, 100000]
            if size == "wide"
            else [1, 10, 100, 1000, 10000]
        ),
        ticks([1, 10, 100, 1000, 10000]),
        "Frequency, logarithmic scale",
        "Types with that frequency, logarithmic scale",
    )
    for frequency, types in sorted(freq_counts.items()):
        f.dot("ink soft", x(frequency), y(types), 2.8 if size == "wide" else 2)
    for frequency, label in [(1, "Once"), (2, "Twice")]:
        f.dot("dot", x(frequency), y(freq_counts[frequency]), 4.4)
        f.text(
            x(frequency) + 9,
            y(freq_counts[frequency]) + (12 if frequency == 2 else 4),
            f"{label}: {fmt(freq_counts[frequency])} types",
            cl="say halo",
        )
    f.save()


def zipf_fig(size):
    end = rf["fittedRankEnd"]
    exp = rf["zipfExponent"]
    coef = rf["zipfCoefficient"]
    zone = sum(n for freq, n in freq_counts.items() if freq > 9) + 1
    f = Figure(
        "zipf",
        size,
        "Observed rank and frequency on logarithmic scales, with least-squares line. The shaded ranks have frequencies between 2 and 9.",
    )
    x = logmap(1, V, 74, f.w - 28)
    y = logmap(1, 170000, 266, 30)
    f.rect("zone", x(zone), 30, x(end) - x(zone), 242)
    f.axes(
        x,
        y,
        ticks([1, 10, 100, 1000, 10000]),
        ticks([1, 10, 100, 1000, 10000, 100000]),
        "Rank, logarithmic scale",
        "Frequency, logarithmic scale",
    )
    # Clip the visual fitted segment at the top of the plot, not the fit itself.
    start = max(4, (coef / 170000) ** (1 / exp))
    f.path(
        "fit strong",
        pts(x, y, [(start, coef * start ** (-exp)), (end, coef * end ** (-exp))]),
    )
    # Include every change of frequency (and both ends of each tie).
    curve = []
    pos = 1
    for freq, c in sorted(freq_counts.items(), reverse=True):
        curve.append((pos, freq))
        curve.append((pos + c - 1, freq))
        pos += c
    f.path("curve", pts(x, y, curve))
    labels = ["the", "i", "use", "variation"] if size == "wide" else ["the", "use"]
    ranks = {name: (rank, freq) for rank, (name, freq) in enumerate(ranked, 1)}
    for name in labels:
        rank, freq = ranks[name]
        xx, yy = x(rank), y(freq)
        f.dot("dot", xx, yy)
        right = name == "variation"
        f.text(
            xx - 6 if right else xx + (-1 if size == "small" and name == "use" else 5),
            yy
            + {
                "the": 32 if size == "small" else 28,
                "i": 30,
                "use": 36 if size == "small" else 32,
                "variation": 36,
            }[name],
            name,
            "end" if right else "start",
            "word halo",
        )
    if size == "wide":
        f.text((x(zone) + x(end)) / 2, 24, "Frequency 2 to 9", "middle", "say")
    f.save()


def growth_fig(size):
    fit = gr["heapsK"] * N ** gr["heapsBeta"]
    f = Figure(
        "growth",
        size,
        f"Vocabulary growth. The mean of all orders, the order of the files and the fitted curve, which ends at {fmt(fit)} types against {fmt(V)} observed.",
    )
    x = linear(0, N, 64, f.w - 18)
    y = linear(0, 66000, 272, 30)
    wide = size == "wide"
    # Reserve clear space around the direct labels. Only the subcorpus guides
    # are interrupted; the measured curves and fitted line remain continuous.
    labels = [
        (
            x(N * (0.39 if wide else 0.37)),
            118.1,
            "Mean of all orders" if wide else "All orders",
            112 if wide else 64,
        ),
        (
            x(N * (0.63 if wide else 0.57)) + (8 if wide else 32),
            152.2 if wide else 182.5,
            "Order of the files",
            112,
        ),
        (x(N) - 6, y(fit) - (10 if wide else 12), f"Fitted: {fmt(fit)}", 96),
    ]
    cumulative = 0
    folders = defaultdict(int)
    for name, words in full:
        folders[name.split("/")[1]] += len(words)
    names = {
        "fiction": "Fiction",
        "government": "Government",
        "meetings": "Meetings",
        "non-fiction": "Non-fiction books",
        "parliament": "Parliament",
        "science": "Science",
    }
    for i, (name, tokens) in enumerate(folders.items()):
        if i:
            boundary = x(cumulative)
            gaps = sorted(
                (baseline - 18, baseline + 7)
                for right, baseline, _, width in labels
                if right - width <= boundary <= right + 3
            )
            top = 30
            for start, stop in gaps:
                if start > top:
                    f.line("cut", boundary, top, boundary, start)
                top = max(top, stop)
            if top < 272:
                f.line("cut", boundary, top, boundary, 272)
        if size == "wide":
            f.text(x(cumulative + tokens / 2), 264, names[name], "middle")
        cumulative += tokens
    f.axes(
        x,
        y,
        ticks(
            [0, 500000, 1000000, 1500000, 2000000]
            if size == "wide"
            else [0, 1000000, 2000000]
        ),
        ticks([0, 20000, 40000, 60000]),
        "Tokens read",
        "Types observed",
    )
    f.path("curve", pts(x, y, [(p["tokens"], p["types"]) for p in gr["meanPoints"]]))
    f.path(
        "curve thin second",
        pts(x, y, [(p["tokens"], p["types"]) for p in gr["points"]]),
    )
    f.path(
        "fit strong",
        pts(
            x,
            y,
            [
                (k * N / D, gr["heapsK"] * (k * N / D) ** gr["heapsBeta"])
                for k in range(1, D + 1)
            ],
        ),
    )
    for right, baseline, label, _ in labels:
        f.text(right, baseline, label, "end", "say halo")
    f.save()


def lorenz_fig(size):
    lengths = sorted(lens)
    longest = next(
        i for i, x in enumerate(accumulate(reversed(lengths)), 1) if x >= N / 2
    )
    f = Figure(
        "lorenz",
        size,
        f"Lorenz curve of the lengths of the {D} texts. The {longest} longest texts contain at least half the tokens.",
    )
    x = linear(0, 1, 64, f.w - 18)
    y = linear(0, 1, 272, 30)
    ts = ticks([0, 0.25, 0.5, 0.75, 1], lambda z: f"{z:.0%}")
    f.axes(x, y, ts, ts, "Texts, from shortest to longest", "Tokens")
    curve = [(0, 0)] + [(i / D, n / N) for i, n in enumerate(accumulate(lengths), 1)]
    mapped = pts(x, y, curve)
    f.path("area", mapped, True)
    f.path("fit", pts(x, y, [(0, 0), (1, 1)]))
    f.path("curve", mapped)
    p = curve[D - longest]
    f.dot("dot", x(p[0]), y(p[1]), 4.6)
    if size == "wide":
        f.text(
            x(1),
            y(p[1]) + 41,
            f"{longest} longest texts: half of the tokens",
            "end",
            "say halo",
        )
    else:
        # On the narrow plot the label fits below the curve on two lines.
        f.text(x(1), y(p[1]) + 33.6, f"{longest} longest:", "end", "say halo")
        f.text(x(1), y(p[1]) + 50.6, "half", "end", "say halo")
    f.text(
        x(0.27) - (2 if size == "wide" else 12),
        y(0.27) - (19 if size == "wide" else 31),
        "Equal lengths",
        "middle",
    )
    f.save()


def mattr_fig(size):
    m = spec["mattrMedian"]
    mini = spec["mattrMin"]
    maxi = spec["mattrMax"]
    f = Figure(
        "mattr",
        size,
        f"MATTR of {spec['mattrDocsUsed']} texts, from {mini:.2f} to {maxi:.2f}, with a median of {m:.2f}.",
    )
    # Match the original 0.025-wide histogram bins.
    bins = np.arange(0.35, 0.825, 0.025)
    readings = [mattr(t) for _, t in full if len(t) >= 100]
    h, _ = np.histogram(readings, bins)
    assert sum(h) == spec["mattrDocsUsed"]
    assert abs(median(readings) - m) < 1e-12
    x = linear(0.35, 0.8, 64, f.w - 18)
    y = linear(0, max(200, math.ceil(max(h) / 50) * 50), 272, 30)
    f.axes(
        x,
        y,
        ticks(
            np.arange(0.35, 0.801, 0.05)
            if size == "wide"
            else [0.4, 0.5, 0.6, 0.7, 0.8],
            lambda z: f"{z:.2f}",
        ),
        ticks([0, 50, 100, 150, 200]),
        "MATTR, windows of 100 tokens",
        "Texts",
    )
    for a, b, c in zip(bins, bins[1:], h):
        if c:
            f.rect("ink", x(a) + 0.6, y(c), x(b) - x(a) - 1.2, 272 - y(c))
    f.line("med", x(m), 24, x(m), 272)
    f.text(x(m) - 8, 24 if size == "wide" else 48, f"Median {m:.2f}", "end", "say halo")
    f.save()


# Running lexical diversity of the Kipps extract.
# Compute all window sums once, so the MATTR prefixes are exact rather than interpolated.
window_types = [len(set(kipps[i : i + 100])) / 100 for i in range(bn - 99)]
cumulative_mattr = list(accumulate(window_types))
token_sizes = []
seen = set()
for w in kipps:
    seen.add(w)
    token_sizes.append(len(seen))


def ttr_fig(size):
    f = Figure(
        "ttr",
        size,
        f"In Kipps, the type-token ratio falls from {token_sizes[99] / 100:.2f} at 100 tokens to {token_sizes[-1] / bn:.2f} at {fmt(bn)}. MATTR is {window_types[0]:.2f} at 100 tokens and {cumulative_mattr[-1] / len(window_types):.2f} at the end.",
    )
    x = linear(0, bn, 64, f.w - 18)
    y = linear(0, 0.8, 272, 30)
    f.axes(
        x,
        y,
        ticks([0, 2500, 5000, 7500] if size == "wide" else [0, 5000]),
        ticks([0, 0.2, 0.4, 0.6, 0.8], lambda z: f"{z:.1f}"),
        "Tokens read",
        "",
    )
    ranks = list(range(100, bn, 50)) + [bn]
    m = [(i, cumulative_mattr[i - 100] / (i - 99)) for i in ranks]
    t = [(i, token_sizes[i - 1] / i) for i in ranks]
    f.path("curve", pts(x, y, m))
    f.path("curve second", pts(x, y, t))
    f.text(x(bn), y(m[-1][1]) - 8, "MATTR", "end", "say")
    f.text(
        x(bn),
        y(t[-1][1]) - (12 if size == "wide" else 20),
        "Type-token ratio",
        "end",
        "say",
    )
    f.save()


def saw_fig(size):
    limit = 394 if size == "wide" else 241
    factors = []
    segment = []
    start = 0
    seen = set()
    for i, w in enumerate(kipps[:limit], 1):
        seen.add(w)
        ratio = len(seen) / (i - start)
        segment.append((i, ratio))
        if ratio <= 0.72:
            factors.append((segment, i - start))
            start = i
            seen.clear()
            segment = []
    f = Figure(
        "saw",
        size,
        "Running type-token ratio at the beginning of Kipps. Each completed factor reaches 0.72 or less. The complete factors have "
        + ", ".join(str(n) for _, n in factors)
        + " tokens.",
    )
    x = linear(0, limit, 64, f.w - 18)
    y = linear(0.6, 1, 272, 30)
    f.axes(
        x,
        y,
        ticks(list(range(0, limit + 1, 50))),
        ticks([0.6, 0.7, 0.8, 0.9, 1], lambda z: f"{z:.1f}"),
        "Tokens read",
        "Type-token ratio since the last factor",
    )
    f.line("fit strong flat", 64, y(0.72), f.w - 18, y(0.72))
    f.text(f.w - 18, y(0.72) - 9, "0.72", "end", "say")
    for seg, n in factors:
        f.path("curve thin", pts(x, y, seg))
        f.dot("dot", x(seg[-1][0]), y(seg[-1][1]), 4.4)
        f.text(
            (x(seg[0][0]) + x(seg[-1][0])) / 2,
            y(0.72) + 38,
            f"{n} tokens" if size == "wide" else str(n),
            "middle",
            "say",
        )
    if segment:
        f.path("curve thin", pts(x, y, segment))
    f.save()


# Dispersion strips, one mark per current token position.
offsets = list(accumulate([0] + lens))
groups = defaultdict(int)
for name, ts in full:
    groups[name.split("/")[1]] += len(ts)
names = {
    "fiction": "Fiction",
    "government": "Government",
    "meetings": "Meetings",
    "non-fiction": "Non-fiction books",
    "parliament": "Parliament",
    "science": "Science",
}


def strips_fig(size):
    f = Figure(
        "strips",
        size,
        f"Positions of original and transmission in the corpus. Original occurs in {len(positions['original'])} texts; transmission occurs in {len(positions['transmission'])} texts.",
        232 if size == "wide" else 250,
    )
    x = linear(0, N, 0, f.w)
    for j, w in enumerate(["original", "transmission"]):
        top = 38 + 118 * j
        lower = top + 52
        f.text(0, top - 14, w, cl="cited")
        f.text(
            f.w,
            top - 14,
            f"{counts[w]} occurrences, {len(positions[w])} texts, DP {dispersion(w):.2f}",
            "end",
            "say",
        ) if size == "wide" else f.text(
            f.w,
            top - 14,
            f"{len(positions[w])} texts, DP {dispersion(w):.2f}",
            "end",
            "say",
        )
        f.rect("band", 0, top, f.w, 52)
        f.lines.append(
            '<path class="ticks" d="'
            + "".join(
                f"M{x(offsets[i] + k):.1f} {top}v52"
                for i, (_, ts) in enumerate(full)
                for k, token in enumerate(ts)
                if token == w
            )
            + '"/>'
        )
        p = 0
        for group, tokens in groups.items():
            if p:
                f.line("cut", x(p), top, x(p), lower)
            if j == 1 and size == "wide":
                f.text(x(p + tokens / 2), 228, names[group], "middle")
            if j == 1 and size != "wide":
                f.line(
                    "tick", x(p + tokens / 2), lower + 2, x(p + tokens / 2), lower + 5
                )
                f.text(
                    f.w if group == "science" else x(p + tokens / 2),
                    lower + 20 + (list(groups).index(group) % 2) * 18,
                    names[group],
                    "end" if group == "science" else "middle",
                )
            p += tokens
    f.save()


def intervals_fig(size):
    count = counts["original"]
    # Exact equal-tailed Poisson confidence interval for the mean count.
    indep = (chi2.ppf(0.025, 2 * count) / 2, chi2.ppf(0.975, 2 * (count + 1)) / 2)
    x_max = max(460, math.ceil(max(hi for _, hi in intervals.values()) / 50) * 50 + 30)
    f = Figure(
        "intervals",
        size,
        "Occurrence intervals for original and transmission, each with "
        + str(counts["original"])
        + " occurrences; the intervals calculated across texts differ.",
        268,
    )
    x = linear(0, x_max, 2, f.w - 4)
    for value in range(0, int(x_max) + 1, 100 if size == "wide" else 200):
        f.line("grid", x(value), 6, x(value), 222)
        f.text(x(value), 242, fmt(value), "middle" if value else "start")
    for j, word in enumerate(["original", "transmission"]):
        y = 60 + 108 * j
        f.text(0, y - 30, word, cl="cited halo")
        f.text(f.w, y - 30, f"{len(positions[word])} texts", "end", "say halo")
        for yy, (lo, hi), css in [
            (y, intervals[word], "curve"),
            (y + 26, indep, "limit"),
        ]:
            f.line(css, x(lo), yy, x(hi), yy)
            f.line(css, x(lo), yy - 6, x(lo), yy + 6)
            f.line(css, x(hi), yy - 6, x(hi), yy + 6)
            if yy == y:
                f.dot("dot", x(counts[word]), yy, 5)
            f.text(
                x(hi) + 6 if hi < x_max * 0.75 else x(lo) - 6,
                yy + 4,
                f"{fmt(lo)} to {fmt(hi)}",
                "start" if hi < x_max * 0.75 else "end",
                "say halo",
            )
    f.line("base", 0, 222, f.w - 18, 222)
    f.text(f.w - 18, 264, "Occurrences", "end")
    f.save()


# Theme-specific transparent scatter layers, preserving original colours and layout.
points = [(c, dispersion(w), w) for w, c in counts.items() if c >= 10]
print("DP types", len(points))
assert len(points) == dis["frequentTypes"]
frequencies = np.unique(
    np.rint(np.geomspace(10, max(counts.values()), 160)).astype(int)
)
low = [(int(q), dp_minimum(int(q), lens)) for q in frequencies]
random = [(int(q), dp_expected(int(q), lens)) for q in frequencies]


def dp_fig(size):
    f = Figure(
        "dpmap",
        size,
        f"DP and frequency for {fmt(len(points))} types. The solid line gives the lowest possible DP and the dashed line the mean under random placement.",
        420,
    )
    x = logmap(10, max(counts.values()), 50, f.w - 24)
    y = linear(0, 1, 372, 30)
    f.axes(
        x,
        y,
        ticks([10, 100, 1000, 10000, 100000]),
        ticks([0, 0.25, 0.5, 0.75, 1], lambda x: f"{x:g}"),
        "Frequency, logarithmic scale",
        "DP",
        left=44,
        bottom=372,
    )
    for theme, rgb in [("light", (142, 58, 127)), ("dark", (226, 163, 214))]:
        # Rasterise only the scatter points at twice the figure resolution.
        scale = 2
        alpha = Image.new("L", (f.w * scale, f.h * scale))
        radius = 1.5 if size == "wide" else 1.1
        # Source-over alpha accumulation makes dense regions visibly heavier.
        for c, z, _ in points:
            cx, cy = round(x(c) * scale), round(y(z) * scale)
            r = radius * scale
            mask = Image.new("L", (int(2 * r) + 3, int(2 * r) + 3))
            ImageDraw.Draw(mask).ellipse(
                (1, 1, 2 * r + 1, 2 * r + 1), fill=87 if size == "wide" else 66
            )
            xx = cx - int(r) - 1
            yy = cy - int(r) - 1
            if xx < 0 or yy < 0:
                continue
            box = (xx, yy, xx + mask.width, yy + mask.height)
            old_a = alpha.crop(box)
            alpha.paste(ImageChops.screen(old_a, mask), box)
        layer = Image.new("RGBA", alpha.size, (*rgb, 0))
        layer.putalpha(alpha)
        name = f"dp-{size}-{theme}.webp"
        layer.save(site / "assets" / name, lossless=True, method=6)
        f.lines.append(
            f'<image class="in-{theme}" href="assets/{name}" width="{f.w}" height="420"/>'
        )
    f.path("limit", pts(x, y, low))
    f.path("fit strong", pts(x, y, random))
    f.text(
        x(100) - 5,
        y(dp_minimum(100, lens)) + 14,
        "Lowest possible DP" if size == "wide" else "Lowest",
        "end",
        "say halo",
    )
    f.text(
        x(1000) + (11 if size == "wide" else 25),
        y(dp_expected(1000, lens)) + (-1 if size == "wide" else 23),
        "Random placement" if size == "wide" else "Random",
        cl="say halo",
    )
    for w in (
        ["the", "particular", "original", "transmission"]
        if size == "wide"
        else ["the", "original", "transmission"]
    ):
        xx, yy = x(counts[w]), y(dispersion(w))
        f.dot("pick", xx, yy)
        f.text(
            xx + 21
            if size == "wide" and w == "original"
            else xx - 7
            if w == "the"
            else xx + 7,
            yy - 16
            if size == "wide" and w == "original"
            else yy - 8
            if w == "the"
            else yy + (14 if w == "particular" else 10),
            w,
            "end" if w == "the" or (size == "wide" and w == "original") else "start",
            "word halo",
        )
    f.save()


for size in ["wide", "small"]:
    for fun in [
        spectrum_fig,
        zipf_fig,
        growth_fig,
        lorenz_fig,
        mattr_fig,
        ttr_fig,
        saw_fig,
        strips_fig,
        intervals_fig,
        dp_fig,
    ]:
        fun(size)
# Update the numerical tables from the same current command answers.
p = site / "pages/methods.html"
s = p.read_text()
for w, key in [("look at", "fat"), ("look after", "fafter"), ("look for", "ffor")]:
    q = ng[w]
    row = q["pair"]
    replacement = f"<tr><td><em>{w}</em></td><td>{{{{{key}}}}}</td><td>{fmt(q['stats']['count'])}</td><td>{row['expected']:.2f}</td><td>{row['mi']:.2f}</td><td>{row['logDice']:.2f}</td></tr>"
    s, n = re.subn(r"<tr><td><em>" + w + r"</em></td>.*?</tr>", replacement, s)
    assert n == 1
for name, tag in [("Pronoun", "PRON"), ("Auxiliary", "AUX"), ("Noun", "NOUN")]:
    row = next(r for r in d["parts"]["rows"] if r["upos"] == tag)
    r = row["ratio"]
    lo = row["low"]
    hi = row["high"]
    if r < 1:
        r, lo, hi = 1 / r, 1 / hi, 1 / lo
    sign = "+" if row["difference"] >= 0 else "−"
    replacement = f"<tr><td>{name}</td><td>{fmt(row['a'])}</td><td>{fmt(row['expected'])}</td><td>{sign}{fmt(abs(row['difference']))}</td><td>{r:.2f}</td><td>{lo:.2f}&nbsp;to&nbsp;{hi:.2f}</td></tr>"
    s, n = re.subn(r"<tr><td>" + name + r"</td>.*?</tr>", replacement, s)
    assert n == 1
p.write_text(s)
