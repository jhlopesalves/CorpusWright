# <img src="docs/assets/icon.png" alt="" width="34" height="34"> CorpusWright

[![CI](https://img.shields.io/github/actions/workflow/status/jhlopesalves/CorpusWright/ci.yml?branch=main&label=CI&labelColor=222b36)](https://github.com/jhlopesalves/CorpusWright/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/jhlopesalves/CorpusWright?include_prereleases&label=release&labelColor=222b36&color=016cd6)](https://github.com/jhlopesalves/CorpusWright/releases/latest)
[![Website](https://img.shields.io/badge/website-guide%20and%20methods-016cd6?labelColor=222b36)](https://jhlopesalves.com/CorpusWright/)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-536171?labelColor=222b36)](LICENSE)

**Open-source desktop software for corpus preparation, descriptive statistics and concordancing.**

[Download](https://github.com/jhlopesalves/CorpusWright/releases) |
[Guide](https://jhlopesalves.com/CorpusWright/quick-start.html) |
[Methods](https://jhlopesalves.com/CorpusWright/concepts/overview.html) |
[Citation](CITATION.cff)

<img src="docs/assets/pictures/map.webp" width="100%" alt="The Corpus screen for a corpus of British English with 522 texts, 2,187,264 tokens and 56,650 types. A map places each type by frequency and by DP.">

<sub>Types with ten or more occurrences in 522 British English texts, by frequency and dispersion (DP).</sub>

## Functions

**Prepare.** Text, HTML, Word and PDF files, with OCR for scanned pages. Repeated passages are listed as candidates for exclusion, each cleaning rule shows the lines it affects, and exclusions are marked in the original text. Source files are never modified.

**Corpus.** Text length, vocabulary, frequency and dispersion of the whole corpus, and the size of its subcorpora. Each measure is given with its formula, its calculation on the corpus and its reference.

**Words.** Frequency list by word, lemma, part of speech or stem, with range, Gries's DP and the rate in each subcorpus. Lemmas and parts of speech are available for English, French and Portuguese.

**Search.** Concordance lines for a word or phrase, sorted by left or right context, with a longer passage of the text for each line. Collocates and dispersion by text are computed from the same occurrences.

Corpus files are processed on the computer and are not uploaded.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/prepare-dark.webp">
  <img src="docs/assets/pictures/prepare-light.webp" width="100%" alt="Prepare with fourteen books. A notice repeated in all fourteen texts is excluded and appears struck through in the original text.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/search-dark.webp">
  <img src="docs/assets/pictures/search-light.webp" width="100%" alt="Concordance of sort of, sorted by left context: 683 occurrences in 113 of 522 texts, most of them in meetings.">
</picture>

## Measures

| Measure | Definition used | Reference |
| :--- | :--- | :--- |
| Dispersion | Unnormalised deviation of proportions | Gries, 2008; Lijffijt & Gries, 2012 |
| Lexical diversity | Moving-average type-token ratio and measure of textual lexical diversity | Covington & McFall, 2010; McCarthy & Jarvis, 2010 |
| Collocation | Association within a context window | Evert, 2008; Hardie, 2014 |
| Concentration | Effective document count and entropy-equivalent vocabulary size | Hill, 1973; Shannon, 1948 |
| Vocabulary | Frequency spectrum, rank and frequency, and vocabulary growth over all orders of the texts | Baayen, 2001; Clauset, Shalizi & Newman, 2009; Colwell, Mao & Chang, 2004 |

[Methods](https://jhlopesalves.com/CorpusWright/concepts/overview.html) sets out how each measure is calculated and the limits on interpreting it.

## Install

CorpusWright is in public alpha. Interfaces, project formats and behaviour may change between releases, so keep your original sources and back up your project data.

[GitHub Releases](https://github.com/jhlopesalves/CorpusWright/releases) provides installers for these platforms:

| Platform | Installer |
| :--- | :--- |
| macOS on Apple silicon | `.dmg` |
| macOS on Intel | `.dmg` |
| Windows x64 | `.exe` |
| Linux x86_64 (Ubuntu 22.04 or 24.04) | `.deb` |

The macOS builds are ad hoc signed rather than notarised, and the Windows installer is not code-signed, so both systems may show a warning before the first launch. The Linux `.deb` package is unsigned and can be installed on Ubuntu 22.04 or 24.04 with `sudo apt install ./file.deb`; on other distributions, build from source.

## Build from source

You need Rust, Node.js 22.6 or later and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system. The Rust toolchain is pinned in `rust-toolchain.toml`, and rustup installs it on first use.

```sh
git clone https://github.com/jhlopesalves/CorpusWright.git
cd CorpusWright
node scripts/fetch-pdfium.cjs macos-arm64 --output-dir apps/desktop/src-tauri/resources/ocr
cd apps/desktop
npm ci
npm run tauri dev
```

The PDFium step applies to macOS and Linux: pass `macos-arm64`, `macos-x64` or `linux-x64`. The Windows library is already in the repository. Without PDFium, CorpusWright reads PDFs through a reduced fallback, records a warning for each affected file and cannot run OCR.

Repository tasks run through `cargo xtask`:

```sh
cargo xtask check                 # formatting, Clippy, tests and binding drift for every part
cargo xtask check --scope core    # one part only: core, desktop or frontend
cargo xtask website-check         # the website, and whether docs/ is up to date
cargo xtask release-preflight     # repository policy and release metadata
cargo xtask security              # cargo-deny and npm audit
cargo xtask help                  # the full list of tasks
```

The website is written in `website/` and published from `docs/`, which is generated and not edited by hand:

```sh
node website/build.mjs docs --release
```

## Repository layout

```text
apps/desktop/                      Tauri application and its TypeScript interface
crates/corpuswright-core/          Rust core: extraction, preparation, analysis and export
crates/corpuswright-xtask/         Repository tasks: checks, security, packaging, release
crates/corpuswright-test-support/  Synthetic document fixtures shared by the tests
docs/                              The published website, built from website/
fuzz/                              Fuzz targets: source parsers, tokenisation, project state
scripts/                           Repository policy checks and asset generators
third-party/                       Provenance records: fonts, OCR models, PDFium
website/                           Source of the website
legacy/pyside/                     CorpusAid, the earlier PySide prototype, frozen
```

## Citation

If you use CorpusWright in research or teaching, cite the release you used and report the preparation and analysis settings alongside it. [`CITATION.cff`](CITATION.cff) is the authoritative record, and the **Cite this repository** menu on GitHub turns it into APA and BibTeX.

## Licence

CorpusWright is released under the [MIT licence](LICENSE). Bundled components keep their own licences, some of them ShareAlike, and are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
