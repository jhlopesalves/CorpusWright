"""Repeat the lemma agreement without the reference words that have no lemma.

CoNLL-U writes an underscore where a field is empty. The earlier comparison
read it as a lemma, so that each of these words counted as a disagreement.
Boundaries and parts of speech are compared as before, and every other total
must equal the frozen one.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path

from driver import Driver, ROOT
from reference.inference import cluster_ratio_interval
from reference.ud import normalized_lemma, read_conllu, score
from run import PLAN, metadata, write_atomic

PRIOR = ROOT / "results/part-c/U2-boundary-reconciliation.json"


def has_lemma(surface):
    """An underscore is a lemma only when the word itself is an underscore."""
    return all(p.lemma != "_" or surface.form == "_"
               for p in surface.parts if p.pos != "PUNCT")


def count_lemmas(sentence, response):
    """Count agreement over the reference words whose lemma is given."""
    predicted = {}
    for annotation in response["annotations"]:
        token = response["tokens"][annotation["tokenIndex"]]
        if token["counts"]:
            parts = [annotation, *annotation.get("furtherParts", [])]
            predicted[token["start"], token["end"]] = [normalized_lemma(p["lemma"]) for p in parts]
    counts = Counter()
    for surface in sentence.surfaces:
        truth = [normalized_lemma(p.lemma) for p in surface.parts if p.pos != "PUNCT"]
        if not truth:
            continue
        if not has_lemma(surface):
            counts["without_lemma"] += 1
            continue
        guess = predicted.get((surface.start, surface.end))
        counts["with_lemma"] += 1
        counts["same_boundary"] += guess is not None
        counts["agree"] += guess == truth
    return counts


def rate(units, denominator):
    correct = [row["agree"] for row in units.values()]
    total = [row[denominator] for row in units.values()]
    estimate, interval = cluster_ratio_interval(correct, total, PLAN["seed"])
    return {"correct": sum(correct), "denominator": sum(total),
            "estimate": estimate, "interval": interval}


def recheck(driver, bank, folder, prior):
    units = defaultdict(Counter)
    former = Counter()
    for file in bank["files"]:
        if "-test" not in file["file"] or not file["file"].endswith(".conllu"):
            continue
        path = folder / file["file"]
        assert hashlib.sha256(path.read_bytes()).hexdigest() == file["sha256"], path
        for sentence in read_conllu(path):
            response = driver.call("tag", language=bank["language"], text=sentence.text)
            former.update(score(sentence, response, set())[0])
            units[sentence.document].update(count_lemmas(sentence, response))
    total = sum(units.values(), Counter())
    # The tagger and the reference are the same, and so are all the former totals.
    assert former["surface_true"] == prior["boundary_match"]["denominator"]
    assert former["boundary_match"] == prior["boundary_match"]["correct"]
    assert former["pos_correct"] == prior["pos_same_boundary"]["correct"]
    assert former["lemma_equivalent"] == prior["lemma_same_boundary_equivalent"]["correct"]
    assert total["with_lemma"] + total["without_lemma"] == former["surface_true"]
    assert total["agree"] == former["lemma_equivalent"]
    return {
        "reference_words": former["surface_true"],
        "reference_words_without_lemma": total["without_lemma"],
        "lemma_same_boundary_equivalent": rate(units, "same_boundary"),
        "lemma_end_to_end_equivalent": rate(units, "with_lemma"),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--treebanks", type=Path, default=ROOT / "material/treebanks")
    parser.add_argument("--output", type=Path, default=ROOT / "results/part-c/U2-lemma-recheck.json")
    args = parser.parse_args()
    prior = json.loads(PRIOR.read_text())["treebanks"]
    banks = {}
    with Driver(args.executable.resolve()) as driver:
        for bank in json.loads((ROOT / "treebank-sources.json").read_text()):
            name = bank["repository"].split("/")[-1]
            banks[name] = recheck(driver, bank, args.treebanks, prior[name])
            print(name, banks[name]["reference_words_without_lemma"],
                  banks[name]["lemma_same_boundary_equivalent"], flush=True)
    write_atomic(args.output, {
        **metadata("U2 lemma recheck"),
        "prior_source": str(PRIOR.relative_to(ROOT.parent)),
        "prior_source_sha256": hashlib.sha256(PRIOR.read_bytes()).hexdigest(),
        "definition": (
            "Lemma agreement over the reference words that have a lemma. Same-boundary agreement "
            "is over those whose span the application matches exactly, and end-to-end agreement "
            "over all of them. The equivalence of lemmas is that of the prior source."
        ),
        "uncertainty": "10,000 fixed-seed percentile bootstrap draws of the original source units.",
        "treebanks": banks,
    })


if __name__ == "__main__":
    main()
