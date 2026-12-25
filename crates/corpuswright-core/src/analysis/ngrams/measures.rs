//! Statistical measures for the N-grams screen.
//!
//! Confidence intervals for rates and ratios use the logarithmic scale across texts because
//! occurrences within one text are not independent. Variance is summed directly from
//! `(k_d - r * t_d)` residuals to avoid floating-point cancellation.

/// Normal quantile for a two-sided 95% interval.
const Z_95: f64 = 1.96;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RateInterval {
    pub rate_per_million: f64,
    pub low_per_million: Option<f64>,
    pub high_per_million: Option<f64>,
}

/// Computes rate per million tokens and its logarithmic 95% interval over `base_docs`.
///
/// `by_doc` supplies `(doc_count, doc_tokens)` for every document in the base with `doc_count > 0`,
/// or for all base documents. `base_tokens_sum` and `base_doc_count` cover the full base, including
/// zero-count documents.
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
    if total_count == 0 || base_doc_count < 2 {
        return RateInterval {
            rate_per_million,
            low_per_million: None,
            high_per_million: None,
        };
    }
    let variance = log_rate_variance(total_count, base_tokens_sum, base_doc_count, all_base_docs)
        .expect("positive count and exposure, at least two documents");
    let factor = (Z_95 * variance.sqrt()).exp();
    RateInterval {
        rate_per_million,
        low_per_million: Some(rate_per_million / factor),
        high_per_million: Some(rate_per_million * factor),
    }
}

/// Log-rate variance from text-level residuals, shared with unpaired Key words comparisons.
pub(crate) fn log_rate_variance(
    total_count: u64,
    base_tokens_sum: u64,
    base_doc_count: usize,
    all_base_docs: impl Iterator<Item = (u64, u64)>,
) -> Option<f64> {
    if total_count == 0 || base_tokens_sum == 0 || base_doc_count < 2 {
        return None;
    }
    let k = total_count as f64;
    let r = k / base_tokens_sum as f64;
    let mut sum_sq = 0.0f64;
    for (kd, td) in all_base_docs {
        let e = (kd as f64 - r * td as f64) / k;
        sum_sq += e * e;
    }
    let n = base_doc_count as f64;
    Some(sum_sq * n / (n - 1.0))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RatioInterval {
    pub ratio: f64,
    pub low: Option<f64>,
    pub high: Option<f64>,
}

/// Computes the paired text-by-text ratio of rate 1 to rate 0 and its logarithmic 95% interval.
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
    let k1 = count_1 as f64;
    let t1 = tokens_1 as f64;
    let k0 = count_0 as f64;
    let t0 = tokens_0 as f64;
    let r1 = k1 / t1;
    let r0 = k0 / t0;
    let ratio = r1 / r0;

    let mut n = 0usize;
    let mut sum_sq = 0.0f64;
    for (in_1, kd1, in_0, kd0, td) in docs {
        if !in_1 && !in_0 {
            continue;
        }
        n += 1;
        let td_f = td as f64;
        let e1 = if in_1 {
            (kd1 as f64 - r1 * td_f) / k1
        } else {
            0.0
        };
        let e0 = if in_0 {
            (kd0 as f64 - r0 * td_f) / k0
        } else {
            0.0
        };
        let diff = e1 - e0;
        sum_sq += diff * diff;
    }
    if n < 2 {
        return Some(RatioInterval {
            ratio,
            low: None,
            high: None,
        });
    }
    let n_f = n as f64;
    let factor = (Z_95 * (sum_sq * n_f / (n_f - 1.0)).sqrt()).exp();
    Some(RatioInterval {
        ratio,
        low: Some(ratio / factor),
        high: Some(ratio * factor),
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
        // Two equal texts of 1000 tokens each: counts 2 and 6 (K = 8, T = 2000, r = 0.004).
        // Residuals (k_d - r*t_d)/K: (2-4)/8 = -0.25, (6-4)/8 = +0.25.
        // sum_sq = 0.125, s^2 = 2/1 * 0.125 = 0.25, s = 0.5.
        // factor = exp(1.96 * 0.5) = exp(0.98) = 2.6644562419.
        let r = rate_and_interval(8, 2000, 2, [(2, 1000), (6, 1000)].into_iter());
        let factor = 0.98_f64.exp();
        assert_close(r.rate_per_million, 4000.0, 1e-9);
        assert_close(r.low_per_million.unwrap(), 4000.0 / factor, 1e-6);
        assert_close(r.high_per_million.unwrap(), 4000.0 * factor, 1e-6);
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
        assert_close(ratio.low.unwrap(), 0.5, 1e-12);
        assert_close(ratio.high.unwrap(), 0.5, 1e-12);
        let (share, lo, hi) = share_from_ratio(&ratio).unwrap();
        assert_close(share, 2.0 / 3.0, 1e-12);
        assert_close(lo, 2.0 / 3.0, 1e-12);
        assert_close(hi, 2.0 / 3.0, 1e-12);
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
