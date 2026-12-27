"""Frozen M3 predictive approximation on independent corpus partitions.

The two halves are independent samples of texts. The second-half sampling
variance is approximated by the first-half jackknife (equal sample sizes).
This is not a confidence interval for the population rate.
"""
import argparse
from collections import Counter
import numpy as np
from scipy.stats import t
from driver import Driver, ROOT
from material import sources
from corpora import tokenised
from reference.measures import sequences
from reference.inference import cluster_ratio_interval
from run import PLAN, write_atomic
from calibrate_intervals import components

def prediction(driver,source,draws,partition,minimum=50,folder=None):
    rng=np.random.default_rng(PLAN["seed"])
    stream=list(tokenised(driver,source))
    sizes=np.array([len(x) for _,x in stream])
    grams=[sequences([x],2) for _,x in stream]
    total=Counter()
    for counts in grams:total.update(counts)
    candidate=sorted([g for g,c in total.items() if c>=20],key=lambda g:(total[g],g))
    bands=np.array_split(np.arange(len(candidate)),3)
    indices=[int(i) for b in bands for i in rng.choice(b,min(20,len(b)),replace=False)]
    phrases=[candidate[i] for i in indices]
    y=np.array([[d.get(p,0) for d in grams] for p in phrases])
    groups={}
    for i,(name,_) in enumerate(stream):groups.setdefault(name.split("/")[1],[]).append(i)
    rows=[]
    for n in PLAN["experiment"]["M3"]["sizes"]:
        possible=[x for x in groups.values() if len(x)>=2*n]
        if not possible:continue
        for draw in range(draws):
            ids=rng.choice(possible[draw%len(possible)],2*n,replace=False)
            a,b=ids[:n],ids[n:]
            log,v,j,_,_=components(y[:,a],sizes[a])
            with np.errstate(divide="ignore",invalid="ignore"):
                observed=np.log(y[:,b].sum(axis=1)/sizes[b].sum())-log
                old=np.isfinite(observed)&np.isfinite(v)&(v>0)
                new=np.isfinite(observed)&np.isfinite(j)&(j>0)&(n>=minimum)
                covered_old=old&(np.abs(observed)<=1.96*np.sqrt(2*v))
                covered_new=new&(np.abs(observed)<=t.ppf(.975,n-1)*np.sqrt(2*j))
            rows.append(dict(size=n,draw=draw,eligible=len(phrases),old_defined=int(old.sum()),
                             old_covered=int(covered_old.sum()),new_defined=int(new.sum()),
                             new_covered=int(covered_new.sum())))
    summary=[]
    for n in sorted({r["size"] for r in rows}):
        subset=[r for r in rows if r["size"]==n]
        values={}
        for name in ("old","new"):
            d=[r[name+"_defined"] for r in subset];c=[r[name+"_covered"] for r in subset]
            values[name]=dict(defined=sum(d),withheld=sum(r["eligible"] for r in subset)-sum(d),
                              coverage=cluster_ratio_interval(c,d,PLAN["seed"]) if sum(d) else None)
        summary.append(dict(size=n,draws=len(subset),**values))
    out=dict(corpus=source["corpus"],partition=partition,source_sha256=source["sha256"],summary=summary,rows=rows)
    folder = folder or ROOT/"raw"/"C-M3-prediction"/partition
    write_atomic(folder/(source["corpus"]+".json"),out)
    print(source["corpus"],summary,flush=True)

if __name__=="__main__":
    from pathlib import Path
    p=argparse.ArgumentParser()
    p.add_argument("--partition",required=True,choices=["development","held_out"])
    p.add_argument("--corpus",required=True)
    p.add_argument("--draws",type=int,default=100)
    p.add_argument("--executable",type=Path,required=True)
    args=p.parse_args()
    if args.corpus not in PLAN[args.partition]:raise ValueError("Wrong partition")
    source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]==args.corpus)
    with Driver(args.executable) as driver:prediction(driver,source,args.draws,args.partition)
