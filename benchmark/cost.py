"""Peak resident memory and elapsed time, measured rather than projected."""
import json
import os
import platform
from pathlib import Path
import threading
import time

import psutil

from driver import Driver,ROOT,selection


def monitor(pid,stop,peak):
    try:p=psutil.Process(pid)
    except psutil.NoSuchProcess:return
    while not stop.is_set():
        try:
            rss=p.memory_info().rss+sum(x.memory_info().rss for x in p.children(recursive=True))
            peak[0]=max(peak[0],rss)
        except psutil.NoSuchProcess:break
        stop.wait(.05)


def word(i):
    chars=[]
    for _ in range(5):
        chars.append(chr(97+i%26));i//=26
    return "w"+"".join(chars)


def machine():
    cpu = platform.processor()
    try:
        cpu = next(line.split(":", 1)[1].strip() for line in Path("/proc/cpuinfo").read_text().splitlines()
                   if line.startswith("model name"))
    except (OSError, StopIteration):
        pass
    return {"system": platform.platform(), "cpu": cpu, "logical_cpus": os.cpu_count(),
            "ram_bytes": psutil.virtual_memory().total, "rayon_threads": os.environ.get("RAYON_NUM_THREADS"),
            "rss_sample_seconds": .05}


def run(size,mode):
    with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
        stop=threading.Event();peak=[0]
        observer=threading.Thread(target=monitor,args=(driver.process.pid,stop,peak),daemon=True)
        observer.start()
        start=time.perf_counter()
        try:
            if mode=="scale":
                unit=100_000
                base=" ".join(word(i%1024) for i in range(unit))
                for i in range(size//unit):
                    driver.call("text",path=f"g{i%2}/t{i:05}.txt",text=base)
                build_start=time.perf_counter()
                result=driver.build()
                return {"mode":mode,"machine":machine(),"target_tokens":size,"actual_tokens":result["totalTokens"],
                        "elapsed_seconds":time.perf_counter()-start,"build_seconds":time.perf_counter()-build_start,"peak_rss_bytes":peak[0]}
            if mode=="types":
                base=" ".join(word(i) for i in range(size))
                for i in range(10):
                    driver.call("text",path=f"g{i%2}/t{i:05}.txt",text=base+" "+base)
                driver.build()
                query={"a":selection(list(range(5))),"b":selection(list(range(5,10))),"tokenClass":"alphabetic","language":"en"}
                build_seconds=time.perf_counter()-start
                before=peak[0];chance_start=time.perf_counter()
                answer=driver.command("query_keyness_chance_command",query=query)
                return {"mode":mode,"machine":machine(),"compared_types":size,"initial_seconds":build_seconds,
                        "chance_seconds":time.perf_counter()-chance_start,"initial_peak_rss":before,"peak_rss_bytes":peak[0],"shuffles":answer["shuffles"]}
        finally:
            stop.set();observer.join()


def previews(driver,source):
    from material import fetch
    driver.load(source,fetch(source))
    groups=driver.command("query_document_groups_command")
    a,b=groups[0]["documentIds"],groups[1]["documentIds"]
    query={"a":selection(a),"b":selection(b),"tokenClass":"alphabetic","language":source["language"]}
    answer=driver.command("query_keyness_command",query=query)
    start=time.perf_counter();times=[];draws=0
    for row in answer["rows"][:40]:
        before=time.perf_counter()
        word=driver.command("query_keyness_word_command",query={"comparison":query,"word":row["word"]})
        times.append(time.perf_counter()-before);draws+=word["shuffle"]["shuffles"]
    return {"corpus":source["corpus"],"machine":machine(),"requests":len(times),"shuffles":draws,
            "elapsed_seconds":time.perf_counter()-start,"first_seconds":times[0],"times":times}
