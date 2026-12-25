"""Build pinned offline OCR dependencies for the native runner."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import subprocess

REVISION = "93b43bed9b476f9a4d0b49137cb3f419073f2dfe"
TRIPLETS = frozenset(("x64-linux", "x64-osx", "arm64-osx", "x64-windows-static", "x64-windows-static-md"))


def run(command: list[str | Path], cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    subprocess.run([str(s) for s in command], cwd=cwd, env=env, check=True)


def prepare(root: Path, triplets: list[str]) -> None:
    if any(t not in TRIPLETS for t in triplets):
        raise ValueError("Unknown native OCR triplet")
    root.mkdir(parents=True, exist_ok=False)
    run(["git", "init", root])
    run(["git", "remote", "add", "origin", "https://github.com/microsoft/vcpkg.git"], root)
    run(["git", "fetch", "--depth", "1", "origin", REVISION], root)
    run(["git", "checkout", "--detach", "FETCH_HEAD"], root)
    actual = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    if actual != REVISION:
        raise ValueError("vcpkg checkout is not the pinned commit")
    env = dict(os.environ, VCPKG_DISABLE_METRICS="1", VCPKG_MAX_CONCURRENCY="2")
    if os.name == "nt":
        run(["cmd.exe", "/d", "/c", "bootstrap-vcpkg.bat", "-disableMetrics"], root, env)
        binary = root / "vcpkg.exe"
    else:
        run(["bash", "./bootstrap-vcpkg.sh", "-disableMetrics"], root, env)
        binary = root / "vcpkg"
    overlay = root / "ocr-release-triplets"
    overlay.mkdir()
    for triplet in dict.fromkeys(triplets):
        choices = [root / "triplets" / f"{triplet}.cmake", root / "triplets/community" / f"{triplet}.cmake"]
        original = next((path for path in choices if path.is_file()), None)
        if original is None:
            raise ValueError(f"Pinned triplet is missing: {triplet}")
        settings = "\nset(VCPKG_BUILD_TYPE release)\n"
        if triplet == "x64-osx":
            # Tesseract 5.5.6 uses libc++ filesystem APIs from 10.15.
            settings += "set(VCPKG_OSX_DEPLOYMENT_TARGET 10.15)\n"
        elif triplet == "arm64-osx":
            settings += "set(VCPKG_OSX_DEPLOYMENT_TARGET 11.0)\n"
        (overlay / f"{triplet}.cmake").write_text(
            original.read_text(encoding="utf-8") + settings, encoding="utf-8"
        )
    for triplet in dict.fromkeys(triplets):
        run([binary, "install", f"tesseract[core]:{triplet}",
             f"--overlay-triplets={overlay}", "--clean-after-build", "--no-print-usage"], root, env)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("triplets", nargs="+")
    args = parser.parse_args()
    prepare(args.root.resolve(), args.triplets)
