"""Regression tests for strict portable OCR staging checks."""
from importlib.util import spec_from_file_location, module_from_spec
from pathlib import Path
import json
import tempfile
import unittest
from unittest.mock import MagicMock, patch
import hashlib
import urllib.error

spec = spec_from_file_location("stage", Path(__file__).with_name("stage-ocr-sidecar.py"))
stage = module_from_spec(spec)
spec.loader.exec_module(stage)

dependency_spec = spec_from_file_location("prepare", Path(__file__).with_name("prepare-dependencies.py"))
prepare = module_from_spec(dependency_spec)
dependency_spec.loader.exec_module(prepare)


release_spec = spec_from_file_location("release_ocr", Path(__file__).with_name("install-release-ocr.py"))
release = module_from_spec(release_spec)
release_spec.loader.exec_module(release)


class StageTests(unittest.TestCase):
    def test_release_install_verifies_target_and_payload(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            payload = root / "payload"
            payload.mkdir()
            (payload / "tessdata").mkdir()
            (payload / "notices").mkdir()

            def put(path, content):
                path.write_bytes(content)
                return {"bytes":len(content), "sha256":hashlib.sha256(content).hexdigest()}

            binary = {"file":"tesseract", **put(payload / "tesseract", b"binary")}
            models = {f"{lang}.traineddata":put(payload / "tessdata" / f"{lang}.traineddata", lang.encode())
                      for lang in release.LANGUAGES}
            models["LICENSE"] = put(payload / "notices/tessdata-fast.txt", b"model licence")
            (payload / "notices/README.txt").write_text("notices")
            licence = {"file":"tesseract.txt", **put(payload / "notices/tesseract.txt", b"engine licence")}
            audit = {"triplet":"x64-linux","binary":binary,"models":models,"packageLicences":[licence]}
            (payload / "sidecar-audit.json").write_text(json.dumps(audit))
            output = root / "tauri"
            with self.assertRaisesRegex(ValueError, "target"):
                release.install(payload, output, "x86_64-apple-darwin")
            release.install(payload, output, "x86_64-unknown-linux-gnu")
            self.assertEqual((output / "binaries/ocr-tesseract-x86_64-unknown-linux-gnu").read_bytes(), b"binary")
            self.assertEqual((output/"resources/ocr/tessdata/por.traineddata").read_bytes(), b"por")
            (payload / "tessdata/por.traineddata").write_bytes(b"bad")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                release.install(payload, output, "x86_64-unknown-linux-gnu")

    def test_codec_free_ports(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            lept = p / "ports/leptonica"
            tess = p / "ports/tesseract"
            lept.mkdir(parents=True)
            tess.mkdir()
            (lept / "vcpkg.json").write_text(json.dumps({
                "dependencies": ["zlib", "libjpeg-turbo", {"name": "vcpkg-cmake", "host": True}],
                "features": {"gif": {}}, "default-features": ["gif"],
            }))
            (lept / "portfile.cmake").write_text(
                "vcpkg_check_features(OUT_FEATURE_OPTIONS FEATURE_OPTIONS)\n"
                "vcpkg_cmake_configure(\n    OPTIONS\n        ${FEATURE_OPTIONS}\n"
                "        -DCMAKE_REQUIRE_FIND_PACKAGE_ZLIB=TRUE\n"
                "    MAYBE_UNUSED_VARIABLES\n        CMAKE_REQUIRE_FIND_PACKAGE_GIF\n)\n"
            )
            (tess / "portfile.cmake").write_text("        -DLEPT_TIFF_RESULT=ON\n")
            ports = prepare.codec_free_ports(p)
            manifest = json.loads((ports / "leptonica/vcpkg.json").read_text())
            self.assertEqual(manifest["dependencies"], [{"name": "vcpkg-cmake", "host": True}])
            self.assertEqual(manifest["default-features"], [])
            port = (ports / "leptonica/portfile.cmake").read_text()
            for codec in ("ZLIB", "PNG", "GIF", "JPEG", "TIFF", "WEBP", "OPENJPEG"):
                self.assertIn(f"-DENABLE_{codec}=OFF", port)
            self.assertNotIn("CMAKE_REQUIRE_FIND_PACKAGE", port)
            tess_port = (ports / "tesseract/portfile.cmake").read_text()
            for feature in ("TIFF", "ARCHIVE", "CURL"):
                self.assertIn(f"-DDISABLE_{feature}=ON", tess_port)

    def test_reject_codec_banner(self):
        with patch.object(stage, "checked", return_value="tesseract 5.5.6\n leptonica-1.87.0\n libjpeg 6b"):
            with self.assertRaisesRegex(ValueError, "Unexpected codec"):
                stage.smoke(Path("tesseract"), Path("output"))

    def test_retry_transient_model_download_and_verify_bytes(self):
        payload = b"model"
        response = MagicMock()
        response.__enter__.return_value.read.return_value = payload
        error = urllib.error.HTTPError("https://raw.githubusercontent.com/", 503, "busy", {}, None)
        with patch.dict(stage.MODEL_FILES, {"fixture": (len(payload), hashlib.sha256(payload).hexdigest())}), patch.object(
            stage.urllib.request, "urlopen", side_effect=[error, response]
        ) as opened, patch.object(stage.time, "sleep"):
            self.assertEqual(stage.fetch_model("fixture"), payload)
            self.assertIn("api.github.com", opened.call_args.args[0].full_url)
        with patch.dict(stage.MODEL_FILES, {"fixture": (len(payload), "0" * 64)}), patch.object(
            stage.urllib.request, "urlopen", return_value=response
        ) as opened:
            with self.assertRaisesRegex(ValueError, "expected"):
                stage.fetch_model("fixture")
            self.assertEqual(opened.call_count, 1)

    def test_bad_model_sha_and_length(self):
        for data in (b"", b"\0" * stage.MODEL_FILES["por.traineddata"][0]):
            with self.subTest(size=len(data)), self.assertRaisesRegex(ValueError, "expected"):
                stage.validated_model(data, "por.traineddata")

    def test_exact_package_versions_and_no_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp); (p / "vcpkg").mkdir()
            records = [
                ("tesseract", "5.5.6", "x64-linux"),
                ("leptonica", "1.87.0#1", "x64-linux"),
                ("curl", "1.0", "x64-windows"),
            ]
            status = p / "vcpkg" / "status"
            status.write_text(
                "\n\n".join(
                    f"Package: {n}\nVersion: {v}\nArchitecture: {a}\nStatus: install ok installed"
                    for n, v, a in records
                ) + "\n", encoding="utf-8",
            )
            self.assertEqual(
                stage.installed_packages(p, "x64-linux"),
                {"leptonica": "1.87.0#1", "tesseract": "5.5.6"},
            )
            status.write_text(status.read_text().replace("x64-windows", "x64-linux"))
            with self.assertRaisesRegex(ValueError, "Unexpected network"):
                stage.installed_packages(p, "x64-linux")

    def test_copyright_must_exist(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            with self.assertRaisesRegex(ValueError, "copyright"):
                stage.bundled_licences(p, "x64-linux", p / "out", {"leptonica":"1.87.0"})

    def test_windows_smoke_environment_case_insensitivity(self):
        for key in ("SystemRoot", "SYSTEMROOT", "systemroot"):
            with self.subTest(key=key):
                env = stage.smoke_environment(
                    {key: r"C:\Windows", "Path": r"C:\vcpkg\bin", "tessdata_prefix": "external"},
                    windows=True,
                )
                self.assertEqual(env["PATH"], r"C:\Windows\System32")
                self.assertNotIn("TESSDATA_PREFIX", env)
                self.assertNotIn("Path", env)
                self.assertEqual(env["OMP_THREAD_LIMIT"], "1")

    def test_windows_audit_system_only(self):
        with patch.object(stage, "find_dumpbin", return_value=Path("dumpbin")), patch.object(
            stage, "checked", side_effect=["  KERNEL32.dll\n  ADVAPI32.dll", "8664 machine (x64)"]
        ):
            result = stage.audit_dependencies(Path("tesseract.exe"), "x64-windows-static")
            self.assertEqual(result["dependencies"], ["advapi32.dll", "kernel32.dll"])

    def test_windows_reject_vc_redist(self):
        with patch.object(stage, "find_dumpbin", return_value=Path("dumpbin")), patch.object(
            stage, "checked", side_effect=[" KERNEL32.dll\n VCRUNTIME140.dll ", "8664 machine (x64)"]
        ):
            with self.assertRaisesRegex(ValueError, "vcruntime140.dll"):
                stage.audit_dependencies(Path("tesseract.exe"), "x64-windows-static")

    def test_mac_reject_homebrew_and_rpath(self):
        for library in ("/opt/homebrew/lib/libleptonica.dylib", "@rpath/liblept.dylib"):
            with self.subTest(library=library), patch.object(
                stage, "checked", side_effect=[f"tesseract:\n\t{library} (compatibility version 1.0.0)", "arm64", "cmd LC_BUILD_VERSION\n minos 11.0"]
            ):
                with self.assertRaisesRegex(ValueError, "Unexpected shared library"):
                    stage.audit_dependencies(Path("tesseract"), "arm64-osx")

    def test_linux_reject_newer_glibc(self):
        with patch.object(stage, "checked", side_effect=[
            "linux-vdso.so.1 (0x0)\nlibc.so.6 => /lib/libc.so.6", "ELF 64-bit x86-64", "GLIBC_2.38",
        ]):
            with self.assertRaisesRegex(ValueError, "GLIBC"):
                stage.audit_dependencies(Path("tesseract"), "x64-linux")

    def test_linux_accept_allowed_runtime(self):
        with patch.object(stage, "checked", side_effect=[
            "linux-vdso.so.1 (0x0)\nlibc.so.6 => /lib/libc.so.6\nlibstdc++.so.6 => /lib/libstdc++.so.6",
            "ELF 64-bit x86-64", "GLIBC_2.35 GLIBC_2.2.5",
        ]):
            result = stage.audit_dependencies(Path("tesseract"), "x64-linux")
            self.assertEqual(result["maxGLIBCRequirement"], "2.35")

if __name__ == "__main__":
    unittest.main()
