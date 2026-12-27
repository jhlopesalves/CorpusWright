"""Check the final safety gate against the fixed development draw prefix."""
import json
from driver import Driver, ROOT, keyness
from material import fetch, sources
from run import write_atomic

def main():
    results=[]
    for s in sources():
        corpus=s.get("corpus")
        if s["kind"]!="package" or corpus not in {"british-english","carolina","machado"}:
            continue
        rows=json.loads((ROOT/"raw/K1"/f"{corpus}-1-20.json").read_text())
        with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
            driver.load(s,fetch(s))
            checked=0
            for r in rows:
                if len(r["b"])<3*len(r["a"]):
                    continue
                a=keyness(driver,r["a"],r["b"],s["language"])
                assert not a["testAvailable"] and a["keyWords"]==0
                assert all(x["adjustedP"] is None and not x["isKey"] for x in a["rows"])
                iv=[x for x in a["rows"] if x["low"] is not None and x["high"] is not None]
                assert (len(a["rows"]),len(iv),sum(x["low"]>1 or x["high"]<1 for x in iv))==(r["eligible"],r["intervals"],r["outside"])
                checked+=1
                if checked==30:
                    break
        results.append({"corpus":corpus,"comparisons":checked,"all_adjusted_p_absent":True,"interval_counts_unchanged":True})
        print(results[-1],flush=True)
    write_atomic(ROOT/"raw/C-withholding-proof.json",results)

if __name__=="__main__":
    main()
