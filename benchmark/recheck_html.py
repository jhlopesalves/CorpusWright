"""Repeat T3's invented HTML fixtures through the actual processed-text path.

Both settings use the same raw bytes and no other cleaning. The earlier T3
aggregate is deliberately preserved: it measured original extraction, not
optional HTML conversion. Run with a native benchmark driver built from this
revision or later, and archive the raw JSON separately from source control.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re

from collect import compact_ocr
from driver import CONFIG, ROOT, Driver
from extraction import PARAGRAPHS, html_fixture
from ocr import normal, score
from reference.inference import cluster_ratio_interval
from run import PLAN, metadata, write_atomic


def default_markup() -> dict:
    """Read the desktop default and confirm it is the tested Rust default."""
    frontend = ROOT.parent / "apps/desktop/src/app/cleaning-defaults.ts"
    core = ROOT.parent / "crates/corpuswright-core/src/preparation/cleaning/mod.rs"
    rules = ROOT.parent / "apps/desktop/src/features/prepare/screen/rules.ts"
    match = re.search(r"\bextract_html:\s*(false|true)\b", frontend.read_text())
    if match is None:
        raise ValueError("Could not find the desktop extract_html default")
    value = match.group(1) == "true"
    if "#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq, TS)]" not in core.read_text() or \
       "pub extract_html: bool," not in core.read_text() or value:
        raise ValueError("HTML default needs review before repeating the experiment")
    if 'option("extract_html", "Markup", { true: "Removed", false: "Retained" })' not in rules.read_text():
        raise ValueError("HTML setting labels need review")
    return {
        "extract_html": value,
        "label": "Removed" if value else "Retained",
        "frontend_source": str(frontend.relative_to(ROOT.parent)),
        "core_source": str(core.relative_to(ROOT.parent)),
        "ui_label_source": str(rules.relative_to(ROOT.parent)),
    }


def fixture_rows(driver, folder):
    rows = []
    for language, body in PARAGRAPHS.items():
        for unit in range(10):
            path = folder / f"{language}-{unit}-html.html"
            reference = html_fixture(path, body, unit)
            original = driver.call("extract", path=str(path), cleaning=CONFIG)
            for mode, flag in (("Retained", False), ("Removed", True)):
                config = dict(CONFIG, extract_html=flag)
                result = driver.call("extract_processed", path=str(path), cleaning=config)
                scored = score(reference, {"text": result["text"], "words": []})
                rows.append({
                    **scored,
                    "mode": mode,
                    "language": language,
                    "kind": "html",
                    "unit": unit,
                    "warnings": result["warnings"],
                    "reference": reference,
                    "extracted": result["text"],
                    "raw_bytes_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                    "original": original["text"],
                    "original_warnings": original["warnings"],
                    "exact_after_whitespace_normalisation": normal(reference) == normal(result["text"]),
                    "equals_original": result["text"] == original["text"],
                })
    return rows


def summarize(rows):
    # compact_ocr includes timings for the earlier extraction experiment. The
    # present experiment compares modes, not speed; omit all timing fields.
    summary = compact_ocr([dict(row, seconds=0.0) for row in rows])
    for key in ("seconds", "seconds_distribution"):
        del summary[key]
    summary.update({
        "counts": {key: sum(row[key] for row in rows) for key in ("reference_words", "observed_words", "words_right", "accented_words", "accented_right", "reference_chars", "char_errors", "substitutions", "omissions", "insertions")},
        "exact_after_whitespace_normalisation": sum(row["exact_after_whitespace_normalisation"] for row in rows),
        "equals_original": sum(row["equals_original"] for row in rows),
        "warning_files": sum(bool(row["warnings"]) for row in rows),
        "warning_messages": sorted({w for row in rows for w in row["warnings"]}),
        "files_with_word_errors_without_warning": sum(
            row["substitutions"] + row["omissions"] + row["insertions"] > 0 and not row["warnings"]
            for row in rows),
        "files_with_character_errors_without_warning": sum(
            row["char_errors"] > 0 and not row["warnings"] for row in rows),
    })
    return summary


def pair_difference(group):
    before = {(r["language"], r["unit"]): r for r in group if r["mode"] == "Retained"}
    after = {(r["language"], r["unit"]): r for r in group if r["mode"] == "Removed"}
    assert before.keys() == after.keys()
    metric = {}
    for numerator, denominator in (("words_right", "reference_words"), ("char_errors", "reference_chars"),
                                  ("word_errors", "reference_words")):
        def count(r):
            if numerator == "word_errors":
                return sum(r[key] for key in ("substitutions", "omissions", "insertions"))
            return r[numerator]
        for k in before:
            assert before[k][denominator] == after[k][denominator]
        delta = [count(after[k]) - count(before[k]) for k in before]
        denominators = [before[k][denominator] for k in before]
        estimate, interval = cluster_ratio_interval(delta, denominators, PLAN["seed"])
        metric[numerator] = {"estimate": estimate, "interval": interval,
                             "numerator_difference": sum(delta), "denominator": sum(denominators)}
    return metric


def verify_previous(rows, path):
    """Check that retained-mode outputs reproduce the previous T3 exactly."""
    prior = {(r["language"], r["unit"]): r for r in json.loads(path.read_text()) if r["kind"] == "html"}
    retained = {(r["language"], r["unit"]): r for r in rows if r["mode"] == "Retained"}
    assert retained.keys() == prior.keys()
    fields = ("reference", "extracted", "reference_words", "observed_words", "words_right",
              "reference_chars", "char_errors", "substitutions", "omissions", "insertions", "warnings")
    for key, row in retained.items():
        for field in fields:
            assert row[field] == prior[key][field], (key, field)
    return {"files": len(retained), "fields_per_file": len(fields), "prior_raw_sha256": hashlib.sha256(path.read_bytes()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", required=True, type=Path)
    parser.add_argument("--previous", type=Path, help="Retained prior raw T3.json; check its matching rows exactly")
    parser.add_argument("--raw", type=Path, default=ROOT / "raw/T3-html-recheck.json")
    parser.add_argument("--output", type=Path, default=ROOT / "results/part-c/T3-html-recheck.json")
    args = parser.parse_args()
    folder = ROOT / "material/generated/html-recheck"
    folder.mkdir(parents=True, exist_ok=True)
    with Driver(args.executable.resolve()) as driver:
        rows = fixture_rows(driver, folder)
    groups = {}
    for language in ("all", *PARAGRAPHS):
        group = [r for r in rows if language == "all" or r["language"] == language]
        groups[language] = {mode: summarize([r for r in group if r["mode"] == mode])
                            for mode in ("Retained", "Removed")}
        groups[language]["paired_difference_removed_minus_retained"] = pair_difference(group)
    prior = verify_previous(rows, args.previous) if args.previous is not None else None
    result = {
        **metadata("T3 HTML recheck"),
        "result": {
            "default": default_markup(),
            "fixture_generator": "benchmark/extraction.py:html_fixture",
            "prior_retained_verification": prior,
            "configuration": CONFIG,
            "changed_configuration": {"extract_html": True},
            "entry_point": "document_text_for_record(Processed) with the raw extraction cache",
            "driver_sha256": hashlib.sha256(args.executable.read_bytes()).hexdigest(),
            "reference": "T3 invented visible text; strings scored after whitespace and punctuation normalisation",
            "interval_unit": "fixture document, percentile bootstrap; the ten examples within each language repeat the same paragraph with different final numerals, so intervals do not establish general HTML accuracy",
            "groups": groups,
        },
    }
    write_atomic(args.raw, rows)
    write_atomic(args.output, result)
    print(json.dumps(groups["all"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
