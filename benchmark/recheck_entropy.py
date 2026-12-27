"""Repeat the original exact synthetic checks after the one-type correction."""
import argparse
import hashlib
import json
from pathlib import Path

from driver import Driver, ROOT
from run import metadata, synthetic_measures, write_atomic


def entropy_case(driver, texts):
    driver.call("reset", language="en")
    for index, text in enumerate(texts):
        driver.call("text", path=f"edge/{index}.txt", text=text)
    overview = driver.build()
    result = overview["frequencyConcentration"]
    return {name: result[name] for name in (
        "shannonEntropyBits", "evennessJ", "effectiveVocabularyEntropy"
    )}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--executable", type=Path, required=True)
    p.add_argument("--driver-description", default="Full benchmark driver")
    p.add_argument("--output", type=Path, default=ROOT / "results/part-c/M1-entropy-recheck.json")
    args = p.parse_args()
    with Driver(args.executable.resolve()) as driver:
        repeated = synthetic_measures(driver)
        edge_cases = {
            "one_token": entropy_case(driver, ["alpha"]),
            "one_type_many_tokens": entropy_case(driver, ["alpha alpha", "alpha alpha alpha"]),
        }
    expected = {"shannonEntropyBits": 0.0, "evennessJ": None, "effectiveVocabularyEntropy": 1.0}
    assert all(value == expected for value in edge_cases.values()), edge_cases
    assert repeated["failures"] == 0, repeated
    prior = ROOT / "results/final/M1.json"
    old_synthetic = json.loads(prior.read_text())["result"]["synthetic"]
    assert old_synthetic["checks"] == repeated["checks"]
    result = {
        **metadata("M1 entropy recheck"),
        "result": {
            "prior_source": str(prior.relative_to(ROOT.parent)),
            "prior_source_sha256": hashlib.sha256(prior.read_bytes()).hexdigest(),
            "prior_synthetic_checks": old_synthetic["checks"],
            "prior_synthetic_failures": old_synthetic["failures"],
            "synthetic": repeated,
            "one_type_edge_cases": edge_cases,
            "driver_sha256": hashlib.sha256(args.executable.read_bytes()).hexdigest(),
            "driver_description": args.driver_description,
        },
    }
    write_atomic(args.output, result)
    print(f'{repeated["checks"]} repeated checks; {repeated["failures"]} discrepancies')
    print(json.dumps(edge_cases, indent=2))


if __name__ == "__main__":
    main()
