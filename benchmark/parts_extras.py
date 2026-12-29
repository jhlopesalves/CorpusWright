"""Independent POS sensitivity experiments, tied to actual packaged counts.

Student/Welch and leave-one-text-out estimates are evaluated with SciPy. The
reference is checked against the production command on the very same counts.
The synthetic annotation experiment uses EWT's observed genre matrices, not
held-out labels and not invented genre-specific error rates for other languages.
"""
from collections import Counter
import gzip
import itertools
import json

import numpy as np
from scipy.stats import t

from corpora import texts
from driver import ROOT, selection
from material import fetch, sources
from reference.inference import bh, wilson, cluster_ratio_interval, paired_bootstrap


def matrix(source):
    item=next(x for x in sources() if x["corpus"]==source["corpus"] and x["kind"]=="annotation")
    with gzip.open(fetch(item),"rt",encoding="utf8") as stream:
        docs=json.load(stream)["layer"]["documents"]
    names=sorted({row["upos"].upper() for doc in docs for row in doc["term_counts"]})
    ordered=sorted(docs,key=lambda doc:doc["analysis_document_index"])
    counts=np.zeros((len(ordered),len(names)),dtype="int64")
    groups={}
    for i,doc in enumerate(ordered):
        if doc["analysis_document_index"]!=i:raise ValueError("Non-contiguous document indices")
        groups.setdefault(doc["relative_path"].split("/")[1],[]).append(i)
        for row in doc["term_counts"]:counts[i,names.index(row["upos"].upper())]+=row["count"]
    return names,counts,groups,[doc["relative_path"] for doc in ordered]


def compare(a,b):
    def side(x):
        total=x.sum(axis=1)
        count=x.sum(axis=0)
        exposure=total.sum()
        with np.errstate(divide="ignore",invalid="ignore"):
            leave=np.log((count-x)/(exposure-total[:,None]))
            var=np.var(leave,axis=0)*(len(x)-1)
            log=np.log(count/exposure)
        return log,var
    if min(len(a),len(b))<2:return np.full(a.shape[1],np.nan),np.full(a.shape[1],np.nan),np.zeros(a.shape[1],dtype=bool)
    with np.errstate(divide="ignore",invalid="ignore"):
        ra,va=side(a);rb,vb=side(b);diff=ra-rb
        v=va+vb
        freedom=v*v/(va*va/(len(a)-1)+vb*vb/(len(b)-1))
        valid=(a.sum(axis=0)+b.sum(axis=0)>=20)&((a>0).sum(axis=0)+(b>0).sum(axis=0)>=5)&np.isfinite(v)&(v>0)
        reach=t.ppf(.975,freedom[valid])*np.sqrt(v[valid])
        lo=np.full(len(valid),np.nan);hi=lo.copy()
        lo[valid]=np.exp(diff[valid]-reach);hi[valid]=np.exp(diff[valid]+reach)
        p=2*t.sf(abs(diff[valid])/np.sqrt(v[valid]),freedom[valid])
        keys=np.zeros(len(valid),dtype=bool)
        if p.size:keys[valid]=bh(p)<.01
    return lo,hi,keys


def score(result,truth):
    low,high,key=result
    finite=np.isfinite(low)&np.isfinite(high)
    return {"covered":int(np.sum(finite&(low<=truth)&(truth<=high))),"defined":int(finite.sum()),
            "keys":int(key.sum()),"false":int(np.sum(key&np.isclose(truth,1))),
            "planted_keys":int(np.sum(key&~np.isclose(truth,1))),
            "withheld":int(len(key)-finite.sum())}


def summarise(rows,seed):
    if not rows:return {}
    n=len(rows);false=sum(row["false"]>0 for row in rows)
    covered=[row["covered"] for row in rows]
    defined=[row["defined"] for row in rows]
    return {"draws":n,"false_families":false,"wilson":wilson(false,n),
            "coverage":cluster_ratio_interval(covered,defined,seed) if sum(defined) else None,
            "mean_keys":float(np.mean([row["keys"] for row in rows])),
            "mean_planted_keys":float(np.mean([row["planted_keys"] for row in rows])),
            "withheld":sum(row["withheld"] for row in rows)}


def verify_reference(driver,source,names,data,groups):
    driver.load(source,fetch(source))
    annotation=next(x for x in sources() if x["corpus"]==source["corpus"] and x["kind"]=="annotation")
    path=fetch(annotation).with_suffix("")
    if not path.exists():path.write_bytes(gzip.decompress(fetch(annotation).read_bytes()))
    driver.call("annotation",path=str(path))
    ids=next(ids for ids in groups.values() if len(ids)>=20)
    a,b=ids[:10],ids[10:20]
    low,high,key=compare(data[a],data[b])
    actual=driver.command("query_keyness_parts_command",query={"a":selection(a),"b":selection(b)})
    errors=[];largest=0.
    for row in actual["rows"]:
        i=names.index(row["upos"].upper())
        if row["a"]!=data[a,i].sum() or row["b"]!=data[b,i].sum() or row["isKey"]!=key[i]:
            errors.append(row["upos"])
        if row["low"] is not None:
            largest=max(largest,abs(row["low"]-low[i]),abs(row["high"]-high[i]))
            if not (np.isclose(row["low"],low[i],rtol=1e-9) and np.isclose(row["high"],high[i],rtol=1e-9)):
                errors.append(row["upos"]+": interval")
        elif np.isfinite(low[i]):errors.append(row["upos"]+": withholding")
    return {"rows":len(actual["rows"]),"errors":errors,"max_absolute":largest}


def plant(data,groups,names,seed,draws):
    rng=np.random.default_rng(seed)
    out=[]
    # Move probability mass from all non-target classes to one chosen class,
    # with the true expectation calculated from the original split, instead of
    # falsely treating all other compositional ratios as null.
    for size in (3,5,10,20,40):
        eligible=[ids for ids in groups.values() if len(ids)>=2*size]
        if not eligible:continue
        for multiple in (1.25,1.5,2.,4.):
            rows=[]
            for i in range(draws):
                ids=rng.permutation(eligible[i%len(eligible)])
                original=data[ids[:size]]
                b=data[ids[size:2*size]]
                a=original.copy()
                common=[j for j in range(len(names)) if a[:,j].sum()>20 and b[:,j].sum()>20 and original[:,j].sum()*multiple<original.sum()]
                if not common:continue
                target=common[i%len(common)]
                proportion=original[:,target].sum()/original.sum()
                shift=proportion*(multiple-1)/(1-proportion)
                truth=np.full(len(names),1-shift);truth[target]=multiple
                for j in range(len(names)):
                    if j==target:continue
                    removed=rng.binomial(a[:,j],shift)
                    a[:,j]-=removed;a[:,target]+=removed
                rows.append(score(compare(a,b),truth))
            out.append({"size":size,"target_multiplier":multiple,"summary":summarise(rows,seed),"rows":rows})
    return out


def influence(data,groups):
    ranked=sorted(((max(data[ids].sum(axis=1))/data[ids].sum(),name,ids)
                   for name,ids in groups.items() if len(ids)>=3),reverse=True)
    if len(ranked)<2:return {"reason":"Fewer than two eligible groups"}
    _,an,a=ranked[0];_,bn,b=ranked[1]
    original=compare(data[a],data[b])[2]
    rows=[]
    for side,ids,other in [(0,a,b),(1,b,a)]:
        for i in ids:
            remain=compare(data[[j for j in ids if j!=i]],data[other])[2]
            rows.append({"omitted":i,"side":side,"lost":int((original&~remain).sum())})
    return {"groups":[an,bn],"initial_keys":int(original.sum()),"rows":rows}


def annotation_error(data,groups,names,seed,draws):
    raw=json.loads((ROOT/"raw/U2/UD_English-EWT.json").read_text())["results"]["genres"]
    probabilities={}
    for genre,result in raw.items():
        transitions=np.zeros((len(names),len(names)+1))
        for truth,pred,count in result["confusion"]:
            if truth in names and (pred in names or pred=="MISSING"):
                transitions[names.index(truth),names.index(pred) if pred in names else len(names)]+=count
        for i in range(len(names)):
            if not transitions[i].sum():transitions[i,i]=1
        probabilities[genre]=transitions/transitions.sum(axis=1,keepdims=True)
    rng=np.random.default_rng(seed)
    def predict(x,p):
        out=np.zeros_like(x)
        for k,row in enumerate(x):
            for j,occurrences in enumerate(row):
                out[k]+=rng.multinomial(occurrences,p[j])[:-1]
        return out
    rows=[]
    eligible=[ids for ids in groups.values() if len(ids)>=40]
    for genres in itertools.combinations(sorted(probabilities),2):
        for i in range(draws):
            ids=rng.permutation(eligible[i%len(eligible)])[:40]
            a,b=data[ids[:20]],data[ids[20:]]
            before=compare(a,b)[2]
            aa=predict(a,probabilities[genres[0]]);bb=predict(b,probabilities[genres[1]])
            after=compare(aa,bb)[2]
            rows.append({"genres":genres,"before":int(before.sum()),"after":int(after.sum()),
                         "new_keys":int((after&~before).sum())})
    return {"design":"Randomly relabel actual POS-count templates; different EWT genre confusion matrices, including missed parts but excluding unaligned extra predictions. Stored automatic counts are templates, not truth.",
            "draws_per_pair":draws,"rows":rows}


def run(driver,source,seed,draws=300):
    names,data,groups,paths=matrix(source)
    verification=verify_reference(driver,source,names,data,groups)
    if verification["errors"]:
        raise ValueError("POS reference differs: "+str(verification))
    return {"corpus":source["corpus"],"reference_check":verification,
            "planted":plant(data,groups,names,seed,draws),
            "influence":influence(data,groups),
            "annotation_error":annotation_error(data,groups,names,seed,draws) if source["language"]=="en" else {"reason":"No separate genre-specific training-test confusion matrices."}}


if __name__=="__main__":
    from driver import Driver
    from run import write_atomic
    with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
        for source in sources():
            if source["kind"]=="package" and source["corpus"] in ("british-english","carolina","machado"):
                result=run(driver,source,26122026)
                write_atomic(ROOT/"raw/K9-extra"/(source["corpus"]+".json"),result)
                print(source["corpus"],result["reference_check"],flush=True)
