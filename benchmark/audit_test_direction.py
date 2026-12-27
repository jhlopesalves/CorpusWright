"""Read the exact already-measured planted draws; preserve every previous count."""
import argparse
import json
from pathlib import Path
from driver import Driver,ROOT,selection
from material import sources,fetch
from revise_keyness_tests import PLAN_REVISION,METHODS,BANDS
from run import write_atomic
from reference.inference import cluster_ratio_interval
import numpy as np

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--corpus",choices=PLAN_REVISION["development"],required=True)
    p.add_argument("--executable",type=Path,required=True)
    p.add_argument("--ratio",type=float)
    args=p.parse_args()
    s=next(r for r in sources() if r["kind"]=="package" and r["corpus"]==args.corpus)
    with Driver(args.executable) as driver:
        driver.load(s,fetch(s))
        for path in sorted((ROOT/"raw/C-test-revision/planted").glob(args.corpus+"-*.json")):
            data=json.loads(path.read_text())
            if args.ratio and data["ratio"]!=args.ratio:continue
            out=ROOT/"raw/C-test-revision/direction"/path.name
            prior=json.loads(out.read_text())["rows"] if out.exists() else []
            rows=list(prior)
            for i,old in enumerate(data["rows"]):
                if i<len(prior):continue
                r=driver.command("benchmark_keyness_references",query={
                    "a":selection(old["a"]),"b":selection(old["b"]),"tokenClass":"alphabetic",
                    "language":s["language"]},plantSeed=old["plant_seed"],ratio=data["ratio"])
                for key in ("a_texts","b_texts","tested","planted","one_side_eligible","interval_available"):
                    assert r[key]==old[key],(path.name,i,key)
                for j,m in enumerate(r["methods"]):
                    assert {k:m[k] for k in old["methods"][j]}==old["methods"][j],(path.name,i,METHODS[j])
                rows.append({"draw":i,"planted":r["planted"],"methods":r["methods"]})
                if i%10==0 or i==len(data["rows"])-1:
                    write_atomic(out,{"source":path.name,"rows":rows,"exact_prior_match":True})
            summary={}
            den=np.asarray([r["planted"] for r in rows])
            for j,m in enumerate(METHODS):
                old=np.asarray([r["methods"][j]["recovered"] for r in rows])
                wrong=np.asarray([r["methods"][j]["wrong_direction"] for r in rows])
                equal=np.asarray([r["methods"][j]["equal_direction"] for r in rows])
                correct=old-wrong-equal
                assert np.all(correct>=0)
                out_row={"wrong_direction":wrong.sum(axis=0).tolist(),"equal_direction":equal.sum(axis=0).tolist(),
                         "recovered":old.sum(axis=0).tolist(),"correct":correct.sum(axis=0).tolist(),
                         "correct_recovery":cluster_ratio_interval(correct.sum(axis=1),den.sum(axis=1),data["seed"])}
                out_row["bands"]={band:cluster_ratio_interval(correct[:,i],den[:,i],data["seed"]) if den[:,i].sum() else None for i,band in enumerate(BANDS)}
                summary[m]=out_row
            write_atomic(out,{"source":path.name,"rows":rows,"exact_prior_match":True,"summary":summary})
            print(path.name,len(rows),{m:(x["correct_recovery"],sum(x["wrong_direction"]),sum(x["equal_direction"])) for m,x in summary.items()},flush=True)

if __name__=="__main__":main()
