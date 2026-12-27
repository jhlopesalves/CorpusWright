"""Repeat the scale benchmark on a quiet host with paired, alternating builds."""
import argparse
import hashlib
import threading
import time
from pathlib import Path
from statistics import median

from cost import machine, monitor, word
from driver import Driver, ROOT
from run import write_atomic
import psutil


def build(executable, size):
    base = " ".join(word(i % 1024) for i in range(100_000))
    with Driver(executable) as driver:
        stop = threading.Event()
        peak = [0]
        observer = threading.Thread(target=monitor, args=(driver.process.pid, stop, peak), daemon=True)
        observer.start()
        started = time.perf_counter()
        try:
            for i in range(size // 100_000):
                driver.call("text", path=f"g{i%2}/t{i:05}.txt", text=base)
            begin = time.perf_counter()
            result = driver.build()
            elapsed = time.perf_counter() - begin
            assert result["totalTokens"] == size
            return {"tokens":size,"build_seconds":elapsed,"total_seconds":time.perf_counter()-started,
                    "peak_rss_bytes":peak[0]}
        finally:
            stop.set()
            observer.join()


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--before",type=Path,required=True)
    p.add_argument("--after",type=Path,required=True)
    p.add_argument("--repeats",type=int,default=3)
    args=p.parse_args()
    out={"machine":machine(),"before_sha256":hashlib.sha256(args.before.read_bytes()).hexdigest(),
         "after_sha256":hashlib.sha256(args.after.read_bytes()).hexdigest(),"rows":[]}
    dest=ROOT/"raw/X3-build-recheck.json"
    for size in (1_000_000,5_000_000,20_000_000,50_000_000):
        for rep in range(args.repeats):
            order=[("before",args.before),("after",args.after)]
            if rep%2:order.reverse()
            row={"rep":rep,"size":size,"order":[x[0] for x in order]}
            for label,exe in order:
                row[label]=build(exe,size)
            out["rows"].append(row)
            write_atomic(dest,out)
            print(row,flush=True)
    out["summary"]=[{"size":size,"before_median":median(r["before"]["build_seconds"] for r in out["rows"] if r["size"]==size),
                     "after_median":median(r["after"]["build_seconds"] for r in out["rows"] if r["size"]==size),
                     "paired_median_difference":median(r["after"]["build_seconds"]-r["before"]["build_seconds"] for r in out["rows"] if r["size"]==size)}
                    for size in (1_000_000,5_000_000,20_000_000,50_000_000)]
    write_atomic(dest,out)


if __name__=="__main__":
    main()
