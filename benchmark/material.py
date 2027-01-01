"""Download only checksum-pinned public source artifacts."""
import argparse
import gzip
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "material"


def digest(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def fetch(source: dict) -> Path:
    if "local_path" in source:
        path=Path(source["local_path"])
        if not path.is_file() or path.stat().st_size!=source["bytes"] or digest(path)!=source["sha256"]:
            raise ValueError("Private regenerated annotation is missing or has a different checksum")
        return path
    path = DATA / source["path"]
    if path.exists() and digest(path) == source["sha256"]:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    try:
        with urlopen(Request(source["url"], headers={"User-Agent": "CorpusWright validation benchmark"}), timeout=120) as response, temporary.open("wb") as target:
            while chunk := response.read(1 << 20):
                target.write(chunk)
        if temporary.stat().st_size != source["bytes"] or digest(temporary) != source["sha256"]:
            raise ValueError(f"Checksum or size differs for {source['path']}")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    return path


def prepare_treebanks():
    for bank in json.loads((ROOT / "treebank-sources.json").read_text()):
        for file in bank["files"]:
            fetch(dict(path="treebanks/"+file["file"],url=file["url"],bytes=file["size"],sha256=file["sha256"]))


def prepare_ocr_release():
    import subprocess
    source=json.loads((ROOT/"ocr-release-source.json").read_text())
    deb=fetch(source)
    extracted=DATA/"release/extracted"
    if not (extracted/"usr/bin/ocr-tesseract").exists():
        subprocess.run(["dpkg-deb","-x",str(deb),str(extracted)],check=True)
    return extracted/"usr/lib/CorpusWright/ocr"


def sources():
    records=json.loads((ROOT / "sources.json").read_text())["corpora"]
    override=os.getenv("CORPUSWRIGHT_BENCHMARK_ANNOTATION_ROOT")
    if not override:return records
    root=Path(override)
    catalogue=json.loads((root/"candidate-catalogue.json").read_text())
    regenerated={c["id"]:c["analysis"]["annotation"] for c in catalogue["corpora"] if c.get("analysis",{}).get("annotation")}
    return [r|{"local_path":str((root/regenerated[r["corpus"]]["file"]).resolve()),
                "sha256":regenerated[r["corpus"]]["sha256"],"bytes":regenerated[r["corpus"]]["bytes"]}
            if r["kind"]=="annotation" and r["corpus"] in regenerated else r for r in records]


def k9_source(name):
    """Annotation bytes used in K9, distinct from the historical general manifest."""
    pin=next((r for r in json.loads((ROOT/"k9-annotation-sources.json").read_text()) if r["corpus"]==name),None)
    if pin is None:
        raise ValueError(f"No K9 annotation pin for {name}")
    override=os.getenv("CORPUSWRIGHT_BENCHMARK_ANNOTATION_ROOT")
    if override:
        root=Path(override)
        catalogue=json.loads((root/"candidate-catalogue.json").read_text())
        candidate=next(c["analysis"]["annotation"] for c in catalogue["corpora"] if c["id"]==name)
        if candidate["sha256"]!=pin["sha256"] or candidate["bytes"]!=pin["bytes"]:
            raise ValueError(f"{name}: local annotation differs from K9")
        pin=pin|{"local_path":str((root/candidate["file"]).resolve())}
    return pin


def atomic_bytes(path, writer):
    path=Path(path)
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as stream:
        temporary=Path(stream.name)
        try:
            writer(stream)
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
            os.replace(temporary,path)
        finally:
            temporary.unlink(missing_ok=True)


def atomic_json(path, data):
    atomic_bytes(path, lambda stream: stream.write((json.dumps(data,indent=2)+"\n").encode()))


def annotation_file(source, target=None):
    compressed=fetch(source)
    target=Path(target) if target is not None else compressed.with_suffix("")
    if target.resolve()==compressed.resolve():
        raise ValueError("Annotation output would replace the compressed source")
    def decompress(stream):
        with gzip.open(compressed,"rb") as original:
            shutil.copyfileobj(original,stream)
    atomic_bytes(target,decompress)
    return target


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--corpus", action="append")
    parser.add_argument("--annotation", action="store_true")
    args = parser.parse_args()
    for source in sources():
        if args.corpus and source["corpus"] not in args.corpus:
            continue
        if source["kind"] == "annotation" and not args.annotation:
            continue
        print(fetch(source), flush=True)


if __name__ == "__main__":
    main()
