"""Prove the streaming path against the same 240 previously recorded draws."""
import argparse
import hashlib
import json
from pathlib import Path
import time

from driver import selection
from run import write_atomic
from stream_driver import StreamDriver
from verify_ratio_optimisation import CORPORA, saved_draws
from verify_frozen_test import load_fresh
from wikipedia_sample import load_sample


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--archive",type=Path,required=True);p.add_argument("--executable",type=Path,required=True)
    p.add_argument("--english",type=Path,required=True);p.add_argument("--portuguese",type=Path,required=True)
    p.add_argument("--prior",type=Path,required=True)
    p.add_argument("--source",choices=[*CORPORA,"portuguese-wikipedia-sample4096"],required=True)
    p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    draws=[(key,row,path) for key,row,path in saved_draws(a.archive) if key[4]==a.source]
    final=json.loads((a.prior/f"final-{a.source}.json").read_text())
    assert final["mismatches"]==0 and final["draws"]==len(draws)
    assert final["binary_sha256"]=="aafce0f9a648720f65b8e575acbe157454b18b29631cd16bc6dc0cbe21e7e728"
    old=json.loads((a.prior/f"{a.source}.json").read_text())
    assert old["source"]==final["source"]
    old_rows={(r["unequal"],r["size"],r["ratio"],r["draw"]):r for r in old["rows"]}
    with StreamDriver(a.executable) as d:
        t=time.perf_counter()
        if a.source.endswith("sample4096"):source,_=load_sample(d,a.portuguese)
        else:source,_=load_fresh(d,a.source,a.english if a.source==CORPORA[0] else a.portuguese)
        assert source["sha256"]==old["source"]["sha256"]
        build=time.perf_counter()-t
        rows=[]
        for (corpus,unequal,size,ratio,name),row,path in draws:
            prior=old_rows[unequal,size,ratio,row["draw"]]
            assert prior["plant_seed"]==row["plant_seed"]
            query={"a":selection(row["a"]),"b":selection(row["b"]),"tokenClass":"alphabetic","language":source["language"]}
            tick=time.perf_counter()
            after=d.command("benchmark_keyness_f",query=query,plantSeed=row["plant_seed"],ratio=float(ratio))
            elapsed=time.perf_counter()-tick
            for k in ("tested","planted","one_side_eligible","interval_available","a_texts","b_texts"):
                assert after[k]==row[k],(a.source,unequal,size,ratio,row["draw"],k)
            assert after["f"]==row["methods"][3],(a.source,unequal,size,ratio,row["draw"],"summary")
            assert after["marked_words"]==prior["marked_words"],(a.source,unequal,size,ratio,row["draw"],"marked words")
            rows.append({"source":name,"unequal":unequal,"size":size,"ratio":ratio,"draw":row["draw"],"plant_seed":row["plant_seed"],"marked_words":after["marked_words"],"tested":after["tested"],"prior_seconds":prior["optimised_seconds"],"stream_seconds":elapsed})
            write_atomic(a.output,{"source":source,"build_seconds":build,"texts":d.texts,"tokens":d.tokens,"binary_sha256":hashlib.sha256(a.executable.read_bytes()).hexdigest(),"rows":rows})
            print(name,unequal,size,ratio,row["draw"],"exact",len(after["marked_words"]),flush=True)
    assert len(rows)==len(old_rows)==len(draws)


if __name__=="__main__":main()
