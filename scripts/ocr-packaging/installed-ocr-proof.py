"""Install a native test-enabled release bundle, run the actual app and verify the evidence."""

import argparse
import hashlib
import json
import os
import platform
import subprocess
from pathlib import Path


def run(command, **kwargs):
    print(f"Run: {command}", flush=True)
    return subprocess.run(command, check=True, **kwargs)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def installed_resource(path: Path, install: Path) -> bool:
    """Require an existing descendant of the installed directory by filesystem identity."""
    # Windows may return a verbatim path from Rust and an ordinary path from Python.
    # Resolve symlinks first, then compare directory identities rather than spelling.
    root = install.resolve(strict=True)
    return any(parent.samefile(root) for parent in path.resolve(strict=True).parents)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--target", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    root = Path.cwd()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    install = out / "installed"
    install.mkdir()
    corpus = out / "corpus"
    ocr = out / "ocr-fixtures"
    run(["cargo", "xtask", "generate-fixtures", "--output", str(corpus)])
    run(["cargo", "xtask", "generate-ocr-fixtures", "--output", str(ocr)])
    target_root = root / "target" / args.target / "release/bundle"
    if not target_root.exists():
        target_root = root / "target/release/bundle"
    system = platform.system()
    if system == "Windows":
        installers = list((target_root / "nsis").glob("*.exe"))
        assert len(installers) == 1, installers
        installer = installers[0]
        run([str(installer), "/S", f"/D={install}"], timeout=180)
        apps = list(install.rglob("corpuswright-desktop.exe"))
        assert len(apps) == 1, apps
        app = apps[0]
    elif system == "Darwin":
        installers = list((target_root / "dmg").glob("*.dmg"))
        assert len(installers) == 1, installers
        installer = installers[0]
        mount = out / "mounted"
        mount.mkdir()
        run(
            [
                "hdiutil",
                "attach",
                "-nobrowse",
                "-readonly",
                "-mountpoint",
                str(mount),
                str(installer),
            ],
            timeout=120,
        )
        try:
            source = mount / "CorpusWright.app"
            assert source.is_dir()
            run(["ditto", str(source), str(install / source.name)], timeout=120)
        finally:
            run(["hdiutil", "detach", str(mount)], timeout=120)
        app = install / "CorpusWright.app/Contents/MacOS/corpuswright-desktop"
        run(
            [
                "codesign",
                "--verify",
                "--deep",
                "--strict",
                str(install / "CorpusWright.app"),
            ]
        )
    else:
        raise ValueError(system)
    assert app.is_file(), app
    exe_hash = digest(app)
    env = os.environ.copy()
    for key in (
        "CORPUSWRIGHT_OCR_DIR",
        "CORPUSWRIGHT_UDPIPE_MODEL_DIR",
        "TESSDATA_PREFIX",
        "LD_LIBRARY_PATH",
        "DYLD_LIBRARY_PATH",
    ):
        env.pop(key, None)
    result = out / "result.json"
    env.update(
        CORPUSWRIGHT_NATIVE_SMOKE_CORPUS=str(corpus),
        CORPUSWRIGHT_NATIVE_SMOKE_EXPORT=str(out / "export"),
        CORPUSWRIGHT_NATIVE_SMOKE_OCR_FIXTURES=str(ocr),
        CORPUSWRIGHT_NATIVE_SMOKE_RESULT=str(result),
    )
    with (out / "app.log").open("w", encoding="utf8") as log:
        run([str(app)], env=env, stdout=log, stderr=subprocess.STDOUT, timeout=240)
    proof = json.loads(result.read_text(encoding="utf8"))
    assert proof["status"] == "passed", proof
    evidence = proof["evidence"]
    assert evidence["documentsScanned"] == 8 and evidence["documentsPreviewed"] == 8
    assert (
        evidence["frequencyRows"] > 0
        and evidence["concordanceHits"] > 0
        and evidence["exportedFiles"] == 8
    )
    assert {x["language"] for x in evidence["ocrAccentPages"]} == {"pt", "fr"}
    assert all(x["words"] > 0 for x in evidence["ocrAccentPages"])
    assert {x["model"] for x in evidence["ocrModels"]} == {"eng", "por", "fra"}
    assert all(x["engine_version"] == "5.5.6" for x in evidence["ocrModels"])
    for key in ("pdfiumLibrary", "ocrResourceDirectory", "udpipeResourceDirectory"):
        assert installed_resource(Path(evidence[key]), install), (key, evidence[key])
    report = {
        "target": args.target,
        "machine": platform.machine(),
        "system": platform.platform(),
        "installer": installer.name,
        "installer_bytes": installer.stat().st_size,
        "installer_sha256": digest(installer),
        "installed_executable_sha256": exe_hash,
        "evidence": evidence,
    }
    (out / "proof.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("Installed OCR proof passed.", flush=True)


if __name__ == "__main__":
    main()
