"""Bounded checkpoint I/O for the frozen full-remainder evaluations.

Each committed batch contains all original draw records, including both text-ID
lists. Only the summary keeps a compact in-memory copy. The random deals, core
command, thresholds and summary calculations are identical to run_cell.
"""
import gzip
import hashlib
import json
import os
from pathlib import Path
import time

import numpy as np

from driver import ROOT, selection
from revise_keyness_tests import summarise
from run import PLAN, write_atomic


def records(directory: Path):
    for path in sorted(directory.glob("batch-*.json.gz")):
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            yield from json.load(stream)


def save_batch(directory: Path, batch):
    path = directory / f"batch-{batch[0]['draw']:06d}.json.gz"
    temporary = path.with_suffix(".tmp")
    with temporary.open("wb") as target:
        with gzip.GzipFile(fileobj=target, mode="wb", mtime=0) as zipped:
            zipped.write(json.dumps(batch, ensure_ascii=False,
                                    allow_nan=False, separators=(",", ":")).encode())
        target.flush()
        os.fsync(target.fileno())
    os.replace(temporary, path)


def summary_record(row):
    return {key: value for key, value in row.items() if key not in {"a", "b"}}


def draw_schedule(groups, size, unequal, draws):
    """Reproduce the frozen deal and planting seed for every draw in order."""
    eligible = [g for g in groups if len(g["documentIds"]) >= 2 * size]
    if not eligible:
        return
    rng = np.random.default_rng(PLAN["seed"] + size + 1000 * unequal)
    for draw in range(draws):
        ids = rng.permutation(eligible[draw % len(eligible)]["documentIds"]).tolist()
        a, b = ids[:size], ids[size:] if unequal else ids[size:2 * size]
        plant_seed = PLAN["seed"] * 100000 + size * 1000 + int(unequal) * 10000000 + draw
        yield draw, a, b, plant_seed


def evaluate_draw(driver, source, draw, a, b, plant_seed, ratio):
    """Run the unchanged frozen command; retain its exact input and result."""
    tick = time.perf_counter()
    row = driver.command("benchmark_keyness_references", query={
        "a": selection(a), "b": selection(b), "tokenClass": "alphabetic",
        "language": source["language"]}, plantSeed=plant_seed, ratio=ratio)
    row.update(draw=draw, a=a, b=b, plant_seed=plant_seed, seconds=time.perf_counter()-tick)
    return row


def run_sealed_cell(driver, source, groups, size, unequal, ratio, draws, partition):
    root = ROOT / "raw/C-test-revision" / partition
    name = source["corpus"]
    directory = root / ("null" if ratio == 1 else "planted") / f"{name}-{int(unequal)}-{size}-{ratio:g}"
    eligible = [g for g in groups if len(g["documentIds"]) >= 2 * size]
    if not eligible:
        return
    seed = PLAN["seed"] + size + 1000 * unequal
    directory.mkdir(parents=True, exist_ok=True)
    metadata = {
        "corpus": name, "partition": partition, "source_sha256": source["sha256"],
        "size": size, "unequal": unequal, "ratio": ratio, "seed": seed,
        "draws": draws,
    }
    meta = directory / "source.json"
    if meta.exists():
        old = json.loads(meta.read_text())
        if old != metadata:
            assert ratio == 4.0 and old["draws"] == 300 and draws == 1000
            assert {**old, "draws": draws} == metadata
            assert (directory / "extension.json").is_file()
            write_atomic(meta, metadata)
    else:
        write_atomic(meta, metadata)
    prior = iter(records(directory))
    previous = next(prior, None)
    batch, rows = [], []
    # A full Wikipedia remainder is expensive; retain each completed draw
    # before another starts. Existing ten-draw batches remain readable.
    batch_size = 1 if name in ("portuguese-wikipedia", "portuguese-wikipedia-sample4096") and unequal else 10
    for draw, a, b, plant_seed in draw_schedule(groups, size, unequal, draws):
        if previous is not None:
            assert (previous["draw"], previous["a"], previous["b"], previous["plant_seed"]) == (draw, a, b, plant_seed)
            row = previous
            previous = next(prior, None)
        else:
            row = evaluate_draw(driver, source, draw, a, b, plant_seed, ratio)
            batch.append(row)
            if len(batch) == batch_size or draw == draws - 1:
                save_batch(directory, batch)
                batch.clear()
        rows.append(summary_record(row))
    assert previous is None
    assert len(rows) == draws
    summary = summarise(rows, seed, ratio)
    files = [{"name": p.name, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
             for p in sorted(directory.glob("batch-*.json.gz"))]
    write_atomic(directory / "summary.json", {**metadata, "summary": summary, "batches": files})
    print(name, size, unequal, ratio, len(rows), json.dumps(summary), flush=True)
    return summary
