"""Fixed-comparison diagnostic of the existing 90-step normal-mixture fit.

The 2,000-update fit is a diagnostic, not a replacement estimator. No draws,
marking changes, or new corpus material are involved.
"""
import argparse
import numpy as np
from scipy.special import logsumexp
from pathlib import Path
from driver import Driver
from keyness_experiments import corpus_counts, matrix
from material import sources, atomic_json


def deletion_variance(counts, lengths):
    total=counts.sum(axis=1)
    valid=(total>0)&(counts.max(axis=1)<total)
    with np.errstate(divide="ignore",invalid="ignore"):
        log=np.log((total[:,None]-counts)/(lengths.sum()-lengths))
        variance=(len(lengths)-1)*np.var(log,axis=1)
    exact=np.all(counts*lengths.sum()==total[:,None]*lengths,axis=1)
    variance[exact]=0
    return variance,valid


def diagnostic(y, variance):
    grid=np.r_[0.,(.06*2**(.55*np.arange(15)))**2]
    v=variance[:,None]+grid
    kernel=-.5*(y[:,None]**2/v+np.log(v))
    weights=np.full(len(grid),1/len(grid))
    # All inputs have positive combined variance, as required by the core.
    means=y[:,None]*grid/v
    outputs={}
    for step in range(1,2001):
        joint=kernel+np.log(np.maximum(weights,1e-300))
        weights=np.exp(joint-logsumexp(joint,axis=1,keepdims=True)).mean(axis=0)
        if step in (89,90,2000):
            joint=kernel+np.log(np.maximum(weights,1e-300))
            objective=logsumexp(joint,axis=1)
            prob=np.exp(joint-objective[:,None])
            mean=(prob*means).sum(axis=1)
            spread=np.maximum(0,(prob*(grid/v*variance[:,None]+means**2)).sum(axis=1)-mean**2)
            outputs[step]=(objective.sum(),mean,mean-1.96*np.sqrt(spread),mean+1.96*np.sqrt(spread))
    return outputs


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--executable",required=True,type=Path)
    ap.add_argument("--output",required=True,type=Path)
    args=ap.parse_args()
    output={}
    with Driver(args.executable.resolve()) as core:
        for name in ("british-english","carolina","machado"):
            src=next(r for r in sources() if r["corpus"]==name and r["kind"]=="package")
            lengths,counts,words,groups,_=corpus_counts(core,src)
            eligible=sorted(groups,key=lambda g:(-len(groups[g]),g))
            a,b=eligible[:2]
            aa,bb=groups[a],groups[b]
            if min(len(aa),len(bb))<10:
                raise ValueError("Need two fixed groups with at least ten texts")
            ca,cb=counts[:,aa],counts[:,bb]
            na,nb=lengths[aa],lengths[bb]
            active=(ca.sum(axis=1)+cb.sum(axis=1)>=20)&((ca>0).sum(axis=1)+(cb>0).sum(axis=1)>=5)
            ca,cb=ca[active],cb[active]
            va,ga=deletion_variance(ca,na);vb,gb=deletion_variance(cb,nb)
            valid=ga&gb&(va+vb>0)
            production=matrix(core,np.r_[na,nb],np.arange(len(na)+len(nb))<len(na),np.c_[ca,cb])
            actual={r["index"]:r["row"] for r in production["rows"] if r["row"]["shrunken"] is not None}
            if set(actual)!=set(np.flatnonzero(valid)):
                raise ValueError(f"{name}: production and independent variance eligibility differ")
            rows=[actual[i] for i in np.flatnonzero(valid)]
            y=np.array([r["log2Ratio"] for r in rows])
            checks=diagnostic(y,(va[valid]+vb[valid])/np.log(2)**2)
            prev,first,last=checks[89],checks[90],checks[2000]
            core_mean=np.array([r["shrunken"] for r in rows])
            delta=float(np.max(np.abs(first[1]-core_mean)))
            if delta>1e-8:
                raise ValueError(f"{name}: independent 90-step fit differs by {delta}")
            output[name]={"groups":[a,b],"texts":[len(aa),len(bb)],"words":len(y),
                          "log_likelihood_gain_89_to_90":float(first[0]-prev[0]),
                          "log_likelihood_gain_90_to_2000":float(last[0]-first[0]),
                          "max_log2_ratio_change":float(np.max(np.abs(last[1]-first[1]))),
                          "max_log2_interval_bound_change":float(max(np.max(np.abs(last[2]-first[2])),np.max(np.abs(last[3]-first[3])))),
                          "max_core_reference_difference":delta}
            print(name,output[name],flush=True)
    atomic_json(args.output,output)


if __name__=="__main__":
    main()
