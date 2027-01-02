"""Keep the replay summaries readable; keep the original measurements in a separate archive."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
from typing import Any

FILES = ("M2-attracted-ranked.json", "M2-attracted-exact-share.json",
         "K9-marking-recheck.json", "K9-marking-audit.json", "K7-convergence-diagnostic.json")

def compact(name: str, data: dict[str, Any]) -> dict[str, Any]:
    if name.startswith("M2-attracted-"):
        for corpus in data["result"]["corpora"].values():
            for query in corpus["queries"]:
                for comparison in query["chance"].values():
                    # The full ordered draws are retained in the original archive.
                    comparison.pop("draw_rates", None)
    return data

def encode(value: Any, level: int = 0) -> str:
    """One observation per line; scalar fields and nesting stay visible."""
    prefix = "  " * level
    if isinstance(value, dict):
        if not value:
            return "{}"
        return "{\n" + ",\n".join(
            "  " * (level + 1) + json.dumps(k, ensure_ascii=False) + ": " + encode(v, level + 1)
            for k, v in value.items()
        ) + "\n" + prefix + "}"
    if isinstance(value, list):
        if not value:
            return "[]"
        return "[\n" + ",\n".join(
            "  " * (level + 1) + json.dumps(v, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            for v in value
        ) + "\n" + prefix + "]"
    return json.dumps(value, ensure_ascii=False, allow_nan=False)

def write_summary(source: Path, output: Path) -> None:
    data = compact(source.name, json.loads(source.read_bytes()))
    rendered = encode(data) + "\n"
    if json.loads(rendered) != data:
        raise ValueError(f"Compaction changed a retained value: {source.name}")
    output.write_text(rendered, encoding="utf-8")

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        raise ValueError("Source and output must differ")
    args.output.mkdir(parents=True, exist_ok=True)
    for name in FILES:
        write_summary(args.source / name, args.output / name)

if __name__ == "__main__":
    main()
