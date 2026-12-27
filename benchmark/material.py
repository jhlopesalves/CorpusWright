"""Download only checksum-pinned public source artifacts."""
import argparse
import hashlib
import json
import os
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "material"


def digest(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def fetch(source: dict) -> Path:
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
    return json.loads((ROOT / "sources.json").read_text())["corpora"]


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
