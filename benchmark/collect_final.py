"""Generate compact final records from actual full-run outputs.

Missing outputs are explicit rather than filled with old measurements.
No raw text, sentences, paths or individual draw rows enter the records.
"""
from pathlib import Path
import json
from collect import (collect_t1,collect_t2,collect_t3,collect_k23,collect_k6,
                     small_directory,read,files,ratio,distribution)
from run import ROOT,PLAN,metadata,write_atomic
from reference.inference import cluster_ratio_interval
import numpy as np

RAW=ROOT/"raw"

def simple(name):
    data=read(RAW/(name+".json"))
    if isinstance(data,dict):return {k:v for k,v in data.items() if k not in ("raw","rows")}
    return data

def safe_annotation(r):
    # Retain metrics, not examples with source sentences.
    if isinstance(r,dict):
        return {k:safe_annotation(v) for k,v in r.items()
                if k not in {"rows","errors","examples","sentences","contexts","raw","common_errors"}}
    if isinstance(r,list):return [safe_annotation(x) for x in r]
    return r

def heldout_annotation():
    return {p.stem:safe_annotation(read(p)["results"]) for p in files("U2/*.json")}

def m2():
    out={}
    for p in files("M2/*.json")+files("M2-heldout/*.json"):
        item=read(p)
        for q in item.get("queries",[]) if isinstance(item,dict) else ():
            for chance in q.get("chance",{}).values():
                chance["distribution"]=distribution(chance.pop("draw_rates",[]),loss=True)
        out[p.parent.name+":"+p.stem]=item
    return {"exact":read(RAW/"M2-exact.json")["result"],"corpora":out}

def k7():
    result={}
    for p in files("K7-simulation/*.json"):
        d=read(p)
        result[p.stem]=[{k:v for k,v in cell.items() if k!="rows"}|{
            "withheld":sum(r.get("withheld",0) for r in cell["rows"]),
            "defined":sum(r.get("defined",0) for r in cell["rows"]),
            "rmse":distribution([r.get("rmse") for r in cell["rows"]],loss=True)
        } for cell in d]
    halves={}
    for path in files("K7/*.json"):
        rows=read(path)["result"]
        halves[path.stem]={"draws":len(rows),"words":sum(r["words"] for r in rows),
                          "withheld":sum(r.get("withheld",0) for r in rows),
                          "observed_rmse":distribution([r["observed_rmse"] for r in rows],loss=True),
                          "shrunken_rmse":distribution([r["shrunken_rmse"] for r in rows],loss=True),
                          "other_half_inside_parameter_interval":sum(r["other_half_inside_parameter_interval"] for r in rows)}
    return {"real_halves":halves,"simulated_truth":result}

def k8():
    result={}
    for path in files("K8/*.json"):
        raw=read(path)
        record=raw.get("result",raw)
        refits=record.pop("independent_refits",[])
        record["independent_refits_distribution"]=distribution(refits,loss=True)
        record["independent_refits_count"]=len(refits)
        result[path.stem]=record
    return result

def k9():
    result={"null":small_directory("K9"),"dependence":small_directory("K9-dependence"),"sensitivity":{}}
    from collections import defaultdict
    from reference.inference import paired_bootstrap
    for path in files("K9-extra/*.json"):
        extra=read(path)
        extra["planted"]=[{k:v for k,v in row.items() if k!="rows"} for row in extra.get("planted",[])]
        influence=extra.get("influence",{})
        if "rows" in influence:influence["lost_distribution"]=distribution([r["lost"] for r in influence.pop("rows")],loss=True)
        tags=extra.get("annotation_error",{})
        if "rows" in tags:
            groups=defaultdict(list)
            for row in tags.pop("rows"):groups[tuple(row["genres"])].append(row)
            tags["pairs"]=[{"genres":g,"draws":len(rows),
                            "before_any":sum(r["before"]>0 for r in rows),
                            "after_any":sum(r["after"]>0 for r in rows),
                            "new_keys":distribution([r["new_keys"] for r in rows],loss=True),
                            "paired_difference":paired_bootstrap([int(r["before"]>0) for r in rows],
                                                                  [int(r["after"]>0) for r in rows],PLAN["seed"])}
                           for g,rows in groups.items()]
        result["sensitivity"][path.stem]=extra
    return result

def k1():
    cells={}
    for p in files("K1-aggregate-*.json"):
        if p.stem=="K1-aggregate-all":continue
        rows=read(p)["cells"]
        for cell in rows:
            available=not (cell["unequal"] and 20<=cell["size"]<40)
            cell["final_test_available"]=available
            if not available:
                # The original pre-withholding measurement is retained, not
                # reclassified as success. All p-values now absent in this cell.
                cell["final_test_status"]="Withheld after reserved comparison"
        cells[p.stem.removeprefix("K1-aggregate-")]=rows
    return {"cells":cells,"bands":{p.stem:read(p) for p in files("K1-bands/*.json")}}

def final():
    out=ROOT/"results"/"final"
    sources={
        "T1":lambda:collect_t1()|{"error_types":read(RAW/"T1-error-types.json")},"T2":collect_t2,"T3":collect_t3,"T4":lambda:simple("T4"),
        "U1":lambda:{"treebanks":{p.stem:safe_annotation(read(p)["boundaries"]) for p in files("U1-U3/*.json")},
                     "typographic_hyphens":read(RAW/"U1-hyphens.json")},
        "U2":lambda:{"treebanks":heldout_annotation(),"human_sheet":"not measured"},
        "U3":lambda:{p.stem:safe_annotation(read(p)["contractions"]) for p in files("U1-U3/*.json")},
        "U4":lambda:{"published":small_directory("U4"),"regenerated":small_directory("C-U4-regenerated"),
                     "proposed_storage":small_directory("C-lemma-cost")},
        "M1":lambda:{"synthetic":read(RAW/"M1-synthetic.json")["result"],"whole":small_directory("M1")},
        "M2":m2,
        "M3":lambda:{"exact":read(RAW/"M3-exact.json")["result"],"simulation":[read(p)["result"] for p in files("M3/*.json")]},
        "K1":k1,
        "K2":lambda:collect_k23("K2"),"K3":lambda:collect_k23("K3"),
        "K4":lambda:small_directory("K4"),"K5":lambda:small_directory("K5"),"K6":lambda:collect_k6()|{
            "direction_safeguard":{
                p.stem:{"opposed":sum(len(r["opposite"]) for r in read(p)["comparisons"]),
                        "would_be_key":sum(w.get("would_be_key",False) for r in read(p)["comparisons"] for w in r["opposite"]),
                        "opposed_key":sum(w["key"] for r in read(p)["comparisons"] for w in r["opposite"])}
                for p in files("K6/*.json")
            }},
        "K7":k7,"K8":k8,
        "K9":k9,
        "X1":lambda:small_directory("X1"),"X2":lambda:simple("X2"),
        "X3":lambda:{p.stem:read(p) for p in files("X3-*.json")},
    }
    for area,fn in sources.items():
        try:
            value=fn()
            if not value:raise ValueError("No final records")
            core_revision=("2a144c9" if area in {"T1","T2","T3","T4","U1","U2","U3","U4","M1","M2"} else "3541caa")
            write_atomic(out/(area+".json"),{**metadata(area),"core_commit":core_revision,"result":value})
            print(area,"written",flush=True)
        except (OSError,KeyError,ValueError) as err:
            print(area,"incomplete",type(err).__name__,str(err),flush=True)

if __name__=="__main__":final()
