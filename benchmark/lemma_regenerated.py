"""Measure U4 on privately regenerated, checksum-verified annotation layers."""
import argparse,json
from pathlib import Path
from lemmas import run
from run import ROOT,write_atomic
if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("catalogue_root",type=Path)
    args=p.parse_args()
    catalogue=json.loads((args.catalogue_root/"candidate-catalogue.json").read_text())
    for corpus in catalogue["corpora"]:
        analysis=corpus.get("analysis") or {}
        annotation=analysis.get("annotation")
        if not annotation:continue
        path=args.catalogue_root/annotation["file"]
        source={"corpus":corpus["id"],"sha256":annotation["sha256"]}
        value=run(source,path)
        value["core_revision"]=analysis["coreRevision"]
        write_atomic(ROOT/"raw"/"C-U4-regenerated"/(corpus["id"]+".json"),value)
        print(corpus["id"],value["fraction"],value["interval"],flush=True)
