"""Paired replacement-reference experiment, development only until a frozen choice."""
import argparse
import json
from pathlib import Path
import time
import tomllib

import numpy as np

from driver import Driver, ROOT, selection
from material import sources, fetch
from reference.inference import wilson, cluster_ratio_interval
from run import PLAN, write_atomic

PLAN_REVISION = tomllib.loads((ROOT / "part-c-test-revision.toml").read_text())
METHODS = ["a", "b", "e", "f", "one_side"]
BANDS = PLAN_REVISION["power_frequency_bands"]


def summarise(rows, seed, ratio):
    result = {}
    for j, method in enumerate(METHODS):
        records = [row["methods"][j] for row in rows]
        count = sum(r["false"] > 0 for r in records)
        limit = wilson(count, len(rows))
        out = {"draws": len(rows), "false_families": count, "family_rate": count / len(rows),
               "family_wilson": limit,
               "family_criterion": bool(count / len(rows) <= PLAN_REVISION["family_limit"]
               and limit[1] < PLAN_REVISION["family_wilson_upper_limit"]),
               "mean_false": float(np.mean([r["false"] for r in records])),
               "marked": sum(r["marked"] for r in records),
               "one_side_marked": sum(r["one_side"] for r in records)}
        if ratio > 1:
            denominators = np.array([row["planted"] for row in rows])
            numerators = np.array([r["recovered"] for r in records])
            for key, d, n in [("all", denominators.sum(axis=1), numerators.sum(axis=1)),
                             *[(band, denominators[:, i], numerators[:, i]) for i, band in enumerate(BANDS)]]:
                out[key] = {"planted": int(d.sum()), "recovered": int(n.sum()),
                            "recovery": cluster_ratio_interval(n, d, seed) if d.sum() else None}
            if all("wrong_direction" in r for r in records):
                wrong=np.array([r["wrong_direction"] for r in records])
                equal=np.array([r["equal_direction"] for r in records])
                correct=numerators-wrong-equal
                out["wrong_direction"]=wrong.sum(axis=0).tolist()
                out["equal_direction"]=equal.sum(axis=0).tolist()
                out["correct_recovery"]=cluster_ratio_interval(correct.sum(axis=1),denominators.sum(axis=1),seed) if denominators.sum() else None
                out["correct_by_band"]={band:cluster_ratio_interval(correct[:,i],denominators[:,i],seed) if denominators[:,i].sum() else None for i,band in enumerate(BANDS)}
            if ratio == 4:
                value = out["all"]["recovery"]
                out["power_criterion"] = bool(value and value[1] is not None and value[1][0] > PLAN_REVISION["power_floor"])
                out["power_decided"] = bool(value and value[1] is not None and (value[1][0] > PLAN_REVISION["power_floor"]
                                                        or value[1][1] < PLAN_REVISION["power_floor"]))
        result[method] = out
    return result


def run_cell(driver, source, groups, size, unequal, ratio, draws, partition="development"):
    name = source["corpus"]
    root = ROOT / "raw" / "C-test-revision"
    if partition != "development": root = root / partition
    dest = root / ("null" if ratio == 1 else "planted") / f"{name}-{int(unequal)}-{size}-{ratio:g}.json"
    eligible = [g for g in groups if len(g["documentIds"]) >= 2 * size]
    if not eligible:
        return
    seed = PLAN["seed"] + size + 1000 * unequal
    rng = np.random.default_rng(seed)
    prior = json.loads(dest.read_text())["rows"] if dest.exists() else []
    rows = list(prior)
    for draw in range(draws):
        ids = rng.permutation(eligible[draw % len(eligible)]["documentIds"]).tolist()
        a, b = ids[:size], ids[size:] if unequal else ids[size:2 * size]
        # The same deals and random seed are used for each ratio and candidate.
        plant_seed = PLAN["seed"] * 100000 + size * 1000 + int(unequal) * 10000000 + draw
        if draw < len(prior):
            assert (prior[draw]["a"], prior[draw]["b"], prior[draw]["plant_seed"]) == (a,b,plant_seed)
            continue
        tick = time.perf_counter()
        r = driver.command("benchmark_keyness_references", query={
            "a": selection(a), "b": selection(b), "tokenClass": "alphabetic",
            "language": source["language"]}, plantSeed=plant_seed, ratio=ratio)
        r.update(draw=draw, a=a, b=b, plant_seed=plant_seed, seconds=time.perf_counter()-tick)
        rows.append(r)
        if draw % 10 == 0 or draw == draws - 1:
            write_atomic(dest, {"corpus": name, "partition": partition, "source_sha256": source["sha256"],
                                "size": size, "unequal": unequal, "ratio": ratio, "seed": seed, "rows": rows})
    d = json.loads(dest.read_text())
    d["summary"] = summarise(rows, seed, ratio)
    write_atomic(dest, d)
    print(name, size, unequal, ratio, len(rows), json.dumps(d["summary"]), flush=True)
    return d["summary"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--corpus", choices=PLAN_REVISION["development"], required=True)
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--draws", type=int, required=True)
    parser.add_argument("--size", type=int, action="append")
    parser.add_argument("--ratio", type=float, action="append")
    parser.add_argument("--design", choices=["equal", "unequal", "both"], default="both")
    args = parser.parse_args()
    source = next(s for s in sources() if s["kind"] == "package" and s["corpus"] == args.corpus)
    with Driver(args.executable) as d:
        d.load(source, fetch(source))
        groups = d.command("query_document_groups_command")
        for unequal in [False, True]:
            if args.design != "both" and unequal != (args.design == "unequal"):
                continue
            for size in args.size or PLAN_REVISION["sizes"]:
                for ratio in args.ratio or [1.0]:
                    run_cell(d, source, groups, size, unequal, ratio, args.draws)


if __name__ == "__main__":
    main()
