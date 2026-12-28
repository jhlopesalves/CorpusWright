"""Timing-only pilot for the committed size and ratio experiment."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
import tomllib

import numpy as np

from driver import Driver, ROOT, selection
from sealed_journal import evaluate_draw
from verify_frozen_test import load_fresh
from run import write_atomic

PLAN_PATH = ROOT / "key-words-ratios-plan.toml"
PLAN = tomllib.loads(PLAN_PATH.read_text())


def timing(driver, source, groups, corpus, size, group_ratio, optimised=False):
    """Retain durations only; never retain any of the test decisions."""
    eligible = [g for g in groups if len(g["documentIds"]) >= size * (1 + group_ratio)]
    if not eligible:
        return None
    idx = PLAN["corpora"].index(corpus) * 1000 + PLAN["sizes"].index(size) * 10 + PLAN["ratios"].index(group_ratio)
    rng = np.random.default_rng(PLAN["timing_seed_base"] + idx)
    rows = []
    for draw in range(10):
        ids = rng.permutation(eligible[draw % len(eligible)]["documentIds"]).tolist()
        a, b = ids[:size], ids[size:size * (1 + group_ratio)]
        for planted_ratio in (1.0, 4.0):
            seed = PLAN["timing_seed_base"] * 100000 + idx * 100 + draw
            if optimised:
                tick = time.perf_counter()
                row = driver.command("benchmark_keyness_f", query={
                    "a": selection(a), "b": selection(b), "tokenClass": "alphabetic",
                    "language": source["language"]}, plantSeed=seed, ratio=planted_ratio)
                duration = {"draw": draw, "planted_ratio": planted_ratio, "seconds": time.perf_counter() - tick,
                            "fits": row["fits"], "tested": row["tested"], "seconds_by_stage": row["seconds_by_stage"]}
            else:
                row = evaluate_draw(driver, source, draw, a, b, seed, planted_ratio)
                duration = {"draw": draw, "planted_ratio": planted_ratio, "seconds": row["seconds"]}
            rows.append(duration)
            print(corpus, size, group_ratio, duration, flush=True)
    return {"corpus": corpus, "size": size, "ratio": group_ratio, "eligible_groups": {g["name"]: len(g["documentIds"]) for g in eligible}, "timings": rows}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--corpus", required=True)
    parser.add_argument("--checkout", type=Path, required=True)
    parser.add_argument("--cell", action="append", required=True, help="smaller:group_ratio")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--optimised", action="store_true")
    args = parser.parse_args()
    committed = subprocess.check_output(["git", "-C", str(ROOT.parent), "show", "HEAD:benchmark/key-words-ratios-plan.toml"])
    assert committed == PLAN_PATH.read_bytes()
    start = time.perf_counter()
    with Driver(args.executable) as driver:
        source, groups = load_fresh(driver, args.corpus, args.checkout)
        result = {"source": source, "groups": {g["name"]: len(g["documentIds"]) for g in groups}, "build_seconds": time.perf_counter() - start, "executable_sha256": hashlib.sha256(args.executable.read_bytes()).hexdigest(), "cells": []}
        for cell in args.cell:
            smaller, ratio = (int(v) for v in cell.split(":"))
            row = timing(driver, source, groups, args.corpus, smaller, ratio, args.optimised)
            if row:
                result["cells"].append(row)
                write_atomic(args.output, result)


if __name__ == "__main__":
    main()
