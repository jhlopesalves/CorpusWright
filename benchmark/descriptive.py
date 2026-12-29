"""Compare independent formulae on the same documented surface token stream."""
from collections import Counter,defaultdict
import math
import statistics

from corpora import tokenised
from driver import selection
from material import fetch
from reference import measures


def whole_corpus(driver,source,check):
    overview=driver.load(source,fetch(source))
    texts=[tokens for _,tokens in tokenised(driver,source) if tokens]
    counters=[Counter(tokens) for tokens in texts]
    total=sum(counters,Counter())
    ranges=sum((Counter(set(t)) for t in texts),Counter())  # one per text
    lengths=[len(t) for t in texts]
    n=sum(lengths)
    checks=[]
    check(checks,"tokens",overview["totalTokens"],n)
    check(checks,"types",overview["totalTypes"],len(total))
    check(checks,"gini",overview["balance"]["gini"],measures.gini(lengths))
    check(checks,"entropy",overview["frequencyConcentration"]["shannonEntropyBits"],measures.entropy(texts))
    spectrum=Counter(total.values())
    for row in overview["lexicalSpectrum"]["frequencySpectrum"]:
        check(checks,f"spectrum {row['frequency']}",row["typeCount"],spectrum[row["frequency"]])
    ranked=sorted(total.values(),reverse=True)
    for row in overview["rankFrequency"]["points"]:
        check(checks,f"rank {row['rank']}",row["frequency"],ranked[row["rank"]-1])
    incidence=Counter(ranges.values())
    for point in overview["vocabularyGrowth"]["meanPoints"]:
        k=point["documents"]
        denominator=math.comb(len(texts),k)
        expected=math.fsum(count*(1-math.comb(len(texts)-r,k)/denominator if len(texts)-r>=k else 1) for r,count in incidence.items())
        check(checks,f"growth {k}",point["types"],expected)
    mattr=[measures.mattr(t) for t in texts if len(t)>=100]
    mtld=[m for t in texts if len(t)>=100 and (m:=measures.mtld(t)) is not None]
    check(checks,"MATTR median",overview["lexicalSpectrum"]["mattrMedian"],statistics.median(mattr))
    check(checks,"MTLD median",overview["lexicalSpectrum"]["mtldMedian"],statistics.median(mtld))
    positions=defaultdict(list)
    for idx,c in enumerate(counters):
        for word,count in c.items():
            positions[word].append((idx,count))
    offset=0
    while True:
        page=driver.command("query_frequency_list_command",query={"selection":selection(),"query":"","matchMode":"contains","minimumFrequency":1,"tokenClass":"all","hideStopwords":False,"groupBy":"surface","caseFold":True,"sortKey":"frequency","sortDirection":"desc","offset":offset,"limit":500})
        for item in page["items"]:
            word=item["token"]
            f=total[word]
            check(checks,word+" frequency",item["frequency"],f)
            check(checks,word+" range",item["documentFrequency"],ranges[word])
            check(checks,word+" rate",item["ratePerMillion"],f*1_000_000/n)
            if f:
                # L1 distance over present positions and remaining exposure mass.
                exposed=sum(lengths[i] for i,_ in positions[word])
                expected=.5*(math.fsum(abs(c/f-lengths[i]/n) for i,c in positions[word])+1-exposed/n)
                check(checks,word+" DP",item["dispersion"],expected)
        offset+=len(page["items"])
        if offset>=page["totalTerms"] or not page["items"]:
            break
    failures=[row for row in checks if not row["equal"]]
    return {"corpus":source["corpus"],"source_sha256":source["sha256"],"checks":len(checks),"failures":len(failures),"examples":failures[:30],"unit_count":len(texts)}
