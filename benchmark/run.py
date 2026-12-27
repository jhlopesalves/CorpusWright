"""Reproducible benchmark orchestration, aggregate reports and raw checkpoints."""
import argparse
from collections import Counter
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import random
import statistics
import subprocess
import sys
import time
import tomllib

import numpy as np
import scipy
from scipy.stats import chi2

from driver import Driver, ROOT, selection, keyness
from material import fetch, sources
from reference import measures
from reference.inference import wilson

PLAN = tomllib.loads((ROOT / "plan.toml").read_text())
RAW = ROOT / "raw"
RESULTS = ROOT / "results"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT.parent, text=True).strip()


def write_atomic(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(body,ensure_ascii=False,allow_nan=False,indent=2)+"\n")
    os.replace(tmp,path)


def metadata(area):
    return {"schema":1,"area":area,"commit":git("rev-parse","HEAD"),
            "plan_sha256":hashlib.sha256((ROOT/"plan.toml").read_bytes()).hexdigest(),
            "seed":PLAN["seed"],"python":platform.python_version(),"numpy":np.__version__,
            "scipy":scipy.__version__,"machine":platform.platform(),"logical_cpus":os.cpu_count()}


def scalar_check(checks, name, actual, expected):
    equal = actual==expected if expected is None or isinstance(expected,int) else (
        actual is not None and math.isclose(actual,expected,rel_tol=PLAN["relative_tolerance"],abs_tol=1e-12))
    checks.append({"measure":name,"actual":actual,"expected":expected,"equal":equal})


def synthetic_measures(driver):
    rng=random.Random(PLAN["seed"])
    fixtures=[[["a"]], [["alpha","alpha","beta"],["beta"]],
              [[],["alpha","beta"]], [["alpha"]*120,["beta"]*120],
              [[rng.choice(["alpha","beta","gamma","delta"]) for _ in range(140+i)] for i in range(5)]]
    cases=[]
    for idx, texts in enumerate(fixtures):
        driver.call("reset",language="en")
        for j,text in enumerate(texts):
            driver.call("text",path=f"g{j%2}/t{j}.txt",text=" ".join(text))
        overview=driver.build()
        checks=[]
        counts=measures.frequency(texts)
        scalar_check(checks,"tokens",overview["totalTokens"],sum(counts.values()))
        scalar_check(checks,"types",overview["totalTypes"],len(counts))
        scalar_check(checks,"hapax",overview["lexicalSpectrum"]["hapaxCount"],measures.spectrum(texts)[1])
        scalar_check(checks,"gini",overview["balance"]["gini"],measures.gini([len(t) for t in texts if t]))
        scalar_check(checks,"entropy",overview["frequencyConcentration"]["shannonEntropyBits"],measures.entropy(texts))
        nonempty=[t for t in texts if t]
        for point in overview["vocabularyGrowth"]["meanPoints"]:
            scalar_check(checks,f'growth {point["documents"]}',point["types"],measures.growth(nonempty,point["documents"]))
        long=[t for t in texts if len(t)>=100]
        for field, function in [("mattrMedian",measures.mattr),("mtldMedian",measures.mtld)]:
            vals=[v for t in long if (v:=function(t)) is not None]
            scalar_check(checks,field,overview["lexicalSpectrum"][field],statistics.median(vals) if vals else None)
        rows=driver.command("query_frequency_list_command",query={
            "selection":selection(),"query":"","matchMode":"contains","minimumFrequency":1,
            "tokenClass":"all","hideStopwords":False,"groupBy":"surface","caseFold":True,
            "sortKey":"frequency","sortDirection":"desc","offset":0,"limit":100})["items"]
        ranges=measures.text_range(texts)
        for row in rows:
            word=row["token"]
            scalar_check(checks,word+" frequency",row["frequency"],counts[word])
            scalar_check(checks,word+" range",row["documentFrequency"],ranges[word])
            scalar_check(checks,word+" DP",row["dispersion"],measures.dp([t.count(word) for t in texts],[len(t) for t in texts]))
            scalar_check(checks,word+" relative rate",row["ratePerMillion"],measures.relative_rate(counts[word],sum(counts.values())))
        cases.append({"fixture":idx,"checks":checks})
    return {"cases":cases,"failures":sum(not check["equal"] for case in cases for check in case["checks"]),
            "checks":sum(len(case["checks"]) for case in cases)}


def token_examples(driver):
    text = ["well-known", "well‐known", "well‑known", "well–known", "well—known",
            "well\u00adknown", "3,14", "1.000", "dá-lo-ei", "va-t'en", "don't", "don’t"]
    return [{"input":s,"tokens":driver.call("tokenize",text=s)} for s in text]


def k1_cell(driver, groups, language, size, unequal, draws, seed, raw_path):
    eligible=[g for g in groups if len(g["documentIds"]) >= (max(4*size,20) if unequal else 2*size)]
    if not eligible:
        return {"draws":0,"reason":"No eligible subcorpus"}
    rng=np.random.default_rng(seed)
    rows=[]
    if raw_path.exists():
        rows=json.loads(raw_path.read_text())
    if len(rows)>draws:
        raise ValueError("Cannot reduce existing draw checkpoint")
    started=time.perf_counter()
    for index in range(draws):
        group=eligible[index%len(eligible)]
        shuffled=rng.permutation(group["documentIds"]).tolist()
        a,b=shuffled[:size],shuffled[size:] if unequal else shuffled[size:2*size]
        if index<len(rows):
            if rows[index]["a"]!=a or rows[index]["b"]!=b:
                raise ValueError("Checkpoint draw differs")
            continue
        start=time.perf_counter()
        result=keyness(driver,a,b,language)
        terms=result["rows"]
        intervals=[r for r in terms if r["low"] is not None and r["high"] is not None]
        p_values=chi2.sf([r["evidence"] for r in terms],1)
        rows.append({"draw":index,"a":a,"b":b,"group":group["name"],
                     "eligible":len(terms),"keys":sum(r["isKey"] for r in terms),
                     "intervals":len(intervals),
                     "outside":sum(r["low"]>1 or r["high"]<1 for r in intervals),
                     "raw_p":[int(np.count_nonzero(p_values<q)) for q in [.05,.01,.001]],
                     "seconds":time.perf_counter()-start})
        if index%10==0 or index==draws-1:
            write_atomic(raw_path,rows)
    families=sum(row["keys"]>0 for row in rows)
    eligible_count=sum(row["eligible"] for row in rows)
    defined=sum(row["intervals"] for row in rows)
    upper=wilson(families,len(rows))[1]
    return {"draws":len(rows),"subcorpora":len(eligible),"tested_words":eligible_count,
            "families_with_key":families,"family_rate":families/len(rows),
            "family_wilson":wilson(families,len(rows)),
            "criterion_met":families/len(rows)<=PLAN["false_family_limit"] and upper<PLAN["false_family_upper_limit"],
            "mean_false_keys":sum(row["keys"] for row in rows)/len(rows),
            "median_false_keys":statistics.median(row["keys"] for row in rows),
            "worst_tenth_false_keys":float(np.quantile([row["keys"] for row in rows],.9)),
            "worst_false_keys":max(row["keys"] for row in rows),
            "defined_intervals":defined,"coverage":1-sum(row["outside"] for row in rows)/defined if defined else None,
            "withheld":eligible_count-defined,"raw_p_count":[sum(row["raw_p"][i] for row in rows) for i in range(3)],
            "seconds":sum(row["seconds"] for row in rows),"elapsed_seconds":time.perf_counter()-started}


def k1(driver, args):
    outcomes=[]
    for source in sources():
        if source["kind"]!="package" or source["corpus"] not in PLAN["development"]:
            continue
        if args.corpus and source["corpus"]!=args.corpus:
            continue
        path=fetch(source)
        driver.load(source,path)
        groups=driver.command("query_document_groups_command")
        for unequal,sizes in [(False,PLAN["protocol"]["sizes_equal"]),(True,PLAN["protocol"]["sizes_unequal"])]:
            for size in sizes:
                seed=PLAN["seed"]+size+1000*unequal
                draws=args.draws or (30 if args.pilot else PLAN["protocol"]["family_draws"])
                name=f'{source["corpus"]}-{int(unequal)}-{size}'
                raw=RAW/"K1"/(name+".json")
                if raw.exists() and not args.resume:
                    raise ValueError(f"Raw checkpoint exists: {name}; use --resume.")
                value=k1_cell(driver,groups,source["language"],size,unequal,draws,seed,raw)
                value.update(corpus=source["corpus"],source_sha256=source["sha256"],size=size,
                             unequal=unequal,seed=seed,material="development")
                outcomes.append(value)
                print(json.dumps(value),flush=True)
                write_atomic(RAW/"K1-progress.json",outcomes)
    return outcomes


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--quick",action="store_true")
    p.add_argument("--area",choices=sorted(PLAN["experiment"]))
    p.add_argument("--resume",action="store_true")
    p.add_argument("--list",action="store_true")
    p.add_argument("--pilot",action="store_true")
    p.add_argument("--draws",type=int)
    p.add_argument("--corpus")
    p.add_argument("--driver",type=Path,default=ROOT.parent/"target/release/corpuswright-benchmark")
    a=p.parse_args()
    if a.list:
        for name,spec in PLAN["experiment"].items():
            print(f'{name}: {spec["question"]}')
        return
    with Driver(a.driver) as driver:
        if a.quick or a.area=="M1":
            result=synthetic_measures(driver)
            print(json.dumps(result,indent=2,ensure_ascii=False))
            if a.quick:
                if result["failures"]:
                    sys.exit(1)
                return
            write_atomic(RAW/"M1-synthetic.json",{**metadata("M1"),"result":result})
        elif a.area=="U1":
            print(json.dumps(token_examples(driver),ensure_ascii=False))
        elif a.area=="K1":
            result=k1(driver,a)
            write_atomic(RAW/"K1-aggregate.json",{**metadata("K1"),"cells":result})
        else:
            p.error("This experiment runner is not yet implemented")
    

if __name__=="__main__":
    main()
