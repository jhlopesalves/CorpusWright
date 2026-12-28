"""Audit the frozen ratio grid, including the existing equal-group results."""
import argparse
import hashlib
import json
from pathlib import Path

from run import write_atomic
from run_key_words_ratios import PLAN, REUSE, committed_plan, schedule, summary, cell_index
from sealed_journal import records


def canonical(value):
    return json.loads(json.dumps(value, allow_nan=False))


def audit(directory, source, groups, smaller, ratio, plant_ratio):
    path=directory/"summary.json"
    if not path.exists():
        return None
    obj=json.loads(path.read_text())
    assert obj["plan_sha256"]==committed_plan()
    assert obj["source"]["sha256"]==source["sha256"]
    assert (obj["smaller"],obj["group_ratio"],obj["plant_ratio"])==(smaller,ratio,plant_ratio)
    expected=PLAN["null_draws"] if plant_ratio==1 else PLAN["power_draws"]
    extension=directory/"extension.json"
    if extension.exists():
        assert plant_ratio==4
        initial=json.loads(extension.read_text())["initial"]
        interval=initial["all"]["recovery"][1]
        assert interval[0]<=PLAN["power_floor"]<=interval[1]
        expected=PLAN["power_extension_draws"]
    assert obj["draws"]==expected
    batch_paths=sorted(directory.glob("batch-*.json.gz"))
    assert obj["batches"]==[{"name":p.name,"sha256":hashlib.sha256(p.read_bytes()).hexdigest()} for p in batch_paths]
    rows=[]
    for row,(draw,a,b,plant_seed) in zip(records(directory),schedule(groups,source["corpus"],smaller,ratio,expected),strict=True):
        assert (row["draw"],row["a"],row["b"],row["plant_seed"])==(draw,a,b,plant_seed)
        assert len(set(a))==len(a)==smaller and len(set(b))==len(b)==smaller*ratio and not set(a)&set(b)
        assert len(row["marked_words"])==row["f"]["marked"]==len(set(row["marked_words"]))
        assert row["f"]["one_side"]==0
        rows.append({"f":row["f"],"planted":row["planted"]})
    actual=summary(rows,PLAN["draw_seed_base"]+cell_index(source["corpus"],smaller,ratio),plant_ratio)
    assert canonical(actual)==obj["summary"]
    return obj["summary"]


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--root",type=Path,required=True)
    parser.add_argument("--previous",type=Path,required=True)
    parser.add_argument("--out",type=Path,required=True)
    args=parser.parse_args()
    previous=json.loads(args.previous.read_text())
    rows=[]
    missing=[]
    for corpus in PLAN["corpora"]:
        src_path=args.root/f"{corpus}-source.json"
        if not src_path.exists():
            missing.append(corpus)
            continue
        source=json.loads(src_path.read_text())
        groups=source["groups"]
        for smaller in PLAN["sizes"]:
            for ratio in PLAN["ratios"]:
                if not any(len(g["documentIds"])>=smaller*(1+ratio) for g in groups):
                    continue
                reused=ratio==1 and smaller in REUSE.get(corpus,())
                stem=args.root/corpus/f"{smaller}-{ratio}"
                if reused:
                    old=[r for r in previous["fresh"] if r["corpus"]==corpus and r["size"]==smaller and not r["unequal"]]
                    assert len(old)==2
                    null=next(r["summary"]["f"] for r in old if r["ratio"]==1)
                    power=next(r["summary"]["f"] for r in old if r["ratio"]==4)
                else:
                    null=audit(stem/"null",source,groups,smaller,ratio,1)
                    power=audit(stem/"power",source,groups,smaller,ratio,4)
                row={"corpus":corpus,"smaller":smaller,"ratio":ratio,"reused":reused,"null":null,"power":power}
                if null and power:
                    row["null_pass"]=null["family_criterion"]
                    interval=power["all"]["recovery"][1]
                    row["power_not_demonstrated"]=interval is None or interval[0]<=PLAN["power_floor"]
                else:
                    missing.append([corpus,smaller,ratio])
                rows.append(row)
    decisions=[]
    for smaller in PLAN["sizes"]:
        for ratio in PLAN["ratios"]:
            measured=[r for r in rows if r["smaller"]==smaller and r["ratio"]==ratio]
            complete=[r for r in measured if "null_pass" in r]
            passed=bool(complete) and len(complete)==len(measured) and all(r["null_pass"] for r in complete) and sum(r["power_not_demonstrated"] for r in complete)<2
            decisions.append({"smaller":smaller,"ratio":ratio,"measured":len(measured),"complete":len(complete),
                              "passing":passed,"null_failures":[r["corpus"] for r in complete if not r["null_pass"]],
                              "power_failures":[r["corpus"] for r in complete if r["power_not_demonstrated"]]})
    limit = None
    if not missing:
        # A failure other than at 800 reduces the admissible ratio. At the
        # chosen ratio, a failure at 800 alone reduces the size limit to 320.
        by_cell = {(r["smaller"], r["ratio"]):r["passing"] for r in decisions}
        for ratio in reversed(PLAN["ratios"]):
            required = [r for r in PLAN["ratios"] if r <= ratio]
            if all(by_cell[s, r] for s in PLAN["sizes"] if s < 800 for r in required):
                maximum = 800 if all(by_cell[800, r] for r in required) else 320
                limit = {"minimum_smaller":20,"maximum_smaller":maximum,"maximum_ratio":ratio}
                break
    write_atomic(args.out,{"cells":rows,"decisions":decisions,"missing":missing,"complete":not missing,"limit":limit})
    print("Recorded cells:",len(rows),"Incomplete:",len(missing),flush=True)


if __name__=="__main__":
    main()
