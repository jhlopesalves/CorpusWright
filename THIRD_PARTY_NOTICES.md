# Third-party notices

CorpusWright itself is licensed under the MIT License (see `LICENSE`).
The following bundled third-party components are subject to their own
licences.

## PDFium native library

- **Component:** PDFium rendering engine (native library)
- **Source:** [bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries),
  release [`chromium/7869`](https://github.com/bblanchon/pdfium-binaries/releases/tag/chromium/7869)
  (tag commit `9c061bee16814c28de781335b13d5dbd3a089b39`, PDFium
  `150.0.7869.0`), built from Google's
  [PDFium](https://pdfium.googlesource.com/pdfium/) project
- **Licence:** PDFium is BSD-3-Clause; the binary distribution repository is
  MIT-licensed and its archives include notices for bundled third-party code
- **Windows DLL SHA-256:**
  `e472f04b57181946ca1e52fa34086079599d9b733164e7ab05179b03f4d3ddcc`
- **Location in repository:**
  `apps/desktop/src-tauri/resources/ocr/pdfium.dll`
- **Reproducibility manifest:** `third-party/pdfium.json` records the exact
  release asset, archive checksum and extracted-library checksum for Windows
  x64, Linux x64, macOS x64 and macOS arm64

## Ocrs pre-trained OCR models

- **Component:** Ocrs text-detection and text-recognition RTen models
- **Source:** `https://github.com/robertknight/ocrs`, release `ocrs-v0.12.2`
  (commit `2dbc1f840e47d45630ef6060499138bf597a9f65`)
- **Training source:** `https://github.com/robertknight/ocrs-models`; the model
  card identifies HierText and synthetic training data
- **Licence:** Creative Commons Attribution-ShareAlike 4.0 International
  (CC BY-SA 4.0)
- **Attribution:** Ocrs pre-trained models by Robert Knight
- **Detection model SHA-256:**
  `f15cfb56bd02c4bf478a20343986504a1f01e1665c2b3a0ad66340f054b1b5ca`
- **Recognition model SHA-256:**
  `e484866d4cce403175bd8d00b128feb08ab42e208de30e42cd9889d8f1735a6e`
- **Locations:** `apps/desktop/src-tauri/resources/ocr/text-detection.rten`
  and `apps/desktop/src-tauri/resources/ocr/text-recognition.rten`
- **Reproducibility manifest:** `third-party/ocr-models.json` records the
  authoritative URLs, S3 version identifiers, ETags, sizes, checksums and
  exact upstream refs

## UDPipe Universal Dependencies 2.1 models

- **Component:** UDPipe Universal Dependencies 2.1 models
- **Source:** `https://github.com/bnosac/udpipe.models.ud`
- **Location in repository:** `apps/desktop/src-tauri/resources/udpipe/`
- **Source licence note:** bnosac states that the models in this repository
  are released under licences that allow commercial usage, and that each
  model's licence is specified in its corresponding `src/<treebank>/LICENSE`
  file.
- **Bundled models:**
  - `english-ud-2.1-20180111.udpipe`
    - Treebank: Universal Dependencies English Web Treebank
      (`UD_English`, later renamed to `UD_English-EWT`)
    - Model licence: Creative Commons Attribution-ShareAlike 4.0
      International (CC BY-SA 4.0)
    - SHA-256:
      `20432a6f87b1f258927207b8fbd2dc21ebff9722b381b7a36cef34c8c9a380dc`
  - `french-sequoia-ud-2.1-20180111.udpipe`
    - Treebank: Universal Dependencies French Sequoia
      (`UD_French-Sequoia`)
    - Model licence: Lesser General Public License For Linguistic Resources
      (LGPL-LR)
    - SHA-256:
      `d8f3ebb24b00a094b7fe23354730ca55900ad5de4cc07f710025aef949f454f4`
  - `portuguese-ud-2.1-20180111.udpipe`
    - Treebank: Universal Dependencies Portuguese Bosque
      (`UD_Portuguese`, later renamed to `UD_Portuguese-Bosque`)
    - Model licence: Creative Commons Attribution-ShareAlike 4.0
      International (CC BY-SA 4.0)
    - SHA-256:
      `476c5d0d3f435449a4d42629259d0925dfdcd4da71f9175b88e892a6d09d4345`
- **Model build attribution:** bnosac credits the `udpipe` R package, fastText
  word-vector work by Bojanowski, Grave, Joulin and Mikolov, as well as the
  corresponding Universal Dependencies treebanks for the model builds.

## Bundled fonts

- **Components:** Application and website font files under
  `apps/desktop/src/assets/fonts/` and `docs/assets/fonts/`
- **Sources:** Google Fonts, Inter, IBM Plex, JetBrains Mono, Adobe Source Sans,
  Adobe Source Serif, Adobe Source Code Pro and SIL Gentium
- **Licence:** SIL Open Font License 1.1
- **Provenance manifest:** `third-party/fonts.json` records every bundled font's
  SHA-256, exact upstream path, source repository and immutable commit or
  release
- **Licence texts:** `third-party/fonts/licenses/` retains the applicable
  upstream copyright, Reserved Font Name and OFL terms
- **Wright public-site typefaces:** Manrope 4.505, Source Sans 3 3.052
  (upright and italic) and Source Code Pro 1.026 Variable (upright) are served
  as local WOFF2 subsets. The Adobe subsets are named Wright Reading and
  Wright Code to respect the upstream Reserved Font Name. Their original
  notices accompany the subsets in `docs/assets/fonts/wright/`.
- **Application title typeface:** Newsreader 1.003 (roman, variable), from
  Google Fonts, is bundled unmodified with its full character set.
- **Footer typeface:** Newsreader 1.003 (regular, optical size 20), from
  Google Fonts, is served as a local WOFF2 subset containing the characters
  of the maintainer’s name. Its OFL notice accompanies the subset in
  `docs/assets/fonts/`.

## stopwords-iso

- **Component:** Multilingual stopword lists (English, French, Portuguese)
- **Source:**
  - `https://github.com/stopwords-iso/stopwords-en` (Commit: `ccc8898188850d8fb019d5f69c14a6635c3bd115`)
  - `https://github.com/stopwords-iso/stopwords-fr` (Commit: `069f556be89f2f08de2f1b8313084bb4610f30b4`)
  - `https://github.com/stopwords-iso/stopwords-pt` (Commit: `84249b7ca37005f8cd19df70d86f44dc1f1936a5`)
- **Licence:** MIT
- **Location in repository:** `crates/corpuswright-core/resources/stopwords/`
- **Retrieval Date:** 2026-07-03

## Browser playground corpora

- **Component:** Records of the texts offered in the browser playground:
  American English (OANC), English on the web (AMALGUM), US presidents,
  Brazilian Portuguese (Carolina), British English, Machado de Assis and
  Brazilian speech (C-ORAL-BRASIL I, and the formal and telephone parts of
  C-ORAL-BRASIL II)
- **Licence:** None of these texts is covered by CorpusWright's MIT licence.
  Each corpus keeps its own licence, stated in its `NOTICE.txt`, and each
  text its own licence and credit line, recorded in its `texts.csv`. Some are
  non-commercial (CC BY-NC 2.0, CC BY-NC-SA 3.0 and 4.0) and some ShareAlike.
- **Location in repository:** `third-party/playground-corpora/`
- **Rights record:** `third-party/playground-corpora/catalogue.json` gives each
  corpus's source, licence, status and conditions; `excluded.csv` lists the
  texts left out and why; `amalgum-fiction-rights.csv` records whether each
  AMALGUM fiction text is free in Brazil on 1 January 2027
- **Held:** a corpus or text marked held, awaiting files or excluded is not
  published. `scripts/check-playground-corpora.cjs` checks the records.
