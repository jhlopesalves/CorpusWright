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
