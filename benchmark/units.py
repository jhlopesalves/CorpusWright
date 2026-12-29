"""Boundary and contraction evaluation against frozen treebank surface tokens."""
from collections import Counter,defaultdict
import json
import re
from pathlib import Path

from driver import ROOT
from reference.ud import read_conllu

AMBIGUOUS={"pelo","pela","pelos","pelas","consigo","nos","des","du","au","aux","deles","delas"}


def causes(form):
    labels=set()
    for hyphen in "-‐‑–\u00ad":
        if hyphen in form: labels.add(f"hyphen-U+{ord(hyphen):04X}")
    if "'" in form or "’" in form:labels.add("apostrophe")
    if re.search(r"\d",form):labels.add("number")
    if re.search(r"\d[.,:/-]\d",form):labels.add("numeric-separator")
    if re.search(r"\b(?:https?://|www\.)|@",form):labels.add("address")
    if re.search(r"[A-Za-z]\.",form):labels.add("abbreviation")
    return labels or {"other"}


def run(driver,record):
    result=defaultdict(Counter)
    contractions=defaultdict(Counter)
    for item in record["files"]:
        if "-test" not in item["file"] or not item["file"].endswith(".conllu"):continue
        for sentence in read_conllu(ROOT/"material/treebanks"/item["file"]):
            response=driver.call("tag",language=record["language"],text=sentence.text)
            tokens=response["tokens"];annotations=response["annotations"]
            received={(t["start"],t["end"]):t for t in tokens if t["counts"]}
            assigned={}
            for a in annotations:
                t=tokens[a["tokenIndex"]]
                if t["counts"]:assigned[(t["start"],t["end"])]=a
            gold=[s for s in sentence.surfaces if any(p.pos!="PUNCT" for p in s.parts)]
            reference={(s.start,s.end):s for s in gold}
            for span,surface in reference.items():
                for category in causes(surface.form):
                    result[category]["reference"]+=1
                    result[category]["matched"]+=span in received
            for span,t in received.items():
                for category in causes(t["surface"]):
                    result[category]["predicted"]+=1
                    result[category]["matched_predicted"]+=span in reference
            for i,surface in enumerate(gold):
                form=surface.form.casefold()
                predicted=assigned.get((surface.start,surface.end))
                num_parts=1+len(predicted.get("furtherParts",[])) if predicted else 0
                actual=len(surface.parts)
                if actual>1 or num_parts>1 or form in AMBIGUOUS:
                    c=contractions[form]
                    c["tokens"]+=1;c["gold_split"]+=actual>1
                    c["predicted_split"]+=num_parts>1
                    c["false_split"]+=num_parts>actual and predicted is not None
                    c["missed_split"]+=num_parts<actual and predicted is not None
                    c["unaligned"]+=predicted is None
                    for neighbour in gold[max(0,i-1):i]+gold[i+1:i+2]:
                        n=assigned.get((neighbour.start,neighbour.end))
                        c["neighbours"]+=1
                        c["neighbour_lemma_errors"]+=n is None or n["lemma"]!=neighbour.parts[0].lemma
    return {"treebank":record["repository"],"revision":record["revision"],"boundaries":dict(result),"contractions":dict(contractions)}
