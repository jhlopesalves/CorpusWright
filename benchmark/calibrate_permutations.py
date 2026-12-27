"""Cost and resolution witness for screened text permutation tests.

A 1000-shuffle pilot cannot qualify the permutation candidate at 1% over
thousands of words. The exact floor and the number of feasible draws are
reported, rather than treating no discoveries as successful calibration.
"""
import argparse, math, time
from pathlib import Path
import numpy as np
from driver import Driver,ROOT
from material import sources
from keyness_experiments import corpus_counts,matrix
from reference.inference import bh
from run import PLAN,write_atomic

def run(driver,source,draws):
    lengths,data,_,groups,_=corpus_counts(driver,source)
    out=[]
    for size in (20,40):
        possible=[g for g in groups.values() if len(g)>=2*size]
        if not possible:continue
        rng=np.random.default_rng(PLAN["seed"]+size)
        ids=rng.choice(possible[0],2*size,replace=False)
        n=lengths[ids]
        y=data[:,ids]
        y=y[(y.sum(axis=1)>=20)&((y>0).sum(axis=1)>=5)].copy()
        chosen=rng.choice(len(y),max(1,len(y)//10),replace=False)
        truth=np.zeros(len(y),dtype=bool);truth[chosen]=True
        y[chosen,size:]=rng.binomial(y[chosen,size:],.25)
        side=np.arange(2*size)<size
        start=time.perf_counter()
        actual=matrix(driver,n,side,y)["rows"]
        screen=[r for r in actual if r["row"]["isKey"]]
        m=len(actual)
        idx=[r["index"] for r in screen]
        observed=np.array([r["row"]["evidence"] for r in screen])
        hits=np.zeros(len(screen),dtype=int)
        for i in range(draws):
            if not screen:break
            result=matrix(driver,n,rng.permutation(side),y[idx])["rows"]
            evidence=np.array([r["row"]["evidence"] for r in result])
            if len(evidence)!=len(observed):raise ValueError("Permutation family changed")
            hits+=evidence>=observed
        elapsed=time.perf_counter()-start
        p=np.ones(m)
        positions={r["index"]:i for i,r in enumerate(actual)}
        p[[positions[i] for i in idx]]=(hits+1)/(draws+1)
        accept=bh(p)<.01
        keys=np.array([r["index"] for r in actual],dtype=int)[accept]
        out.append(dict(size=size,draws=draws,planted=int(truth.sum()),tested=m,screened=len(idx),
                        screened_true=int(truth[idx].sum()),permutation_keys=len(keys),
                        permutation_true=int(truth[keys].sum()),seconds=elapsed,
                        minimum_single_discovery_draws=m*100,
                        exact_assignments=math.comb(2*size,size)))
        print(source["corpus"],out[-1],flush=True)
    return out

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--corpus",required=True)
    p.add_argument("--executable",type=Path,required=True)
    p.add_argument("--draws",type=int,default=1000)
    args=p.parse_args()
    if args.corpus not in PLAN["development"]:raise ValueError("Development only")
    source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]==args.corpus)
    with Driver(args.executable) as d:
        write_atomic(ROOT/"raw"/"C-permutation"/(args.corpus+".json"),run(d,source,args.draws))
