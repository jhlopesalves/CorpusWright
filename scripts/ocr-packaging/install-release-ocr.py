"""Install a verified standalone OCR payload in the Tauri release layout."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil


TARGETS = {
    "x86_64-unknown-linux-gnu": "x64-linux",
    "x86_64-pc-windows-msvc": "x64-windows-static",
    "x86_64-apple-darwin": "x64-osx",
    "aarch64-apple-darwin": "arm64-osx",
}
LANGUAGES = ("eng", "por", "fra")


def verify(path: Path, record: dict[str, int | str]) -> None:
    """Check the staged bytes against the audit before copying them."""
    if path.stat().st_size != record["bytes"]:
        raise ValueError(f"Unexpected byte count: {path}")
    if hashlib.sha256(path.read_bytes()).hexdigest() != record["sha256"]:
        raise ValueError(f"Unexpected SHA-256: {path}")


def install(payload: Path, tauri: Path, target: str) -> None:
    """Copy only the audited executable, three models and licence notices."""
    audit = json.loads((payload / "sidecar-audit.json").read_text(encoding="utf-8"))
    if audit["triplet"] != TARGETS[target]:
        raise ValueError("OCR payload and Tauri target do not match")
    binary = payload / audit["binary"]["file"]
    verify(binary, audit["binary"])
    suffix = ".exe" if target == "x86_64-pc-windows-msvc" else ""
    binary_destination = tauri / "binaries" / f"ocr-tesseract-{target}{suffix}"
    binary_destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(binary, binary_destination)
    verify(binary_destination, audit["binary"])

    resources = tauri / "resources" / "ocr"
    models = resources / "tessdata"
    models.mkdir(parents=True, exist_ok=True)
    model_names = {f"{language}.traineddata" for language in LANGUAGES}
    if set(audit["models"]) != model_names | {"LICENSE"}:
        raise ValueError("Unexpected OCR model manifest")
    for name in sorted(model_names):
        source = payload / "tessdata" / name
        verify(source, audit["models"][name])
        shutil.copy2(source, models / name)
        verify(models / name, audit["models"][name])

    licences = resources / "tesseract-notices"
    licences.mkdir(parents=True, exist_ok=True)
    source_notices = payload / "notices"
    for record in audit["packageLicences"]:
        source = source_notices / record["file"]
        verify(source, record)
        shutil.copy2(source, licences / source.name)
    source = source_notices / "tessdata-fast.txt"
    verify(source, audit["models"]["LICENSE"])
    shutil.copy2(source, licences / source.name)
    shutil.copy2(source_notices / "README.txt", licences / "README.txt")
    if target == "x86_64-unknown-linux-gnu":
        source = Path(__file__).resolve().parent
        for name in ("gcc-copying3.txt", "gcc-copying-runtime.txt"):
            shutil.copy2(source / name, licences / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--payload", required=True, type=Path)
    parser.add_argument("--tauri", required=True, type=Path)
    parser.add_argument("--target", required=True, choices=sorted(TARGETS))
    arguments = parser.parse_args()
    install(arguments.payload.resolve(), arguments.tauri.resolve(), arguments.target)
