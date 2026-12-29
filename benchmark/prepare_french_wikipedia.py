"""Prepare the French snapshot with the Portuguese article-selection protocol.

The numeric selection rules, word expression, normalisation, rejection classes
and duplicate handling match the Portuguese full-article builder. French
headings and lexical expressions are counterparts, not learned from results.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess
import unicodedata

import pyarrow.parquet as pq

from driver import ROOT
from run import write_atomic

MANIFEST = ROOT / "key-words-ratios-french-source.json"
WORD = re.compile(r"[^\W_]+(?:['’-][^\W_]+)*")
FOOTER = re.compile(
    r"^(?:références(?: bibliographiques)?|notes(?: et références)?|références et notes|bibliographie|voir aussi|liens externes|lecture(?:s)? complémentaire(?:s)?|sources(?: bibliographiques)?|galerie|œuvres(?: publiées)?|publications|discographie|filmographie|littérature|bibliographie complémentaire)$",
    re.I,
)
TITLE = re.compile(
    r"^(?:liste d[eu]|liste des|liste d[’\']|chronologie d[eu]|chronologie des|chronologie d[’\']|annexe:|catégorie:|modèle:|portail:|wikipédia:)|\(homonymie\)$|\b(?:album|chanson|musique|paroles|poème|poésie|film|série télévisée|épisode|massacre|attentat|assassinat|arme|missile|terrorisme|fusillade|suicide)\b",
    re.I,
)
RISK = re.compile(
    r'["“”«»„]|\b(?:paroles de chanson|chansons?|poèmes?|poésie|vers poétiques|en vers|chanté|citation|citant|copyright|droits d[’\']auteur|massacres?|attentats?|terrorisme|terroristes?|fusillades?|armes?|missiles?|explosifs?|bombardements?|bombes?|fusils?|mitrailleuses?|artillerie|drones?|grenades?|assassinats?|homicides?|suicide|automutilation|viol|violences? sexuelles?|guerres?|batailles?|combats?|conflits? armés?|forces? armées?|exécutions? sommaires?)\b',
    re.I,
)
PERSON = re.compile(r"\b(?:personnes vivantes|né(?:e|s|es)? (?:en|le)|naissances? en)\b", re.I)
CREATIVE = re.compile(
    r"(?im)^\s*(?:intrigue|synopsis|résumé|personnages|liste des épisodes)\s*$|\b(?:est|était) (?:un|une|le|la) [^.!?\n]{0,70}\b(?:roman|personnage fictif|film|série télévisée|jeu vidéo)\b"
)
FAULT = re.compile(
    r"[\uFEFF\uFFFD\u0000-\u0008\u000B-\u001F\u007F-\u009F\uE000-\uF8FF]|â€|Ã[£§©¡]|Â[°±]|Î¼|¡[X¦§¨@]|\(\s*\)|\b(?:de|du|des|en|pour|avec|par|entre|à|au|aux|le|la|les|un|une)\s+[.,;:]|\{\{|\[\[|<ref",
    re.I,
)
CONTACT = re.compile(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def count(body):
    return len(WORD.findall(body))


def clean(title, raw):
    if TITLE.search(title) or len(raw) < 850 or len(raw) > 65000:
        return None, "title or length"
    lines = [unicodedata.normalize("NFC", line).rstrip() for line in raw.splitlines()]
    end = next((i for i, line in enumerate(lines) if FOOTER.fullmatch(line.strip())), None)
    if end is None:
        return None, "no footer"
    text = "\n".join(lines[:end]).strip() + "\n"
    if not re.search(r"[.!?][\s)]*\Z", text):
        return None, "uncertain end"
    if any(p.search(text) for p in (RISK, PERSON, CREATIVE, FAULT, CONTACT)):
        return None, "screened text"
    n = count(text)
    if not 250 <= n <= 6500:
        return None, "word length"
    lengths = [count(p.strip()) for p in text.split("\n\n") if p.strip()]
    if sum(v for v in lengths if v >= 30) < 0.87 * n or sum(v >= 30 for v in lengths) < 3:
        return None, "not sustained prose"
    return text, "accepted"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--directory", type=Path, required=True)
    args = parser.parse_args()
    raw = subprocess.check_output(["git", "-C", str(ROOT.parent), "show", "HEAD:benchmark/key-words-ratios-french-source.json"])
    assert raw == MANIFEST.read_bytes(), "French source metadata must be committed"
    metadata = json.loads(raw)
    root = args.directory
    articles = root / "articles"
    articles.mkdir(parents=True, exist_ok=True)
    shards = root / "shards"
    shards.mkdir(exist_ok=True)
    records = []
    seen = set()
    ids = set()
    completed = root / "completed"
    completed.mkdir(exist_ok=True)
    for shard in metadata["shards"]:
        file = shards / Path(shard["path"]).name
        checkpoint = completed / (file.stem + ".json")
        if checkpoint.exists():
            saved = json.loads(checkpoint.read_text())
            assert saved["source"] == shard
            for record in saved["articles"]:
                assert record["id"] not in ids and record["sha256"] not in seen
                assert digest(root / record["path"]) == record["sha256"]
                seen.add(record["sha256"])
                ids.add(record["id"])
                records.append(record)
            print(file.name, "verified checkpoint", len(saved["articles"]), flush=True)
            continue
        start = len(records)
        if not file.exists():
            url = f"https://huggingface.co/datasets/wikimedia/wikipedia/resolve/{metadata['revision']}/{shard['path']}"
            subprocess.run(["curl", "-fLsS", "--retry", "3", "--max-time", "1800", url, "-o", str(file.with_suffix(".part"))], check=True)
            file.with_suffix(".part").rename(file)
        assert file.stat().st_size == shard["bytes"] and digest(file) == shard["sha256"], file.name
        stat = Counter()
        for batch in pq.ParquetFile(file).iter_batches(batch_size=2048, columns=["id", "url", "title", "text"]):
            for row in batch.to_pylist():
                stat["source rows"] += 1
                if not row["id"].isdigit() or not row["url"].startswith("https://fr.wikipedia.org/wiki/"):
                    stat["wrong source"] += 1
                    continue
                body, reason = clean(row["title"], row["text"])
                stat[reason] += 1
                if body is None:
                    continue
                data = body.encode("utf-8")
                sha = hashlib.sha256(data).hexdigest()
                if sha in seen or row["id"] in ids:
                    stat["duplicate"] += 1
                    continue
                seen.add(sha)
                ids.add(row["id"])
                filename = f"articles/page-{row['id']}.txt"
                (root / filename).write_bytes(data)
                records.append({"path":filename,"sha256":sha,"words":count(body),"id":row["id"],"url":row["url"],"title":row["title"],
                                "source_shard":shard["path"],"source_text_sha256":hashlib.sha256(row["text"].encode()).hexdigest()})
                stat["written"] += 1
        write_atomic(checkpoint, {"source":shard,"stats":dict(stat),"articles":records[start:]})
        print(file.name, dict(stat), flush=True)
    records.sort(key=lambda r: r["path"])
    assert len(records) >= 1600, "Not enough article texts for the planned equal 800 cell"
    h = hashlib.sha256()
    for record in records:
        h.update(record["path"].encode() + b"\0" + bytes.fromhex(record["sha256"]))
    write_atomic(root / "manifest.json", {"corpus":"french-wikipedia","revision":metadata["revision"],"version":metadata["version"],
                 "licence":metadata["licence"],"texts":len(records),"words":sum(r["words"] for r in records),"sha256":h.hexdigest(),
                 "articles":records})
    print("Selected articles", len(records), "hash", h.hexdigest(), flush=True)


if __name__ == "__main__":
    main()
