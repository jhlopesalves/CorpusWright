"""Verify the final formatted build against the previously replayed marked words."""
import argparse
import hashlib
import json
from pathlib import Path
from driver import Driver, selection
from run import write_atomic
from verify_frozen_test import load_fresh
from verify_ratio_optimisation import saved_draws
from wikipedia_sample import load_sample


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--archive",type=Path,required=True)
    p.add_argument("--executable",type=Path,required=True)
    p.add_argument("--english",type=Path,required=True)
    p.add_argument("--portuguese",type=Path,required=True)
    p.add_argument("--parity",type=Path,required=True)
    p.add_argument("--source",required=True)
    args=p.parse_args()
    previous=json.loads((args.parity/f"{args.source}.json").read_text())
    reference={(r["unequal"],r["size"],r["ratio"],r["draw"]):r for r in previous["rows"]}
    rows=[(k,r) for k,r,_ in saved_draws(args.archive) if k[4]==args.source]
    with Driver(args.executable) as driver:
        source,_=load_sample(driver,args.portuguese) if args.source.endswith("sample4096") else load_fresh(driver,args.source,args.english if args.source=="plos-scholarly" else args.portuguese)
        for key,row in rows:
            _,unequal,size,ratio,_=key
            old=reference[(unequal,size,ratio,row["draw"])]
            after=driver.command("benchmark_keyness_f",query={"a":selection(row["a"]),"b":selection(row["b"]),"tokenClass":"alphabetic","language":source["language"]},plantSeed=row["plant_seed"],ratio=float(ratio))
            assert after["marked_words"]==old["marked_words"] and after["tested"]==old["tested"] and after["fits"]==old["fit_count"], (key, row["draw"])
            assert after["f"]==row["methods"][3],(key,row["draw"])
    write_atomic(args.parity/f"final-{args.source}.json",{"source":source,"draws":len(rows),"binary_sha256":hashlib.sha256(args.executable.read_bytes()).hexdigest(),"mismatches":0})
    print(args.source,len(rows),"identical",flush=True)


if __name__=="__main__":
    main()
