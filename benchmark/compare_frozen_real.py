"""Count candidate decisions on each unique published corpus comparison."""
import argparse
import itertools
from pathlib import Path
from driver import Driver,ROOT,selection
from material import sources,fetch
from verify_frozen_test import frozen
from run import write_atomic

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--corpus",required=True)
    p.add_argument("--executable",type=Path,required=True)
    args=p.parse_args()
    choice=frozen()
    source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]==args.corpus)
    def canonical(a,b):
        return tuple(sorted((tuple(sorted(a)),tuple(sorted(b)))))
    with Driver(args.executable) as driver:
        driver.load(source,fetch(source))
        groups=driver.command("query_document_groups_command")
        by_name={g["name"]:g["documentIds"] for g in groups}
        all_ids=sorted(set().union(*(set(v) for v in by_name.values())))
        pairs=[(a,b,by_name[a],by_name[b]) for a,b in itertools.combinations(by_name,2)]
        pairs.extend((a,"rest",ids,sorted(set(all_ids)-set(ids))) for a,ids in by_name.items())
        seen=set();rows=[]
        for a,b,ids_a,ids_b in pairs:
            key=canonical(ids_a,ids_b)
            if key in seen or min(len(ids_a),len(ids_b))<2:continue
            seen.add(key)
            r=driver.command("benchmark_keyness_references",query={"a":selection(ids_a),"b":selection(ids_b),
                "tokenClass":"alphabetic","language":source["language"]},plantSeed=0,ratio=1)
            smaller=min(len(ids_a),len(ids_b));larger=max(len(ids_a),len(ids_b))
            old_b=2<=smaller<=40 and not (20<=smaller<40 and larger>=3*smaller)
            # Numeric eligibility remains independent of whether the test is
            # eventually approved on the real comparisons.
            rows.append({"a":a,"b":b,"smaller":smaller,"larger":larger,"b_former_available":old_b,
                         "candidate_in_measured_size_range":choice["minimum_offered_size"]<=smaller<=choice["maximum_measured_size"],**r})
            print(source["corpus"],a,b,smaller,larger,[x["marked"] for x in r["methods"]],flush=True)
        write_atomic(ROOT/"raw/C-test-revision/real"/f"{args.corpus}.json",{"corpus":args.corpus,"source_sha256":source["sha256"],"comparisons":rows})

if __name__=="__main__":main()
