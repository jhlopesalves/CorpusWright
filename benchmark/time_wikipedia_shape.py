"""Measure execution cost on generated counts, before accessing fresh texts."""
import argparse
import hashlib
import json
import time
from pathlib import Path
import numpy as np
from driver import Driver, ROOT, selection
from run import write_atomic

TEXTS = 18450
VOCABULARY = 20000
SEED = 261227
SIZES = (20, 40, 80, 160)


def word(index):
    chars = []
    for _ in range(4):
        chars.append(chr(ord("a") + index % 26))
        index //= 26
    return "palavra"+"".join(chars)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--executable", required=True, type=Path)
    args = parser.parse_args()
    rng = np.random.default_rng(SEED)
    ranks = np.arange(1, VOCABULARY+1, dtype=float)
    probabilities = ranks**-1.05
    probabilities /= probabilities.sum()
    # Approx. 500 tokens per document, varied lengths, based only on collection
    # size metadata; no observed words, labels or results from fresh material.
    lengths = np.clip(np.rint(rng.lognormal(np.log(370), .7, TEXTS)), 50, 2500).astype(int)
    dictionary = [word(i) for i in range(VOCABULARY)]
    start = time.perf_counter()
    with Driver(args.executable) as driver:
        driver.call("reset", language="pt")
        for i, length in enumerate(lengths):
            indexes = rng.choice(VOCABULARY, int(length), p=probabilities)
            driver.call("text", path=f"generated/{i:05d}.txt", text=" ".join(dictionary[j] for j in indexes))
        driver.build("generated-wikipedia-shape-261227")
        build = time.perf_counter()-start
        results = {}
        for size in SIZES:
            draw = np.random.default_rng(SEED+size).permutation(TEXTS).tolist()
            a,b = draw[:size],draw[size:]
            tick=time.perf_counter()
            driver.command("benchmark_keyness_references", query={
                "a":selection(a),"b":selection(b),"tokenClass":"alphabetic","language":"pt"},
                plantSeed=SEED,ratio=1.0)
            seconds=time.perf_counter()-tick
            results[str(size)]={"seconds":seconds,"projected_3000_seconds":3000*seconds,
                                "null_draws":1000 if seconds*3000>10800 else 3000}
            print(size,results[str(size)],flush=True)
    write_atomic(ROOT/"part-c-wikipedia-cost.json", {
        "source":"Generated counts; no fresh text accessed", "seed":SEED,
        "texts":TEXTS,"tokens":int(lengths.sum()),"vocabulary":VOCABULARY,
        "executor_sha256":hashlib.sha256(args.executable.read_bytes()).hexdigest(),
        "build_seconds":build,"cells":results,
        "rule":"3000 times measured single draw duration >10800 seconds implies 1000 instead of 3000"
    })


if __name__ == "__main__":
    main()
