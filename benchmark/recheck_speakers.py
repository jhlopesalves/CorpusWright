"""Repeat T4 speaker proposals with enough turns, separating ordinary headings.

The fixtures use the same repeated speech and prose openings as T4. A proposal
is not a removal decision; no label is accepted or excluded by this experiment.
Run with either native or portable benchmark driver.
"""
import argparse
import hashlib
import json
from pathlib import Path

from driver import Driver, ROOT
from run import metadata, write_atomic

SPEECH = [
    "ALICE: We prepared several texts.",
    "BOB: The collection is ready.",
    "ALICE: Let us begin.",
    "BOB: Fine.",
]
HEADINGS = [
    "Background: The study has several stages.",
    "Results: We note a difference.",
    "Background: The references are complete.",
    "Results: Further comparison is necessary.",
]
TURN_COUNTS = (4, 6, 8, 12)
FILES_PER_KIND = 15
LAYOUTS = {"one_turn_per_line": "\n", "blank_lines_between_turns": "\n\n"}


def read_minimum():
    import re

    rule = ROOT.parent / "crates/corpuswright-core/src/text/speaker_labels.rs"
    match = re.search(r"const MINIMUM_TURNS: usize = (\d+);", rule.read_text())
    if match is None:
        raise ValueError("Speaker turn minimum needs review")
    return int(match[1])


def fixture(lines, turns, separator):
    return separator.join(lines[i % len(lines)] for i in range(turns))


def count_proposals(rows, kind, expected):
    proposed = 0
    for row in rows:
        path = row["path"]
        if not path.startswith(kind + "/"):
            continue
        for item in row["labels"]:
            name = item["label"]["name"]
            if name not in expected:
                raise AssertionError(f"Unexpected proposal in {kind}: {name}")
            proposed += item["count"]
    return proposed


def measure(driver, turns, layout):
    separator = LAYOUTS[layout]
    driver.call("reset", language="en")
    for index in range(FILES_PER_KIND):
        driver.call("text", path=f"speech/{index:02}.txt", text=fixture(SPEECH, turns, separator))
        driver.call("text", path=f"prose/{index:02}.txt", text=fixture(HEADINGS, turns, separator))
    proposals = driver.call("command", name="find_speaker_labels", args={})
    correct = count_proposals(proposals, "speech", {"ALICE", "BOB"})
    ordinary = count_proposals(proposals, "prose", {"Background", "Results"})
    return {
        "layout": layout,
        "turns_per_text": turns,
        "speaker_labels": {
            "texts": FILES_PER_KIND,
            "present": turns * FILES_PER_KIND,
            "proposed": correct,
            "not_proposed": turns * FILES_PER_KIND - correct,
        },
        "ordinary_headings": {
            "texts": FILES_PER_KIND,
            "present": turns * FILES_PER_KIND,
            "proposed_as_speaker_labels": ordinary,
            "not_proposed": turns * FILES_PER_KIND - ordinary,
        },
        "raw_proposals": proposals,
    }


def repeated_passage_reference():
    """Retain the independently measured repeated-passage proposal fixture."""
    path = ROOT / "results/final/T4.json"
    old = json.loads(path.read_text())["result"]["artefacts"]
    return {
        "source": str(path.relative_to(ROOT.parent)),
        "source_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "planted_artefact_lines": old["true"],
        "planted_artefact_lines_proposed": old["found_correct"],
        "ordinary_lines_proposed": old["false_positive"],
        "planted_artefact_lines_not_proposed": old["missed"],
        "candidate_groups": old["candidates"],
        "note": "Frozen prior T4 result. Candidate passages are proposals for human review, not automatically removed text.",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", required=True, type=Path)
    parser.add_argument("--raw", type=Path, default=ROOT / "raw/T4-speaker-recheck.json")
    parser.add_argument("--output", type=Path, default=ROOT / "results/part-c/T4-speaker-recheck.json")
    args = parser.parse_args()
    with Driver(args.executable.resolve()) as driver:
        rows = [measure(driver, turns, layout) for layout in LAYOUTS for turns in TURN_COUNTS]
    result = {
        **metadata("T4 speaker proposal recheck"),
        "result": {
            "minimum_turns": read_minimum(),
            "fixture": "Three alternating ALICE:/BOB: speech or Background:/Results: heading pairs at the six-turn boundary, repeated to the other tested sizes.",
            "cells": [{k: v for k, v in row.items() if k != "raw_proposals"} for row in rows],
            "repeated_passage_proposals": repeated_passage_reference(),
            "note": "Each row uses invented openings repeated in fifteen files. Counts describe proposals on these fixtures, not a population estimate, automatic removal or post-review error.",
            "driver_sha256": hashlib.sha256(args.executable.read_bytes()).hexdigest(),
        },
    }
    write_atomic(args.raw, rows)
    write_atomic(args.output, result)
    print(json.dumps(result["result"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
