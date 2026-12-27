"""Apply the fixed collocate diagnostics to the three reserved corpora."""
import argparse
from pathlib import Path
from driver import Driver,ROOT
from material import sources
from collocate_study import run,planted_recovery
from run import PLAN,write_atomic
if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--corpus",required=True)
    p.add_argument("--executable",type=Path,required=True)
    p.add_argument("--draws",type=int,default=1000)
    args=p.parse_args()
    if args.corpus not in PLAN["held_out"]:raise ValueError("Reserved corpus required")
    source=next(r for r in sources() if r["kind"]=="package" and r["corpus"]==args.corpus)
    with Driver(args.executable) as d:
        out=ROOT/"raw"/"M2-heldout"
        measured=run(d,source,PLAN["seed"],draws=args.draws)
        write_atomic(out/(args.corpus+".json"),measured)
        write_atomic(out/(args.corpus+"-planted.json"),planted_recovery(d,source,PLAN["seed"],[x["query"] for x in measured["queries"]]))
