"""Replay safety and source integrity, without public or reserved data access."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from material import annotation_file, k9_source, atomic_json, fetch


class ReplaySafeguards(unittest.TestCase):
    def test_unexpected_current_mark_fails_with_or_without_optimisation(self):
        script='''from recheck_parts_marking import check_current_response
for response in ({"rows":[{"isKey":True}],"testAvailable":False},{"rows":[],"testAvailable":True}):
    try: check_current_response(response,"test draw")
    except ValueError: continue
    raise RuntimeError("unexpected response accepted")
'''
        for flags in ([],["-O"]):
            subprocess.run([sys.executable,*flags,"-c",script],cwd=Path(__file__).parent,check=True)

    def test_existing_decompressed_file_is_not_trusted(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            compressed=root/"layer.json.gz"
            compressed.write_bytes(gzip.compress(b'{"correct":true}'))
            pin={"local_path":str(compressed),"sha256":hashlib.sha256(compressed.read_bytes()).hexdigest(),"bytes":compressed.stat().st_size}
            target=root/"layer.json";target.write_bytes(b"stale")
            self.assertEqual(annotation_file(pin,target).read_bytes(),b'{"correct":true}')
            compressed.write_bytes(b"damaged")
            with self.assertRaises(ValueError):annotation_file(pin,target)
            self.assertEqual(target.read_bytes(),b'{"correct":true}')

    def test_pinned_k9_overrides_cannot_replace_historical_hash(self):
        original=k9_source("machado")
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);candidate={"file":"layer.json.gz","bytes":1,"sha256":"wrong"}
            (root/"candidate-catalogue.json").write_text(json.dumps({"corpora":[{"id":"machado","analysis":{"annotation":candidate}}]}))
            with patch.dict(os.environ,{"CORPUSWRIGHT_BENCHMARK_ANNOTATION_ROOT":d}):
                with self.assertRaises(ValueError):k9_source("machado")
                candidate.update(bytes=original["bytes"],sha256=original["sha256"])
                (root/"candidate-catalogue.json").write_text(json.dumps({"corpora":[{"id":"machado","analysis":{"annotation":candidate}}]}))
                self.assertEqual(k9_source("machado")["local_path"],str(root/"layer.json.gz"))
                with self.assertRaises(ValueError):fetch(k9_source("machado"))

    def test_atomic_output_does_not_leave_temporary_files(self):
        with tempfile.TemporaryDirectory() as d:
            output=Path(d)/"output.json"
            atomic_json(output,{"hello":"world"})
            self.assertEqual(json.loads(output.read_text()),{"hello":"world"})
            self.assertEqual(list(Path(d).iterdir()),[output])

if __name__=="__main__":unittest.main()
