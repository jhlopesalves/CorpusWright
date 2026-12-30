"""Collect the inputs to the Methods figures with the compiled core.

Run cargo build --locked --release -p corpuswright-benchmark first, then
python website/collect-methods.py annotation-layer.v2.json.gz target/methods.json.
The annotation must match the SHA-256 in values.json. The package is downloaded
by the existing checksum-pinned benchmark material loader.
"""

import argparse
import csv
import gzip
import hashlib
import io
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "benchmark"))
from corpora import texts
from driver import Driver, selection
from material import fetch, sources

src = next(
    s for s in sources() if s["corpus"] == "british-english" and s["kind"] == "package"
)
package = fetch(src)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("annotation", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument(
    "--driver", type=Path, default=ROOT / "target/release/corpuswright-benchmark"
)
args = parser.parse_args()
annotation = args.annotation
output = args.output
source = json.loads((ROOT / "website/values.json").read_text())["source"]
assert source["packageSha256"] == src["sha256"]
assert hashlib.sha256(annotation.read_bytes()).hexdigest() == source["annotationSha256"]
d = {
    "source": source,
    "revision": subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
    ).strip(),
}
with tempfile.TemporaryDirectory() as temporary, Driver(args.driver.resolve()) as core:
    layer = Path(temporary) / "annotation.json"
    layer.write_bytes(gzip.decompress(annotation.read_bytes()))
    ov = core.load(src, package)
    d["overview"] = ov
    print("built", ov["totalTokens"], ov["totalTypes"], flush=True)
    groups = core.command("query_document_groups_command")
    d["groups"] = groups
    selected = selection()
    data = {}
    for word in ["original", "transmission", "afraid", "the", "sort of"]:
        data[word] = core.command(
            "query_concordance_profile_command",
            query={"selection": selected, "query": word, "intervals": 2000},
        )
    d["profiles"] = data
    coll = {}
    q = {
        "selection": selected,
        "span": 5,
        "direction": "both",
        "minCooccurrence": 5,
        "minCollocateFrequency": 5,
        "hideStopwords": False,
        "sortKey": "association",
        "sortDirection": "desc",
        "limit": 30,
        "caseSensitive": False,
    }
    for measure in ["g2", "zScore", "mi", "logRatio", "mi3", "tScore"]:
        coll[measure] = core.command(
            "query_concordance_collocations_command",
            query=q | {"query": "sort of", "sortMeasure": measure},
        )
    d["collocates"] = coll
    d["theCollocates"] = core.command(
        "query_concordance_collocations_command",
        query=q | {"query": "the", "sortMeasure": "g2"},
    )
    d["meetingsCollocates"] = core.command(
        "query_concordance_collocations_command",
        query=q
        | {
            "query": "sort of",
            "sortMeasure": "mi",
            "selection": selection(
                next(g["documentIds"] for g in groups if g["name"] == "meetings")
            ),
            "minCooccurrence": 1,
            "minCollocateFrequency": 1,
            "limit": 2000,
        },
    )
    d["ngram"] = core.command(
        "query_ngrams_summary_command",
        query={
            "input": "sort of, kind of, original, transmission, look at, look after",
            "selection": selected,
        },
    )
    d["ngram2"] = core.command(
        "query_ngrams_summary_command",
        query={
            "input": "look for, my hon friend, secretary of state, the secretary of, the secretary of state, left",
            "selection": selected,
        },
    )
    a, b = (
        next(g for g in groups if g["name"] == name)
        for name in ["fiction", "non-fiction"]
    )
    comp = {
        "a": selection(a["documentIds"]),
        "b": selection(b["documentIds"]),
        "tokenClass": "alphabetic",
        "language": "en",
    }
    d["keyness"] = core.command("query_keyness_command", query=comp)
    d["keynessDetail"] = {
        word: core.command(
            "query_keyness_word_command", query={"comparison": comp, "word": word}
        )
        for word in ["yes", "nature", "of", "upon"]
    }
    print("keyness done", flush=True)
    # The published annotation attaches to the existing surface analysis.
    d["annotation"] = core.call("annotation", path=str(layer))
    print("annotation", str(d["annotation"])[:160], flush=True)
    d["annotatedOverview"] = d["annotation"]
    d["parts"] = core.command(
        "query_keyness_parts_command", query={"a": comp["a"], "b": comp["b"]}
    )
    print("parts done", flush=True)
    # Full ordered token streams come from the core tokeniser. Explicit label spans
    # are blanked by the benchmark's package reader; compare total and type count
    # to the build to catch any discrepancy.
    full = []
    for k, (name, text) in enumerate(texts(src)):
        full.append([name, [r["key"] for r in core.call("tokenize", text=text)]])
        if k % 100 == 0:
            print("tokenised", k, flush=True)
    d["full"] = full
    assert sum(len(v) for _, v in full) == ov["totalTokens"]
    assert len({w for _, v in full for w in v}) == ov["totalTypes"]
    with zipfile.ZipFile(package) as z:
        # The exact corpus list is used to verify title identities.
        d["metadata"] = list(
            csv.DictReader(io.StringIO(z.read("texts.csv").decode("utf8")))
        )
        rawlabels = list(
            csv.DictReader(io.StringIO(z.read("labels.csv").decode("utf8")))
        )
        labeltokens = {
            r["label"]: len(core.call("tokenize", text=r["label"])) for r in rawlabels
        }
        d["labelTokens"] = sum(labeltokens[r["label"]] for r in rawlabels)
        d["labelTexts"] = len({r["file"] for r in rawlabels})
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(d, ensure_ascii=False))
    print("saved", output, flush=True)
