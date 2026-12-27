"""Development comparison of the explicit ambiguous-contraction rules.

No test files or test-derived labels are used. The variants differ only in
how much evidence is required; the eventual Rust decisions use the named
selected variant. Counts are at the aligned surface level.
"""
import argparse
from collections import defaultdict
import json
from pathlib import Path

NOMINAL = {"NOUN", "PROPN", "ADJ", "DET", "NUM", "PRON"}
VERB = {"VERB", "AUX"}
DE_GOVERNORS = {
    "parler", "venir", "provenir", "dépendre", "disposer", "souvenir",
    "sortir", "partir", "résulter", "émaner", "dessaisir", "désaisir",
    "informer", "lors", "autour", "proche", "près", "loin", "besoin", "beaucoup",
}
TRANSITIVE = {
    "boire", "manger", "inclure", "présenter", "administrer", "recevoir",
    "avoir", "attendre", "utiliser", "fournir", "subir", "donner",
    "prévenir", "conduire", "prendre",
}


def predict(record, portuguese, french):
    form = record["form"]
    whole, split = (record["readings"][kind] for kind in ("whole", "split"))
    wp, sp, wn, sn = whole["prev"], split["prev"], whole["next"], split["next"]
    if split["node"]["pos"] != "ADP" or len(split["node"]["parts"]) < 2:
        return False
    if form in ("pelo", "pela", "pelos", "pelas"):
        guard = wp["pos"] == "DET" and whole["node"]["pos"] in ("NOUN", "VERB", "PROPN")
        if portuguese == "narrow":
            guard &= split["node"]["parts"][-1] != "DET" or sp["pos"] != "DET"
        if portuguese in ("selected", "nominal"):
            guard &= split["node"]["parts"][-1] == "PRON"
        return not guard
    if form == "consigo":
        return wp["pos"] in VERB and sp["pos"] in VERB and wn["pos"] not in VERB and sn["pos"] not in VERB
    if form == "nos":
        if sn["pos"] in VERB:
            return False
        if (whole["node"]["pos"] == "PRON" and wn["pos"] in VERB and sn["pos"] == "NOUN"
                and (wp["pos"] in ("PRON", "ADP") or wp["lemma"] in ("não", "já", "quando", "que"))):
            return False
        return sn["pos"] in NOMINAL if portuguese == "nominal" else True
    if form in ("du", "des"):
        if wp["lemma"] in DE_GOVERNORS or sp["lemma"] in DE_GOVERNORS:
            return True
        if wp["lemma"] in TRANSITIVE and (wp["pos"] in VERB or sp["pos"] in VERB or wp["lemma"] in ("boire", "manger")):
            return False
        if form == "du":
            if french == "broad":
                return True
            if wp["pos"] == sp["pos"] == "CCONJ":
                return False
            if french == "narrow" and wp["pos"] in VERB and sp["pos"] in VERB:
                return False
            return True
        if french == "broad":
            return sp["pos"] not in {"BOUNDARY", "VERB", "AUX", "ADP", "PUNCT", "SCONJ"}
        if french == "selected":
            return sp["pos"] in NOMINAL or wp["pos"] in NOMINAL
        return sp["pos"] in NOMINAL
    return False


def counts(records, portuguese=None, french=None):
    result = defaultdict(lambda: {"surfaces": 0, "false_splits": 0, "missed_splits": 0})
    for row in records:
        group = result[row["language"] + "/" + row["partition"]]
        actual = row["gold_split"]
        choice = (len(row["readings"]["current"]["node"]["parts"]) > 1
                  if portuguese is None else predict(row, portuguese, french))
        group["surfaces"] += 1
        group["false_splits"] += choice and not actual
        group["missed_splits"] += actual and not choice
    return dict(result)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("readings",type=Path)
    args=parser.parse_args()
    rows=[json.loads(line) for line in args.readings.read_text().splitlines()]
    assert all(row["partition"] in ("train","dev") for row in rows), "development material only"
    result={"baseline":counts(rows)}
    for pt,fr in (("broad","broad"),("narrow","selected"),("selected","selected"),("nominal","narrow")):
        result[pt+"-"+fr]=counts(rows,pt,fr)
    print(json.dumps(result,indent=2,ensure_ascii=False))


if __name__=="__main__":
    main()
