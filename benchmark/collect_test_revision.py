"""Collect paired test revision results without publishing sampled document IDs."""
import json
from pathlib import Path
import numpy as np
from reference.inference import cluster_ratio_interval, paired_bootstrap, wilson
from revise_keyness_tests import METHODS, BANDS, PLAN_REVISION, summarise
from driver import ROOT
from run import metadata, write_atomic


def compact(path):
    d=json.loads(path.read_text())
    rows=d.pop("rows")
    return compact_rows(d,rows)


def compact_rows(d, rows):
    d["summary"]=summarise(rows,d["seed"],d["ratio"])
    d["comparisons"]=len(rows)
    d["smaller_range"]=[min(r["a_texts"] for r in rows),max(r["a_texts"] for r in rows)]
    d["larger_range"]=[min(r["b_texts"] for r in rows),max(r["b_texts"] for r in rows)]
    d["total_words_compared"]=sum(r["tested"] for r in rows)
    d["total_one_side_eligible"]=sum(r["one_side_eligible"] for r in rows)
    d["total_interval_available"]=sum(r["interval_available"] for r in rows)
    d["seconds"]=sum(r["seconds"] for r in rows)
    # f cannot mark a one-sided word; a separate likelihood rule is disjoint.
    # Even when both individual errors pass, report the false family of their union.
    assert all(r["methods"][3]["one_side"]==0 for r in rows)
    union=[r["methods"][3]["false"]+r["methods"][4]["false"] for r in rows]
    false=sum(v>0 for v in union)
    bounds=wilson(false,len(rows))
    d["f_plus_one_side"]={"false_families":false,"draws":len(rows),"family_rate":false/len(rows),
                           "family_wilson":bounds,"criterion":bool(false/len(rows)<=PLAN_REVISION["family_limit"] and bounds[1]<PLAN_REVISION["family_wilson_upper_limit"])}
    d["comparisons_per_method"]={}
    base=[r["methods"][0] for r in rows]
    for j,method in enumerate(METHODS):
        if j==0: continue
        candidate=[r["methods"][j] for r in rows]
        difference={"false_family":paired_bootstrap([int(r["false"]>0) for r in base],
                                                    [int(r["false"]>0) for r in candidate],d["seed"])}
        if d["ratio"]>1:
            den=np.asarray([r["planted"] for r in rows])
            num=np.asarray([r["recovered"] for r in candidate])-np.asarray([r["recovered"] for r in base])
            difference["recovery"]={}
            for key,n,x in [("all",den.sum(axis=1),num.sum(axis=1)),
                            *[(band,den[:,i],num[:,i]) for i,band in enumerate(BANDS)]]:
                difference["recovery"][key]=cluster_ratio_interval(x,n,d["seed"]) if n.sum() else None
        d["comparisons_per_method"][method]=difference
    return d


def main():
    root=ROOT/"raw/C-test-revision"
    out={"plan":PLAN_REVISION,"null":[],"planted":[],"availability":[]}
    for tag in ("null","planted"):
        for p in sorted((root/tag).glob("*.json")):
            out[tag].append(compact(p))
    audits=[]
    for path in sorted((root/"direction").glob("*.json")):
        d=json.loads(path.read_text())
        if "summary" not in d:continue
        audit={"cell":path.name,"exact_prior_match":d["exact_prior_match"],
               "comparisons":len(d["rows"]),"summary":d["summary"]}
        audits.append(audit)
    out["planted_direction_audit"]=audits
    for size in PLAN_REVISION["sizes"]:
        for unequal in (False,True):
            null=[r for r in out["null"] if r["size"]==size and r["unequal"]==unequal]
            power=[r for r in out["planted"] if r["size"]==size and r["unequal"]==unequal and r["ratio"]==4]
            cells=[]
            for corpus in PLAN_REVISION["development"]:
                n=next((r for r in null if r["corpus"]==corpus),None)
                p=next((r for r in power if r["corpus"]==corpus),None)
                if not n:
                    cells.append({"corpus":corpus,"status":"not measured: no eligible group"})
                elif not p or p["comparisons"]<PLAN_REVISION["initial_power_draws"]:
                    cells.append({"corpus":corpus,"status":"unfinished"})
                else:
                    f=p["summary"]["f"]
                    cells.append({"corpus":corpus,"null_draws":n["comparisons"],"null_criterion":n["summary"]["f"]["family_criterion"],
                                  "power_draws":p["comparisons"],"power":f["all"]["recovery"],
                                  "power_criterion":f["power_criterion"],"power_decided":f["power_decided"]})
            out["availability"].append({"size":size,"unequal":unequal,"cells":cells})
    write_atomic(ROOT/"results/part-c/keyness-test-revision.json",{**metadata("C-S2-revision"),"result":out})
    print(len(out["null"]),len(out["planted"]),len(out["availability"]))


if __name__=="__main__":main()
