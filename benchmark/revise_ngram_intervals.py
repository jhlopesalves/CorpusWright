"""Extend the frozen M3 design to thirty texts, and test rate prediction at ten and twenty.

Only the three development packages are accepted. Preserve the original
100-draw real split-half stream, rather than changing earlier draws.
The predictive interval is wider than a population-rate confidence interval.
"""
import argparse
import hashlib
import json
from pathlib import Path
import tomllib

from calibrate_intervals import m3
from calibrate_ngram_prediction import prediction
from driver import Driver, ROOT
from material import sources
from run import PLAN, metadata, write_atomic

def collect(executable):
    """Keep all cell summaries and prove that the old split-half stream is unchanged."""
    previous = json.loads((ROOT / "results/part-c/ngram-prediction.json").read_text())
    synthetic_previous = json.loads((ROOT / "results/part-c/interval-candidates.json").read_text())
    folder = ROOT / "raw" / "C-M3-revision"
    synthetic = [d for d in synthetic_previous["cells"]
                 if "design" in d and d["size"] >= 10]
    synthetic.extend(json.loads(p.read_text()) for p in sorted((folder / "synthetic").glob("*.json")))
    synthetic = [
        {k: d[k] for k in ("size", "design", "concentrated", "draws", "seed")}
        | {"rate": d["rate"]["jackknife"], "ratio": d["ratio"]["jackknife"]}
        for d in synthetic
    ]
    synthetic.sort(key=lambda d: (d["size"], d["design"], d["concentrated"]))

    prediction_cells = []
    for p in sorted((folder / "prediction").glob("*.json")):
        cell = json.loads(p.read_text())
        baseline = next(d for d in previous["cells"]
                        if d["corpus"] == cell["corpus"] and d["partition"] == "development")
        assert len(cell["summary"]) == len(baseline["summary"])
        for a, b in zip(cell["summary"], baseline["summary"]):
            assert a["size"] == b["size"] and a["old"] == b["old"]
            if a["size"] >= 50:
                assert a["new"] == b["new"]
        prediction_cells.append({k: v for k, v in cell.items() if k != "rows"})

    with executable.open("rb") as f:
        driver_sha256 = hashlib.file_digest(f, "sha256").hexdigest()
    selection_file = ROOT / "part-c-ngram-selection.toml"
    selection = tomllib.loads(selection_file.read_text())
    low, high = PLAN["coverage_acceptance"]
    def accepted(value):
        return value is not None and low <= value <= high
    for row in synthetic:
        if row["size"] >= selection["minimum_rate_texts"]:
            assert accepted(row["rate"]["coverage"]), row
        if row["size"] >= selection["minimum_ratio_texts"] and row["design"] != "partial":
            assert accepted(row["ratio"]["coverage"]), row
    for cell in prediction_cells:
        for row in cell["summary"]:
            if row["size"] >= selection["minimum_rate_texts"]:
                assert accepted(row["new"]["coverage"][0]), (cell["corpus"], row)
    out = metadata("C-M3-revision") | {
        "driver_sha256": driver_sha256,
        "selection_sha256": hashlib.sha256(selection_file.read_bytes()).hexdigest(),
        "previous_intervals_sha256": hashlib.sha256((ROOT / "results/part-c/interval-candidates.json").read_bytes()).hexdigest(),
        "previous_prediction_sha256": hashlib.sha256((ROOT / "results/part-c/ngram-prediction.json").read_bytes()).hexdigest(),
        "minimum_rate_texts": selection["minimum_rate_texts"],
        "minimum_ratio_texts": selection["minimum_ratio_texts"],
        "definition": "Frozen independent synthetic generator at 30; unchanged original split-half draws at 10 and 20 on development only. Prediction is not a population-rate confidence interval.",
        "coverage_acceptance": PLAN["coverage_acceptance"],
        "synthetic": synthetic,
        "prediction": prediction_cells,
    }
    write_atomic(ROOT / "results/part-c/ngram-interval-revision.json", out)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--collect-only", action="store_true")
    args = parser.parse_args()
    if args.collect_only:
        collect(args.executable)
        return
    m3(PLAN["protocol"]["simulation_draws"], sizes=[30],
       folder=ROOT / "raw" / "C-M3-revision" / "synthetic")
    for source in sources():
        if source["kind"] == "package" and source["corpus"] in PLAN["development"]:
            with Driver(args.executable) as driver:
                prediction(driver, source, 100, "development", minimum=10,
                           folder=ROOT / "raw" / "C-M3-revision" / "prediction")
    collect(args.executable)


if __name__ == "__main__":
    main()
