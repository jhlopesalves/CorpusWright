//! Statistical measures for the N-grams screen.
//!
//! Confidence intervals use leave-one-text-out logarithmic rates and Student's t.
//! Rates require 20 texts; ratios require 50 on each side.

use crate::analysis::keyness::{jackknife_compare, jackknife_rate, student_limit};

const MIN_RATE_TEXTS: usize = 20;
const MIN_RATIO_TEXTS: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RateInterval {
    pub rate_per_million: f64,
    pub low_per_million: Option<f64>,
    pub high_per_million: Option<f64>,
}

/// Computes rate per million tokens and its logarithmic 95% interval over `base_docs`.
///
/// The iterator must contain every text in the base, including zero-count texts.
/// A mismatch against the supplied count, exposure or number of texts withholds the interval.
pub fn rate_and_interval(
    total_count: u64,
    base_tokens_sum: u64,
    base_doc_count: usize,
    all_base_docs: impl Iterator<Item = (u64, u64)>,
) -> RateInterval {
    if base_tokens_sum == 0 {
        return RateInterval {
            rate_per_million: 0.0,
            low_per_million: None,
            high_per_million: None,
        };
    }
    let k = total_count as f64;
    let t = base_tokens_sum as f64;
    let r = k / t;
    let rate_per_million = r * 1_000_000.0;
    let no_interval = RateInterval {
        rate_per_million,
        low_per_million: None,
        high_per_million: None,
    };
    if total_count == 0 || base_doc_count < MIN_RATE_TEXTS {
        return no_interval;
    }
    let (counts, tokens): (Vec<_>, Vec<_>) = all_base_docs.unzip();
    if counts.len() != base_doc_count
        || counts.iter().sum::<u64>() != total_count
        || tokens.iter().sum::<u64>() != base_tokens_sum
    {
        return no_interval;
    }
    if counts
        .iter()
        .zip(&tokens)
        .any(|(&count, &tokens)| tokens == 0 && count != 0)
    {
        return no_interval;
    }
    let (counts, tokens): (Vec<_>, Vec<_>) = counts
        .into_iter()
        .zip(tokens)
        .filter(|&(_, t)| t > 0)
        .unzip();
    if tokens.len() < MIN_RATE_TEXTS {
        return no_interval;
    }
    let Some(rate) = jackknife_rate(&counts, &tokens) else {
        return no_interval;
    };
    if rate.variance <= 0.0 || !rate.variance.is_finite() {
        return no_interval;
    }
    let factor = (student_limit(rate.freedom) * rate.variance.sqrt()).exp();
    RateInterval {
        rate_per_million,
        low_per_million: Some(rate_per_million / factor),
        high_per_million: Some(rate_per_million * factor),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RatioInterval {
    pub ratio: f64,
    pub low: Option<f64>,
    pub high: Option<f64>,
}

/// Ratio of rate 1 to rate 0 and its logarithmic 95% interval.
/// Identical bases are paired, disjoint bases independent; partial overlap is withheld.
///
/// Each item yielded by `docs` represents one text in the union of both bases:
/// `(in_base_1, count_1, in_base_0, count_0, doc_tokens)`.
pub fn paired_ratio_and_interval(
    count_1: u64,
    tokens_1: u64,
    count_0: u64,
    tokens_0: u64,
    docs: impl Iterator<Item = (bool, u64, bool, u64, u64)>,
) -> Option<RatioInterval> {
    if count_1 == 0 || count_0 == 0 || tokens_1 == 0 || tokens_0 == 0 {
        return None;
    }
    let ratio = (count_1 as f64 / tokens_1 as f64) / (count_0 as f64 / tokens_0 as f64);
    let missing = Some(RatioInterval {
        ratio,
        low: None,
        high: None,
    });
    let (mut a, mut b, mut na, mut nb) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut shared = 0;
    for (in_1, kd1, in_0, kd0, td) in docs {
        if td == 0 {
            if kd1 != 0 || kd0 != 0 {
                return missing;
            }
            continue;
        }
        if in_1 {
            a.push(kd1);
            na.push(td);
        }
        if in_0 {
            b.push(kd0);
            nb.push(td);
        }
        shared += usize::from(in_1 && in_0);
    }
    if a.len() < MIN_RATIO_TEXTS
        || b.len() < MIN_RATIO_TEXTS
        || a.iter().sum::<u64>() != count_1
        || b.iter().sum::<u64>() != count_0
        || na.iter().sum::<u64>() != tokens_1
        || nb.iter().sum::<u64>() != tokens_0
    {
        return missing;
    }
    let bounds = if shared == a.len() && shared == b.len() {
        if a.contains(&count_1) || b.contains(&count_0) {
            return missing;
        }
        // In an identical base the exposure cancels in every deletion.
        // Check proportional deletion counts exactly before taking logarithms.
        let first_a = count_1 - a[0];
        let first_b = count_0 - b[0];
        if a.iter().zip(&b).all(|(&x, &y)| {
            u128::from(count_1 - x) * u128::from(first_b)
                == u128::from(count_0 - y) * u128::from(first_a)
        }) {
            return missing;
        }
        let deletion = a
            .iter()
            .zip(&b)
            .map(|(&x, &y)| ((count_1 - x) as f64 / (count_0 - y) as f64).ln())
            .collect::<Vec<_>>();
        let n = deletion.len() as f64;
        let mean = deletion.iter().sum::<f64>() / n;
        let variance = (n - 1.0) / n * deletion.iter().map(|x| (x - mean).powi(2)).sum::<f64>();
        if variance <= 0.0 || !variance.is_finite() {
            return missing;
        }
        let factor = (student_limit(n - 1.0) * variance.sqrt()).exp();
        (ratio / factor, ratio * factor)
    } else if shared == 0 {
        let (Some(a), Some(b)) = (jackknife_rate(&a, &na), jackknife_rate(&b, &nb)) else {
            return missing;
        };
        let Some(c) = jackknife_compare(&a, &b) else {
            return missing;
        };
        (c.low, c.high)
    } else {
        return missing;
    };
    Some(RatioInterval {
        ratio,
        low: Some(bounds.0),
        high: Some(bounds.1),
    })
}

/// Converts a ratio `r1 / r0` (with its interval) into the share of query 0: `1 / (1 + R)`.
pub fn share_from_ratio(ratio_1_to_0: &RatioInterval) -> Option<(f64, f64, f64)> {
    let low = ratio_1_to_0.low?;
    let high = ratio_1_to_0.high?;
    Some((
        1.0 / (1.0 + ratio_1_to_0.ratio),
        1.0 / (1.0 + high),
        1.0 / (1.0 + low),
    ))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PairAssociation {
    pub expected: f64,
    pub mi: f64,
    pub log_dice: f64,
}

/// Computes expected frequency, mutual information (`log2(O/E)`), and `logDice` for two adjacent
/// words over a population of `total_tokens`.
pub fn pair_association(
    observed: u64,
    f1: u64,
    f2: u64,
    total_tokens: u64,
) -> Option<PairAssociation> {
    if observed == 0 || f1 == 0 || f2 == 0 || total_tokens == 0 {
        return None;
    }
    let o = observed as f64;
    let f1_f = f1 as f64;
    let f2_f = f2 as f64;
    let n = total_tokens as f64;
    let expected = f1_f * f2_f / n;
    let mi = (o * n / (f1_f * f2_f)).log2();
    let log_dice = 14.0 + (2.0 * o / (f1_f + f2_f)).log2();
    Some(PairAssociation {
        expected,
        mi,
        log_dice,
    })
}

/// Computes G^2 (log-likelihood ratio) over the full 2x2 table `[a0, a1]` vs `[n0 - a0, n1 - a1]`.
pub fn g_squared(a0: u64, a1: u64, n0: u64, n1: u64) -> f64 {
    let total_hits = (a0 + a1) as f64;
    let total_pop = (n0 + n1) as f64;
    if total_pop <= 0.0 || total_hits <= 0.0 {
        return 0.0;
    }
    let mut sum = 0.0f64;
    for (present, pop) in [(a0, n0), (a1, n1)] {
        let p = pop as f64;
        if p <= 0.0 {
            continue;
        }
        let absent = pop.saturating_sub(present) as f64;
        let e_present = total_hits * p / total_pop;
        let e_absent = (total_pop - total_hits) * p / total_pop;
        if present > 0 && e_present > 0.0 {
            let x = present as f64;
            sum += x * (x / e_present).ln();
        }
        if absent > 0.0 && e_absent > 0.0 {
            sum += absent * (absent / e_absent).ln();
        }
    }
    2.0 * sum
}

/// Binary log ratio of the two shares with 0.5 added to each count and 1 to each total.
pub fn smoothed_log_ratio(a0: u64, a1: u64, n0: u64, n1: u64) -> f64 {
    let s0 = (a0 as f64 + 0.5) / (n0 as f64 + 1.0);
    let s1 = (a1 as f64 + 0.5) / (n1 as f64 + 1.0);
    (s0 / s1).log2()
}

/// Unnormalised Gries DP computed over the texts of a base.
///
/// `doc_counts` contains `(count, doc_tokens)` for every document with `count > 0`.
pub fn deviation_of_proportions(
    total_count: u64,
    base_tokens_sum: u64,
    nonzero_docs: impl Iterator<Item = (u64, u64)>,
) -> Option<f64> {
    if total_count == 0 || base_tokens_sum == 0 {
        return None;
    }
    let k = total_count as f64;
    let t = base_tokens_sum as f64;
    let mut abs_diff = 0.0f64;
    let mut seen_share = 0.0f64;
    for (kd, td) in nonzero_docs {
        let expected = td as f64 / t;
        abs_diff += (kd as f64 / k - expected).abs();
        seen_share += expected;
    }
    // Texts with zero occurrences contribute their full expected share.
    Some((abs_diff + (1.0 - seen_share).max(0.0)) * 0.5)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_close(actual: f64, expected: f64, tol: f64) {
        assert!(
            (actual - expected).abs() <= tol,
            "expected {expected}, got {actual} (diff {})",
            (actual - expected).abs()
        );
    }

    #[test]
    fn rate_interval_matches_hand_calculation() {
        // 25 texts with 2 and 25 with 6 tokens: 200 / 50,000.
        // Deletion log rates occur 25 times each. The jackknife variance
        // is 49 times their population variance; t(49)=2.0095752371292392.
        let data = (0..50).map(|i| (if i < 25 { 2 } else { 6 }, 1000));
        let r = rate_and_interval(200, 50000, 50, data);
        let v = 49.0_f64 * (198.0_f64 / 194.0).ln().powi(2) / 4.0;
        let factor = (2.0095752371292392 * v.sqrt()).exp();
        assert_close(r.rate_per_million, 4000.0, 1e-9);
        assert_close(r.low_per_million.unwrap(), 4000.0 / factor, 1e-6);
        assert_close(r.high_per_million.unwrap(), 4000.0 * factor, 1e-6);
        let small = rate_and_interval(8, 2000, 2, [(2, 1000), (6, 1000)].into_iter());
        assert_eq!(
            (small.low_per_million, small.high_per_million),
            (None, None)
        );
    }

    #[test]
    fn rate_and_ratio_text_thresholds_are_separate() {
        for texts in [19_usize, 20] {
            let counts = (0..texts)
                .map(|i| if i < 10 { 2_u64 } else { 6 })
                .collect::<Vec<_>>();
            let total = counts.iter().sum();
            let rate = rate_and_interval(
                total,
                texts as u64 * 1000,
                texts,
                counts.iter().copied().map(|count| (count, 1000)),
            );
            if texts == 19 {
                assert_eq!((rate.low_per_million, rate.high_per_million), (None, None));
            } else {
                let variance = 19.0_f64 * (78.0_f64 / 74.0).ln().powi(2) / 4.0;
                // Student's t with 19 degrees of freedom.
                let factor = (2.093024054408263 * variance.sqrt()).exp();
                assert_close(rate.low_per_million.unwrap(), 4000.0 / factor, 1e-6);
                assert_close(rate.high_per_million.unwrap(), 4000.0 * factor, 1e-6);
            }
        }

        for texts in [20_usize, 49, 50] {
            let data = (0..texts)
                .map(|i| if i % 2 == 0 { (2_u64, 3_u64) } else { (6, 1) })
                .collect::<Vec<_>>();
            let (a, b) = (
                data.iter().map(|(a, _)| a).sum(),
                data.iter().map(|(_, b)| b).sum(),
            );
            let ratio = paired_ratio_and_interval(
                a,
                texts as u64 * 1000,
                b,
                texts as u64 * 1000,
                data.into_iter().map(|(a, b)| (true, a, true, b, 1000)),
            )
            .unwrap();
            assert_eq!(ratio.low.is_some(), texts == 50);
            assert_eq!(ratio.high.is_some(), texts == 50);
        }
    }

    #[test]
    fn rate_interval_rejects_an_incomplete_or_inconsistent_base() {
        let data = (0..50).map(|i| (if i < 2 { 2 } else { 0 }, 100));
        let omitted = rate_and_interval(4, 5000, 50, data.clone().take(49));
        assert_eq!(
            (omitted.low_per_million, omitted.high_per_million),
            (None, None)
        );
        let inconsistent = rate_and_interval(5, 5000, 50, data.clone());
        assert_eq!(
            (inconsistent.low_per_million, inconsistent.high_per_million),
            (None, None)
        );
        let complete = rate_and_interval(4, 5000, 50, data);
        assert!(complete.low_per_million.is_some());
        assert!(complete.high_per_million.is_some());
    }

    #[test]
    fn zero_count_and_single_text_have_no_interval() {
        let zero = rate_and_interval(0, 2000, 2, [(0, 1000), (0, 1000)].into_iter());
        assert_eq!(zero.rate_per_million, 0.0);
        assert!(zero.low_per_million.is_none());
        assert!(zero.high_per_million.is_none());

        let one = rate_and_interval(5, 1000, 1, [(5, 1000)].into_iter());
        assert_close(one.rate_per_million, 5000.0, 1e-9);
        assert!(one.low_per_million.is_none());
        assert!(one.high_per_million.is_none());
    }

    #[test]
    fn paired_ratio_and_share_match_hand_calculation() {
        // Two equal texts of 1000 tokens.
        // q0 counts: [2, 6] (K0=8, e0=[-0.25, +0.25])
        // q1 counts: [1, 3] (K1=4, e1=[-0.25, +0.25]) -> identical relative distribution, so s=0!
        let ratio = paired_ratio_and_interval(
            4,
            2000,
            8,
            2000,
            [(true, 1, true, 2, 1000), (true, 3, true, 6, 1000)].into_iter(),
        )
        .unwrap();
        assert_close(ratio.ratio, 0.5, 1e-12);
        // A zero estimated variance does not support a point interval.
        assert_eq!(ratio.low, None);
        assert_eq!(ratio.high, None);
        assert!(share_from_ratio(&ratio).is_none());
    }

    #[test]
    fn paired_large_base_preserves_covariance() {
        // 25 paired deletions of each kind; totals 200 and 100.
        // Deletion ratios 198/99 and 194/97 are exactly equal.
        let proportional = paired_ratio_and_interval(
            200,
            50000,
            100,
            50000,
            (0..50).map(|i| {
                if i < 25 {
                    (true, 2, true, 1, 1000)
                } else {
                    (true, 6, true, 3, 1000)
                }
            }),
        )
        .unwrap();
        assert_eq!((proportional.low, proportional.high), (None, None));
        let paired = paired_ratio_and_interval(
            200,
            50000,
            100,
            50000,
            (0..50).map(|i| {
                if i < 25 {
                    (true, 2, true, 3, 1000)
                } else {
                    (true, 6, true, 1, 1000)
                }
            }),
        )
        .unwrap();
        let v = 49.0_f64 * ((198.0_f64 / 97.0) / (194.0 / 99.0)).ln().powi(2) / 4.0;
        let factor = (2.0095752371292392 * v.sqrt()).exp();
        assert_close(paired.low.unwrap(), 2.0 / factor, 1e-9);
        assert_close(paired.high.unwrap(), 2.0 * factor, 1e-9);
    }

    #[test]
    fn disjoint_and_partly_shared_bases_need_separate_intervals() {
        let one_each = paired_ratio_and_interval(
            10,
            100,
            5,
            100,
            [(true, 10, false, 0, 100), (false, 0, true, 5, 100)].into_iter(),
        )
        .unwrap();
        assert_close(one_each.ratio, 2.0, 1e-12);
        assert_eq!((one_each.low, one_each.high), (None, None));

        // Each side contains two 100-token texts. The two independent
        // log-rate variances are 0.25; add them, rather than pairing texts.
        let disjoint = paired_ratio_and_interval(
            8,
            200,
            4,
            200,
            [
                (true, 2, false, 0, 100),
                (true, 6, false, 0, 100),
                (false, 0, true, 1, 100),
                (false, 0, true, 3, 100),
            ]
            .into_iter(),
        )
        .unwrap();
        assert_close(disjoint.ratio, 2.0, 1e-12);
        assert_eq!((disjoint.low, disjoint.high), (None, None));
        let data = (0..100).map(|i| {
            if i < 50 {
                (true, if i < 25 { 2 } else { 6 }, false, 0, 1000)
            } else {
                (false, 0, true, if i < 75 { 1 } else { 3 }, 1000)
            }
        });
        let large = paired_ratio_and_interval(200, 50000, 100, 50000, data).unwrap();
        let v = 49.0_f64 * (198.0_f64 / 194.0).ln().powi(2) / 4.0;
        // Equal variances with 49 df each: Welch df = 98.
        let factor = (1.9844674545084815 * (2.0 * v).sqrt()).exp();
        assert_close(large.low.unwrap(), 2.0 / factor, 1e-9);
        assert_close(large.high.unwrap(), 2.0 * factor, 1e-9);

        let partial = paired_ratio_and_interval(
            8,
            200,
            4,
            200,
            [
                (true, 2, false, 0, 100),
                (true, 6, true, 1, 100),
                (false, 0, true, 3, 100),
            ]
            .into_iter(),
        )
        .unwrap();
        assert_eq!((partial.low, partial.high), (None, None));
        let constant = rate_and_interval(8, 200, 2, [(4, 100), (4, 100)].into_iter());
        assert_eq!(
            (constant.low_per_million, constant.high_per_million),
            (None, None)
        );
    }

    #[test]
    fn mi_log_dice_g2_and_log_ratio_match_definitions() {
        let assoc = pair_association(10, 100, 50, 10_000).unwrap();
        assert_close(assoc.expected, 0.5, 1e-12);
        assert_close(assoc.mi, 20.0_f64.log2(), 1e-12);
        assert_close(assoc.log_dice, 14.0 + (20.0_f64 / 150.0).log2(), 1e-12);

        // Equal proportions -> G^2 = 0, log ratio = 0.
        assert_close(g_squared(10, 10, 100, 100), 0.0, 1e-12);
        assert_close(smoothed_log_ratio(10, 10, 100, 100), 0.0, 1e-12);
        assert!(g_squared(20, 2, 100, 100) > 15.0);
        assert_close(
            smoothed_log_ratio(3, 1, 7, 7),
            ((3.5_f64 / 8.0) / (1.5_f64 / 8.0)).log2(),
            1e-12,
        );
    }
}

#[cfg(test)]
mod exposure_tests {
    use super::*;
    #[test]
    fn zero_token_documents_do_not_enable_or_change_rate_intervals() {
        for n in [19, 20] {
            let original = (0..n).map(|i| (40 + i % 5, 100)).collect::<Vec<_>>();
            let count = original.iter().map(|(c, _)| *c).sum();
            let before = rate_and_interval(count, n * 100, n as usize, original.iter().copied());
            let after = rate_and_interval(
                count,
                n * 100,
                n as usize + 1,
                original.iter().copied().chain([(0, 0)]),
            );
            assert_eq!(before, after);
            assert_eq!(before.low_per_million.is_some(), n == 20);
        }
    }
    #[test]
    fn zero_token_documents_do_not_enable_or_change_ratio_intervals() {
        for n in [49, 50] {
            let docs = (0..n)
                .map(|i| (true, 40 + i % 5, true, 60 - i % 5, 100))
                .collect::<Vec<_>>();
            let a = docs.iter().map(|r| r.1).sum();
            let b = docs.iter().map(|r| r.3).sum();
            let before =
                paired_ratio_and_interval(a, n * 100, b, n * 100, docs.iter().copied()).unwrap();
            for extra in [
                (true, 0, true, 0, 0),
                (true, 0, false, 0, 0),
                (false, 0, true, 0, 0),
            ] {
                let after = paired_ratio_and_interval(
                    a,
                    n * 100,
                    b,
                    n * 100,
                    docs.iter().copied().chain([extra]),
                )
                .unwrap();
                assert_eq!(before, after);
            }
            assert_eq!(before.low.is_some(), n == 50);
        }
    }
}
