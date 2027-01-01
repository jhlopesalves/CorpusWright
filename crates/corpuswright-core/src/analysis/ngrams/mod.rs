//! N-grams analysis: comparison of up to six queries, neighbouring words, dispersion, time,
//! forms, concordance lines, and recurrent sequences over one or more corpora.

pub mod corpus;
pub mod lemmas;
pub mod matcher;
pub mod measures;
pub mod sequences;
pub mod syntax;

pub use corpus::{
    NgramsCorpusSlice, NgramsDocumentMeta, NgramsTextProvider, VecDocumentTextProvider,
};
pub use lemmas::{LemmaFamilyIndex, NgramsLemmaMap};
pub use sequences::{
    DEFAULT_MAX_SEQUENCE_CACHE_BYTES, NgramsSequenceCache, NgramsSequenceQuery,
    NgramsSequenceResult, NgramsSequenceRow, NgramsSequenceSort,
};
pub use syntax::{
    MAX_NGRAMS_GAP_WORDS, MAX_NGRAMS_QUERIES, NgramsFieldSegment, NgramsParsedField,
    NgramsSegmentRole, ParsedNgramsInput, ParsedNgramsQuery, parse_ngrams_input,
};

use self::matcher::{SliceHits, match_slice, resolve_scope_masks};
use self::measures::{
    deviation_of_proportions, g_squared, pair_association, paired_ratio_and_interval,
    rate_and_interval, share_from_ratio, smoothed_log_ratio,
};
use crate::analysis::AnalysisDocumentSelection;
use crate::analysis::concordance::ConcordanceRow;
use crate::analysis::concordance::index::{IndexStore, TokenBreak};
use crate::analysis::shared::stopword_matches;
use crate::text::tokenisation::{TokenizationConfig, visit_tokens};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

/// Special neighbouring-word markers encoded explicitly so the UI never parses magic strings.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NgramsNeighbourKind {
    Word,
    EndOfSentence,
    StartOfSentence,
    Punctuation,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsRatePoint {
    #[ts(type = "number")]
    pub count: u64,
    pub texts: usize,
    pub base_texts: usize,
    /// Base texts with positive token exposure.
    pub contributing_texts: usize,
    #[ts(type = "number")]
    pub base_tokens: u64,
    pub rate_per_million: f64,
    pub low_per_million: Option<f64>,
    pub high_per_million: Option<f64>,
    pub dp: Option<f64>,
    pub random_dp: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsRatioToFirst {
    pub ratio: f64,
    pub low: Option<f64>,
    pub high: Option<f64>,
    pub same_base: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsShareInterval {
    pub share: f64,
    pub low: f64,
    pub high: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsPairAssociation {
    #[ts(type = "number")]
    pub f1: u64,
    #[ts(type = "number")]
    pub f2: u64,
    pub expected: f64,
    pub mi: f64,
    pub log_dice: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsQuerySummary {
    pub text: String,
    pub invalid_reason: Option<String>,
    pub requires_annotation: bool,
    pub no_matching_subcorpus: bool,
    pub uses_lemma: bool,
    pub stats: NgramsRatePoint,
    pub ratio_to_first: Option<NgramsRatioToFirst>,
    pub pair: Option<NgramsPairAssociation>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsBreakdownRow {
    pub name: String,
    #[ts(type = "number")]
    pub tokens: u64,
    pub queries: Vec<NgramsRatePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsBaseQuery {
    pub input: String,
    pub selection: AnalysisDocumentSelection,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsSummaryResult {
    pub segments: Vec<NgramsFieldSegment>,
    pub omitted_queries: usize,
    pub multi_corpus: bool,
    pub dates_comparable: bool,
    pub selected_texts: usize,
    #[ts(type = "number")]
    pub selected_tokens: u64,
    pub queries: Vec<NgramsQuerySummary>,
    pub share_of_first: Option<NgramsShareInterval>,
    pub rows: Vec<NgramsBreakdownRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsPlacesQuery {
    pub input: String,
    pub selection: AnalysisDocumentSelection,
    pub bins: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsStripPart {
    pub name: String,
    pub from: f64,
    pub to: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsPlacesResult {
    pub bins: usize,
    pub parts: Vec<NgramsStripPart>,
    pub series: Vec<Vec<u32>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsNeighboursQuery {
    pub input: String,
    pub selection: AnalysisDocumentSelection,
    pub after: bool,
    pub wide: bool,
    pub focus: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsSingleNeighbour {
    pub kind: NgramsNeighbourKind,
    pub word: String,
    #[ts(type = "number")]
    pub count: u64,
    pub texts: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsContrastNeighbour {
    pub kind: NgramsNeighbourKind,
    pub word: String,
    #[ts(type = "number")]
    pub focus_count: u64,
    #[ts(type = "number")]
    pub other_count: u64,
    pub focus_share: f64,
    pub other_share: f64,
    pub texts: usize,
    pub g2: f64,
    pub log_ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsNeighboursResult {
    pub before: Vec<NgramsSingleNeighbour>,
    pub after: Vec<NgramsSingleNeighbour>,
    #[ts(type = "number")]
    pub focus_total: u64,
    #[ts(type = "number")]
    pub other_total: u64,
    pub words: Vec<NgramsContrastNeighbour>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsFormsQuery {
    pub input: String,
    pub selection: AnalysisDocumentSelection,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsFormRow {
    pub text: String,
    #[ts(type = "number")]
    pub count: u64,
    pub texts: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsQueryForms {
    pub total_forms: usize,
    pub rows: Vec<NgramsFormRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsFormsResult {
    pub offset: usize,
    pub limit: usize,
    pub queries: Vec<NgramsQueryForms>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NgramsLineSort {
    #[default]
    Order,
    Right,
    Left,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsLineFilter {
    pub form: Option<String>,
    pub neighbour_kind: Option<NgramsNeighbourKind>,
    pub neighbour_word: Option<String>,
    pub after: bool,
    pub wide: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsLinesQuery {
    pub input: String,
    pub selection: AnalysisDocumentSelection,
    pub query_index: usize,
    pub filter: Option<NgramsLineFilter>,
    pub sort: NgramsLineSort,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsLineItem {
    pub row: ConcordanceRow,
    pub corpus_id: String,
    pub corpus_name: String,
    pub subcorpus: String,
    pub title: String,
    pub marked_tokens: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsLinesResult {
    pub query_index: usize,
    pub total_lines: usize,
    pub offset: usize,
    pub limit: usize,
    pub rows: Vec<NgramsLineItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsTimeQuery {
    pub input: String,
    pub selection: AnalysisDocumentSelection,
    pub period_years: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsTimeBin {
    pub year: i32,
    #[ts(type = "number")]
    pub tokens: u64,
    #[ts(type = "number[]")]
    pub counts: Vec<u64>,
    #[ts(type = "number[]")]
    pub base_tokens: Vec<u64>,
    /// For each query, the texts of the period in its base, and those that contain it.
    pub base_texts: Vec<usize>,
    pub contributing_texts: Vec<usize>,
    pub texts: Vec<usize>,
    /// The 95% interval of each count goes from the count divided by this factor to the count
    /// multiplied by it. It comes from the variation between the texts of the period, and is
    /// absent without occurrences or with fewer than two texts.
    pub interval_factors: Vec<Option<f64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsTimeResult {
    pub period_years: i32,
    pub undated_texts: usize,
    pub bins: Vec<NgramsTimeBin>,
}

fn run_queries(
    slices: &[NgramsCorpusSlice],
    parsed: &ParsedNgramsInput,
    selection: &AnalysisDocumentSelection,
) -> Vec<Vec<SliceHits>> {
    parsed
        .queries
        .iter()
        .map(|query| {
            let (masks, matched_any) = resolve_scope_masks(slices, selection, &query.scope_filters);
            let no_match = !query.scope_filters.is_empty() && !matched_any;
            let mut hits: Vec<_> = slices
                .iter()
                .zip(masks)
                .map(|(slice, mask)| match_slice(query, slice, mask, no_match))
                .collect();
            // An incomplete lemma family must never appear to be a complete count.
            if hits.iter().any(|hit| hit.requires_annotation) {
                for hit in &mut hits {
                    hit.starts.clear();
                    hit.ends.clear();
                    hit.by_doc.clear();
                    hit.is_simple_pair = false;
                }
            }
            hits
        })
        .collect()
}

fn compute_rate_point(
    slices: &[NgramsCorpusSlice],
    hits_per_slice: &[SliceHits],
    subcorpus_filter: Option<(usize, usize)>,
) -> NgramsRatePoint {
    let mut total_count = 0u64;
    let mut texts = 0usize;
    let mut base_tokens = 0u64;
    let mut base_texts = 0usize;
    let mut contributing_texts = 0usize;
    let mut doc_entries: Vec<(u64, u64)> = Vec::new();
    let mut nonzero_docs: Vec<(u64, u64)> = Vec::new();

    for (slice_idx, (slice, hits)) in slices.iter().zip(hits_per_slice).enumerate() {
        if let Some((only_slice, _)) = subcorpus_filter
            && only_slice != slice_idx
        {
            continue;
        }
        let mut count_by_doc: HashMap<usize, u64> = HashMap::with_capacity(hits.by_doc.len());
        for &(doc_idx, c) in &hits.by_doc {
            count_by_doc.insert(doc_idx, c);
        }
        for doc in &slice.docs {
            if !hits.base_docs[doc.store_index] {
                continue;
            }
            if let Some((_, only_group)) = subcorpus_filter
                && doc.subcorpus_index != Some(only_group)
            {
                continue;
            }
            let c = count_by_doc.get(&doc.store_index).copied().unwrap_or(0);
            let t = doc.token_count as u64;
            base_tokens += t;
            base_texts += 1;
            contributing_texts += usize::from(t > 0);
            total_count += c;
            doc_entries.push((c, t));
            if c > 0 {
                texts += 1;
                nonzero_docs.push((c, t));
            }
        }
    }

    let random_dp = if total_count == 0 {
        None
    } else {
        super::dispersion_reference::RandomDispersion::new(
            doc_entries.iter().map(|&(_, tokens)| tokens),
        )
        .mean(total_count)
    };
    let rate = rate_and_interval(
        total_count,
        base_tokens,
        base_texts,
        doc_entries.into_iter(),
    );
    let dp = deviation_of_proportions(total_count, base_tokens, nonzero_docs.into_iter());
    NgramsRatePoint {
        count: total_count,
        texts,
        base_texts,
        contributing_texts,
        base_tokens,
        rate_per_million: rate.rate_per_million,
        low_per_million: rate.low_per_million,
        high_per_million: rate.high_per_million,
        dp,
        random_dp,
    }
}

pub fn query_ngrams_summary(
    slices: &[NgramsCorpusSlice],
    query: &NgramsBaseQuery,
) -> NgramsSummaryResult {
    let parsed = parse_ngrams_input(&query.input);
    let all_hits = run_queries(slices, &parsed, &query.selection);
    let mut summaries = Vec::with_capacity(parsed.queries.len());
    let mut share_of_first = None;

    for (q_idx, q) in parsed.queries.iter().enumerate() {
        let hits = &all_hits[q_idx];
        let stats = compute_rate_point(slices, hits, None);
        let requires_annotation = hits.iter().any(|h| h.requires_annotation);
        let no_matching_subcorpus = hits.iter().all(|h| h.no_matching_scope) && !hits.is_empty();

        let ratio_to_first = if q_idx > 0 {
            let h0 = &all_hits[0];
            let s0 = compute_rate_point(slices, h0, None);
            let same_base = slices
                .iter()
                .zip(hits.iter().zip(h0))
                .all(|(slice, (a, b))| {
                    slice
                        .docs
                        .iter()
                        .filter(|d| d.token_count > 0)
                        .all(|d| a.base_docs[d.store_index] == b.base_docs[d.store_index])
                });
            let mut iter_docs = Vec::new();
            for (slice, (hi, h_zero)) in slices.iter().zip(hits.iter().zip(h0.iter())) {
                let mut map_i: HashMap<usize, u64> = hi.by_doc.iter().copied().collect();
                let mut map_0: HashMap<usize, u64> = h_zero.by_doc.iter().copied().collect();
                for doc in &slice.docs {
                    let in_i = hi.base_docs[doc.store_index];
                    let in_0 = h_zero.base_docs[doc.store_index];
                    if in_i || in_0 {
                        iter_docs.push((
                            in_i,
                            map_i.remove(&doc.store_index).unwrap_or(0),
                            in_0,
                            map_0.remove(&doc.store_index).unwrap_or(0),
                            doc.token_count as u64,
                        ));
                    }
                }
            }
            paired_ratio_and_interval(
                stats.count,
                stats.base_tokens,
                s0.count,
                s0.base_tokens,
                iter_docs.into_iter(),
            )
            .map(|ratio| {
                if parsed.queries.len() == 2 && same_base && q_idx == 1 {
                    share_of_first = share_from_ratio(&ratio)
                        .map(|(share, low, high)| NgramsShareInterval { share, low, high });
                }
                NgramsRatioToFirst {
                    ratio: ratio.ratio,
                    low: ratio.low,
                    high: ratio.high,
                    same_base,
                }
            })
        } else {
            None
        };

        let all_simple_pair = hits.iter().all(|h| h.is_simple_pair);
        let pair = if all_simple_pair && stats.count > 0 && !requires_annotation {
            let f1: u64 = hits.iter().map(|h| h.pair_f1).sum();
            let f2: u64 = hits.iter().map(|h| h.pair_f2).sum();
            pair_association(stats.count, f1, f2, stats.base_tokens).map(|a| {
                NgramsPairAssociation {
                    f1,
                    f2,
                    expected: a.expected,
                    mi: a.mi,
                    log_dice: a.log_dice,
                }
            })
        } else {
            None
        };

        summaries.push(NgramsQuerySummary {
            text: q.text.clone(),
            invalid_reason: q.invalid_reason.clone(),
            requires_annotation,
            no_matching_subcorpus,
            uses_lemma: q.uses_lemma,
            stats,
            ratio_to_first,
            pair,
        });
    }

    let multi_corpus = slices.len() > 1;
    let rows = if multi_corpus {
        slices
            .iter()
            .zip(matcher::selection_masks(slices, &query.selection))
            .enumerate()
            .map(|(slice_idx, (slice, selected))| NgramsBreakdownRow {
                name: slice.name.clone(),
                tokens: slice
                    .docs
                    .iter()
                    .filter(|doc| selected[doc.store_index])
                    .map(|doc| doc.token_count as u64)
                    .sum(),
                queries: (0..parsed.queries.len())
                    .map(|q_idx| {
                        compute_rate_point(
                            std::slice::from_ref(slice),
                            std::slice::from_ref(&all_hits[q_idx][slice_idx]),
                            None,
                        )
                    })
                    .collect(),
            })
            .collect()
    } else if let Some(slice) = slices.first() {
        let selected = matcher::selection_mask(slice, &query.selection);
        let mut selected_group_tokens = vec![0u64; slice.groups.len()];
        for doc in &slice.docs {
            if selected[doc.store_index]
                && let Some(group_idx) = doc.subcorpus_index
            {
                selected_group_tokens[group_idx] += doc.token_count as u64;
            }
        }
        let mut out: Vec<NgramsBreakdownRow> = slice
            .groups
            .iter()
            .enumerate()
            .filter(|(group_idx, _)| selected_group_tokens[*group_idx] > 0)
            .map(|(group_idx, name)| NgramsBreakdownRow {
                name: name.clone(),
                tokens: selected_group_tokens[group_idx],
                queries: (0..parsed.queries.len())
                    .map(|q_idx| compute_rate_point(slices, &all_hits[q_idx], Some((0, group_idx))))
                    .collect(),
            })
            .collect();
        out.sort_by(|a, b| b.tokens.cmp(&a.tokens).then_with(|| a.name.cmp(&b.name)));
        out
    } else {
        Vec::new()
    };

    let dates_comparable = slices.len() == 1 && slices[0].dates_comparable;
    let (selected_texts, selected_tokens) = slices
        .iter()
        .zip(matcher::selection_masks(slices, &query.selection))
        .flat_map(|(slice, mask)| slice.docs.iter().filter(move |doc| mask[doc.store_index]))
        .fold((0, 0), |(texts, tokens), doc| {
            (texts + 1, tokens + doc.token_count as u64)
        });
    NgramsSummaryResult {
        segments: parsed.segments,
        omitted_queries: parsed.omitted_queries,
        multi_corpus,
        dates_comparable,
        selected_texts,
        selected_tokens,
        queries: summaries,
        share_of_first,
        rows,
    }
}

pub fn query_ngrams_places(
    slices: &[NgramsCorpusSlice],
    query: &NgramsPlacesQuery,
) -> NgramsPlacesResult {
    let bins = query.bins.clamp(64, 4096);
    let parsed = parse_ngrams_input(&query.input);
    let all_hits = run_queries(slices, &parsed, &query.selection);
    let selected_masks = matcher::selection_masks(slices, &query.selection);
    let total_tokens: u64 = slices
        .iter()
        .zip(&selected_masks)
        .map(|(slice, mask)| {
            slice
                .docs
                .iter()
                .filter(|doc| mask[doc.store_index])
                .map(|doc| doc.token_count as u64)
                .sum::<u64>()
        })
        .sum();
    let total_f = total_tokens.max(1) as f64;

    let mut parts: Vec<NgramsStripPart> = Vec::new();
    let mut series = vec![vec![0u32; bins]; parsed.queries.len()];
    let mut offset = 0u64;

    for (slice_idx, (slice, selected)) in slices.iter().zip(&selected_masks).enumerate() {
        let mut doc_selected_start = vec![0u64; slice.docs.len()];
        let mut slice_selected_len = 0u64;
        for doc in &slice.docs {
            if selected[doc.store_index] {
                doc_selected_start[doc.store_index] = offset + slice_selected_len;
                slice_selected_len += doc.token_count as u64;
            }
        }
        for (q_idx, hits_vec) in all_hits.iter().enumerate() {
            for &pos in &hits_vec[slice_idx].starts {
                let doc_idx = slice.doc_of_token[pos as usize] as usize;
                if !selected[doc_idx] {
                    continue;
                }
                let local_pos = (pos - slice.docs[doc_idx].global_token_start) as u64;
                let frac = (doc_selected_start[doc_idx] + local_pos) as f64 / total_f;
                let bin = ((frac * bins as f64) as usize).min(bins - 1);
                series[q_idx][bin] = series[q_idx][bin].saturating_add(1);
            }
        }
        if slices.len() > 1 {
            if slice_selected_len > 0 {
                parts.push(NgramsStripPart {
                    name: slice.name.clone(),
                    from: offset as f64 / total_f,
                    to: (offset + slice_selected_len) as f64 / total_f,
                });
            }
        } else if !slice.groups.is_empty() {
            for doc in &slice.docs {
                if !selected[doc.store_index] {
                    continue;
                }
                let Some(group_idx) = doc.subcorpus_index else {
                    continue;
                };
                let g_name = &slice.groups[group_idx];
                let from = doc_selected_start[doc.store_index] as f64 / total_f;
                let to =
                    (doc_selected_start[doc.store_index] + doc.token_count as u64) as f64 / total_f;
                if let Some(last) = parts.last_mut()
                    && &last.name == g_name
                {
                    last.to = to;
                } else {
                    parts.push(NgramsStripPart {
                        name: g_name.clone(),
                        from,
                        to,
                    });
                }
            }
        }
        offset += slice_selected_len;
    }

    NgramsPlacesResult {
        bins,
        parts,
        series,
    }
}

fn collect_neighbours_for_hit(
    slice: &NgramsCorpusSlice,
    start: u32,
    end: u32,
    after: bool,
    wide: bool,
    out: &mut Vec<(NgramsNeighbourKind, String)>,
) {
    out.clear();
    let doc_idx = slice.doc_of_token[start as usize] as usize;
    let doc = &slice.docs[doc_idx];
    let doc_start = doc.global_token_start;
    let doc_end = doc_start + doc.token_count;
    let surfaces = slice.store.token_surface_ids();
    let to_norm = slice.store.surface_to_normalised();
    let norm_symbols = slice.store.normalised_symbols();

    if !wide {
        if after {
            let brk = slice.store.token_break_after(end);
            match brk {
                TokenBreak::Sentence => {
                    out.push((NgramsNeighbourKind::EndOfSentence, String::new()));
                }
                TokenBreak::Punctuation => {
                    out.push((NgramsNeighbourKind::Punctuation, String::new()));
                }
                TokenBreak::Nothing => {
                    let next = end + 1;
                    if next < doc_end {
                        let norm_id = to_norm[surfaces[next as usize] as usize];
                        out.push((
                            NgramsNeighbourKind::Word,
                            norm_symbols[norm_id as usize].clone(),
                        ));
                    } else {
                        out.push((NgramsNeighbourKind::EndOfSentence, String::new()));
                    }
                }
            }
        } else if start <= doc_start {
            out.push((NgramsNeighbourKind::StartOfSentence, String::new()));
        } else {
            let prev = start - 1;
            match slice.store.token_break_after(prev) {
                TokenBreak::Sentence => {
                    out.push((NgramsNeighbourKind::StartOfSentence, String::new()));
                }
                TokenBreak::Punctuation => {
                    out.push((NgramsNeighbourKind::Punctuation, String::new()));
                }
                TokenBreak::Nothing => {
                    let norm_id = to_norm[surfaces[prev as usize] as usize];
                    out.push((
                        NgramsNeighbourKind::Word,
                        norm_symbols[norm_id as usize].clone(),
                    ));
                }
            }
        }
        return;
    }

    // Wide mode: up to 5 tokens inside the same sentence, no stopwords, lemmas where available,
    // deduplicated once per occurrence.
    let mut seen: HashSet<String> = HashSet::new();
    let mut pos = if after { end } else { start };
    for _ in 0..5 {
        if after {
            if slice.store.token_break_after(pos) == TokenBreak::Sentence {
                break;
            }
            pos += 1;
            if pos >= doc_end {
                break;
            }
        } else {
            if pos <= doc_start || slice.store.token_break_after(pos - 1) == TokenBreak::Sentence {
                break;
            }
            pos -= 1;
        }
        let norm_id = to_norm[surfaces[pos as usize] as usize];
        let surface_key = &norm_symbols[norm_id as usize];
        if stopword_matches(surface_key, slice.language) {
            continue;
        }
        let is_short = |word: &str| word.chars().filter(|c| c.is_alphabetic()).count() < 2;
        if is_short(surface_key) {
            continue;
        }
        let lemmas = slice
            .lemma_index
            .as_ref()
            .map(|li| li.lemmas_for_symbol_id(norm_id))
            .filter(|lemmas| !lemmas.is_empty())
            .unwrap_or(std::slice::from_ref(surface_key));
        for label in lemmas {
            // In a contraction, the grammatical part is left out: *l'homme* is a neighbour as *homme*.
            if lemmas.len() > 1 && (is_short(label) || stopword_matches(label, slice.language)) {
                continue;
            }
            if seen.insert(label.to_string()) {
                out.push((NgramsNeighbourKind::Word, label.to_string()));
            }
        }
    }
}

pub fn query_ngrams_neighbours(
    slices: &[NgramsCorpusSlice],
    query: &NgramsNeighboursQuery,
) -> NgramsNeighboursResult {
    let parsed = parse_ngrams_input(&query.input);
    let all_hits = run_queries(slices, &parsed, &query.selection);
    if parsed.queries.is_empty() {
        return NgramsNeighboursResult {
            before: Vec::new(),
            after: Vec::new(),
            focus_total: 0,
            other_total: 0,
            words: Vec::new(),
        };
    }

    let count_side = |q_idx: usize, after: bool| {
        let mut map: HashMap<(NgramsNeighbourKind, String), (u64, HashSet<u64>)> = HashMap::new();
        let mut buf = Vec::new();
        for (slice_idx, slice) in slices.iter().enumerate() {
            let hits = &all_hits[q_idx][slice_idx];
            for (&s, &e) in hits.starts.iter().zip(&hits.ends) {
                collect_neighbours_for_hit(slice, s, e, after, query.wide, &mut buf);
                let doc_key = ((slice_idx as u64) << 32) | slice.doc_of_token[s as usize] as u64;
                for item in buf.drain(..) {
                    let entry = map.entry(item).or_insert_with(|| (0, HashSet::new()));
                    entry.0 += 1;
                    entry.1.insert(doc_key);
                }
            }
        }
        map
    };

    if parsed.queries.len() == 1 {
        let top = |map: HashMap<(NgramsNeighbourKind, String), (u64, HashSet<u64>)>| {
            let mut rows: Vec<NgramsSingleNeighbour> = map
                .into_iter()
                .map(|((kind, word), (count, texts))| NgramsSingleNeighbour {
                    kind,
                    word,
                    count,
                    texts: texts.len(),
                })
                .collect();
            rows.sort_unstable_by(|a, b| {
                b.count
                    .cmp(&a.count)
                    .then_with(|| b.texts.cmp(&a.texts))
                    .then_with(|| a.word.cmp(&b.word))
            });
            rows.truncate(26);
            rows
        };
        return NgramsNeighboursResult {
            before: top(count_side(0, false)),
            after: top(count_side(0, true)),
            focus_total: 0,
            other_total: 0,
            words: Vec::new(),
        };
    }

    let focus = query.focus.min(parsed.queries.len() - 1);
    let maps: Vec<_> = (0..parsed.queries.len())
        .map(|q_idx| count_side(q_idx, query.after))
        .collect();
    let totals: Vec<u64> = (0..parsed.queries.len())
        .map(|q_idx| all_hits[q_idx].iter().map(|h| h.count() as u64).sum())
        .collect();
    let focus_total = totals[focus];
    let other_total: u64 = totals.iter().sum::<u64>() - focus_total;

    let mut all_keys: HashSet<(NgramsNeighbourKind, String)> = HashSet::new();
    for map in &maps {
        all_keys.extend(map.keys().cloned());
    }
    let mut rows = Vec::new();
    for key in all_keys {
        let mut focus_count = 0u64;
        let mut other_count = 0u64;
        let mut text_set: HashSet<u64> = HashSet::new();
        for (q_idx, map) in maps.iter().enumerate() {
            if let Some((c, texts)) = map.get(&key) {
                if q_idx == focus {
                    focus_count += *c;
                } else {
                    other_count += *c;
                }
                text_set.extend(texts.iter().copied());
            }
        }
        let texts = text_set.len();
        if texts < 2 {
            continue;
        }
        let focus_share = if focus_total > 0 {
            focus_count as f64 / focus_total as f64
        } else {
            0.0
        };
        let other_share = if other_total > 0 {
            other_count as f64 / other_total as f64
        } else {
            0.0
        };
        rows.push(NgramsContrastNeighbour {
            kind: key.0,
            word: key.1,
            focus_count,
            other_count,
            focus_share,
            other_share,
            texts,
            g2: g_squared(focus_count, other_count, focus_total, other_total),
            log_ratio: smoothed_log_ratio(focus_count, other_count, focus_total, other_total),
        });
    }

    let mut left: Vec<_> = rows
        .iter()
        .filter(|r| r.focus_share >= r.other_share)
        .cloned()
        .collect();
    let mut right: Vec<_> = rows
        .into_iter()
        .filter(|r| r.focus_share < r.other_share)
        .collect();
    let order = |a: &NgramsContrastNeighbour, b: &NgramsContrastNeighbour| {
        b.g2.total_cmp(&a.g2)
            .then_with(|| b.texts.cmp(&a.texts))
            .then_with(|| a.word.cmp(&b.word))
    };
    left.sort_unstable_by(order);
    left.truncate(14);
    right.sort_unstable_by(order);
    right.truncate(14);
    right.reverse();
    left.extend(right);

    NgramsNeighboursResult {
        before: Vec::new(),
        after: Vec::new(),
        focus_total,
        other_total,
        words: left,
    }
}

fn span_string(slice: &NgramsCorpusSlice, start: u32, end: u32) -> String {
    let surfaces = slice.store.token_surface_ids();
    let to_norm = slice.store.surface_to_normalised();
    let norm = slice.store.normalised_symbols();
    let mut out = String::new();
    for pos in start..=end {
        if pos > start {
            out.push(' ');
        }
        let id = to_norm[surfaces[pos as usize] as usize];
        out.push_str(&norm[id as usize]);
    }
    out
}

pub fn query_ngrams_forms(
    slices: &[NgramsCorpusSlice],
    query: &NgramsFormsQuery,
) -> NgramsFormsResult {
    let parsed = parse_ngrams_input(&query.input);
    let all_hits = run_queries(slices, &parsed, &query.selection);
    let limit = query.limit.clamp(1, 500);
    let queries = (0..parsed.queries.len())
        .map(|q_idx| {
            let mut map: HashMap<String, (u64, HashSet<u64>)> = HashMap::new();
            for (slice_idx, slice) in slices.iter().enumerate() {
                let hits = &all_hits[q_idx][slice_idx];
                for (&s, &e) in hits.starts.iter().zip(&hits.ends) {
                    let form = span_string(slice, s, e);
                    let doc_key =
                        ((slice_idx as u64) << 32) | slice.doc_of_token[s as usize] as u64;
                    let entry = map.entry(form).or_insert_with(|| (0, HashSet::new()));
                    entry.0 += 1;
                    entry.1.insert(doc_key);
                }
            }
            let total_forms = map.len();
            let mut rows: Vec<NgramsFormRow> = map
                .into_iter()
                .map(|(text, (count, texts))| NgramsFormRow {
                    text,
                    count,
                    texts: texts.len(),
                })
                .collect();
            rows.sort_unstable_by(|a, b| {
                b.count
                    .cmp(&a.count)
                    .then_with(|| b.texts.cmp(&a.texts))
                    .then_with(|| a.text.cmp(&b.text))
            });
            let offset = query.offset.min(total_forms);
            let rows = rows.into_iter().skip(offset).take(limit).collect();
            NgramsQueryForms { total_forms, rows }
        })
        .collect();
    NgramsFormsResult {
        offset: query.offset,
        limit,
        queries,
    }
}

fn context_sort_key(slice: &NgramsCorpusSlice, start: u32, end: u32, right: bool) -> String {
    let doc_idx = slice.doc_of_token[start as usize] as usize;
    let doc = &slice.docs[doc_idx];
    let doc_start = doc.global_token_start;
    let doc_end = doc_start + doc.token_count;
    let surfaces = slice.store.token_surface_ids();
    let to_norm = slice.store.surface_to_normalised();
    let norm = slice.store.normalised_symbols();
    let mut parts = Vec::with_capacity(3);
    let mut pos = if right { end } else { start };
    for _ in 0..3 {
        if right {
            if slice.store.token_break_after(pos) == TokenBreak::Sentence {
                break;
            }
            pos += 1;
            if pos >= doc_end {
                break;
            }
        } else {
            if pos <= doc_start || slice.store.token_break_after(pos - 1) == TokenBreak::Sentence {
                break;
            }
            pos -= 1;
        }
        parts.push(norm[to_norm[surfaces[pos as usize] as usize] as usize].as_str());
    }
    parts.join(" ")
}

pub fn query_ngrams_lines(
    slices: &[NgramsCorpusSlice],
    query: &NgramsLinesQuery,
    tokenization: &TokenizationConfig,
) -> NgramsLinesResult {
    let parsed = parse_ngrams_input(&query.input);
    let limit = query.limit.clamp(1, 500);
    if parsed.queries.is_empty() {
        return NgramsLinesResult {
            query_index: query.query_index,
            total_lines: 0,
            offset: query.offset,
            limit,
            rows: Vec::new(),
        };
    }
    let q_idx = query.query_index.min(parsed.queries.len() - 1);
    let q = &parsed.queries[q_idx];
    let (masks, matched_any) = resolve_scope_masks(slices, &query.selection, &q.scope_filters);
    let no_match = !q.scope_filters.is_empty() && !matched_any;

    let mut matched: Vec<(usize, u32, u32)> = Vec::new();
    let mut neighbour_buf = Vec::new();
    for (slice_idx, (slice, mask)) in slices.iter().zip(masks).enumerate() {
        let hits = match_slice(q, slice, mask, no_match);
        for (&s, &e) in hits.starts.iter().zip(&hits.ends) {
            if let Some(filter) = &query.filter {
                if let Some(form) = &filter.form
                    && span_string(slice, s, e) != *form
                {
                    continue;
                }
                if let Some(kind) = filter.neighbour_kind {
                    let wanted_word = filter.neighbour_word.as_deref().unwrap_or("");
                    collect_neighbours_for_hit(
                        slice,
                        s,
                        e,
                        filter.after,
                        filter.wide,
                        &mut neighbour_buf,
                    );
                    if !neighbour_buf
                        .iter()
                        .any(|(k, w)| *k == kind && w == wanted_word)
                    {
                        continue;
                    }
                }
            }
            matched.push((slice_idx, s, e));
        }
    }

    match query.sort {
        NgramsLineSort::Order => {}
        NgramsLineSort::Right | NgramsLineSort::Left => {
            let right = matches!(query.sort, NgramsLineSort::Right);
            let mut keyed: Vec<(String, usize, u32, u32)> = matched
                .into_iter()
                .map(|(si, s, e)| (context_sort_key(&slices[si], s, e, right), si, s, e))
                .collect();
            keyed.sort_unstable_by(|a, b| {
                a.0.cmp(&b.0)
                    .then_with(|| a.1.cmp(&b.1))
                    .then_with(|| a.2.cmp(&b.2))
                    .then_with(|| a.3.cmp(&b.3))
            });
            matched = keyed.into_iter().map(|(_, si, s, e)| (si, s, e)).collect();
        }
    }

    let total_lines = matched.len();
    let offset = query.offset.min(total_lines);
    let page = &matched[offset..total_lines.min(offset + limit)];

    // Cache tokenised byte offsets per document on this page only.
    type DocTokens = (String, Vec<(usize, usize, String)>);
    let mut doc_texts: HashMap<(usize, usize), DocTokens> = HashMap::new();
    let mut rows = Vec::with_capacity(page.len());
    const CONTEXT_WINDOW: usize = 20;

    for &(slice_idx, s, e) in page {
        let slice = &slices[slice_idx];
        let doc_idx = slice.doc_of_token[s as usize] as usize;
        let doc = &slice.docs[doc_idx];
        let key = (slice_idx, doc.document_id);
        let (text, word_tokens) = doc_texts.entry(key).or_insert_with(|| {
            let text = slice
                .texts
                .document_text(doc.document_id)
                .unwrap_or_default();
            let mut words = Vec::new();
            let _ = visit_tokens(&text, doc.document_id as u32, tokenization, |tok| {
                if tok.counts_as_word() {
                    words.push((tok.byte_start, tok.byte_end, tok.surface.to_string()));
                }
                Ok::<(), ()>(())
            });
            (text, words)
        });

        let local_start = (s - doc.global_token_start) as usize;
        let local_end = (e - doc.global_token_start) as usize + 1;
        let left_from = local_start.saturating_sub(CONTEXT_WINDOW);
        let right_to = (local_end + CONTEXT_WINDOW).min(word_tokens.len());

        let (left_text, node_text, right_text) =
            if local_start < local_end && local_end <= word_tokens.len() {
                let node_byte_start = word_tokens[local_start].0;
                let node_byte_end = word_tokens[local_end - 1].1;
                let left_byte_start = if left_from == 0 {
                    0
                } else {
                    word_tokens[left_from].0
                };
                let right_byte_end = word_tokens
                    .get(right_to)
                    .map_or(text.len(), |(start, _, _)| *start);
                (
                    Some(text[left_byte_start..node_byte_start].to_string()),
                    Some(text[node_byte_start..node_byte_end].to_string()),
                    Some(text[node_byte_end..right_byte_end].to_string()),
                )
            } else {
                (None, None, None)
            };

        let left_context: Vec<String> = word_tokens[left_from..local_start.min(word_tokens.len())]
            .iter()
            .map(|(_, _, surf)| surf.clone())
            .collect();
        let node_tokens: Vec<String> = word_tokens
            [local_start.min(word_tokens.len())..local_end.min(word_tokens.len())]
            .iter()
            .map(|(_, _, surf)| surf.clone())
            .collect();
        let right_context: Vec<String> = word_tokens[local_end.min(word_tokens.len())..right_to]
            .iter()
            .map(|(_, _, surf)| surf.clone())
            .collect();
        let node = node_tokens.join(" ");

        let marked_tokens = match query.filter.as_ref().and_then(|filter| {
            (filter.neighbour_kind == Some(NgramsNeighbourKind::Word))
                .then_some(filter.neighbour_word.as_deref())
                .flatten()
                .map(|word| (filter, word))
        }) {
            Some((filter, word)) => {
                if filter.wide {
                    if let (Some(lemmas), Some(li)) = (&slice.lemmas, &slice.lemma_index) {
                        let norm = slice.store.normalised_symbols();
                        let mut list: Vec<String> = li
                            .family_ids(word, lemmas)
                            .iter()
                            .map(|&id| norm[id as usize].clone())
                            .collect();
                        list.push(word.to_string());
                        list.sort();
                        list.dedup();
                        list
                    } else {
                        vec![word.to_string()]
                    }
                } else {
                    vec![word.to_string()]
                }
            }
            _ => Vec::new(),
        };

        rows.push(NgramsLineItem {
            row: ConcordanceRow {
                document_index: doc.document_id,
                source_path: doc.source_path.clone(),
                display_name: doc.display_name.clone(),
                token_index: local_start,
                node_token_length: node_tokens.len().max(1),
                left_context,
                node,
                right_context,
                left_text,
                node_text,
                right_text,
            },
            corpus_id: slice.id.clone(),
            corpus_name: slice.name.clone(),
            subcorpus: doc.subcorpus.clone(),
            title: doc.title.clone(),
            marked_tokens,
        });
    }

    NgramsLinesResult {
        query_index: q_idx,
        total_lines,
        offset,
        limit,
        rows,
    }
}

pub fn query_ngrams_time(
    slices: &[NgramsCorpusSlice],
    query: &NgramsTimeQuery,
) -> NgramsTimeResult {
    let period = match query.period_years {
        5 => 5,
        20 => 20,
        _ => 10,
    };
    let parsed = parse_ngrams_input(&query.input);
    let Some(slice) = slices.first() else {
        return NgramsTimeResult {
            period_years: period,
            undated_texts: 0,
            bins: Vec::new(),
        };
    };
    let all_hits = run_queries(slices, &parsed, &query.selection);
    let selected_mask = matcher::selection_mask(slice, &query.selection);

    let mut min_year = i32::MAX;
    let mut max_year = i32::MIN;
    let mut undated_texts = 0usize;
    for doc in &slice.docs {
        if !selected_mask[doc.store_index] {
            continue;
        }
        match doc.year {
            Some(year) => {
                min_year = min_year.min(year);
                max_year = max_year.max(year);
            }
            None => undated_texts += 1,
        }
    }
    if min_year > max_year {
        return NgramsTimeResult {
            period_years: period,
            undated_texts,
            bins: Vec::new(),
        };
    }

    let first_bin = (min_year / period) * period;
    let last_bin = (max_year / period) * period;
    let bin_count = ((last_bin - first_bin) / period + 1) as usize;
    let q_len = parsed.queries.len();
    let mut bins: Vec<NgramsTimeBin> = (0..bin_count)
        .map(|i| NgramsTimeBin {
            year: first_bin + i as i32 * period,
            tokens: 0,
            counts: vec![0; q_len],
            base_tokens: vec![0; q_len],
            base_texts: vec![0; q_len],
            contributing_texts: vec![0; q_len],
            texts: vec![0; q_len],
            interval_factors: vec![None; q_len],
        })
        .collect();
    let mut counts_by_text: Vec<Vec<Vec<(u64, u64)>>> = vec![vec![Vec::new(); q_len]; bin_count];

    let maps: Vec<HashMap<usize, u64>> = (0..q_len)
        .map(|q_idx| all_hits[q_idx][0].by_doc.iter().copied().collect())
        .collect();

    for doc in &slice.docs {
        if !selected_mask[doc.store_index] {
            continue;
        }
        let Some(year) = doc.year else {
            continue;
        };
        let bin_idx = (((year / period) * period - first_bin) / period) as usize;
        let t = doc.token_count as u64;
        let bin = &mut bins[bin_idx];
        bin.tokens += t;
        for q_idx in 0..q_len {
            let count = maps[q_idx].get(&doc.store_index).copied().unwrap_or(0);
            if all_hits[q_idx][0].base_docs[doc.store_index] {
                bin.base_tokens[q_idx] += t;
                bin.base_texts[q_idx] += 1;
                bin.contributing_texts[q_idx] += usize::from(t > 0);
                counts_by_text[bin_idx][q_idx].push((count, t));
            }
            bin.counts[q_idx] += count;
            bin.texts[q_idx] += usize::from(count > 0);
        }
    }
    for (bin, by_query) in bins.iter_mut().zip(&counts_by_text) {
        for (q_idx, texts) in by_query.iter().enumerate() {
            let interval = rate_and_interval(
                bin.counts[q_idx],
                bin.base_tokens[q_idx],
                texts.len(),
                texts.iter().copied(),
            );
            bin.interval_factors[q_idx] = interval
                .high_per_million
                .map(|high| high / interval.rate_per_million);
        }
    }

    NgramsTimeResult {
        period_years: period,
        undated_texts,
        bins,
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
