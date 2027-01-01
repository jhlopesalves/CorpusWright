"""Create compact, source-linked result records from retained checkpoints.

Draw-level rows and text are deliberately excluded from this output.  Held-out
annotation totals remain sealed until the development method is selected.
"""
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import statistics
import re
import tomllib

import numpy as np

from driver import ROOT
from reference.inference import cluster_ratio_interval, wilson, paired_bootstrap
from run import metadata, write_atomic
from ocr import summarize

RAW = ROOT / "raw"
PLAN = tomllib.loads((ROOT / "plan.toml").read_text())
SEED = PLAN["seed"]


def read(path):
    return json.loads(path.read_text())


def files(pattern):
    return sorted(RAW.glob(pattern))


def distribution(values, *, loss=False):
    values = [float(value) for value in values if value is not None]
    if not values:
        return None
    return {
        "units": len(values),
        "median": statistics.median(values),
        "worst_tenth": float(np.quantile(values, .9 if loss else .1)),
        "worst": max(values) if loss else min(values),
    }


def ratio(rows, a, b, *, loss=False):
    rows = [row for row in rows if row.get(b, 0)]
    if not rows:
        return None
    estimate, interval = cluster_ratio_interval(
        [row[a] for row in rows], [row[b] for row in rows], SEED
    )
    return {
        "numerator": sum(row[a] for row in rows),
        "denominator": sum(row[b] for row in rows),
        "estimate": estimate,
        "interval": interval,
        **distribution([row[a] / row[b] for row in rows], loss=loss),
    }


def compact_ocr(rows):
    valid = [row for row in rows if "reference_words" in row]
    for row in valid:
        row["word_errors"] = sum(row[key] for key in ("substitutions", "omissions", "insertions"))
    return {
        "pages": len(rows),
        "errors": sum("error" in row for row in rows),
        "empty": sum(not row["observed_words"] for row in valid),
        "recovery": ratio(valid, "words_right", "reference_words"),
        "accented_recovery": ratio(valid, "accented_right", "accented_words"),
        "cer": ratio(valid, "char_errors", "reference_chars", loss=True),
        "ordered_wer": ratio(valid, "word_errors", "reference_words", loss=True),
        "seconds": sum(row.get("seconds", 0) for row in valid),
        "seconds_distribution": distribution([row["seconds"] for row in valid], loss=True),
    }


def collect_t1():
    result = {}
    for name, folder in (("development", "T1"), ("held_out", "T1-heldout")):
        raw = [read(path)["scores"] for path in files(folder + "/*.json")
               if path.name not in {"summary.json", "development-summary.json"}]
        if not raw:
            continue
        if name=="development":
            source_pages={r["name"]:r for r in read(ROOT/"scan-sources.json")["pages"]}
            for row in raw:
                page=source_pages[row["name"]]
                # Archive item (not a page or book title) is the source unit.
                match=re.search(r"/download/([^/]+)/",page.get("image_address",""))
                if match:row["work"]=match.group(1)
        if name=="held_out":
            layouts={r["name"]:r["layout_visual"] for r in read(ROOT/"heldout-scan-sources.json")["pages"]}
            for row in raw:row["columns"]=layouts[row["name"]]
        result[name] = {
            "groups": {},
            "source_count": len(raw),
            "worst_pages": [
                {"page": row["name"], "language": row["language"],
                 "recovery": row["words_right"] / row["reference_words"]}
                for row in sorted(raw, key=lambda r:r["words_right"]/r["reference_words"])[:10]
            ],
        }
        for key, group in (
            [("all", raw)]
            + [(lang, [r for r in raw if r["language"] == lang]) for lang in ("en", "fr", "pt")]
            + [(period, [r for r in raw if (int(re.search(r"\d{4}", str(r["year"])).group()) < 1900) == (period == "before1900")]) for period in ("before1900","1900andlater")]
            + [(str(layout), [r for r in raw if r["columns"] == layout]) for layout in sorted({r["columns"] for r in raw}, key=str)]
        ):
            if group:
                result[name]["groups"][key] = summarize(group, SEED)
        record = read(RAW/folder/("development-summary.json" if folder=="T1" else "summary.json"))
        result[name]["process_errors"] = record.get("process_errors",record.get("errors",[]))
    return result


def grouped_pages(rows, fields):
    groups = defaultdict(list)
    for row in rows:
        groups[tuple(row[key] for key in fields)].append(row)
    return [{**dict(zip(fields, key)), **compact_ocr(group)} for key, group in sorted(groups.items(), key=lambda x:str(x[0]))]


def collect_t2():
    rows = [read(path) for path in files("T2/*.json")]
    cells = grouped_pages(rows, ["language", "kind", "level"])
    from damage import STEPS
    crossings = []
    for language in ("en", "fr", "pt"):
        for kind, levels in STEPS.items():
            group = {row["level"]:row for row in cells
                     if row["language"] == language and row["kind"] == kind}
            for target in (.05,.10):
                crossing = next((level for level in levels if group.get(level, {}).get("recovery") and
                                 1-group[level]["recovery"]["estimate"] >= target), None)
                crossings.append({"language":language,"kind":kind,"loss":target,
                                  "first_tested_level":crossing})
    return {"synthetic": True, "cells": cells, "observed_crossings": crossings}


def collect_t3():
    rows = read(RAW / "T3.json")
    return {"cells":grouped_pages(rows,["language","kind"]),
            "warnings":dict(Counter(w for row in rows for w in row.get("warnings",[]))),
            "damaged_without_warning":dict(Counter(row["kind"] for row in rows if row.get("char_errors",0) and not row.get("warnings")))}


def collect_k23(area):
    data = []
    for path in files(area+"/*.json"):
        raw = read(path)["result"]
        rows = [row for row in raw["rows"] if not row.get("invalid")]
        if rows:
            extra = {
                "false_counts": distribution([r["false"] for r in rows], loss=True),
                "coverage_distribution": distribution([r["covered"]/r["defined"] for r in rows if r["defined"]]),
                "wrong_direction": sum(r["wrong_direction"] for r in rows),
                "selected_coverage": ratio(rows,"selected_covered","selected_defined"),
            }
            data.append({"cell":path.stem,**{k:v for k,v in raw.items() if k!="rows"},**extra})
    return data


def small_directory(area):
    data = {}
    for path in files(area+"/*.json"):
        source = read(path)
        value = source.get("result",source)
        if isinstance(value,dict):
            if area=="K9":
                value = {**value,"cells":[{k:v for k,v in cell.items() if k!="rows"} | {
                    "coverage_distribution": distribution([r["covered"]/r["defined"] for r in cell["rows"] if r["defined"]]),
                    "false_count_distribution": distribution([r["historical_keys"] if "historical_keys" in r else r["keys"] for r in cell["rows"]],loss=True),
                    **({"current_mark_count_distribution": distribution([r["current_keys"] for r in cell["rows"]],loss=True)}
                       if cell["rows"] and all("current_keys" in r for r in cell["rows"]) else {}),
                 } for cell in value.get("cells",[])]}
            else:
                raw = value.get("rows",[])
                value = {k:v for k,v in value.items() if k!="rows"}
                if area=="K4" and raw:
                    value["before_distribution"] = distribution([row["before"] for row in raw],loss=True)
                    value["after_distribution"] = distribution([row["after"] for row in raw],loss=True)
                if area=="K5" and raw:
                    value["lost_distribution"] = distribution([row["lost"] for row in raw],loss=True)
        data[path.stem]=value
    return data


def collect_k6():
    result={}
    for path in files("K6/*.json"):
        rows=read(path)["comparisons"]
        key_opposites = [{"comparison":row["comparison"],**word}
                         for row in rows for word in row["opposite"] if word["key"]]
        result[path.stem] = {
            "comparisons":len(rows),"tested":sum(row["tested"] for row in rows),
            "keys_with_ratio":sum(row["key_with_ratio"] for row in rows),
            "opposite_any":sum(len(row["opposite"]) for row in rows),
            "opposite_keys":key_opposites,
            "counts_by_comparison":[{"comparison":row["comparison"],"tested":row["tested"],
               "keys_with_ratio":row["key_with_ratio"],"opposite":len(row["opposite"]),
               "opposite_keys":sum(word["key"] for word in row["opposite"])} for row in rows],
        }
    return result


def collect():
    results = {
        "T1":collect_t1() | {"error_types":read(RAW/"T1-error-types.json") if (RAW/"T1-error-types.json").exists() else None},
        "T2":collect_t2(),
        "T3":collect_t3(),
        "T4":{k:v for k,v in read(RAW/"T4.json").items() if k!="raw"},
        "U1":{"treebanks":{path.stem:read(path)["boundaries"] for path in files("U1-U3/*.json")}, "typographic_hyphens":read(RAW/"U1-hyphens.json") if (RAW/"U1-hyphens.json").exists() else None},
        "U2":{"training_test":{path.stem:read(path)["results"] for path in files("U2/*.json") if path.stem in {"UD_English-EWT","UD_Portuguese-Bosque","UD_French-Sequoia"}},
              "held_out":"Sealed until development method is chosen.", "human_sheet":"Not measured: awaiting human annotation."},
        "U3":{path.stem:read(path)["contractions"] for path in files("U1-U3/*.json")},
        "U4":small_directory("U4"),
        "M1":{"synthetic":read(RAW/"M1-synthetic.json")["result"],"whole_corpus":small_directory("M1")},
        "M2":{"exact":read(RAW/"M2-exact.json")["result"],
              "stability":read(RAW/"M2-study.json"),
              "planted":read(RAW/"M2-plant.json")},
        "M3":{"exact":read(RAW/"M3-exact.json")["result"],
              "simulation":[read(path)["result"] for path in files("M3/*.json")],
              "real_prediction":None},
        "K1":{"previous_calibration":{path.stem:[{k:v for k,v in row.items() if k!="rows"} for row in read(path)] for path in files("K1-previous/*.json")},"cells":{path.stem.removeprefix("K1-aggregate-"):read(path)["cells"] for path in files("K1-aggregate-*.json") if path.stem!="K1-aggregate-all"}, "bands":{path.stem:read(path) for path in files("K1-bands/*.json")}, "jackknife":{path.stem:[{k:v for k,v in row.items() if k!="raw"} | {"draws":len(row["raw"]),"distribution":distribution([1-r["outside"]/r["defined"] for r in row["raw"] if r["defined"]])} for row in read(path)] for path in files("K1/*jackknife.json")}},
        "K2":collect_k23("K2"),
        "K3":collect_k23("K3"),
        "K4":small_directory("K4"),
        "K5":small_directory("K5"),
        "K6":collect_k6(),
        "K7":{"real_halves":small_directory("K7"),"simulated_truth":{}},
        "K8":small_directory("K8"),
        "K9":{"null":small_directory("K9"), "sensitivity":{}, "dependence":small_directory("K9-dependence")},
        "X1":{path.stem:read(path) for path in files("X1/*.json")} or read(RAW/"X1.json"),
        "X2":read(RAW/"X2.json"),
        "X3":{path.stem:read(path) for path in files("X3-*.json")},
    }
    for path in files("K7-simulation/*.json"):
        cells=[]
        for cell in read(path):
            rows=[row for row in cell["rows"] if row.get("tested")]
            variants=[]
            if rows:
                for ix,variant in enumerate(rows[0]["variants"]):
                    coverage=cluster_ratio_interval([r["variants"][ix]["covered"] for r in rows],[r["tested"] for r in rows],SEED)
                    variants.append({"pseudocount":variant["pseudocount"],"steps":variant["steps"],"coverage":coverage,
                         "rmse_distribution":distribution([r["variants"][ix]["rmse"] for r in rows],loss=True)})
            cells.append({k:v for k,v in cell.items() if k!="rows"} | {"variants":variants})
        results["K7"]["simulated_truth"][path.stem]=cells
    for path in files("K9-extra/*.json"):
        extra=read(path)
        extra["planted"]=[{k:v for k,v in row.items() if k!="rows"} for row in extra["planted"]]
        influence=extra["influence"]
        if "rows" in influence:influence["lost_distribution"]=distribution([row["lost"] for row in influence.pop("rows")],loss=True)
        tags=extra["annotation_error"]
        if "rows" in tags:
            groups=defaultdict(list)
            for row in tags.pop("rows"):groups[tuple(row["genres"])].append(row)
            tags["pairs"]=[{"genres":g,"draws":len(rows),"before_any":sum(row["before"]>0 for row in rows),
                "after_any":sum(row["after"]>0 for row in rows),"new_keys":distribution([row["new_keys"] for row in rows],loss=True),
                "paired_difference":paired_bootstrap([int(r["before"]>0) for r in rows],[int(r["after"]>0) for r in rows],SEED)}
                for g,rows in groups.items()]
        results["K9"]["sensitivity"][path.stem]=extra
    results["M2"]["other_corpora"]={}
    for path in files("M2/*.json"):
        record=read(path)
        if path.stem.endswith("-planted"):
            results["M2"]["other_corpora"][path.stem]=record
            continue
        for query in record["queries"]:
            for chance in query["chance"].values():
                chance["distribution"]=distribution(chance.pop("draw_rates"),loss=True)
        results["M2"]["other_corpora"][path.stem]=record
    # M2 raw per-draw data and plotted ranks remain outside the repository.
    for query in results["M2"]["stability"]["queries"]:
        for chance in query["chance"].values():
            chance["distribution"] = distribution(chance.pop("draw_rates"),loss=True)
    raw = read(RAW/"M3-real.json")
    result = {"corpus":raw["corpus"],"definition":raw["definition"],"draws":len(raw["draws"])}
    if raw["draws"]:
        result["cells"] = [{"size":size, "coverage":ratio([r for r in raw["draws"] if r["size"]==size],"covered","defined"),"withheld":sum(r["withheld"] for r in raw["draws"] if r["size"]==size)} for size in sorted({r["size"] for r in raw["draws"]})]
    outcomes=[result]
    for path in files("M3-real/*.json"):
        value=read(path)
        rows=value["draws"]
        outcomes.append({"corpus":value["corpus"],"definition":value["definition"],"draws":len(rows),
            "cells":[{"size":size,"coverage":ratio([r for r in rows if r["size"]==size],"covered","defined"),
                      "withheld":sum(r["withheld"] for r in rows if r["size"]==size)} for size in sorted({r["size"] for r in rows})]})
    results["M3"]["real_prediction"] = {r["corpus"]:r for r in outcomes}
    return results


def main():
    output = ROOT/"results/baseline"
    material = {}
    for name in ("sources.json","treebank-sources.json","scan-sources.json","heldout-scan-sources.json","ocr-release-source.json","french-sources.json"):
        material[name] = hashlib.sha256((ROOT/name).read_bytes()).hexdigest()
    for area, value in collect().items():
        record = metadata(area)
        record.update(core_commit=PLAN["baseline"],material_manifests_sha256=material,
                      truth=PLAN["experiment"][area]["truth"],unit=PLAN["experiment"][area]["unit"],
                      result=value)
        write_atomic(output/(area+".json"),record)
    print("Wrote",len(list(output.glob("*.json"))),"baseline areas")


if __name__=="__main__":
    main()
