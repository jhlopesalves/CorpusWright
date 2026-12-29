"""Exact sequence checks and planted-rate coverage through N-grams commands."""
import json
import math
import statistics
from collections import Counter
from pathlib import Path
import time

import numpy as np

from driver import selection
from reference.measures import sequences
from reference.inference import wilson


def build(driver, texts, language="en"):
    driver.call("reset",language=language)
    for name,text in texts:
        driver.call("text",path=name,text=" ".join(text))
    driver.build()


def summary(driver, text):
    return driver.command("query_ngrams_summary_command",query={"input":text,"selection":selection()})


def exact_sequences(driver, check):
    cases=[
        ["alpha beta alpha beta alpha gamma".split(),"alpha beta alpha gamma".split()],
        ["alpha alpha alpha alpha".split(),"alpha alpha alpha".split()],
        ["alpha beta gamma delta alpha beta gamma delta".split(),"alpha beta gamma delta alpha beta".split()]
    ]
    checks=[]
    for idx,texts in enumerate(cases):
        build(driver,[(f"g{i}/text.txt",t) for i,t in enumerate(texts)])
        for length in range(2,6):
            expected={key:v for key,v in sequences(texts,length).items() if v>=2}
            result=driver.command("query_ngrams_sequences_command",query={
                "selection":selection(),"length":length,"minimumTexts":1,"includeStopwordsOnly":True,
                "sort":"count","offset":0,"limit":100})
            # Count every retained sequence, not just the returned first row.
            check(checks,f"{idx} {length} number",result["totalSequences"],len(expected))
            for row in result["rows"]:
                key=tuple(row["text"].split())
                check(checks,f"{idx} {length} {row['text']}",row["count"],expected.get(key,0))
    return {"checks":len(checks),"failures":[c for c in checks if not c["equal"]]}


def coverage(driver,size,design,concentrated,draws,seed,prior=()):
    rng=np.random.default_rng(seed)
    rows=list(prior)
    for draw in range(draws):
        ntexts=2*size if design in {"disjoint","partial"} else size
        # Draw known probabilities with the same mean under all conditions.
        # The common random multiplier induces positive covariance between
        # the two phrase rates within a text. Concentrated phrases use a
        # two-point mixture (zero probability in half the texts).
        factor=rng.choice([0.,2.],size=ntexts) if concentrated else np.ones(ntexts)
        texts=[]
        for i,mult in enumerate(factor):
            count=rng.multinomial(100,[.02*mult,.04*mult,1-.06*mult])
            tokens=["alpha"]*count[0]+["beta"]*count[1]+["filler"]*count[2]
            rng.shuffle(tokens)
            texts.append((f"{'a' if i<size else 'b'}/t{i:04}.txt",tokens))
        if draw<len(prior):continue
        build(driver,texts)
        query={"same":"alpha, beta","disjoint":"alpha @a, beta @b","partial":"alpha @a, beta"}[design]
        result=summary(driver,query)
        first,second=result["queries"]
        point=first["stats"]
        ratio=second["ratioToFirst"]
        rate_valid=point["lowPerMillion"] is not None and point["highPerMillion"] is not None
        ratio_valid=ratio is not None and ratio["low"] is not None and ratio["high"] is not None
        rows.append({"rate_defined":rate_valid,"rate_covers":rate_valid and point["lowPerMillion"]<=20000<=point["highPerMillion"],
                     "ratio_defined":ratio_valid,"ratio_covers":ratio_valid and ratio["low"]<=2<=ratio["high"],
                     "same_base":ratio["sameBase"] if ratio else None,"ratio":ratio,
                     "point":point["ratePerMillion"]})
    result={"size":size,"design":design,"concentrated":concentrated,"draws":draws}
    for kind in ["rate","ratio"]:
        defined=sum(r[kind+"_defined"] for r in rows)
        covered=sum(r[kind+"_covers"] for r in rows)
        result[kind]={"defined":defined,"covered":covered,"coverage":covered/defined if defined else None,
                      "interval":wilson(covered,defined) if defined else None,"withheld":draws-defined}
    return result,rows


def real_prediction(driver,source,seed,draws=100):
    from corpora import tokenised
    rng=np.random.default_rng(seed)
    stream=list(tokenised(driver,source))
    sizes=np.asarray([len(t) for _,t in stream])
    grams=[sequences([t],2) for _,t in stream]
    global_counts=Counter()
    for counts in grams:global_counts.update(counts)
    candidate=sorted([g for g,c in global_counts.items() if c>=20],key=lambda g:(global_counts[g],g))
    bands=np.array_split(np.arange(len(candidate)),3)
    indices=[int(i) for b in bands for i in rng.choice(b,min(20,len(b)),replace=False)]
    phrases=[candidate[i] for i in indices]
    y=np.array([[d.get(p,0) for d in grams] for p in phrases],dtype=float)
    groups={}
    for i,(name,_) in enumerate(stream):groups.setdefault(name.split("/")[1],[]).append(i)
    rows=[]
    for n in [2,3,5,10,20,50,200]:
        possible=[x for x in groups.values() if len(x)>=2*n]
        if not possible:continue
        for draw in range(draws):
            ids=rng.choice(possible[draw%len(possible)],2*n,replace=False)
            train,held=ids[:n],ids[n:]
            c=y[:,train];d=y[:,held];nt=sizes[train];nh=sizes[held]
            sum_train=c.sum(axis=1);sum_held=d.sum(axis=1)
            r=sum_train/nt.sum();h=sum_held/nh.sum()
            with np.errstate(divide="ignore",invalid="ignore"):
                # For equal sample sizes, approximate the independent future
                # sampling variance by the training estimate, not the realised
                # held-out variance. This is a predictive approximation.
                var=n/(n-1)*np.sum((c-r[:,None]*nt)**2,axis=1)/sum_train**2
                actual=np.log(h/r)
                ok=(sum_train>0)&(sum_held>0)&np.isfinite(var)&(var>0)
                covered=(np.abs(actual)<=1.96*np.sqrt(2*var))&ok
            rows.append({"size":n,"draw":draw,"defined":int(ok.sum()),"covered":int(covered.sum()),"withheld":len(phrases)-int(ok.sum())})
    return {"corpus":source["corpus"],"phrases":[list(p) for p in phrases],"draws":rows,
            "definition":"Future sample of the same number of texts, independent variance approximated from the training half; ratio of observed rates, not a confidence interval."}
