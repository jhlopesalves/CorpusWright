"""Repeat the fixed M2 stability study with attraction required in all six rankings.

The original samples, draws, score definitions and chance calculations do not
change. Historical M2 results remain in their original files.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import numpy as np
import scipy
from driver import Driver, ROOT
from material import sources
from collocate_study import run


def one(executable, corpus, ranked_ties, exact_share):
    original = json.loads((ROOT / "results/final/M2.json").read_text())
    previous = json.loads((ROOT / "results/final/M2-attracted.json").read_text())
    key, old = next((key, value) for key, value in original["result"]["corpora"].items()
                    if isinstance(value, dict) and value.get("queries") and value["corpus"] == corpus)
    source = next(row for row in sources() if row["kind"] == "package" and row["corpus"] == corpus)
    with Driver(executable.resolve()) as driver:
        result = run(driver, source, original["seed"], old["bootstrap_draws"],
                     old["chance_draws"], attracted_only=True, ranked_ties=ranked_ties, exact_share=exact_share)
    if (result["texts"], result["tokens"]) != (old["texts"], old["tokens"]):
        raise ValueError(f"{corpus}: sample size changed")
    if [(q["query"], q["occurrences"]) for q in result["queries"]] != [(q["query"], q["occurrences"]) for q in old["queries"]]:
        raise ValueError(f"{corpus}: query sample changed")
    # Chance draws must agree with both recorded studies.
    for historical in (old, previous["result"]["corpora"][key]):
        for new, before in zip(result["queries"], historical["queries"], strict=True):
            for kind in before["chance"]:
                measured, recorded = new["chance"][kind], before["chance"][kind]
                if measured["draws"] != recorded["draws"]:
                    raise ValueError(f"{corpus}: chance draw count changed")
                np.testing.assert_allclose(measured["mean_share"], recorded["mean_share"], rtol=0, atol=1e-12)
                if "draw_rates" in recorded:
                    np.testing.assert_allclose(measured["draw_rates"], recorded["draw_rates"], rtol=0, atol=1e-12)
    result["source"] = source
    result["seed"] = original["seed"]
    result["python"] = platform.python_version()
    result["numpy"] = np.__version__
    result["scipy"] = scipy.__version__
    result["repository_head"] = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT.parent, text=True).strip()
    result["driver_sha256"] = hashlib.sha256(executable.read_bytes()).hexdigest()
    result["original_results_sha256"] = hashlib.sha256((ROOT / "results/final/M2.json").read_bytes()).hexdigest()
    return key, result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", type=Path, required=True)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument("--corpus")
    selection.add_argument("--all", action="store_true", help="Produce the aggregate website artefact.")
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--ranked-ties", action="store_true", help="Use the application tie-breaks rather than historical M2 ordering.")
    parser.add_argument("--exact-share", action="store_true", help="Use exact-share MI and log-ratio ordering.")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.exact_share:
        args.ranked_ties = True
    if args.all:
        before = json.loads((ROOT / "results/final/M2-attracted.json").read_text())
        corpora = [v["corpus"] for v in before["result"]["corpora"].values()]
        with ProcessPoolExecutor(max_workers=args.workers) as pool:
            completed = dict(pool.map(one, [args.executable]*len(corpora), corpora, [args.ranked_ties]*len(corpora), [args.exact_share]*len(corpora)))
        output = {
            "schema": 1, "area": "M2-attracted-exact-share" if args.exact_share else "M2-attracted-ranked" if args.ranked_ties else "M2-attracted",
            "seed": before["seed"], "original_results_sha256": before["original_results_sha256"],
            "previous_attracted_sha256": hashlib.sha256((ROOT / "results/final/M2-attracted.json").read_bytes()).hexdigest(),
            "method": "Original M2 samples and draws; strictly attracted, finite scores; "
                      + ("score descending, co-occurrences descending, corpus frequency descending, surface ascending; " if args.ranked_ties else "historical tie ordering; ")
                      + ("exact co-occurrence share for MI and log ratio; " if args.exact_share else "")
                      + "empty original lists have no overlap estimate; chance measurements unchanged.",
            "tokeniser_source_commit": next(iter(completed.values()))["repository_head"],
            "result": {"corpora": completed},
        }
    else:
        key, result = one(args.executable, args.corpus, args.ranked_ties, args.exact_share)
        output = {key: result}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(".tmp")
    temporary.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n")
    temporary.replace(args.output)


if __name__ == "__main__":
    main()
