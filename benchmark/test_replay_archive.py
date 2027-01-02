"""Check current summaries against the complete archived research records."""
import hashlib
import json
from pathlib import Path
import unittest
import zipfile

from compact_replays import compact

ROOT = Path(__file__).parent / "results" / "final"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class ReplayArchive(unittest.TestCase):
    def test_archived_measurements_and_summary_values(self):
        manifest = json.loads((ROOT / "replay-archive.json").read_bytes())
        archive = manifest["archive"]
        path = ROOT / archive["file"]
        self.assertEqual(path.stat().st_size, archive["bytes"])
        self.assertEqual(sha256(path.read_bytes()), archive["sha256"])
        summaries = {entry["name"]: entry for entry in manifest["summary_files"]}
        with zipfile.ZipFile(path) as z:
            self.assertIsNone(z.testzip())
            for original in manifest["original_files"]:
                name = original["name"]
                full, summary = z.read(name), (ROOT / name).read_bytes()
                self.assertEqual(len(full), original["bytes"])
                self.assertEqual(sha256(full), original["sha256"])
                self.assertEqual(len(summary), summaries[name]["bytes"])
                self.assertEqual(sha256(summary), summaries[name]["sha256"])
                self.assertEqual(json.loads(summary), compact(name, json.loads(full)))

    def test_source_archive_patch_chain(self):
        archive = json.loads((ROOT / "replay-archive.json").read_bytes())["source_archive"]
        path = ROOT / archive["file"]
        self.assertEqual(path.stat().st_size, archive["bytes"])
        self.assertEqual(sha256(path.read_bytes()), archive["sha256"])
        with zipfile.ZipFile(path) as z:
            self.assertIsNone(z.testzip())
            manifest = json.loads(z.read(archive["manifest"]))
            previous = manifest["base_commit"]
            self.assertEqual(previous, archive["base_commit"])
            for entry in manifest["sources"]:
                self.assertEqual(entry["parent_snapshot"], previous)
                patch = z.read(entry["patch"])
                self.assertEqual(len(patch), entry["patch_bytes"])
                self.assertEqual(sha256(patch), entry["patch_sha256"])
                previous = entry["recorded_commit"]
            recorded = {manifest["base_commit"], *(entry["recorded_commit"] for entry in manifest["sources"])}
            def revisions(value):
                if isinstance(value, dict):
                    for key, item in value.items():
                        if key in {"core_revision", "repository_head", "tokeniser_source_commit", "source_commit", "core"}:
                            yield item
                        yield from revisions(item)
                elif isinstance(value, list):
                    for item in value:
                        yield from revisions(item)
            for name in ("M2-attracted.json", "M2-attracted-ranked.json", "M2-attracted-exact-share.json",
                         "K9-marking-recheck.json", "K9-marking-audit.json", "replay-archive.json"):
                self.assertTrue(set(revisions(json.loads((ROOT / name).read_bytes()))) <= recorded)
            website = ROOT.parents[2] / "website" / "values.json"
            self.assertTrue(set(revisions(json.loads(website.read_bytes()))) <= recorded)
