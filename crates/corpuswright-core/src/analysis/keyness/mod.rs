//! Corpus comparison with the text as the statistical unit.

mod chance;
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

use super::build::{AnalysisCorpus, AnalysisDocumentSelection};
use super::distribution::selected_document_mask;
use super::document_groups::query_document_groups;
use super::frequency::{FrequencyTokenClass, token_matches_class};
use super::ngrams::measures::{deviation_of_proportions, log_rate_variance};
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
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessRow {
    pub word: String,
    pub a: KeynessSide,
    pub b: KeynessSide,
    pub evidence: f64,
    pub adjusted_p: f64,
    pub is_key: bool,
    pub is_stopword: bool,
    /// Signed log2 rate ratio for the plot, with half an occurrence only for an absent type.
    pub log2_ratio: f64,
    /// Ratio A/B and its interval, absent if either count is zero.
    pub ratio: Option<f64>,
    pub low: Option<f64>,
    pub high: Option<f64>,
    /// Posterior mean and interval on the log2 scale.
    pub shrunken: f64,
    pub shrunken_low: f64,
    pub shrunken_high: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessResult {
    pub a: KeynessGroup,
    pub b: KeynessGroup,
    pub words_compared: usize,
    pub key_words: usize,
    pub rows: Vec<KeynessRow>,
}

struct Word {
    name: String,
    cells: Vec<Cell>,
    total: u64,
}

struct Prepared {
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
        for (id, &first) in a.iter().enumerate() {
            if first || b[id] {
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

    fn evidence(&self, word: &Word, a: &[Cell], b: &[Cell], ca: u64, cb: u64) -> f64 {
        model::evidence(
            [
                &self.all,
                &Exposure {
                    lengths: &self.a_lengths,
                    total: self.a.tokens as f64,
                },
                &Exposure {
                    lengths: &self.b_lengths,
                    total: self.b.tokens as f64,
                },
            ],
            [&word.cells, a, b],
            [ca, cb],
        )
    }
}

fn side_summary(cells: &[Cell], lengths: &[f64], count: u64, tokens: u64) -> KeynessSide {
    KeynessSide {
        occurrences: count,
        texts: cells.len(),
        dp: deviation_of_proportions(
            count,
            tokens,
            cells.iter().map(|c| (c.count, lengths[c.text] as u64)),
        ),
    }
}

fn variance(cells: &[Cell], lengths: &[f64], count: u64, tokens: u64) -> f64 {
    if count == 0 {
        return 2.0;
    }
    let mut cells = cells.iter().peekable();
    log_rate_variance(
        count,
        tokens,
        lengths.len(),
        lengths.iter().enumerate().map(|(i, &t)| {
            let count = if cells.peek().is_some_and(|cell| cell.text == i) {
                cells.next().expect("checked cell").count
            } else {
                0
            };
            (count, t as u64)
        }),
    )
    .unwrap_or(0.0)
}

fn plot_ratio(ca: u64, cb: u64, ta: u64, tb: u64) -> f64 {
    ((ca as f64).max(0.5) / ta as f64 / ((cb as f64).max(0.5) / tb as f64)).log2()
}

fn row(word: &Word, split: &Split<'_>, lang: StopwordLanguage) -> (KeynessRow, shrink::Estimate) {
    let (a, b, ca, cb) = split.partition(word);
    let va = variance(&a, &split.a_lengths, ca, split.a.tokens);
    let vb = variance(&b, &split.b_lengths, cb, split.b.tokens);
    let evidence = split.evidence(word, &a, &b, ca, cb);
    let log2 = plot_ratio(ca, cb, split.a.tokens, split.b.tokens);
    let ratio = (ca != 0 && cb != 0).then(|| log2.exp2());
    let factor = (1.96 * (va + vb).sqrt()).exp();
    (
        KeynessRow {
            word: word.name.clone(),
            a: side_summary(&a, &split.a_lengths, ca, split.a.tokens),
            b: side_summary(&b, &split.b_lengths, cb, split.b.tokens),
            evidence,
            adjusted_p: 1.0,
            is_key: false,
            is_stopword: stopword_matches(&word.name, lang),
            log2_ratio: log2,
            ratio,
            low: ratio.map(|v| v / factor),
            high: ratio.map(|v| v * factor),
            shrunken: 0.0,
            shrunken_low: 0.0,
            shrunken_high: 0.0,
        },
        shrink::Estimate {
            log2_ratio: log2,
            variance: (va + vb) / std::f64::consts::LN_2.powi(2),
        },
    )
}

/// Compare all eligible types, then correct and shrink over that same family.
pub struct KeynessWork {
    prepared: Prepared,
    language: StopwordLanguage,
    rows: Vec<KeynessRow>,
    estimates: Vec<shrink::Estimate>,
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
        for (row, estimate) in results? {
            self.rows.push(row);
            self.estimates.push(estimate);
        }
        if end < prepared.words.len() {
            return Ok(None);
        }
        self.finished = true;
        let mut rows = std::mem::take(&mut self.rows);
        let estimates = std::mem::take(&mut self.estimates);
        let adjusted = model::adjust(
            &rows
                .iter()
                .map(|r| model::p_value(r.evidence))
                .collect::<Vec<_>>(),
        );
        let posterior = shrink::shrink(&estimates);
        for ((r, p), s) in rows.iter_mut().zip(adjusted).zip(posterior) {
            r.adjusted_p = p;
            r.is_key = p < KEY_THRESHOLD;
            r.shrunken = s.mean;
            r.shrunken_low = s.low;
            r.shrunken_high = s.high;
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
            a: split.a,
            b: split.b,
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
    let a_texts = prepared.a.iter().filter(|&&first| first).count();
    let b_texts = prepared.a.len() - a_texts;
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
    for (&id, &first) in prepared.ids.iter().zip(&prepared.a) {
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
    let shuffle = chance::word_shuffle(&prepared, word, cancel)?;
    Ok(KeynessWordResult {
        word: key,
        a,
        b,
        subcorpora,
        shuffle,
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
        let names: Vec<String> = (0..10).map(|i| format!("text{i}.txt")).collect();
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
            a: select((0..5).collect()),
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
        let manual_variance = |side: &[KeynessTextCount]| {
            let k = side.iter().map(|d| d.occurrences).sum::<u64>() as f64;
            let t = side.iter().map(|d| d.tokens).sum::<u64>() as f64;
            let r = k / t;
            side.iter()
                .map(|d| ((d.occurrences as f64 - r * d.tokens as f64) / k).powi(2))
                .sum::<f64>()
                * side.len() as f64
                / (side.len() - 1) as f64
        };
        let factor =
            (1.96 * (manual_variance(&selected.a) + manual_variance(&selected.b)).sqrt()).exp();
        assert!((row.low.unwrap() - expected_ratio / factor).abs() < 1e-12);
        assert!((row.high.unwrap() - expected_ratio * factor).abs() < 1e-12);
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
            assert!((r.shrunken + other.shrunken).abs() < 1e-8);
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
        assert_eq!(chance.key_words_by_chance.len(), 10);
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
        .map(|(_, w)| row(w, &split, StopwordLanguage::English))
        .collect::<Vec<_>>();
    let adjusted = model::adjust(
        &results
            .iter()
            .map(|(r, _)| model::p_value(r.evidence))
            .collect::<Vec<_>>(),
    );
    let posterior = shrink::shrink(
        &results
            .iter()
            .map(|(_, s)| shrink::Estimate {
                log2_ratio: s.log2_ratio,
                variance: s.variance,
            })
            .collect::<Vec<_>>(),
    );
    let rows = words
        .iter()
        .zip(results)
        .zip(adjusted)
        .zip(posterior)
        .map(|((((id, w), (mut r, _)), q), p)| {
            r.adjusted_p = q;
            r.is_key = q < KEY_THRESHOLD;
            r.shrunken = p.mean;
            r.shrunken_low = p.low;
            r.shrunken_high = p.high;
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
    Ok(json!({"rows":rows,"a":split.a,"b":split.b}))
}
