"""Paired before/after measurements from frozen raw benchmark records.

Only numerical summaries are written; unit identifiers and raw text stay
outside the result. Each ratio is re-estimated after resampling whole units.
"""
import argparse,json
from pathlib import Path
from collections import defaultdict
import numpy as np
from run import ROOT,PLAN,write_atomic
from reference.inference import paired_bootstrap

SEED=PLAN["seed"]
def read(p):return json.loads(p.read_text())

def paired(label,old,new,metric,denominator,unit):
    # old/new dictionaries of paired source-unit counts.
    common=sorted(old.keys()&new.keys())
    if not common:return None
    def values(rows):return np.array([[rows[k][metric],rows[k][denominator]] for k in common],dtype=float)
    a,b=values(old),values(new)
    if not a[:,1].sum() or not b[:,1].sum():return None
    x,y=a[:,0].sum()/a[:,1].sum(),b[:,0].sum()/b[:,1].sum()
    bounds=None
    if len(common)>=10:
        rng=np.random.default_rng(SEED);differences=[]
        for i in range(100):
            ix=rng.integers(len(common),size=(100,len(common)))
            d0=a[ix,1].sum(axis=1);d1=b[ix,1].sum(axis=1)
            ok=(d0>0)&(d1>0)
            differences.extend(b[ix,0].sum(axis=1)[ok]/d1[ok]-a[ix,0].sum(axis=1)[ok]/d0[ok])
        if differences:bounds=np.quantile(differences,[.025,.975]).tolist()
    return dict(experiment=label,metric=metric,unit=unit,units=len(common),
                before_numerator=int(a[:,0].sum()),before_denominator=int(a[:,1].sum()),
                after_numerator=int(b[:,0].sum()),after_denominator=int(b[:,1].sum()),
                before=float(x),after=float(y),difference=float(y-x),interval=bounds,
                unmatched_before=len(old)-len(common),unmatched_after=len(new)-len(common))

def page_metrics(rows):
    for r in rows:
        r["ordered_errors"]=sum(r.get(k,0) for k in ("substitutions","insertions","omissions"))
    return rows

def combine(rows,unit):
    out=defaultdict(lambda:defaultdict(float))
    for r in rows:
        for k in ("words_right","reference_words","accented_right","accented_words","char_errors","reference_chars","ordered_errors"):
            out[str(r[unit])][k]+=r.get(k,0)
    return dict(out)

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--baseline",required=True,type=Path)
    p.add_argument("--output",required=True,type=Path)
    args=p.parse_args()
    new=ROOT/"raw";old=args.baseline;out=[]
    metrics=[("words_right","reference_words"),("accented_right","accented_words"),("char_errors","reference_chars"),("ordered_errors","reference_words")]
    for folder in ("T1","T1-heldout"):
        if not (new/folder).exists():continue
        def load_pages(root):
            rows=[read(f)["scores"] for f in (root/folder).glob("*.json") if f.name not in ("summary.json","development-summary.json")]
            return page_metrics(rows)
        a,b=load_pages(old),load_pages(new)
        # The source-volume grouping, not page count, is the resampling unit.
        manifest=read(ROOT/("scan-sources.json" if folder=="T1" else "heldout-scan-sources.json"))["pages"]
        import re
        if folder=="T1":
            volume={}
            for r in manifest:
                m=re.search(r"/download/([^/]+)/",r.get("image_address",""))
                volume[r["name"]]=m.group(1) if m else r["name"]
        else:volume={r["name"]:r["name"] for r in manifest}
        for r in a+b:r["unit"]=volume[r["name"]]
        for language in ("all","en","fr","pt"):
            for metric,den in metrics:
                rr=paired(f"{folder}:{language}",combine([r for r in a if language=="all" or r["language"]==language],"unit"),
                          combine([r for r in b if language=="all" or r["language"]==language],"unit"),metric,den,"volume")
                if rr:out.append(rr)
    if (new/"T2").exists():
        a=page_metrics([read(f) for f in (old/"T2").glob("*.json")])
        b=page_metrics([read(f) for f in (new/"T2").glob("*.json")])
        for label in sorted({(r["language"],r["kind"],r["level"]) for r in b},key=str):
            aa=combine([r for r in a if (r["language"],r["kind"],r["level"])==label],"unit")
            bb=combine([r for r in b if (r["language"],r["kind"],r["level"])==label],"unit")
            for metric,den in metrics:
                rr=paired("T2:"+":".join(map(str,label)),aa,bb,metric,den,"synthetic source text")
                if rr:out.append(rr)
    if (new/"T3.json").exists():
        a,b=page_metrics(read(old/"T3.json")),page_metrics(read(new/"T3.json"))
        for label in sorted({(r["language"],r["kind"]) for r in b}):
            aa=combine([r for r in a if (r["language"],r["kind"])==label],"unit")
            bb=combine([r for r in b if (r["language"],r["kind"])==label],"unit")
            for metric,den in metrics:
                rr=paired("T3:"+":".join(label),aa,bb,metric,den,"synthetic source text")
                if rr:out.append(rr)
    for p in sorted((new/"U2").glob("*.json")):
        a=read(old/"U2"/p.name);b=read(p)
        for metric,den in (("boundary_match","surface_true"),("pos_correct","surface_true"),("pos_correct","boundary_match"),("lemma_correct","surface_true"),("lemma_equivalent","surface_true"),("known_pos_correct","known_total"),("unseen_pos_correct","unseen_total")):
            if metric.startswith("lemma") and "lemma_status" in b["results"]:continue
            aa={k:r for k,r in a["units"].items() if metric in r and den in r}
            bb={k:r for k,r in b["units"].items() if metric in r and den in r}
            rr=paired("U2:"+p.stem,aa,bb,metric,den,"text or sentence")
            if rr:out.append(rr)
    for area in ("K1","K2","K3","M3"):
        for p in sorted((new/area).glob("*.json")):
            if not (old/area/p.name).exists():continue
            a,b=read(old/area/p.name),read(p)
            if area=="K1":
                if not isinstance(a,list) or not isinstance(b,list):continue
                def transform(rows):
                    return {r["draw"]:{"covered":r["intervals"]-r["outside"],"defined":r["intervals"],"family":int(r["keys"]>0),"comparison":1,
                                       "withheld":r["eligible"]-r["intervals"],"eligible":r["eligible"]} for r in rows}
                aa,bb=transform(a),transform(b)
                combos=[("covered","defined"),("family","comparison"),("withheld","eligible")]
            elif area=="M3":
                def tr(rows):
                    return {i:{k:int(bool(r[k])) for k in ("rate_defined","rate_covers","ratio_defined","ratio_covers")} for i,r in enumerate(rows)}
                aa,bb=tr(a["raw"]),tr(b["raw"])
                combos=[("rate_covers","rate_defined"),("ratio_covers","ratio_defined")]
            else:
                def tr(rows):
                    return {i:r|{"family":int(r["false"]>0),"comparison":1} for i,r in enumerate(rows) if not r.get("invalid")}
                aa,bb=tr(a["result"]["rows"]),tr(b["result"]["rows"])
                combos=[("family","comparison"),("covered","defined"),("selected_covered","selected_defined"),("true_positive","planted"),("false","keys"),("wrong_direction","true_positive")]
            for metric,den in combos:
                rr=paired(area+":"+p.stem,aa,bb,metric,den,"comparison")
                if rr:out.append(rr)
    write_atomic(args.output,{"seed":SEED,"bootstrap_repetitions":10000,"rows":out})
    print(len(out),"paired numerical measurements")

if __name__=="__main__":main()
