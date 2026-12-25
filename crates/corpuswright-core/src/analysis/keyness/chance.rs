//! Deterministic permutations of complete texts.

use super::{KEY_THRESHOLD, KeynessQuery, Prepared, Split, Word, model, plot_ratio};
use crate::CancellationToken;
use crate::analysis::AnalysisCorpus;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

const SHUFFLES: usize = 300;
const WHOLE_TESTS: usize = 10;
const BANDS: usize = 22;
const WORD_SHUFFLES: usize = 2000;
const HISTOGRAM_BINS: usize = 61;
const SEED: u64 = 0x42_b7_35_9e_60_2a_17_ef;

/// SplitMix64. Rejection avoids modulo bias when choosing an index.
struct Random(u64);
impl Random {
    fn below(&mut self, bound: usize) -> usize {
        let bound = bound as u64;
        let reject = bound.wrapping_neg() % bound;
        loop {
            self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
            let mut x = self.0;
            x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
            x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
            x ^= x >> 31;
            if x >= reject {
                return (x % bound) as usize;
            }
        }
    }
}

struct Deal {
    rng: Random,
    indices: Vec<usize>,
    a_size: usize,
}
impl Deal {
    fn new(n: usize, a_size: usize) -> Self {
        Self {
            rng: Random(SEED),
            indices: (0..n).collect(),
            a_size,
        }
    }
    fn next(&mut self) -> Vec<bool> {
        let n = self.indices.len();
        let a_is_smaller = self.a_size <= n - self.a_size;
        let take = self.a_size.min(n - self.a_size);
        let mut a = vec![!a_is_smaller; n];
        for i in 0..take {
            let j = i + self.rng.below(n - i);
            self.indices.swap(i, j);
            a[self.indices[i]] = a_is_smaller;
        }
        a
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessBand {
    pub rate: f64,
    pub q95: f64,
    pub q99: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessChanceResult {
    pub bands: Vec<KeynessBand>,
    pub key_words_by_chance: Vec<usize>,
    pub shuffles: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessShuffleResult {
    pub counts: Vec<usize>,
    pub log2_extent: f64,
    pub observed: f64,
    pub at_least_as_large: usize,
    pub shuffles: usize,
}

fn quantile(values: &[f64], p: f64) -> f64 {
    let position = (values.len() - 1) as f64 * p;
    let lo = position.floor() as usize;
    let hi = position.ceil() as usize;
    values[lo] + (values[hi] - values[lo]) * (position - lo as f64)
}

/// Pool adjacent violators with equal weight per band. Repeated pooling weights blocks by
/// their constituent bands, not by how many simulated ratios happen to lie in each band.
fn nonincreasing(values: &mut [f64]) {
    let mut blocks: Vec<(f64, usize)> = Vec::new();
    for &x in values.iter() {
        blocks.push((x, 1));
        while blocks.len() > 1 {
            let n = blocks.len();
            if blocks[n - 2].0 >= blocks[n - 1].0 {
                break;
            }
            let (right, nr) = blocks.pop().unwrap();
            let (left, nl) = blocks.pop().unwrap();
            blocks.push((
                (left * nl as f64 + right * nr as f64) / (nl + nr) as f64,
                nl + nr,
            ));
        }
    }
    let mut i = 0;
    for (v, n) in blocks {
        values[i..i + n].fill(v);
        i += n;
    }
}

fn band(rate: f64) -> Option<usize> {
    if !(4.0..=40_000.0).contains(&rate) {
        return None;
    }
    Some((((rate / 4.0).log10() / 4.0 * BANDS as f64).floor() as usize).min(BANDS - 1))
}

fn shuffled_evidence(word: &Word, split: &Split<'_>, base: &model::Baseline) -> f64 {
    let (a, b, ca, cb) = split.partition(word);
    let exposures = [
        &model::Exposure {
            lengths: &split.a_lengths,
            total: split.a.tokens as f64,
        },
        &model::Exposure {
            lengths: &split.b_lengths,
            total: split.b.tokens as f64,
        },
    ];
    model::p_value(model::alternative_evidence(
        base,
        exposures,
        [&a, &b],
        [ca, cb],
    ))
}

fn shuffles(
    prepared: &Prepared,
    cancel: &CancellationToken,
) -> Result<KeynessChanceResult, String> {
    let na = prepared.a.iter().filter(|v| **v).count();
    let mut deal = Deal::new(prepared.ids.len(), na);
    let total_tokens = prepared.lengths.iter().sum::<f64>();
    let word_bands: Vec<_> = prepared
        .words
        .iter()
        .map(|w| band(w.total as f64 / total_tokens * 1e6))
        .collect();
    let mut band_sizes = [0; BANDS];
    for &idx in word_bands.iter().flatten() {
        band_sizes[idx] += 1;
    }
    let mut observations: [Vec<f64>; BANDS] =
        std::array::from_fn(|i| Vec::with_capacity(band_sizes[i] * SHUFFLES));
    let mut false_keys = Vec::with_capacity(WHOLE_TESTS);
    let all = model::Exposure::new(&prepared.lengths);
    let fit = |word: &Word| {
        if cancel.is_cancelled() {
            Err("Key words request was cancelled.".to_string())
        } else {
            Ok(model::baseline(&all, &word.cells, word.total))
        }
    };
    #[cfg(not(target_arch = "wasm32"))]
    let fitted: Result<Vec<_>, _> = {
        use rayon::prelude::*;
        prepared.words.par_iter().map(fit).collect()
    };
    #[cfg(target_arch = "wasm32")]
    let fitted: Result<Vec<_>, _> = prepared.words.iter().map(fit).collect();
    let fitted = fitted?;

    for iteration in 0..SHUFFLES {
        if cancel.is_cancelled() {
            return Err("Key words request was cancelled.".into());
        }
        let assignment = deal.next();
        let split = Split::new(&prepared.lengths, &assignment);
        if split.a.tokens == 0 || split.b.tokens == 0 {
            return Err("A shuffled group has no tokens.".into());
        }
        for (word, idx) in prepared.words.iter().zip(&word_bands) {
            if let Some(i) = idx.filter(|i| band_sizes[*i] >= 6) {
                let ca = word
                    .cells
                    .iter()
                    .filter(|c| assignment[c.text])
                    .map(|c| c.count)
                    .sum();
                observations[i]
                    .push(plot_ratio(ca, word.total - ca, split.a.tokens, split.b.tokens).abs());
            }
        }
        if iteration < WHOLE_TESTS {
            let evaluate = |(word, base): (&Word, &model::Baseline)| {
                if cancel.is_cancelled() {
                    Err("Key words request was cancelled.".to_string())
                } else {
                    Ok(shuffled_evidence(word, &split, base))
                }
            };
            #[cfg(not(target_arch = "wasm32"))]
            let p: Result<Vec<_>, _> = {
                use rayon::prelude::*;
                prepared
                    .words
                    .par_iter()
                    .zip(&fitted)
                    .map(evaluate)
                    .collect()
            };
            #[cfg(target_arch = "wasm32")]
            let p: Result<Vec<_>, _> = prepared.words.iter().zip(&fitted).map(evaluate).collect();
            false_keys.push(
                model::adjust(&p?)
                    .iter()
                    .filter(|&&p| p < KEY_THRESHOLD)
                    .count(),
            );
        }
    }
    let mut bands: Vec<_> = observations
        .into_iter()
        .enumerate()
        .filter_map(|(i, mut v)| {
            if v.is_empty() {
                return None;
            }
            v.sort_unstable_by(f64::total_cmp);
            Some(KeynessBand {
                rate: 4.0 * 10.0_f64.powf(4.0 * (i as f64 + 0.5) / BANDS as f64),
                q95: quantile(&v, 0.95),
                q99: quantile(&v, 0.99),
            })
        })
        .collect();
    let mut q95: Vec<_> = bands.iter().map(|b| b.q95).collect();
    let mut q99: Vec<_> = bands.iter().map(|b| b.q99).collect();
    nonincreasing(&mut q95);
    nonincreasing(&mut q99);
    for ((b, lo), hi) in bands.iter_mut().zip(q95).zip(q99) {
        b.q95 = lo;
        b.q99 = hi;
    }
    Ok(KeynessChanceResult {
        bands,
        key_words_by_chance: false_keys,
        shuffles: SHUFFLES,
    })
}

/// Run the slower comparison-wide permutation analysis separately from the first answer.
pub fn query_keyness_chance(
    corpus: &AnalysisCorpus,
    query: &KeynessQuery,
    cancel: &CancellationToken,
) -> Result<KeynessChanceResult, String> {
    shuffles(&Prepared::new(corpus, query, cancel)?, cancel)
}

pub(super) fn word_shuffle(
    prepared: &Prepared,
    word: &Word,
    cancel: &CancellationToken,
) -> Result<KeynessShuffleResult, String> {
    let na = prepared.a.iter().filter(|v| **v).count();
    let mut deal = Deal::new(prepared.ids.len(), na);
    let split = Split::new(&prepared.lengths, &prepared.a);
    let ca = word
        .cells
        .iter()
        .filter(|c| prepared.a[c.text])
        .map(|c| c.count)
        .sum();
    let observed = plot_ratio(ca, word.total - ca, split.a.tokens, split.b.tokens);
    let total: u64 = prepared.lengths.iter().sum::<f64>() as u64;
    let mut values = Vec::with_capacity(WORD_SHUFFLES);
    for _ in 0..WORD_SHUFFLES {
        if cancel.is_cancelled() {
            return Err("Key words request was cancelled.".into());
        }
        let a = deal.next();
        let ta: u64 = prepared
            .lengths
            .iter()
            .zip(&a)
            .filter(|(_, first)| **first)
            .map(|(&t, _)| t as u64)
            .sum();
        if ta == 0 || ta == total {
            return Err("A shuffled group has no tokens.".into());
        }
        let ca = word
            .cells
            .iter()
            .filter(|c| a[c.text])
            .map(|c| c.count)
            .sum();
        values.push(plot_ratio(ca, word.total - ca, ta, total - ta));
    }
    let extent = values
        .iter()
        .map(|v| v.abs())
        .fold((observed.abs() * 1.12).max(2.2), f64::max);
    let mut counts = vec![0; HISTOGRAM_BINS];
    for &v in &values {
        let i = (((v + extent) / (2.0 * extent) * HISTOGRAM_BINS as f64).floor() as usize)
            .min(HISTOGRAM_BINS - 1);
        counts[i] += 1;
    }
    Ok(KeynessShuffleResult {
        counts,
        log2_extent: extent,
        observed,
        at_least_as_large: values
            .iter()
            .filter(|v| v.abs() >= observed.abs() - 1e-9)
            .count(),
        shuffles: WORD_SHUFFLES,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quantiles_pooling_and_seed_are_exact() {
        assert_eq!(quantile(&[0., 1., 2., 3., 4.], 0.95), 3.8);
        let mut values = [4.0, 2.0, 3.0, 1.0, 2.0, 0.0];
        nonincreasing(&mut values);
        assert_eq!(values, [4.0, 2.5, 2.5, 1.5, 1.5, 0.0]);
        let mut first = Deal::new(12, 5);
        let mut second = Deal::new(12, 5);
        for _ in 0..300 {
            let a = first.next();
            assert_eq!(a, second.next());
            assert_eq!(a.iter().filter(|x| **x).count(), 5);
        }
    }
}
