"""Replay chance summaries, distinguish the pooled and word-specific experiments."""
import numpy as np
from driver import selection,keyness
from material import fetch
from keyness_experiments import matrix,corpus_counts


def run(driver,source,seed,draws=1000):
    lengths,data,vocab,groups,stream=corpus_counts(driver,source)
    # Small real groups fixed using the group names and seed, not significance.
    rng=np.random.default_rng(seed)
    group=next(ids for name,ids in sorted(groups.items()) if len(ids)>=10)
    ids=rng.choice(group,10,replace=False).tolist()
    a,b=ids[:5],ids[5:]
    driver.load(source,fetch(source))
    query={"a":selection(a),"b":selection(b),"tokenClass":"alphabetic","language":source["language"]}
    observed=driver.command("query_keyness_command",query=query)
    chance=driver.command("query_keyness_chance_command",query=query)
    # Most frequent tested word; not selected for significance or extremeness.
    chosen=max(observed["rows"],key=lambda r:r["a"]["occurrences"]+r["b"]["occurrences"])
    word=driver.command("query_keyness_word_command",query={"comparison":query,"word":chosen["word"]})
    shuffle=word["shuffle"]
    total=sum(shuffle["counts"])+shuffle["noneInA"]+shuffle["allInA"]
    indices=data[:,ids].sum(axis=1)>=20
    y=data[indices][:,ids];n=lengths[ids]
    full=[]
    for i in range(draws):
        side=rng.permutation(np.arange(10)<5)
        answer=matrix(driver,n,side,y)
        full.append(sum(row["row"]["isKey"] for row in answer["rows"]))
    parts=word["a"]+word["b"]
    freq=np.array([p["occurrences"] for p in parts]);length=np.array([p["tokens"] for p in parts])
    abs_ratios=[]
    for i in range(2000):
        side=rng.permutation(np.arange(10)<5)
        ratio=np.log2((max(.5,freq[side].sum())/length[side].sum())/(max(.5,freq[~side].sum())/length[~side].sum()))
        abs_ratios.append(abs(float(ratio)))
    return {"word":chosen["word"],"chance":chance,"word_shuffle":shuffle,"histogram_total":total,
            "exact_total":total==shuffle["shuffles"],"independent_refits":full,
            "independent_mean":float(np.mean(full)),"independent_q95":float(np.quantile(full,.95)),
            "independent_word_abs_quantiles":np.quantile(abs_ratios,[.95,.99]).tolist()}
