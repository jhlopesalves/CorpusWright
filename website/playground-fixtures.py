"""Create exclusively invented corpora for the browser checks."""
import csv
import gzip
import hashlib
import io
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)
tool = Path(sys.argv[2]).resolve()
models = Path("apps/desktop/src-tauri/resources/udpipe").resolve()
corpora = []


def resource(path):
    return {
        "file": path.relative_to(root).as_posix(),
        "bytes": path.stat().st_size,
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }


for identifier, language, samples in [
    ("fixture-en", "en", [
        "The green tree is beside the little house. The fox went to the garden.",
        "The garden has a tree. The bird sat in the tree and the fox slept.",
    ]),
    ("fixture-pt", "pt", [
        "De manhã o café de Minas é bom. De tarde a casa fica quieta.",
        "O café de manhã estava quente. De noite a chuva caiu de repente.",
    ]),
    ("fixture-en-extra", "en", [
        "The green tree is near the extra garden. The extra fox went to the window.",
        "The garden has an extra tree. The bird sat near the extra fox.",
    ]),
]:
    name = "Fixture " + identifier.removeprefix("fixture-").replace("-", " ")
    package = root / f"{identifier}.zip"
    output = root / identifier
    output.mkdir(exist_ok=True)
    metadata = {"format": 1, "id": identifier, "name": name, "status": "ready", "language": language, "texts": len(samples)}
    credit = io.StringIO()
    writer = csv.writer(credit)
    writer.writerow("file,subcorpus,title,author,date,source,licence,words,link,credit,processing".split(","))
    with ZipFile(package, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("corpus.json", json.dumps(metadata))
        archive.writestr("NOTICE.txt", "Invented texts for tests.")
        for index, original in enumerate(samples):
            # Add background tokens away from the query window so the collocate
            # has finite log odds, rather than occurring exclusively nearby.
            background = (
                " Rain fell quietly across fields and distant hills. " * 12
                + "Garden tree bird fox. "
                if language == "en"
                else " Choveu muito nas montanhas durante uma longa madrugada. " * 12
                + "Café manhã tarde chuva. "
            )
            sample = (original + " ") * 8 + background
            path = f"texts/group-{index}/text.txt"
            archive.writestr(path, sample)
            writer.writerow([path, f"Group {index}", f"{name} sample {index}", "", "2020" if identifier == "fixture-en" and index == 0 else "", "", "CC0", len(sample.split()), "", f"Invented text from {name}.", ""])
        archive.writestr("texts.csv", credit.getvalue())
    (output / "texts.csv").write_text(credit.getvalue(), encoding="utf-8")
    (output / "NOTICE.txt").write_text("Invented texts for tests.", encoding="utf-8")
    with tempfile.TemporaryDirectory() as temporary:
        subprocess.run([str(tool), "annotate-playground", str(package.resolve()), temporary, str(models), "0" * 40], check=True)
        analysis = json.loads((Path(temporary) / "analysis.json").read_text())
        annotation = output / "annotation-layer.v2.json.gz"
        annotation.write_bytes((Path(temporary) / annotation.name).read_bytes())
        raw = Path(temporary) / "annotation.json"
        raw.write_bytes(gzip.decompress(annotation.read_bytes()))
        lemmas_raw = Path(temporary) / "ngrams-lemmas.tsv"
        subprocess.run([str(tool), "playground-lemmas", str(raw), str(lemmas_raw)], check=True)
        lemmas = output / "ngrams-lemmas.tsv.gz"
        lemmas.write_bytes(gzip.compress(lemmas_raw.read_bytes(), mtime=0))
        analysis["lemmas"] = {**resource(lemmas), "uncompressedBytes": lemmas_raw.stat().st_size}
    analysis["datesComparable"] = identifier == "fixture-en"
    analysis["annotation"].update(resource(annotation), notice=f"{identifier}/NOTICE.txt")
    analysis.update(notice=f"{identifier}/NOTICE.txt", credits=f"{identifier}/texts.csv")
    # Only one of them has the facts of the list, so that a catalogue without them is tested too.
    listing = {"list": {
        "contents": "Invented texts about a garden.", "medium": ["written"],
        "period": {"text": "2026", "years": [[2026, 2026]]},
    }} if identifier == "fixture-en" else {}
    corpora.append({
        **metadata, **listing, "version": "1", "description": "Invented texts.",
        "changes": "None.", "source": {"name": "Invented", "address": None},
        "licence": {"name": "CC0", "address": None}, "citation": "Invented texts.",
        "package": resource(package), "analysis": analysis,
    })
(root / "catalogue.json").write_text(json.dumps({"format": 1, "corpora": corpora}), encoding="utf-8")
