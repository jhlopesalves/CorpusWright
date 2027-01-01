"""Reproduce the recorded K9 null designs and extend the same eligible draws.

This is a replay on the development materials, not confirmation on new texts.
The historical rule uses adjusted p < .01. The current rule withholds marks.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import random
import subprocess
import tempfile
import urllib.request

from driver import Driver, ROOT, selection
from material import fetch, sources, k9_source, annotation_file, atomic_json
from reference.inference import wilson


def annotation(source, expected, temporary):
    if source["sha256"] != expected:
        raise ValueError("Annotation pin differs from K9 evidence")
    return annotation_file(source, Path(temporary)/"layer.json")


def check_current_response(answer, context):
    marks=sum(bool(row["isKey"]) for row in answer["rows"])
    available=bool(answer["testAvailable"])
    if available or marks:
        raise ValueError(f"{context}: unexpected marking availability={available}, marks={marks}")
    return marks, available



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--raw-output", type=Path, help="Optional private draw-level evidence; do not commit it.")
    args = parser.parse_args()
    if args.raw_output and args.raw_output.resolve()==args.output.resolve():
        raise ValueError("Private and aggregate output must be distinct")
    historical_path = ROOT / "results/final/K9.json"
    historical = json.loads(historical_path.read_text())
    corpus_results = {}
    raw_results = {}
    with tempfile.TemporaryDirectory() as tmp, Driver(args.executable.resolve()) as core:
        for name, data in historical["result"]["null"].items():
            src = next(s for s in sources() if s["corpus"] == name and s["kind"] == "package")
            ann = k9_source(name)
            core.load(src, fetch(src))
            core.call("annotation", path=str(annotation(ann, data["annotation_sha256"], tmp)))
            groups = core.command("query_document_groups_command")
            cells = []
            raw_cells = []
            for cell in data["cells"]:
                n, rest = cell["size"], cell["unequal"]
                minimum = max(4*n,20) if rest else 2*n
                pool = [g["documentIds"] for g in groups if len(g["documentIds"]) >= minimum]
                membership=[]
                rng = random.Random(historical["seed"] + n + 1000*rest)
                draws = 3000 if n >= 20 else 300
                results = []
                for i in range(draws):
                    ids = pool[i % len(pool)].copy()
                    rng.shuffle(ids)
                    answer = core.command("query_keyness_parts_command",query={
                        "a":selection(ids[:n]),"b":selection(ids[n:] if rest else ids[n:2*n])})
                    rows = answer["rows"]
                    context=f"{name} size={n} unequal={rest} draw={i} seed={historical['seed']+n+1000*rest}"
                    a_ids,b_ids=ids[:n],ids[n:] if rest else ids[n:2*n]
                    membership.append({"draw":i,"seed":historical["seed"]+n+1000*rest,"group_a":hashlib.sha256(json.dumps(a_ids).encode()).hexdigest(),"group_b":hashlib.sha256(json.dumps(b_ids).encode()).hexdigest(),"classes":[r["upos"] for r in rows],"defined_classes":[r["upos"] for r in rows if r["low"] is not None and r["high"] is not None],"test_available":bool(answer["testAvailable"])})
                    try:
                        current,available=check_current_response(answer,context)
                    except ValueError:
                        if args.raw_output:
                            atomic_json(args.raw_output,{"failure":context,"membership":membership,"answer":answer,"completed":raw_results})
                        raise
                    old = sum(r["adjustedP"] is not None and r["adjustedP"] < .01 for r in rows)
                    defined = [r for r in rows if r["low"] is not None and r["high"] is not None]
                    results.append({"historical_keys":old,"current_keys":current,"defined":len(defined),
                                    "covered":sum(r["low"] <= 1 <= r["high"] for r in defined)})
                    def fail(reason):
                        if args.raw_output:
                            atomic_json(args.raw_output,{"failure":context+": "+reason,"membership":membership,"rows":results,"completed":raw_results})
                        raise ValueError(f"{context}: {reason}")
                    if i == 299:
                        first = sum(r["historical_keys"] > 0 for r in results)
                        if first != round(300*cell["family_error"]):
                            fail("first 300 false-family count changed")
                        count = sum(r["defined"] for r in results)
                        if count:
                            if abs(sum(r["covered"] for r in results)/count - cell["coverage"][0]) >= 1e-12:
                                fail("first 300 coverage changed")
                        else:
                            if cell["coverage"][0] is not None:
                                fail("first 300 coverage missing")
                families = sum(r["historical_keys"] > 0 for r in results)
                covered = sum(r["covered"] for r in results)
                defined = sum(r["defined"] for r in results)
                coverage = covered/defined if defined else None
                interval = wilson(families, draws)
                cell_result = {"size":n,"unequal":rest,"draws":draws,"historical_false_families":families,
                               "historical_family_error":families/draws,"historical_wilson":interval,
                               "current_false_families":sum(r["current_keys"]>0 for r in results),"current_test_available":any(m["test_available"] for m in membership),
                               "covered":covered,"defined":defined,"coverage":coverage,
                               "criterion_pass":bool(families/draws<=.02 and interval[1]<.03 and coverage is not None and .93<=coverage<=.97),
                               "first_300_historical_false_families":sum(r["historical_keys"]>0 for r in results[:300]),
                               "draws_sha256":hashlib.sha256(json.dumps(results,separators=(",",":"),sort_keys=True).encode()).hexdigest()}
                cells.append(cell_result)
                raw_cells.append(cell_result|{"rows":results,"membership":membership})
                print(name,n,rest,families,draws,coverage,flush=True)
            corpus_results[name] = {"package_sha256":src["sha256"],"annotation_sha256":data["annotation_sha256"],"cells":cells}
            raw_results[name] = corpus_results[name]|{"cells":raw_cells}
    output = {"schema":1,"area":"K9-marking-recheck","seed":historical["seed"],
              "historical_sha256":hashlib.sha256(historical_path.read_bytes()).hexdigest(),
              "core_revision":subprocess.check_output(["git","rev-parse","HEAD"],cwd=ROOT.parent,text=True).strip(),
              "driver_sha256":hashlib.sha256(args.executable.read_bytes()).hexdigest(),
              "interpretation":"Development replay and extension, not independent confirmation. Criterion pass applies only to the hypothetical historical cutoff; marks are unavailable in the application. The first 300 checks compare aggregate summaries, not historical memberships.",
              "result":corpus_results}
    if args.raw_output:
        atomic_json(args.raw_output,output|{"result":raw_results})
    atomic_json(args.output,output)


if __name__=="__main__":main()
