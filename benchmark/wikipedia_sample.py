"""Freeze a length-stratified sample of whole Wikipedia articles, without inference."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import numpy as np

from driver import ROOT
from run import write_atomic

REPO = ROOT.parent
PLAN_PATH = ROOT / "part-c-wikipedia-sample-plan.json"
MANIFEST_PATH = ROOT / "part-c-wikipedia-sample-manifest.json"
FOLDER = "corpora/portuguese-wikipedia/texts/articles"
SAMPLE_CORPUS = "portuguese-wikipedia-sample4096"


def git(checkout, *args):
    return subprocess.check_output(["git", "-C", str(checkout), *args])


def committed(path):
    raw = git(REPO, "show", "HEAD:" + str(path.relative_to(REPO)))
    assert raw == path.read_bytes(), f"Not frozen in HEAD: {path.name}"
    return json.loads(raw)


def article_manifest(checkout, plan):
    revision = git(checkout, "rev-parse", "HEAD").decode().strip()
    assert revision == plan["parent_revision"]
    folder = checkout / FOLDER
    assert not git(checkout, "status", "--porcelain", "--", FOLDER)
    files = sorted(folder.rglob("*.txt"))
    assert len(files) == plan["parent_article_count"]
    tracked = {p.decode() for p in git(checkout, "ls-tree", "-r", "--name-only", "-z",
                                      revision, "--", FOLDER).split(b"\0") if p}
    assert tracked == {str(p.relative_to(checkout)) for p in files}
    collection = hashlib.sha256()
    articles = []
    for file in files:
        name = str(file.relative_to(checkout / "corpora/portuguese-wikipedia/texts"))
        raw = file.read_bytes()
        checksum = hashlib.sha256(raw).digest()
        collection.update(name.encode() + b"\0" + checksum)
        articles.append((name, len(raw.decode("utf-8").split()), checksum.hex()))
    assert collection.hexdigest() == plan["parent_sha256"]
    articles.sort(key=lambda a: (a[1],a[0]))
    rng = np.random.default_rng(plan["seed"])
    strata = []
    selected = []
    for i in range(10):
        records = articles[i*1845:(i+1)*1845]
        count = 410 if i < 6 else 409
        indexes = rng.choice(len(records),count,replace=False)
        members = [records[int(j)] for j in indexes]
        selected.extend(members)
        strata.append({"decile":i+1,"parent_articles":len(records),"sample_articles":len(members),
                       "minimum_length":records[0][1],"maximum_length":records[-1][1],
                       "parent_tokens":sum(r[1] for r in records),"sample_tokens":sum(r[1] for r in members)})
    selected.sort(key=lambda r:r[0])
    assert len(selected) == plan["sample_article_count"] == len({r[0] for r in selected})
    sample = hashlib.sha256()
    for name,length,digest in selected:
        sample.update(name.encode()+b"\0"+bytes.fromhex(digest))
    return {"corpus":SAMPLE_CORPUS,"parent_revision":revision,"parent_sha256":collection.hexdigest(),
            "sample_sha256":sample.hexdigest(),"sample_articles":len(selected),"seed":plan["seed"],
            "strata":strata,"articles":[{"path":n,"length":l,"sha256":d} for n,l,d in selected]}


def load_sample(driver, checkout):
    plan=committed(PLAN_PATH)
    manifest=committed(MANIFEST_PATH)
    assert article_manifest(checkout,plan) == manifest, "Sample or parent differs from frozen manifest"
    driver.call("reset",language="pt")
    folder=checkout/"corpora/portuguese-wikipedia/texts"
    for article in manifest["articles"]:
        raw=(folder/article["path"]).read_bytes()
        assert hashlib.sha256(raw).hexdigest()==article["sha256"]
        driver.call("text",path=article["path"],text=raw.decode("utf-8"))
    driver.build(manifest["sample_sha256"])
    source={"corpus":SAMPLE_CORPUS,"language":"pt","sha256":manifest["sample_sha256"],
            "parent_sha256":manifest["parent_sha256"],"revision":manifest["parent_revision"],
            "texts":manifest["sample_articles"],"manifest_sha256":hashlib.sha256(MANIFEST_PATH.read_bytes()).hexdigest()}
    groups=[{"name":"articles","documentIds":list(range(source["texts"]))}]
    write_atomic(ROOT/"raw/C-test-revision/fresh"/f"{SAMPLE_CORPUS}-source.json", source)
    return source,groups


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--checkout",type=Path,required=True)
    args=p.parse_args()
    plan=committed(PLAN_PATH)
    result=article_manifest(args.checkout,plan)
    write_atomic(MANIFEST_PATH,result)
    print("Frozen whole articles:",result["sample_articles"])
    print("Sample SHA-256:",result["sample_sha256"])
    print("Length strata:",json.dumps(result["strata"]))
