"""Count-matrix simulations with the production keyness statistic and independent references."""
from collections import Counter
import itertools
import math
from pathlib import Path
import time
import json

import numpy as np
from scipy.stats import chi2,t

from corpora import tokenised
from reference.inference import bh, wilson, cluster_ratio_interval
from reference.measures import dp
from material import fetch

def matrix(driver,lengths,side,counts,diagnostics=False):
    return driver.call("keyness_matrix",lengths=[int(n) for n in lengths],
                       side=[bool(x) for x in side],counts=np.asarray(counts).tolist(),diagnostics=diagnostics)


def corpus_counts(driver,source):
    token_stream=list(tokenised(driver,source))
    names=[n for n,t in token_stream]
    lengths=np.array([len(t) for _,t in token_stream],dtype=np.int64)
    documents=[Counter(t) for _,t in token_stream]
    frequency,incidence=Counter(),Counter()
    for document in documents:
        frequency.update(document)
        incidence.update(document.keys())
    vocabulary=sorted(w for w,f in frequency.items() if f>=20 and incidence[w]>=5
                      and any(c.isalpha() for c in w) and len(w)>1
                      and not any(c.isnumeric() for c in w))
    lookup={w:i for i,w in enumerate(vocabulary)}
    data=np.zeros((len(vocabulary),len(documents)),dtype=np.int64)
    for col,d in enumerate(documents):
        for w,c in d.items():
            if w in lookup:data[lookup[w],col]=c
    groups={}
    for i,name in enumerate(names):groups.setdefault(name.split("/")[1],[]).append(i)
    return lengths,data,vocabulary,groups,token_stream


def stats(result,truth):
    rows=result["rows"]
    discovered=[x for x in rows if x["row"]["isKey"]]
    false=sum(bool(truth[x["index"]]==1) for x in discovered)
    true_positive=len(discovered)-false
    actual_nonnull=sum(bool(v!=1) for v in truth)
    intervals=[x for x in rows if x["row"]["low"] is not None and x["row"]["high"] is not None]
    selected_intervals=[x for x in intervals if x["row"]["isKey"]]
    covered=lambda rs:sum(bool(x["row"]["low"]<=truth[x["index"]]<=x["row"]["high"]) for x in rs)
    wrong=sum(bool(x["row"]["ratio"] is not None and (x["row"]["ratio"]-1)*(truth[x["index"]]-1)<0) for x in discovered if truth[x["index"]]!=1)
    exaggeration=[abs(math.log2(x["row"]["ratio"]))-abs(math.log2(truth[x["index"]])) for x in discovered if x["row"]["ratio"] and truth[x["index"]]!=1]
    evidence=np.array([x["row"]["evidence"] for x in rows])
    if rows and "fittedRateA" in rows[0]["row"] and result.get("testAvailable") is not None:
        df=min(min(result["a"]["texts"],result["b"]["texts"])-1,19)
        pvalues=2*t.sf(np.sqrt(evidence),df) if result["testAvailable"] else np.array([])
    else:
        pvalues=chi2.sf(evidence,1)
    return {"tested":len(rows),"keys":len(discovered),"false":false,"true_positive":true_positive,
            "planted":actual_nonnull,"wrong_direction":wrong,"log2_exaggeration":exaggeration,
            "defined":len(intervals),"covered":covered(intervals),
            "selected_defined":len(selected_intervals),"selected_covered":covered(selected_intervals),
            "withheld":len(rows)-len(intervals),"p_counts":[int(np.sum(pvalues<p)) for p in [.05,.01,.001]]}


def summarize(rows,seed):
    count=len(rows);false=sum(row["false"]>0 for row in rows)
    out={"draws":count,"false_families":false,"false_family_rate":false/count,"false_family_interval":wilson(false,count)}
    for numerator,denominator in [("covered","defined"),("selected_covered","selected_defined"),("true_positive","planted"),("false","keys"),("wrong_direction","true_positive")]:
        if not sum(r[denominator] for r in rows):continue
        point,interval=cluster_ratio_interval([r[numerator] for r in rows],[r[denominator] for r in rows],seed)
        out[numerator]={"estimate":point,"interval":interval}
    ex=[v for r in rows for v in r["log2_exaggeration"]]
    out["exaggeration"]={"median":float(np.median(ex)),"worst_tenth":float(np.quantile(ex,.9)),"worst":max(ex)} if ex else None
    out["withheld"]=sum(r["withheld"] for r in rows)
    out["mean_false_keys"]=sum(r["false"] for r in rows)/count
    out["maximum_false_keys"]=max(r["false"] for r in rows)
    return out


def parameters(data,lengths):
    rate=data.sum(axis=1)/lengths.sum()
    expected=rate[:,None]*lengths
    dispersion=np.maximum(.0001,np.sum((data-expected)**2-expected,axis=1)/np.maximum(np.sum(expected**2,axis=1),1e-12))
    return rate,dispersion


def generated(driver,lengths,data,size,scenario,draws,seed,prior=(),checkpoint=None,evaluate=stats,aggregate=summarize):
    rng=np.random.default_rng(seed)
    rate,alpha=parameters(data,lengths)
    eligible=np.flatnonzero((rate>0)&(alpha<60)&(rate<.01))
    rows=list(prior)
    for index in range(draws):
        n=rng.choice(lengths,2*size,replace=True)
        selected=rng.choice(eligible, min(200,len(eligible)),replace=False)
        mean=rate[selected,None]*n
        dispersion=alpha[selected,None]
        # Different variance laws are equal in expectation; the last case
        # makes sampling rates depend symmetrically on length, with the
        # target conditional on the realised group exposures.
        side=np.arange(len(n))<size
        if scenario=="negative_binomial":
            y=rng.poisson(rng.gamma(1/dispersion,mean*dispersion))
            truth=np.ones(len(selected))
        elif scenario=="lognormal":
            logvar=np.log1p(dispersion)
            y=rng.poisson(mean*rng.lognormal(-logvar/2,np.sqrt(logvar),size=mean.shape))
            truth=np.ones(len(selected))
        elif scenario=="zero_inflated":
            y=rng.poisson(2*mean)*rng.integers(0,2,size=mean.shape)
            truth=np.ones(len(selected))
        elif scenario=="different_dispersion":
            dispersions=dispersion*np.where(side,1.,3.)
            y=rng.poisson(rng.gamma(1/dispersions,mean*dispersions))
            truth=np.ones(len(selected))
        elif scenario=="length_dependent":
            mean=mean*(n/np.median(lengths))**.5
            y=rng.poisson(rng.gamma(1/dispersion,mean*dispersion))
            truth=(mean[:,side].sum(axis=1)/n[side].sum())/(mean[:,~side].sum(axis=1)/n[~side].sum())
        else:raise ValueError(scenario)
        if index<len(prior):continue
        if np.any(y.sum(axis=0)>n):
            rows.append({"invalid":True,"reason":"Generated word counts exceed exposure"})
            continue
        result=matrix(driver,n,side,y)
        rows.append(evaluate(result,truth))
        if checkpoint is not None and (index%10==0 or index==draws-1):checkpoint(rows)
    accepted=[r for r in rows if not r.get("invalid")]
    return {"scenario":scenario,"size":size,"attempts":draws,"invalid":draws-len(accepted),
            "summary":aggregate(accepted,seed) if accepted else None,"rows":rows}


def planted(driver,lengths,data,groups,size,ratio,draws,seed,prior=(),checkpoint=None):
    rng=np.random.default_rng(seed)
    eligible=[g for g in groups.values() if len(g)>=2*size]
    if not eligible:return {"draws":0,"reason":"No eligible subcorpus"}
    raw=list(prior)
    for i in range(draws):
        ids=rng.choice(eligible[i%len(eligible)],2*size,replace=False)
        n=lengths[ids]
        counts=data[:,ids].copy()
        active=(counts.sum(axis=1)>=20)&((counts>0).sum(axis=1)>=5)
        counts=counts[active]
        true_ratio=np.ones(len(counts))
        chosen=rng.choice(len(counts),size=max(1,len(counts)//10),replace=False) if len(counts) else []
        # Replace removed occurrences with untested padding: exposure remains
        # fixed. Ratio refers to the multiplicative thinning probability,
        # not to the noisy observed ratio of the unthinned relabelled texts.
        counts[chosen,size:]=rng.binomial(counts[chosen,size:],1/ratio)
        true_ratio[chosen]=ratio
        if i<len(prior):continue
        raw.append(stats(matrix(driver,n,np.arange(2*size)<size,counts),true_ratio))
        if checkpoint is not None and (i%10==0 or i==draws-1):checkpoint(raw)
    return {"size":size,"ratio":ratio,"summary":summarize(raw,seed),"rows":raw}


def direction(driver,lengths,data,vocabulary,groups):
    rows=[]
    pairs=[]
    for i,(name,ids) in enumerate(groups.items()):
        other=[j for j in range(len(lengths)) if j not in ids]
        if len(ids)>1 and len(other)>1:pairs.append((name+" vs rest",ids,other))
        for other_name,other_ids in list(groups.items())[i+1:]:
            if len(ids)>1 and len(other_ids)>1:pairs.append((name+" vs "+other_name,ids,other_ids))
    for name,a,b in pairs:
        ids=a+b
        # A dense JSON matrix for AMALGUM's thousands of texts can exceed
        # memory. Fit bounded chunks, retain the entire correction family.
        # Shrinkage is unrelated to the direction check and is not taken
        # from individual chunks.
        all_rows=[]
        observed=[]
        fitted=[]
        comparison_available=None
        for offset in range(0,len(vocabulary),256):
            chunk=data[offset:offset+256,ids]
            active=(chunk.sum(axis=1)>=20)&((chunk>0).sum(axis=1)>=5)
            ids_word=np.flatnonzero(active)+offset
            if not len(ids_word):continue
            result=matrix(driver,lengths[ids],np.arange(len(ids))<len(a),chunk[active],True)
            comparison_available=result.get("testAvailable")
            for item in result["rows"]:
                row,fit=item["row"],item["fitted"]
                if not math.isclose(row["evidence"],fit["evidence"],rel_tol=1e-9,abs_tol=1e-12):
                    raise ValueError("Diagnostic evidence differs from production")
                if "fittedRateA" in row:
                    for field,value in [("fittedRateA",fit["rate_a"]),("fittedRateB",fit["rate_b"])]:
                        if not math.isclose(row[field],value,rel_tol=1e-9,abs_tol=1e-12):
                            raise ValueError("Fitted direction differs from diagnostic")
                    if row["directionDisagreement"] and row["isKey"]:
                        raise ValueError("Opposed direction marked as key")
                all_rows.append((vocabulary[ids_word[item["index"]]],row,fit))
        evidence=np.array([r["evidence"] for _,r,_ in all_rows])
        if comparison_available is None:
            # The frozen B executable had the chi-square reference.
            p=chi2.sf(evidence,1)
        elif comparison_available:
            p=2*t.sf(np.sqrt(evidence),min(min(len(a),len(b))-1,19))
        else:
            p=np.ones(len(evidence))
        q=bh(p)
        opposite=[]
        keys=0
        for (word,row,fit),adjusted in zip(all_rows,q):
            key=adjusted<.01 and not row.get("directionDisagreement",False)
            if key and row["ratio"] is not None:keys+=1
            if row["ratio"] and fit["rate_a"]>0 and fit["rate_b"]>0:
                fitted=fit["rate_a"]/fit["rate_b"]
                if (row["ratio"]-1)*(fitted-1)<0:
                    opposite.append({"word":word,"observed":row["ratio"],"fitted":fitted,
                                     "low":row["low"],"high":row["high"],"key":bool(key),
                                     "would_be_key":bool(adjusted<.01)})
        rows.append({"comparison":name,"tested":len(all_rows),"key_with_ratio":keys,"opposite":opposite})
        print(name,len(all_rows),len(opposite),flush=True)
    return rows


def dependent_files(driver,lengths,data,vocabulary,groups,stream,draws,seed):
    rng=np.random.default_rng(seed)
    book_groups=[(name,ids) for name,ids in groups.items() if name in {"fiction","non-fiction","novels","stories"} and len(ids)>=10]
    if not book_groups:return {"draws":0,"reason":"No long-book groups"}
    index={w:i for i,w in enumerate(vocabulary)}
    results=[]
    for draw in range(draws):
        name,books=book_groups[draw%len(book_groups)]
        ids=rng.choice(books,10,replace=False)
        n=lengths[ids]
        y=data[:,ids]
        active=(y.sum(axis=1)>=20)&((y>0).sum(axis=1)>=5)
        before=matrix(driver,n,np.arange(10)<5,y[active])
        segments=[]
        for book_id in ids:
            t=stream[book_id][1]
            segments.extend(np.array_split(t,10))
        n_split=np.array([len(t) for t in segments])
        counts=np.zeros((len(vocabulary),len(segments)),dtype=np.int64)
        for col,t in enumerate(segments):
            for word,count in Counter(t).items():
                if word in index:counts[index[word],col]=count
        active_split=(counts.sum(axis=1)>=20)&((counts>0).sum(axis=1)>=5)
        after=matrix(driver,n_split,np.arange(100)<50,counts[active_split])
        kb=sum(r["row"]["isKey"] for r in before["rows"])
        ka=sum(r["row"]["isKey"] for r in after["rows"])
        results.append({"group":name,"draw":draw,"before":kb,"after":ka,"books":list(map(int,ids))})
    from reference.inference import paired_bootstrap
    return {"draws":draws,"before_false_families":sum(r["before"]>0 for r in results),
            "after_false_families":sum(r["after"]>0 for r in results),
            "paired_difference":paired_bootstrap([int(r["before"]>0) for r in results],[int(r["after"]>0) for r in results],seed),
            "rows":results}


def dominant(driver,lengths,data,vocabulary,groups):
    # Select the pair containing the group with the greatest exposure share,
    # and its next most concentrated group. Selection depends only on lengths.
    ranked=sorted(((max(lengths[ids])/sum(lengths[ids]),name,ids) for name,ids in groups.items() if len(ids)>=3),reverse=True)
    if len(ranked)<2:return {"reason":"Fewer than two eligible subcorpora"}
    _,an,a=ranked[0];_,bn,b=ranked[1]
    ids=a+b;side=np.arange(len(ids))<len(a)
    selected=data[:,ids];active=(selected.sum(axis=1)>=20)&((selected>0).sum(axis=1)>=5)
    vocabulary=np.asarray(vocabulary)[active]
    y=selected[active];n=lengths[ids]
    initial=matrix(driver,n,side,y)
    key={r["index"]:r["row"] for r in initial["rows"] if r["row"]["isKey"]}
    rows=[]
    if not key:
        # The set of retained original keys is empty for every deletion.
        # No refit can remove a word that was never marked. This is exact,
        # including comparisons with the test withheld by the size gate.
        return {"groups":[an,bn],"texts":len(ids),"initial_keys":0,"max_lost":0,
                "rows":[{"omitted":int(i),"lost":0,"out_of":0,"lost_words":[]} for i in ids],
                "reason":"No initial keys; deletion loss is identically zero."}
    for omit in range(len(ids)):
        keep=np.arange(len(ids))!=omit
        after=matrix(driver,n[keep],side[keep],y[:,keep])
        remain={r["index"] for r in after["rows"] if r["row"]["isKey"]}
        lost=key.keys()-remain
        rows.append({"omitted":int(ids[omit]),"lost":len(lost),"out_of":len(key),
                     "lost_words":[str(vocabulary[i]) for i in sorted(lost)]})
    return {"groups":[an,bn],"texts":len(ids),"initial_keys":len(key),"max_lost":max(r["lost"] for r in rows),"rows":rows}


def shrink_prediction(driver,lengths,data,groups,draws,seed):
    from reference.shrinkage import observed_and_variance,shrink
    rng=np.random.default_rng(seed)
    pairs=[(a,b) for a,b in itertools.combinations(groups.values(),2) if min(len(a),len(b))>=10]
    rows=[]
    for draw in range(draws):
        a,b=pairs[draw%len(pairs)]
        pa,pb=rng.permutation(a),rng.permutation(b)
        train=np.r_[pa[:len(pa)//2],pb[:len(pb)//2]]
        test=np.r_[pa[len(pa)//2:],pb[len(pb)//2:]]
        split=len(pa)//2;split_test=len(pa)-split
        c=data[:,train];test_data=data[:,test];n=lengths[train];nt=lengths[test]
        active=(c.sum(axis=1)>=20)&((c>0).sum(axis=1)>=5)
        c=c[active];test_data=test_data[active]
        actual=(test_data[:,:split_test].sum(axis=1)>0)&(test_data[:,split_test:].sum(axis=1)>0)
        observed=np.log2(np.maximum(test_data[:,:split_test].sum(axis=1),.5)/nt[:split_test].sum()/(np.maximum(test_data[:,split_test:].sum(axis=1),.5)/nt[split_test:].sum()))
        production=matrix(driver,n,np.arange(len(n))<split,c)
        eligible=[r for r in production["rows"] if actual[r["index"]]]
        selected=[r for r in eligible if r["row"]["shrunken"] is not None]
        idx=[r["index"] for r in selected]
        if not idx:
            rows.append({"draw":draw,"words":0,"withheld":len(eligible),"observed_rmse":None,
                         "shrunken_rmse":None,"other_half_inside_parameter_interval":0,"variants":[]})
            continue
        target=observed[idx]
        y=np.array([r["row"]["log2Ratio"] for r in selected])
        sh=np.array([r["row"]["shrunken"] for r in selected])
        lo_prod=np.array([r["row"]["shrunkenLow"] for r in selected]);hi_prod=np.array([r["row"]["shrunkenHigh"] for r in selected])
        result={"draw":draw,"words":len(idx),"withheld":len(eligible)-len(selected),"observed_rmse":float(np.sqrt(np.mean((y-target)**2))),"shrunken_rmse":float(np.sqrt(np.mean((sh-target)**2))),"other_half_inside_parameter_interval":int(np.sum((lo_prod<=target)&(target<=hi_prod))),"variants":[]}
        for pc in [.25,.5,1.]:
            log,v=observed_and_variance(c[:,:split],n[:split],c[:,split:],n[split:],pc)
            for steps in [45,90,360]:
                pred,lo,hi=shrink(log,v,steps)
                result["variants"].append({"pseudocount":pc,"steps":steps,"rmse":float(np.sqrt(np.mean((pred[idx]-target)**2))),"other_half_inside_parameter_interval":int(np.sum((lo[idx]<=target)&(target<=hi[idx]))),"max_production_difference":float(np.max(np.abs(pred[idx]-sh))) if pc==.5 and steps==90 else None})
        rows.append(result)
    return rows
