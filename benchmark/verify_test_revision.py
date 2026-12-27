"""Prove the benchmark-only reference entry point preserves existing counts."""
import argparse
import json
from pathlib import Path
from driver import Driver, ROOT, keyness, selection
from material import sources, fetch

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--baseline",type=Path,required=True)
    p.add_argument("--candidate",type=Path,required=True)
    args=p.parse_args()
    source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]=="british-english")
    with Driver(args.baseline) as old, Driver(args.candidate) as new:
        for d in old,new:
            d.load(source,fetch(source))
        all_rows=json.loads((ROOT/"raw/C-test-revision/null/british-english-0-5-1.json").read_text())["rows"]
        rows=all_rows[:2]+[r for r in all_rows if r["methods"][0]["before_direction_filter"]>0][:3]
        for row in rows:
            a,b=row["a"],row["b"]
            first=keyness(old,a,b,source["language"])
            second=keyness(new,a,b,source["language"])
            candidates=new.command("benchmark_keyness_references",query={
                "a":selection(a),"b":selection(b),"tokenClass":"alphabetic","language":source["language"]},
                plantSeed=row["plant_seed"],ratio=1)
            assert candidates["tested"]==len(first["rows"])==len(second["rows"])
            assert candidates["methods"][0]["before_direction_filter"]==first["keyWords"]
            assert candidates["methods"][1]["marked"]==second["keyWords"]
            print("Exact legacy and capped decision counts:",candidates["tested"],first["keyWords"],second["keyWords"])

if __name__=="__main__":
    main()
