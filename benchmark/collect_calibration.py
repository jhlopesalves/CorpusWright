"""Compact the calibration experiments; keep all raw draws outside git."""
import json
from pathlib import Path
import numpy as np
from reference.inference import cluster_ratio_interval
from run import ROOT,PLAN,write_atomic,metadata

def read(path):return json.loads(path.read_text())
def strip(d):return {k:v for k,v in d.items() if k not in ("rows","rate_rows")}
def files(pattern):return sorted((ROOT/"raw").glob(pattern))
def paired_ratio(before,after,seed):
    # Different denominators when intervals are withheld; pair by draw,
    # resample the comparisons and calculate each conditional coverage.
    a,b=np.asarray(before),np.asarray(after)
    if not a[:,1].sum() or not b[:,1].sum():return None
    rng=np.random.default_rng(seed)
    diff=[]
    for _ in range(100):
        ix=rng.integers(len(a),size=(100,len(a)))
        den_a=a[ix,1].sum(axis=1);den_b=b[ix,1].sum(axis=1)
        ok=(den_a>0)&(den_b>0)
        diff.extend(b[ix,0].sum(axis=1)[ok]/den_b[ok]-a[ix,0].sum(axis=1)[ok]/den_a[ok])
    return dict(estimate=float(b[:,0].sum()/b[:,1].sum()-a[:,0].sum()/a[:,1].sum()),
                interval=np.quantile(diff,[.025,.975]).tolist())

def calibration_metadata(area):
    return metadata(area)|{"core_commit":"8f089869dadff69d95db631b59a91986fac55b66",
                           "definition":"Candidate comparisons use the frozen Part B executable and original seeds."}
def main():
    out=ROOT/"results"/"part-c"
    intervals=[]
    for path in files("C-intervals/*/*.json"):
        record=read(path)
        if path.parent.name=="synthetic":
            value=strip(record)
            value["ratio_paired_difference"]=paired_ratio(record["rows"]["normal"],record["rows"]["jackknife-50-1.0"],record["seed"])
            value["rate_paired_difference"]=paired_ratio(record["rate_rows"]["normal"],record["rate_rows"]["jackknife-50-1.0"],record["seed"])
        else:
            value=strip(record)
            value["paired_difference"]=paired_ratio(record["rows"]["normal"],record["rows"]["jackknife-5-1.0"],record["seed"])
        intervals.append(value)
    write_atomic(out/"interval-candidates.json",{**calibration_metadata("C-S2-intervals"),"cells":intervals})
    tests=[strip(read(p)) for p in files("C-tests/*/*.json") if p.parent.name in ("development","held_out") and "summary" in read(p)]
    # The failed reserved regime stays numerically visible; withholding is
    # a separate product decision and cannot turn it into a passing test.
    for cell in tests:
        cell["final_test_available"]=not (cell["unequal"] and 20<=cell["size"]<40)
        if not cell["final_test_available"]:
            cell["withholding_reason"]="Frozen AMALGUM 20 versus rest failed the Wilson upper bound."
    generated=[strip(read(p))|{"cell":p.stem,"candidate":"capped" if p.parent.name.endswith("capped") else "uncapped"} for p in files("C-generated*/*.json")]
    power=[]
    for path in files("C-tests/planted*/*.json"):
        d=read(path);r=d["rows"];n=[x["planted"] for x in r]
        counts={k:sum(x[k] for x in r) for k in ("planted","current_true","finite_t_true","current_false","finite_t_false")}
        if sum(n):
            a,b=[[x[k] for x in r] for k in ("current_true","finite_t_true")]
            counts["current_power"]=cluster_ratio_interval(a,n,d["seed"])
            counts["finite_power"]=cluster_ratio_interval(b,n,d["seed"])
            counts["paired_power_difference"]=cluster_ratio_interval(np.asarray(b)-a,n,d["seed"])
        power.append(strip(d)|counts|{"candidate":"capped" if path.parent.name.endswith("capped") else "uncapped"})
    permutation=[{"corpus":p.stem,"cells":read(p)} for p in files("C-permutation/*.json")]
    write_atomic(out/"test-candidates.json",{**calibration_metadata("C-S2-tests"),"real":tests,"generated":generated,"power":power,"permutation_pilot":permutation})
    prediction=[strip(read(p)) for p in files("C-M3-prediction/*/*.json")]
    write_atomic(out/"ngram-prediction.json",{**calibration_metadata("C-M3-prediction"),"cells":prediction})
    print(len(intervals),len(tests),len(generated),len(power),len(prediction),flush=True)

if __name__=="__main__":main()
