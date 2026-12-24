// Include from the desktop Cargo build script, or standalone test fixture.
// Only the experimental binary is linked; desktop_lib remains unchanged.
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn emit_arg(value: &str) {
    println!("cargo:rustc-link-arg-bin=corpuswright-desktop={value}");
}

fn filename(path: &Path) -> &str {
    path.file_name()
        .unwrap()
        .to_str()
        .expect("non-UTF-8 library filename")
}

fn link_order(path: &Path) -> (u8, &str) {
    let name = filename(path);
    let lower = name.to_ascii_lowercase();
    let priority = if lower.contains("tesseract") {
        0
    } else if lower.contains("lept") {
        1
    } else {
        2
    };
    (priority, name)
}

/// OCR_STATIC_PREFIX is the absolute vcpkg installed/<triplet> directory.
/// The prefix contains release-only static archive files from a dedicated
/// tesseract[core] install, never a system search path.
pub fn emit_static_ocr_links() {
    println!("cargo:rerun-if-env-changed=OCR_STATIC_PREFIX");
    let prefix = env::var_os("OCR_STATIC_PREFIX")
        .expect("Set OCR_STATIC_PREFIX to the pinned static vcpkg prefix");
    let root = fs::canonicalize(PathBuf::from(prefix)).expect("Missing vcpkg prefix");
    let target = env::var("CARGO_CFG_TARGET_OS").expect("Missing Cargo target OS");
    let lib = root.join("lib");
    println!("cargo:rerun-if-changed={}", lib.display());
    let extension = if target == "windows" { "lib" } else { "a" };
    let mut archives: Vec<_> = fs::read_dir(&lib)
        .expect("Missing vcpkg release lib directory")
        .map(|entry| entry.expect("Unreadable library entry").path())
        .filter(|path| path.is_file() && path.extension().is_some_and(|ext| ext == extension))
        .collect();
    archives.sort_by(|a, b| link_order(a).cmp(&link_order(b)));
    assert!(
        archives
            .iter()
            .any(|p| filename(p).to_lowercase().contains("tesseract")),
        "Missing Tesseract static archive"
    );
    assert!(
        archives
            .iter()
            .any(|p| filename(p).to_lowercase().contains("lept")),
        "Missing Leptonica static archive"
    );

    if target == "linux" {
        // GNU static archives can have cyclic dependencies. Group the dedicated
        // prefix libraries and compiler C++ runtime; do not link shared OCR libs.
        let cxx = env::var("CXX").unwrap_or_else(|_| "c++".to_owned());
        let stdlib = Command::new(cxx)
            .arg("-print-file-name=libstdc++.a")
            .output()
            .expect("Could not resolve Linux C++ static runtime");
        let text = std::str::from_utf8(&stdlib.stdout)
            .expect("Invalid C++ linker path")
            .trim();
        assert!(
            stdlib.status.success() && Path::new(text).is_absolute() && Path::new(text).is_file(),
            "Missing libstdc++.a"
        );
        archives.push(PathBuf::from(text));
        emit_arg("-Wl,--start-group");
    }
    for path in &archives {
        // Passing full archive paths guarantees static selection even on a
        // runner with Tesseract shared libraries installed.
        //
        // canonicalize() on Windows can create a verbatim \\?\ prefix. The
        // original path from read_dir is an ordinary absolute MSVC path after
        // removing the prefix, so use that form for the native linker.
        let display = path.to_str().expect("Non-UTF-8 vcpkg installation path");
        if target == "windows" {
            emit_arg(display.strip_prefix(r"\\?\").unwrap_or(display));
        } else {
            emit_arg(display);
        }
    }
    match target.as_str() {
        "linux" => {
            emit_arg("-Wl,--end-group");
            // Keep newly introduced static archive symbols private so the app's
            // existing dynamically linked GTK/image libraries cannot see them.
            let names = archives
                .iter()
                .map(|p| filename(p))
                .collect::<Vec<_>>()
                .join(":");
            emit_arg(&format!("-Wl,--exclude-libs,{names}"));
            emit_arg("-lm");
            emit_arg("-ldl");
            emit_arg("-lpthread");
        }
        "macos" => {
            // libc++ is part of the operating system. Apple ld continually
            // searches static archives, so GNU archive groups are not needed.
            emit_arg("-lc++");
            emit_arg("-lm");
        }
        // The static-md triplet uses the same MSVC CRT model as the existing
        // Rust desktop executable. The .obj directives select the MSVC runtime.
        "windows" => {}
        other => panic!("Unsupported static OCR target: {other}"),
    }
}
