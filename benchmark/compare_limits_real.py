"""Re-evaluate the same 242 unique Playground comparisons through the new public query."""
import argparse
import itertools
import json
from pathlib import Path

from driver import Driver, selection
from material import sources, fetch
from run import write_atomic


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--corpus",required=True)
    p.add_argument("--executable",required=True,type=Path)
    p.add_argument("--previous",required=True,type=Path)
    p.add_argument("--limits",required=True,type=Path)
    p.add_argument("--output",required=True,type=Path)
    args=p.parse_args()
    source=next(r for r in sources() if r["corpus"]==args.corpus and r["kind"]=="package")
    prior=json.loads((args.previous/f"{args.corpus}.json").read_text())
    assert prior["source_sha256"]==source["sha256"]
    prior_by_pair={(r["a"],r["b"]):r for r in prior["comparisons"]}
    limits=json.loads(args.limits.read_text())["limit"]
    def canonical(a,b):
        return tuple(sorted((tuple(sorted(a)),tuple(sorted(b)))))
    output=[]
    with Driver(args.executable) as d:
        d.load(source,fetch(source))
        groups=d.command("query_document_groups_command")
        by_name={g["name"]:g["documentIds"] for g in groups}
        all_ids=sorted(set().union(*(set(v) for v in by_name.values())))
        pairs=[(a,b,by_name[a],by_name[b]) for a,b in itertools.combinations(by_name,2)]
        pairs.extend((a,"rest",ids,sorted(set(all_ids)-set(ids))) for a,ids in by_name.items())
        seen=set()
        for a,b,ids_a,ids_b in pairs:
            key=canonical(ids_a,ids_b)
            if key in seen or min(len(ids_a),len(ids_b))<2:
                continue
            seen.add(key)
            smaller,larger=sorted((len(ids_a),len(ids_b)))
            old=prior_by_pair[a,b]
            assert (smaller,larger)==(old["smaller"],old["larger"])
            allowed=bool(limits and limits["minimum_texts"]<=smaller<=larger<=limits["maximum_texts"] and larger<=limits["maximum_ratio"]*smaller)
            query={"a":selection(ids_a),"b":selection(ids_b),"tokenClass":"alphabetic","language":source["language"]}
            actual=d.command("query_keyness_command",query=query)
            words=sorted(r["word"] for r in actual["rows"] if r["isKey"])
            assert actual["testAvailable"]==allowed
            assert actual["wordsCompared"]==old["tested"]
            assert len(words)==len(set(words))==actual["keyWords"]
            assert all(r["a"]["occurrences"]>0 and r["b"]["occurrences"]>0 for r in actual["rows"] if r["isKey"])
            if allowed:
                f=d.command("benchmark_keyness_f",query=query,plantSeed=0,ratio=1.)
                assert words==sorted(f["marked_words"])
                assert actual["keyWords"]==old["methods"][3]["marked"]
            else:
                assert not words and all(r["adjustedP"] is None for r in actual["rows"])
            output.append({"a":a,"b":b,"smaller":smaller,"larger":larger,"words":actual["wordsCompared"],
                           "former_available":old["b_former_available"],"former_marks":old["methods"][1]["marked"] if old["b_former_available"] else 0,
                           "diagnostic_f_marks":old["methods"][3]["marked"],"available":allowed,"marks":len(words),"marked_words":words})
            write_atomic(args.output,{"corpus":args.corpus,"source_sha256":source["sha256"],"comparisons":output})
            print(args.corpus,a,b,smaller,larger,allowed,len(words),flush=True)
    assert len(output)==len(prior_by_pair)


if __name__=="__main__":
    main()
