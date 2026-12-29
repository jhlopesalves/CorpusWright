"""Part C development comparison of normal and leave-one-text-out intervals.

The synthetic M3 draws are reproduced with the original seeds. The K1
draws use exactly the grouping and seed in plan.toml. Only the named
development corpora may be used to select a procedure.
"""
import argparse
import json
import math
import tomllib
from pathlib import Path

import numpy as np
from scipy.stats import t

from driver import Driver, ROOT
from keyness_experiments import corpus_counts
from material import sources, fetch
from reference.inference import cluster_ratio_interval, wilson
from run import PLAN, write_atomic, metadata

MINIMUMS = [2, 3, 5, 10, 20, 40, 50, 200]
SHARES = [1., .75, .5, .25]


def components(y, exposure):
    total = y.sum(axis=-1)
    denominator = exposure.sum()
    with np.errstate(divide="ignore", invalid="ignore"):
        log = np.log(total / denominator)
        normal = len(exposure)/(len(exposure)-1)*np.sum(
            (y / total[..., None] - exposure/denominator)**2, axis=-1)
        deletion = np.log((total[..., None]-y)/(denominator-exposure))
        jack = (len(exposure)-1)*np.var(deletion, axis=-1)
        share = y.max(axis=-1)/total
    return log, normal, jack, share, deletion


def candidate_intervals(a, na, b, nb, truth, same=False, partial=False):
    la, va, ja, sa, da = components(a, na)
    lb, vb, jb, sb, db = components(b, nb)
    with np.errstate(divide="ignore", invalid="ignore"):
        if same:
            n = len(na)
            variance = n/(n-1)*np.sum((a/a.sum(axis=-1)[..., None] -
                                     b/b.sum(axis=-1)[..., None])**2, axis=-1)
            jvariance = (n-1)*np.var(da-db, axis=-1)
            df = n-1
        else:
            variance = va+vb
            jvariance = ja+jb
            df = jvariance**2/(ja**2/(len(na)-1)+jb**2/(len(nb)-1))
        observed = la-lb
        normal_ok = np.isfinite(observed)&np.isfinite(variance)&(variance>0)&(not partial)
        jack_ok = np.isfinite(observed)&np.isfinite(jvariance)&(jvariance>0)&(not partial)
        normal_hit = np.abs(observed-np.log(truth)) <= 1.96*np.sqrt(variance)
        jack_hit = np.abs(observed-np.log(truth)) <= t.ppf(.975,df)*np.sqrt(jvariance)
    return [(normal_ok,normal_hit),(jack_ok,jack_hit)], np.maximum(sa,sb)


def summarize(rows, seed):
    # Comparison is the resampling unit, not every word within it.
    out = {}
    for name, values in rows.items():
        x, n, eligible = np.asarray(values).T
        if n.sum():
            rate, interval = cluster_ratio_interval(x,n,seed)
            coverage = x[n>0]/n[n>0]
            out[name] = dict(coverage=rate,interval=interval,defined=int(n.sum()),
                             withheld=int(eligible.sum()-n.sum()),
                             median=float(np.median(coverage)),
                             worst_tenth=float(np.quantile(coverage,.1)),
                             worst=float(coverage.min()))
        else:
            out[name] = dict(coverage=None,interval=None,defined=0,
                             withheld=int(eligible.sum()))
    return out


def append_candidates(rows, variants, share, size, eligible, frozen=None):
    # Baseline and final only on held-out corpora.
    for name,(ok,hit) in zip(("normal","jackknife"),variants):
        if frozen is None or name=="normal" or frozen==name:
            rows.setdefault(name,[]).append([int(np.sum(ok&hit)),int(ok.sum()),eligible])
    ok, hit = variants[1]
    for minimum in MINIMUMS:
        for cap in SHARES:
            name=f"jackknife-{minimum}-{cap}"
            if frozen is not None and frozen != name:
                continue
            valid = ok & (share<=cap) & (size>=minimum)
            rows.setdefault(name,[]).append(
                [int(np.sum(valid&hit)),int(valid.sum()),eligible])


def k1(driver, source, draws, partition):
    frozen = None
    if partition=="held_out":
        frozen=tomllib.loads((ROOT/"part-c-selection.toml").read_text())["keyness_interval"]
    driver.load(source, fetch(source))
    catalogue = driver.command("query_document_groups_command")
    lengths, data, _, _, _ = corpus_counts(driver,source)
    folder = ROOT/"raw"/"C-intervals"/partition
    for unequal, sizes in [(False,PLAN["protocol"]["sizes_equal"]),(True,PLAN["protocol"]["sizes_unequal"])]:
        for size in sizes:
            path=folder/f"{source['corpus']}-{int(unequal)}-{size}.json"
            prior = json.loads(path.read_text()) if path.exists() else None
            if prior and prior["draws"] >= draws:
                continue
            groups=[g for g in catalogue if len(g["documentIds"]) >=
                    (max(4*size,20) if unequal else 2*size)]
            if not groups:
                continue
            seed=PLAN["seed"]+size+1000*unequal
            rng=np.random.default_rng(seed)
            rows=prior["rows"] if prior else {}
            for draw in range(draws):
                ids=rng.permutation(groups[draw%len(groups)]["documentIds"])
                a,b=ids[:size],ids[size:] if unequal else ids[size:2*size]
                if prior and draw<prior["draws"]:
                    continue
                A,B=data[:,a],data[:,b]
                eligible=(A.sum(axis=1)+B.sum(axis=1)>=20)&(
                    (A>0).sum(axis=1)+(B>0).sum(axis=1)>=5)
                variants,share=candidate_intervals(A[eligible],lengths[a],
                                                  B[eligible],lengths[b],1.)
                append_candidates(rows,variants,share,size,int(eligible.sum()),frozen)
            result=dict(corpus=source["corpus"],partition=partition,size=size,
                        unequal=unequal,seed=seed,draws=draws,
                        source_sha256=source["sha256"],summary=summarize(rows,seed),rows=rows)
            write_atomic(path,result)
            print(path.name,{k:v["coverage"] for k,v in result["summary"].items()
                            if k in ("normal","jackknife","jackknife-10-0.5")},flush=True)


def m3(draws, sizes=None, folder=None):
    # Preserve the exact generator in ngrams.coverage, including the RNG
    # consumption of token permutations which does not change counts.
    folder = folder or ROOT/"raw"/"C-intervals"/"synthetic"
    for size in sizes or PLAN["experiment"]["M3"]["sizes"]:
        for design in PLAN["experiment"]["M3"]["designs"]:
            for concentrated in (False,True):
                path=folder/f"{size}-{design}-{int(concentrated)}.json"
                if path.exists():continue
                # Same seed rule as run.py.
                seed=PLAN["seed"]+size
                rng=np.random.default_rng(seed)
                rows, rate_rows={},{}
                for draw in range(draws):
                    ntexts=size if design=="same" else 2*size
                    factor=rng.choice([0.,2.],size=ntexts) if concentrated else np.ones(ntexts)
                    a,b=[],[]
                    for mult in factor:
                        count=rng.multinomial(100,[.02*mult,.04*mult,1-.06*mult])
                        tokens=np.repeat([0,1,2],count)
                        rng.shuffle(tokens)
                        a.append(count[0]);b.append(count[1])
                    A=np.array(a[:size])[None,:]
                    B=np.array(b[size:] if design=="disjoint" else b)[None,:]
                    na,nb=np.full(A.shape[1],100),np.full(B.shape[1],100)
                    # M3 estimates beta/alpha.
                    variants,share=candidate_intervals(B,nb,A,na,2.,
                                                       same=design=="same",partial=design=="partial")
                    append_candidates(rows,variants,share,size,1)
                    log,v,j,s,_=components(A,na)
                    candidates=[(np.isfinite(log)&(v>0),np.abs(log-math.log(.02))<=1.96*np.sqrt(v)),
                                (np.isfinite(log)&np.isfinite(j)&(j>0),
                                 np.abs(log-math.log(.02))<=t.ppf(.975,size-1)*np.sqrt(j))]
                    append_candidates(rate_rows,candidates,s,size,1)
                def summary(r):
                    return {k:dict(defined=sum(v[1] for v in vals),
                                   covered=sum(v[0] for v in vals),
                                   coverage=sum(v[0] for v in vals)/sum(v[1] for v in vals)
                                   if sum(v[1] for v in vals) else None,
                                   interval=wilson(sum(v[0] for v in vals),sum(v[1] for v in vals))
                                   if sum(v[1] for v in vals) else None,
                                   withheld=draws-sum(v[1] for v in vals)) for k,vals in r.items()}
                write_atomic(path,dict(size=size,design=design,concentrated=concentrated,
                                       draws=draws,seed=seed,ratio=summary(rows),
                                       rate=summary(rate_rows),rows=rows,rate_rows=rate_rows))
                print(path.name, flush=True)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--partition",choices=["development","held_out","synthetic"],required=True)
    parser.add_argument("--corpus")
    parser.add_argument("--draws",type=int,required=True)
    parser.add_argument("--executable",type=Path,default=ROOT.parent/"target/release/corpuswright-benchmark")
    args=parser.parse_args()
    if args.partition=="synthetic":
        m3(args.draws)
        return
    with Driver(args.executable) as driver:
        for source in sources():
            if source["kind"]!="package" or source["corpus"] not in PLAN[args.partition]:continue
            if args.corpus and source["corpus"]!=args.corpus:continue
            k1(driver,source,args.draws,args.partition)


if __name__=="__main__":
    main()
