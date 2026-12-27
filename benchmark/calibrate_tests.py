"""Compare the current likelihood-ratio reference with a finite-text t reference.

The statistic is unchanged. Candidate b uses a two-sided t tail for the
signed square root of the likelihood ratio, with min(n_a,n_b)-1 degrees
of freedom. This is a candidate, not a theoretically exact null law.
Permutation resolution is assessed for the entire tested family; using
only screened words as the multiplicity denominator is not permitted.
"""
import argparse
import json
import math
import time
import tomllib
from pathlib import Path

import numpy as np
from scipy.stats import t

from driver import Driver, ROOT, keyness
from material import sources, fetch
from keyness_experiments import corpus_counts, matrix
from reference.inference import bh, wilson, paired_bootstrap
from run import PLAN, write_atomic


def tests(evidence, a, b, cap=None):
    evidence=np.maximum(0,np.asarray(evidence))
    from scipy.stats import chi2
    old=bh(chi2.sf(evidence,1)) < .01
    degrees=min(a,b)-1
    if cap is not None:degrees=min(cap,degrees)
    finite=bh(2*t.sf(np.sqrt(evidence),degrees)) < .01
    return old,finite


def summary(rows,seed):
    n=len(rows)
    out={}
    for k in ("current","finite_t"):
        false=sum(r[k]>0 for r in rows)
        out[k]={"families":false,"draws":n,"rate":false/n,
                "wilson":wilson(false,n),
                "criterion":false/n<=.02 and wilson(false,n)[1]<.03,
                "mean":float(np.mean([r[k] for r in rows])),
                "median":float(np.median([r[k] for r in rows])),
                "worst_tenth":float(np.quantile([r[k] for r in rows],.9)),
                "worst":max(r[k] for r in rows)}
    out["paired_finite_minus_current"]=paired_bootstrap(
        [int(r["current"]>0) for r in rows],
        [int(r["finite_t"]>0) for r in rows],seed)
    out["permutation_resolution"]={
        "comparisons_floor_can_exclude_all":sum(r["permutation_no_discovery"] for r in rows),
        "min_shuffles_single_discovery":max(r["single_discovery_shuffles"] for r in rows),
        "max_screened":max(r["current"] for r in rows),
        "median_comparison_seconds":float(np.median([r["seconds"] for r in rows])),
    }
    return out


def null(driver, source, draws, partition):
    cap=None if partition=="development" else tomllib.loads((ROOT/"part-c-selection.toml").read_text())["finite_reference"]["cap"]
    driver.load(source,fetch(source))
    catalogue=driver.command("query_document_groups_command")
    for unequal,sizes in [(False,PLAN["protocol"]["sizes_equal"]),(True,PLAN["protocol"]["sizes_unequal"])]:
        for size in sizes:
            path=ROOT/"raw"/"C-tests"/partition/f"{source['corpus']}-{int(unequal)}-{size}.json"
            groups=[g for g in catalogue if len(g["documentIds"]) >=
                    (max(4*size,20) if unequal else 2*size)]
            if not groups:continue
            seed=PLAN["seed"]+size+1000*unequal
            rng=np.random.default_rng(seed)
            prior=json.loads(path.read_text())["rows"] if path.exists() else []
            rows=list(prior)
            for draw in range(draws):
                ids=rng.permutation(groups[draw%len(groups)]["documentIds"]).tolist()
                a,b=ids[:size],ids[size:] if unequal else ids[size:2*size]
                if draw<len(prior):continue
                start=time.perf_counter()
                result=keyness(driver,a,b,source["language"])
                current,finite=tests([r["evidence"] for r in result["rows"]],len(a),len(b),cap)
                m=len(current)
                if int(current.sum())!=result["keyWords"]:
                    raise ValueError("Independent chi-square/BH does not reproduce core")
                # Exact randomisation p >= 1 / binomial(n,n_a).
                # If even all screened words at the minimum cannot satisfy
                # BH with the full family, candidate c cannot discover any.
                deals=math.comb(len(a)+len(b),len(a))
                screened=int(current.sum())
                rows.append(dict(draw=draw,current=screened,finite_t=int(finite.sum()),
                                 tested=m,smaller=min(len(a),len(b)),larger=max(len(a),len(b)),
                                 permutation_no_discovery=(not screened or
                                   deals*screened<=100*m),
                                 single_discovery_shuffles=100*m,
                                 seconds=time.perf_counter()-start))
                if draw%20==0 or draw==draws-1:
                    write_atomic(path,dict(corpus=source["corpus"],partition=partition,size=size,
                                           unequal=unequal,seed=seed,source_sha256=source["sha256"],
                                           rows=rows))
            result=json.loads(path.read_text())
            result["summary"]=summary(rows,seed)
            write_atomic(path,result)
            print(path.name,result["summary"],flush=True)


def planted(driver,source,draws,cap=None):
    lengths,data,_,groups,_=corpus_counts(driver,source)
    for size in PLAN["protocol"]["sizes_equal"]:
        if cap is not None and size-1<=cap:continue
        eligible=[g for g in groups.values() if len(g)>=2*size]
        if not eligible:continue
        for ratio in PLAN["experiment"]["K3"]["ratios"]:
            path=ROOT/"raw"/"C-tests"/("planted" if cap is None else "planted-capped")/f"{source['corpus']}-{size}-{ratio}.json"
            if path.exists():continue
            seed=PLAN["seed"]+size
            rng=np.random.default_rng(seed)
            rows=[]
            for i in range(draws):
                ids=rng.choice(eligible[i%len(eligible)],2*size,replace=False)
                n=lengths[ids]
                counts=data[:,ids].copy()
                counts=counts[(counts.sum(axis=1)>=20)&((counts>0).sum(axis=1)>=5)]
                truth=np.ones(len(counts),dtype=bool)
                chosen=rng.choice(len(counts),size=max(1,len(counts)//10),replace=False) if len(counts) else []
                counts[chosen,size:]=rng.binomial(counts[chosen,size:],1/ratio)
                truth[chosen]=False
                result=matrix(driver,n,np.arange(2*size)<size,counts)
                idx=[r["index"] for r in result["rows"]]
                current,finite=tests([r["row"]["evidence"] for r in result["rows"]],size,size,cap)
                actual=truth[idx]
                rows.append(dict(planted=int((~truth).sum()),current=int(current.sum()),
                                 finite_t=int(finite.sum()),
                                 current_true=int((current&~actual).sum()),
                                 finite_t_true=int((finite&~actual).sum()),
                                 current_false=int((current&actual).sum()),
                                 finite_t_false=int((finite&actual).sum())))
            write_atomic(path,dict(corpus=source["corpus"],size=size,ratio=ratio,seed=seed,
                                   rows=rows,draws=draws))
            print(path.name,flush=True)


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--partition",choices=["development","planted","held_out"],required=True)
    p.add_argument("--corpus",required=True)
    p.add_argument("--draws",type=int,required=True)
    p.add_argument("--cap",type=int)
    p.add_argument("--executable",type=Path,default=ROOT.parent/"target/release/corpuswright-benchmark")
    args=p.parse_args()
    if args.corpus not in PLAN["held_out" if args.partition=="held_out" else "development"]:raise ValueError("Wrong partition")
    with Driver(args.executable) as driver:
        source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]==args.corpus)
        (planted if args.partition=="planted" else null)(
            driver,source,args.draws,*((args.cap,) if args.partition=="planted" else (args.partition,)))


if __name__=="__main__":main()
