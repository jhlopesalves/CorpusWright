"""Run the last confirmation using the unchanged ratio-study evaluator."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import subprocess
import time
import tomllib

import numpy as np

from driver import ROOT, selection
from stream_driver import StreamDriver
from run import write_atomic
import run_key_words_ratios as protocol
import collect_key_words_ratios as audit_protocol

PLAN_PATH=ROOT/"key-words-limits-plan.toml"
PLAN=tomllib.loads(PLAN_PATH.read_text())
PLAN_SHA="c423ecaa03cccbc87ded5d924612617b7a28cc50407475a8d6622e37934beeeb"
DESIGNS=[tuple(v) for v in PLAN["designs"]]
# The plan transcription omitted three hexadecimal characters. The previous
# audit records the complete digest of this unchanged executable.
EXECUTABLE_SHA="aafce0f9a648720f65b8e575acbe157454b18b29631cd16bc6dc0cbe21e7e728"
assert PLAN["benchmark_executable_sha256"]==EXECUTABLE_SHA[:49]+EXECUTABLE_SHA[52:]


def git_bytes(path):
    return subprocess.check_output(["git","-C",str(ROOT.parent),"show",f"HEAD:benchmark/{path.name}"])


def freeze():
    raw=git_bytes(PLAN_PATH)
    assert raw==PLAN_PATH.read_bytes() and hashlib.sha256(raw).hexdigest()==PLAN_SHA
    return PLAN_SHA


def execution_record():
    path=ROOT/"key-words-limits-stream-parity.json"
    assert git_bytes(path)==path.read_bytes()
    record=json.loads(path.read_text())
    assert record["plan_sha256"]==PLAN_SHA and record["prior_binary_sha256"]==EXECUTABLE_SHA
    assert record["draws"]==240 and record["marks"]==2972 and record["mismatches"]==0
    return record


def cell_index(corpus,smaller,ratio):
    return 1000*PLAN["corpora"].index(corpus)+DESIGNS.index((smaller,ratio))


# All allocation, evaluation, recovery and extension code is the previous study's.
protocol.PLAN=PLAN
protocol.committed_plan=freeze
protocol.cell_index=cell_index
audit_protocol.PLAN=PLAN
audit_protocol.committed_plan=freeze
audit_protocol.cell_index=cell_index


def load_source(driver,corpus,root):
    manifest_path=root/"manifest.json"
    raw=manifest_path.read_bytes()
    manifest=json.loads(raw)
    selected_path=ROOT/f"key-words-limits-{corpus}-selected.json"
    selected=json.loads(git_bytes(selected_path))
    assert selected_path.read_bytes()==git_bytes(selected_path)
    assert selected["manifest_sha256"]==hashlib.sha256(raw).hexdigest()
    assert manifest["corpus"]==corpus and selected["sha256"]==manifest["sha256"] and selected["texts"]==manifest["texts"]
    records=manifest["articles"]
    assert len(records)==manifest["texts"]
    assert [r["path"] for r in records]==sorted(r["path"] for r in records)
    assert len({r["path"] for r in records})==len(records)
    groups=defaultdict(list);h=hashlib.sha256()
    for idx,r in enumerate(records):
        path=root/r["path"];digest=hashlib.sha256(path.read_bytes()).hexdigest()
        assert digest==r["sha256"]
        h.update(r["path"].encode()+b"\0"+bytes.fromhex(digest))
        groups[r["group"]].append(idx)
    assert h.hexdigest()==manifest["sha256"]
    assert max(map(len,groups.values()))>=640
    driver.call("reset",language="en")
    for i,r in enumerate(records,1):
        driver.call("text",path=r["path"],text=(root/r["path"]).read_text(encoding="utf-8"))
        if i%10000==0:print(corpus,"streamed",i,"of",len(records),flush=True)
    driver.build(manifest["sha256"])
    observed=driver.command("query_document_groups_command")
    expected={k:set(v) for k,v in groups.items()}
    if len(groups)>1:
        assert {g["name"]:set(g["documentIds"]) for g in observed}==expected
    source={"corpus":corpus,"language":"en","revision":manifest["revision"],"sha256":manifest["sha256"],"texts":manifest["texts"],"manifest_sha256":selected["manifest_sha256"]}
    return source,[{"name":k,"documentIds":v} for k,v in sorted(groups.items())]


def timing(driver,source,groups):
    rows=[]
    for size,ratio in DESIGNS:
        eligible=[g for g in groups if len(g["documentIds"])>=size*(1+ratio)]
        assert eligible,(source["corpus"],size,ratio)
        index=cell_index(source["corpus"],size,ratio)
        rng=np.random.default_rng(PLAN["timing_seed_base"]+index)
        samples=[]
        for draw in range(10):
            ids=rng.permutation(eligible[draw%len(eligible)]["documentIds"]).tolist()
            a,b=ids[:size],ids[size:size*(1+ratio)]
            for plant_ratio in (1.,4.):
                tick=time.perf_counter()
                result=driver.command("benchmark_keyness_f",query={"a":selection(a),"b":selection(b),"tokenClass":"alphabetic","language":"en"},plantSeed=PLAN["timing_seed_base"]*100000+index*100+draw,ratio=plant_ratio)
                samples.append({"draw":draw,"planted_ratio":plant_ratio,"seconds":time.perf_counter()-tick,"fits":result["fits"],"tested":result["tested"],"seconds_by_stage":result["seconds_by_stage"]})
        row={"smaller":size,"ratio":ratio,"timings":samples}
        rows.append(row)
        print(source["corpus"],size,ratio,[(r,sum(s["seconds"] for s in samples if s["planted_ratio"]==r)/10) for r in (1.,4.)],flush=True)
    return rows


def run(driver,source,groups,root):
    decision_path=ROOT/"key-words-limits-timing.json"
    decision=json.loads(git_bytes(decision_path))
    assert decision_path.read_bytes()==git_bytes(decision_path)
    assert decision["plan_sha256"]==PLAN_SHA and decision["maximum_projected_wall_hours"]<=12
    assert decision["executable_sha256"]==execution_record()["binary_sha256"]
    write_atomic(root/f"{source['corpus']}-source.json",source|{"groups":groups})
    for size,ratio in DESIGNS:
        stem=root/source["corpus"]/f"{size}-{ratio}"
        protocol.run_condition(driver,source,groups,size,ratio,1.,PLAN["null_draws"],stem/"null")
        power=stem/"power";extension=power/"extension.json"
        if extension.exists():total=PLAN["power_extension_draws"]
        else:
            out=protocol.run_condition(driver,source,groups,size,ratio,4.,PLAN["power_draws"],power)
            interval=out["all"]["recovery"][1]
            if interval and interval[0]<=PLAN["power_floor"]<=interval[1]:
                write_atomic(extension,{"initial":out,"initial_draws":PLAN["power_draws"],"extended_draws":PLAN["power_extension_draws"]})
                total=PLAN["power_extension_draws"]
            else:total=PLAN["power_draws"]
        if total==PLAN["power_extension_draws"]:
            protocol.run_condition(driver,source,groups,size,ratio,4.,total,power)


def audit(root):
    cells=[]
    for corpus in PLAN["corpora"]:
        source=json.loads((root/f"{corpus}-source.json").read_text())
        groups=source.pop("groups")
        for size,ratio in DESIGNS:
            stem=root/corpus/f"{size}-{ratio}"
            n=audit_protocol.audit(stem/"null",source,groups,size,ratio,1)
            p=audit_protocol.audit(stem/"power",source,groups,size,ratio,4)
            assert n and p
            interval=p["all"]["recovery"][1]
            cells.append({"corpus":corpus,"smaller":size,"ratio":ratio,"null":n,"power":p,
                          "null_pass":n["family_criterion"],"power_not_demonstrated":interval is None or interval[0]<=PLAN["power_floor"]})
    assert len(cells)==24
    null_failures=[r for r in cells if not r["null_pass"]]
    low_recovery=[]
    for size,ratio in DESIGNS:
        rows=[r for r in cells if (r["smaller"],r["ratio"])==(size,ratio)]
        assert len(rows)==2
        if all(r["power_not_demonstrated"] for r in rows):low_recovery.append([size,ratio])
    no_marks=any(r["smaller"]*r["ratio"]!=320 for r in null_failures) or any(r==1 for _,r in low_recovery)
    maximum=160 if null_failures else 320
    ratio=min([4,*[r//2 for _,r in low_recovery if r>1]])
    decision=None if no_marks else {"minimum_texts":20,"maximum_texts":maximum,"maximum_ratio":ratio}
    return {"plan_sha256":PLAN_SHA,"cells":cells,"null_failures":[[r["corpus"],r["smaller"],r["ratio"]] for r in null_failures],"power_failures":low_recovery,"limit":decision,"new_draws":sum(r[k]["draws"] for r in cells for k in ("null","power"))}


def main():
    p=argparse.ArgumentParser();p.add_argument("--mode",choices=["timing","run","audit"],required=True);p.add_argument("--corpus",choices=PLAN["corpora"]);p.add_argument("--source",type=Path);p.add_argument("--executable",type=Path);p.add_argument("--root",type=Path,required=True);p.add_argument("--out",type=Path);a=p.parse_args()
    freeze()
    if a.mode=="audit":
        result=audit(a.root);write_atomic(a.out,result);print("Audited",len(result["cells"]),"cells;",result["new_draws"],"draws; limit",result["limit"],flush=True);return
    expected=execution_record()["binary_sha256"]
    assert hashlib.sha256(a.executable.read_bytes()).hexdigest()==expected
    tick=time.perf_counter()
    with StreamDriver(a.executable) as driver:
        source,groups=load_source(driver,a.corpus,a.source)
        print(source,"groups",{g["name"]:len(g["documentIds"]) for g in groups},flush=True)
        build_seconds=time.perf_counter()-tick
        if a.mode=="timing":
            rows=timing(driver,source,groups)
            write_atomic(a.out,{"source":source,"build_seconds":build_seconds,"cells":rows,"executable_sha256":expected})
        else:run(driver,source,groups,a.root)


if __name__=="__main__":main()
