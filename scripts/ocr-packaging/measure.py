"""Measure two supplied OCR pages using the same normalisation as score.py."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

from PIL import Image

WORD = re.compile(r"[^\W_]+(?:[-'’][^\W_]+)*")
ACCENT = re.compile(r"[^\x00-\x7f]")
PUNCTUATION = str.maketrans({"’": "'", "‘": "'", "“": '"', "”": '"', "—": "-", "–": "-", "\f": " "})


def normalise(value: str) -> str:
    return " ".join(value.translate(PUNCTUATION).split())


def edit_distance(left: str, right: str) -> int:
    """Character Levenshtein distance with one row of storage."""
    if len(left) < len(right):
        left, right = right, left
    row = list(range(len(right) + 1))
    for n, character in enumerate(left, 1):
        next_row = [n]
        for column, candidate in enumerate(right, 1):
            next_row.append(min(
                next_row[-1] + 1,
                row[column] + 1,
                row[column - 1] + (character != candidate),
            ))
        row = next_row
    return row[-1]


def score(reference: str, observed: str) -> dict[str, int | float]:
    expected, actual = normalise(reference), normalise(observed)
    reference_words = Counter(WORD.findall(expected.lower()))
    observed_words = Counter(WORD.findall(actual.lower()))
    accented = Counter({word: count for word, count in reference_words.items() if ACCENT.search(word)})
    correct = sum((reference_words & observed_words).values())
    correct_accented = sum((accented & observed_words).values())
    total = sum(reference_words.values())
    total_accented = sum(accented.values())
    return {
        "character_error_rate": edit_distance(expected, actual) / len(expected),
        "reference_words": total,
        "observed_words": sum(observed_words.values()),
        "words_right": correct,
        "word_accuracy": correct / total,
        "accented_words": total_accented,
        "accented_words_right": correct_accented,
        "accented_word_accuracy": correct_accented / total_accented,
    }


def verify(path: Path, digest: str) -> None:
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Fixture checksum differs: {path.name}")


def measure(executable: Path, data: Path, fixtures: Path, output: Path) -> list[dict]:
    """Run each explicit packaging probe from the extracted application."""
    manifest = json.loads((fixtures / "pages.json").read_text(encoding="utf-8"))
    output.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    for key in ("TESSDATA_PREFIX", "LD_LIBRARY_PATH", "LD_PRELOAD", "DYLD_LIBRARY_PATH", "DYLD_FALLBACK_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES"):
        env.pop(key, None)
    env["OMP_THREAD_LIMIT"] = "1"
    # Use system paths only. The sidecar must be adjacent to the application,
    # and the passed traineddata folder must be part of the extracted bundle.
    if os.name == "nt":
        system_root = Path(env.get("SystemRoot", "C:/Windows"))
        env["PATH"] = os.pathsep.join(map(str, (system_root / "System32", system_root)))
    else:
        env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
    results = []
    for page in manifest["pages"]:
        image, reference = fixtures / page["image"], fixtures / page["reference"]
        verify(image, page["image_sha256"])
        verify(reference, page["reference_sha256"])
        pnm = output / (page["name"] + ".pgm")
        with Image.open(image) as pixels:
            if pixels.mode != "L" or pixels.size != (page["width"], page["height"]):
                raise ValueError("Unexpected fixture pixel format or dimensions")
            pnm.write_bytes(
                f"P5\n{pixels.width} {pixels.height}\n255\n".encode("ascii")
                + pixels.tobytes()
            )
        recognised = output / (page["name"] + ".txt")
        start = time.perf_counter()
        completed = subprocess.run(
            [str(executable), "--ocr-accents-probe", str(data), page["language"], str(pnm), str(recognised)],
            cwd=output, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180,
            check=False,
        )
        elapsed = time.perf_counter() - start
        if completed.returncode or not recognised.is_file():
            errors = (recognised.with_suffix(".error.txt"), Path(str(recognised) + ".error.txt"))
            detail = next((error.read_text(encoding="utf-8") for error in errors if error.exists()), completed.stderr.decode(errors="replace"))
            raise RuntimeError(f"{page['name']}: packaged process exited {completed.returncode}: {detail}")
        observed = recognised.read_bytes().replace(b"\r\n", b"\n")
        digest = hashlib.sha256(observed).hexdigest()
        if digest != page["expected_output_sha256"]:
            raise ValueError(f"{page['name']}: OCR output SHA-256 {digest} differs from previous trial")
        result = {
            "output_sha256": digest,
            "pnm_sha256": hashlib.sha256(pnm.read_bytes()).hexdigest(),
            "page": page["name"],
            "condition": page["condition"],
            "seconds": elapsed,
            **score(reference.read_text(encoding="utf-8"), recognised.read_text(encoding="utf-8")),
        }
        if not result["accented_words_right"]:
            raise RuntimeError(f"{page['name']}: no accented words recognised")
        pnm.unlink()
        results.append(result)
        print(json.dumps(result, ensure_ascii=False), flush=True)
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--tessdata", type=Path, required=True)
    parser.add_argument("--fixtures", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    results = measure(args.executable.resolve(), args.tessdata.resolve(), args.fixtures.resolve(), args.output.resolve())
    (args.output / "page-measurements.json").write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
