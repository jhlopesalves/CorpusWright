"""Score annotated surface intervals against pinned human treebanks."""
from collections import Counter, defaultdict
import json
from pathlib import Path

from driver import ROOT
from reference.ud import read_conllu, score
from reference.inference import cluster_ratio_interval

DATA=ROOT/"material/treebanks"
RAW=ROOT/"raw/U2"


def run_treebank(driver, record, seed):
    files=record["files"]
    known=set()
    training=record if record["purpose"]=="training" else next(x for x in json.loads((ROOT/"treebank-sources.json").read_text()) if x["purpose"]=="training" and x["language"]==record["language"])
    if training:
        for f in training["files"]:
            if "-train" in f["file"]:
                for sentence in read_conllu(DATA/f["file"]):
                    known.update(s.form.casefold() for s in sentence.surfaces)
    by_unit=defaultdict(Counter)
    confusion=Counter()
    true_pos=Counter()
    pred_pos=Counter()
    mistakes=[]
    genre_units=defaultdict(lambda:defaultdict(Counter))
    genre_conf=defaultdict(Counter)
    genre_true=defaultdict(Counter)
    genre_pred=defaultdict(Counter)
    for f in files:
        if "-test" not in f["file"] or not f["file"].endswith(".conllu"):
            continue
        for sentence in read_conllu(DATA/f["file"]):
            result=driver.call("tag",language=record["language"],text=sentence.text)
            count,conf,truth,guess,errors=score(sentence,result,known)
            by_unit[sentence.document].update(count)
            confusion.update(conf)
            true_pos.update(truth)
            pred_pos.update(guess)
            mistakes.extend(errors)
            # GUM names the text type in its document identifiers. For the
            # other treebanks do not invent a genre from the sentence.
            genre=sentence.document.split("_")[1] if sentence.document.startswith("GUM_") and len(sentence.document.split("_"))>2 else "unspecified"
            if "English-EWT" in record["repository"] and sentence.document.split("-",1)[0] in {"weblog","email","reviews","answers","newsgroup"}:
                genre=sentence.document.split("-",1)[0]
            genre_units[genre][sentence.document].update(count)
            genre_conf[genre].update(conf);genre_true[genre].update(truth);genre_pred[genre].update(guess)
    total=sum(by_unit.values(),Counter())
    result={"repository":record["repository"],"revision":record["revision"],"units":len(by_unit),"totals":dict(total),"confusion":[[a,b,n] for (a,b),n in sorted(confusion.items())],"classes":{}}
    metrics=[("boundary_match","surface_true"),("pos_correct","surface_true")]
    if record.get("lemmas","").startswith(("manual","converted from manual")):
        metrics += [("lemma_correct","surface_true"),("lemma_equivalent","surface_true")]
    else:
        result["lemma_status"]="Not measured: reference lemmas are automatic or their manual origin is not established."
        for name in ["lemma_correct","lemma_equivalent"]:
            result["totals"].pop(name,None)
    for metric,denominator in metrics:
        estimate,ci=cluster_ratio_interval([x[metric] for x in by_unit.values()],[x[denominator] for x in by_unit.values()],seed)
        result[metric]={"estimate":estimate,"interval":ci}
    for tag in sorted(true_pos.keys() | pred_pos.keys()):
        c=confusion[(tag,tag)]
        result["classes"][tag]={"true":true_pos[tag],"predicted":pred_pos[tag],"precision":c/pred_pos[tag] if pred_pos[tag] else None,
            "recall":c/true_pos[tag] if true_pos[tag] else None,"net_error":(pred_pos[tag]-true_pos[tag])/true_pos[tag] if true_pos[tag] else None}
    result["conditional_pos_accuracy"]=total["pos_correct"]/total["boundary_match"] if total["boundary_match"] else None
    result["genres"]={}
    for genre,units in genre_units.items():
        truth,guess,conf=genre_true[genre],genre_pred[genre],genre_conf[genre]
        result["genres"][genre]={"units":len(units),"counts":dict(sum(units.values(),Counter())),
            "classes":{tag:{"true":truth[tag],"predicted":guess[tag],
                "net_error":(guess[tag]-truth[tag])/truth[tag] if truth[tag] else None,
                "precision":conf[(tag,tag)]/guess[tag] if guess[tag] else None,
                "recall":conf[(tag,tag)]/truth[tag] if truth[tag] else None}
                for tag in sorted(truth.keys()|guess.keys())},
            "confusion":[[a,b,n] for (a,b),n in sorted(conf.items())]}
    RAW.mkdir(parents=True,exist_ok=True)
    (RAW/(record["repository"].split("/")[-1]+".json")).write_text(json.dumps({"results":result,"errors":mistakes,"units":dict(by_unit)},ensure_ascii=False)+"\n")
    return result
