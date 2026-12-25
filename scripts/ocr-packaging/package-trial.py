"""Build and inspect release-format installers without modifying the application."""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import traceback

from measure import measure, verify

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DESKTOP = ROOT / "apps/desktop"
TAURI = DESKTOP / "src-tauri"
PROBE_DIR = TAURI / "resources" / "ocr-packaging-probe"
BINARIES = TAURI / "binaries"
MAIN = TAURI / "src/main.rs"
BUILD_RS = TAURI / "build.rs"
CONFIG = TAURI / "tauri.conf.json"
MODULE = TAURI / "src/ocr_packaging_probe.rs"
LINKS = TAURI / "static_links.rs"

spec = importlib.util.spec_from_file_location("stage_sidecar", HERE / "stage-ocr-sidecar.py")
stage = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(stage)


def run(command: list[str | Path], *, cwd: Path | None = None, env: dict[str, str] | None = None, capture: bool = False) -> str:
    result = subprocess.run(
        [str(x) for x in command], cwd=cwd, env=env, check=True,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.STDOUT if capture else None,
    )
    return result.stdout.decode("utf-8", errors="replace") if capture else ""


def one(paths: list[Path], purpose: str) -> Path:
    files = [path for path in paths if path.is_file()]
    if len(files) != 1:
        raise ValueError(f"Expected one {purpose}, got {[str(p) for p in files]}")
    return files[0]


def dependencies(binary: Path) -> tuple[list[str], str]:
    if os.name == "nt":
        raw = run([stage.find_dumpbin(), "/NOLOGO", "/DEPENDENTS", binary], capture=True)
        libraries = sorted({
            line.strip().lower() for line in raw.splitlines()
            if re.fullmatch(r"\s*[A-Za-z0-9_.-]+\.dll\s*", line, re.I)
        })
    elif os.uname().sysname == "Darwin":
        raw = run(["otool", "-L", binary], capture=True)
        libraries = sorted({
            line.strip().split(" (", 1)[0] for line in raw.splitlines()[1:] if line.strip()
        })
    else:
        raw = run(["readelf", "-d", binary], capture=True)
        libraries = sorted(set(re.findall(r"\(NEEDED\).*?\[([^\]]+)\]", raw)))
    if not libraries:
        raise ValueError("Dependency audit found no native libraries")
    return libraries, raw


def system_library(name: str) -> bool:
    if os.name == "nt":
        return name in stage.WINDOWS_SYSTEM or name.startswith(("api-ms-win-", "ext-ms-win-"))
    if os.uname().sysname == "Darwin":
        return name.startswith(("/usr/lib/", "/System/Library/Frameworks/"))
    return name in stage.LINUX_SYSTEM


def extract_bundle(package: Path, bundle: str, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=False)
    if bundle == "deb":
        run(["dpkg-deb", "-x", package, destination])
    elif bundle == "dmg":
        mount = destination.parent / (destination.name + "-mount")
        mount.mkdir()
        run(["hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", mount, package])
        try:
            apps = list(mount.glob("*.app"))
            if len(apps) != 1:
                raise ValueError("DMG does not contain exactly one .app")
            run(["ditto", apps[0], destination / apps[0].name])
        finally:
            run(["hdiutil", "detach", mount])
    elif bundle == "nsis":
        # Inspect and launch the installed payload bytes, not the build-tree
        # executable. NSIS extraction avoids changing runner registry state.
        seven = shutil.which("7z") or str(Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "7-Zip/7z.exe")
        run([seven, "x", "-y", f"-o{destination}", package])
    else:
        raise ValueError(bundle)


def build_bundle(target: str, bundle: str, env: dict[str, str]) -> Path:
    mode = ROOT / "target" / target / "release" / "bundle"
    if mode.exists():
        shutil.rmtree(mode)
    npm = ["cmd.exe", "/d", "/c", "npm"] if os.name == "nt" else ["npm"]
    run(npm + ["run", "tauri", "build", "--", "--target", target, "--bundles", bundle], cwd=DESKTOP, env=env)
    extension = {"nsis": ".exe", "deb": ".deb", "dmg": ".dmg"}[bundle]
    return one(list((mode / bundle).glob(f"*{extension}")), f"{bundle} installer")


def install_probe(variant: str, vcpkg: Path, static_triplet: str, sidecar_root: Path, models_root: Path) -> None:
    if PROBE_DIR.exists() or MODULE.exists() or LINKS.exists() or BINARIES.exists():
        raise ValueError("Probe paths must not replace existing application files")
    PROBE_DIR.mkdir(parents=True)
    shutil.copytree(models_root / "tessdata", PROBE_DIR / "tessdata")
    if variant == "static":
        packages = stage.installed_packages(vcpkg / "installed", static_triplet)
        stage.bundled_licences(vcpkg / "installed", static_triplet, PROBE_DIR, packages)
        shutil.copyfile(models_root / "notices/tessdata-fast.txt", PROBE_DIR / "notices/tessdata-fast.txt")
        if os.name != "nt" and os.uname().sysname == "Linux":
            notices = PROBE_DIR / "notices"
            shutil.copyfile(HERE / "gcc-copying-runtime.txt", notices / "gcc-runtime-exception.txt")
            shutil.copyfile(HERE / "gcc-copying3.txt", notices / "gcc-gpl3.txt")
            copyright = Path("/usr/share/doc/libstdc++6/copyright")
            if copyright.is_file():
                shutil.copyfile(copyright, notices / "libstdc++-copyright.txt")
        shutil.copyfile(HERE / "ocr_packaging_probe.rs", MODULE)
        shutil.copyfile(HERE / "static_links.rs", LINKS)
        build = BUILD_RS.read_text(encoding="utf-8")
        if "tauri_build::build()" not in build:
            raise ValueError("Unexpected desktop build entry point")
        BUILD_RS.write_text("mod static_links;\n" + build.replace("tauri_build::build()", "static_links::emit_static_ocr_links();\n    tauri_build::build()"), encoding="utf-8")
    else:
        if not (sidecar_root / "sidecar-audit.json").is_file():
            raise ValueError("Standalone binary failed staging or its dependency audit")
        shutil.copytree(sidecar_root / "notices", PROBE_DIR / "notices")
        shutil.copyfile(HERE / "sidecar_probe.rs", MODULE)
    main = MAIN.read_text(encoding="utf-8")
    if "fn main() {" not in main:
        raise ValueError("Unexpected desktop entry point")
    MAIN.write_text(
        main.replace("fn main() {", "mod ocr_packaging_probe;\n\nfn main() {\n    if ocr_packaging_probe::maybe_run() { return; }", 1),
        encoding="utf-8",
    )
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    config["bundle"]["resources"]["resources/ocr-packaging-probe/"] = "ocr-packaging-probe/"
    if os.environ["OCR_PROBE_TARGET"] == "x86_64-apple-darwin":
        # Both alternatives require the OCR library's deployment floor.
        # This is a temporary probe setting, not a product compatibility change.
        config["bundle"].setdefault("macOS", {})["minimumSystemVersion"] = "10.15"
    if variant == "sidecar":
        BINARIES.mkdir()
        target = os.environ["OCR_PROBE_TARGET"]
        ext = ".exe" if os.name == "nt" else ""
        shutil.copy2(sidecar_root / ("tesseract" + ext), BINARIES / (f"ocr-tesseract-{target}" + ext))
        config["bundle"]["externalBin"] = ["binaries/ocr-tesseract"]
    CONFIG.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")


def trial(target: str, bundle: str, vcpkg: Path, static_triplet: str, sidecar_root: Path, models_root: Path, out: Path) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    manifest = json.loads((HERE / "fixtures/pages.json").read_text(encoding="utf-8"))
    for fixture in manifest["pages"]:
        verify(HERE / "fixtures" / fixture["image"], fixture["image_sha256"])
        verify(HERE / "fixtures" / fixture["reference"], fixture["reference_sha256"])
    original = {path: path.read_bytes() for path in (MAIN, BUILD_RS, CONFIG)}
    if any(path.exists() for path in (PROBE_DIR, MODULE, LINKS, BINARIES)):
        raise ValueError("Existing probe files prevent a temporary overlay")
    env = dict(os.environ, OCR_PROBE_TARGET=target)
    if bundle == "dmg":
        env["APPLE_SIGNING_IDENTITY"] = "-"
    os.environ["OCR_PROBE_TARGET"] = target
    ext = ".exe" if os.name == "nt" else ""
    result: dict = {"target": target, "bundle": bundle, "variants": {}}
    base_dependencies: set[str] = set()
    base_size = 0
    base_binary = 0
    for variant in ("baseline", "static", "sidecar"):
        working = Path(tempfile.mkdtemp(prefix="ocr-bundle-"))
        variant_dir = out / variant
        variant_dir.mkdir(exist_ok=False)
        record: dict = {}
        try:
            if variant != "baseline":
                install_probe(variant, vcpkg, static_triplet, sidecar_root, models_root)
            run_env = dict(env)
            if target == "x86_64-apple-darwin" and variant != "baseline":
                run_env["MACOSX_DEPLOYMENT_TARGET"] = "10.15"
            if variant == "static":
                run_env["OCR_STATIC_PREFIX"] = str(vcpkg / "installed" / static_triplet)
            start = time.perf_counter()
            package = build_bundle(target, bundle, run_env)
            record["build_seconds"] = time.perf_counter() - start
            record["installer_bytes"] = package.stat().st_size
            record["installer_sha256"] = hashlib.sha256(package.read_bytes()).hexdigest()
            extract_bundle(package, bundle, working / "unpacked")
            binary = one(list((working / "unpacked").rglob("corpuswright-desktop" + ext)), "packaged main executable")
            record["executable_bytes"] = binary.stat().st_size
            libs, dependency_log = dependencies(binary)
            record["dependencies"] = libs
            if bundle == "dmg":
                record["architecture"] = run(["lipo", "-archs", binary], capture=True).strip()
                load_commands = run(["otool", "-l", binary], capture=True)
                minimum = re.search(r"\bminos\s+([0-9.]+)", load_commands)
                if minimum is None:
                    minimum = re.search(r"\bLC_VERSION_MIN_MACOSX\b.*?\bversion\s+([0-9.]+)", load_commands, re.S)
                record["minimum_macos"] = minimum.group(1) if minimum else None
                (variant_dir / "mac-load-commands.txt").write_text(load_commands, encoding="utf-8")
            (variant_dir / "dependencies.txt").write_text(dependency_log, encoding="utf-8")
            if variant == "baseline":
                base_size = record["installer_bytes"]
                base_binary = record["executable_bytes"]
                base_dependencies = set(libs)
            else:
                model = one(list((working / "unpacked").rglob("por.traineddata")), "packaged Portuguese model")
                for name, (size, digest) in stage.MODEL_FILES.items():
                    if name == "LICENSE":
                        continue
                    asset = model.parent / name
                    if asset.stat().st_size != size or hashlib.sha256(asset.read_bytes()).hexdigest() != digest:
                        raise ValueError(f"Packaged model differs: {name}")
                if variant == "sidecar":
                    sidecar = binary.parent / ("ocr-tesseract" + ext)
                    if not sidecar.is_file():
                        raise ValueError("Sidecar is not next to packaged application")
                    record["sidecar_bytes"] = sidecar.stat().st_size
                record["added_dependencies"] = sorted(set(libs) - base_dependencies)
                record["non_system_added_dependencies"] = [n for n in record["added_dependencies"] if not system_library(n)]
                record["installer_delta_bytes"] = record["installer_bytes"] - base_size
                record["executable_delta_bytes"] = record["executable_bytes"] - base_binary
                record["page_measurements"] = measure(binary, model.parent, HERE / "fixtures", variant_dir)
            record["status"] = "passed"
        except Exception as error:
            record["status"] = "failed"
            record["error"] = str(error)
            (variant_dir / "failure.txt").write_text(traceback.format_exc(), encoding="utf-8")
            print(f"{target} {variant}: {error}", flush=True)
        finally:
            for path, data in original.items():
                path.write_bytes(data)
            for path in (MODULE, LINKS):
                path.unlink(missing_ok=True)
            for path in (PROBE_DIR, BINARIES):
                if path.exists():
                    shutil.rmtree(path)
            shutil.rmtree(working)
            result["variants"][variant] = record
            (out / "package-results.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        if variant == "baseline" and record["status"] != "passed":
            break
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("--target", required=True)
    parser.add_argument("--bundle", choices=("deb", "dmg", "nsis"), required=True)
    parser.add_argument("--vcpkg", type=Path, required=True)
    parser.add_argument("--static-triplet", required=True)
    parser.add_argument("--sidecar-root", type=Path, required=True)
    parser.add_argument("--models-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = trial(args.target, args.bundle, args.vcpkg.resolve(), args.static_triplet, args.sidecar_root.resolve(), args.models_root.resolve(), args.output.resolve())
    print(json.dumps(result, indent=2))
    if len(result["variants"]) != 3 or any(v["status"] != "passed" for v in result["variants"].values()):
        raise SystemExit(1)
