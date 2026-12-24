//! Reconstructs the types of the whole corpus from its surface index and maps them for display.
//!
//! The index keeps surface forms, so the types that the overview counted are rebuilt by grouping
//! surfaces under the corpus's own aggregation key. Totals therefore agree with the overview.

use super::build::{AnalysisCorpus, AnalysisSurfaceTerm, compute_dispersion};
use super::dispersion_reference::{DispersionReference, reference_for};
use super::overview::compare_type_sample;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::HashMap;
use ts_rs::TS;

/// Most types that one vocabulary map returns.
const VOCABULARY_MAP_LIMIT: usize = 100_000;

/// Frequency, document coverage and DP of the types that reach a minimum frequency.
///
/// The four arrays run in parallel, one position per type, highest frequency first.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct VocabularyMap {
    /// Types that reach the minimum frequency, including any left out of the arrays.
    pub total_types: usize,
    /// True when the arrays stop before the last of these types.
    pub truncated: bool,
    pub tokens: Vec<String>,
    #[ts(type = "Array<number>")]
    pub frequencies: Vec<u64>,
    pub document_frequencies: Vec<usize>,
    pub dispersions: Vec<f64>,
    /// One for each different value in `frequencies`, lowest frequency first.
    pub dispersion_references: Vec<DispersionReference>,
}

/// One type of the whole corpus, before any file selection.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct CorpusType {
    pub(super) token: String,
    pub(super) frequency: u64,
    pub(super) document_frequency: usize,
    pub(super) dispersion: f64,
}

/// Maps the types of the whole corpus with at least `minimum_frequency` occurrences.
pub fn query_vocabulary_map(corpus: &AnalysisCorpus, minimum_frequency: u64) -> VocabularyMap {
    vocabulary_map(
        ranked_corpus_types(corpus, minimum_frequency),
        &corpus.dispersion_references,
        VOCABULARY_MAP_LIMIT,
    )
}

fn vocabulary_map(
    mut types: Vec<CorpusType>,
    references: &[DispersionReference],
    limit: usize,
) -> VocabularyMap {
    let total_types = types.len();
    types.truncate(limit);
    let mut map = VocabularyMap {
        total_types,
        truncated: total_types > limit,
        tokens: Vec::with_capacity(types.len()),
        frequencies: Vec::with_capacity(types.len()),
        document_frequencies: Vec::with_capacity(types.len()),
        dispersions: Vec::with_capacity(types.len()),
        dispersion_references: map_references(&types, references),
    };
    for corpus_type in types {
        map.tokens.push(corpus_type.token);
        map.frequencies.push(corpus_type.frequency);
        map.document_frequencies
            .push(corpus_type.document_frequency);
        map.dispersions.push(corpus_type.dispersion);
    }
    map
}

/// Returns the references of the frequencies that the types have. The types start with the highest
/// frequency, and the references with the lowest.
fn map_references(
    types: &[CorpusType],
    references: &[DispersionReference],
) -> Vec<DispersionReference> {
    let mut frequencies = types
        .iter()
        .rev()
        .map(|corpus_type| corpus_type.frequency)
        .collect::<Vec<_>>();
    frequencies.dedup();
    frequencies
        .into_iter()
        .filter_map(|frequency| reference_for(references, frequency).copied())
        .collect()
}

/// Returns every type with at least `minimum_frequency` occurrences, highest frequency first and
/// then by token, which is the order of the frequency list.
pub(super) fn ranked_corpus_types(
    corpus: &AnalysisCorpus,
    minimum_frequency: u64,
) -> Vec<CorpusType> {
    let mut surfaces_by_key = HashMap::<String, Vec<&AnalysisSurfaceTerm>>::new();
    for surface_term in &corpus.surface_terms {
        surfaces_by_key
            .entry(corpus.tokenization.aggregation_key(&surface_term.token))
            .or_default()
            .push(surface_term);
    }
    let mut types = surfaces_by_key
        .into_iter()
        .filter_map(|(token, surfaces)| {
            let document_counts = merged_document_counts(&surfaces);
            let frequency = document_counts.iter().map(|(_, count)| count).sum::<u64>();
            (frequency >= minimum_frequency).then(|| CorpusType {
                token,
                frequency,
                document_frequency: document_counts.len(),
                dispersion: compute_dispersion(
                    &document_counts,
                    frequency,
                    &corpus.documents,
                    corpus.overview.total_tokens,
                ),
            })
        })
        .collect::<Vec<_>>();
    types.sort_unstable_by(|left, right| {
        compare_type_sample(left.frequency, &left.token, right.frequency, &right.token)
    });
    types
}

/// Adds the counts of several surfaces, keeping documents in ascending order so that DP sums its
/// terms in the same order as the frequency list.
fn merged_document_counts<'corpus>(
    surfaces: &[&'corpus AnalysisSurfaceTerm],
) -> Cow<'corpus, [(usize, u64)]> {
    if let [surface] = surfaces {
        return Cow::Borrowed(&surface.document_counts);
    }
    let mut document_counts = surfaces
        .iter()
        .flat_map(|surface| surface.document_counts.iter().copied())
        .collect::<Vec<_>>();
    document_counts.sort_unstable_by_key(|(document_id, _)| *document_id);
    document_counts.dedup_by(|next, kept| {
        let same_document = next.0 == kept.0;
        if same_document {
            kept.1 += next.1;
        }
        same_document
    });
    Cow::Owned(document_counts)
}

#[cfg(test)]
#[path = "vocabulary_tests.rs"]
mod tests;
