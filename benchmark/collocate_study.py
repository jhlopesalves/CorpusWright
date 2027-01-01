"""Collocation sensitivity: descriptive stability, chance and planted recovery.

The study uses equal-length real-text excerpts to make whole-text exchange
well-defined. It is not a measure of linguistic accuracy.
"""
from collections import Counter
from pathlib import Path
import json
import numpy as np
from scipy.special import xlogy
from corpora import tokenised
from driver import ROOT
from reference.inference import wilson

MEASURES=("g2","log_ratio","mi","mi3","z","t")


def mask_for(t,q,span=5):
    nodes=t==q
    prefix=np.r_[0,np.cumsum(nodes)]
    idx=np.arange(len(t))
    windows=prefix[np.minimum(len(t),idx+span+1)]-prefix[np.maximum(0,idx-span)]>0
    return windows & ~nodes,nodes


def counts_for(t,q,v):
    mask,nodes=mask_for(t,q)
    inside=np.bincount(t[mask],minlength=v)
    total=np.bincount(t[~nodes],minlength=v)
    return inside,total,mask.sum(),(~nodes).sum()


def score_arrays(c,f,w,n):
    w=np.asarray(w)[...,None];n=np.asarray(n)[...,None]
    with np.errstate(divide="ignore",invalid="ignore"):
        e=w*f/n
        cells=np.stack([c,w-c,f-c,n-w-f+c])
        expected=np.stack([e,w-e,f-e,n-w-f+e])
        g2=2*np.sum(xlogy(cells,np.divide(cells,expected,out=np.ones_like(cells,dtype=float),where=expected>0)),axis=0)
        return (g2,np.log2((c/w)/((f-c)/(n-w))),np.log2(c/e),
                np.log2(c.astype(float)**3/e),(c-e)/np.sqrt(e),(c-e)/np.sqrt(c))


def top(scores,eligible):
    scored=np.where(eligible & np.isfinite(scores),scores,-np.inf)
    order=np.argsort(scored,axis=-1)[...,-20:]
    if scored.ndim==1:return set(int(i) for i in order if np.isfinite(scored[i]))
    return [set(int(i) for i in row if np.isfinite(scored[j,i])) for j,row in enumerate(order)]


def top_ranked(scores,eligible,cooccurrences,frequencies,exact_share=False):
    """Current list ordering: score, co-occurrences, corpus count, then surface form."""
    scored=np.where(eligible & np.isfinite(scores),scores,-np.inf)
    if exact_share:
        # Each sample contains at most 40,000 tokens. Distinct fractions with
        # denominators at most 40,000 differ by at least 1/40000**2, far above
        # binary64 spacing on [0,1]. Identical fractions round identically.
        if np.any(frequencies > 40000) or np.any(cooccurrences > frequencies):
            raise ValueError("Exact-share ordering requires M2's bounded counts")
        share=np.divide(cooccurrences,frequencies,out=np.zeros_like(scored),where=frequencies>0)
        scored=np.where(np.isfinite(scored),share,-np.inf)
    indices=np.broadcast_to(np.arange(scored.shape[-1]),scored.shape)
    order=np.lexsort((indices,-frequencies,-cooccurrences,-scored),axis=-1)[...,:20]
    if scored.ndim==1:return set(int(i) for i in order if np.isfinite(scored[i]))
    return [set(int(i) for i in row if np.isfinite(scored[j,i])) for j,row in enumerate(order)]


def run(driver,source,seed,draws=1000,chance_draws=30,attracted_only=False,ranked_ties=False,exact_share=False):
    rng=np.random.default_rng(seed)
    stream=[tokens[:1000] for _,tokens in tokenised(driver,source) if len(tokens)>=1000]
    chosen=rng.choice(len(stream),min(40,len(stream)),replace=False)
    texts=[stream[i] for i in chosen]
    vocab=sorted(set().union(*map(set,texts)))
    ids={w:i for i,w in enumerate(vocab)}
    data=np.array([[ids[w] for w in t] for t in texts],dtype=np.int32)
    frequencies=np.bincount(data.ravel(),minlength=len(vocab))
    good=[i for i,w in enumerate(vocab) if w.isalpha() and len(w)>1 and frequencies[i]>=10]
    ordered=sorted(good,key=lambda i:(frequencies[i],vocab[i]))
    bands=np.array_split(ordered,3)
    queries=[int(q) for band in bands for q in rng.choice(band,min(20,len(band)),replace=False)]
    results=[]
    for q in queries:
        C,F,W,N=map(np.array,zip(*(counts_for(t,q,len(vocab)) for t in data)))
        c=C.sum(axis=0);f=F.sum(axis=0)
        # A type absent from the observed windows cannot be introduced by
        # resampling those windows. Include all co-occurring types, then apply
        # the 5-count filters independently within each replicate.
        use=c>0
        C,F=C[:,use],F[:,use];c,f=c[use],f[use]
        keys=np.flatnonzero(use)
        base=score_arrays(c,f,W.sum(),N.sum())
        eligible=(c>=5)&(f>=5)
        if attracted_only: eligible &= c*N.sum()>f*W.sum()
        base_top=[top_ranked(s,eligible,c,f,exact_share and m in ("mi","log_ratio")) if ranked_ties else top(s,eligible) for m,s in zip(MEASURES,base)]
        overlaps=[[] for _ in MEASURES]
        for start in range(0,draws,100):
            sample=rng.multinomial(len(data),np.ones(len(data))/len(data),size=min(100,draws-start))
            bc=sample@C;bf=sample@F;bw=sample@W;bn=sample@N
            bs=score_arrays(bc,bf,bw,bn)
            for i,s in enumerate(bs):
                eligible=(bc>=5)&(bf>=5)
                if attracted_only: eligible &= bc*bn[:,None]>bf*bw[:,None]
                tops=top_ranked(s,eligible,bc,bf,exact_share and MEASURES[i] in ("mi","log_ratio")) if ranked_ties else top(s,eligible)
                overlaps[i].extend([len(base_top[i]&t)/max(1,len(base_top[i])) for t in tops])
        chance={}
        for kind in ["within_text","exchange_text"]:
            rates=[]
            original_masks=[mask_for(t,q) for t in data]
            for rep in range(chance_draws):
                if kind=="within_text":
                    shuffled=np.array([rng.permutation(x) for x in data])
                    sc,sf,sw,sn=map(np.array,zip(*(counts_for(t,q,len(vocab)) for t in shuffled)))
                else:
                    perm=rng.permutation(len(data))
                    sc=[];sf=[];sw=[];sn=[]
                    for i,t in enumerate(data[perm]):
                        mask,nodes=original_masks[i]
                        sc.append(np.bincount(t[mask],minlength=len(vocab)))
                        sf.append(np.bincount(t[~nodes],minlength=len(vocab)))
                        sw.append(mask.sum());sn.append((~nodes).sum())
                    sc,sf,sw,sn=map(np.array,(sc,sf,sw,sn))
                cc=sc.sum(axis=0);ff=sf.sum(axis=0)
                eligible=(cc>=5)&(ff>=5);eligible[q]=False
                scored=score_arrays(cc,ff,sw.sum(),sn.sum())[0]
                if eligible.any():rates.append(float(np.mean(scored[eligible]>10.83)))
            chance[kind]={"draws":len(rates),"mean_share":float(np.mean(rates)) if rates else None,"draw_rates":rates}
        dominant=[float(np.mean([C[:,j].max()/c[j] for j in top_indices])) if top_indices else None for top_indices in base_top]
        results.append({"query":vocab[q],"occurrences":int(frequencies[q]),"stability":{m:{"median":float(np.median(o)),"worst_tenth":float(np.quantile(o,.1)),"worst":min(o)} for m,o in zip(MEASURES,overlaps)},"chance":chance,
                        "mean_largest_text_share":dict(zip(MEASURES,dominant))})
        if attracted_only:
            results[-1]["listed_in_original_top_twenty"] = dict(zip(MEASURES,map(len,base_top)))
            for measure, base_list in zip(MEASURES, base_top):
                if not base_list:
                    results[-1]["stability"][measure] = {"median": None, "worst_tenth": None, "worst": None}
        print(vocab[q],len(results),flush=True)
    return {"corpus":source["corpus"],"texts":len(data),"tokens":int(data.size),"queries":results,
            "bootstrap_draws":draws,"chance_draws":chance_draws,"interpretation":"Stability and descriptive chance sensitivity, not accuracy."}


def planted_recovery(driver,source,seed,queries):
    rng=np.random.default_rng(seed)
    stream=[tokens[:1000] for _,tokens in tokenised(driver,source) if len(tokens)>=1000]
    data_words=[stream[i] for i in rng.choice(len(stream),min(40,len(stream)),replace=False)]
    vocab=sorted(set().union(*map(set,data_words)));ids={w:i for i,w in enumerate(vocab)}
    data=np.array([[ids[w] for w in t] for t in data_words],dtype=np.int32)
    freq=np.bincount(data.ravel(),minlength=len(vocab))
    rows=[]
    for name in queries:
        q=ids[name]
        masks=np.array([mask_for(t,q)[0] for t in data])
        node=data==q
        original=np.bincount(data[masks],minlength=len(vocab))
        exposure=masks.sum();total=(~node).sum()
        eligible=np.flatnonzero((freq>=20)&(freq<=100)&(np.arange(len(vocab))!=q))
        if not len(eligible):continue
        target=int(rng.choice(eligible))
        for multiplier in [1.,2.,4.]:
            copy=data.copy()
            e=exposure*freq[target]/total
            intended=min(int(round(e*multiplier)),int(freq[target]),int(exposure))
            outside=np.argwhere((copy==target)&~masks&~node)
            inside=np.argwhere((copy!=target)&masks&~node)
            swaps=min(max(0,intended-original[target]),len(outside),len(inside))
            if swaps:
                out=outside[rng.choice(len(outside),swaps,replace=False)]
                inn=inside[rng.choice(len(inside),swaps,replace=False)]
                prior=copy[tuple(inn.T)].copy()
                copy[tuple(inn.T)]=target;copy[tuple(out.T)]=prior
            if not np.array_equal(np.bincount(copy.ravel(),minlength=len(vocab)),freq):
                raise ValueError("Planted association changed marginal frequencies")
            C,F,W,N=map(np.array,zip(*(counts_for(t,q,len(vocab)) for t in copy)))
            c=C.sum(axis=0);f=F.sum(axis=0);scores=score_arrays(c,f,W.sum(),N.sum())
            valid=(c>=5)&(f>=5)
            ranks={m:1+int(np.count_nonzero(valid & (s>s[target]))) if valid[target] and np.isfinite(s[target]) else None for m,s in zip(MEASURES,scores)}
            rows.append({"query":name,"target":vocab[target],"requested_multiplier":multiplier,
                         "expected":float(e),"observed":int(c[target]),"baseline":int(original[target]),"ranks":ranks})
    return rows
