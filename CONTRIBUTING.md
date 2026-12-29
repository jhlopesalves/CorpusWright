# Contributing to CorpusWright

## Faults and requests

A report of a fault includes the version, the operating system and the steps that reproduce it. Reports and requests are recorded in [Issues](https://github.com/jhlopesalves/CorpusWright/issues). Texts that cannot be made public should not be attached: a short invented text that reproduces the fault is enough.

## Structure

The analysis is written once, in the Rust core. The desktop application and the Playground call the same commands and show the same screens, so a correction to the core or to a screen reaches both.

```text
apps/desktop/                      Interface in TypeScript, and the Tauri application
crates/corpuswright-core/          Core: extraction, preparation, analysis and export
crates/corpuswright-web/           The core compiled to WebAssembly, for the Playground
crates/corpuswright-xtask/         Repository tasks: checks, security, packaging, release
crates/corpuswright-test-support/  Synthetic document fixtures shared by the tests
website/                           Source of the website and of the page of the Playground
docs/                              Pages of the website, generated from website/
fuzz/                              Fuzz targets: source parsers, tokenisation, project state
scripts/                           Repository policy checks and asset generators
third-party/                       Provenance records: fonts, OCR models, PDFium
legacy/pyside/                     CorpusAid, the earlier PySide prototype, frozen
```

## Build

Requirements: Rust, Node.js 22.6 or later and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) of the system. The Rust toolchain is pinned in `rust-toolchain.toml`, and rustup installs it on first use.

```sh
git clone https://github.com/jhlopesalves/CorpusWright.git
cd CorpusWright
node scripts/fetch-pdfium.cjs linux-x64 --output-dir apps/desktop/src-tauri/resources/ocr
cd apps/desktop
npm ci
npm run tauri dev
```

The PDFium step applies to Linux and macOS, with `linux-x64`, `macos-arm64` or `macos-x64`. The Windows library is already in the repository. Without PDFium, CorpusWright reads PDF files through a reduced fallback, records a warning for each affected file and cannot run OCR.

## Checks

```sh
cargo xtask check                 # formatting, Clippy, tests and binding drift for every part
cargo xtask check --scope core    # one part only: core, desktop or frontend
cargo xtask browser-test          # the interface, and the application that runs in a browser
cargo xtask website-check         # the website, and whether docs/ is up to date
cargo xtask release-preflight     # repository policy and release metadata
cargo xtask security              # cargo-deny and npm audits
cargo xtask help                  # the full list of tasks
```

The npm audit of shipped dependencies fails on high or critical advisories. The audit of all dependencies, including build and test tools, fails on critical advisories only. Both print every finding.

The tests of the application that runs in a browser use Playwright 1.62.1 with its Chromium and its Firefox, through the variable `PLAYWRIGHT_MODULE`, and the tools of the Playground named below. `cargo xtask browser-test --scope interface` leaves them out. `node website/app-times.mjs target/site-app` measures the application in any other browser.

## Website and Playground

The pages in `docs/` are generated from `website/` and are not edited by hand:

```sh
node website/build.mjs docs --release
```

A push to `main` builds the Playground, tests it in Chromium, Firefox and WebKit, and publishes it with the pages. The compiled files are not kept in the repository. The same build requires the target `wasm32-unknown-unknown` and `wasm-bindgen` 0.2.123:

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.123 --locked
node website/build-playground.mjs ../playground-site/CorpusWright
```

## Validation benchmark

On Linux x86-64, with uv, DejaVu Sans, the WebAssembly target and wasm-bindgen as above:
`cargo xtask benchmark --list` lists the experiments; `--area T2` runs one,
and `--resume` retains completed checkpoints. Install the locked dependencies
before `cargo xtask benchmark --quick`, which runs offline.
The full command downloads the public material; `--scans PATH` supplies the
original checksum-pinned development scan archive. Raw rows remain ignored by git.
