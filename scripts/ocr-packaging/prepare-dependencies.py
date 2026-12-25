"""Build pinned offline OCR dependencies for the native runner."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess

REVISION = "93b43bed9b476f9a4d0b49137cb3f419073f2dfe"
TRIPLETS = frozenset(("x64-linux", "x64-osx", "arm64-osx", "x64-windows-static", "x64-windows-static-md"))


def run(command: list[str | Path], cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    subprocess.run([str(s) for s in command], cwd=cwd, env=env, check=True)


def codec_free_ports(root: Path) -> Path:
    """Derive the two release ports from the pinned sources without codecs."""
    ports = root / "ocr-release-ports"
    ports.mkdir()
    for name in ("leptonica", "tesseract"):
        shutil.copytree(root / "ports" / name, ports / name)
    lept = ports / "leptonica"
    manifest = lept / "vcpkg.json"
    config = json.loads(manifest.read_text(encoding="utf-8"))
    config["dependencies"] = [
        dep for dep in config["dependencies"]
        if isinstance(dep, dict) and dep.get("host") is True
    ]
    config["default-features"] = []
    config.pop("features")
    manifest.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    port = lept / "portfile.cmake"
    source = port.read_text(encoding="utf-8")
    start = source.index("vcpkg_check_features(")
    end = source.index("vcpkg_cmake_configure(", start)
    source = source[:start] + source[end:]
    flags = "\n".join(
        f"        -DENABLE_{codec}=OFF"
        for codec in ("ZLIB", "PNG", "GIF", "JPEG", "TIFF", "WEBP", "OPENJPEG")
    )
    source = source.replace("        ${FEATURE_OPTIONS}", flags)
    source = "\n".join(
        line for line in source.splitlines()
        if "CMAKE_REQUIRE_FIND_PACKAGE_" not in line
        and "MAYBE_UNUSED_VARIABLES" not in line
    ) + "\n"
    port.write_text(source, encoding="utf-8")
    tess = ports / "tesseract" / "portfile.cmake"
    source = tess.read_text(encoding="utf-8")
    source = source.replace("-DLEPT_TIFF_RESULT=ON",
                            "-DLEPT_TIFF_RESULT=1\n        -DDISABLE_TIFF=ON\n        -DDISABLE_ARCHIVE=ON\n        -DDISABLE_CURL=ON")
    tess.write_text(source, encoding="utf-8")
    return ports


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
    ports = codec_free_ports(root)
    for triplet in dict.fromkeys(triplets):
        run([binary, "install", f"tesseract[core]:{triplet}",
             f"--overlay-triplets={overlay}", f"--overlay-ports={ports}", "--clean-after-build", "--no-print-usage"], root, env)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("triplets", nargs="+")
    args = parser.parse_args()
    prepare(args.root.resolve(), args.triplets)
