"""Separate exact boundary decisions from pre-existing continuous discrepancies."""
import argparse
import ast
import json
import math
from pathlib import Path

from driver import Driver, selection
from run import write_atomic


def main():
    p=argparse.ArgumentParser()
    for name in ("result","native","browser","previous-native","previous-browser","out"):
        p.add_argument("--"+name,type=Path,required=True)
    args=p.parse_args()
    limit=json.loads(args.result.read_text())["limit"]
    pairs_line=next(line for line in Path(__file__).with_name("check_limits_boundaries.py").read_text().splitlines() if line.strip().startswith("pairs="))
    pairs=sorted(ast.literal_eval(pairs_line.split("=",1)[1]))
    result={"pairs":[],"final_strict_differences":[],"previous_strict_differences":[],"continuous_values":0,"max_absolute_difference":0.0}
    def compare(a,b,pair,field="",previous=False):
        if isinstance(a,dict):
            assert a.keys()==b.keys(),(pair,field)
            for k in a:compare(a[k],b[k],pair,field+"/"+k,previous)
        elif isinstance(a,list):
            assert len(a)==len(b),(pair,field)
            for i,(x,y) in enumerate(zip(a,b)):compare(x,y,pair,field+f"/{i}",previous)
        elif type(a) is float or type(b) is float:
            assert isinstance(a,(int,float)) and not isinstance(a,bool) and isinstance(b,(int,float)) and not isinstance(b,bool),(pair,field)
            diff=abs(a-b)
            if not previous:
                result["continuous_values"]+=1
                result["max_absolute_difference"]=max(result["max_absolute_difference"],diff)
            if not math.isclose(a,b,rel_tol=1e-13,abs_tol=1e-13):
                result["previous_strict_differences" if previous else "final_strict_differences"].append({"pair":list(pair),"field":field,"native":a,"wasm":b,"absolute_difference":diff})
        else:assert type(a)==type(b) and a==b,(pair,field,a,b)

    def unchanged(value):
        return {"a":value["a"],"b":value["b"],"wordsCompared":value["wordsCompared"],"rows":[{k:v for k,v in row.items() if k not in ("isKey","adjustedP")} for row in value["rows"]]}

    with Driver(args.native) as native, Driver(args.browser) as wasm, Driver(args.previous_native) as old_native, Driver(args.previous_browser) as old_wasm:
        for a,b in pairs:
            outputs=[]
            for driver in (native,wasm,old_native,old_wasm):
                driver.call("reset",language="en")
                for i in range(a+b):
                    c=30+i%3 if i<a else 3+i%2
                    absent=10 if i<a else 0
                    driver.call("text",path=f"texts/{i:06d}.txt",text="contrast "*c+"onlyword "*absent+"filler "*(100-c-absent))
                driver.build(f"boundary-{a}-{b}")
                query={"a":selection(range(a)),"b":selection(range(a,a+b)),"tokenClass":"alphabetic","language":"en"}
                outputs.append(driver.command("query_keyness_command",query=query))
            n,w,on,ow=outputs
            # The revised limit must not change estimates on either engine.
            assert unchanged(n)==unchanged(on),(a,b,"native estimates changed")
            assert unchanged(w)==unchanged(ow),(a,b,"portable estimates changed")
            compare(n,w,(a,b));compare(on,ow,(a,b),previous=True)
            permitted=bool(limit and limit["minimum_texts"]<=min(a,b)<=max(a,b)<=limit["maximum_texts"] and max(a,b)<=limit["maximum_ratio"]*min(a,b))
            for v in (n,w):
                assert v["testAvailable"]==permitted
                contrast=next(r for r in v["rows"] if r["word"]=="contrast")
                absent=next(r for r in v["rows"] if r["word"]=="onlyword")
                assert contrast["isKey"]==permitted and not absent["isKey"]
                assert all(r["adjustedP"] is None for r in v["rows"])== (not permitted)
            result["pairs"].append({"a":a,"b":b,"available":permitted,"marks":[r["word"] for r in n["rows"] if r["isKey"]]})
            print(a,b,permitted,result["pairs"][-1]["marks"],flush=True)
    # Strict failures are retained, not reclassified as passes. Prove they are
    # identical pre-existing differences of posterior endpoints.
    assert result["final_strict_differences"]==result["previous_strict_differences"]
    assert all(v["field"].endswith(("/shrunkenLow","/shrunkenHigh","/shrunken")) for v in result["final_strict_differences"])
    result["strict_tolerance"]=1e-13
    result["strict_pass"]=not result["final_strict_differences"]
    result["unchanged_estimates_exact_per_engine"]=True
    result["discrete_parity"]=True
    print("Decision pairs",len(result["pairs"]),"strict numeric failures",len(result["final_strict_differences"]),"max",result["max_absolute_difference"],flush=True)
    write_atomic(args.out,result)


if __name__=="__main__":main()
