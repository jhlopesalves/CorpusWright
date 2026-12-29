"""Check the frozen scheduling and exact resumption without opening new texts."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import sealed_journal as journal
import verify_frozen_test as runner
import revise_keyness_tests as original
from run_sealed_shard import shard


class MockDriver:
    def __init__(self):
        self.calls = 0

    def command(self, name, query, plantSeed, ratio):
        self.calls += 1
        a, b = query["a"]["ids"], query["b"]["ids"]
        n = 4 + plantSeed % 3
        return {"a_texts": len(a), "b_texts": len(b), "tested": 1000,
                "planted": [100, 0, 0], "one_side_eligible": 0,
                "interval_available": 1000, "methods": [
                    {"false": 0, "marked": n, "one_side": 0, "recovered": [n, 0, 0],
                     "before_direction_filter": n, "wrong_direction": [0, 0, 0],
                     "equal_direction": [0, 0, 0]}
                    for _ in range(5)]}


SOURCE = {"corpus": "generated", "language": "en", "sha256": "generated"}
GROUPS = [{"documentIds": list(range(45))}]


class SealedJournal(unittest.TestCase):
    def test_exact_parity_and_resumption(self):
        with tempfile.TemporaryDirectory() as first, tempfile.TemporaryDirectory() as second:
            with patch.object(original, "ROOT", Path(first)), patch.object(journal, "ROOT", Path(second)), contextlib.redirect_stdout(io.StringIO()):
                for unequal in (False, True):
                    for ratio in (1.0, 4.0):
                        original.run_cell(MockDriver(), SOURCE, GROUPS, 20, unequal, ratio, 25, "fresh")
                        journal.run_sealed_cell(MockDriver(), SOURCE, GROUPS, 20, unequal, ratio, 25, "fresh")
                        stem = f"generated-{int(unequal)}-20-{ratio:g}"
                        folder = "null" if ratio == 1 else "planted"
                        old = json.loads((Path(first)/"raw/C-test-revision/fresh"/folder/(stem+".json")).read_text())
                        new = Path(second)/"raw/C-test-revision/fresh"/folder/stem
                        def sans_time(row):
                            return {key: value for key, value in row.items() if key != "seconds"}
                        self.assertEqual([sans_time(r) for r in old["rows"]], [sans_time(r) for r in journal.records(new)])
                        self.assertEqual(old["summary"], json.loads((new/"summary.json").read_text())["summary"])
                        # Resume after one committed ten-draw batch.
                        for part in sorted(new.glob("batch-*.json.gz"))[1:]:
                            part.unlink()
                        driver = MockDriver()
                        journal.run_sealed_cell(driver, SOURCE, GROUPS, 20, unequal, ratio, 25, "fresh")
                        self.assertEqual(driver.calls, 15)
                        self.assertEqual([sans_time(r) for r in old["rows"]], [sans_time(r) for r in journal.records(new)])
                        self.assertEqual(old["summary"], json.loads((new/"summary.json").read_text())["summary"])

    def test_expensive_remainder_preserves_old_batches(self):
        with tempfile.TemporaryDirectory() as first, tempfile.TemporaryDirectory() as second:
            with patch.object(journal, "ROOT", Path(first)), contextlib.redirect_stdout(io.StringIO()):
                journal.run_sealed_cell(MockDriver(), SOURCE, GROUPS, 20, True, 1.0, 25, "fresh")
                old = Path(first)/"raw/C-test-revision/fresh/null/generated-1-20-1"
                source = {**SOURCE, "corpus": "portuguese-wikipedia"}
                reference = list(journal.records(old))
                target = Path(second)/"raw/C-test-revision/fresh/null/portuguese-wikipedia-1-20-1"
                target.mkdir(parents=True)
                existing = sorted(old.glob("batch-*.json.gz"))[0]
                blob = existing.read_bytes()
                (target/existing.name).write_bytes(blob)
                with patch.object(journal, "ROOT", Path(second)):
                    driver = MockDriver()
                    journal.run_sealed_cell(driver, source, GROUPS, 20, True, 1.0, 25, "fresh")
                self.assertEqual(driver.calls, 15)
                self.assertEqual((target/existing.name).read_bytes(), blob)
                self.assertEqual(len(list(target.glob("batch-*.json.gz"))), 16)
                def sans_time(row):
                    return {key: value for key, value in row.items() if key != "seconds"}
                self.assertEqual([sans_time(row) for row in reference],
                                 [sans_time(row) for row in journal.records(target)])
                self.assertEqual(json.loads((old/"summary.json").read_text())["summary"],
                                 json.loads((target/"summary.json").read_text())["summary"])

    def test_shards_match_serial_exactly(self):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root)
            for unequal in (False, True):
                for ratio in (1.0, 4.0):
                    with patch.object(journal, "ROOT", base), contextlib.redirect_stdout(io.StringIO()):
                        journal.run_sealed_cell(MockDriver(), SOURCE, GROUPS, 20, unequal, ratio, 25, "fresh")
                        kind = "null" if ratio == 1 else "planted"
                        source = base/"raw/C-test-revision/fresh"/kind/f"generated-{int(unequal)}-20-{ratio:g}"
                        reference = list(journal.records(source))
                        folder = base/f"shards-{unequal}-{ratio}"
                        for start, stop in [(0, 7), (7, 13), (13, 25)]:
                            dest = folder/str(start)
                            driver = MockDriver()
                            shard(driver, SOURCE, GROUPS, 20, unequal, ratio, start, stop, dest)
                            self.assertEqual(driver.calls, stop-start)
                            shard(driver, SOURCE, GROUPS, 20, unequal, ratio, start, stop, dest)
                            self.assertEqual(driver.calls, stop-start)
                        rows = sorted((r for part in folder.iterdir() for r in journal.records(part)), key=lambda r:r["draw"])
                        def sans_time(row):
                            return {k:v for k,v in row.items() if k!="seconds"}
                        self.assertEqual([sans_time(r) for r in rows], [sans_time(r) for r in reference])
                        seed = original.PLAN["seed"] + 20 + 1000*unequal
                        self.assertEqual(original.summarise(rows, seed, ratio),
                                         original.summarise(reference, seed, ratio))

    def test_one_power_extension_and_exact_saved_batches(self):
        choice = {"power_draws": 300, "maximum_power_draws": 1000, "power_floor": 0.05}
        with tempfile.TemporaryDirectory() as root:
            with patch.object(runner, "ROOT", Path(root)), patch.object(journal, "ROOT", Path(root)), contextlib.redirect_stdout(io.StringIO()):
                driver = MockDriver()
                runner.run_power(journal.run_sealed_cell, driver, SOURCE, GROUPS, 20, True, choice, "fresh")
                self.assertEqual(driver.calls, 1000)
                path, extension = runner.power_path("fresh", "generated", 20, True)
                decision = json.loads(extension.read_text())
                self.assertEqual(decision["initial_draws"], 300)
                self.assertEqual(decision["extended_draws"], 1000)
                self.assertLessEqual(decision["lower"], 0.05)
                self.assertGreaterEqual(decision["upper"], 0.05)
                self.assertEqual(len(list(journal.records(path.parent))), 1000)
                def checksums():
                    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                            for p in path.parent.glob("batch-*.json.gz")}
                before = checksums()
                runner.run_power(journal.run_sealed_cell, driver, SOURCE, GROUPS, 20, True, choice, "fresh")
                self.assertEqual(driver.calls, 1000)
                self.assertEqual(checksums(), before)


if __name__ == "__main__":
    unittest.main()
