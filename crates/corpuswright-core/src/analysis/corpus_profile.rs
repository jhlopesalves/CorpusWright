//! Profiles the whole corpus: document lengths, frequency spectrum, coverage and dispersion.
//!
//! The spectrum is complete, unlike the sampled one in the overview. The coverage curve and the
//! type lists are bounded, so the response does not grow with the vocabulary.

use super::build::AnalysisCorpus;
use super::dispersion_reference::{DispersionReference, reference_for};
use super::overview::{
    FrequencySpectrumPoint, PLANE_LOUD_MIN_FREQUENCY, document_frequency_threshold, numeric_only,
};
use super::overview_distribution::quantile;
use super::vocabulary::{CorpusType, ranked_corpus_types};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

const CURVE_CONSECUTIVE_RANKS: usize = 60;
const CURVE_POINT_LIMIT: usize = 400;
const DISPERSION_BAND_MINIMA: [u64; 6] = [10, 30, 100, 300, 1_000, 3_000];
const EXTRACTION_LIST_LIMIT: usize = 18;
const DISPERSION_LIST_LIMIT: usize = 24;
const WIDESPREAD_DOCUMENT_SHARE: f64 = 0.90;

/// Numbers that describe the whole corpus, independent of any file selection.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CorpusProfile {
    /// Token count of every document, in ascending order.
    #[ts(type = "Array<number>")]
    pub document_lengths: Vec<u64>,
    /// Every frequency that occurs, in ascending order.
    pub frequency_spectrum: Vec<FrequencySpectrumPoint>,
    /// Ranks 1 to 60, then ranks at equal logarithmic steps up to the last type.
    pub coverage_curve: Vec<CoverageCurvePoint>,
    pub dispersion_bands: Vec<DispersionBand>,
    /// Types made of digits and numeric separators, as the overview counts them.
    pub numeric_only_types: ProfileTypeList,
    /// Types of one Unicode scalar that is not a digit.
    pub single_character_types: ProfileTypeList,
    /// Types with at least 1,000 occurrences and DP above its random mean, by descending excess.
    pub frequent_concentrated_types: ProfileTypeList,
    /// Types in at least 90% of the documents.
    pub widespread_types: ProfileTypeList,
}

/// One rank of the frequency list and the token share covered down to it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CoverageCurvePoint {
    pub rank: usize,
    pub token: String,
    #[ts(type = "number")]
    pub frequency: u64,
    pub cumulative_share: f64,
}

/// Dispersion of the types whose frequency falls in one band.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DispersionBand {
    #[ts(type = "number")]
    pub minimum_frequency: u64,
    /// Highest frequency in the band; the last band has no upper limit.
    #[ts(type = "number | null")]
    pub maximum_frequency: Option<u64>,
    pub type_count: usize,
    /// Absent when no type falls in the band.
    pub percentiles: Option<DispersionPercentiles>,
    /// Median, over the types of the band, of the mean DP when their occurrences are placed at
    /// random. Absent when no type falls in the band.
    pub median_random_dispersion: Option<f64>,
}

/// DP percentiles, interpolated linearly between neighbouring types.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DispersionPercentiles {
    pub p5: f64,
    pub p25: f64,
    pub p50: f64,
    pub p75: f64,
    pub p95: f64,
}

/// The first types that meet a condition, with the number that meet it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProfileTypeList {
    pub total_count: usize,
    pub items: Vec<ProfileType>,
}

/// One type in a profile list.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProfileType {
    pub token: String,
    #[ts(type = "number")]
    pub frequency: u64,
    pub document_frequency: usize,
    pub dispersion: f64,
    pub random_dp: Option<f64>,
}

/// Computes the profile of the whole corpus.
pub fn query_corpus_profile(corpus: &AnalysisCorpus) -> CorpusProfile {
    let types = ranked_corpus_types(corpus, 1);
    let mut document_lengths = corpus
        .documents
        .iter()
        .map(|document| document.summary.token_count)
        .collect::<Vec<_>>();
    document_lengths.sort_unstable();
    let widespread_minimum =
        document_frequency_threshold(corpus.documents.len(), WIDESPREAD_DOCUMENT_SHARE);

    // Compare a type with its own reference, and keep the frequency and token
    // order when the differences are identical.
    let references = &corpus.dispersion_references;
    let excess = |term: &CorpusType| {
        reference_for(references, term.frequency)
            .map(|reference| term.dispersion - reference.random_dispersion)
    };
    let mut concentrated = types
        .iter()
        .filter(|term| term.frequency >= PLANE_LOUD_MIN_FREQUENCY)
        .filter_map(|term| {
            excess(term)
                .filter(|value| *value > 0.0)
                .map(|value| (term, value))
        })
        .collect::<Vec<_>>();
    concentrated.sort_by(|left, right| right.1.total_cmp(&left.1));

    CorpusProfile {
        document_lengths,
        frequency_spectrum: complete_frequency_spectrum(&types),
        coverage_curve: coverage_curve(&types, corpus.overview.total_tokens),
        dispersion_bands: dispersion_bands(&types, &corpus.dispersion_references),
        numeric_only_types: type_list(
            types
                .iter()
                .filter(|corpus_type| numeric_only(&corpus_type.token)),
            EXTRACTION_LIST_LIMIT,
            references,
        ),
        single_character_types: type_list(
            types
                .iter()
                .filter(|corpus_type| single_character_without_digit(&corpus_type.token)),
            EXTRACTION_LIST_LIMIT,
            references,
        ),
        frequent_concentrated_types: type_list(
            concentrated.into_iter().map(|(term, _)| term),
            DISPERSION_LIST_LIMIT,
            references,
        ),
        widespread_types: type_list(
            types
                .iter()
                .filter(|corpus_type| corpus_type.document_frequency >= widespread_minimum),
            DISPERSION_LIST_LIMIT,
            references,
        ),
    }
}

fn complete_frequency_spectrum(types: &[CorpusType]) -> Vec<FrequencySpectrumPoint> {
    let mut type_counts = BTreeMap::<u64, usize>::new();
    for corpus_type in types {
        *type_counts.entry(corpus_type.frequency).or_default() += 1;
    }
    type_counts
        .into_iter()
        .map(|(frequency, type_count)| FrequencySpectrumPoint {
            frequency,
            type_count,
        })
        .collect()
}

fn coverage_curve(types: &[CorpusType], total_tokens: u64) -> Vec<CoverageCurvePoint> {
    let mut ranks = curve_ranks(types.len()).into_iter().peekable();
    let mut cumulative = 0u64;
    let mut points = Vec::with_capacity(ranks.len());
    for (index, corpus_type) in types.iter().enumerate() {
        cumulative += corpus_type.frequency;
        let rank = index + 1;
        if ranks.next_if_eq(&rank).is_some() {
            points.push(CoverageCurvePoint {
                rank,
                token: corpus_type.token.clone(),
                frequency: corpus_type.frequency,
                cumulative_share: cumulative as f64 / total_tokens as f64,
            });
        }
    }
    points
}

/// Returns ascending, distinct ranks. Near rank 60 a logarithmic step can be shorter than one
/// rank, so rounding may leave fewer points than the limit.
fn curve_ranks(type_count: usize) -> Vec<usize> {
    let mut ranks = (1..=type_count.min(CURVE_CONSECUTIVE_RANKS)).collect::<Vec<_>>();
    if type_count > CURVE_CONSECUTIVE_RANKS {
        let start = CURVE_CONSECUTIVE_RANKS as f64;
        let steps = CURVE_POINT_LIMIT - CURVE_CONSECUTIVE_RANKS;
        let ratio = type_count as f64 / start;
        ranks.extend(
            (1..steps)
                .map(|step| (start * ratio.powf(step as f64 / steps as f64)).round() as usize),
        );
        ranks.push(type_count);
        ranks.dedup();
    }
    ranks
}

fn dispersion_bands(
    types: &[CorpusType],
    references: &[DispersionReference],
) -> Vec<DispersionBand> {
    DISPERSION_BAND_MINIMA
        .iter()
        .enumerate()
        .map(|(index, &minimum_frequency)| {
            let maximum_frequency = DISPERSION_BAND_MINIMA.get(index + 1).map(|next| next - 1);
            let band_types = types
                .iter()
                .filter(|corpus_type| {
                    corpus_type.frequency >= minimum_frequency
                        && maximum_frequency.is_none_or(|maximum| corpus_type.frequency <= maximum)
                })
                .collect::<Vec<_>>();
            let mut dispersions = band_types
                .iter()
                .map(|corpus_type| corpus_type.dispersion)
                .collect::<Vec<_>>();
            dispersions.sort_unstable_by(f64::total_cmp);
            let mut random_dispersions = band_types
                .iter()
                .filter_map(|corpus_type| reference_for(references, corpus_type.frequency))
                .map(|reference| reference.random_dispersion)
                .collect::<Vec<_>>();
            random_dispersions.sort_unstable_by(f64::total_cmp);
            DispersionBand {
                minimum_frequency,
                maximum_frequency,
                type_count: dispersions.len(),
                percentiles: dispersion_percentiles(&dispersions),
                median_random_dispersion: quantile(&random_dispersions, 0.5),
            }
        })
        .collect()
}

fn dispersion_percentiles(sorted_dispersions: &[f64]) -> Option<DispersionPercentiles> {
    Some(DispersionPercentiles {
        p5: quantile(sorted_dispersions, 0.05)?,
        p25: quantile(sorted_dispersions, 0.25)?,
        p50: quantile(sorted_dispersions, 0.50)?,
        p75: quantile(sorted_dispersions, 0.75)?,
        p95: quantile(sorted_dispersions, 0.95)?,
    })
}

fn single_character_without_digit(token: &str) -> bool {
    let mut characters = token.chars();
    characters
        .next()
        .is_some_and(|character| !character.is_numeric())
        && characters.next().is_none()
}

fn type_list<'types>(
    matching: impl Iterator<Item = &'types CorpusType>,
    limit: usize,
    references: &[DispersionReference],
) -> ProfileTypeList {
    let mut total_count = 0usize;
    let mut items = Vec::with_capacity(limit);
    for corpus_type in matching {
        total_count += 1;
        if items.len() < limit {
            items.push(ProfileType {
                token: corpus_type.token.clone(),
                frequency: corpus_type.frequency,
                document_frequency: corpus_type.document_frequency,
                dispersion: corpus_type.dispersion,
                random_dp: reference_for(references, corpus_type.frequency)
                    .map(|reference| reference.random_dispersion),
            });
        }
    }
    ProfileTypeList { total_count, items }
}

#[cfg(test)]
#[path = "corpus_profile_tests.rs"]
mod tests;
