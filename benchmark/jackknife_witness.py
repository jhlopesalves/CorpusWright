"""Repeat the previously reported jackknife calibration on frozen K1 draws."""
from pathlib import Path
import json
import numpy as np
from scipy.stats import t
from keyness_experiments import corpus_counts
from reference.inference import cluster_ratio_interval
from driver import ROOT


def variance(y,n):
    k=y.sum(axis=1)
    available=(k[:,None]-y)>0
    good=available.all(axis=1) & (n.sum()-n>0).all()
    with np.errstate(divide="ignore",invalid="ignore"):
        log=np.log((k[:,None]-y)/(n.sum()-n))
        variance=(len(n)-1)*np.var(log,axis=1)
    return variance,good


def run(driver,source,seed):
    length,data,words,groups,stream=corpus_counts(driver,source)
    outcomes=[]
    for path in sorted((ROOT/"raw/K1").glob(source["corpus"]+"-*.json")):
        rows=json.load(path.open())
        summaries=[]
        for d in rows:
            a,b=d["a"],d["b"]
            A,B=data[:,a],data[:,b]
            total=A.sum(axis=1)+B.sum(axis=1)
            active=(total>=20)&(((A>0).sum(axis=1)+(B>0).sum(axis=1))>=5)
            if active.sum()!=d["eligible"]:
                raise ValueError(f"Reconstructed eligible family differs {path.name}, draw {d['draw']}: {active.sum()} vs {d['eligible']}")
            A,B=A[active],B[active]
            va,ga=variance(A,length[a]);vb,gb=variance(B,length[b])
            good=ga&gb&np.isfinite(va+vb)&(va+vb>0)
            ca,cb=A.sum(axis=1),B.sum(axis=1)
            with np.errstate(divide="ignore",invalid="ignore"):
                lv=np.log((ca/length[a].sum())/(cb/length[b].sum()))
                df=(va+vb)**2/(va**2/(len(a)-1)+vb**2/(len(b)-1))
                radii=t.ppf(.975,df)*np.sqrt(va+vb)
            outside=(np.abs(lv)>radii)&good
            summaries.append({"draw":d["draw"],"eligible":int(active.sum()),"defined":int(good.sum()),"outside":int(outside.sum())})
        n=sum(r["defined"] for r in summaries)
        coverage=cluster_ratio_interval([r["defined"]-r["outside"] for r in summaries],[r["defined"] for r in summaries],seed) if n else (None,None)
        outcomes.append({"cell":path.stem,"coverage":coverage,"withheld":sum(r["eligible"]-r["defined"] for r in summaries),"defined":n,"raw":summaries})
        print(path.stem,coverage,flush=True)
    return outcomes
