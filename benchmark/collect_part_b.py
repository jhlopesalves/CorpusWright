"""Summarise post-correction experiments without modifying Part A.

The held-out contraction result is recorded even when it fails the criterion.
Raw per-draw files remain outside the repository.
"""
import argparse
from collections import Counter
import json
from statistics import median
from pathlib import Path

from contraction_rule_study import predict

FORMS = {"pelo", "pela", "pelos", "pelas", "nos", "consigo", "des", "du"}


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf8")


def contraction_totals(record, selected=None):
    totals = Counter()
    for word, counts in record["contractions"].items():
        if selected is None or word in selected:
            totals.update(counts)
    return dict(totals)


def heldout(before, after):
    rows = {}
    for path in sorted((after / "U1-U3").glob("*.json")):
        old, new = read(before / "U1-U3" / path.name), read(path)
        rows[path.stem] = {
            "before": contraction_totals(old), "after": contraction_totals(new),
            "ambiguous_before": contraction_totals(old, FORMS),
            "ambiguous_after": contraction_totals(new, FORMS),
            "by_ambiguous_form_before": {f: old["contractions"][f] for f in FORMS & old["contractions"].keys()},
            "by_ambiguous_form_after": {f: new["contractions"][f] for f in FORMS & new["contractions"].keys()},
            "by_form_before": old["contractions"],
            "by_form_after": new["contractions"],
            "boundary_before": old["boundaries"], "boundary_after": new["boundaries"],
        }
    return rows


def development_by_form(path):
    rows = [json.loads(line) for line in path.read_text().splitlines()]
    groups = {}
    for row in rows:
        partition = row["partition"]
        assert partition in ("train", "dev"), "development material only"
        key = (row["language"], partition, row["form"])
        counts = groups.setdefault(key, {
            "cases": 0, "gold_split": 0, "wrong_before": 0, "missed_before": 0,
            "wrong_candidate": 0, "missed_candidate": 0,
        })
        gold = row["gold_split"]
        current = len(row["readings"]["current"]["node"]["parts"]) > 1
        candidate = predict(row, "selected", "selected")
        counts["cases"] += 1
        counts["gold_split"] += gold
        counts["wrong_before"] += current and not gold
        counts["missed_before"] += gold and not current
        counts["wrong_candidate"] += candidate and not gold
        counts["missed_candidate"] += gold and not candidate
    return [{"language": language, "partition": partition, "form": form, **counts}
            for (language, partition, form), counts in sorted(groups.items())]


def collocate_summary(record):
    result = {}
    for query in record["queries"]:
        item = dict(query)
        item["chance"] = {k: {i: v for i, v in values.items() if i != "draw_rates"}
                          for k, values in query["chance"].items()}
        result[query["query"]] = item
    return {"corpus": record.get("corpus"), "queries": result,
            "bootstrap_draws": record.get("bootstrap_draws"), "chance_draws": record.get("chance_draws")}


def planted_summary(rows):
    return [{
        "multiplier": multiplier,
        "trials": len(group),
        "measures": {measure: {
            "ranked": sum(row["ranks"][measure] is not None for row in group),
            "top10": sum(row["ranks"][measure] is not None and row["ranks"][measure] <= 10
                         for row in group),
            "median_rank": median(ranks) if (ranks := [row["ranks"][measure] for row in group
                                                       if row["ranks"][measure] is not None]) else None,
        } for measure in sorted(group[0]["ranks"])},
    } for multiplier in sorted({row["requested_multiplier"] for row in rows})
        if (group := [row for row in rows if row["requested_multiplier"] == multiplier])]


def real_prediction_summary(record):
    rows = record["draws"]
    cells = []
    for size in sorted({row["size"] for row in rows}):
        group = [row for row in rows if row["size"] == size]
        defined = sum(row["defined"] for row in group)
        covered = sum(row["covered"] for row in group)
        cells.append({"size": size, "draws": len(group), "defined": defined,
                      "covered": covered, "coverage": covered / defined if defined else None,
                      "withheld": sum(row["withheld"] for row in group)})
    return {k: v for k, v in record.items() if k != "draws"} | {"cells": cells, "draws": len(rows)}


def collect(before, after, output, development, readings):
    write(output / "U3.json", {
        "frozen_candidate": "8dd146fb9619044e2487d04a95375ba923d4e79e",
        "development": read(development),
        "development_by_form": development_by_form(readings),
        "heldout": heldout(before, after),
        "accepted": False,
        "criterion": "Reduce wrong splits without raising total error in any language.",
        "decision": "Retain the previous production rule; no further candidate selection on the held-out cases.",
        "known_failure_examples": [
            {"language": "pt", "text": "o pelo do gato", "form": "pelo", "expected_parts": 1},
            {"language": "pt", "text": "Eu consigo uma vaga", "form": "consigo", "expected_parts": 1},
            {"language": "pt", "text": "Ela nos surpreendeu", "form": "nos", "expected_parts": 1},
            {"language": "fr", "text": "Je mange des pommes", "form": "des", "expected_parts": 1},
        ],
        "reason": "French false splits declined, but total split errors increased; Portuguese did not improve."
    })
    write(output / "U1.json", {"before": read(before / "U1-hyphens.json"),
                               "after": read(after / "U1-hyphens.json"),
                               "package_counts": read(after / "B-package-counts.json")})
    m2 = {"exact_before": read(before / "M2-exact.json")["result"],
          "exact_after": read(after / "M2-exact.json")["result"], "corpora": {}}
    for corpus in ("british-english", "carolina", "machado"):
        old = before / "M2" / (corpus + ".json")
        planted = before / "M2" / (corpus + "-planted.json")
        if corpus == "british-english":
            old, planted = before / "M2-study.json", before / "M2-plant.json"
        m2["corpora"][corpus] = {
            "before": collocate_summary(read(old)),
            "after": collocate_summary(read(after / "M2" / (corpus + ".json"))),
            "plant_before": planted_summary(read(planted)),
            "plant_after": planted_summary(read(after / "M2" / (corpus + "-planted.json"))),
        }
    write(output / "M2.json", m2)
    m3 = {"exact_before": read(before / "M3-exact.json")["result"],
          "exact_after": read(after / "M3-exact.json")["result"],
          "cells": {}, "real": {}}
    for path in sorted((after / "M3").glob("*.json")):
        m3["cells"][path.stem] = {"before": read(before / "M3" / path.name)["result"], "after": read(path)["result"]}
    for path in sorted((after / "M3-real").glob("*.json")):
        m3["real"][path.stem] = {"before": real_prediction_summary(read(before / "M3-real" / path.name)),
                                    "after": real_prediction_summary(read(path))}
    write(output / "M3.json", m3)
    write(output / "X2.json", {"before": read(before / "X2.json"), "after": read(after / "X2.json")})
    x3 = {}
    for key, reference in (("previews", "repeat-previews"), ("types-100000", "repeat-types-100000"), ("pointer", "pointer")):
        path = after / f"X3-{key}.json"
        if path.exists():
            x3[key] = {"before": read(before / f"X3-{reference}.json"), "after": read(path)}
    write(output / "X3.json", x3)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--development", type=Path, required=True)
    parser.add_argument("--readings", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    collect(args.before, args.after, args.output, args.development, args.readings)


if __name__ == "__main__":
    main()
