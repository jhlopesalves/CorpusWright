"""Frequency, range and concentration bands on a fixed prefix of null draws."""
from collections import Counter,defaultdict
import json

import numpy as np

from driver import Driver,ROOT,keyness
from material import fetch,sources
from corpora import tokenised
from reference.inference import cluster_ratio_interval,wilson
from run import PLAN,RAW,write_atomic


def run(driver,source,draws=30):
    stream=list(tokenised(driver,source))
    counts=[Counter(words) for _,words in stream]
    # Sparse store; no allocation proportional to vocabulary times corpus size.
    occurrences=defaultdict(dict)
    for i,doc in enumerate(counts):
        for term,count in doc.items():occurrences[term][i]=count
    driver.load(source,fetch(source))
    output_path=RAW/"K1-bands"/(source["corpus"]+".json")
    result=json.loads(output_path.read_text()) if output_path.exists() else []
    done={row["cell"] for row in result}
    for file in sorted((RAW/"K1").glob(source["corpus"]+"-*.json")):
        if file.stem.endswith(("pilot","jackknife")) or file.stem in done:continue
        rows=json.loads(file.read_text())[:draws]
        if not rows:continue
        by_band=defaultdict(list)
        unmatched=0
        for r in rows:
            output=keyness(driver,r["a"],r["b"],source["language"])
            selected=set(r["a"]+r["b"])
            cells=defaultdict(Counter)
            for word in output["rows"]:
                total=word["a"]["occurrences"]+word["b"]["occurrences"]
                span=word["a"]["texts"]+word["b"]["texts"]
                dist=occurrences[word["word"]]
                observed=[v for k,v in dist.items() if k in selected]
                if sum(observed)!=total:unmatched+=1
                largest=max(observed,default=0)/total if observed and sum(observed)==total else None
                values={"frequency":(total,PLAN["protocol"]["frequency_bands"]),
                        "range":(span,PLAN["protocol"]["range_bands"])}
                if largest is not None:values["largest_share"]=(largest,PLAN["protocol"]["concentration_bands"])
                for name,(value,edges) in values.items():
                    band=int(np.searchsorted(edges,value,side="right"))
                    row=cells[(name,band)]
                    row["tested"]+=1
                    if word["isKey"]:row["keys"]+=1
                    if word["low"] is not None and word["high"] is not None:
                        row["defined"]+=1
                        row["covered"]+=word["low"]<=1<=word["high"]
            for key in set(by_band)|set(cells):
                if key not in by_band:by_band[key]=[{}]*(r["draw"] if isinstance(r.get("draw"),int) else 0)
                by_band[key].append(dict(cells[key]))
        summary=[]
        for (name,band),rs in sorted(by_band.items()):
            n=len(rs)
            false=sum(r.get("keys",0)>0 for r in rs)
            defined=[r.get("defined",0) for r in rs]
            covered=[r.get("covered",0) for r in rs]
            tested=sum(r.get("tested",0) for r in rs)
            summary.append({"band":name,"index":band,"draws":n,"tested":tested,"false_families_in_band":false,
                            "wilson":wilson(false,n),"covered":cluster_ratio_interval(covered,defined,PLAN["seed"]) if sum(defined) else None,
                            "withheld":tested-sum(defined),"false_keys":sum(r.get("keys",0) for r in rs)})
        result.append({"cell":file.stem,"draws":len(rows),"unmatched_for_concentration":unmatched,"bands":summary})
        write_atomic(output_path,result)
        print(file.stem,len(rows),"unmatched",unmatched,flush=True)
    return result


if __name__=="__main__":
    with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
        for source in sources():
            if source["kind"]=="package" and source["corpus"] in PLAN["development"]:
                write_atomic(RAW/"K1-bands"/(source["corpus"]+".json"),run(driver,source))
