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
    pairs={(19,19),(19,20),(20,19),(20,20),(21,21),(319,319)}
    if l:
        m=l["maximum_smaller"];r=l["maximum_ratio"]
        pairs.update({(m,m),(m+1,m+1),(20,20*r),(20,20*r+1),(20*r,20),(20*r+1,20),(m,m*r),(m+1,m*r)})
    else:
        pairs.update({(40,40),(320,320),(800,800)})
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
            assert math.isclose(x,y,rel_tol=1e-13,abs_tol=1e-13),(path,x,y)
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
            permitted=bool(l and l["minimum_smaller"]<=min(smaller,larger)<=l["maximum_smaller"] and max(smaller,larger)<=l["maximum_ratio"]*min(smaller,larger))
            assert n["testAvailable"]==permitted
            contrast=next(r for r in n["rows"] if r["word"]=="contrast")
            absent=next(r for r in n["rows"] if r["word"]=="onlyword")
            assert not absent["isKey"] and absent["a"]["occurrences"]>0 and absent["b"]["occurrences"]==0
            assert contrast["isKey"]==permitted
            results.append({"a":smaller,"b":larger,"available":permitted,"marks":[r["word"] for r in n["rows"] if r["isKey"]]})
            print(smaller,larger,permitted,results[-1]["marks"],flush=True)
    a.output.write_text(json.dumps({"pairs":results,"continuous_values":numbers,"maximum_absolute_difference":maximum_difference,"relative_tolerance":1e-13,"absolute_tolerance":1e-13},indent=2)+"\n")


if __name__=="__main__":main()
