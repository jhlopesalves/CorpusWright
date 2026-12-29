"""Combine audited ratio cells and repeated production comparisons."""
import argparse
import json
from pathlib import Path

from run import write_atomic

CORPORA = ("british-english", "brown", "carolina", "machado", "amalgum", "oanc", "us-presidents")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cells", type=Path, required=True)
    parser.add_argument("--real", type=Path, required=True)
    parser.add_argument("--previous", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    result = json.loads(args.cells.read_text())
    assert len(result["cells"]) == 24 and result["new_draws"] == 79900
    result["real_summary"] = []
    result["real_comparisons"] = []
    for name in CORPORA:
        actual = json.loads((args.real / f"limits-real-{name}.json").read_text())
        previous = json.loads((args.previous / f"{name}.json").read_text())
        assert actual["corpus"] == name and actual["source_sha256"] == previous["source_sha256"]
        rows = actual["comparisons"]
        assert len(rows) == len(previous["comparisons"])
        assert {(r["a"], r["b"]) for r in rows} == {(r["a"], r["b"]) for r in previous["comparisons"]}
        result["real_summary"].append({
            "corpus": name,
            "comparisons": len(rows),
            "former_available": sum(r["former_available"] for r in rows),
            "former_with_marks": sum(r["former_marks"] > 0 for r in rows),
            "former_marks": sum(r["former_marks"] for r in rows),
            "available": sum(r["available"] for r in rows),
            "with_marks": sum(r["marks"] > 0 for r in rows),
            "marks": sum(r["marks"] for r in rows),
        })
        result["real_comparisons"].extend(
            {"corpus": name, **{k: v for k, v in row.items() if k != "marked_words"}}
            for row in rows
        )
    assert len(result["real_comparisons"]) == 242
    keys = ("comparisons", "former_available", "former_with_marks", "former_marks",
            "available", "with_marks", "marks")
    result["totals"] = {f"real_{key}": sum(row[key] for row in result["real_summary"]) for key in keys}
    result["totals"]["cells"] = len(result["cells"])
    result["totals"]["new_draws"] = sum(
        row["null"]["draws"] + row["power"]["draws"] for row in result["cells"]
    )
    print(result["totals"])
    write_atomic(args.out, result)


if __name__ == "__main__":
    main()
