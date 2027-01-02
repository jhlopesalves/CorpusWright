"""Actual part-of-speech null comparisons on packaged annotation layers."""
import gzip
import random
from pathlib import Path
from driver import ROOT,selection
from material import fetch,k9_source,annotation_file
from reference.inference import wilson,cluster_ratio_interval


def run(driver,source,seed,draws):
    driver.load(source,fetch(source))
    item=k9_source(source["corpus"])
    target=annotation_file(item)
    try:driver.call("annotation",path=str(target))
    except RuntimeError as e:return {"corpus":source["corpus"],"error":str(e)}
    groups=driver.command("query_document_groups_command")
    output=[]
    for unequal in (False,True):
        for n in [2,3,5,10,20,40]:
            eligible=[g for g in groups if len(g["documentIds"])>=(max(4*n,20) if unequal else 2*n)]
            if not eligible:continue
            rng=random.Random(seed+n+1000*unequal)
            rows=[]
            for i in range(draws):
                ids=eligible[i%len(eligible)]["documentIds"].copy();rng.shuffle(ids)
                result=driver.command("query_keyness_parts_command",query={"a":selection(ids[:n]),"b":selection(ids[n:] if unequal else ids[n:2*n])})
                values=result["rows"]
                valid=[r for r in values if r["low"] is not None and r["high"] is not None]
                historical=sum(r["adjustedP"] is not None and r["adjustedP"] < 0.01 for r in values)
                current=sum(r["isKey"] for r in values)
                if result["testAvailable"] or current != 0:
                    raise ValueError("Unexpected availability of POS marks")
                rows.append({"defined":len(valid),"covered":sum(r["low"]<=1<=r["high"] for r in valid),
                             "historical_keys":historical,"current_keys":current,"test_available":result["testAvailable"],"count":len(values)})
            defined=sum(r["defined"] for r in rows)
            interval=cluster_ratio_interval([r["covered"] for r in rows],[r["defined"] for r in rows],seed) if defined else (None,None)
            families=sum(r["historical_keys"]>0 for r in rows)
            current_families=sum(r["current_keys"]>0 for r in rows)
            output.append({"size":n,"unequal":unequal,"draws":draws,"coverage":interval,"family_error":families/draws,"historical_family_error":families/draws,"current_family_error":current_families/draws,"wilson":wilson(families,draws),"withheld":sum(r["count"]-r["defined"] for r in rows),"rows":rows})
            print(source["corpus"],n,unequal,interval,flush=True)
    return {"corpus":source["corpus"],"annotation_sha256":item["sha256"],"cells":output}
