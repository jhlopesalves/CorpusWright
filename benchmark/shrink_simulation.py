"""Coverage for known effects and numerical variants of posterior shrinkage."""
import json
import numpy as np

from driver import Driver,ROOT
from keyness_experiments import corpus_counts,matrix,parameters
from material import sources
from reference.inference import cluster_ratio_interval
from reference.shrinkage import observed_and_variance,shrink
from run import write_atomic


def run(driver,source,draws=30):
    rng=np.random.default_rng(26122026)
    lengths,data,_,_,_=corpus_counts(driver,source)
    rates,d=parameters(data,lengths)
    eligible=np.flatnonzero((rates>0)&(rates<.01)&(d<60))
    result=[]
    for n in (3,5,10,20,40):
        rows=[]
        for index in range(draws):
            exposure=rng.choice(lengths,2*n,replace=True)
            ix=rng.choice(eligible,min(200,len(eligible)),replace=False)
            ratio=np.ones(len(ix))
            chosen=rng.choice(len(ix),size=max(1,len(ix)//10),replace=False)
            ratio[chosen]=rng.choice([.5,.8,1.25,2.,4.],len(chosen))
            mean=rates[ix,None]*exposure
            mean[:,:n]*=ratio[:,None]
            dispersion=d[ix,None]
            y=rng.poisson(rng.gamma(1/dispersion,mean*dispersion))
            if np.any(y.sum(axis=0)>exposure):
                rows.append({"valid":False});continue
            production=matrix(driver,exposure,np.arange(2*n)<n,y)
            indices=[row["index"] for row in production["rows"]]
            if not indices:rows.append({"valid":True,"tested":0,"variants":[]});continue
            yy=y[indices];truth=np.log2(ratio[indices])
            values=[row["row"] for row in production["rows"]]
            actual=np.array([row["shrunken"] for row in values],dtype=float)
            low=np.array([row["shrunkenLow"] for row in values],dtype=float)
            high=np.array([row["shrunkenHigh"] for row in values],dtype=float)
            valid=np.isfinite(actual)
            row={"valid":True,"tested":len(indices),"defined":int(valid.sum()),
                 "withheld":int((~valid).sum()),"covered":int(np.sum(valid&(low<=truth)&(truth<=high))),
                 "rmse":float(np.sqrt(np.mean((actual[valid]-truth[valid])**2))) if valid.any() else None,"variants":[]}
            for pseudo in (.25,.5,1.):
                log,var=observed_and_variance(yy[:,:n],exposure[:n],yy[:,n:],exposure[n:],pseudo)
                for steps in (45,90,360):
                    mean,lo,hi=shrink(log,var,steps)
                    row["variants"].append({"pseudocount":pseudo,"steps":steps,
                          "covered":int(np.sum((lo<=truth)&(truth<=hi))),"rmse":float(np.sqrt(np.mean((mean-truth)**2))),
                          "reference_delta":float(np.max(abs(mean[valid]-actual[valid]))) if valid.any() and pseudo==.5 and steps==90 else None})
            rows.append(row)
        accepted=[row for row in rows if row.get("tested")]
        def summary(y):
            return cluster_ratio_interval(y,[r["defined"] for r in accepted],26122026) if sum(r["defined"] for r in accepted) else None
        result.append({"size":n,"draws":draws,"accepted":len(accepted),"coverage":summary([r["covered"] for r in accepted]) if accepted else None,
                       "rows":rows})
        print(source["corpus"],n,result[-1]["coverage"],flush=True)
    return result


if __name__=="__main__":
    with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
        for source in sources():
            if source["kind"]=="package" and source["corpus"] in ("british-english","machado","carolina"):
                write_atomic(ROOT/"raw/K7-simulation"/(source["corpus"]+".json"),run(driver,source))
