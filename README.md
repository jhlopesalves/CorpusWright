# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/mark-small-dark.svg"><img src="docs/assets/mark-small-light.svg" alt="" width="34" height="34"></picture> CorpusWright

[![CI](https://img.shields.io/github/actions/workflow/status/jhlopesalves/CorpusWright/ci.yml?branch=main&label=CI&labelColor=222b36)](https://github.com/jhlopesalves/CorpusWright/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/jhlopesalves/CorpusWright?include_prereleases&label=release&labelColor=222b36&color=016cd6)](https://github.com/jhlopesalves/CorpusWright/releases)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-536171?labelColor=222b36)](LICENSE)

**Open-source software for quantitative corpus linguistics.**

Corpus preparation, concordance, collocation, frequency and dispersion, n-grams and keyness. Phrases and groups of texts are compared with confidence intervals. The measures are defined in [Methods](https://jhlopesalves.com/CorpusWright/concepts/overview.html), and their tests are in [Validation](https://jhlopesalves.com/CorpusWright/concepts/validation.html).

CorpusWright is free, on the desktop and in the browser.

<a href="https://jhlopesalves.com/CorpusWright/playground/"><img src="docs/assets/pictures/open-playground.svg" height="64" alt="Open Playground, in the browser"></a>

[Download](https://github.com/jhlopesalves/CorpusWright/releases) |
[Guide](https://jhlopesalves.com/CorpusWright/quick-start.html) |
[Methods](https://jhlopesalves.com/CorpusWright/concepts/overview.html) |
[Citation](#citation)

<img src="docs/assets/pictures/map.webp" width="100%" alt="The Corpus screen for a corpus of British English. A map places each type by frequency and by DP: the, of and to at the top right, frequent and evenly dispersed; vat and palliative lower down, concentrated in few texts.">

<sub>Types with ten or more occurrences in 522 British English texts, by frequency and dispersion (DP).</sub>

Cleaning changes the text that is counted. CorpusWright keeps the preparation, the statistics and the texts together: exclusions are marked in the original text, each measure is given with its formula and its calculation on the corpus, and each type in the frequency list opens its occurrences.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/text-path-dark.svg">
  <img src="docs/assets/pictures/text-path-light.svg" width="100%" alt="Source files give the original text, by extraction or OCR. Exclusions and cleaning rules give the processed text, which supplies Corpus, Words, Search and N-grams. A dashed arrow returns from Search and N-grams to the processed text.">
</picture>

<sub>From the source files to the analysis. Dashed arrow: each concordance line opens a longer passage of its text.</sub>

## Playground

The [Playground](https://jhlopesalves.com/CorpusWright/playground/) opens built-in corpora in the browser, without an account or an installation. Its page lists them, with the contents, the size, the source, the licence and the citation of each. Some licences exclude commercial use.

Corpus, Words, Search, N-grams and Keyness use the desktop application’s analysis core. Each corpus has its map of frequency and dispersion, its frequency list by word, lemma, part of speech or stem, its concordance lines, collocates and recurrent sequences, and the key words and key parts of speech of its subcorpora.

<a href="https://jhlopesalves.com/CorpusWright/playground/#machado/search/olhos/lines"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/playground-dark.webp">
  <img src="docs/assets/pictures/playground-light.webp" width="100%" alt="The Playground with the works of Machado de Assis. Concordance of olhos, sorted by right context: 3,965 occurrences in 210 of 246 texts.">
</picture></a>

Plain text, HTML and Word files can be analysed in the browser without uploading them. The files and the extracted texts each have a total limit of 30 MB. HTML markup is removed, and detected speaker labels can be excluded from the counts. PDF files, OCR, other preparation rules and annotation of local texts require the desktop application.

## Desktop application

### Prepare

Text, HTML, Word and PDF files, with OCR for scanned pages. Repeated passages are listed as candidates for exclusion, and each cleaning rule shows the lines it affects. Source files are never modified, and corpus files are processed on the computer.

OCR reads English, Portuguese and French, on the computer. It may replace an old or unusual spelling with a modern one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/prepare-dark.webp">
  <img src="docs/assets/pictures/prepare-light.webp" width="100%" alt="Prepare with fourteen books. A notice repeated in all fourteen texts is excluded and appears struck through in the original text.">
</picture>

### Corpus

Text length, vocabulary, frequency and dispersion of the whole corpus, and the size of its subcorpora. A panel beside each figure gives the formula, the calculation, the limits and the reference.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/corpus-dark.webp">
  <img src="docs/assets/pictures/corpus-light.webp" width="100%" alt="The frequency spectrum of the British English corpus beside its method: formula, values for this corpus, symbols and calculation.">
</picture>

### Words

Frequency list by word, lemma, part of speech or stem, with range, Gries's DP and the occurrences in each subcorpus. Lemmas and parts of speech are available for English, French and Portuguese.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/words-dark.webp">
  <img src="docs/assets/pictures/words-light.webp" width="100%" alt="The frequency list without stopwords: yeah, time, people, uh, hon, government. Each type has its frequency, number of texts, DP and occurrences by subcorpus.">
</picture>

### Search

Concordance lines for a word or phrase, sorted by left or right context. Collocates and dispersion by text are computed from the same occurrences.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/search-dark.webp">
  <img src="docs/assets/pictures/search-light.webp" width="100%" alt="Concordance of sort of, sorted by left context: 683 occurrences in 113 of 522 texts, most of them in meetings.">
</picture>

### N-grams

Up to six words or phrases compared by frequency, with 95% confidence intervals, by dispersion and by neighbouring words. Without a query, the recurrent sequences of two to five words.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/ngrams-dark.webp">
  <img src="docs/assets/pictures/ngrams-light.webp" width="100%" alt="Kind of and sort of compared by frequency: 555 and 683 occurrences in the whole corpus, with 95% intervals, and their occurrences in six subcorpora, each with the number expected from its tokens.">
</picture>

### Keyness

Two groups of texts compared by their words and by their parts of speech. The comparison includes occurrences in every text, with a rate ratio and a 95% interval where available.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/keywords-dark.webp">
  <img src="docs/assets/pictures/keywords-light.webp" width="100%" alt="Fiction against Non-fiction books: 243 key words among 3,160. The word yes is chosen, 14 times more frequent in Fiction, and its ratio lies outside those of 2,000 shuffles of the texts.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pictures/keyness-parts-dark.webp">
  <img src="docs/assets/pictures/keyness-parts-light.webp" width="100%" alt="Fiction against Non-fiction books by part of speech. Fiction has 18,870 pronouns and 12,186 verbs above the number expected, and 14,441 nouns below it. Beside the bars, the ratio of the rates and the pronouns of every text.">
</picture>

### Export

Results from Corpus, Words, Search, N-grams and Keyness, as a Word document with a short explanatory note, or as an Excel workbook or CSV data with a record of the analysis and its settings.

## Measures

| Measure | Definition used | Reference |
| :--- | :--- | :--- |
| Dispersion | Unnormalised deviation of proportions | Gries, 2008; Lijffijt & Gries, 2012 |
| Lexical diversity | Moving-average type-token ratio and measure of textual lexical diversity | Covington & McFall, 2010; McCarthy & Jarvis, 2010 |
| Collocation | Association within a context window | Evert, 2008; Hardie, 2014 |
| Key words | Negative binomial likelihood ratio and comparison of rates between texts, adjusted for the number of words compared ([tested limits](https://jhlopesalves.com/CorpusWright/concepts/validation.html#validation-key)); ratio of rates, observed or shrunken | Church & Gale, 1995; Benjamini & Hochberg, 1995; Stephens, 2017 |
| Key parts of speech | Occurrences above or below those expected, and ratio of rates with a jackknife interval over the texts | Efron & Stein, 1981; Benjamini & Hochberg, 1995 |
| N-grams | Confidence intervals from the variation between texts, and association between adjacent words | Evert, 2006; Williams, 2000; Rychlý, 2008 |
| Concentration | Effective document count and entropy-equivalent vocabulary size | Hill, 1973; Shannon, 1948 |
| Vocabulary | Frequency spectrum, rank and frequency, and vocabulary growth over all orders of the texts | Baayen, 2001; Clauset, Shalizi & Newman, 2009; Colwell, Mao & Chang, 2004 |

[Methods](https://jhlopesalves.com/CorpusWright/concepts/overview.html) gives the calculation of each measure and the limits on its interpretation.

## Installation

CorpusWright is in public beta. Interfaces, project formats and behaviour may change between releases. A backup of the project folder protects its data before an update.

| System | Package |
| :--- | :--- |
| macOS 10.15 or later, on Apple silicon | `.dmg` |
| macOS 10.15 or later, on Intel | `.dmg` |
| Windows x64 | `.exe` |
| Ubuntu 22.04 and 24.04, x86_64 | `.deb` |

The packages are in [GitHub Releases](https://github.com/jhlopesalves/CorpusWright/releases). The macOS packages are not notarised and the Windows installer is not signed. Both systems may show a warning before the first launch. On Ubuntu, the package is installed with `sudo apt install ./file.deb`. Other distributions require a build from source, described in [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Citation

Publications that use CorpusWright should cite the software and the version used, and report the preparation and analysis settings. [`CITATION.cff`](CITATION.cff) is the machine-readable record. **Cite this repository**, on GitHub, gives it in APA and BibTeX.

## Contributing

Faults and requests are recorded in [Issues](https://github.com/jhlopesalves/CorpusWright/issues). [`CONTRIBUTING.md`](CONTRIBUTING.md) describes the build, the checks and the layout of the repository.

## Licence

CorpusWright is free software under the [MIT licence](LICENSE). The components distributed with it keep their own licences, some of them ShareAlike, and are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
