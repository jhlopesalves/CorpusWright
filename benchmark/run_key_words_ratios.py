"""Run the committed size and ratio grid with decision-only rule f."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
import tomllib

import numpy as np

from driver import Driver, ROOT, selection
from reference.inference import cluster_ratio_interval, wilson
from run import write_atomic
from sealed_journal import records, save_batch
from verify_frozen_test import load_fresh

PLAN_PATH = ROOT / "key-words-ratios-plan.toml"
PLAN = tomllib.loads(PLAN_PATH.read_text())
BANDS = ("20-49", "50-199", "200+")
REUSE = {"plos-scholarly": (20, 40, 80, 160),
         "brazil-federal-laws": (20, 40, 80, 160),
         "portuguese-wikipedia": (20, 40, 80, 160, 320)}


def committed_plan():
    raw = subprocess.check_output(["git", "-C", str(ROOT.parent), "show", "HEAD:benchmark/key-words-ratios-plan.toml"])
    assert raw == PLAN_PATH.read_bytes()
    assert hashlib.sha256(raw).hexdigest() == "acc01030f00acb64f898c81ead3a8d2d1edf6e7b685840df0169fe3b60e91287"
    return hashlib.sha256(raw).hexdigest()


def load_french(driver, root):
    manifest_path = root / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    source_meta = json.loads((ROOT / "key-words-ratios-french-source.json").read_text())
    assert manifest["revision"] == source_meta["revision"]
    assert manifest["version"] == source_meta["version"]
    assert len(manifest["articles"]) == manifest["texts"]
    files = sorted(root.joinpath("articles").glob("*.txt"))
    assert [str(path.relative_to(root)) for path in files] == [a["path"] for a in manifest["articles"]]
    h = hashlib.sha256()
    # Check the full selected corpus manifest before loading any text into the engine.
    for article, path in zip(manifest["articles"], files):
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        assert digest == article["sha256"]
        h.update(article["path"].encode() + b"\0" + bytes.fromhex(digest))
    assert h.hexdigest() == manifest["sha256"]
    frozen = json.loads((ROOT / "key-words-ratios-french-selected.json").read_text())
    assert frozen["sha256"] == manifest["sha256"] and frozen["manifest_sha256"] == hashlib.sha256(manifest_path.read_bytes()).hexdigest()
    assert frozen["texts"] == manifest["texts"]
    assert subprocess.check_output(["git", "-C", str(ROOT.parent), "show", "HEAD:benchmark/key-words-ratios-french-selected.json"]) == (ROOT / "key-words-ratios-french-selected.json").read_bytes()
    driver.call("reset", language="fr")
    for article, path in zip(manifest["articles"], files):
        driver.call("text", path=article["path"], text=path.read_text(encoding="utf-8"))
    driver.build(manifest["sha256"])
    source = {"corpus":"french-wikipedia","language":"fr","revision":manifest["revision"],"sha256":manifest["sha256"],"texts":manifest["texts"],"manifest_sha256":frozen["manifest_sha256"]}
    return source, [{"name":"articles","documentIds":list(range(manifest["texts"]))}]


def cell_index(corpus, smaller, group_ratio):
    return PLAN["corpora"].index(corpus) * 1000 + PLAN["sizes"].index(smaller) * 10 + PLAN["ratios"].index(group_ratio)


def schedule(groups, corpus, smaller, group_ratio, count):
    eligible = sorted([g for g in groups if len(g["documentIds"]) >= smaller*(1+group_ratio)], key=lambda g:g["name"])
    assert eligible
    idx = cell_index(corpus, smaller, group_ratio)
    rng = np.random.default_rng(PLAN["draw_seed_base"] + idx)
    for draw in range(count):
        ids = rng.permutation(eligible[draw % len(eligible)]["documentIds"]).tolist()
        yield draw, ids[:smaller], ids[smaller:smaller*(1+group_ratio)], PLAN["plant_seed_base"] + 100000*idx + draw


def summary(rows, seed, plant_ratio):
    methods = [r["f"] for r in rows]
    false = sum(r["false"] > 0 for r in methods)
    bounds = wilson(false, len(rows))
    out = {"draws":len(rows),"false_families":false,"family_rate":false/len(rows),"family_wilson":bounds,
           "family_criterion":bool(false/len(rows)<=PLAN["family_limit"] and bounds[1]<PLAN["wilson_upper_limit"]),
           "mean_false":sum(r["false"] for r in methods)/len(rows),"marked":sum(r["marked"] for r in methods)}
    if plant_ratio > 1:
        d=np.array([r["planted"] for r in rows])
        n=np.array([r["recovered"] for r in methods])
        wrong=np.array([r["wrong_direction"] for r in methods])
        equal=np.array([r["equal_direction"] for r in methods])
        correct=n-wrong-equal
        for label, denominator, numerator in [("all",d.sum(axis=1),n.sum(axis=1)),*((band,d[:,i],n[:,i]) for i,band in enumerate(BANDS))]:
            out[label]={"planted":int(denominator.sum()),"recovered":int(numerator.sum()),
                        "recovery":cluster_ratio_interval(numerator,denominator,seed) if denominator.sum() else None}
        out["wrong_direction"]=wrong.sum(axis=0).tolist()
        out["equal_direction"]=equal.sum(axis=0).tolist()
        out["correct_recovery"]=cluster_ratio_interval(correct.sum(axis=1),d.sum(axis=1),seed)
        out["correct_by_band"]={band:cluster_ratio_interval(correct[:,i],d[:,i],seed) if d[:,i].sum() else None for i,band in enumerate(BANDS)}
    return out


def run_condition(driver, source, groups, smaller, group_ratio, plant_ratio, total, directory):
    directory.mkdir(parents=True, exist_ok=True)
    corpus = source["corpus"]
    idx = cell_index(corpus,smaller,group_ratio)
    meta = {"source":source,"smaller":smaller,"group_ratio":group_ratio,"plant_ratio":plant_ratio,
            "seed":PLAN["draw_seed_base"]+idx,"draws":total,"plan_sha256":committed_plan()}
    mpath=directory/"source.json"
    if mpath.exists():
        old=json.loads(mpath.read_text())
        assert old == meta or (plant_ratio==4 and old|{"draws":total}==meta and old["draws"]==PLAN["power_draws"] and total==PLAN["power_extension_draws"] and (directory/"extension.json").exists())
    write_atomic(mpath,meta)
    prior=iter(records(directory))
    previous=next(prior,None)
    batch=[]
    compact=[]
    for draw,a,b,plant_seed in schedule(groups,corpus,smaller,group_ratio,total):
        if previous is not None:
            assert (previous["draw"],previous["a"],previous["b"],previous["plant_seed"]) == (draw,a,b,plant_seed)
            row=previous
            previous=next(prior,None)
        else:
            tick=time.perf_counter()
            row=driver.command("benchmark_keyness_f",query={"a":selection(a),"b":selection(b),
                               "tokenClass":"alphabetic","language":source["language"]},plantSeed=plant_seed,ratio=plant_ratio)
            row.update(draw=draw,a=a,b=b,plant_seed=plant_seed,seconds=time.perf_counter()-tick)
            assert row["a_texts"]==smaller and row["b_texts"]==smaller*group_ratio
            assert row["f"]["one_side"]==0 and len(row["marked_words"])==row["f"]["marked"]
            batch.append(row)
            if len(batch)==10 or draw==total-1:
                save_batch(directory,batch)
                batch.clear()
        compact.append({"f":row["f"],"planted":row["planted"]})
    assert previous is None
    result=summary(compact,meta["seed"],plant_ratio)
    write_atomic(directory/"summary.json",meta|{"summary":result,"batches":[{"name":p.name,"sha256":hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(directory.glob("batch-*.json.gz"))]})
    print(corpus,smaller,group_ratio,plant_ratio,total,json.dumps(result),flush=True)
    return result


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--corpus",choices=PLAN["corpora"],required=True)
    parser.add_argument("--checkout",type=Path,required=True)
    parser.add_argument("--executable",type=Path,required=True)
    parser.add_argument("--root",type=Path,required=True)
    parser.add_argument("--cell",action="append",help="smaller:ratio; if omitted run every eligible new cell")
    args=parser.parse_args()
    committed_plan()
    with Driver(args.executable) as driver:
        source,groups=load_french(driver,args.checkout) if args.corpus=="french-wikipedia" else load_fresh(driver,args.corpus,args.checkout)
        cells=[(s,r) for s in PLAN["sizes"] for r in PLAN["ratios"] if not (r==1 and s in REUSE.get(args.corpus,())) and any(len(g["documentIds"])>=s*(1+r) for g in groups)]
        if args.cell:
            requested=[tuple(map(int,item.split(":"))) for item in args.cell]
            assert all(cell in cells for cell in requested)
            cells=requested
        write_atomic(args.root/f"{args.corpus}-source.json",source|{"eligible_cells":[list(c) for c in cells],"groups":groups})
        for smaller,ratio in cells:
            stem=args.root/args.corpus/f"{smaller}-{ratio}"
            run_condition(driver,source,groups,smaller,ratio,1.0,PLAN["null_draws"],stem/"null")
            power=stem/"power"
            extension=power/"extension.json"
            if extension.exists():
                total=PLAN["power_extension_draws"]
            else:
                out=run_condition(driver,source,groups,smaller,ratio,4.0,PLAN["power_draws"],power)
                interval=out["all"]["recovery"][1]
                if interval and interval[0]<=PLAN["power_floor"]<=interval[1]:
                    write_atomic(extension,{"initial":out,"initial_draws":PLAN["power_draws"],"extended_draws":PLAN["power_extension_draws"]})
                    total=PLAN["power_extension_draws"]
                else:
                    total=PLAN["power_draws"]
            if total==PLAN["power_extension_draws"]:
                run_condition(driver,source,groups,smaller,ratio,4.0,total,power)


if __name__=="__main__":
    main()
