#!/usr/bin/env python3
"""Stage and audit an offline Tesseract sidecar from a pinned vcpkg installation."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import ntpath
from pathlib import Path
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.request

VCPKG_REVISION = "93b43bed9b476f9a4d0b49137cb3f419073f2dfe"
TESSERACT_VERSION = "5.5.6"
LEPTONICA_VERSION = "1.87.0"
MODEL_REVISION = "87416418657359cb625c412a48b6e1d6d41c29bd"
MODEL_BASE = f"https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/{MODEL_REVISION}"
# Source: tesseract-ocr/tessdata_fast, Apache-2.0, pinned at MODEL_REVISION.
MODEL_FILES = {
    "eng.traineddata": (4113088, "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"),
    "por.traineddata": (1982756, "c4932b937207a9514b7514d518b931a99938c02a28a5a5a553f8599ed58b7deb"),
    "fra.traineddata": (1130365, "ced037562e8c80c13122dece28dd477d399af80911a28791a66a63ac1e3445ca"),
    "LICENSE": (11358, "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"),
}
TRIPLETS = {"x64-linux", "x64-osx", "arm64-osx", "x64-windows-static"}


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def validated_model(data: bytes, name: str) -> bytes:
    size, digest = MODEL_FILES[name]
    if len(data) != size or sha256(data) != digest:
        raise ValueError(f"{name}: expected {size} bytes and SHA-256 {digest}")
    return data


def fetch_model(name: str, cache: Path | None = None) -> bytes:
    if cache is not None:
        staged = (cache / "notices" / "tessdata-fast.txt" if name == "LICENSE"
                  else cache / "tessdata" / name)
        for source in (cache / name, staged):
            if source.is_file():
                return validated_model(source.read_bytes(), name)
    urls = (
        (f"{MODEL_BASE}/{name}", "application/octet-stream"),
        (f"https://api.github.com/repos/tesseract-ocr/tessdata_fast/contents/{name}?ref={MODEL_REVISION}",
         "application/vnd.github.raw+json"),
    )
    for attempt in range(6):
        url, accept = urls[attempt % len(urls)]
        request = urllib.request.Request(
            url, headers={"User-Agent": "CorpusWright-ocr-build", "Accept": accept}
        )
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return validated_model(response.read(), name)
        except urllib.error.HTTPError as error:
            if error.code not in (408, 429, 500, 502, 503, 504) or attempt == 5:
                raise
        except (urllib.error.URLError, TimeoutError):
            if attempt == 5:
                raise
        print(f"{name}: retrying transient download failure ({attempt + 1}/5)", flush=True)
        time.sleep(min(2 ** attempt, 16))
    raise AssertionError("Unreachable download retry state")


def stage_models(output: Path, cache: Path | None = None) -> dict[str, dict[str, int | str]]:
    tessdata = output / "tessdata"
    notices = output / "notices"
    tessdata.mkdir(parents=True, exist_ok=True)
    notices.mkdir(parents=True, exist_ok=True)
    for name in MODEL_FILES:
        destination = (
            notices / "tessdata-fast.txt" if name == "LICENSE" else tessdata / name
        )
        if destination.exists():
            validated_model(destination.read_bytes(), name)
        else:
            destination.write_bytes(fetch_model(name, cache))
    return {
        name: {"bytes": size, "sha256": digest}
        for name, (size, digest) in MODEL_FILES.items()
    }


def checked(command: list[str | Path], *, env: dict[str, str] | None = None) -> str:
    result = subprocess.run(
        [str(arg) for arg in command], capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=60, env=env, check=False,
    )
    if result.returncode:
        raise RuntimeError(f"{command[0]} returned {result.returncode}: {result.stderr}")
    return result.stdout.strip()


def installed_packages(installed: Path, triplet: str) -> dict[str, str]:
    status_path = installed / "vcpkg" / "status"
    if not status_path.is_file():
        raise ValueError(f"Missing vcpkg status: {status_path}")
    result: dict[str, str] = {}
    for paragraph in status_path.read_text(encoding="utf-8").split("\n\n"):
        fields = {
            line.split(": ", 1)[0]: line.split(": ", 1)[1]
            for line in paragraph.splitlines() if ": " in line and not line.startswith(" ")
        }
        if fields.get("Architecture") != triplet:
            continue
        if fields.get("Status") != "install ok installed" or fields.get("Feature"):
            continue
        if fields.get("Package"):
            result[fields["Package"]] = fields.get("Version", "")
    for package, required in (
        ("tesseract", TESSERACT_VERSION), ("leptonica", LEPTONICA_VERSION)
    ):
        if result.get(package, "").split("#", 1)[0] != required:
            raise ValueError(f"{package}: expected {required}, installed {result.get(package)}")
    if "curl" in result or "libarchive" in result:
        raise ValueError("Unexpected network/archive feature dependencies in offline build")
    third_party = set(result) - {"tesseract", "leptonica", "vcpkg-cmake",
                                 "vcpkg-cmake-config", "vcpkg-cmake-get-vars"}
    if third_party:
        raise ValueError(f"Unexpected dependencies in codec-free build: {sorted(third_party)}")
    return dict(sorted(result.items()))


def bundled_licences(
    installed: Path, triplet: str, output: Path, packages: dict[str, str]
) -> list[dict[str, int | str]]:
    notices = output / "notices"
    notices.mkdir(parents=True, exist_ok=True)
    result: list[dict[str, int | str]] = []
    for package, version in packages.items():
        source = installed / triplet / "share" / package / "copyright"
        if not source.is_file():
            raise ValueError(f"Missing installed copyright file: {source}")
        destination = notices / f"vcpkg-{package}.txt"
        data = source.read_bytes()
        destination.write_bytes(data)
        result.append({
            "package": package, "version": version,
            "file": destination.name, "bytes": len(data), "sha256": sha256(data),
        })
    notice = (
        "CorpusWright offline OCR licence notices\n"
        f"Source: https://github.com/microsoft/vcpkg/tree/{VCPKG_REVISION}\n"
        f"Tesseract: https://github.com/tesseract-ocr/tesseract/tree/{TESSERACT_VERSION}\n"
        f"Models: https://github.com/tesseract-ocr/tessdata_fast/tree/{MODEL_REVISION}\n"
        "Tesseract and the fast models are distributed under Apache-2.0.\n"
        "The following copyright notices reproduce the vcpkg package licence files.\n"
        f"Triplet: {triplet}\n"
        + "\n".join(f"{package}: {version}" for package, version in packages.items())
        + "\n"
    )
    (notices / "README.txt").write_text(notice, encoding="utf-8")
    return result


def find_dumpbin() -> Path:
    existing = shutil.which("dumpbin")
    if existing:
        return Path(existing)
    vswhere = (
        Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)"))
        / "Microsoft Visual Studio/Installer/vswhere.exe"
    )
    if not vswhere.is_file():
        raise FileNotFoundError("Visual Studio vswhere.exe is missing")
    location = checked([
        vswhere, "-latest", "-products", "*", "-requires",
        "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath",
    ])
    candidates = sorted(
        Path(location).glob("VC/Tools/MSVC/*/bin/Hostx64/x64/dumpbin.exe"),
        reverse=True,
    )
    if not candidates:
        raise FileNotFoundError("Cannot locate dumpbin.exe")
    return candidates[0]


# These are Windows inbox system libraries/API sets, not compiler redistributables.
WINDOWS_SYSTEM = {
    "kernel32.dll", "kernelbase.dll", "ntdll.dll", "advapi32.dll",
    "user32.dll", "gdi32.dll", "shell32.dll", "shlwapi.dll", "ole32.dll",
    "oleaut32.dll", "comdlg32.dll", "comctl32.dll", "ws2_32.dll",
    "bcrypt.dll", "crypt32.dll", "secur32.dll", "rpcrt4.dll", "version.dll",
    "psapi.dll", "userenv.dll", "imm32.dll", "winmm.dll", "dbghelp.dll",
    "ucrtbase.dll", "normaliz.dll", "iphlpapi.dll", "msvcrt.dll",
}
LINUX_SYSTEM = {
    "linux-vdso.so.1", "ld-linux-x86-64.so.2", "libc.so.6", "libm.so.6",
    "libpthread.so.0", "librt.so.1", "libdl.so.2", "libgcc_s.so.1",
    "libstdc++.so.6",
}


def audit_dependencies(
    binary: Path, triplet: str, max_glibc: str = "2.35"
) -> dict[str, str | list[str]]:
    extra: dict[str, str] = {}
    if triplet == "x64-windows-static":
        dumpbin = find_dumpbin()
        raw = checked([dumpbin, "/NOLOGO", "/DEPENDENTS", binary])
        dependencies = sorted(set(
            line.strip().lower() for line in raw.splitlines()
            if re.fullmatch(r"\s*[A-Za-z0-9_.-]+\.dll\s*", line, re.I)
        ))
        unexpected = [
            name for name in dependencies if name not in WINDOWS_SYSTEM
            and not name.startswith(("api-ms-win-", "ext-ms-win-"))
        ]
        architecture = checked([dumpbin, "/NOLOGO", "/HEADERS", binary])
        if not re.search(r"\b8664 machine \(x64\)", architecture, re.I):
            raise ValueError("Expected Windows x64 PE binary")
    elif triplet == "x64-linux":
        raw = checked(["ldd", binary])
        if "not found" in raw:
            raise ValueError(f"Missing Linux shared library:\n{raw}")
        dependencies = sorted({
            Path(line.strip().split(" => ", 1)[0].split()[0]).name
            for line in raw.splitlines() if line.strip() and ".so" in line
        })
        unexpected = sorted(set(dependencies) - LINUX_SYSTEM)
        architecture = checked(["file", binary])
        if "x86-64" not in architecture:
            raise ValueError(f"Expected Linux x86-64: {architecture}")
        # Ubuntu 22.04 (glibc 2.35) is the oldest supported release runner.
        version_info = checked(["readelf", "--version-info", binary])
        glibc_versions = sorted({
            tuple(map(int, text.split(".")))
            for text in re.findall(r"\bGLIBC_(\d+(?:\.\d+)+)\b", version_info)
        })
        if glibc_versions:
            minimum = glibc_versions[-1]
            extra["maxGLIBCRequirement"] = ".".join(map(str, minimum))
            extra["maxGLIBCAccepted"] = max_glibc
            if minimum > tuple(map(int, max_glibc.split("."))):
                raise ValueError(f"Requires GLIBC {minimum}, newer than permitted {max_glibc}")
        # libstdc++ is a Linux base runtime; observe the symbol floor too.
        glibcxx_versions = sorted({
            tuple(map(int, text.split(".")))
            for text in re.findall(r"\bGLIBCXX_(\d+(?:\.\d+)+)\b", version_info)
        })
        if glibcxx_versions:
            extra["maxGLIBCXXRequirement"] = ".".join(map(str, glibcxx_versions[-1]))
    else:
        raw = checked(["otool", "-L", binary])
        dependencies = sorted({
            line.strip().split(" (", 1)[0] for line in raw.splitlines()[1:] if line.strip()
        })
        unexpected = [
            name for name in dependencies
            if not name.startswith(("/usr/lib/", "/System/Library/Frameworks/"))
        ]
        architecture = checked(["lipo", "-archs", binary])
        expected = "x86_64" if triplet == "x64-osx" else "arm64"
        if architecture.strip() != expected:
            raise ValueError(f"Expected macOS {expected} only, got {architecture}")
        load_commands = checked(["otool", "-l", binary])
        minimum = re.search(r"\bminos\s+([0-9.]+)", load_commands)
        if minimum is None:
            minimum = re.search(r"\bLC_VERSION_MIN_MACOSX\b.*?\bversion\s+([0-9.]+)", load_commands, re.S)
        if minimum is None:
            raise ValueError("Could not find macOS deployment version in Mach-O load commands")
        extra["minimumMacOS"] = minimum.group(1)
    if not dependencies:
        raise ValueError("No dependencies parsed; audit did not inspect the binary")
    if unexpected:
        raise ValueError(f"Unexpected shared library dependencies: {unexpected}\n{raw}")
    return {"dependencies": dependencies, "audit": raw, "architecture": architecture, **extra}


def smoke_environment(environ: dict[str, str], *, windows: bool) -> dict[str, str]:
    # Windows environment keys are case-insensitive, unlike a copied dict.
    env = {name.upper(): value for name, value in environ.items()} if windows else dict(environ)
    # Do not inherit host TESSDATA_PREFIX or dynamic loader overrides.
    for name in (
        "TESSDATA_PREFIX", "LD_LIBRARY_PATH", "LD_PRELOAD", "DYLD_LIBRARY_PATH",
        "DYLD_FALLBACK_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES",
    ):
        env.pop(name, None)
    # Absolute binary, model and image paths are used. On Windows, PATH must
    # contain only system directories, not the vcpkg installation.
    if windows:
        env["PATH"] = ntpath.join(env["SYSTEMROOT"], "System32")
    else:
        env["PATH"] = "/usr/bin:/bin"
    env["OMP_THREAD_LIMIT"] = "1"
    return env


def smoke(binary: Path, output: Path) -> dict[str, str]:
    env = smoke_environment(os.environ.copy(), windows=os.name == "nt")
    version = checked([binary.resolve(), "--version"], env=env)
    if not version.splitlines()[0].strip().startswith(f"tesseract {TESSERACT_VERSION}"):
        raise ValueError(f"Unexpected sidecar version: {version}")
    if not re.search(r"\bleptonica-1[.]87[.]0\b", version):
        raise ValueError(f"Unexpected Leptonica version: {version}")
    if re.search(r"\b(?:libjpeg|libpng|libtiff|libwebp|libgif|libopenjp2|zlib|libarchive|libcurl)\b", version, re.I):
        raise ValueError(f"Unexpected codec or network library in version banner: {version}")
    langs = checked(
        [binary.resolve(), "--tessdata-dir", (output / "tessdata").resolve(), "--list-langs"],
        env=env,
    )
    if sorted(langs.splitlines()[1:]) != ["eng", "fra", "por"]:
        raise ValueError(f"Expected exactly bundled eng, fra, por models: {langs}")
    return {"version": version, "languages": langs}


def stage_sidecar(args: argparse.Namespace) -> dict[str, object]:
    installed = args.installed.resolve()
    root = args.vcpkg_root.resolve()
    output = args.output.resolve()
    # A stock CLI built from a known, immutable vcpkg tree, never a host CLI.
    revision = checked(["git", "-C", root, "rev-parse", "HEAD"])
    if revision != VCPKG_REVISION:
        raise ValueError(f"Unexpected vcpkg revision: {revision}")
    packages = installed_packages(installed, args.triplet)
    exe = "tesseract.exe" if args.triplet == "x64-windows-static" else "tesseract"
    source = installed / args.triplet / "tools" / "tesseract" / exe
    if not source.is_file():
        raise FileNotFoundError(f"Vcpkg did not install the stock CLI: {source}")
    output.mkdir(parents=True, exist_ok=True)
    destination = output / exe
    shutil.copy2(source, destination)
    if os.name != "nt":
        destination.chmod(destination.stat().st_mode | 0o111)
    # The release payload includes only models, notices and a single executable.
    models = stage_models(output, args.model_cache)
    licence_records = bundled_licences(installed, args.triplet, output, packages)
    audit = audit_dependencies(destination, args.triplet, args.max_glibc)
    versions = smoke(destination, output)
    summary: dict[str, object] = {
        "vcpkgRevision": revision,
        "triplet": args.triplet,
        "binary": {"file": exe, "bytes": destination.stat().st_size,
                   "sha256": sha256(destination.read_bytes())},
        "models": models,
        "packageLicences": licence_records,
        "modelRevision": MODEL_REVISION,
        "runtimeAudit": audit,
        "smoke": versions,
    }
    summary["payloadBytes"] = sum(
        path.stat().st_size for path in output.rglob("*")
        if path.is_file() and path.name != "sidecar-audit.json"
    )
    (output / "sidecar-audit.json").write_text(
        json.dumps(summary, indent=2) + "\n", encoding="utf-8"
    )
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    model_parser = commands.add_parser("models", help="Stage only verified models/licence")
    model_parser.add_argument("--output", type=Path, required=True)
    model_parser.add_argument("--model-cache", type=Path)
    sidecar_parser = commands.add_parser("sidecar", help="Stage stock, portable CLI and audit it")
    sidecar_parser.add_argument("--installed", type=Path, required=True)
    sidecar_parser.add_argument("--vcpkg-root", type=Path, required=True)
    sidecar_parser.add_argument("--triplet", choices=sorted(TRIPLETS), required=True)
    sidecar_parser.add_argument("--output", type=Path, required=True)
    sidecar_parser.add_argument("--model-cache", type=Path)
    sidecar_parser.add_argument(
        "--max-glibc", default="2.35",
        help="Release default 2.35 for Ubuntu 22.04; override only for local development "
             "on an explicitly recorded newer host.",
    )
    args = parser.parse_args()
    if args.command == "models":
        result = stage_models(args.output, args.model_cache)
    else:
        result = stage_sidecar(args)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
