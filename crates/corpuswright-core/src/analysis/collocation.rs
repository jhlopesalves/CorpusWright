//! Aggregates collocates for Concordance and projects bounded result pages.
//!
//! The contingency table is built from tokens, after Evert, extended manuscript of "Corpora and
//! collocations", section 5.1. Its population is the selected tokens without those that belong to
//! an occurrence of the query, and its first row is the tokens inside at least one window. Each
//! token counts once, however many windows it is in.
//!
//! Indexed aggregation stores candidate-proportional state and admits the combined resident index
//! and peak aggregate estimate before work proceeds. A memory refusal is terminal for that request,
//! preserving the resource bound across backend routing.

use super::build::AnalysisDocumentSelection;
use super::concordance::{
    ConcordanceBackendUsed, ConcordanceDocument, ConcordanceError, ConcordanceFallbackReason,
    ConcordanceSearchContext, concordance_key, resolve_concordance_query_tokens,
    selected_concordance_document_ids, selected_indexed_document_ids, visit_index_query_hits,
};
use super::frequency::SortDirection;
use super::shared::{StopwordLanguage, stopword_matches};
use crate::analysis::concordance::index::{
    IndexStore, SurfaceIndexCancellationToken, SurfaceIndexError, SurfaceIndexHit,
    SurfaceIndexQuery, SurfaceIndexResourceLimits, SurfaceIndexTokenRecord,
};
use crate::text::tokenisation::{TokenizationConfig, visit_tokens};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet, VecDeque};
use std::ops::Range;
use std::sync::OnceLock;
use ts_rs::TS;

const CONCORDANCE_COLLOCATION_DEFAULT_SPAN: usize = 5;
const CONCORDANCE_COLLOCATION_MAX_SPAN: usize = 20;
const CONCORDANCE_COLLOCATION_DEFAULT_LIMIT: usize = 100;
const CONCORDANCE_COLLOCATION_MAX_LIMIT: usize = 2_000;
pub const CONCORDANCE_MAX_COMBINED_BYTES_ENV: &str = "CORPUSWRIGHT_CONCORDANCE_MAX_COMBINED_BYTES";
pub const DEFAULT_CONCORDANCE_MAX_COMBINED_BYTES: u64 = 1_610_612_736;
pub const DEFAULT_CONCORDANCE_ANALYSIS_SAFETY_MARGIN_BYTES: u64 = 268_435_456;

static DEFAULT_ANALYSIS_MEMORY_LIMITS: OnceLock<ConcordanceAnalysisMemoryLimits> = OnceLock::new();

/// Bounds the two large concordance-owned analysis structures.
///
/// The estimate covers the resident surface index, projected collocation aggregate, and a safety
/// margin for concordance allocations outside those structures. Complete process RSS also includes
/// the runtime, source buffers, and unrelated application state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConcordanceAnalysisMemoryLimits {
    pub max_combined_bytes: u64,
    pub safety_margin_bytes: u64,
}

impl Default for ConcordanceAnalysisMemoryLimits {
    fn default() -> Self {
        *DEFAULT_ANALYSIS_MEMORY_LIMITS.get_or_init(Self::from_environment)
    }
}

impl ConcordanceAnalysisMemoryLimits {
    pub const fn conservative() -> Self {
        Self {
            max_combined_bytes: DEFAULT_CONCORDANCE_MAX_COMBINED_BYTES,
            safety_margin_bytes: DEFAULT_CONCORDANCE_ANALYSIS_SAFETY_MARGIN_BYTES,
        }
    }

    pub fn from_environment() -> Self {
        let max_combined_bytes = std::env::var(CONCORDANCE_MAX_COMBINED_BYTES_ENV)
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .filter(|value| *value > 0)
            .unwrap_or(DEFAULT_CONCORDANCE_MAX_COMBINED_BYTES);
        Self {
            max_combined_bytes,
            safety_margin_bytes: DEFAULT_CONCORDANCE_ANALYSIS_SAFETY_MARGIN_BYTES,
        }
    }

    /// Installs the product runtime's already-validated defaults before work begins.
    pub fn install_as_default(self) -> Result<(), Self> {
        DEFAULT_ANALYSIS_MEMORY_LIMITS.set(self)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConcordanceAnalysisMemoryEstimate {
    pub estimated_resident_index_bytes: u64,
    pub projected_aggregate_bytes: u64,
    pub safety_margin_bytes: u64,
    pub combined_limit_bytes: u64,
    pub combined_projected_bytes: u64,
    pub remaining_collocation_bytes: u64,
}

impl ConcordanceAnalysisMemoryEstimate {
    /// Admits a projected aggregate within the configured combined analysis budget.
    ///
    /// Checked subtraction makes an index-plus-margin excess a typed refusal before aggregation.
    /// Candidate growth is checked again during indexed finalisation.
    pub fn admit(
        estimated_resident_index_bytes: u64,
        projected_aggregate_bytes: u64,
        limits: ConcordanceAnalysisMemoryLimits,
    ) -> Result<Self, ConcordanceError> {
        let remaining_collocation_bytes = limits
            .max_combined_bytes
            .checked_sub(estimated_resident_index_bytes)
            .and_then(|remaining| remaining.checked_sub(limits.safety_margin_bytes))
            .ok_or(ConcordanceError::AnalysisMemoryLimitExceeded {
                estimated_resident_index_bytes,
                projected_aggregate_bytes,
                combined_limit_bytes: limits.max_combined_bytes,
                safety_margin_bytes: limits.safety_margin_bytes,
            })?;
        if projected_aggregate_bytes > remaining_collocation_bytes {
            return Err(ConcordanceError::AnalysisMemoryLimitExceeded {
                estimated_resident_index_bytes,
                projected_aggregate_bytes,
                combined_limit_bytes: limits.max_combined_bytes,
                safety_margin_bytes: limits.safety_margin_bytes,
            });
        }
        Ok(Self {
            estimated_resident_index_bytes,
            projected_aggregate_bytes,
            safety_margin_bytes: limits.safety_margin_bytes,
            combined_limit_bytes: limits.max_combined_bytes,
            combined_projected_bytes: estimated_resident_index_bytes
                .saturating_add(projected_aggregate_bytes)
                .saturating_add(limits.safety_margin_bytes),
            remaining_collocation_bytes,
        })
    }
}

/// Span side used for surface-token collocation around a concordance node.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ConcordanceCollocationDirection {
    Left,
    Right,
    #[default]
    Both,
}

/// Association measure used to rank surface-token concordance collocates.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ConcordanceCollocationMeasure {
    Mi,
    Mi3,
    TScore,
    ZScore,
    #[default]
    G2,
    LogRatio,
}

/// Primary key used to rank surface-token concordance collocates before truncation.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ConcordanceCollocationSortKey {
    #[default]
    Association,
    NearQuery,
    CorpusFrequency,
}

/// Parameters for a surface-token collocation profile around concordance nodes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConcordanceCollocationQuery {
    #[serde(default)]
    pub selection: AnalysisDocumentSelection,
    pub query: String,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub span: usize,
    #[serde(default)]
    pub direction: ConcordanceCollocationDirection,
    #[serde(default = "default_collocation_floor")]
    #[ts(type = "number")]
    pub min_cooccurrence: u64,
    #[serde(default = "default_collocation_floor")]
    #[ts(type = "number")]
    pub min_collocate_frequency: u64,
    #[serde(default)]
    pub hide_stopwords: bool,
    #[serde(default)]
    pub sort_measure: ConcordanceCollocationMeasure,
    #[serde(default)]
    pub sort_key: ConcordanceCollocationSortKey,
    #[serde(default)]
    pub sort_direction: SortDirection,
    #[serde(default)]
    pub limit: usize,
}

/// Tokens of one collocate by distance from the nearest occurrence, for distances of 1 to 5.
///
/// At equal distances a token is on the left. With a window of 5 or less they add up to `o11`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConcordanceCollocatePositionCounts {
    #[ts(type = "Array<number>")]
    pub left: Vec<u64>,
    #[ts(type = "Array<number>")]
    pub right: Vec<u64>,
}

/// One surface-token collocate with contingency counts and association scores.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConcordanceCollocateRow {
    pub surface: String,
    /// Tokens of the collocate inside at least one window, each once.
    #[ts(type = "number")]
    pub o11: u64,
    #[ts(type = "number")]
    pub o12: u64,
    #[ts(type = "number")]
    pub o21: u64,
    #[ts(type = "number")]
    pub o22: u64,
    /// Tokens of the collocate in the selected texts.
    #[ts(type = "number")]
    pub collocate_frequency: u64,
    pub position_counts: ConcordanceCollocatePositionCounts,
    pub mi: Option<f64>,
    pub mi3: Option<f64>,
    pub t_score: Option<f64>,
    pub z_score: Option<f64>,
    pub g2: Option<f64>,
    pub log_ratio: Option<f64>,
}

/// Surface-token collocation profile for the current concordance query.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConcordanceCollocationResult {
    pub query: String,
    pub case_sensitive: bool,
    pub span: usize,
    pub direction: ConcordanceCollocationDirection,
    #[ts(type = "number")]
    pub min_cooccurrence: u64,
    #[ts(type = "number")]
    pub min_collocate_frequency: u64,
    pub hide_stopwords: bool,
    pub sort_measure: ConcordanceCollocationMeasure,
    pub sort_key: ConcordanceCollocationSortKey,
    pub sort_direction: SortDirection,
    pub limit: usize,
    /// Tokens inside at least one window, each once. The sides overlap, so the value for both
    /// can be lower than the sum of the other two.
    #[ts(type = "number")]
    pub r1: u64,
    /// Tokens of the selected texts, without those that belong to an occurrence of the query.
    #[ts(type = "number")]
    pub n: u64,
    /// Occurrences of the query.
    #[ts(type = "number")]
    pub f_node: u64,
    pub total_candidates: usize,
    pub rows: Vec<ConcordanceCollocateRow>,
    /// The independently bounded association list; the plot retains all candidates in rows.
    pub association_rows: Vec<ConcordanceCollocateRow>,
    pub association_candidates: usize,
}

/// Aggregation inputs normalised with the same tokenisation as KWIC.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConcordanceCollocationAggregationSignature {
    pub query: String,
    pub case_sensitive: bool,
}

/// Tokens by distance from the nearest occurrence, for distances of 1 to 20, as seen from each side.
///
/// A token between two occurrences is on the left of one and on the right of the other, so the two
/// sides cannot be added. `nearest` holds such a token once, under the nearer occurrence.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ConcordanceCollocationDistanceCounts {
    left: [u64; CONCORDANCE_COLLOCATION_MAX_SPAN],
    right: [u64; CONCORDANCE_COLLOCATION_MAX_SPAN],
    nearest: CollocationSides,
}

/// The tokens within reach on either side, split by the side of the nearest occurrence.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct CollocationSides {
    left: [u64; CONCORDANCE_COLLOCATION_MAX_SPAN],
    right: [u64; CONCORDANCE_COLLOCATION_MAX_SPAN],
}

/// Corpus-scan output for concordance collocates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConcordanceCollocationAggregate {
    pub signature: ConcordanceCollocationAggregationSignature,
    pub symbols: Vec<String>,
    pub candidate_counts: HashMap<u32, ConcordanceCollocationDistanceCounts>,
    pub collocate_frequencies: Vec<u64>,
    /// Every token within reach of an occurrence, forms of the query included.
    pub r1: ConcordanceCollocationDistanceCounts,
    /// Selected tokens without those that belong to an occurrence.
    pub n: u64,
    pub f_node: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoutedConcordanceCollocationAggregate {
    pub aggregate: ConcordanceCollocationAggregate,
    pub backend_used: ConcordanceBackendUsed,
    pub index_rebuilt: bool,
}

/// Test/benchmark-facing instrumentation for collocation aggregation.
// These diagnostic fields are intentionally retained as evidence for focused tests and benchmarks;
// production aggregation only constructs the snapshot.
#[allow(dead_code)]
#[derive(Debug, Clone, Default)]
pub struct CollocationAggregationStats {
    pub candidates_visited: u64,
    pub valid_node_occurrences: u64,
    pub aggregate_entries: usize,
    pub projected_aggregate_bytes: u64,
    pub peak_aggregate_entries: usize,
    pub peak_candidate_entries: usize,
    pub peak_projected_bytes: u64,
    pub final_projected_bytes: u64,
    pub candidate_symbol_bytes: u64,
    pub final_candidate_count: usize,
    pub estimated_resident_index_bytes: u64,
    pub combined_limit_bytes: u64,
    pub safety_margin_bytes: u64,
    pub remaining_collocation_bytes: u64,
    pub combined_projected_bytes: u64,
    pub max_span_cache_reuse: bool,
    pub index_reuse: bool,
    pub fallback_used: bool,
    pub fallback_reason: Option<ConcordanceFallbackReason>,
}

/// Distances of a token from the nearest occurrence on each side of it, where one is within reach.
///
/// `left` is set for a token that stands to the left of an occurrence.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CollocationDistances {
    left: Option<usize>,
    right: Option<usize>,
}

impl CollocationDistances {
    /// Places the token at `index` between the end of the occurrence before it and the start of
    /// the occurrence after it. Returns `None` when neither is within reach.
    fn between(
        index: usize,
        previous_end: Option<usize>,
        next_start: Option<usize>,
    ) -> Option<Self> {
        let within_reach = |distance: &usize| *distance <= CONCORDANCE_COLLOCATION_MAX_SPAN;
        let distances = Self {
            left: next_start.map(|start| start - index).filter(within_reach),
            right: previous_end.map(|end| index + 1 - end).filter(within_reach),
        };
        (distances.left.is_some() || distances.right.is_some()).then_some(distances)
    }
}

#[derive(Default)]
struct IndexedCollocationCandidates {
    counts: HashMap<u32, ConcordanceCollocationDistanceCounts>,
    r1: ConcordanceCollocationDistanceCounts,
    f_node: u64,
    /// Tokens that belong to an occurrence, each once.
    node_tokens: u64,
    /// Query-component counts inside the union of actual matched spans.
    node_counts: HashMap<u32, u64>,
    candidates_visited: u64,
    peak_candidate_entries: usize,
    peak_projected_bytes: u64,
}

impl ConcordanceCollocationDistanceCounts {
    fn add(&mut self, distances: CollocationDistances) {
        if let Some(distance) = distances.left {
            self.left[distance - 1] += 1;
        }
        if let Some(distance) = distances.right {
            self.right[distance - 1] += 1;
        }
        match (distances.left, distances.right) {
            (Some(left), right) if right.is_none_or(|right| left <= right) => {
                self.nearest.left[left - 1] += 1;
            }
            (_, Some(right)) => self.nearest.right[right - 1] += 1,
            _ => {}
        }
    }

    /// Returns the counts to the left and to the right that belong to a direction.
    fn sides(&self, direction: ConcordanceCollocationDirection) -> (&[u64], &[u64]) {
        match direction {
            ConcordanceCollocationDirection::Left => (&self.left, &[]),
            ConcordanceCollocationDirection::Right => (&[], &self.right),
            ConcordanceCollocationDirection::Both => (&self.nearest.left, &self.nearest.right),
        }
    }

    fn sum(&self, span: usize, direction: ConcordanceCollocationDirection) -> u64 {
        let (left, right) = self.sides(direction);
        left.iter().take(span).chain(right.iter().take(span)).sum()
    }

    fn first_five(
        &self,
        span: usize,
        direction: ConcordanceCollocationDirection,
    ) -> ConcordanceCollocatePositionCounts {
        let positions = |side: &[u64]| {
            let mut counts = vec![0; 5];
            for (position, count) in counts.iter_mut().zip(side).take(span) {
                *position = *count;
            }
            counts
        };
        let (left, right) = self.sides(direction);
        ConcordanceCollocatePositionCounts {
            left: positions(left),
            right: positions(right),
        }
    }
}

fn default_collocation_floor() -> u64 {
    5
}

fn concordance_collocation_span(span: usize) -> usize {
    if span == 0 {
        CONCORDANCE_COLLOCATION_DEFAULT_SPAN
    } else {
        span.clamp(1, CONCORDANCE_COLLOCATION_MAX_SPAN)
    }
}

fn concordance_collocation_limit(limit: usize) -> usize {
    if limit == 0 {
        CONCORDANCE_COLLOCATION_DEFAULT_LIMIT
    } else {
        limit.clamp(1, CONCORDANCE_COLLOCATION_MAX_LIMIT)
    }
}

/// Counts the tokens around the hits of the index, which arrive in text order.
///
/// The tokens between two occurrences are counted when the second one arrives, and those after the
/// last occurrence of a text when the text ends. No token is visited twice.
struct IndexedCollocationWindows<'store, Store> {
    store: &'store Store,
    case_sensitive: bool,
    candidates: IndexedCollocationCandidates,
    signature_bytes: u64,
    limits: SurfaceIndexResourceLimits,
    cancellation: &'store SurfaceIndexCancellationToken,
    document_id: Option<usize>,
    records: &'store [SurfaceIndexTokenRecord],
    /// End of the latest occurrence in the current text.
    previous_end: Option<usize>,
}

impl<Store: IndexStore> IndexedCollocationWindows<'_, Store> {
    fn check_cancelled(&self, count: u64) -> Result<(), ConcordanceError> {
        if count.is_multiple_of(1_024) && self.cancellation.is_cancelled() {
            return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
        }
        Ok(())
    }

    fn add_hit(&mut self, hit: SurfaceIndexHit) -> Result<(), ConcordanceError> {
        self.check_cancelled(self.candidates.f_node)?;
        if self.document_id != Some(hit.document_id) {
            self.finish_document()?;
            self.records = self
                .store
                .records_for_document(hit.document_id)
                .ok_or_else(|| collocation_inconsistent_index_error(&hit))?;
            self.document_id = Some(hit.document_id);
        }
        let start = hit.token_ordinal_in_document;
        let end = start
            .checked_add(hit.node_token_length)
            .filter(|end| *end > start && *end <= self.records.len())
            .ok_or_else(|| collocation_inconsistent_index_error(&hit))?;
        self.candidates.f_node = self.candidates.f_node.saturating_add(1);

        // An occurrence that overlaps the one before leaves no token between them.
        let gap_start = self.previous_end.unwrap_or(0).min(start);
        let right_reach = self.previous_end.map_or(gap_start, |previous_end| {
            previous_end
                .saturating_add(CONCORDANCE_COLLOCATION_MAX_SPAN)
                .clamp(gap_start, start)
        });
        let left_reach = start
            .saturating_sub(CONCORDANCE_COLLOCATION_MAX_SPAN)
            .max(right_reach);
        self.add_tokens(gap_start..right_reach, Some(start))?;
        self.add_tokens(left_reach..start, Some(start))?;

        let first_new = start.max(self.previous_end.unwrap_or(0));
        for index in first_new..end {
            let symbol = self
                .store
                .concordance_symbol_id_for_record(&self.records[index], self.case_sensitive)
                .ok_or_else(|| collocation_inconsistent_index_error(&hit))?;
            *self.candidates.node_counts.entry(symbol).or_default() += 1;
        }
        self.candidates.node_tokens += (end - first_new) as u64;
        self.previous_end = Some(end);
        Ok(())
    }

    fn finish_document(&mut self) -> Result<(), ConcordanceError> {
        if let Some(previous_end) = self.previous_end {
            let reach = previous_end
                .saturating_add(CONCORDANCE_COLLOCATION_MAX_SPAN)
                .min(self.records.len());
            self.add_tokens(previous_end..reach, None)?;
        }
        self.previous_end = None;
        Ok(())
    }

    fn add_tokens(
        &mut self,
        range: Range<usize>,
        next_start: Option<usize>,
    ) -> Result<(), ConcordanceError> {
        for index in range {
            self.candidates.candidates_visited =
                self.candidates.candidates_visited.saturating_add(1);
            self.check_cancelled(self.candidates.candidates_visited)?;
            let Some(distances) =
                CollocationDistances::between(index, self.previous_end, next_start)
            else {
                continue;
            };
            self.candidates.r1.add(distances);
            let symbol_id = self
                .store
                .concordance_symbol_id_for_record(&self.records[index], self.case_sensitive)
                .ok_or({
                    ConcordanceError::Index(SurfaceIndexError::InconsistentStore {
                        document_id: self.document_id.unwrap_or_default(),
                        token_ordinal_in_document: index,
                        node_token_length: 1,
                    })
                })?;
            self.candidate_counts(symbol_id)?.add(distances);
        }
        Ok(())
    }

    /// Returns the counts of a candidate, admitting a new one within the memory limit.
    fn candidate_counts(
        &mut self,
        symbol_id: u32,
    ) -> Result<&mut ConcordanceCollocationDistanceCounts, ConcordanceError> {
        let candidates = &mut self.candidates;
        if !candidates.counts.contains_key(&symbol_id) {
            let projected = indexed_candidate_discovery_bytes(
                self.signature_bytes,
                candidates.counts.len().saturating_add(1),
            );
            if projected > self.limits.max_projected_resident_index_bytes {
                return Err(ConcordanceError::Index(
                    SurfaceIndexError::ProjectedResidentIndexExceedsLimit {
                        projected_bytes: projected,
                        limit_bytes: self.limits.max_projected_resident_index_bytes,
                    },
                ));
            }
            candidates
                .counts
                .try_reserve(1)
                .map_err(collocation_allocation("indexed collocation candidates"))?;
            candidates.peak_projected_bytes = candidates.peak_projected_bytes.max(projected);
            candidates.peak_candidate_entries = candidates.counts.len() + 1;
        }
        Ok(candidates.counts.entry(symbol_id).or_default())
    }
}

fn conservative_hash_map_bytes(entries: usize, key_bytes: usize, value_bytes: usize) -> u64 {
    (entries as u64)
        .saturating_mul((key_bytes.saturating_add(value_bytes).saturating_add(16)) as u64)
        .saturating_mul(2)
}

fn indexed_candidate_discovery_bytes(signature_bytes: u64, candidate_count: usize) -> u64 {
    (std::mem::size_of::<ConcordanceCollocationAggregate>() as u64)
        .saturating_add(signature_bytes)
        .saturating_add(conservative_hash_map_bytes(
            candidate_count,
            std::mem::size_of::<u32>(),
            std::mem::size_of::<ConcordanceCollocationDistanceCounts>(),
        ))
}

fn indexed_final_aggregate_bytes(
    signature_bytes: u64,
    candidate_count: usize,
    candidate_symbol_bytes: u64,
) -> u64 {
    (std::mem::size_of::<ConcordanceCollocationAggregate>() as u64)
        .saturating_add(signature_bytes)
        .saturating_add(candidate_symbol_bytes)
        .saturating_add(
            (candidate_count as u64)
                .saturating_mul(std::mem::size_of::<String>() as u64)
                .saturating_mul(2),
        )
        .saturating_add(
            (candidate_count as u64)
                .saturating_mul(std::mem::size_of::<u64>() as u64)
                .saturating_mul(2),
        )
        .saturating_add(conservative_hash_map_bytes(
            candidate_count,
            std::mem::size_of::<u32>(),
            std::mem::size_of::<ConcordanceCollocationDistanceCounts>(),
        ))
}

fn indexed_finalisation_peak_bytes(
    signature_bytes: u64,
    candidate_count: usize,
    candidate_symbol_bytes: u64,
) -> u64 {
    indexed_candidate_discovery_bytes(signature_bytes, candidate_count)
        .saturating_add(indexed_final_aggregate_bytes(
            signature_bytes,
            candidate_count,
            candidate_symbol_bytes,
        ))
        .saturating_add(conservative_hash_map_bytes(
            candidate_count,
            std::mem::size_of::<u32>(),
            std::mem::size_of::<u32>(),
        ))
        .saturating_add(
            (candidate_count as u64)
                .saturating_mul(std::mem::size_of::<(u32, &str)>() as u64)
                .saturating_mul(2),
        )
}

fn finite_score(value: f64) -> Option<f64> {
    value.is_finite().then_some(value)
}

fn log2_positive(value: f64) -> Option<f64> {
    (value.is_finite() && value > 0.0).then(|| value.log2())
}

fn g2_cell_contribution(observed: f64, expected: f64) -> Option<f64> {
    if observed < 0.0 || expected < 0.0 {
        return None;
    }
    if observed == 0.0 {
        return Some(0.0);
    }
    if expected <= 0.0 {
        return None;
    }
    finite_score(observed * (observed / expected).ln())
}

fn collocation_g2(
    observed: [f64; 4],
    row_totals: [f64; 2],
    column_totals: [f64; 2],
    n: f64,
) -> Option<f64> {
    let [r1, r2] = row_totals;
    let [c1, c2] = column_totals;
    if n <= 0.0 || r1 < 0.0 || r2 < 0.0 || c1 < 0.0 || c2 < 0.0 {
        return None;
    }
    let expected = [r1 * c1 / n, r1 * c2 / n, r2 * c1 / n, r2 * c2 / n];
    let mut sum = 0.0;
    for (observed, expected) in observed.into_iter().zip(expected) {
        sum += g2_cell_contribution(observed, expected)?;
    }
    finite_score(2.0 * sum)
}

fn collocation_row(
    surface: String,
    o11: u64,
    collocate_frequency: u64,
    r1: u64,
    n: u64,
    position_counts: ConcordanceCollocatePositionCounts,
) -> ConcordanceCollocateRow {
    // No cell can be negative: a token of the collocate counts once, and none is in the query.
    let o12 = r1 - o11;
    let o21 = collocate_frequency - o11;
    let o22 = n - r1 - o21;

    let o11_f = o11 as f64;
    let r1_f = r1 as f64;
    let n_f = n as f64;
    let f_c_f = collocate_frequency as f64;
    let r2_f = n_f - r1_f;
    let c2_f = n_f - f_c_f;
    let e11 = if n > 0 { r1_f * f_c_f / n_f } else { 0.0 };

    let mi = log2_positive(o11_f / e11);
    let mi3 = log2_positive(o11_f.powi(3) / e11);
    let t_score = if o11 > 0 {
        finite_score((o11_f - e11) / o11_f.sqrt())
    } else {
        None
    };
    let z_score = if e11 > 0.0 {
        finite_score((o11_f - e11) / e11.sqrt())
    } else {
        None
    };
    let g2 = collocation_g2(
        [o11_f, o12 as f64, o21 as f64, o22 as f64],
        [r1_f, r2_f],
        [f_c_f, c2_f],
        n_f,
    );
    let log_ratio = if r1_f > 0.0 && r2_f > 0.0 && o21 > 0 {
        log2_positive((o11_f / r1_f) / (o21 as f64 / r2_f))
    } else {
        None
    };

    ConcordanceCollocateRow {
        surface,
        o11,
        o12,
        o21,
        o22,
        collocate_frequency,
        position_counts,
        mi,
        mi3,
        t_score,
        z_score,
        g2,
        log_ratio,
    }
}

fn collocation_score_for_measure(
    row: &ConcordanceCollocateRow,
    measure: ConcordanceCollocationMeasure,
) -> Option<f64> {
    match measure {
        ConcordanceCollocationMeasure::Mi => row.mi,
        ConcordanceCollocationMeasure::Mi3 => row.mi3,
        ConcordanceCollocationMeasure::TScore => row.t_score,
        ConcordanceCollocationMeasure::ZScore => row.z_score,
        ConcordanceCollocationMeasure::G2 => row.g2,
        ConcordanceCollocationMeasure::LogRatio => row.log_ratio,
    }
}

fn compare_collocation_rows(
    left: &ConcordanceCollocateRow,
    right: &ConcordanceCollocateRow,
    sort_key: ConcordanceCollocationSortKey,
    measure: ConcordanceCollocationMeasure,
    sort_direction: SortDirection,
) -> Ordering {
    fn compare_count(left: u64, right: u64, sort_direction: SortDirection) -> Ordering {
        match sort_direction {
            SortDirection::Asc => left.cmp(&right),
            SortDirection::Desc => right.cmp(&left),
        }
    }

    fn compare_score(
        left: &ConcordanceCollocateRow,
        right: &ConcordanceCollocateRow,
        measure: ConcordanceCollocationMeasure,
        sort_direction: SortDirection,
    ) -> Ordering {
        match (
            collocation_score_for_measure(left, measure),
            collocation_score_for_measure(right, measure),
        ) {
            (Some(left_score), Some(right_score)) => {
                let ordering = match measure {
                    ConcordanceCollocationMeasure::Mi | ConcordanceCollocationMeasure::LogRatio => {
                        // The common query denominator cancels. Compare shares without rounding.
                        (u128::from(left.o11) * u128::from(right.collocate_frequency))
                            .cmp(&(u128::from(right.o11) * u128::from(left.collocate_frequency)))
                    }
                    _ => left_score
                        .partial_cmp(&right_score)
                        .unwrap_or(Ordering::Equal),
                };
                match sort_direction {
                    SortDirection::Asc => ordering,
                    SortDirection::Desc => ordering.reverse(),
                }
            }
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => Ordering::Equal,
        }
    }

    let score_ordering = match (sort_key, sort_direction) {
        (ConcordanceCollocationSortKey::Association, direction) => {
            compare_score(left, right, measure, direction)
        }
        (ConcordanceCollocationSortKey::NearQuery, direction) => {
            compare_count(left.o11, right.o11, direction)
        }
        (ConcordanceCollocationSortKey::CorpusFrequency, direction) => compare_count(
            left.collocate_frequency,
            right.collocate_frequency,
            direction,
        ),
    };
    score_ordering
        .then_with(|| compare_score(left, right, measure, SortDirection::Desc))
        .then_with(|| right.o11.cmp(&left.o11))
        .then_with(|| right.collocate_frequency.cmp(&left.collocate_frequency))
        .then_with(|| left.surface.cmp(&right.surface))
}

#[derive(Clone)]
struct NumericCollocationRow {
    symbol_id: u32,
    row: ConcordanceCollocateRow,
}

fn compare_numeric_collocation_rows(
    left: &NumericCollocationRow,
    right: &NumericCollocationRow,
    query: &ConcordanceCollocationQuery,
    symbols: &[String],
) -> Ordering {
    compare_collocation_rows(
        &left.row,
        &right.row,
        query.sort_key,
        query.sort_measure,
        query.sort_direction,
    )
    .then_with(|| symbols[left.symbol_id as usize].cmp(&symbols[right.symbol_id as usize]))
}

fn push_bounded_collocation_row(
    heap: &mut Vec<NumericCollocationRow>,
    row: NumericCollocationRow,
    limit: usize,
    query: &ConcordanceCollocationQuery,
    symbols: &[String],
) {
    if limit == 0 {
        return;
    }
    if heap.len() < limit {
        heap.push(row);
        let mut index = heap.len() - 1;
        while index > 0 {
            let parent = (index - 1) / 2;
            if compare_numeric_collocation_rows(&heap[index], &heap[parent], query, symbols)
                != Ordering::Greater
            {
                break;
            }
            heap.swap(index, parent);
            index = parent;
        }
        return;
    }
    if compare_numeric_collocation_rows(&row, &heap[0], query, symbols) != Ordering::Less {
        return;
    }
    heap[0] = row;
    let mut index = 0;
    loop {
        let left = index * 2 + 1;
        if left >= heap.len() {
            break;
        }
        let right = left + 1;
        let mut worse = left;
        if right < heap.len()
            && compare_numeric_collocation_rows(&heap[right], &heap[left], query, symbols)
                == Ordering::Greater
        {
            worse = right;
        }
        if compare_numeric_collocation_rows(&heap[worse], &heap[index], query, symbols)
            != Ordering::Greater
        {
            break;
        }
        heap.swap(index, worse);
        index = worse;
    }
}

fn resolve_concordance_collocation_aggregation(
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
) -> Result<(ConcordanceCollocationAggregationSignature, Vec<String>), ConcordanceError> {
    let query_tokens = resolve_concordance_query_tokens(&query.query, tokenization_config)?;
    let query_keys = query_tokens
        .iter()
        .map(|token| concordance_key(token, query.case_sensitive))
        .collect::<Vec<_>>();
    Ok((
        ConcordanceCollocationAggregationSignature {
            query: query_tokens.join(" "),
            case_sensitive: query.case_sensitive,
        },
        query_keys,
    ))
}

/// Normalises the corpus-scan inputs used to key a cached collocation aggregate.
pub fn concordance_collocation_aggregation_signature(
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
) -> Result<ConcordanceCollocationAggregationSignature, ConcordanceError> {
    resolve_concordance_collocation_aggregation(query, tokenization_config)
        .map(|(signature, _)| signature)
}

struct NumericCollocationBuilder {
    symbols: Vec<String>,
    symbol_ids: HashMap<String, u32>,
    candidate_counts: HashMap<u32, ConcordanceCollocationDistanceCounts>,
    collocate_frequencies: Vec<u64>,
    r1: ConcordanceCollocationDistanceCounts,
    n: u64,
    f_node: u64,
    limits: SurfaceIndexResourceLimits,
    cancellation: SurfaceIndexCancellationToken,
    peak_candidate_entries: usize,
}

impl NumericCollocationBuilder {
    fn new(
        limits: SurfaceIndexResourceLimits,
        cancellation: SurfaceIndexCancellationToken,
    ) -> Self {
        Self {
            symbols: Vec::new(),
            symbol_ids: HashMap::new(),
            candidate_counts: HashMap::new(),
            collocate_frequencies: Vec::new(),
            r1: ConcordanceCollocationDistanceCounts::default(),
            n: 0,
            f_node: 0,
            limits,
            cancellation,
            peak_candidate_entries: 0,
        }
    }

    fn check_cancelled(&self) -> Result<(), ConcordanceError> {
        if self.f_node.is_multiple_of(1_024) && self.cancellation.is_cancelled() {
            return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
        }
        Ok(())
    }

    fn intern(&mut self, key: &str) -> Result<u32, ConcordanceError> {
        if let Some(id) = self.symbol_ids.get(key) {
            return Ok(*id);
        }
        let projected = self.projected_bytes().saturating_add(
            key.len() as u64
                + std::mem::size_of::<String>() as u64
                + std::mem::size_of::<u64>() as u64
                + 96,
        );
        if projected > self.limits.max_projected_resident_index_bytes {
            return Err(ConcordanceError::Index(
                SurfaceIndexError::ProjectedResidentIndexExceedsLimit {
                    projected_bytes: projected,
                    limit_bytes: self.limits.max_projected_resident_index_bytes,
                },
            ));
        }
        let id = u32::try_from(self.symbols.len()).map_err(|_| {
            ConcordanceError::Index(SurfaceIndexError::Allocation(
                "collocation symbol table exceeds u32 capacity".to_string(),
            ))
        })?;
        self.symbols
            .try_reserve(1)
            .map_err(collocation_allocation("collocation symbols"))?;
        self.collocate_frequencies
            .try_reserve(1)
            .map_err(collocation_allocation("collocation frequencies"))?;
        self.symbol_ids
            .try_reserve(1)
            .map_err(collocation_allocation("collocation symbol lookup"))?;
        let mut owned = String::new();
        owned
            .try_reserve(key.len())
            .map_err(collocation_allocation("collocation symbol text"))?;
        owned.push_str(key);
        self.symbols.push(owned.clone());
        self.collocate_frequencies.push(0);
        self.symbol_ids.insert(owned, id);
        Ok(id)
    }

    fn add_window_candidate(
        &mut self,
        symbol_id: u32,
        distances: CollocationDistances,
    ) -> Result<(), ConcordanceError> {
        self.r1.add(distances);
        if !self.candidate_counts.contains_key(&symbol_id) {
            let projected = self
                .projected_bytes()
                .saturating_add(std::mem::size_of::<ConcordanceCollocationDistanceCounts>() as u64)
                .saturating_add(32);
            if projected > self.limits.max_projected_resident_index_bytes {
                return Err(ConcordanceError::Index(
                    SurfaceIndexError::ProjectedResidentIndexExceedsLimit {
                        projected_bytes: projected,
                        limit_bytes: self.limits.max_projected_resident_index_bytes,
                    },
                ));
            }
            self.candidate_counts
                .try_reserve(1)
                .map_err(collocation_allocation("collocation candidate counts"))?;
        }
        self.candidate_counts
            .entry(symbol_id)
            .or_default()
            .add(distances);
        if self.candidate_counts.len() > self.peak_candidate_entries {
            self.peak_candidate_entries = self.candidate_counts.len();
        }
        Ok(())
    }

    fn projected_bytes(&self) -> u64 {
        self.symbols
            .iter()
            .map(|symbol| symbol.len() as u64)
            .sum::<u64>()
            + (self.symbols.len()
                * (std::mem::size_of::<String>() + std::mem::size_of::<u64>() + 96))
                as u64
            + (self.candidate_counts.len()
                * (std::mem::size_of::<ConcordanceCollocationDistanceCounts>() + 32))
                as u64
    }

    fn finish(
        self,
        signature: ConcordanceCollocationAggregationSignature,
    ) -> (ConcordanceCollocationAggregate, CollocationAggregationStats) {
        let candidate_symbol_bytes = self
            .candidate_counts
            .keys()
            .filter_map(|id| self.symbols.get(*id as usize))
            .map(|symbol| symbol.len() as u64)
            .sum();
        let final_projected_bytes = self.projected_bytes();
        let stats = CollocationAggregationStats {
            valid_node_occurrences: self.f_node,
            aggregate_entries: self.candidate_counts.len(),
            projected_aggregate_bytes: final_projected_bytes,
            peak_aggregate_entries: self.peak_candidate_entries,
            peak_candidate_entries: self.peak_candidate_entries,
            peak_projected_bytes: final_projected_bytes,
            final_projected_bytes,
            candidate_symbol_bytes,
            final_candidate_count: self.candidate_counts.len(),
            ..Default::default()
        };
        let aggregate = ConcordanceCollocationAggregate {
            signature,
            symbols: self.symbols,
            candidate_counts: self.candidate_counts,
            collocate_frequencies: self.collocate_frequencies,
            r1: self.r1,
            n: self.n,
            f_node: self.f_node,
        };
        (aggregate, stats)
    }
}

fn collocation_allocation(
    purpose: &'static str,
) -> impl FnOnce(std::collections::TryReserveError) -> ConcordanceError {
    move |error| {
        ConcordanceError::Index(SurfaceIndexError::Allocation(format!("{purpose}: {error}")))
    }
}

fn aggregate_collocation_document_streaming(
    builder: &mut NumericCollocationBuilder,
    document: &ConcordanceDocument,
    query_keys: &[String],
    case_sensitive: bool,
    tokenization_config: &TokenizationConfig,
) -> Result<(), ConcordanceError> {
    let document_id = u32::try_from(document.document_index)
        .map_err(|_| ConcordanceError::InvalidDocumentIdentity)?;
    let mut window = StreamingCollocationWindow {
        node_length: query_keys.len(),
        ..Default::default()
    };
    visit_tokens(&document.text, document_id, tokenization_config, |token| {
        if !token.counts_as_word() {
            return Ok(());
        }
        let key = concordance_key(token.surface, case_sensitive);
        let symbol_id = builder.intern(&key)?;
        window.tokens.push_back(symbol_id);
        if window.ends_with(query_keys, &builder.symbols) {
            builder.f_node += 1;
            builder.check_cancelled()?;
            window.starts.push_back(window.end() - window.node_length);
        }
        // The first token waits until every occurrence that can reach it has been seen.
        while window.tokens.len() >= CONCORDANCE_COLLOCATION_MAX_SPAN + window.node_length {
            window.count_first_token(builder)?;
        }
        Ok::<(), ConcordanceError>(())
    })?;
    while !window.tokens.is_empty() {
        window.count_first_token(builder)?;
    }
    Ok(())
}

/// The latest tokens of a text that is read once, with the occurrences of the query near them.
#[derive(Default)]
struct StreamingCollocationWindow {
    node_length: usize,
    tokens: VecDeque<u32>,
    /// Position in the text of the first token held.
    first: usize,
    /// Starts of the occurrences after the first token held.
    starts: VecDeque<usize>,
    /// End of the latest occurrence that starts at or before the first token held.
    previous_end: Option<usize>,
}

impl StreamingCollocationWindow {
    fn end(&self) -> usize {
        self.first + self.tokens.len()
    }

    fn ends_with(&self, query_keys: &[String], symbols: &[String]) -> bool {
        self.tokens.len() >= query_keys.len()
            && self
                .tokens
                .iter()
                .rev()
                .zip(query_keys.iter().rev())
                .all(|(id, key)| symbols[*id as usize] == *key)
    }

    /// Takes the first token out and counts it, unless it belongs to an occurrence.
    fn count_first_token(
        &mut self,
        builder: &mut NumericCollocationBuilder,
    ) -> Result<(), ConcordanceError> {
        let Some(symbol_id) = self.tokens.pop_front() else {
            return Ok(());
        };
        let index = self.first;
        self.first += 1;
        if self.starts.front() == Some(&index) {
            self.starts.pop_front();
            self.previous_end = Some(index + self.node_length);
        }
        if self.previous_end.is_some_and(|end| index < end) {
            return Ok(());
        }
        builder.n += 1;
        builder.collocate_frequencies[symbol_id as usize] = builder.collocate_frequencies
            [symbol_id as usize]
            .checked_add(1)
            .ok_or_else(|| {
                ConcordanceError::Index(SurfaceIndexError::Allocation(
                    "collocation frequency overflow".into(),
                ))
            })?;
        match CollocationDistances::between(index, self.previous_end, self.starts.front().copied())
        {
            Some(distances) => builder.add_window_candidate(symbol_id, distances),
            None => Ok(()),
        }
    }
}

/// Counts collocate candidates around every concordance hit in the selected documents.
pub fn aggregate_concordance_collocations_documents(
    documents: &[ConcordanceDocument],
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
    cancellation: SurfaceIndexCancellationToken,
) -> Result<ConcordanceCollocationAggregate, ConcordanceError> {
    let (signature, query_keys) =
        resolve_concordance_collocation_aggregation(query, tokenization_config)?;
    let selected_document_ids = selected_concordance_document_ids(documents, &query.selection);

    let mut ordered_documents = Vec::new();
    ordered_documents
        .try_reserve(documents.len())
        .map_err(collocation_allocation("collocation document ordering"))?;
    ordered_documents.extend(
        documents
            .iter()
            .filter(|document| selected_document_ids.contains(&document.document_index)),
    );
    ordered_documents.sort_by_key(|document| document.document_index);
    let analysis_limits = ConcordanceAnalysisMemoryLimits::default();
    let admission = ConcordanceAnalysisMemoryEstimate::admit(0, 0, analysis_limits)?;
    let mut surface_limits = SurfaceIndexResourceLimits::default();
    surface_limits.max_projected_resident_index_bytes = surface_limits
        .max_projected_resident_index_bytes
        .min(admission.remaining_collocation_bytes);
    let mut builder = NumericCollocationBuilder::new(surface_limits, cancellation.clone());
    for document in ordered_documents {
        if cancellation.is_cancelled() {
            return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
        }
        aggregate_collocation_document_streaming(
            &mut builder,
            document,
            &query_keys,
            query.case_sensitive,
            tokenization_config,
        )?;
    }
    let (aggregate, _stats) = builder.finish(signature);
    Ok(aggregate)
}

#[allow(clippy::too_many_arguments)]
fn finalise_indexed_collocation_candidates(
    store: &impl IndexStore,
    signature: ConcordanceCollocationAggregationSignature,
    selected_document_ids: &HashSet<usize>,
    selected_tokens: u64,
    candidates: IndexedCollocationCandidates,
    case_sensitive: bool,
    cancellation: &SurfaceIndexCancellationToken,
    limits: SurfaceIndexResourceLimits,
    before_frequency_scan: impl FnOnce(),
) -> Result<(ConcordanceCollocationAggregate, CollocationAggregationStats), ConcordanceError> {
    if cancellation.is_cancelled() {
        return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
    }
    let signature_bytes = signature.query.len() as u64;
    let candidate_count = candidates.counts.len();
    let mut source_ids = Vec::new();
    source_ids
        .try_reserve_exact(candidate_count)
        .map_err(collocation_allocation(
            "indexed collocation candidate ordering",
        ))?;
    source_ids.extend(candidates.counts.keys().copied());
    source_ids.sort_unstable();

    // Index symbol IDs provide a deterministic source order. Compact local IDs keep the frequency
    // vector proportional to observed candidates and copy each retained symbol exactly once.

    let mut candidate_symbols = Vec::new();
    candidate_symbols
        .try_reserve_exact(candidate_count)
        .map_err(collocation_allocation(
            "indexed candidate symbol references",
        ))?;
    let mut candidate_symbol_bytes = 0u64;
    for (index, source_id) in source_ids.iter().enumerate() {
        if index.is_multiple_of(1_024) && cancellation.is_cancelled() {
            return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
        }
        let symbol = store
            .concordance_symbol_for_id(*source_id, case_sensitive)
            .ok_or(ConcordanceError::InvalidHitIdentity)?;
        candidate_symbol_bytes = candidate_symbol_bytes.saturating_add(symbol.len() as u64);
        candidate_symbols.push((*source_id, symbol));
    }
    drop(source_ids);

    let finalisation_peak =
        indexed_finalisation_peak_bytes(signature_bytes, candidate_count, candidate_symbol_bytes);
    if finalisation_peak > limits.max_projected_resident_index_bytes {
        return Err(ConcordanceError::Index(
            SurfaceIndexError::ProjectedResidentIndexExceedsLimit {
                projected_bytes: finalisation_peak,
                limit_bytes: limits.max_projected_resident_index_bytes,
            },
        ));
    }

    let mut symbols = Vec::new();
    symbols
        .try_reserve_exact(candidate_count)
        .map_err(collocation_allocation("indexed candidate symbols"))?;
    let mut collocate_frequencies = Vec::new();
    collocate_frequencies
        .try_reserve_exact(candidate_count)
        .map_err(collocation_allocation("indexed candidate frequencies"))?;
    collocate_frequencies.resize(candidate_count, 0u64);
    let mut source_to_local = HashMap::<u32, u32>::new();
    source_to_local
        .try_reserve(candidate_count)
        .map_err(collocation_allocation("indexed candidate remapping"))?;

    for (local_index, &(source_id, source)) in candidate_symbols.iter().enumerate() {
        if local_index.is_multiple_of(1_024) && cancellation.is_cancelled() {
            return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
        }
        let local_id = u32::try_from(local_index).map_err(|_| {
            ConcordanceError::Index(SurfaceIndexError::Allocation(
                "indexed collocation candidates exceed u32 capacity".to_string(),
            ))
        })?;
        let mut owned = String::new();
        owned
            .try_reserve_exact(source.len())
            .map_err(collocation_allocation("indexed candidate symbol text"))?;
        owned.push_str(source);
        symbols.push(owned);
        source_to_local.insert(source_id, local_id);
    }

    let IndexedCollocationCandidates {
        counts: source_counts,
        r1,
        f_node,
        node_tokens,
        node_counts,
        candidates_visited,
        peak_candidate_entries,
        peak_projected_bytes,
    } = candidates;
    let mut candidate_counts = HashMap::new();
    candidate_counts
        .try_reserve(candidate_count)
        .map_err(collocation_allocation("indexed compact candidate counts"))?;
    for (source_id, counts) in source_counts {
        let local_id = source_to_local
            .get(&source_id)
            .copied()
            .ok_or(ConcordanceError::InvalidHitIdentity)?;
        candidate_counts.insert(local_id, counts);
    }

    // The frequency pass scans selected token records once and updates candidate-local counters.
    // Periodic cancellation checks bound response latency without synchronising every token.
    before_frequency_scan();
    let mut frequency_records_seen = 0u64;
    for document in store
        .indexed_documents()
        .filter(|document| selected_document_ids.contains(&document.document_id))
    {
        if cancellation.is_cancelled() {
            return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
        }
        let records = store.records_for_document(document.document_id).ok_or({
            ConcordanceError::Index(SurfaceIndexError::InconsistentStore {
                document_id: document.document_id,
                token_ordinal_in_document: 0,
                node_token_length: 0,
            })
        })?;
        for record in records {
            frequency_records_seen = frequency_records_seen.saturating_add(1);
            if frequency_records_seen.is_multiple_of(16_384) && cancellation.is_cancelled() {
                return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
            }
            let source_id = store
                .concordance_symbol_id_for_record(record, case_sensitive)
                .ok_or({
                    ConcordanceError::Index(SurfaceIndexError::InconsistentStore {
                        document_id: document.document_id,
                        token_ordinal_in_document: 0,
                        node_token_length: 1,
                    })
                })?;
            let Some(&local_id) = source_to_local.get(&source_id) else {
                continue;
            };
            let frequency = &mut collocate_frequencies[local_id as usize];
            *frequency = frequency.checked_add(1).ok_or_else(|| {
                ConcordanceError::Index(SurfaceIndexError::Allocation(
                    "indexed collocation frequency overflow".to_string(),
                ))
            })?;
        }
    }
    for (source_id, count) in node_counts {
        if let Some(&local_id) = source_to_local.get(&source_id) {
            let frequency = &mut collocate_frequencies[local_id as usize];
            *frequency = frequency
                .checked_sub(count)
                .ok_or(ConcordanceError::InvalidHitIdentity)?;
        }
    }
    drop(source_to_local);
    drop(candidate_symbols);

    let final_projected_bytes =
        indexed_final_aggregate_bytes(signature_bytes, candidate_count, candidate_symbol_bytes);
    let stats = CollocationAggregationStats {
        candidates_visited,
        valid_node_occurrences: f_node,
        aggregate_entries: candidate_count,
        projected_aggregate_bytes: final_projected_bytes,
        peak_aggregate_entries: peak_candidate_entries,
        peak_candidate_entries,
        peak_projected_bytes: peak_projected_bytes.max(finalisation_peak),
        final_projected_bytes,
        candidate_symbol_bytes,
        final_candidate_count: candidate_count,
        ..Default::default()
    };
    Ok((
        ConcordanceCollocationAggregate {
            signature,
            symbols,
            candidate_counts,
            collocate_frequencies,
            r1,
            n: selected_tokens - node_tokens,
            f_node,
        },
        stats,
    ))
}

pub fn aggregate_concordance_collocations_index(
    store: &impl IndexStore,
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
    cancellation: SurfaceIndexCancellationToken,
) -> Result<(ConcordanceCollocationAggregate, CollocationAggregationStats), ConcordanceError> {
    aggregate_concordance_collocations_index_with_memory_limits(
        store,
        query,
        tokenization_config,
        cancellation,
        SurfaceIndexResourceLimits::default(),
        ConcordanceAnalysisMemoryLimits::default(),
    )
}

fn aggregate_concordance_collocations_index_with_memory_limits(
    store: &impl IndexStore,
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
    cancellation: SurfaceIndexCancellationToken,
    mut surface_limits: SurfaceIndexResourceLimits,
    analysis_limits: ConcordanceAnalysisMemoryLimits,
) -> Result<(ConcordanceCollocationAggregate, CollocationAggregationStats), ConcordanceError> {
    // Combined admission accounts for the index already held in memory. The remaining byte budget
    // becomes the aggregate limit used during candidate discovery and finalisation.
    let estimated_resident_index_bytes = store.estimated_resident_bytes();
    let initial_estimate = ConcordanceAnalysisMemoryEstimate::admit(
        estimated_resident_index_bytes,
        0,
        analysis_limits,
    )?;
    let combined_budget_is_binding = initial_estimate.remaining_collocation_bytes
        < surface_limits.max_projected_resident_index_bytes;
    surface_limits.max_projected_resident_index_bytes = surface_limits
        .max_projected_resident_index_bytes
        .min(initial_estimate.remaining_collocation_bytes);

    match aggregate_concordance_collocations_index_with_limits(
        store,
        query,
        tokenization_config,
        cancellation,
        surface_limits,
    ) {
        Ok((aggregate, mut stats)) => {
            let estimate = ConcordanceAnalysisMemoryEstimate::admit(
                estimated_resident_index_bytes,
                stats.peak_projected_bytes,
                analysis_limits,
            )?;
            stats.estimated_resident_index_bytes = estimate.estimated_resident_index_bytes;
            stats.combined_limit_bytes = estimate.combined_limit_bytes;
            stats.safety_margin_bytes = estimate.safety_margin_bytes;
            stats.remaining_collocation_bytes = estimate.remaining_collocation_bytes;
            stats.combined_projected_bytes = estimate.combined_projected_bytes;
            Ok((aggregate, stats))
        }
        Err(ConcordanceError::Index(SurfaceIndexError::ProjectedResidentIndexExceedsLimit {
            projected_bytes,
            ..
        })) if combined_budget_is_binding => Err(ConcordanceError::AnalysisMemoryLimitExceeded {
            estimated_resident_index_bytes,
            projected_aggregate_bytes: projected_bytes,
            combined_limit_bytes: analysis_limits.max_combined_bytes,
            safety_margin_bytes: analysis_limits.safety_margin_bytes,
        }),
        Err(error) => Err(error),
    }
}

fn aggregate_concordance_collocations_index_with_limits(
    store: &impl IndexStore,
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
    cancellation: SurfaceIndexCancellationToken,
    limits: SurfaceIndexResourceLimits,
) -> Result<(ConcordanceCollocationAggregate, CollocationAggregationStats), ConcordanceError> {
    let (signature, _) = resolve_concordance_collocation_aggregation(query, tokenization_config)?;
    let index_query = SurfaceIndexQuery::from_surface_text_with_case(
        &query.query,
        query.case_sensitive,
        tokenization_config,
    )
    .map_err(collocation_error_from_surface_index)?;
    let selected_document_ids = selected_indexed_document_ids(store, &query.selection);
    let selected_tokens = store
        .indexed_documents()
        .filter(|document| selected_document_ids.contains(&document.document_id))
        .map(|document| document.token_count as u64)
        .sum();
    let signature_bytes = signature.query.len() as u64;
    let mut windows = IndexedCollocationWindows {
        store,
        case_sensitive: query.case_sensitive,
        candidates: IndexedCollocationCandidates {
            peak_projected_bytes: indexed_candidate_discovery_bytes(signature_bytes, 0),
            ..Default::default()
        },
        signature_bytes,
        limits,
        cancellation: &cancellation,
        document_id: None,
        records: &[],
        previous_end: None,
    };
    visit_index_query_hits(store, &index_query, |hit| {
        if selected_document_ids.contains(&hit.document_id) {
            windows.add_hit(hit)?;
        }
        Ok(())
    })?;
    windows.finish_document()?;
    let candidates = windows.candidates;
    finalise_indexed_collocation_candidates(
        store,
        signature,
        &selected_document_ids,
        selected_tokens,
        candidates,
        query.case_sensitive,
        &cancellation,
        limits,
        || {},
    )
}

pub fn aggregate_concordance_collocations_routed_provider<Resolve, Progress>(
    document_slots: usize,
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
    context: &mut ConcordanceSearchContext,
    cancellation: &SurfaceIndexCancellationToken,
    resolve: Resolve,
    report_progress: Progress,
) -> Result<RoutedConcordanceCollocationAggregate, ConcordanceError>
where
    Resolve: FnMut(usize) -> Option<ConcordanceDocument>,
    Progress: FnMut(crate::analysis::ConcordanceProgress),
{
    let (index, index_rebuilt) = context.index_for_provider(
        document_slots,
        tokenization_config,
        cancellation,
        resolve,
        report_progress,
    )?;
    let (aggregate, _stats) = aggregate_concordance_collocations_index(
        index.store(),
        query,
        tokenization_config,
        cancellation.clone(),
    )?;
    Ok(RoutedConcordanceCollocationAggregate {
        aggregate,
        backend_used: ConcordanceBackendUsed::Index,
        index_rebuilt,
    })
}

pub fn aggregate_concordance_collocations_scan_provider<Resolve>(
    document_slots: usize,
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
    cancellation: &SurfaceIndexCancellationToken,
    mut resolve: Resolve,
) -> Result<RoutedConcordanceCollocationAggregate, ConcordanceError>
where
    Resolve: FnMut(usize) -> Option<ConcordanceDocument>,
{
    let (signature, query_keys) =
        resolve_concordance_collocation_aggregation(query, tokenization_config)?;
    let analysis_limits = ConcordanceAnalysisMemoryLimits::default();
    let admission = ConcordanceAnalysisMemoryEstimate::admit(0, 0, analysis_limits)?;
    let mut surface_limits = SurfaceIndexResourceLimits::default();
    surface_limits.max_projected_resident_index_bytes = surface_limits
        .max_projected_resident_index_bytes
        .min(admission.remaining_collocation_bytes);
    let mut builder = NumericCollocationBuilder::new(surface_limits, cancellation.clone());
    for document_index in 0..document_slots {
        let selected = if query.selection.all_documents {
            !query.selection.excluded_ids.contains(&document_index)
        } else {
            query.selection.ids.contains(&document_index)
        };
        if !selected {
            continue;
        }
        let Some(document) = resolve(document_index) else {
            continue;
        };
        if document.document_index != document_index {
            return Err(ConcordanceError::InvalidDocumentIdentity);
        }
        aggregate_collocation_document_streaming(
            &mut builder,
            &document,
            &query_keys,
            query.case_sensitive,
            tokenization_config,
        )?;
    }
    let (aggregate, _stats) = builder.finish(signature);
    Ok(RoutedConcordanceCollocationAggregate {
        aggregate,
        backend_used: ConcordanceBackendUsed::Scan,
        index_rebuilt: false,
    })
}

fn collocation_error_from_surface_index(error: SurfaceIndexError) -> ConcordanceError {
    match error {
        SurfaceIndexError::EmptyQuery => ConcordanceError::EmptyQuery,
        error => ConcordanceError::Index(error),
    }
}

fn collocation_inconsistent_index_error(hit: &SurfaceIndexHit) -> ConcordanceError {
    ConcordanceError::Index(SurfaceIndexError::InconsistentStore {
        document_id: hit.document_id,
        token_ordinal_in_document: hit.token_ordinal_in_document,
        node_token_length: hit.node_token_length,
    })
}

/// Applies presentation filters, scoring, ranking, and truncation to a cached aggregate.
pub fn query_concordance_collocations_from_aggregate(
    aggregate: &ConcordanceCollocationAggregate,
    query: &ConcordanceCollocationQuery,
) -> ConcordanceCollocationResult {
    let span = concordance_collocation_span(query.span);
    let direction = query.direction;
    let limit = concordance_collocation_limit(query.limit);
    let r1 = aggregate.r1.sum(span, direction);
    let mut retained = Vec::<NumericCollocationRow>::new();
    let _ = retained.try_reserve(limit);
    let mut total_candidates = 0usize;
    let mut association_candidates = 0usize;
    let mut associated = Vec::<NumericCollocationRow>::new();
    for (&symbol_id, counts) in &aggregate.candidate_counts {
        let Some(surface) = aggregate.symbols.get(symbol_id as usize) else {
            continue;
        };
        if query.hide_stopwords
            && stopword_matches(
                surface,
                StopwordLanguage::from_subtag(query.language.as_deref()),
            )
        {
            continue;
        }
        let collocate_frequency = aggregate
            .collocate_frequencies
            .get(symbol_id as usize)
            .copied()
            .unwrap_or_default();
        let o11 = counts.sum(span, direction);
        if o11 == 0
            || o11 < query.min_cooccurrence
            || collocate_frequency < query.min_collocate_frequency
        {
            continue;
        }
        total_candidates += 1;
        let row = NumericCollocationRow {
            symbol_id,
            row: collocation_row(
                String::new(),
                o11,
                collocate_frequency,
                r1,
                aggregate.n,
                counts.first_five(span, direction),
            ),
        };
        if query.sort_key == ConcordanceCollocationSortKey::Association
            && u128::from(row.row.o11) * u128::from(row.row.o22)
                > u128::from(row.row.o21) * u128::from(row.row.o12)
            && collocation_score_for_measure(&row.row, query.sort_measure)
                .is_some_and(f64::is_finite)
        {
            association_candidates += 1;
            push_bounded_collocation_row(
                &mut associated,
                row.clone(),
                limit,
                query,
                &aggregate.symbols,
            );
        }
        push_bounded_collocation_row(&mut retained, row, limit, query, &aggregate.symbols);
    }
    retained.sort_by(|left, right| {
        compare_numeric_collocation_rows(left, right, query, &aggregate.symbols)
    });
    let rows = retained
        .into_iter()
        .map(|mut retained| {
            retained.row.surface = aggregate.symbols[retained.symbol_id as usize].clone();
            retained.row
        })
        .collect::<Vec<_>>();

    associated.sort_by(|left, right| {
        compare_numeric_collocation_rows(left, right, query, &aggregate.symbols)
    });
    let association_rows = associated
        .into_iter()
        .map(|mut retained| {
            retained.row.surface = aggregate.symbols[retained.symbol_id as usize].clone();
            retained.row
        })
        .collect();
    ConcordanceCollocationResult {
        query: aggregate.signature.query.clone(),
        case_sensitive: aggregate.signature.case_sensitive,
        span,
        direction,
        min_cooccurrence: query.min_cooccurrence,
        min_collocate_frequency: query.min_collocate_frequency,
        hide_stopwords: query.hide_stopwords,
        sort_measure: query.sort_measure,
        sort_key: query.sort_key,
        sort_direction: query.sort_direction,
        limit,
        r1,
        n: aggregate.n,
        f_node: aggregate.f_node,
        total_candidates,
        rows,
        association_rows,
        association_candidates,
    }
}

/// Computes surface-token collocates around every concordance hit in the selected documents.
pub fn query_concordance_collocations_documents(
    documents: &[ConcordanceDocument],
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
    cancellation: &SurfaceIndexCancellationToken,
) -> Result<ConcordanceCollocationResult, ConcordanceError> {
    let aggregate = aggregate_concordance_collocations_documents(
        documents,
        query,
        tokenization_config,
        cancellation.clone(),
    )?;
    Ok(query_concordance_collocations_from_aggregate(
        &aggregate, query,
    ))
}

#[cfg(test)]
#[path = "collocation_tests.rs"]
mod tests;
