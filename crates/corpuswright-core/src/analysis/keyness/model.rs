//! Negative-binomial evidence on text counts with exposure in tokens.

const ALPHAS: usize = 16;
const RATE_TOLERANCE: f64 = 1e-11;
const RATE_ITERATIONS: usize = 512;

/// One count for a nonzero cell of a sparse word-by-text matrix.
#[derive(Clone, Copy, Debug)]
pub(super) struct Cell {
    pub(super) text: usize,
    pub(super) count: u64,
}

/// The document exposures for a model, plus their total.
pub(super) struct Exposure<'a> {
    pub(super) lengths: &'a [f64],
    pub(super) total: f64,
}

impl<'a> Exposure<'a> {
    pub(super) fn new(lengths: &'a [f64]) -> Self {
        Self {
            lengths,
            total: lengths.iter().sum(),
        }
    }
}

fn alpha_grid() -> [f64; ALPHAS] {
    static GRID: std::sync::LazyLock<[f64; ALPHAS]> = std::sync::LazyLock::new(|| {
        std::array::from_fn(|i| {
            if i == 0 {
                1e-4
            } else {
                0.03 * (60.0_f64 / 0.03).powf((i - 1) as f64 / 14.0)
            }
        })
    });
    *GRID
}

/// Log gamma via the Lanczos approximation (arguments here are positive).
fn log_gamma(x: f64) -> f64 {
    const COEFFICIENTS: [f64; 9] = [
        0.999_999_999_999_809_9,
        676.520_368_121_885_1,
        -1_259.139_216_722_402_8,
        771.323_428_777_653_1,
        -176.615_029_162_140_6,
        12.507_343_278_686_905,
        -0.138_571_095_265_720_12,
        9.984_369_578_019_572e-6,
        1.505_632_735_149_311_6e-7,
    ];
    let z = x - 1.0;
    let sum = COEFFICIENTS
        .iter()
        .enumerate()
        .skip(1)
        .fold(COEFFICIENTS[0], |sum, (i, p)| sum + p / (z + i as f64));
    let t = z + 7.5;
    0.918_938_533_204_672_7 + (z + 0.5) * t.ln() - t + sum.ln()
}

/// Four independent sums reduce the cost of the repeated weighted denominator.
/// Every exposure still contributes its exact weight.
fn denominator(exposure: &Exposure<'_>, scale: f64) -> f64 {
    let (chunks, tail) = exposure.lengths.as_chunks::<4>();
    let mut lanes = [0.0; 4];
    for chunk in chunks {
        for lane in 0..4 {
            let t = chunk[lane];
            lanes[lane] += t / (1.0 + scale * t);
        }
    }
    lanes.into_iter().sum::<f64>() + tail.iter().map(|t| t / (1.0 + scale * t)).sum::<f64>()
}

/// Maximum-likelihood rate for fixed alpha. The denominator includes zero counts.
fn rate(exposure: &Exposure<'_>, cells: &[Cell], total: u64, alpha: f64) -> f64 {
    if total == 0 {
        return 0.0;
    }
    let mut r = total as f64 / exposure.total;
    for _ in 0..RATE_ITERATIONS {
        let scale = alpha * r;
        let denominator = denominator(exposure, scale);
        let numerator: f64 = cells
            .iter()
            .map(|c| c.count as f64 / (1.0 + scale * exposure.lengths[c.text]))
            .sum();
        let next = numerator / denominator;
        if (next - r).abs() <= RATE_TOLERANCE * next.max(r) {
            return next;
        }
        r = next;
    }
    // The fixed-point equation is the score equation. In the rare case of slow
    // convergence with very unequal exposures, retain the same root with a
    // bracketed solve rather than silently stopping before the maximum.
    let mut lo = 0.0;
    let mut hi = cells
        .iter()
        .map(|c| c.count as f64 / exposure.lengths[c.text])
        .fold(0.0, f64::max);
    for _ in 0..128 {
        let mid = (lo + hi) * 0.5;
        let scale = alpha * mid;
        let denom = denominator(exposure, scale);
        let num: f64 = cells
            .iter()
            .map(|c| c.count as f64 / (1.0 + scale * exposure.lengths[c.text]))
            .sum();
        if num > mid * denom {
            lo = mid;
        } else {
            hi = mid;
        }
        if hi - lo <= RATE_TOLERANCE * hi {
            break;
        }
    }
    (lo + hi) * 0.5
}

/// Rate-dependent likelihood with zero cells included in the exposure sum. The
/// sum of k * ln(t) is the same under every model and dispersion, so it cancels.
fn rate_likelihood(exposure: &Exposure<'_>, cells: &[Cell], count: u64, alpha: f64) -> f64 {
    rate_fit(exposure, cells, count, alpha).0
}

fn rate_fit(exposure: &Exposure<'_>, cells: &[Cell], count: u64, alpha: f64) -> (f64, f64) {
    if count == 0 {
        return (0.0, 0.0);
    }
    let fitted = rate(exposure, cells, count, alpha);
    let scale = alpha * fitted;
    let shape = alpha.recip();
    // Traverse the exposure once and reuse the same log for positive and zero terms.
    // Cells are sorted by text; no dense matrix or duplicate logarithms are needed.
    let mut positive = cells.iter().peekable();
    let penalty: f64 = exposure
        .lengths
        .iter()
        .enumerate()
        .map(|(i, &t)| {
            let k = if positive.peek().is_some_and(|c| c.text == i) {
                positive.next().expect("checked cell").count as f64
            } else {
                0.0
            };
            (shape + k) * (scale * t).ln_1p()
        })
        .sum();
    (count as f64 * scale.ln() - penalty, fitted)
}

/// The null likelihood and terms common to all alternative groupings. Cache these
/// across permutations because the texts, counts and exposures are unchanged.
pub(super) struct Baseline {
    null: f64,
    constants: [f64; ALPHAS],
}

pub(super) fn baseline(all: &Exposure<'_>, cells: &[Cell], total: u64) -> Baseline {
    let mut counts: Vec<u64> = cells.iter().map(|c| c.count).collect();
    counts.sort_unstable();
    let mut histogram: Vec<(u64, usize)> = Vec::new();
    for k in counts {
        if let Some(last) = histogram.last_mut().filter(|pair| pair.0 == k) {
            last.1 += 1;
        } else {
            histogram.push((k, 1));
        }
    }
    let mut null = f64::NEG_INFINITY;
    let mut constants = [0.0; ALPHAS];
    for (i, alpha) in alpha_grid().into_iter().enumerate() {
        let shape = alpha.recip();
        let base = log_gamma(shape);
        // The log-factorial also cancels. Repeated counts share a gamma term.
        let constant: f64 = histogram
            .iter()
            .map(|&(k, frequency)| frequency as f64 * (log_gamma(k as f64 + shape) - base))
            .sum();
        constants[i] = constant;
        null = null.max(constant + rate_likelihood(all, cells, total, alpha));
    }
    Baseline { null, constants }
}

/// Maximise the alternative using the same fixed dispersion grid.
#[cfg(test)]
pub(super) fn alternative_evidence(
    baseline: &Baseline,
    exposures: [&Exposure<'_>; 2],
    cells: [&[Cell]; 2],
    counts: [u64; 2],
) -> f64 {
    let mut alternative = f64::NEG_INFINITY;
    for (i, alpha) in alpha_grid().into_iter().enumerate() {
        alternative = alternative.max(
            baseline.constants[i]
                + rate_likelihood(exposures[0], cells[0], counts[0], alpha)
                + rate_likelihood(exposures[1], cells[1], counts[1], alpha),
        );
    }
    (2.0 * (alternative - baseline.null)).max(0.0)
}

/// Maximise null and alternative independently across the same dispersion grid.
#[cfg(test)]
pub(super) fn evidence(
    exposures: [&Exposure<'_>; 3],
    cells: [&[Cell]; 3],
    counts: [u64; 2],
) -> f64 {
    let [all, a, b] = exposures;
    let [cells, cells_a, cells_b] = cells;
    let base = baseline(all, cells, counts[0] + counts[1]);
    alternative_evidence(&base, [a, b], [cells_a, cells_b], counts)
}

/// Chi-squared survival function for one degree of freedom, Q(1/2, evidence/2).
/// A power series near zero and continued fraction in the tail avoid subtracting tiny p-values.
pub(super) fn p_value(evidence: f64) -> f64 {
    let x = evidence / 2.0;
    if x.is_nan() || x <= 0.0 {
        return 1.0;
    }
    if !x.is_finite() {
        return 0.0;
    }
    let prefactor = (-x + 0.5 * x.ln() - 0.572_364_942_924_700_1).exp();
    if x < 1.5 {
        let mut term = 2.0;
        let mut sum = term;
        for n in 1..200 {
            term *= x / (0.5 + n as f64);
            sum += term;
            if term.abs() <= 1e-15 * sum.abs() {
                break;
            }
        }
        return (1.0 - prefactor * sum).clamp(0.0, 1.0);
    }
    let mut b = x + 0.5;
    let mut c = 1e300;
    let mut d = 1.0 / b;
    let mut h = d;
    for i in 1..200 {
        let a = -(i as f64) * (i as f64 - 0.5);
        b += 2.0;
        d = (a * d + b).max(1e-300).recip();
        c = (b + a / c).max(1e-300);
        let delta = d * c;
        h *= delta;
        if (delta - 1.0).abs() <= 1e-15 {
            break;
        }
    }
    (prefactor * h).clamp(0.0, 1.0)
}

/// Benjamini-Hochberg adjusted p-values in their original order.
pub(super) fn adjust(p: &[f64]) -> Vec<f64> {
    let mut order: Vec<usize> = (0..p.len()).collect();
    order.sort_unstable_by(|&a, &b| p[a].total_cmp(&p[b]).then(a.cmp(&b)));
    let mut q = vec![1.0; p.len()];
    let mut next: f64 = 1.0;
    for (i, &index) in order.iter().enumerate().rev() {
        next = next.min(p[index] * p.len() as f64 / (i + 1) as f64);
        q[index] = next;
    }
    q
}

/// Return the fitted group rates from the same maximising alternative.
/// The likelihood and dispersion grid are unchanged.
pub(super) fn fitted_rates(
    baseline: &Baseline,
    exposures: [&Exposure<'_>; 2],
    cells: [&[Cell]; 2],
    counts: [u64; 2],
) -> (f64, f64, f64, f64) {
    let mut best = (f64::NEG_INFINITY, 0.0, 0.0, 0.0);
    for (i, alpha) in alpha_grid().into_iter().enumerate() {
        let (likelihood_a, rate_a) = rate_fit(exposures[0], cells[0], counts[0], alpha);
        let (likelihood_b, rate_b) = rate_fit(exposures[1], cells[1], counts[1], alpha);
        let likelihood = baseline.constants[i] + likelihood_a + likelihood_b;
        if likelihood > best.0 {
            best = (likelihood, rate_a, rate_b, alpha);
        }
    }
    (
        (2.0 * (best.0 - baseline.null)).max(0.0),
        best.1,
        best.2,
        best.3,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slow_likelihood(lengths: &[f64], counts: &[u64], alpha: f64) -> f64 {
        let total: u64 = counts.iter().sum();
        if total == 0 {
            return 0.0;
        }
        let mut r = total as f64 / lengths.iter().sum::<f64>();
        for _ in 0..2000 {
            let weights: Vec<f64> = lengths
                .iter()
                .map(|t| 1.0 / (1.0 + alpha * r * t))
                .collect();
            let next = counts
                .iter()
                .zip(&weights)
                .map(|(&k, w)| k as f64 * w)
                .sum::<f64>()
                / lengths
                    .iter()
                    .zip(&weights)
                    .map(|(&t, w)| t * w)
                    .sum::<f64>();
            if (r - next).abs() < 1e-13 * r.max(next) {
                r = next;
                break;
            }
            r = next;
        }
        let shape = alpha.recip();
        lengths
            .iter()
            .zip(counts)
            .map(|(&t, &k)| {
                let mu = r * t;
                let gamma = (0..k).map(|j| (shape + j as f64).ln()).sum::<f64>();
                let factorial = (1..=k).map(|j| (j as f64).ln()).sum::<f64>();
                gamma - factorial - shape * (alpha * mu).ln_1p()
                    + if k == 0 {
                        0.0
                    } else {
                        k as f64 * ((alpha * mu).ln() - (alpha * mu).ln_1p())
                    }
            })
            .sum()
    }

    #[test]
    fn sparse_evidence_matches_dense_likelihood() {
        let mut state = 1779_u64;
        let mut random = |n| {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
            (state >> 32) % n
        };
        for _ in 0..32 {
            let n = 4 + random(9) as usize;
            let na = 2 + random((n - 3) as u64) as usize;
            let lengths: Vec<_> = (0..n).map(|_| 20.0 + random(400) as f64).collect();
            let counts: Vec<_> = (0..n)
                .map(|_| if random(3) == 0 { 0 } else { random(20) })
                .collect();
            let as_cells = |v: &[u64]| {
                v.iter()
                    .enumerate()
                    .filter(|(_, k)| **k > 0)
                    .map(|(text, &count)| Cell { text, count })
                    .collect::<Vec<_>>()
            };
            let a = &counts[..na];
            let b = &counts[na..];
            let mut null = f64::NEG_INFINITY;
            let mut alt = f64::NEG_INFINITY;
            for alpha in alpha_grid() {
                null = null.max(slow_likelihood(&lengths, &counts, alpha));
                alt = alt.max(
                    slow_likelihood(&lengths[..na], a, alpha)
                        + slow_likelihood(&lengths[na..], b, alpha),
                );
            }
            let got = evidence(
                [
                    &Exposure::new(&lengths),
                    &Exposure::new(&lengths[..na]),
                    &Exposure::new(&lengths[na..]),
                ],
                [&as_cells(&counts), &as_cells(a), &as_cells(b)],
                [a.iter().sum(), b.iter().sum()],
            );
            assert!(
                (got - (2.0 * (alt - null)).max(0.0)).abs() < 1e-7,
                "expected {}, got {got}",
                2.0 * (alt - null)
            );
        }
    }

    #[test]
    fn published_chi_square_critical_values_and_bh() {
        assert!((p_value(3.841458820694124) - 0.05).abs() < 1e-13);
        assert!((p_value(6.6348966010212145) - 0.01).abs() < 1e-13);
        assert!((p_value(10.827566170662733) - 0.001).abs() < 1e-14);
        assert_eq!(p_value(0.0), 1.0);
        assert_eq!(p_value(f64::NAN), 1.0);
        assert_eq!(p_value(f64::NEG_INFINITY), 1.0);
        assert_eq!(p_value(f64::INFINITY), 0.0);
        assert_eq!(p_value(2000.0), 0.0);
        let q = adjust(&[0.04, 0.001, 0.03, 0.2]);
        for (x, y) in q
            .iter()
            .zip([0.05333333333333334, 0.004, 0.05333333333333334, 0.2])
        {
            assert!((x - y).abs() < 1e-14);
        }
    }
}
