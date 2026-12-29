"""Extend preregistered fourfold power comparisons that straddle the floor."""
import argparse
import json
from pathlib import Path
from driver import Driver, ROOT
from material import sources,fetch
from revise_keyness_tests import PLAN_REVISION,run_cell

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--corpus",choices=PLAN_REVISION["development"],required=True)
    p.add_argument("--executable",type=Path,required=True)
    args=p.parse_args()
    source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]==args.corpus)
    paths=sorted((ROOT/"raw/C-test-revision/planted").glob(args.corpus+"-*-4.json"))
    with Driver(args.executable) as d:
        d.load(source,fetch(source))
        groups=d.command("query_document_groups_command")
        for path in paths:
            for budget in [300,1000,PLAN_REVISION["maximum_power_draws"]]:
                record=json.loads(path.read_text())
                if len(record["rows"])<PLAN_REVISION["initial_power_draws"]:
                    raise ValueError(f"Incomplete initial power cell {path.name}")
                if all(record["summary"][k]["power_decided"] for k in ("a","b","e","f")):
                    break
                if len(record["rows"])>=budget:
                    continue
                run_cell(d,source,groups,record["size"],record["unequal"],4.0,budget)
            record=json.loads(path.read_text())
            print(path.name,len(record["rows"]),{
                k:(record["summary"][k]["all"]["recovery"],record["summary"][k]["power_decided"])
                for k in ("a","b","e","f")},flush=True)

if __name__=="__main__":main()
