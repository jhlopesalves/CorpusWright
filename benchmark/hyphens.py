"""Measure token and dispersion changes caused only by typographic hyphens."""
from collections import Counter
import json

import numpy as np

from corpora import texts
from driver import ROOT
from material import sources
from reference.measures import dp


def run(driver):
    src=next(s for s in sources() if s["kind"]=="package" and s["corpus"]=="british-english")
    docs=list(texts(src))
    baseline=[Counter(row["key"] for row in driver.call("tokenize",text=text)) for _,text in docs]
    lengths=[sum(c.values()) for c in baseline]
    old=sum(baseline,Counter())
    result=[]
    for symbol in "\u2010\u2011\u2013\u00ad":
        counts=[]
        changed=0
        for (_,text),before in zip(docs,baseline):
            if "-" not in text:
                counts.append(before)
                continue
            changed+=text.count("-")
            counts.append(Counter(row["key"] for row in driver.call("tokenize",text=text.replace("-",symbol))))
        new=sum(counts,Counter())
        n=[sum(c.values()) for c in counts]
        vocabulary=[word for word in old.keys() & new.keys() if old[word]>=5 and new[word]>=5]
        previous={word:dp([row[word] for row in baseline],lengths) for word in vocabulary}
        current={word:dp([row[word] for row in counts],n) for word in vocabulary}
        differences=sorted(abs(current[word]-previous[word]) for word in vocabulary)
        result.append({"replacement":f"U+{ord(symbol):04X}","texts":len(docs),"characters_changed":changed,
                       "baseline_tokens":sum(lengths),"new_tokens":sum(n),"baseline_types":len(old),
                       "new_types":len(new),"types_lost":len(old.keys()-new.keys()),
                       "types_added":len(new.keys()-old.keys()),"common_types_ge_5":len(vocabulary),
                       "absolute_dp_difference":{"median":float(np.median(differences)),
                        "worst_tenth":float(np.quantile(differences,.9)),"worst":max(differences)}})
        print(result[-1],flush=True)
    return result
