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
from sealed_journal import run_sealed_cell
from wikipedia_sample import SAMPLE_CORPUS, PLAN_PATH, MANIFEST_PATH, committed, load_sample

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

def timing():
    path=ROOT/"part-c-wikipedia-cost.json"
    committed=git(REPO,"show","HEAD:benchmark/part-c-wikipedia-cost.json")
    if committed!=path.read_bytes():
        raise RuntimeError("Wikipedia timing decision is not committed")
    decision=json.loads(committed)
    assert set(decision["cells"])=={"20","40","80","160"}
    for cell in decision["cells"].values():
        assert cell["null_draws"] == (1000 if cell["seconds"]*3000>10800 else 3000)
    return decision


def offered(choice,corpus):
    if corpus == SAMPLE_CORPUS:
        plan=committed(PLAN_PATH)
        return [{"size":size,"unequal":True} for size in plan["draw_sizes"]]
    return choice["offered_cells"]+(choice["wikipedia_extra_cells"] if corpus=="portuguese-wikipedia" else [])


def null_budget(choice,corpus,size,unequal):
    if corpus == SAMPLE_CORPUS:
        plan=committed(PLAN_PATH)
        assert unequal and size in plan["draw_sizes"]
        assert plan["power_draws"] == choice["power_draws"]
        assert plan["power_extension_draws"] == choice["maximum_power_draws"]
        return plan["null_draws"]
    return timing()["cells"][str(size)]["null_draws"] if corpus=="portuguese-wikipedia" and unequal else choice["null_draws"]


def power_path(partition,corpus,size,unequal):
    root=ROOT/"raw/C-test-revision"/partition/"planted"
    stem=f"{corpus}-{int(unequal)}-{size}-4"
    return (root/stem/"summary.json",root/stem/"extension.json") if partition=="fresh" else (root/(stem+".json"),root/(stem+".extension.json"))


def run_power(run,driver,source,groups,size,unequal,choice,partition):
    path,extension=power_path(partition,source["corpus"],size,unequal)
    if extension.exists():
        initial=json.loads(extension.read_text())
        assert initial["initial_draws"]==choice["power_draws"]
        assert initial["extended_draws"]==choice["maximum_power_draws"]
        assert initial["lower"] <= choice["power_floor"] <= initial["upper"]
        run(driver,source,groups,size,unequal,4.0,choice["maximum_power_draws"],partition)
        return
    answer=run(driver,source,groups,size,unequal,4.0,choice["power_draws"],partition)
    if not answer:return
    interval=answer["f"]["all"]["recovery"][1]
    if interval is not None and interval[0] <= choice["power_floor"] <= interval[1]:
        initial=json.loads(path.read_text())
        # Preserve the original summary and evidence of the predeclared extension.
        write_atomic(extension,{"initial_draws":choice["power_draws"],"extended_draws":choice["maximum_power_draws"],
                                "lower":interval[0],"upper":interval[1],"initial_summary":initial["summary"]})
        run(driver,source,groups,size,unequal,4.0,choice["maximum_power_draws"],partition)


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--corpus",required=True,choices=[*PLAN_REVISION["second_look"],*FRESH,SAMPLE_CORPUS])
    p.add_argument("--executable",required=True,type=Path)
    p.add_argument("--checkout",type=Path)
    p.add_argument("--design", choices=["equal", "unequal", "both"], default="both")
    p.add_argument("--size", type=int, action="append")
    args=p.parse_args()
    choice=frozen()
    partition="fresh" if args.corpus in FRESH or args.corpus==SAMPLE_CORPUS else "second-look"
    if partition=="fresh":timing()
    with Driver(args.executable) as d:
        if partition=="fresh":
            if not args.checkout:raise ValueError("Pinned sparse checkout required")
            source,groups=load_sample(d,args.checkout) if args.corpus==SAMPLE_CORPUS else load_fresh(d,args.corpus,args.checkout)
        else:
            source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]==args.corpus)
            d.load(source,fetch(source));groups=d.command("query_document_groups_command")
        # Draw budgets and sizes are part of the freeze. Re-executing only resumes the same seeds.
        run = run_sealed_cell if partition == "fresh" else run_cell
        for cell in offered(choice,args.corpus):
            size,unequal=cell["size"],cell["unequal"]
            # The full remainder attempt remains in raw evidence but is no
            # longer the approved inference once the manifest is committed.
            if args.corpus=="portuguese-wikipedia" and unequal and MANIFEST_PATH.exists():
                continue
            if args.design != "both" and unequal != (args.design == "unequal"):
                continue
            if args.size is not None and size not in args.size:
                continue
            run(d,source,groups,size,unequal,1.0,null_budget(choice,args.corpus,size,unequal),partition)
            run_power(run,d,source,groups,size,unequal,choice,partition)

if __name__=="__main__":main()
