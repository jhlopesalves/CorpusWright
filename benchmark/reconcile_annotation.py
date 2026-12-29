"""Separate same-boundary annotation agreement from end-to-end scoring.

Consume the frozen U2 results, without running the tagger or changing the
reference annotation. The uncertainty unit is the original document (or
sentence where the source lacks document identifiers), never a single token.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess

from reference.inference import cluster_ratio_interval
from reference.ud import normalized_lemma
from run import PLAN, ROOT, metadata, write_atomic
from units import causes


LEGACY_COMMIT = "412af17a5152de478ee23189b8d8a6ad0c628ce8"


def digest(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def metric(units, numerator, denominator):
    n = [row.get(numerator, 0) for row in units.values()]
    d = [row.get(denominator, 0) for row in units.values()]
    estimate, interval = cluster_ratio_interval(n, d, PLAN["seed"])
    return {
        "correct": sum(n), "denominator": sum(d),
        "estimate": estimate, "interval": interval,
    }


def mismatch_breakdown(errors):
    counts = Counter({
        "unmatched_surface": 0,
        "different_grammatical_part_count": 0,
        "same_span_pos_disagreement": 0,
        "same_span_lemma_disagreement": 0,
        "same_span_equivalent_lemma_disagreement": 0,
    })
    classes = Counter()
    forms = Counter()
    for error in errors:
        truth, guess = error["truth"], error["prediction"]
        if not guess:
            counts["unmatched_surface"] += 1
            classes.update(causes(error["form"]))
            forms[error["form"]] += 1
        elif len(truth) != len(guess):
            counts["different_grammatical_part_count"] += 1
        else:
            counts["same_span_pos_disagreement"] += (
                [p[1] for p in truth] != [p[1] for p in guess]
            )
            counts["same_span_lemma_disagreement"] += (
                [p[0] for p in truth] != [p[0] for p in guess]
            )
            counts["same_span_equivalent_lemma_disagreement"] += (
                [normalized_lemma(p[0]) for p in truth]
                != [normalized_lemma(p[0]) for p in guess]
            )
    return {
        **counts,
        "unmatched_form_classes": dict(sorted(classes.items())),
        "frequent_unmatched_forms": [
            {"form": form, "count": count}
            for form, count in sorted(forms.items(), key=lambda item: (-item[1], item[0]))[:5]
        ],
    }


def legacy_table():
    page = subprocess.check_output([
        "git", "-C", str(ROOT.parent), "show",
        f"{LEGACY_COMMIT}:website/pages/methods.html",
    ], text=True)
    pattern = r'<tr><th scope="row">(English|French|Portuguese)</th><td>([\d,]+)</td><td>([\d.]+)%</td><td>([\d.]+)%</td></tr>'
    values = {}
    for language, n, pos, lemma in re.findall(pattern, page):
        values[language] = {
            "tokens_compared": int(n.replace(",", "")),
            "pos": float(pos) / 100,
            "lemma": float(lemma) / 100,
        }
    assert len(values) == 3
    return values


def reconcile(raw_path):
    source_path = ROOT / "treebank-sources.json"
    final_path = ROOT / "results/final/U2.json"
    final = json.loads(final_path.read_text())
    baseline_path = ROOT / "results/baseline/U2.json"
    baseline = json.loads(baseline_path.read_text())["result"]["training_test"]
    bank_sources = json.loads(source_path.read_text())
    banks = {}
    for source in bank_sources:
        name = source["repository"].split("/")[-1]
        path = raw_path / (name + ".json")
        record = json.loads(path.read_text())
        units = record["units"]
        total = sum((Counter(row) for row in units.values()), Counter())
        expected = final["result"]["treebanks"][name]
        # Check exact agreement with the frozen, already published-in-branch
        # aggregate (lemma counts were intentionally absent for some references).
        assert source["revision"] == record["results"]["revision"] == expected["revision"]
        assert len(units) == expected["units"]
        assert all(total[key] == value for key, value in expected["totals"].items())
        if name in baseline:
            assert expected["totals"] == baseline[name]["totals"]
        boundary = metric(units, "boundary_match", "surface_true")
        pos = metric(units, "pos_correct", "surface_true")
        for fresh, saved in ((boundary, expected["boundary_match"]), (pos, expected["pos_correct"])):
            assert fresh["estimate"] == saved["estimate"]
            assert fresh["interval"] == saved["interval"]
        conditional_pos = metric(units, "pos_correct", "boundary_match")
        assert conditional_pos["estimate"] == expected["conditional_pos_accuracy"]
        comparable = source["lemmas"].startswith(("manual", "converted from manual"))
        matched_lemma = metric(units, "lemma_correct", "boundary_match")
        matched_equivalent_lemma = metric(units, "lemma_equivalent", "boundary_match")
        complete_lemma = metric(units, "lemma_correct", "surface_true")
        complete_equivalent_lemma = metric(units, "lemma_equivalent", "surface_true")
        if comparable:
            for fresh, saved in (
                (complete_lemma, expected["lemma_correct"]),
                (complete_equivalent_lemma, expected["lemma_equivalent"]),
            ):
                assert fresh["estimate"] == saved["estimate"]
                assert fresh["interval"] == saved["interval"]
        breakdown = mismatch_breakdown(record["errors"])
        absent = breakdown.get("unmatched_surface", 0)
        splits = breakdown.get("different_grammatical_part_count", 0)
        assert absent == total["surface_true"] - total["boundary_match"]
        for candidate, field in (
            ("same_span_pos_disagreement", "pos_correct"),
            ("same_span_lemma_disagreement", "lemma_correct"),
            ("same_span_equivalent_lemma_disagreement", "lemma_equivalent"),
        ):
            # A different part count cannot have the same ordered sequence.
            assert absent + splits + breakdown.get(candidate, 0) == total["surface_true"] - total[field]
        banks[name] = {
            "repository": source["repository"], "revision": source["revision"],
            "release": source["release"], "language": source["language"],
            "reference_pos_provenance": source["upos"],
            "reference_lemma_provenance": source["lemmas"],
            "lemma_manual_or_converted_from_manual": comparable,
            "lemma_measure": "reference accuracy" if comparable else "reference agreement, not independent manual accuracy",
            "units": len(units),
            "test_files": [
                {key: row[key] for key in ("file", "sha256")}
                for row in source["files"] if "-test" in row["file"] and row["file"].endswith(".conllu")
            ],
            "frozen_raw_sha256": digest(path),
            "boundary_match": boundary,
            "pos_same_boundary": conditional_pos,
            "lemma_same_boundary_exact": matched_lemma,
            "lemma_same_boundary_equivalent": matched_equivalent_lemma,
            "pos_end_to_end": pos,
            "lemma_end_to_end_exact": complete_lemma,
            "lemma_end_to_end_equivalent": complete_equivalent_lemma,
            "error_breakdown": breakdown,
            "predicted_surfaces": total["surface_predicted"],
            "matches_baseline_training_test": True if name in baseline else None,
            "part_count_errors": {
                "extra_parts": total.get("false_splits", 0),
                "missing_parts": total.get("missed_splits", 0),
            },
        }
    return {
        **metadata("U2-boundary-reconciliation"),
        "core_commit": final["core_commit"],
        "frozen_baseline_sha256": digest(baseline_path),
        "frozen_aggregate_sha256": digest(final_path),
        "frozen_source_manifest_sha256": digest(source_path),
        "definition": (
            "The reference unit is a non-punctuation surface token. Same-boundary accuracy "
            "requires exactly matched UTF-8 byte spans and compares the complete ordered "
            "sequence of grammatical parts. End-to-end accuracy also counts unmatched "
            "reference surfaces as misses. Orthographic lemma equivalence is NFC, case "
            "folding and straight/curly apostrophes, not grammatical substitutions. "
            "Reference lemma agreement is not independent manual accuracy where the "
            "source is automatic or its manual origin is not established. Form categories "
            "may overlap and are descriptors rather than a causal attribution."
        ),
        "uncertainty": "10,000 fixed-seed percentile bootstrap draws of the original source units.",
        "legacy": {
            "source_commit": LEGACY_COMMIT,
            "source_file": "website/pages/methods.html",
            "figures": legacy_table(),
            "qualification": (
                "The legacy page gave only the number of tokens compared and percentages, "
                "without its calculation or denominator policy. Counts differ from the frozen "
                "same-boundary totals, so these are not an exact replication of that table."
            ),
        },
        "treebanks": banks,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("raw_path", type=Path, help="Directory containing the frozen U2 JSON files")
    args = parser.parse_args()
    write_atomic(ROOT / "results/part-c/U2-boundary-reconciliation.json", reconcile(args.raw_path))


if __name__ == "__main__":
    main()
