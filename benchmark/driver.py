"""Persistent command driver. Reference calculations run in a different process."""
import json
import os
from pathlib import Path
import subprocess
from typing import Any

ROOT = Path(__file__).resolve().parent
CONFIG = json.loads((ROOT / "cleaning.json").read_text())


class Driver:
    def __init__(self, executable: Path):
        self.process = subprocess.Popen(
            [str(executable)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            text=True, encoding="utf-8", bufsize=1,
        )

    def __enter__(self):
        return self

    def __exit__(self, *_):
        assert self.process.stdin is not None
        self.process.stdin.close()
        if self.process.wait(timeout=30):
            raise RuntimeError("Benchmark driver failed")

    def call(self, op: str, **kwargs: Any) -> Any:
        assert self.process.stdin is not None and self.process.stdout is not None
        self.process.stdin.write(json.dumps({"op":op, **kwargs}, ensure_ascii=False) + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError("The benchmark core stopped")
        response = json.loads(line)
        if "error" in response:
            raise RuntimeError(response["error"])
        return response["value"]

    def command(self, name, **kwargs):
        return self.call("command",name=name,args={"corpusVersion":1,"cleaningConfig":CONFIG,**kwargs})

    def build(self, signature="synthetic"):
        return self.call("command", name="build_analysis_corpus_command", args={
            "request":{"indices":None,"corpusVersion":1,"buildSignature":signature,
                       "cleaningConfig":CONFIG}})
    
    def load(self, source, path):
        self.call("reset",language=source["language"])
        self.call("package",path=str(path),sha256=source["sha256"])
        return self.build(source["sha256"])


def selection(ids=None):
    return {"allDocuments":ids is None,"ids":[] if ids is None else list(ids),"excludedIds":[]}


def keyness(driver, a, b, language):
    return driver.command("query_keyness_command",query={
        "a":selection(a), "b":selection(b), "tokenClass":"alphabetic", "language":language,
    })
