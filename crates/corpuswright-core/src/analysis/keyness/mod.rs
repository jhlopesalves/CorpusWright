//! Corpus comparison with the text as the statistical unit.

#[cfg(feature = "benchmark")]
mod benchmark;
mod chance;
#[cfg(feature = "benchmark")]
pub use benchmark::{BenchmarkVocabulary, BenchmarkVocabularyBuilder};
mod model;
mod parts;

pub use chance::{
    KeynessBand, KeynessChanceResult, KeynessChanceWork, KeynessShuffleResult, query_keyness_chance,
};
pub use parts::{
    KeynessPartQuery, KeynessPartResult, KeynessPartWord, KeynessPartsGroup, KeynessPartsQuery,
    KeynessPartsResult, KeynessPartsRow, query_keyness_part, query_keyness_parts,
};
mod shrink;
pub(in crate::analysis) use parts::{
    compare as jackknife_compare, rate as jackknife_rate, student_limit,
};

use super::build::{AnalysisCorpus, AnalysisDocumentSelection};
use super::distribution::selected_document_mask;
use super::document_groups::query_document_groups;
use super::frequency::{FrequencyTokenClass, token_matches_class};
use super::ngrams::measures::deviation_of_proportions;
use super::shared::{StopwordLanguage, stopword_matches};
use crate::CancellationToken;
use crate::text::tokenisation::type_key;
use model::{Cell, Exposure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use ts_rs::TS;

const MIN_OCCURRENCES: u64 = 20;
const MIN_TEXTS: usize = 5;
const KEY_THRESHOLD: f64 = 0.01;
const MIN_MARKING_TEXTS: usize = 20;
const MAX_MARKING_TEXTS: usize = 160;
const MAX_MARKING_RATIO: usize = 4;

/// The group sizes for which the comparison met the prespecified validation limits.
fn marking_available(a: usize, b: usize) -> bool {
    let (smaller, larger) = (a.min(b), a.max(b));
    smaller >= MIN_MARKING_TEXTS
        && larger <= MAX_MARKING_TEXTS
        && larger <= smaller.saturating_mul(MAX_MARKING_RATIO)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessQuery {
    pub a: AnalysisDocumentSelection,
    /// None compares with every text not in A.
    pub b: Option<AnalysisDocumentSelection>,
    pub token_class: FrequencyTokenClass,
    pub language: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessGroup {
    pub texts: usize,
    /// Selected texts with positive token exposure.
    pub contributing_texts: usize,
    #[ts(type = "number")]
    pub tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessSide {
    #[ts(type = "number")]
    pub occurrences: u64,
    pub texts: usize,
    pub dp: Option<f64>,
    pub random_dp: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessRow {
    pub word: String,
    pub a: KeynessSide,
    pub b: KeynessSide,
    pub evidence: f64,
    /// Absent if the comparison falls outside the calibrated sizes.
    pub adjusted_p: Option<f64>,
    pub is_key: bool,
    /// Fitted occurrences per token, using the alternative likelihood.
    pub fitted_rate_a: f64,
    pub fitted_rate_b: f64,
    pub direction_disagreement: bool,
    pub is_stopword: bool,
    /// Signed log2 rate ratio for the plot, with half an occurrence only for an absent type.
    pub log2_ratio: f64,
    /// Ratio A/B and its interval, absent if either count is zero.
    pub ratio: Option<f64>,
    pub low: Option<f64>,
    pub high: Option<f64>,
    /// Posterior mean and normal-approximation interval on the log2 scale.
    /// Absent when the calibrated input variance is unavailable.
    pub shrunken: Option<f64>,
    pub shrunken_low: Option<f64>,
    pub shrunken_high: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessResult {
    pub a: KeynessGroup,
    pub b: KeynessGroup,
    pub words_compared: usize,
    pub test_available: bool,
    pub key_words: usize,
    pub rows: Vec<KeynessRow>,
}

struct Word {
    name: String,
    cells: Vec<Cell>,
    total: u64,
}

struct Prepared {
    selected: Vec<(usize, bool)>,
    ids: Vec<usize>,
    lengths: Vec<f64>,
    a: Vec<bool>,
    words: Vec<Word>,
}

impl Prepared {
    fn new(
        corpus: &AnalysisCorpus,
        query: &KeynessQuery,
        cancel: &CancellationToken,
    ) -> Result<Self, String> {
        Self::prepare(corpus, query, cancel, None)
    }

    fn prepare(
        corpus: &AnalysisCorpus,
        query: &KeynessQuery,
        cancel: &CancellationToken,
        chosen: Option<&BTreeSet<String>>,
    ) -> Result<Self, String> {
        let (a, na) = selected_document_mask(corpus, &query.a);
        let b = query.b.as_ref().map_or_else(
            || a.iter().map(|v| !v).collect::<Vec<_>>(),
            |b| selected_document_mask(corpus, b).0,
        );
        if a.iter().zip(&b).any(|(&a, &b)| a && b) {
            return Err("The two groups must not share texts.".into());
        }
        if na < 2 || b.iter().filter(|v| **v).count() < 2 {
            return Err("Each group needs at least two texts.".into());
        }
        let mut ids = Vec::new();
        let mut side = Vec::new();
        let mut lengths = Vec::new();
        let mut lookup = vec![None; corpus.document_count()];
        let mut selected = Vec::new();
        for (id, &first) in a.iter().enumerate() {
            if first || b[id] {
                selected.push((id, first));
                if corpus.documents[id].summary.token_count == 0 {
                    continue;
                }
                lookup[id] = Some(ids.len());
                ids.push(id);
                side.push(first);
                lengths.push(corpus.documents[id].summary.token_count as f64);
            }
        }
        let split = Split::new(&lengths, &side);
        if split.a.tokens == 0 || split.b.tokens == 0 {
            return Err("Each group needs tokens.".into());
        }
        let mut by_word = BTreeMap::<String, Vec<Cell>>::new();
        for term in &corpus.surface_terms {
            if cancel.is_cancelled() {
                return Err("Key words request was cancelled.".into());
            }
            let key = type_key(&term.token, true);
            if chosen.is_some_and(|words| !words.contains(&key))
                || !token_matches_class(&key, query.token_class)
            {
                continue;
            }
            let cells = by_word.entry(key).or_default();
            for &(id, count) in &term.document_counts {
                if let Some(index) = lookup[id] {
                    cells.push(Cell { text: index, count });
                }
            }
        }
        let words = by_word
            .into_iter()
            .filter_map(|(name, mut cells)| {
                let total = cells.iter().map(|c| c.count).sum();
                if total < MIN_OCCURRENCES || cells.len() < MIN_TEXTS {
                    return None;
                }
                cells.sort_unstable_by_key(|c| c.text);
                let mut merged: Vec<Cell> = Vec::with_capacity(cells.len());
                for cell in cells {
                    if let Some(prior) = merged.last_mut().filter(|p| p.text == cell.text) {
                        prior.count += cell.count;
                    } else {
                        merged.push(cell);
                    }
                }
                (merged.len() >= MIN_TEXTS).then_some(Word {
                    name,
                    cells: merged,
                    total,
                })
            })
            .collect();
        Ok(Self {
            selected,
            ids,
            lengths,
            a: side,
            words,
        })
    }
}

/// One assignment of the same texts to two disjoint groups. Maps sparse cells to group-local
/// offsets without building a word-by-text matrix.
struct Split<'a> {
    all: Exposure<'a>,
    a_lengths: Vec<f64>,
    b_lengths: Vec<f64>,
    a: KeynessGroup,
    b: KeynessGroup,
    index: Vec<(bool, usize)>,
}

impl<'a> Split<'a> {
    fn new(lengths: &'a [f64], side: &[bool]) -> Self {
        let mut a_lengths = Vec::new();
        let mut b_lengths = Vec::new();
        let index = lengths
            .iter()
            .zip(side)
            .map(|(&t, &first)| {
                let dest = if first {
                    &mut a_lengths
                } else {
                    &mut b_lengths
                };
                let i = dest.len();
                dest.push(t);
                (first, i)
            })
            .collect();
        let group = |v: &[f64]| KeynessGroup {
            texts: v.len(),
            contributing_texts: v.len(),
            tokens: v.iter().sum::<f64>() as u64,
        };
        Self {
            all: Exposure::new(lengths),
            a: group(&a_lengths),
            b: group(&b_lengths),
            a_lengths,
            b_lengths,
            index,
        }
    }

    fn partition(&self, word: &Word) -> (Vec<Cell>, Vec<Cell>, u64, u64) {
        let mut a = Vec::new();
        let mut b = Vec::new();
        let mut count_a = 0;
        for cell in &word.cells {
            let (first, text) = self.index[cell.text];
            let dest = if first {
                count_a += cell.count;
                &mut a
            } else {
                &mut b
            };
            dest.push(Cell {
                text,
                count: cell.count,
            });
        }
        (a, b, count_a, word.total - count_a)
    }

    fn fit(&self, word: &Word, a: &[Cell], b: &[Cell], ca: u64, cb: u64) -> (f64, f64, f64, f64) {
        let base = model::baseline(&self.all, &word.cells, word.total);
        model::fitted_rates(
            &base,
            [
                &Exposure {
                    lengths: &self.a_lengths,
                    total: self.a.tokens as f64,
                },
                &Exposure {
                    lengths: &self.b_lengths,
                    total: self.b.tokens as f64,
                },
            ],
            [a, b],
            [ca, cb],
        )
    }
}

fn side_summary(cells: &[Cell], lengths: &[f64], count: u64, tokens: u64) -> KeynessSide {
    KeynessSide {
        occurrences: count,
        texts: cells.len(),
        random_dp: None,
        dp: deviation_of_proportions(
            count,
            tokens,
            cells.iter().map(|c| (c.count, lengths[c.text] as u64)),
        ),
    }
}

const MIN_INTERVAL_TEXTS: usize = 5;

/// The reserved AMALGUM split at five texts versus the rest failed the
/// frozen coverage criterion. Withhold the regime below the next tested
/// size rather than choosing a new interval on the reserved texts.
fn ratio_interval_available(a: usize, b: usize) -> bool {
    let (smaller, larger) = (a.min(b), a.max(b));
    smaller >= MIN_INTERVAL_TEXTS && !(smaller < 10 && larger >= 3 * smaller)
}

fn interval_rate(cells: &[Cell], lengths: &[f64]) -> Option<parts::Rate> {
    if lengths.len() < MIN_INTERVAL_TEXTS {
        return None;
    }
    let mut counts = vec![0; lengths.len()];
    for cell in cells {
        counts[cell.text] = cell.count;
    }
    let tokens = lengths.iter().map(|&x| x as u64).collect::<Vec<_>>();
    parts::rate(&counts, &tokens)
}

fn plot_ratio(ca: u64, cb: u64, ta: u64, tb: u64) -> f64 {
    ((ca as f64).max(0.5) / ta as f64 / ((cb as f64).max(0.5) / tb as f64)).log2()
}

/// Conservative reference for the square root of the likelihood ratio.
/// The cap is selected on development material; this is not an exact t statistic.
#[cfg(any(test, feature = "benchmark"))]
fn reference_p(evidence: f64, a: usize, b: usize) -> Option<f64> {
    let (smaller, larger) = (a.min(b), a.max(b));
    // The reserved AMALGUM 20-versus-rest test could not meet the
    // fixed upper Wilson limit. Withhold that regime without tuning.
    ((2..=40).contains(&smaller) && !((20..40).contains(&smaller) && larger >= 3 * smaller))
        .then(|| parts::student_p(evidence.max(0.0).sqrt(), (smaller - 1).min(19) as f64))
}

/// Compare exact observed cross-products, not a pseudocount or rounded ratio.
fn opposing_direction(ca: u64, cb: u64, ta: u64, tb: u64, fitted_a: f64, fitted_b: f64) -> bool {
    let observed = (u128::from(ca) * u128::from(tb)).cmp(&(u128::from(cb) * u128::from(ta)));
    matches!(
        (observed, fitted_a.partial_cmp(&fitted_b)),
        (std::cmp::Ordering::Less, Some(std::cmp::Ordering::Greater))
            | (std::cmp::Ordering::Greater, Some(std::cmp::Ordering::Less))
    )
}

fn row(
    word: &Word,
    split: &Split<'_>,
    lang: StopwordLanguage,
) -> (KeynessRow, Option<shrink::Estimate>, f64) {
    let (a, b, ca, cb) = split.partition(word);
    let rates = ratio_interval_available(split.a.texts, split.b.texts)
        .then(|| interval_rate(&a, &split.a_lengths).zip(interval_rate(&b, &split.b_lengths)))
        .flatten();
    let interval = rates.as_ref().and_then(|(a, b)| parts::compare(a, b));
    let (evidence, fitted_rate_a, fitted_rate_b, _) = split.fit(word, &a, &b, ca, cb);
    // The maximum of the two references is corrected over every eligible type.
    // An absent or undefined rate comparison contributes one to the family.
    let marking_p = interval
        .as_ref()
        .map_or(1.0, |comparison| comparison.p.max(model::p_value(evidence)));
    let log2 = plot_ratio(ca, cb, split.a.tokens, split.b.tokens);
    let ratio = (ca != 0 && cb != 0).then(|| log2.exp2());
    let estimate = interval
        .as_ref()
        .and(rates.as_ref())
        .map(|(a, b)| shrink::Estimate {
            log2_ratio: log2,
            variance: (a.variance + b.variance) / std::f64::consts::LN_2.powi(2),
        });
    (
        KeynessRow {
            word: word.name.clone(),
            a: side_summary(&a, &split.a_lengths, ca, split.a.tokens),
            b: side_summary(&b, &split.b_lengths, cb, split.b.tokens),
            evidence,
            adjusted_p: None,
            is_key: false,
            fitted_rate_a,
            fitted_rate_b,
            direction_disagreement: opposing_direction(
                ca,
                cb,
                split.a.tokens,
                split.b.tokens,
                fitted_rate_a,
                fitted_rate_b,
            ),
            is_stopword: stopword_matches(&word.name, lang),
            log2_ratio: log2,
            ratio,
            low: interval.as_ref().map(|v| v.low),
            high: interval.as_ref().map(|v| v.high),
            shrunken: None,
            shrunken_low: None,
            shrunken_high: None,
        },
        estimate,
        marking_p,
    )
}

/// Compare all eligible types, then correct and shrink over that same family.
pub struct KeynessWork {
    prepared: Prepared,
    language: StopwordLanguage,
    rows: Vec<KeynessRow>,
    estimates: Vec<Option<shrink::Estimate>>,
    marking_p: Vec<f64>,
    finished: bool,
}

impl KeynessWork {
    pub fn new(
        corpus: &AnalysisCorpus,
        query: &KeynessQuery,
        cancel: &CancellationToken,
    ) -> Result<Self, String> {
        let prepared = Prepared::new(corpus, query, cancel)?;
        let capacity = prepared.words.len();
        Ok(Self {
            prepared,
            language: StopwordLanguage::from_subtag(query.language.as_deref()),
            rows: Vec::with_capacity(capacity),
            estimates: Vec::with_capacity(capacity),
            marking_p: Vec::with_capacity(capacity),
            finished: false,
        })
    }

    /// Evaluate a bounded batch of types. Apply correction and shrinkage to the complete set.
    pub fn step(
        &mut self,
        limit: usize,
        cancel: &CancellationToken,
    ) -> Result<Option<KeynessResult>, String> {
        if cancel.is_cancelled() {
            return Err("Key words request was cancelled.".into());
        }
        if self.finished {
            return Err("The Key words comparison has finished.".into());
        }
        let prepared = &self.prepared;
        let split = Split::new(&prepared.lengths, &prepared.a);
        let start = self.rows.len();
        let end = start.saturating_add(limit.max(1)).min(prepared.words.len());
        let calculate = |word: &Word| {
            if cancel.is_cancelled() {
                Err("Key words request was cancelled.".to_string())
            } else {
                Ok(row(word, &split, self.language))
            }
        };
        #[cfg(not(target_arch = "wasm32"))]
        let results: Result<Vec<_>, _> = {
            use rayon::prelude::*;
            prepared.words[start..end]
                .par_iter()
                .map(calculate)
                .collect()
        };
        #[cfg(target_arch = "wasm32")]
        let results: Result<Vec<_>, _> = prepared.words[start..end].iter().map(calculate).collect();
        for (row, estimate, p) in results? {
            self.rows.push(row);
            self.estimates.push(estimate);
            self.marking_p.push(p);
        }
        if end < prepared.words.len() {
            return Ok(None);
        }
        self.finished = true;
        let mut rows = std::mem::take(&mut self.rows);
        let estimates = std::mem::take(&mut self.estimates);
        let test_available = marking_available(split.a.texts, split.b.texts);
        let adjusted = model::adjust(&std::mem::take(&mut self.marking_p));
        let available = estimates.iter().flatten().copied().collect::<Vec<_>>();
        let mut fitted = shrink::shrink(&available).into_iter();
        let posterior = estimates.iter().map(|v| v.and_then(|_| fitted.next()));
        let mut random_a = super::dispersion_reference::RandomDispersion::new(
            split.a_lengths.iter().map(|length| *length as u64),
        );
        let mut random_b = super::dispersion_reference::RandomDispersion::new(
            split.b_lengths.iter().map(|length| *length as u64),
        );
        for ((r, p), s) in rows.iter_mut().zip(adjusted).zip(posterior) {
            if cancel.is_cancelled() {
                return Err("Key words request was cancelled.".into());
            }
            r.a.random_dp = random_a.mean(r.a.occurrences);
            r.b.random_dp = random_b.mean(r.b.occurrences);
            r.adjusted_p = test_available.then_some(p);
            r.is_key = r.adjusted_p.is_some_and(|q| q < KEY_THRESHOLD)
                && r.a.occurrences > 0
                && r.b.occurrences > 0
                && !r.direction_disagreement;
            r.shrunken = s.map(|v| v.mean);
            r.shrunken_low = s.map(|v| v.low);
            r.shrunken_high = s.map(|v| v.high);
        }
        if cancel.is_cancelled() {
            return Err("Key words request was cancelled.".into());
        }
        rows.sort_unstable_by(|a, b| {
            b.evidence
                .total_cmp(&a.evidence)
                .then_with(|| {
                    (b.a.occurrences + b.b.occurrences).cmp(&(a.a.occurrences + a.b.occurrences))
                })
                .then_with(|| a.word.cmp(&b.word))
        });
        Ok(Some(KeynessResult {
            test_available,
            a: KeynessGroup {
                texts: prepared.selected.iter().filter(|(_, first)| *first).count(),
                ..split.a
            },
            b: KeynessGroup {
                texts: prepared
                    .selected
                    .iter()
                    .filter(|(_, first)| !*first)
                    .count(),
                ..split.b
            },
            words_compared: rows.len(),
            key_words: rows.iter().filter(|r| r.is_key).count(),
            rows,
        }))
    }
}

pub fn query_keyness(
    corpus: &AnalysisCorpus,
    query: &KeynessQuery,
    cancel: &CancellationToken,
) -> Result<KeynessResult, String> {
    KeynessWork::new(corpus, query, cancel)?
        .step(usize::MAX, cancel)?
        .ok_or_else(|| "Key words comparison did not finish.".to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessWordQuery {
    pub comparison: KeynessQuery,
    pub word: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessTextCount {
    pub id: usize,
    pub title: String,
    #[ts(type = "number")]
    pub occurrences: u64,
    #[ts(type = "number")]
    pub tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessSubcorpusCount {
    pub name: Option<String>,
    pub path: Option<String>,
    #[ts(type = "number")]
    pub occurrences: u64,
    #[ts(type = "number")]
    pub tokens: u64,
    pub texts: usize,
    pub expected_occurrences: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessWordResult {
    pub word: String,
    pub a: Vec<KeynessTextCount>,
    pub b: Vec<KeynessTextCount>,
    pub subcorpora: Vec<KeynessSubcorpusCount>,
    pub shuffle: KeynessShuffleResult,
    /// The strongest single deletion resolving opposed fitted and observed directions.
    /// Absent if no single deletion resolves the disagreement.
    pub direction_influence: Option<KeynessTextCount>,
}

/// A single page of count-only text previews. Zero counts are implicit; the
/// number of group texts includes them, preserving the width of each bar.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPreviewsQuery {
    pub comparison: KeynessQuery,
    pub words: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPreview {
    pub word: String,
    #[ts(type = "number[]")]
    pub a: Vec<u64>,
    #[ts(type = "number[]")]
    pub b: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPreviewsResult {
    pub a_texts: usize,
    pub b_texts: usize,
    pub rows: Vec<KeynessPreview>,
}

/// Collect each requested word's nonzero counts in one traversal of the
/// surface terms, without fitting models, collecting titles or shuffling.
pub fn query_keyness_previews(
    corpus: &AnalysisCorpus,
    query: &KeynessPreviewsQuery,
    cancel: &CancellationToken,
) -> Result<KeynessPreviewsResult, String> {
    if query.words.len() > 40 {
        return Err("At most forty words can be previewed at once.".into());
    }
    let keys = query
        .words
        .iter()
        .map(|word| type_key(word, true))
        .collect::<BTreeSet<_>>();
    let prepared = Prepared::prepare(corpus, &query.comparison, cancel, Some(&keys))?;
    let a_texts = prepared.selected.iter().filter(|(_, first)| *first).count();
    let b_texts = prepared.selected.len() - a_texts;
    let mut rows = Vec::with_capacity(prepared.words.len());
    for word in prepared.words {
        if cancel.is_cancelled() {
            return Err("Key words request was cancelled.".into());
        }
        let mut row = KeynessPreview {
            word: word.name,
            a: Vec::new(),
            b: Vec::new(),
        };
        for cell in word.cells {
            if cell.count > 0 {
                if prepared.a[cell.text] {
                    row.a.push(cell.count);
                } else {
                    row.b.push(cell.count);
                }
            }
        }
        row.a.sort_unstable_by(|a, b| b.cmp(a));
        row.b.sort_unstable_by(|a, b| b.cmp(a));
        rows.push(row);
    }
    Ok(KeynessPreviewsResult {
        a_texts,
        b_texts,
        rows,
    })
}

/// Find a text whose removal resolves the disagreement, if one exists.
fn direction_influence(
    prepared: &Prepared,
    word: &Word,
    cancel: &CancellationToken,
) -> Result<Option<usize>, String> {
    let split = Split::new(&prepared.lengths, &prepared.a);
    let (a, b, ca, cb) = split.partition(word);
    let (_, ra, rb, _) = split.fit(word, &a, &b, ca, cb);
    if !opposing_direction(ca, cb, split.a.tokens, split.b.tokens, ra, rb) {
        return Ok(None);
    }
    let original_gap =
        (plot_ratio(ca, cb, split.a.tokens, split.b.tokens) - (ra / rb).log2()).abs();
    let mut best: Option<(usize, f64)> = None;
    for omit in 0..prepared.ids.len() {
        if cancel.is_cancelled() {
            return Err("Key words request was cancelled.".into());
        }
        if (prepared.a[omit] && split.a.texts <= 2) || (!prepared.a[omit] && split.b.texts <= 2) {
            continue;
        }
        let lengths = prepared
            .lengths
            .iter()
            .enumerate()
            .filter_map(|(i, &x)| (i != omit).then_some(x))
            .collect::<Vec<_>>();
        let sides = prepared
            .a
            .iter()
            .enumerate()
            .filter_map(|(i, &x)| (i != omit).then_some(x))
            .collect::<Vec<_>>();
        let cells = word
            .cells
            .iter()
            .filter(|x| x.text != omit)
            .map(|x| Cell {
                text: x.text - usize::from(x.text > omit),
                count: x.count,
            })
            .collect::<Vec<_>>();
        let candidate = Word {
            name: String::new(),
            total: cells.iter().map(|x| x.count).sum(),
            cells,
        };
        let reduced = Split::new(&lengths, &sides);
        if reduced.a.tokens == 0 || reduced.b.tokens == 0 || candidate.total == 0 {
            continue;
        }
        let (a, b, ca, cb) = reduced.partition(&candidate);
        let (_, ra, rb, _) = reduced.fit(&candidate, &a, &b, ca, cb);
        if !opposing_direction(ca, cb, reduced.a.tokens, reduced.b.tokens, ra, rb) {
            let gap = if ra > 0.0 && rb > 0.0 {
                (plot_ratio(ca, cb, reduced.a.tokens, reduced.b.tokens) - (ra / rb).log2()).abs()
            } else {
                0.0
            };
            let improvement = original_gap - gap;
            if best.is_none_or(|(_, prior)| improvement > prior) {
                best = Some((prepared.ids[omit], improvement));
            }
        }
    }
    Ok(best.map(|(id, _)| id))
}

/// Return the chosen type's text counts, subcorpus counts and expected counts, and fixed-seed histogram.
/// Only the requested word's sparse cells are collected, with a temporary per-text count vector.
pub fn query_keyness_word(
    corpus: &AnalysisCorpus,
    query: &KeynessWordQuery,
    cancel: &CancellationToken,
) -> Result<KeynessWordResult, String> {
    let key = type_key(&query.word, true);
    let prepared = Prepared::prepare(
        corpus,
        &query.comparison,
        cancel,
        Some(&BTreeSet::from([key.clone()])),
    )?;
    let Some(word) = prepared.words.first() else {
        return Err("The word is not among the compared types.".into());
    };
    let mut counts = vec![0_u64; corpus.document_count()];
    for term in &corpus.surface_terms {
        if type_key(&term.token, true) != key {
            continue;
        }
        for &(id, count) in &term.document_counts {
            counts[id] += count;
        }
    }
    let mut a = Vec::new();
    let mut b = Vec::new();
    for &(id, first) in &prepared.selected {
        let doc = &corpus.documents[id].summary;
        let tokens = doc.token_count;
        let occurrences = counts[id];
        let item = KeynessTextCount {
            id,
            title: doc.relative_path.clone(),
            occurrences,
            tokens,
        };
        if first {
            a.push(item);
        } else {
            b.push(item);
        }
    }
    let order = |a: &KeynessTextCount, b: &KeynessTextCount| {
        b.occurrences
            .cmp(&a.occurrences)
            .then(b.tokens.cmp(&a.tokens))
            .then(a.id.cmp(&b.id))
    };
    a.sort_unstable_by(order);
    b.sort_unstable_by(order);
    let total_occurrences: u64 = counts.iter().sum();
    let total_tokens: u64 = corpus.documents.iter().map(|d| d.summary.token_count).sum();
    let subcorpora = query_document_groups(corpus)
        .into_iter()
        .map(|g| {
            let count: u64 = g.document_ids.iter().map(|&id| counts[id]).sum();
            KeynessSubcorpusCount {
                name: g.name,
                path: g.path,
                occurrences: count,
                tokens: g.token_count,
                texts: g.document_ids.len(),
                expected_occurrences: total_occurrences as f64 * g.token_count as f64
                    / total_tokens as f64,
            }
        })
        .collect();
    let influence = direction_influence(&prepared, word, cancel)?;
    let direction_influence =
        influence.and_then(|id| a.iter().chain(&b).find(|text| text.id == id).cloned());
    let shuffle = chance::word_shuffle(&prepared, word, cancel)?;
    Ok(KeynessWordResult {
        word: key,
        a,
        b,
        subcorpora,
        shuffle,
        direction_influence,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analysis::test_support::corpus_for;

    fn select(ids: Vec<usize>) -> AnalysisDocumentSelection {
        AnalysisDocumentSelection {
            all_documents: false,
            ids,
            excluded_ids: vec![],
        }
    }

    #[test]
    fn empty_selected_texts_cannot_change_inference() {
        for (na, nb) in [(4, 5), (9, 30), (19, 20), (20, 20), (40, 160), (160, 160)] {
            let names = (0..na + nb + 2)
                .map(|i| format!("g/{i:03}.txt"))
                .collect::<Vec<_>>();
            let bodies = (0..na + nb + 2)
                .map(|i| {
                    if i >= na + nb {
                        "!!!".into()
                    } else {
                        let n = (if i < na { 75 } else { 20 }) + i % 5;
                        format!("{}{}", "fox ".repeat(n), "dog ".repeat(100 - n))
                    }
                })
                .collect::<Vec<String>>();
            let sources = names
                .iter()
                .zip(&bodies)
                .map(|(n, t)| (n.as_str(), t.as_str()))
                .collect::<Vec<_>>();
            let corpus = corpus_for(&sources);
            let cancel = CancellationToken::new();
            let ask = |a, b| KeynessQuery {
                a: select(a),
                b: Some(select(b)),
                token_class: FrequencyTokenClass::Alphabetic,
                language: Some("en".into()),
            };
            let a = (0..na).collect::<Vec<_>>();
            let b = (na..na + nb).collect::<Vec<_>>();
            let q = ask(a.clone(), b.clone());
            let original = query_keyness(&corpus, &q, &cancel).unwrap();
            for (pad_a, pad_b) in [(true, false), (false, true), (true, true)] {
                let (mut a, mut b) = (a.clone(), b.clone());
                if pad_a {
                    a.push(na + nb);
                }
                if pad_b {
                    b.push(na + nb + 1);
                }
                let q2 = ask(a, b);
                let mut padded = query_keyness(&corpus, &q2, &cancel).unwrap();
                assert_eq!(padded.a.texts, na + usize::from(pad_a));
                assert_eq!(padded.b.texts, nb + usize::from(pad_b));
                assert_eq!(
                    (padded.a.contributing_texts, padded.b.contributing_texts),
                    (na, nb)
                );
                padded.a.texts = na;
                padded.b.texts = nb;
                assert_eq!(padded, original);
                if na == 19 {
                    let detail = |q| {
                        query_keyness_word(
                            &corpus,
                            &KeynessWordQuery {
                                comparison: q,
                                word: "fox".into(),
                            },
                            &cancel,
                        )
                        .unwrap()
                    };
                    let before = detail(q.clone());
                    let after = detail(q2.clone());
                    assert_eq!(before.shuffle, after.shuffle);
                    if pad_a && pad_b {
                        assert_eq!(
                            query_keyness_chance(&corpus, &q, &cancel).unwrap(),
                            query_keyness_chance(&corpus, &q2, &cancel).unwrap()
                        );
                    }
                    assert_eq!(after.a.len(), na + usize::from(pad_a));
                    assert_eq!(after.b.len(), nb + usize::from(pad_b));
                }
            }
        }
    }

    #[test]
    fn a_positive_exposure_without_the_word_is_not_an_empty_text() {
        let names = (0..43).map(|i| format!("g/{i:03}.txt")).collect::<Vec<_>>();
        let bodies = (0..43)
            .map(|i| match i {
                40 | 42 => "!!!".to_string(),
                41 => "dog".to_string(),
                _ => format!("{}{}", "fox ".repeat(30 + i % 4), "dog ".repeat(70 - i % 4)),
            })
            .collect::<Vec<_>>();
        let sources = names
            .iter()
            .zip(&bodies)
            .map(|(n, t)| (n.as_str(), t.as_str()))
            .collect::<Vec<_>>();
        let corpus = corpus_for(&sources);
        let ask = |a, b| KeynessQuery {
            a: select(a),
            b: Some(select(b)),
            token_class: FrequencyTokenClass::Alphabetic,
            language: Some("en".into()),
        };
        let b = (20..40).collect::<Vec<_>>();
        let result = query_keyness(
            &corpus,
            &ask((0..19).chain([41]).collect(), b.clone()),
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(
            (result.a.texts, result.a.contributing_texts, result.a.tokens),
            (20, 20, 1901)
        );
        assert!(result.test_available);
        let empty = query_keyness(&corpus, &ask(vec![40, 42], b), &CancellationToken::new());
        assert_eq!(empty.unwrap_err(), "Each group needs tokens.");
    }

    #[test]
    fn marking_uses_two_references_and_never_marks_an_absent_word() {
        let paths: Vec<String> = (0..40).map(|i| format!("text{i:03}.txt")).collect();
        let bodies: Vec<String> = (0..40)
            .map(|i| {
                let contrast = if i < 20 { 30 + i % 3 } else { 3 + i % 2 };
                let absent = if i < 20 { 10 } else { 0 };
                format!(
                    "{}{}{}",
                    "contrast ".repeat(contrast),
                    "onlyword ".repeat(absent),
                    "filler ".repeat(100 - contrast - absent)
                )
            })
            .collect();
        let texts: Vec<_> = paths
            .iter()
            .zip(&bodies)
            .map(|(p, b)| (p.as_str(), b.as_str()))
            .collect();
        let corpus = corpus_for(&texts);
        let query = KeynessQuery {
            a: select((0..20).collect()),
            b: None,
            token_class: FrequencyTokenClass::Alphabetic,
            language: Some("en".into()),
        };
        let result = query_keyness(&corpus, &query, &CancellationToken::new()).unwrap();
        assert_eq!(result.test_available, marking_available(20, 20));
        let contrast = result.rows.iter().find(|r| r.word == "contrast").unwrap();
        let absent = result.rows.iter().find(|r| r.word == "onlyword").unwrap();
        assert_eq!(contrast.is_key, result.test_available);
        assert!(!absent.is_key);
        assert_eq!(absent.b.occurrences, 0);
        assert_eq!(absent.b.random_dp, None);
        assert!(contrast.a.random_dp.unwrap() < contrast.b.random_dp.unwrap());
        assert!(contrast.a.random_dp.unwrap() > 0.0);
        assert!(contrast.ratio.is_some() && contrast.low.is_some() && contrast.high.is_some());
        assert_eq!(absent.adjusted_p, result.test_available.then_some(1.0));
    }

    #[test]
    fn marking_limits_are_symmetric_and_inclusive() {
        assert!(!marking_available(19, 19));
        assert!(!marking_available(19, 20));
        assert!(!marking_available(20, 19));
        assert!(marking_available(20, 20));
        assert!(marking_available(20, 21));
        assert!(marking_available(20, 79));
        assert!(marking_available(20, 80));
        assert!(!marking_available(20, 81));
        assert!(marking_available(21, 20));
        assert!(marking_available(21, 21));
        assert!(marking_available(40, 160));
        assert!(!marking_available(40, 161));
        assert!(marking_available(79, 20));
        assert!(marking_available(80, 20));
        assert!(!marking_available(81, 20));
        assert!(marking_available(159, 160));
        assert!(marking_available(160, 40));
        assert!(marking_available(160, 159));
        assert!(marking_available(160, 160));
        assert!(!marking_available(160, 161));
        assert!(!marking_available(161, 40));
        assert!(!marking_available(161, 160));
        assert!(!marking_available(161, 161));
        assert!(!marking_available(320, 320));
        assert!(!marking_available(320, 321));
        assert!(!marking_available(321, 320));
        assert!(!marking_available(321, 321));
    }

    #[test]
    fn finite_reference_is_capped_and_withholds_untested_larger_sizes() {
        assert!((reference_p(4.0, 5, 100).unwrap() - 0.11611652351681554).abs() < 1e-12);
        assert_eq!(reference_p(4.0, 20, 20), reference_p(4.0, 40, 100));
        assert_eq!(reference_p(4.0, 41, 100), None);
        assert_eq!(reference_p(4.0, 20, 60), None);
        assert_eq!(reference_p(4.0, 200, 39), None);
        assert!(reference_p(4.0, 40, 120).is_some());
    }

    #[test]
    fn failed_unequal_held_out_regime_is_withheld() {
        assert!(ratio_interval_available(5, 5));
        assert!(!ratio_interval_available(5, 15));
        assert!(!ratio_interval_available(30, 9));
        assert!(ratio_interval_available(10, 40));
    }

    #[test]
    fn calibrated_ratio_interval_and_shrinkage_share_availability() {
        let lengths = vec![100.; 10];
        let cells = (0..10)
            .map(|i| Cell {
                text: i,
                count: if i % 2 == 0 { 2 } else { 6 },
            })
            .collect::<Vec<_>>();
        let word = Word {
            name: "word".into(),
            total: 40,
            cells,
        };
        let split = Split::new(
            &lengths,
            &[
                true, true, true, true, true, false, false, false, false, false,
            ],
        );
        let (r, e, _) = row(&word, &split, StopwordLanguage::English);
        assert!(r.low.is_some() && r.high.is_some() && e.is_some());
        let split = Split::new(
            &lengths,
            &[
                true, true, true, true, false, false, false, false, false, false,
            ],
        );
        let (r, e, _) = row(&word, &split, StopwordLanguage::English);
        assert!(r.ratio.is_some() && r.low.is_none() && e.is_none());
    }

    #[test]
    fn opposite_fitted_and_observed_directions_are_not_rounded() {
        assert!(opposing_direction(12, 8, 200, 100, 0.09, 0.08));
        assert!(opposing_direction(8, 12, 100, 200, 0.07, 0.08));
        assert!(!opposing_direction(12, 6, 200, 100, 0.09, 0.08));
        assert!(!opposing_direction(12, 0, 200, 100, 0.09, 0.0));
    }

    #[test]
    fn preview_counts_match_the_chosen_word_including_zero_texts() {
        let a = "YES yes alpha common ".repeat(8);
        let b = "no beta common ".repeat(9);
        let corpus = corpus_for(&[
            ("/a/1.txt", &a),
            ("/a/2.txt", &a),
            ("/a/3.txt", &a),
            ("/b/1.txt", &a),
            ("/b/2.txt", &a),
            ("/b/3.txt", &b),
        ]);
        let comparison = KeynessQuery {
            a: select(vec![0, 1, 2]),
            b: None,
            token_class: FrequencyTokenClass::IncludeSingles,
            language: Some("en".into()),
        };
        let cancel = CancellationToken::new();
        let result = query_keyness_previews(
            &corpus,
            &KeynessPreviewsQuery {
                comparison: comparison.clone(),
                words: vec!["yes".into(), "common".into(), "missing".into()],
            },
            &cancel,
        )
        .unwrap();
        assert_eq!((result.a_texts, result.b_texts), (3, 3));
        assert_eq!(result.rows.len(), 2);
        for row in result.rows {
            let detail = query_keyness_word(
                &corpus,
                &KeynessWordQuery {
                    comparison: comparison.clone(),
                    word: row.word,
                },
                &cancel,
            )
            .unwrap();
            let positive = |items: Vec<KeynessTextCount>| {
                items
                    .into_iter()
                    .filter_map(|t| (t.occurrences > 0).then_some(t.occurrences))
                    .collect::<Vec<_>>()
            };
            assert_eq!(row.a, positive(detail.a));
            assert_eq!(row.b, positive(detail.b));
        }
    }

    #[test]
    fn text_counts_order_and_expected_whole_corpus_counts() {
        let long = "word ".repeat(7) + &"filler ".repeat(1000);
        let short = "word ".repeat(3) + &"filler ".repeat(10);
        let middle = "word ".repeat(6) + &"filler ".repeat(100);
        let outside = "word ".repeat(12) + &"filler ".repeat(50);
        let corpus = corpus_for(&[
            ("/a/long.txt", &long),
            ("/a/short.txt", &short),
            ("/a/middle.txt", &middle),
            ("/b/one.txt", &middle),
            ("/b/two.txt", &middle),
            ("/b/three.txt", &middle),
            ("/outside/one.txt", &outside),
            ("/outside/two.txt", &outside),
        ]);
        let groups = query_document_groups(&corpus);
        let select_group = |name: &str| {
            select(
                groups
                    .iter()
                    .find(|g| g.name.as_deref() == Some(name))
                    .unwrap()
                    .document_ids
                    .clone(),
            )
        };
        let query = KeynessQuery {
            a: select_group("a"),
            b: Some(select_group("b")),
            token_class: FrequencyTokenClass::IncludeSingles,
            language: Some("en".into()),
        };
        let cancel = CancellationToken::new();
        let detail = query_keyness_word(
            &corpus,
            &KeynessWordQuery {
                comparison: query,
                word: "word".into(),
            },
            &cancel,
        )
        .unwrap();
        assert_eq!(
            detail
                .a
                .iter()
                .map(|text| text.occurrences)
                .collect::<Vec<_>>(),
            [7, 6, 3]
        );
        assert!(
            detail.a[0].occurrences as f64 / (detail.a[0].tokens as f64)
                < detail.a[2].occurrences as f64 / (detail.a[2].tokens as f64)
        );
        let observed: u64 = detail
            .subcorpora
            .iter()
            .map(|group| group.occurrences)
            .sum();
        let expected: f64 = detail
            .subcorpora
            .iter()
            .map(|group| group.expected_occurrences)
            .sum();
        assert_eq!(observed, 58);
        assert!((expected - 58.0).abs() < 1e-12);
        assert_eq!(
            detail
                .subcorpora
                .iter()
                .map(|group| group.texts)
                .sum::<usize>(),
            8
        );
        assert_eq!(
            detail
                .subcorpora
                .iter()
                .map(|group| group.tokens)
                .sum::<u64>(),
            corpus
                .documents
                .iter()
                .map(|text| text.summary.token_count)
                .sum::<u64>()
        );
        assert_eq!(
            detail
                .subcorpora
                .iter()
                .find(|group| group.name.as_deref() == Some("outside"))
                .unwrap()
                .occurrences,
            24
        );
    }

    #[test]
    fn identical_groups_have_no_key_word_and_chance_band_is_zero() {
        let names: Vec<String> = (0..40).map(|i| format!("text{i}.txt")).collect();
        let text = format!(
            "{}{}",
            "alpha beta gamma delta epsilon zeta eta theta ".repeat(8),
            "filler ".repeat(1000)
        );
        let texts: Vec<_> = names
            .iter()
            .map(|name| (name.as_str(), text.as_str()))
            .collect();
        let corpus = corpus_for(&texts);
        let query = KeynessQuery {
            a: select((0..20).collect()),
            b: None,
            token_class: FrequencyTokenClass::IncludeSingles,
            language: None,
        };
        let cancel = CancellationToken::new();
        let result = query_keyness(&corpus, &query, &cancel).unwrap();
        assert_eq!(result.words_compared, 9);
        assert_eq!(result.key_words, 0);
        assert!(result.rows.iter().all(|r| r.evidence < 1e-10));
        assert!(result.rows.iter().all(|r| r.ratio == Some(1.0)));
        let chance = query_keyness_chance(&corpus, &query, &cancel).unwrap();
        assert_eq!(
            chance.key_words_by_chance.len(),
            if marking_available(20, 20) { 10 } else { 0 }
        );
        assert!(chance.key_words_by_chance.iter().all(|&n| n == 0));
        // Eight equally frequent words populate one band. The much more frequent
        // filler lies outside the specified band range.
        assert_eq!(chance.bands.len(), 1);
        assert_eq!(chance.bands[0].q95, 0.0);
        assert_eq!(chance.bands[0].q99, 0.0);
    }

    #[test]
    fn selected_texts_work_without_subcorpora_and_with_unequal_groups() {
        let paths: Vec<String> = (0..9).map(|i| format!("/texts/{i}.txt")).collect();
        let words: Vec<String> = (0..9)
            .map(|i| {
                let count = if i < 2 { 10 + i * 3 } else { 3 + i };
                format!("{}{}", "word ".repeat(count), "the ".repeat(40 - count))
            })
            .collect();
        let texts: Vec<_> = paths
            .iter()
            .zip(&words)
            .map(|(p, w)| (p.as_str(), w.as_str()))
            .collect();
        let corpus = corpus_for(&texts);
        assert!(query_document_groups(&corpus).is_empty());
        let query = KeynessQuery {
            a: select(vec![0, 1]),
            b: None,
            token_class: FrequencyTokenClass::IncludeSingles,
            language: Some("en".into()),
        };
        let cancel = CancellationToken::new();
        let result = query_keyness(&corpus, &query, &cancel).unwrap();
        assert_eq!(result.a.texts, 2);
        assert_eq!(result.b.texts, 7);
        assert_eq!(result.words_compared, 2);
        assert!(
            result
                .rows
                .iter()
                .find(|r| r.word == "the")
                .unwrap()
                .is_stopword
        );
        let selected = query_keyness_word(
            &corpus,
            &KeynessWordQuery {
                comparison: query.clone(),
                word: "word".into(),
            },
            &cancel,
        )
        .unwrap();
        assert!(selected.subcorpora.is_empty());
        assert_eq!(selected.a.len(), 2);
        assert_eq!(selected.b.len(), 7);
        let row = result.rows.iter().find(|r| r.word == "word").unwrap();
        let expected_ratio = (row.a.occurrences as f64 / result.a.tokens as f64)
            / (row.b.occurrences as f64 / result.b.tokens as f64);
        assert!((row.ratio.unwrap() - expected_ratio).abs() < 1e-12);
        assert_eq!((row.low, row.high, row.shrunken), (None, None, None));
        cancel.cancel();
        assert!(query_keyness(&corpus, &query, &cancel).is_err());
        assert!(query_keyness_chance(&corpus, &query, &cancel).is_err());
    }

    #[test]
    fn compares_case_folded_types_and_reverses_direction() {
        let text_a = "YES yes yes yes yes only only only only alpha alpha alpha common common";
        let text_b = "no no no no no no common common alpha alpha alpha";
        let corpus = corpus_for(&[
            ("/fiction/a.txt", text_a),
            ("/fiction/b.txt", text_a),
            ("/fiction/c.txt", text_a),
            ("/fiction/d.txt", text_a),
            ("/fiction/e.txt", text_a),
            ("/nonfiction/a.txt", text_b),
            ("/nonfiction/b.txt", text_b),
            ("/nonfiction/c.txt", text_b),
            ("/nonfiction/d.txt", text_b),
            ("/nonfiction/e.txt", text_b),
        ]);
        let groups = query_document_groups(&corpus);
        let ids = |name: &str| {
            groups
                .iter()
                .find(|g| g.name.as_deref() == Some(name))
                .unwrap()
                .document_ids
                .clone()
        };
        let query = KeynessQuery {
            a: select(ids("fiction")),
            b: None,
            token_class: FrequencyTokenClass::IncludeSingles,
            language: Some("en".into()),
        };
        let cancel = CancellationToken::new();
        let result = query_keyness(&corpus, &query, &cancel).unwrap();
        let rev = query_keyness(
            &corpus,
            &KeynessQuery {
                a: select(ids("nonfiction")),
                b: Some(query.a.clone()),
                ..query.clone()
            },
            &cancel,
        )
        .unwrap();
        assert_eq!(result.words_compared, rev.words_compared);
        let yes = result.rows.iter().find(|r| r.word == "yes").unwrap();
        assert_eq!(yes.a.occurrences, 25);
        assert_eq!(yes.a.texts, 5);
        assert_eq!(yes.b.occurrences, 0);
        assert_eq!(yes.ratio, None);
        for r in &result.rows {
            let other = rev.rows.iter().find(|s| s.word == r.word).unwrap();
            assert!((r.evidence - other.evidence).abs() < 1e-8);
            assert!((r.log2_ratio + other.log2_ratio).abs() < 1e-12);
            match (r.shrunken, other.shrunken) {
                (Some(a), Some(b)) => assert!((a + b).abs() < 1e-8),
                (None, None) => {}
                _ => panic!("Asymmetric withholding"),
            }
            if let (Some(lo), Some(hi)) = (r.low, other.high) {
                assert!((lo * hi - 1.0).abs() < 1e-10);
            }
        }
        let detail = query_keyness_word(
            &corpus,
            &KeynessWordQuery {
                comparison: query.clone(),
                word: "YES".into(),
            },
            &cancel,
        )
        .unwrap();
        assert_eq!(detail.a.len(), 5);
        assert_eq!(detail.b.len(), 5);
        // The word is in five texts of ten. A shuffle has no ratio when those five are dealt together.
        let shuffle = &detail.shuffle;
        assert!(shuffle.none_in_a > 0 && shuffle.all_in_a > 0);
        assert_eq!(
            shuffle.counts.iter().sum::<usize>() + shuffle.none_in_a + shuffle.all_in_a,
            2000
        );
        assert_eq!(
            shuffle.at_least_as_large,
            shuffle.none_in_a + shuffle.all_in_a
        );
        // The scale is that of the ratios that exist: at most four of the five texts against one.
        assert!(shuffle.log2_extent < 3.0);
        let observed: u64 = detail.subcorpora.iter().map(|g| g.occurrences).sum();
        let expected: f64 = detail
            .subcorpora
            .iter()
            .map(|g| g.expected_occurrences)
            .sum();
        assert_eq!(observed, yes.a.occurrences + yes.b.occurrences);
        assert!((expected - observed as f64).abs() < 1e-12);
        assert_eq!(
            detail.subcorpora.iter().map(|g| g.tokens).sum::<u64>(),
            result.a.tokens + result.b.tokens
        );
        assert_eq!(
            detail.subcorpora.iter().map(|g| g.texts).sum::<usize>(),
            result.a.texts + result.b.texts
        );
        for texts in [&detail.a, &detail.b] {
            assert!(
                texts
                    .windows(2)
                    .all(|pair| pair[0].occurrences >= pair[1].occurrences)
            );
        }
        assert_eq!(
            detail,
            query_keyness_word(
                &corpus,
                &KeynessWordQuery {
                    comparison: query.clone(),
                    word: "yes".into()
                },
                &cancel
            )
            .unwrap()
        );
        let chance = query_keyness_chance(&corpus, &query, &cancel).unwrap();
        assert!(chance.key_words_by_chance.is_empty());
        assert_eq!(
            chance,
            query_keyness_chance(&corpus, &query, &cancel).unwrap()
        );
        let mut stepped_summary = KeynessWork::new(&corpus, &query, &cancel).unwrap();
        let mut summary_steps = 0;
        let incremental_summary = loop {
            summary_steps += 1;
            if let Some(answer) = stepped_summary.step(1, &cancel).unwrap() {
                break answer;
            }
        };
        assert!(summary_steps > 1);
        assert_eq!(incremental_summary, result);
        let mut stopped_summary = KeynessWork::new(&corpus, &query, &cancel).unwrap();
        assert_eq!(stopped_summary.step(1, &cancel).unwrap(), None);
        let stop = CancellationToken::new();
        stop.cancel();
        assert!(stopped_summary.step(1, &stop).is_err());
        let mut stepped = KeynessChanceWork::new(&corpus, &query, &cancel).unwrap();
        let mut steps = 0;
        let incremental = loop {
            steps += 1;
            if let Some(result) = stepped.step(2, &cancel).unwrap() {
                break result;
            }
        };
        assert!(steps > 300);
        assert_eq!(incremental, chance);
        let mut stopped = KeynessChanceWork::new(&corpus, &query, &cancel).unwrap();
        assert_eq!(stopped.step(1, &cancel).unwrap(), None);
        let stop = CancellationToken::new();
        stop.cancel();
        assert!(stopped.step(1, &stop).is_err());
        let overlapping = KeynessQuery {
            b: Some(query.a.clone()),
            ..query.clone()
        };
        assert!(query_keyness(&corpus, &overlapping, &cancel).is_err());
        let one = KeynessQuery {
            a: select(vec![0]),
            ..query
        };
        assert!(query_keyness(&corpus, &one, &cancel).is_err());
    }
}

/// A count-matrix entry point confined to the unpublished benchmark feature.
/// Every exposure (including zero-count cells) participates. It calls the same
/// row, likelihood, correction and shrinkage routines as the public query.
#[cfg(feature = "benchmark")]
pub fn benchmark_matrix(
    lengths: &[u64],
    side: &[bool],
    counts: &[Vec<u64>],
    diagnostics: bool,
) -> Result<serde_json::Value, String> {
    use serde_json::json;
    if lengths.len() != side.len()
        || lengths.contains(&0)
        || side.iter().filter(|&&s| s).count() < 2
        || side.iter().filter(|&&s| !s).count() < 2
        || counts
            .iter()
            .any(|c| c.len() != lengths.len() || c.iter().zip(lengths).any(|(v, n)| v > n))
    {
        return Err("Invalid benchmark count matrix".into());
    }
    let exposures = lengths.iter().map(|&n| n as f64).collect::<Vec<_>>();
    let split = Split::new(&exposures, side);
    let words = counts
        .iter()
        .enumerate()
        .filter_map(|(i, c)| {
            let total = c.iter().sum();
            let cells = c
                .iter()
                .enumerate()
                .filter(|(_, v)| **v > 0)
                .map(|(text, &count)| Cell { text, count })
                .collect::<Vec<_>>();
            if total < MIN_OCCURRENCES || cells.len() < MIN_TEXTS {
                return None;
            }
            Some((
                i,
                Word {
                    name: format!("type{i}"),
                    cells,
                    total,
                },
            ))
        })
        .collect::<Vec<_>>();
    let results = words
        .iter()
        .map(|(_, w)| {
            let (row, estimate, _) = row(w, &split, StopwordLanguage::English);
            (row, estimate)
        })
        .collect::<Vec<_>>();
    let adjusted = model::adjust(
        &results
            .iter()
            .map(|(r, _)| reference_p(r.evidence, split.a.texts, split.b.texts).unwrap_or(1.0))
            .collect::<Vec<_>>(),
    );
    let available = results.iter().filter_map(|(_, v)| *v).collect::<Vec<_>>();
    let mut fitted = shrink::shrink(&available).into_iter();
    let posterior = results
        .iter()
        .map(|(_, v)| v.and_then(|_| fitted.next()))
        .collect::<Vec<_>>();
    let rows = words
        .iter()
        .zip(results)
        .zip(adjusted)
        .zip(posterior)
        .map(|((((id, w), (mut r, _)), q), p)| {
            r.adjusted_p = reference_p(0.0, split.a.texts, split.b.texts).map(|_| q);
            r.is_key = r.adjusted_p.is_some_and(|p| p < KEY_THRESHOLD) && !r.direction_disagreement;
            r.shrunken = p.map(|v| v.mean);
            r.shrunken_low = p.map(|v| v.low);
            r.shrunken_high = p.map(|v| v.high);
            let diagnostic = if diagnostics {
                let (a, b, ca, cb) = split.partition(w);
                let base = model::baseline(&split.all, &w.cells, w.total);
                let e1 = Exposure::new(&split.a_lengths);
                let e2 = Exposure::new(&split.b_lengths);
                let (evidence, rate_a, rate_b, alpha) =
                    model::fitted_rates(&base, [&e1, &e2], [&a, &b], [ca, cb]);
                json!({"evidence":evidence,"rate_a":rate_a,"rate_b":rate_b,"dispersion":alpha})
            } else {
                serde_json::Value::Null
            };
            json!({"index":id,"row":r,"fitted":diagnostic})
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"rows":rows,"testAvailable":reference_p(0.0,split.a.texts,split.b.texts).is_some(),"a":split.a,"b":split.b}),
    )
}

/// Paired candidate measurements. This is confined to the unpublished benchmark:
/// no production result or browser payload changes. The same selected texts,
/// likelihood fit, family and planted thinning are used for all candidates.
#[cfg(feature = "benchmark")]
pub fn benchmark_references(
    corpus: &AnalysisCorpus,
    query: &KeynessQuery,
    plant_seed: u64,
    ratio: f64,
    cancel: &CancellationToken,
) -> Result<serde_json::Value, String> {
    benchmark_references_impl(corpus, query, plant_seed, ratio, cancel, false)
}

/// The original reference, with the marked words exposed for exact parity tests.
#[cfg(feature = "benchmark")]
pub fn benchmark_reference_words(
    corpus: &AnalysisCorpus,
    query: &KeynessQuery,
    plant_seed: u64,
    ratio: f64,
    cancel: &CancellationToken,
) -> Result<serde_json::Value, String> {
    benchmark_references_impl(corpus, query, plant_seed, ratio, cancel, true)
}

#[cfg(feature = "benchmark")]
fn benchmark_references_impl(
    corpus: &AnalysisCorpus,
    query: &KeynessQuery,
    plant_seed: u64,
    ratio: f64,
    cancel: &CancellationToken,
    include_words: bool,
) -> Result<serde_json::Value, String> {
    use rayon::prelude::*;
    use serde_json::json;
    if !ratio.is_finite() || ratio < 1.0 {
        return Err("Invalid planted ratio".into());
    }
    let prepared = Prepared::new(corpus, query, cancel)?;
    let split = Split::new(&prepared.lengths, &prepared.a);
    // SplitMix64: selection and thinning use an independent, explicit seed.
    let mut state = plant_seed;
    let mut draw = || {
        state = state.wrapping_add(0x9e3779b97f4a7c15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^ (z >> 31)
    };
    let mut selected = vec![false; prepared.words.len()];
    if ratio > 1.0 && !selected.is_empty() {
        let mut indices: Vec<_> = (0..selected.len()).collect();
        let count = (indices.len() / 10).max(1);
        for i in 0..count {
            let range = (indices.len() - i) as u64;
            let cutoff = u64::MAX - u64::MAX % range;
            let mut value = draw();
            while value >= cutoff {
                value = draw();
            }
            let j = i + (value % range) as usize;
            indices.swap(i, j);
            selected[indices[i]] = true;
        }
    }
    let band = |total: u64| usize::from(total >= 50) + usize::from(total >= 200);
    let mut planted = [0_usize; 3];
    let mut words = prepared.words;
    let raw_bands = words.iter().map(|w| band(w.total)).collect::<Vec<_>>();
    for (i, word) in words.iter_mut().enumerate() {
        if !selected[i] {
            continue;
        }
        planted[raw_bands[i]] += 1;
        for cell in &mut word.cells {
            if !prepared.a[cell.text] {
                cell.count = (0..cell.count)
                    .filter(|_| (draw() >> 11) as f64 / 9007199254740992.0 < 1.0 / ratio)
                    .count() as u64;
            }
        }
        word.cells.retain(|c| c.count != 0);
        word.total = word.cells.iter().map(|c| c.count).sum();
    }
    let n = split.a.texts.min(split.b.texts);
    let rows = words
        .par_iter()
        .enumerate()
        .filter(|(_, w)| w.total >= MIN_OCCURRENCES && w.cells.len() >= MIN_TEXTS)
        .map(|(i, word)| {
            let (a, b, ca, cb) = split.partition(word);
            let (evidence, fa, fb, _) = split.fit(word, &a, &b, ca, cb);
            let pa = model::p_value(evidence);
            let pb = parts::student_p(evidence.max(0.0).sqrt(), (n - 1).min(19) as f64);
            let pe = ratio_interval_available(split.a.texts, split.b.texts)
                .then(|| {
                    interval_rate(&a, &split.a_lengths).zip(interval_rate(&b, &split.b_lengths))
                })
                .flatten()
                .and_then(|(a, b)| parts::compare_p(&a, &b));
            let one_side = ca == 0 || cb == 0;
            let disagree = opposing_direction(ca, cb, split.a.tokens, split.b.tokens, fa, fb);
            (
                i,
                [
                    pa,
                    pb,
                    pe.unwrap_or(1.0),
                    pe.map_or(1.0, |p| p.max(pa)),
                    if one_side { pa } else { 1.0 },
                ],
                one_side,
                disagree,
                pe.is_some(),
                (u128::from(ca) * u128::from(split.b.tokens))
                    .cmp(&(u128::from(cb) * u128::from(split.a.tokens))),
            )
        })
        .collect::<Vec<_>>();
    let mut counts = Vec::with_capacity(5);
    let mut marked_words = Vec::new();
    for method in 0..5 {
        let adjusted = model::adjust(&rows.iter().map(|r| r.1[method]).collect::<Vec<_>>());
        let mut recovered = [0_usize; 3];
        let mut wrong_direction = [0_usize; 3];
        let mut equal_direction = [0_usize; 3];
        let (mut marked, mut false_words, mut absent, mut legacy) = (0, 0, 0, 0);
        for (r, q) in rows.iter().zip(adjusted) {
            if q >= KEY_THRESHOLD {
                continue;
            }
            legacy += 1;
            if r.3 {
                continue;
            }
            marked += 1;
            if include_words && method == 3 {
                marked_words.push(words[r.0].name.clone());
            }
            absent += usize::from(r.2);
            if selected[r.0] {
                let band = raw_bands[r.0];
                recovered[band] += 1;
                wrong_direction[band] += usize::from(r.5.is_lt());
                equal_direction[band] += usize::from(r.5.is_eq());
            } else {
                false_words += 1;
            }
        }
        counts.push(
            json!({"marked":marked,"false":false_words,"recovered":recovered,
            "one_side":absent,"before_direction_filter":legacy,"wrong_direction":wrong_direction,
            "equal_direction":equal_direction}),
        );
    }
    let mut result = json!({"a_texts":split.a.texts,"b_texts":split.b.texts,"tested":rows.len(),
        "planted":planted,"one_side_eligible":rows.iter().filter(|r|r.2).count(),
        "interval_available":rows.iter().filter(|r|r.4).count(),"methods":counts});
    if include_words {
        result["marked_words"] = json!(marked_words);
    }
    Ok(result)
}
