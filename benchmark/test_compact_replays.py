"""The compact representation removes only archived chance draws."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from compact_replays import compact, encode, write_summary

class CompactReplay(unittest.TestCase):
    def test_collocate_summary_keeps_all_other_values(self):
        original = {"result": {"corpora": {"case": {"queries": [
            {"query": "word", "occurrences": 3, "stability": {"g2": {"median": 0.5}},
             "chance": {"within": {"draws": 2, "mean_share": 0.25, "draw_rates": [0, 0.5]}}}
        ]}}}}
        expected = copy.deepcopy(original)
        del expected["result"]["corpora"]["case"]["queries"][0]["chance"]["within"]["draw_rates"]
        self.assertEqual(compact("M2-attracted-ranked.json", copy.deepcopy(original)), expected)
        self.assertEqual(json.loads(encode(expected)), expected)
        self.assertEqual(original["result"]["corpora"]["case"]["queries"][0]["chance"]["within"]["draw_rates"], [0, 0.5])

    def test_non_collocate_record_preserved(self):
        value = {"result": {"corpus": {"cells": [{"count": 1, "coverage": None}]}}}
        self.assertEqual(compact("K9-marking-audit.json", copy.deepcopy(value)), value)
        self.assertEqual(json.loads(encode(value)), value)

    def test_roundtrip_file(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "K9-marking-recheck.json"
            output = Path(folder) / "summary.json"
            source.write_text('{"result":{"value":0.000001,"name":"ação"}}')
            write_summary(source, output)
            self.assertEqual(json.loads(source.read_text()), json.loads(output.read_text()))
