//! Empirical Bayes shrinkage of log2 rate ratios.
const COMPONENTS: usize = 16;
const EM_STEPS: usize = 90;

/// Input contrast and its variance on the log2 scale.
#[derive(Clone, Copy, Debug)]
pub(super) struct Estimate {
    pub(super) log2_ratio: f64,
    pub(super) variance: f64,
}

/// Posterior mean and equal normal-approximation interval, on the log2 scale.
#[derive(Clone, Copy, Debug)]
pub(super) struct Posterior {
    pub(super) mean: f64,
    pub(super) low: f64,
    pub(super) high: f64,
}

/// Fit the fixed normal mixture to every tested type, not just retained key words.
pub(super) fn shrink(estimates: &[Estimate]) -> Vec<Posterior> {
    if estimates.is_empty() {
        return Vec::new();
    }
    let prior_variance: [f64; COMPONENTS] = std::array::from_fn(|i| {
        if i == 0 {
            0.0
        } else {
            (0.06 * 2.0_f64.powf(0.55 * (i - 1) as f64)).powi(2)
        }
    });
    // Compute log kernels to keep very uncertain or extreme rows finite. The zero-variance
    // observation has its exact posterior at the observed value; its likelihood is a density
    // for continuous components and a point mass at zero for the spike.
    let likelihood: Vec<[f64; COMPONENTS]> = estimates
        .iter()
        .map(|x| {
            let log_kernel: [f64; COMPONENTS] = std::array::from_fn(|j| {
                let v = x.variance + prior_variance[j];
                if v == 0.0 {
                    if x.log2_ratio == 0.0 {
                        f64::INFINITY
                    } else {
                        f64::NEG_INFINITY
                    }
                } else {
                    -0.5 * (x.log2_ratio * x.log2_ratio / v + v.ln())
                }
            });
            let max = log_kernel.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            log_kernel.map(|v| {
                if max == f64::INFINITY {
                    if v == max { 1.0 } else { 0.0 }
                } else {
                    (v - max).exp().max(1e-300)
                }
            })
        })
        .collect();
    let mut weights = [1.0 / COMPONENTS as f64; COMPONENTS];
    for _ in 0..EM_STEPS {
        let mut next = [0.0; COMPONENTS];
        for row in &likelihood {
            let total: f64 = (0..COMPONENTS).map(|j| row[j] * weights[j]).sum();
            for j in 0..COMPONENTS {
                next[j] += row[j] * weights[j] / total;
            }
        }
        weights = next.map(|v| v / estimates.len() as f64);
    }
    estimates
        .iter()
        .zip(likelihood)
        .map(|(x, row)| {
            if x.variance == 0.0 {
                return Posterior {
                    mean: x.log2_ratio,
                    low: x.log2_ratio,
                    high: x.log2_ratio,
                };
            }
            let mut weight_sum = 0.0;
            let mut mean = 0.0;
            let mut second = 0.0;
            for j in 0..COMPONENTS {
                let weight = row[j] * weights[j];
                let fraction = prior_variance[j] / (prior_variance[j] + x.variance);
                let component_mean = fraction * x.log2_ratio;
                weight_sum += weight;
                mean += weight * component_mean;
                second += weight * (fraction * x.variance + component_mean.powi(2));
            }
            let mean = mean / weight_sum;
            let radius = 1.96 * (second / weight_sum - mean.powi(2)).max(0.0).sqrt();
            Posterior {
                mean,
                low: mean - radius,
                high: mean + radius,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shrinkage_is_symmetric_finite_and_exact_without_uncertainty() {
        let fit = shrink(&[
            Estimate {
                log2_ratio: 4.0,
                variance: 1.0,
            },
            Estimate {
                log2_ratio: -4.0,
                variance: 1.0,
            },
            Estimate {
                log2_ratio: 1.0,
                variance: 0.0,
            },
            Estimate {
                log2_ratio: 0.0,
                variance: 0.0,
            },
        ]);
        assert!((fit[0].mean + fit[1].mean).abs() < 1e-12);
        assert!((fit[0].low + fit[1].high).abs() < 1e-12);
        assert!(fit[0].mean >= 0.0 && fit[0].mean < 4.0);
        assert_eq!(fit[2].mean, 1.0);
        assert_eq!(fit[2].low, 1.0);
        assert_eq!(fit[3].high, 0.0);
    }
}
