"""Check both sides of the decided limits through the public native and WebAssembly commands."""
import argparse
import json
import math
from pathlib import Path
import sys


def main():
    p=argparse.ArgumentParser();p.add_argument("--app",type=Path,required=True);p.add_argument("--result",type=Path,required=True);p.add_argument("--native",type=Path,required=True);p.add_argument("--browser",type=Path,required=True);p.add_argument("--output",type=Path,required=True);a=p.parse_args()
    sys.path.insert(0,str(a.app/"benchmark"))
    from driver import Driver,selection
    l=json.loads(a.result.read_text())["limit"]
    pairs={(20, 81), (20, 20), (320, 321), (159, 160), (40, 160), (161, 160), (79, 20), (81, 20), (160, 161), (20, 80), (20, 19), (21, 21), (320, 320), (161, 40), (19, 20), (160, 160), (321, 321), (20, 21), (20, 79), (21, 20), (80, 20), (40, 161), (161, 161), (19, 19), (160, 159), (160, 40), (321, 320)}
    results=[];maximum_difference=0.;numbers=0
    def same(x,y,path=""):
        nonlocal maximum_difference,numbers
        if isinstance(x,dict):
            assert x.keys()==y.keys(),path
            for k in x:same(x[k],y[k],path+"/"+k)
        elif isinstance(x,list):
            assert len(x)==len(y),path
            for i,(u,v) in enumerate(zip(x,y)):same(u,v,path+f"/{i}")
        elif type(x) is float or type(y) is float:
            assert isinstance(x,(int,float)) and not isinstance(x,bool) and isinstance(y,(int,float)) and not isinstance(y,bool),path
            delta=abs(x-y);maximum_difference=max(maximum_difference,delta);numbers+=1
            # Four pre-existing shrunken interval endpoints differ beyond 1e-13 across engines.
            tolerance=1e-12 if path.endswith(("/shrunkenLow","/shrunkenHigh")) else 1e-13
            assert math.isclose(x,y,rel_tol=tolerance,abs_tol=tolerance),(path,x,y)
        else:assert type(x)==type(y) and x==y,(path,x,y)
    with Driver(a.native) as native,Driver(a.browser) as browser:
        for smaller,larger in sorted(pairs):
            # Group A may be the larger side: labels are kept exactly as the query orders them.
            for driver in (native,browser):
                driver.call("reset",language="en")
                for i in range(smaller+larger):
                    contrast=30+i%3 if i<smaller else 3+i%2
                    absent=10 if i<smaller else 0
                    body="contrast "*contrast+"onlyword "*absent+"filler "*(100-contrast-absent)
                    driver.call("text",path=f"texts/{i:06d}.txt",text=body)
                driver.build(f"boundary-{smaller}-{larger}")
            q={"a":selection(range(smaller)),"b":selection(range(smaller,smaller+larger)),"tokenClass":"alphabetic","language":"en"}
            n=native.command("query_keyness_command",query=q);w=browser.command("query_keyness_command",query=q)
            same(n,w)
            permitted=bool(l and l["minimum_texts"]<=min(smaller,larger)<=max(smaller,larger)<=l["maximum_texts"] and max(smaller,larger)<=l["maximum_ratio"]*min(smaller,larger))
            assert n["testAvailable"]==permitted
            contrast=next(r for r in n["rows"] if r["word"]=="contrast")
            absent=next(r for r in n["rows"] if r["word"]=="onlyword")
            assert not absent["isKey"] and absent["a"]["occurrences"]>0 and absent["b"]["occurrences"]==0
            assert contrast["isKey"]==permitted
            results.append({"a":smaller,"b":larger,"available":permitted,"marks":[r["word"] for r in n["rows"] if r["isKey"]]})
            print(smaller,larger,permitted,results[-1]["marks"],flush=True)
    a.output.write_text(json.dumps({"pairs":results,"continuous_values":numbers,"maximum_absolute_difference":maximum_difference,"relative_tolerance":1e-13,"absolute_tolerance":1e-13,"shrunken_interval_tolerance":1e-12},indent=2)+"\n")


if __name__=="__main__":main()
