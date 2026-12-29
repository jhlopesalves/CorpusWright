//! Deterministic permutations of complete texts.

use super::{
    KEY_THRESHOLD, KeynessQuery, Prepared, Split, Word, interval_rate, marking_available, model,
    opposing_direction, parts, plot_ratio,
};
use crate::CancellationToken;
use crate::analysis::AnalysisCorpus;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

const SHUFFLES: usize = 300;
const WHOLE_TESTS: usize = 10;
const BANDS: usize = 22;
/// Bound the exact stored shuffle ratios independently of the analysis index.
const MAX_RATIO_BYTES: usize = 128 * 1024 * 1024;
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
    /// Shuffles by ratio, without those that leave a group with no occurrence.
    pub counts: Vec<usize>,
    /// Shuffles in which the first group has none of the occurrences.
    pub none_in_a: usize,
    /// Shuffles in which the first group has all of the occurrences.
    pub all_in_a: usize,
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

fn shuffled_evidence(word: &Word, split: &Split<'_>, base: &model::Baseline) -> (f64, bool) {
    let (a, b, ca, cb) = split.partition(word);
    let jackknife = interval_rate(&a, &split.a_lengths)
        .zip(interval_rate(&b, &split.b_lengths))
        .and_then(|(a, b)| parts::compare_p(&a, &b))
        .unwrap_or(1.0);
    if ca == 0 || cb == 0 || jackknife >= KEY_THRESHOLD {
        return (jackknife, false);
    }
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
    let (evidence, ra, rb, _) = model::fitted_rates(base, exposures, [&a, &b], [ca, cb]);
    (
        jackknife.max(model::p_value(evidence)),
        opposing_direction(ca, cb, split.a.tokens, split.b.tokens, ra, rb),
    )
}

/// Check the exact ratio-buffer size before allocating. Bands with fewer than
/// six types cannot appear in the result and need no buffer.
fn observation_capacities(band_sizes: &[usize; BANDS]) -> Result<[usize; BANDS], String> {
    let mut capacities = [0_usize; BANDS];
    let mut bytes = 0_usize;
    for (index, &size) in band_sizes.iter().enumerate() {
        if size < 6 {
            continue;
        }
        let needed = size
            .checked_mul(SHUFFLES)
            .ok_or("Chance ratio memory size overflowed.")?;
        let memory = needed
            .checked_mul(std::mem::size_of::<f64>())
            .ok_or("Chance ratio memory size overflowed.")?;
        bytes = bytes
            .checked_add(memory)
            .ok_or("Chance ratio memory size overflowed.")?;
        capacities[index] = needed;
    }
    if bytes > MAX_RATIO_BYTES {
        return Err(format!(
            "Chance area unavailable: the exact shuffled ratios need {bytes} bytes; the limit is {MAX_RATIO_BYTES} bytes. Observed results remain available."
        ));
    }
    Ok(capacities)
}

/// The same permutation calculation, resumable between bounded batches of words.
pub struct KeynessChanceWork {
    prepared: Prepared,
    deal: Deal,
    word_bands: Vec<Option<usize>>,
    band_sizes: [usize; BANDS],
    observations: [Vec<f64>; BANDS],
    false_keys: Vec<usize>,
    fitted: Vec<model::Baseline>,
    assignment: Vec<bool>,
    p: Vec<(f64, bool)>,
    test_available: bool,
    iteration: usize,
    offset: usize,
}

impl KeynessChanceWork {
    pub fn new(
        corpus: &AnalysisCorpus,
        query: &KeynessQuery,
        cancel: &CancellationToken,
    ) -> Result<Self, String> {
        let prepared = Prepared::new(corpus, query, cancel)?;
        let na = prepared.a.iter().filter(|v| **v).count();
        let deal = Deal::new(prepared.ids.len(), na);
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
        let capacities = observation_capacities(&band_sizes)?;
        let mut observations: [Vec<f64>; BANDS] = std::array::from_fn(|_| Vec::new());
        for (values, capacity) in observations.iter_mut().zip(capacities) {
            values.try_reserve_exact(capacity).map_err(|_| "Chance area unavailable: the ratio buffers could not be allocated. Observed results remain available.".to_string())?;
        }
        let capacity = prepared.words.len();
        let test_available = marking_available(na, prepared.ids.len() - na);
        Ok(Self {
            prepared,
            deal,
            word_bands,
            band_sizes,
            observations,
            false_keys: Vec::with_capacity(WHOLE_TESTS),
            fitted: Vec::with_capacity(capacity),
            assignment: Vec::new(),
            p: Vec::with_capacity(capacity),
            test_available,
            iteration: 0,
            offset: 0,
        })
    }

    /// Fit or evaluate at most `limit` words. Return the complete result only once.
    pub fn step(
        &mut self,
        limit: usize,
        cancel: &CancellationToken,
    ) -> Result<Option<KeynessChanceResult>, String> {
        if cancel.is_cancelled() {
            return Err("Key words request was cancelled.".into());
        }
        if self.iteration == SHUFFLES {
            return Err("The Key words shuffles have finished.".into());
        }
        let words = &self.prepared.words;
        let limit = limit.max(1);
        if self.test_available && self.fitted.len() < words.len() {
            let start = self.fitted.len();
            let end = start.saturating_add(limit).min(words.len());
            let all = model::Exposure::new(&self.prepared.lengths);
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
                words[start..end].par_iter().map(fit).collect()
            };
            #[cfg(target_arch = "wasm32")]
            let fitted: Result<Vec<_>, _> = words[start..end].iter().map(fit).collect();
            self.fitted.extend(fitted?);
            return Ok(None);
        }
        if self.offset == 0 {
            self.assignment = self.deal.next();
        }
        let split = Split::new(&self.prepared.lengths, &self.assignment);
        if split.a.tokens == 0 || split.b.tokens == 0 {
            return Err("A shuffled group has no tokens.".into());
        }
        let end = self.offset.saturating_add(limit).min(words.len());
        for (word, idx) in words[self.offset..end]
            .iter()
            .zip(&self.word_bands[self.offset..end])
        {
            if let Some(i) = idx.filter(|i| self.band_sizes[*i] >= 6) {
                let ca = word
                    .cells
                    .iter()
                    .filter(|c| self.assignment[c.text])
                    .map(|c| c.count)
                    .sum();
                self.observations[i]
                    .push(plot_ratio(ca, word.total - ca, split.a.tokens, split.b.tokens).abs());
            }
        }
        if self.test_available && self.iteration < WHOLE_TESTS {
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
                words[self.offset..end]
                    .par_iter()
                    .zip(&self.fitted[self.offset..end])
                    .map(evaluate)
                    .collect()
            };
            #[cfg(target_arch = "wasm32")]
            let p: Result<Vec<_>, _> = words[self.offset..end]
                .iter()
                .zip(&self.fitted[self.offset..end])
                .map(evaluate)
                .collect();
            self.p.extend(p?);
        }
        self.offset = end;
        if end == words.len() {
            if self.test_available && self.iteration < WHOLE_TESTS {
                self.false_keys.push(
                    model::adjust(&self.p.iter().map(|&(p, _)| p).collect::<Vec<_>>())
                        .iter()
                        .zip(&self.p)
                        .filter(|(p, (_, opposed))| **p < KEY_THRESHOLD && !opposed)
                        .count(),
                );
                self.p.clear();
            }
            self.iteration += 1;
            self.offset = 0;
        }
        if self.iteration == SHUFFLES {
            Ok(Some(finish(
                std::mem::take(&mut self.observations),
                std::mem::take(&mut self.false_keys),
            )))
        } else {
            Ok(None)
        }
    }

    /// Whole-model fits are expensive; subsequent shuffles only compute ratios.
    pub fn browser_batch(&self) -> usize {
        if self.test_available && self.iteration < WHOLE_TESTS {
            256
        } else {
            usize::MAX
        }
    }
}

fn finish(observations: [Vec<f64>; BANDS], false_keys: Vec<usize>) -> KeynessChanceResult {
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
    KeynessChanceResult {
        bands,
        key_words_by_chance: false_keys,
        shuffles: SHUFFLES,
    }
}

/// Run the slower comparison-wide permutation analysis separately from the first answer.
pub fn query_keyness_chance(
    corpus: &AnalysisCorpus,
    query: &KeynessQuery,
    cancel: &CancellationToken,
) -> Result<KeynessChanceResult, String> {
    let mut work = KeynessChanceWork::new(corpus, query, cancel)?;
    loop {
        if let Some(answer) = work.step(usize::MAX, cancel)? {
            return Ok(answer);
        }
    }
}

pub(super) fn word_shuffle(
    prepared: &Prepared,
    word: &Word,
    cancel: &CancellationToken,
) -> Result<KeynessShuffleResult, String> {
    let na = prepared.a.iter().filter(|v| **v).count();
    let mut deal = Deal::new(prepared.ids.len(), na);
    let split = Split::new(&prepared.lengths, &prepared.a);
    let observed_a: u64 = word
        .cells
        .iter()
        .filter(|c| prepared.a[c.text])
        .map(|c| c.count)
        .sum();
    let observed = plot_ratio(
        observed_a,
        word.total - observed_a,
        split.a.tokens,
        split.b.tokens,
    );
    let total: u64 = prepared.lengths.iter().sum::<f64>() as u64;
    let mut values = Vec::with_capacity(WORD_SHUFFLES);
    let (mut none_in_a, mut all_in_a) = (0, 0);
    let mut at_least_as_large = 0;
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
        let value = plot_ratio(ca, word.total - ca, ta, total - ta);
        at_least_as_large += usize::from(value.abs() >= observed.abs() - 1e-9);
        // Without occurrences in one group there is no ratio, and the shuffle has no place on the scale.
        if ca == 0 {
            none_in_a += 1;
        } else if ca == word.total {
            all_in_a += 1;
        } else {
            values.push(value);
        }
    }
    let has_ratio = observed_a > 0 && observed_a < word.total;
    let smallest = if has_ratio {
        observed.abs() * 1.12
    } else {
        0.0
    };
    let extent = values
        .iter()
        .map(|v| v.abs())
        .fold(smallest.max(2.2), f64::max);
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
        none_in_a,
        all_in_a,
        at_least_as_large,
        shuffles: WORD_SHUFFLES,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_ineligible_band_does_not_reserve_simulated_ratios() {
        use crate::analysis::{
            AnalysisDocumentSelection, FrequencyTokenClass, test_support::corpus_for,
        };
        let text = "needle ".repeat(5) + &"filler ".repeat(1000);
        let corpus = corpus_for(&[
            ("/a/1.txt", &text),
            ("/a/2.txt", &text),
            ("/a/3.txt", &text),
            ("/b/1.txt", &text),
            ("/b/2.txt", &text),
            ("/b/3.txt", &text),
        ]);
        let query = KeynessQuery {
            a: AnalysisDocumentSelection {
                all_documents: false,
                ids: vec![0, 1, 2],
                excluded_ids: vec![],
            },
            b: None,
            token_class: FrequencyTokenClass::IncludeSingles,
            language: Some("en".into()),
        };
        let work = KeynessChanceWork::new(&corpus, &query, &CancellationToken::new()).unwrap();
        assert_eq!(work.band_sizes.iter().sum::<usize>(), 1);
        assert_eq!(
            work.observations.iter().map(Vec::capacity).sum::<usize>(),
            0
        );
    }

    #[test]
    fn exact_ratio_allocation_is_admitted_before_reserving() {
        let mut sizes = [0; BANDS];
        sizes[0] = 100_000;
        assert!(
            observation_capacities(&sizes)
                .unwrap_err()
                .contains("240000000 bytes")
        );
        sizes[0] = MAX_RATIO_BYTES / (SHUFFLES * std::mem::size_of::<f64>());
        sizes[1] = 5;
        let capacities = observation_capacities(&sizes).unwrap();
        assert_eq!(capacities[0], sizes[0] * SHUFFLES);
        assert_eq!(capacities[1], 0);
        sizes[0] += 1;
        assert!(observation_capacities(&sizes).is_err());
        sizes[0] = usize::MAX;
        assert!(observation_capacities(&sizes).is_err());
    }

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
