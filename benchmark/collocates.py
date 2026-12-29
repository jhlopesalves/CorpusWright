"""Check window counts against independent set unions."""
from collections import Counter

from driver import selection
from reference.measures import window_counts,collocation_scores
from ngrams import build


def exact(driver,check):
    texts=[
        "alpha beta alpha beta alpha delta beta alpha gamma delta beta alpha".split(),
        "alpha beta alpha beta beta delta alpha beta gamma alpha beta".split(),
        "gamma beta alpha alpha beta gamma alpha beta alpha gamma delta".split(),
    ]
    build(driver,[(f"g{i%2}/t{i}.txt",t) for i,t in enumerate(texts)])
    checks=[]
    for query in ["alpha","alpha beta","alpha beta alpha","alpha beta alpha beta"]:
        for span in range(1,11):
            for direction in ["both","left","right"]:
                inside,outside=window_counts(texts,query.split(),span if direction!="right" else 0,span if direction!="left" else 0)
                w,n=sum(inside.values()),sum(inside.values())+sum(outside.values())
                result=driver.command("query_concordance_collocations_command",query={
                    "query":query,"selection":selection(),"caseSensitive":False,"span":span,
                    "direction":direction,"minCooccurrence":1,"minCollocateFrequency":1,
                    "hideStopwords":False,"sortMeasure":"g2","sortKey":"association","sortDirection":"desc","limit":500})
                label=f"{query} {span} {direction}"
                check(checks,label+" window",result["r1"],w)
                check(checks,label+" population",result["n"],n)
                expected=set(inside)
                returned={r["surface"] for r in result["rows"]}
                for word in expected-returned:
                    check(checks,label+" missing candidate "+word,0,inside[word])
                for r in result["rows"]:
                    word=r["surface"]
                    f=inside[word]+outside[word]
                    check(checks,label+" "+word+" cooccurrences",r["o11"],inside[word])
                    check(checks,label+" "+word+" corpus frequency",r["collocateFrequency"],f)
                    if w and n and f and inside[word]<=w:
                        scores=collocation_scores(inside[word],w,f,n)
                        for k,field in [("g2","g2"),("mi","mi"),("mi3","mi3"),("log_ratio","logRatio"),("z","zScore"),("t","tScore")]:
                            check(checks,label+" "+word+" "+k,r[field],scores[k])
    return {"checks":len(checks),"failures":[c for c in checks if not c["equal"]],
            "unsupported":"Unequal nonzero left and right spans are not offered by the present interface."}
