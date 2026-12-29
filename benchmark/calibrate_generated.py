"""Evaluate the two reference distributions on the unchanged K2 generator."""
import argparse
import json
from pathlib import Path
import numpy as np
from driver import Driver, ROOT
from material import sources
from keyness_experiments import generated, corpus_counts
from calibrate_tests import tests
from reference.inference import wilson,paired_bootstrap
from run import PLAN,write_atomic

def evaluate(result,truth,size,cap=None):
    rows=result["rows"]
    selected=np.asarray([r["index"] for r in rows],dtype=int)
    null=truth[selected]==1
    a,b=tests([r["row"]["evidence"] for r in rows],size,size,cap)
    return dict(current=int((a&null).sum()),finite_t=int((b&null).sum()),
                current_true=int((a&~null).sum()),finite_true=int((b&~null).sum()),tested=len(rows))

def summarize(rows,seed):
    n=len(rows)
    out={}
    for key in ["current","finite_t"]:
        successes=sum(r[key]>0 for r in rows)
        out[key]=dict(families=successes,draws=n,rate=successes/n,wilson=wilson(successes,n),
                      criterion=successes/n<=.02 and wilson(successes,n)[1]<.03)
    out["difference"]=paired_bootstrap([int(r["current"]>0) for r in rows],
                                      [int(r["finite_t"]>0) for r in rows],seed)
    return out

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--corpus",required=True)
    p.add_argument("--draws",type=int,required=True)
    p.add_argument("--cap",type=int)
    p.add_argument("--size",type=int,action="append")
    p.add_argument("--executable",type=Path,required=True)
    args=p.parse_args()
    if args.corpus not in PLAN["development"]:raise ValueError("Development only")
    source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]==args.corpus)
    with Driver(args.executable) as d:
        length,data,_,_,_=corpus_counts(d,source)
        for size in args.size or PLAN["protocol"]["sizes_equal"]:
            for scenario in ("negative_binomial","lognormal","zero_inflated","different_dispersion","length_dependent"):
                path=ROOT/"raw"/("C-generated" if args.cap is None else "C-generated-capped")/f"{args.corpus}-{size}-{scenario}.json"
                prior=json.loads(path.read_text()) if path.exists() else None
                if prior and (prior["attempts"]>=args.draws or prior["summary"]["finite_t"]["criterion"] or prior["summary"]["finite_t"]["wilson"][0]>.02):
                    continue
                result=generated(d,length,data,size,scenario,args.draws,PLAN["seed"]+size,
                                 prior=prior["rows"] if prior else (),evaluate=lambda r,t:evaluate(r,t,size,args.cap),aggregate=summarize)
                write_atomic(path,result)
                print(path.name,result["summary"],flush=True)
