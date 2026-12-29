"""Known, individually planted processing errors propagated through actual public commands."""
from collections import Counter,defaultdict
import json
import random
from pathlib import Path

from driver import ROOT,selection,keyness
from corpora import tokenised
from ngrams import build,summary
from reference.measures import dp


def confusion_map(language):
    table=defaultdict(Counter)
    for path in (ROOT/"raw/T1").glob("*.json"):
        if path.name.endswith("summary.json"):continue
        row=json.loads(path.read_text())["scores"]
        if row["language"]!=language:continue
        for a,b,n in row["word_confusions"]:
            if a and b and a!=b:table[a][b]+=n
    return table


def snapshot(driver,texts,query,phrase,language):
    build(driver,texts,language)
    overview=driver.command("compute_corpus_overview_command")
    a,b=[],[]
    groups=driver.command("query_document_groups_command")
    by_name={r["name"]:r["documentIds"] for r in groups}
    a=by_name["a"];b=by_name["b"]
    key=keyness(driver,a,b,language)
    first50=[r["word"] for r in key["rows"] if r["isKey"]][:50]
    stats=summary(driver,query+", "+phrase)
    rate=stats["queries"][0]["stats"]
    phrase_rate=stats["queries"][1]["stats"]
    col=driver.command("query_concordance_collocations_command",query={
      "selection":selection(),"query":query,"span":5,"direction":"both","minCooccurrence":1,"minCollocateFrequency":1,
      "hideStopwords":False,"sortMeasure":"g2","sortKey":"association","sortDirection":"desc","limit":20})
    return {"tokens":overview["totalTokens"],"types":overview["totalTypes"],"hapax":overview["lexicalSpectrum"]["hapaxCount"],
            "mattr":overview["lexicalSpectrum"]["mattrMedian"],"dp":rate["dp"],"query_occurrences":rate["count"],"phrase_occurrences":phrase_rate["count"],"phrase_dp":phrase_rate["dp"],
            "collocates":[r["surface"] for r in col["rows"]],"key_words":key["keyWords"],"first50":first50}


def run(driver,source,seed):
    rng=random.Random(seed)
    stream=list(tokenised(driver,source))
    eligible=[t for _,t in stream if len(t)>1000]
    selected=rng.sample(eligible,40)
    docs=[(f"{'a' if i<20 else 'b'}/t{i:03}.txt",tokens[:1000]) for i,tokens in enumerate(selected)]
    common=Counter(w for _,t in docs for w in t if w.isalpha() and len(w)>2)
    query=common.most_common(6)[-1][0]
    phrase=" ".join(Counter(pair for _,tokens in docs for pair in zip(tokens,tokens[1:])).most_common(6)[-1][0])
    baseline=snapshot(driver,docs,query,phrase,source["language"])
    mapping=confusion_map(source["language"])
    results=[]
    for group in ["both","a"]:
        for proportion in [.01,.02,.05,.10,.20]:
            copied=[(name,list(t)) for name,t in docs]
            all_positions=[(i,j) for i,(name,t) in enumerate(copied) if group=="both" or name.startswith("a/") for j,w in enumerate(t)]
            possible=[(i,j) for i,j in all_positions if copied[i][1][j] in mapping]
            changed=min(len(possible),round(proportion*len(all_positions)))
            for i,j in rng.sample(possible,changed):
                word=copied[i][1][j]
                targets=mapping[word]
                copied[i][1][j]=rng.choices(list(targets),weights=list(targets.values()),k=1)[0]
            result=snapshot(driver,copied,query,phrase,source["language"])
            results.append({"case":f"ocr_{group}","requested":proportion,"realized":changed/len(all_positions),"result":result})
    copied=[(name,(["this","text","comes","from","the","annual","archive","report"]+t if name.startswith("a/") else t)) for name,t in docs]
    results.append({"case":"header","result":snapshot(driver,copied,query,phrase,source["language"])})
    for proportion in [.05,.10,.25]:
        dup=rng.sample(docs,round(len(docs)*proportion))
        copied=docs+[(name.removesuffix(".txt")+"-duplicate.txt",t) for name,t in dup]
        results.append({"case":"duplicate","requested":proportion,"result":snapshot(driver,copied,query,phrase,source["language"])})
    for item in results:
        result=item["result"]
        item["difference"]={k:result[k]-baseline[k] for k in ("tokens","types","hapax","mattr","dp","query_occurrences","phrase_occurrences","phrase_dp","key_words") if result[k] is not None and baseline[k] is not None}
        item["new_first50"]=len(set(result["first50"])-set(baseline["first50"]))
        item["collocate_overlap"]=len(set(result["collocates"])&set(baseline["collocates"]))
    return {"corpus":source["corpus"],"query":query,"phrase":phrase,"seed":seed,"baseline":baseline,"results":results}
