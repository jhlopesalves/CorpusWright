//! Gives, for a frequency and the lengths of the documents, the DP that a type would have at least
//! and the DP that it would have by chance.
//!
//! DP depends on frequency: a type with two occurrences cannot be spread over forty documents.
//! Gries (2022) discusses the lowest possible DP at the same frequency.
//! CorpusWright also uses the mean under independent random placement among the tokens.

use super::build::{AnalysisBuildError, AnalysisDocument};
use crate::support::steps::{Pace, on_many_threads};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use ts_rs::TS;

/// From this number on, the series for the logarithm of a factorial is exact to double precision.
const FACTORIAL_SERIES_MINIMUM: u64 = 32;

/// Values of DP that depend only on a frequency and on the lengths of the documents.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DispersionReference {
    #[ts(type = "number")]
    pub frequency: u64,
    /// DP when the occurrences are shared out as closely to the document lengths as whole
    /// occurrences allow.
    pub lowest_dispersion: f64,
    /// Mean DP over every way to place the occurrences at random among the tokens.
    pub random_dispersion: f64,
}

/// Documents of one length, with the logarithms that every frequency uses again.
struct DocumentLength {
    tokens: u64,
    documents: u64,
    ln_share: f64,
    ln_remainder: f64,
}

/// The random reference for a fixed set of text lengths. Reuses a result for every
/// query row with the same number of occurrences.
pub(super) struct RandomDispersion {
    lengths: Vec<DocumentLength>,
    total: u64,
    cache: HashMap<u64, f64>,
}

impl RandomDispersion {
    pub(super) fn new(token_counts: impl Iterator<Item = u64>) -> Self {
        let lengths = document_lengths(token_counts);
        let total = total_tokens(&lengths);
        Self {
            lengths,
            total,
            cache: HashMap::new(),
        }
    }

    pub(super) fn mean(&mut self, frequency: u64) -> Option<f64> {
        if frequency == 0 || self.total == 0 {
            return None;
        }
        Some(
            *self
                .cache
                .entry(frequency)
                .or_insert_with(|| random_dispersion(frequency, &self.lengths, self.total)),
        )
    }
}

/// Computes the references of each frequency, which must be in ascending order without repeats.
pub(super) async fn dispersion_references<P: Pace>(
    frequencies: Vec<u64>,
    documents: &[AnalysisDocument],
    cancel: &AtomicBool,
    pace: &P,
) -> Result<Vec<DispersionReference>, AnalysisBuildError> {
    let lengths = document_lengths(
        documents
            .iter()
            .map(|document| document.summary.token_count),
    );
    let total_tokens = total_tokens(&lengths);
    let reference = |frequency| {
        if cancel.load(Ordering::Relaxed) {
            return Err(AnalysisBuildError::Cancelled);
        }
        Ok(DispersionReference {
            frequency,
            lowest_dispersion: lowest_dispersion(frequency, &lengths, total_tokens),
            random_dispersion: random_dispersion(frequency, &lengths, total_tokens),
        })
    };
    if on_many_threads::<P>() {
        return frequencies.into_par_iter().map(reference).collect();
    }
    let mut references = Vec::with_capacity(frequencies.len());
    for frequency in frequencies {
        pace.pause().await;
        references.push(reference(frequency)?);
    }
    Ok(references)
}

/// Finds the reference of a frequency that occurs in the corpus.
pub(super) fn reference_for(
    references: &[DispersionReference],
    frequency: u64,
) -> Option<&DispersionReference> {
    references
        .binary_search_by_key(&frequency, |reference| reference.frequency)
        .ok()
        .map(|index| &references[index])
}

/// Groups the documents by length, since documents of one length share every value.
fn document_lengths(token_counts: impl Iterator<Item = u64>) -> Vec<DocumentLength> {
    let mut documents_by_length = BTreeMap::<u64, u64>::new();
    for tokens in token_counts.filter(|tokens| *tokens > 0) {
        *documents_by_length.entry(tokens).or_default() += 1;
    }
    let total_tokens = documents_by_length
        .iter()
        .map(|(tokens, documents)| tokens * documents)
        .sum::<u64>() as f64;
    documents_by_length
        .into_iter()
        .map(|(tokens, documents)| {
            let share = tokens as f64 / total_tokens;
            DocumentLength {
                tokens,
                documents,
                ln_share: share.ln(),
                ln_remainder: (-share).ln_1p(),
            }
        })
        .collect()
}

fn total_tokens(lengths: &[DocumentLength]) -> u64 {
    lengths
        .iter()
        .map(|length| length.tokens * length.documents)
        .sum()
}

/// Gives every document the whole part of its share of the occurrences, then one more to those
/// that are furthest below their share, and returns the DP of that allocation.
fn lowest_dispersion(frequency: u64, lengths: &[DocumentLength], total_tokens: u64) -> f64 {
    let total = u128::from(total_tokens);
    let mut unplaced = u128::from(frequency);
    // What each document lacks after its whole part, in units of 1 / (frequency * total_tokens).
    let mut shortfalls = lengths
        .iter()
        .map(|length| {
            let product = u128::from(frequency) * u128::from(length.tokens);
            unplaced -= product / total * u128::from(length.documents);
            (product % total, u128::from(length.documents))
        })
        .collect::<Vec<_>>();
    shortfalls.sort_unstable_by_key(|(shortfall, _)| Reverse(*shortfall));

    let mut difference = 0u128;
    for (shortfall, documents) in shortfalls {
        let raised = documents.min(unplaced);
        unplaced -= raised;
        difference += raised * (total - shortfall) + (documents - raised) * shortfall;
    }
    0.5 * difference as f64 / (frequency as f64 * total_tokens as f64)
}

/// The mean of DP when the occurrences in each document follow a binomial distribution.
///
/// Half the mean absolute deviation of a binomial count from its mean has a closed form (De
/// Moivre), so the result is exact and needs no simulation.
fn random_dispersion(frequency: u64, lengths: &[DocumentLength], total_tokens: u64) -> f64 {
    let ln_frequency_factorial = ln_factorial(frequency);
    let sum = lengths
        .iter()
        .map(|length| {
            let product = u128::from(frequency) * u128::from(length.tokens);
            // A share is one at most, so the whole part is no larger than the frequency.
            let count = (product / u128::from(total_tokens)) as u64 + 1;
            if count > frequency {
                return 0.0;
            }
            let others = frequency - count;
            let ln_ways = ln_frequency_factorial - ln_factorial(count) - ln_factorial(others);
            let ln_probability =
                count as f64 * length.ln_share + (others + 1) as f64 * length.ln_remainder;
            length.documents as f64 * count as f64 * (ln_ways + ln_probability).exp()
        })
        .sum::<f64>();
    sum / frequency as f64
}

fn ln_factorial(number: u64) -> f64 {
    if number < FACTORIAL_SERIES_MINIMUM {
        return (2..=number)
            .map(|factor| factor as f64)
            .product::<f64>()
            .ln();
    }
    // Stirling's series.
    let number = number as f64;
    let inverse = number.recip();
    let square = inverse * inverse;
    let correction = inverse
        * (1.0 / 12.0 - square * (1.0 / 360.0 - square * (1.0 / 1_260.0 - square / 1_680.0)));
    (number + 0.5) * number.ln() - number + 0.5 * std::f64::consts::TAU.ln() + correction
}

#[cfg(test)]
#[path = "dispersion_reference_tests.rs"]
mod tests;
