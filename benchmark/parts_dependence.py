"""POS grouping experiment, holding the annotations fixed across file splitting."""
from collections import Counter
import hashlib
import json

import numpy as np

from corpora import texts
from driver import ROOT
from material import sources
from parts_extras import compare
from reference.inference import paired_bootstrap, wilson
from run import write_atomic


def tag_segments(driver,source,doc_name,text):
    directory=ROOT/"raw/K9-segments"/source["corpus"]
    key=hashlib.sha256(doc_name.encode()).hexdigest()
    target=directory/(key+".json")
    if target.exists():return json.loads(target.read_text())
    # Ten consecutive spans of whitespace-delimited source material.
    # Keep exactly the same annotated parts in the book-level and segment-level
    # comparison, avoiding a new tagger error in the second condition.
    words=text.split()
    spans=np.array_split(words,10)
    result=[]
    for span in spans:
        tagged=driver.call("tag",language=source["language"],text=" ".join(span))
        counts=Counter()
        for annotation in tagged["annotations"]:
            if not tagged["tokens"][annotation["tokenIndex"]]["counts"]:continue
            counts[annotation["upos"].upper()]+=1
            for part in annotation.get("furtherParts",[]):counts[part["upos"].upper()]+=1
        result.append(dict(counts))
    write_atomic(target,result)
    return result


def run(driver,source,draws):
    doc_list=list(texts(source))
    raw=ROOT/"raw/K4"/(source["corpus"]+".json")
    if not raw.exists():return {"reason":"No corresponding book-level comparison"}
    selection=json.loads(raw.read_text())["result"].get("rows",[])[:draws]
    rows=[]
    for draw in selection:
        books=[tag_segments(driver,source,*doc_list[i]) for i in draw["books"]]
        classes=sorted({k for book in books for segment in book for k in segment})
        matrix=np.array([[[segment.get(k,0) for k in classes] for segment in book] for book in books])
        joined=matrix.sum(axis=1)
        before=compare(joined[:5],joined[5:])[2]
        after=compare(matrix[:5].reshape(-1,len(classes)),matrix[5:].reshape(-1,len(classes)))[2]
        rows.append({"draw":draw["draw"],"before":int(before.sum()),"after":int(after.sum())})
        print(source["corpus"],rows[-1],flush=True)
    if not rows:return {"reason":"No eligible groups of books"}
    return {"draws":len(rows),"before_any":sum(row["before"]>0 for row in rows),
            "after_any":sum(row["after"]>0 for row in rows),
            "before_interval":wilson(sum(row["before"]>0 for row in rows),len(rows)),
            "after_interval":wilson(sum(row["after"]>0 for row in rows),len(rows)),
            "paired_difference":paired_bootstrap([int(r["before"]>0) for r in rows],
                                                [int(r["after"]>0) for r in rows],26122026),
            "rows":rows}


if __name__=="__main__":
    from driver import Driver
    with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
        for source in sources():
            if source["kind"]=="package" and source["corpus"] in ("british-english","machado"):
                output=run(driver,source,3)
                write_atomic(ROOT/"raw/K9-dependence"/(source["corpus"]+".json"),output)
