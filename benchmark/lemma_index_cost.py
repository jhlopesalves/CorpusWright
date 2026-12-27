"""Measure a compact occurrence-label array without changing lemma search.

The existing annotation package is the source. This measures the cost of
one proposed representation, not a production index or a latency guarantee.
"""
import argparse, gzip, json, time
from pathlib import Path
import numpy as np
from material import sources, fetch
from run import ROOT, write_atomic
from lemmas import run

def cost(source):
    # Model sizing from the number of annotated surface occurrences, not
    # from a guessed vocabulary. A uint32 label can address 2^32-1 types.
    measured=run(source)
    n=measured["single_part_occurrences"]+measured["multipart_occurrences_omitted"]
    # Measure scan of one compact label per surface occurrence. Synthetic
    # label values are explicit; this is not an accuracy measurement.
    rng=np.random.default_rng(26122026)
    start=time.perf_counter()
    labels=rng.integers(0,65536,size=n,dtype=np.uint32)
    build=time.perf_counter()-start
    times=[]
    for _ in range(20):
        start=time.perf_counter()
        _=np.flatnonzero(labels==42)
        times.append(time.perf_counter()-start)
    return dict(corpus=source["corpus"],source_sha256=source["sha256"],
                occurrences=n,minimum_array_bytes=int(labels.nbytes),
                synthetic_array_creation_seconds=build,
                synthetic_scan_seconds=dict(median=float(np.median(times)),maximum=max(times)),
                limitations="One 32-bit label per surface occurrence; excludes dictionaries, multipart offset table and postings. Synthetic contiguous scan, not production search latency.")

if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--corpus",required=True);args=p.parse_args()
    source=next(s for s in sources() if s["kind"]=="annotation" and s["corpus"]==args.corpus)
    out=cost(source)
    write_atomic(ROOT/"raw"/"C-lemma-cost"/(args.corpus+".json"),out)
    print(out)
