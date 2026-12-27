"""One-pass evaluation of the frozen choice. No fresh text is read before the freeze exists."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path
from driver import Driver,ROOT
from material import sources,fetch
from revise_keyness_tests import run_cell,PLAN_REVISION
from run import write_atomic

REPO = ROOT.parent
FRESH = {
    "plos-scholarly":("en","92689334713cd0d9328a35f993aad33f67cd61ce","corpora/plos-scholarly/texts",4256),
    "brazil-federal-laws":("pt","9ad2d126357fe276376ae5e2acbd0c5d23f73747","corpora/brazil-federal-laws/texts/2000s",1896),
    "portuguese-wikipedia":("pt","9ad2d126357fe276376ae5e2acbd0c5d23f73747","corpora/portuguese-wikipedia/texts/articles",18450),
}

def git(path,*args):
    return subprocess.check_output(["git","-C",str(path),*args])

def frozen():
    path=ROOT/"part-c-test-frozen.json"
    if not path.exists():
        raise RuntimeError("No committed frozen choice: reserved corpora must remain untouched")
    committed=git(REPO,"show","HEAD:benchmark/part-c-test-frozen.json")
    if committed!=path.read_bytes():
        raise RuntimeError("Frozen choice is not committed, or changed after the commit")
    return json.loads(committed)

def load_fresh(driver,corpus,checkout):
    language,revision,folder,count=FRESH[corpus]
    if git(checkout,"rev-parse","HEAD").decode().strip()!=revision:
        raise ValueError("Fresh source revision differs")
    directory=checkout/folder
    files=sorted(directory.rglob("*.txt"))
    if len(files)!=count:raise ValueError(f"Expected {count} whole texts, got {len(files)}")
    if git(checkout,"status","--porcelain","--",folder):
        raise ValueError("Fresh corpus checkout has changed")
    tracked={p.decode() for p in git(checkout,"ls-tree","-r","--name-only","-z",revision,"--",folder).split(b"\0") if p}
    if {str(p.relative_to(checkout)) for p in files}!=tracked:
        raise ValueError("Fresh text selection differs from pinned revision")
    driver.call("reset",language=language)
    hash_=hashlib.sha256()
    groups={}
    for i,p in enumerate(files):
        raw=p.read_bytes()
        path=str(p.relative_to(checkout/"corpora"/corpus/"texts"))
        hash_.update(path.encode()+b"\0"+hashlib.sha256(raw).digest())
        driver.call("text",path=path,text=raw.decode("utf-8"))
        group=path.split("/")[0] if "/" in path else Path(folder).name
        groups.setdefault(group,[]).append(i)
    checksum=hash_.hexdigest()
    driver.build(checksum)
    observed=driver.command("query_document_groups_command")
    # For the two single-subcorpus materials, use the exact complete set;
    # own texts at top level are addressed by their stable insertion IDs.
    selected=[{"name":k,"documentIds":v} for k,v in groups.items()]
    if len(groups)>1:
        assert {x["name"]:set(x["documentIds"]) for x in observed}=={k:set(v) for k,v in groups.items()}
    source={"corpus":corpus,"language":language,"sha256":checksum,"revision":revision,"texts":count}
    write_atomic(ROOT/"raw/C-test-revision/fresh"/f"{corpus}-source.json",
                 source|{"groups":[{"name":k,"texts":len(v)} for k,v in groups.items()]})
    return source,selected

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--corpus",required=True,choices=[*PLAN_REVISION["second_look"],*FRESH])
    p.add_argument("--executable",required=True,type=Path)
    p.add_argument("--checkout",type=Path)
    args=p.parse_args()
    choice=frozen()
    partition="fresh" if args.corpus in FRESH else "second-look"
    with Driver(args.executable) as d:
        if partition=="fresh":
            if not args.checkout:raise ValueError("Pinned sparse checkout required")
            source,groups=load_fresh(d,args.corpus,args.checkout)
        else:
            source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]==args.corpus)
            d.load(source,fetch(source));groups=d.command("query_document_groups_command")
        # Draw budgets and sizes are part of the freeze. Re-executing only resumes the same seeds.
        for cell in choice["offered_cells"]:
            size,unequal=cell["size"],cell["unequal"]
            run_cell(d,source,groups,size,unequal,1.0,choice["null_draws"],partition)
            run_cell(d,source,groups,size,unequal,4.0,choice["power_draws"],partition)

if __name__=="__main__":main()
