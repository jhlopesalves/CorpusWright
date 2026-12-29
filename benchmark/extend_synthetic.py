"""Extend existing generated and planted cells without dropping pilot draws."""
import json
from driver import Driver,ROOT
from keyness_experiments import corpus_counts,generated,planted
from material import sources
from run import PLAN,RAW,metadata,write_atomic


def run(draws):
    with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
        for source in sources():
            if source["kind"]!="package" or source["corpus"] not in PLAN["development"]:continue
            lengths,data,_,groups,_=corpus_counts(driver,source)
            for area in ("K2","K3"):
                files=sorted((RAW/area).glob(source["corpus"]+"-*.json"))
                for path in files:
                    old=json.loads(path.read_text())["result"]
                    previous=old.get("rows",[])
                    checkpoint_path=RAW/"synthetic-resume"/area/path.name
                    if checkpoint_path.exists():previous=json.loads(checkpoint_path.read_text())
                    if len(previous)>=draws:continue
                    def checkpoint(rows):write_atomic(checkpoint_path,rows)
                    if area=="K2":
                        result=generated(driver,lengths,data,old["size"],old["scenario"],draws,PLAN["seed"]+old["size"],previous,checkpoint)
                    else:
                        result=planted(driver,lengths,data,groups,old["size"],old["ratio"],draws,PLAN["seed"]+old["size"],previous,checkpoint)
                    write_atomic(path,{**metadata(area),"result":result})
                    checkpoint_path.unlink(missing_ok=True)
                    print(path.stem,len(result["rows"]),result["summary"],flush=True)


if __name__=="__main__":
    import argparse
    p=argparse.ArgumentParser()
    p.add_argument("--draws",type=int,default=100)
    run(p.parse_args().draws)
