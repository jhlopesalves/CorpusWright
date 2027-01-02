//! Two groups of texts compared by part of speech.
//!
//! Every token has one part of speech, and a contraction counts once in each of its parts. The unit is the text: the
//! error of a ratio comes from calculating each rate again without one text at a time, and its interval from Student's t.

use super::{KeynessTextCount, MIN_OCCURRENCES, MIN_TEXTS, model};
use crate::analysis::build::{AnalysisCorpus, AnalysisDocumentSelection};
use crate::analysis::distribution::selected_document_mask;
use crate::annotation::UniversalPos;
use crate::text::tokenisation::type_key;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

const CLASSES: usize = UniversalPos::X as usize + 1;
/// The words returned on each side for one part of speech.
const WORDS: usize = 12;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPartsQuery {
    pub a: AnalysisDocumentSelection,
    /// None compares with every text not in A.
    pub b: Option<AnalysisDocumentSelection>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPartsGroup {
    pub texts: usize,
    /// Selected texts with at least one annotated part. Only these enter the variance.
    pub contributing_texts: usize,
    /// Tokens with a part of speech, a contraction counting once in each of its parts.
    #[ts(type = "number")]
    pub tokens: u64,
    /// Share of them in the longest text.
    pub longest_share: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPartsRow {
    pub upos: UniversalPos,
    #[ts(type = "number")]
    pub a: u64,
    #[ts(type = "number")]
    pub b: u64,
    /// Occurrences that A would have at the rate of B.
    pub expected: f64,
    /// Occurrences of A above or below them. Over all the parts of speech they sum to zero.
    pub difference: f64,
    /// Absent if either count is zero.
    pub ratio: Option<f64>,
    /// 95% interval of the ratio, absent where it cannot be estimated.
    pub low: Option<f64>,
    pub high: Option<f64>,
    /// Reason that an inferential rate comparison is unavailable.
    pub comparison_unavailable: Option<String>,
    /// The same interval as a difference, for the occurrences observed in A.
    pub difference_low: Option<f64>,
    pub difference_high: Option<f64>,
    pub adjusted_p: Option<f64>,
    pub is_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPartsResult {
    pub a: KeynessPartsGroup,
    pub b: KeynessPartsGroup,
    pub compared: usize,
    /// Whether the marking policy has been validated and is available.
    pub test_available: bool,
    /// From the largest difference above zero to the largest below it.
    pub rows: Vec<KeynessPartsRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPartQuery {
    pub comparison: KeynessPartsQuery,
    pub upos: UniversalPos,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPartWord {
    pub word: String,
    #[ts(type = "number")]
    pub a: u64,
    #[ts(type = "number")]
    pub b: u64,
    pub expected: f64,
    pub difference: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KeynessPartResult {
    pub upos: UniversalPos,
    /// Every text of the group, also without occurrences.
    pub a: Vec<KeynessTextCount>,
    pub b: Vec<KeynessTextCount>,
    /// The words with the largest differences, above zero and below it.
    pub more: Vec<KeynessPartWord>,
    pub fewer: Vec<KeynessPartWord>,
}

/// The texts of the two groups, by their place in the corpus.
struct Groups {
    a: Vec<usize>,
    b: Vec<usize>,
}

impl Groups {
    fn new(corpus: &AnalysisCorpus, query: &KeynessPartsQuery) -> Result<Self, String> {
        let (a, _) = selected_document_mask(corpus, &query.a);
        let b = query.b.as_ref().map_or_else(
            || a.iter().map(|chosen| !chosen).collect::<Vec<_>>(),
            |b| selected_document_mask(corpus, b).0,
        );
        if a.iter().zip(&b).any(|(&a, &b)| a && b) {
            return Err("The two groups must not share texts.".into());
        }
        let ids = |mask: &[bool]| -> Vec<usize> {
            mask.iter()
                .enumerate()
                .filter_map(|(id, &chosen)| chosen.then_some(id))
                .collect()
        };
        let groups = Self {
            a: ids(&a),
            b: ids(&b),
        };
        if groups.a.len() < 2 || groups.b.len() < 2 {
            return Err("Each group needs at least two texts.".into());
        }
        if groups
            .a
            .iter()
            .chain(&groups.b)
            .any(|&id| !corpus.documents[id].annotation_available)
        {
            return Err("Parts of speech need an annotated corpus.".into());
        }
        Ok(groups)
    }
}

type Classes = [u64; CLASSES];

fn classes_of(corpus: &AnalysisCorpus, ids: &[usize]) -> Vec<Classes> {
    ids.iter()
        .map(|&id| {
            let mut counts = [0; CLASSES];
            for term in &corpus.documents[id].annotated_term_counts {
                counts[term.upos as usize] += term.count;
            }
            counts
        })
        .collect()
}

/// The logarithm of a rate, and its variance from leaving out one text at a time.
pub(in crate::analysis) struct Rate {
    pub(in crate::analysis) log: f64,
    pub(in crate::analysis) variance: f64,
    pub(in crate::analysis) freedom: f64,
}

/// None when a single text holds every occurrence, because its absence leaves no rate.
pub(in crate::analysis) fn rate(counts: &[u64], tokens: &[u64]) -> Option<Rate> {
    let texts = counts.len() as f64;
    let (count, total) = (counts.iter().sum::<u64>(), tokens.iter().sum::<u64>());
    if counts.len() < 2
        || counts
            .iter()
            .zip(tokens)
            .any(|(k, t)| *k == count || *t == total)
    {
        return None;
    }
    // Exactly proportional counts make every deletion rate identical.
    if counts
        .iter()
        .zip(tokens)
        .all(|(&k, &t)| u128::from(k) * u128::from(total) == u128::from(t) * u128::from(count))
    {
        return Some(Rate {
            log: (count as f64 / total as f64).ln(),
            variance: 0.0,
            freedom: texts - 1.0,
        });
    }
    let without = counts
        .iter()
        .zip(tokens)
        .map(|(k, t)| ((count - k) as f64 / (total - t) as f64).ln())
        .collect::<Vec<_>>();
    let mean = without.iter().sum::<f64>() / texts;
    let spread = without
        .iter()
        .map(|value| (value - mean).powi(2))
        .sum::<f64>();
    Some(Rate {
        log: (count as f64 / total as f64).ln(),
        variance: (texts - 1.0) / texts * spread,
        freedom: texts - 1.0,
    })
}

pub(in crate::analysis) struct Comparison {
    pub(in crate::analysis) low: f64,
    pub(in crate::analysis) high: f64,
    pub(super) p: f64,
}

/// Difference of logarithmic rates, its standard error and Welch degrees of freedom.
fn comparison_parameters(a: &Rate, b: &Rate) -> Option<(f64, f64, f64)> {
    let variance = a.variance + b.variance;
    if variance <= 0.0 {
        return None;
    }
    let freedom =
        variance.powi(2) / (a.variance.powi(2) / a.freedom + b.variance.powi(2) / b.freedom);
    Some((a.log - b.log, variance.sqrt(), freedom))
}

pub(super) fn compare_p(a: &Rate, b: &Rate) -> Option<f64> {
    let (difference, error, freedom) = comparison_parameters(a, b)?;
    Some(student_p(difference / error, freedom))
}

pub(in crate::analysis) fn compare(a: &Rate, b: &Rate) -> Option<Comparison> {
    let (difference, error, freedom) = comparison_parameters(a, b)?;
    let reach = student_limit(freedom) * error;
    Some(Comparison {
        low: (difference - reach).exp(),
        high: (difference + reach).exp(),
        p: student_p(difference / error, freedom),
    })
}

/// Compare integer rates before rounding their difference.
fn rate_difference(a: u64, b: u64, total_a: u64, total_b: u64) -> (f64, f64, Option<f64>) {
    let left = u128::from(a) * u128::from(total_b);
    let right = u128::from(b) * u128::from(total_a);
    let expected = if left == right {
        a as f64
    } else {
        right as f64 / total_b as f64
    };
    let magnitude = left.abs_diff(right) as f64 / total_b as f64;
    let difference = if left < right { -magnitude } else { magnitude };
    let ratio = (a > 0 && b > 0).then(|| left as f64 / right as f64);
    (expected, difference, ratio)
}

/// Compare every part of speech that occurs in the two groups.
pub fn query_keyness_parts(
    corpus: &AnalysisCorpus,
    query: &KeynessPartsQuery,
) -> Result<KeynessPartsResult, String> {
    let groups = Groups::new(corpus, query)?;
    let contributing = |ids: &[usize]| {
        let mut classes = classes_of(corpus, ids);
        // A text with no annotation exposure supplies no deletion replicate.
        classes.retain(|counts| counts.iter().any(|&count| count > 0));
        classes
    };
    let (a, b) = (contributing(&groups.a), contributing(&groups.b));
    let lengths =
        |texts: &[Classes]| -> Vec<u64> { texts.iter().map(|text| text.iter().sum()).collect() };
    let (tokens_a, tokens_b) = (lengths(&a), lengths(&b));
    let (total_a, total_b) = (tokens_a.iter().sum::<u64>(), tokens_b.iter().sum::<u64>());
    if total_a == 0 || total_b == 0 {
        return Err("Each group needs tokens.".into());
    }
    let mut rows = Vec::new();
    let mut tested = Vec::new();
    for upos in ALL {
        let column = |texts: &[Classes]| -> Vec<u64> {
            texts.iter().map(|text| text[upos as usize]).collect()
        };
        let (counts_a, counts_b) = (column(&a), column(&b));
        let (in_a, in_b) = (counts_a.iter().sum::<u64>(), counts_b.iter().sum::<u64>());
        if in_a + in_b == 0 {
            continue;
        }
        let (expected, difference, ratio) = rate_difference(in_a, in_b, total_a, total_b);
        let texts = counts_a
            .iter()
            .chain(&counts_b)
            .filter(|count| **count > 0)
            .count();
        let reason = if in_a == 0 || in_b == 0 {
            Some("The class is absent from one group.")
        } else if in_a + in_b < MIN_OCCURRENCES || texts < MIN_TEXTS {
            Some("The class needs at least 20 occurrences in five texts.")
        } else if a.len() < 2 || b.len() < 2 {
            Some("Each group needs at least two texts with annotated parts.")
        } else if counts_a.contains(&in_a) || counts_b.contains(&in_b) {
            Some("One text contains every occurrence in its group.")
        } else {
            None
        };
        let comparison = if reason.is_none() {
            rate(&counts_a, &tokens_a)
                .zip(rate(&counts_b, &tokens_b))
                .and_then(|(a, b)| compare(&a, &b))
        } else {
            None
        };
        let comparison_unavailable = comparison.is_none().then(|| {
            reason
                .unwrap_or("The combined deletion variance is zero or cannot be estimated.")
                .to_string()
        });
        if let Some(comparison) = &comparison {
            tested.push((rows.len(), comparison.p));
        }
        let bound = |of: fn(&Comparison) -> f64| comparison.as_ref().map(of);
        let as_difference = |ratio: f64| in_a as f64 * (1.0 - 1.0 / ratio);
        rows.push(KeynessPartsRow {
            upos,
            a: in_a,
            b: in_b,
            expected,
            difference,
            ratio,
            low: bound(|c| c.low),
            high: bound(|c| c.high),
            comparison_unavailable,
            difference_low: bound(|c| c.low).map(as_difference),
            difference_high: bound(|c| c.high).map(as_difference),
            adjusted_p: None,
            is_key: false,
        });
    }
    let adjusted = model::adjust(&tested.iter().map(|(_, p)| *p).collect::<Vec<_>>());
    for ((row, _), p) in tested.iter().zip(adjusted) {
        rows[*row].adjusted_p = Some(p);
        // Adjusted values remain available; marking limits require further validation.
    }
    rows.sort_by(|one, other| other.difference.total_cmp(&one.difference));
    let group = |selected: usize, tokens: &[u64], total: u64| KeynessPartsGroup {
        texts: selected,
        contributing_texts: tokens.len(),
        tokens: total,
        longest_share: *tokens.iter().max().expect("positive group exposure") as f64 / total as f64,
    };
    Ok(KeynessPartsResult {
        a: group(groups.a.len(), &tokens_a, total_a),
        b: group(groups.b.len(), &tokens_b, total_b),
        compared: tested.len(),
        test_available: false,
        rows,
    })
}

/// The texts of one part of speech and the words that make its difference.
pub fn query_keyness_part(
    corpus: &AnalysisCorpus,
    query: &KeynessPartQuery,
) -> Result<KeynessPartResult, String> {
    let groups = Groups::new(corpus, &query.comparison)?;
    let mut words = BTreeMap::<String, [u64; 2]>::new();
    let mut keys = vec![None::<String>; corpus.surface_terms.len()];
    let mut totals = [0_u64; 2];
    let mut read = |ids: &[usize], side: usize| -> Vec<KeynessTextCount> {
        ids.iter()
            .map(|&id| {
                let document = &corpus.documents[id];
                let (mut occurrences, mut tokens) = (0, 0);
                for term in &document.annotated_term_counts {
                    tokens += term.count;
                    if term.upos != query.upos {
                        continue;
                    }
                    occurrences += term.count;
                    let place = term.surface_term_id as usize;
                    let key = keys[place]
                        .get_or_insert_with(|| type_key(&corpus.surface_terms[place].token, true));
                    if let Some(counts) = words.get_mut(key.as_str()) {
                        counts[side] += term.count;
                    } else {
                        let mut counts = [0; 2];
                        counts[side] = term.count;
                        words.insert(key.clone(), counts);
                    }
                }
                totals[side] += tokens;
                KeynessTextCount {
                    id,
                    title: document.summary.relative_path.clone(),
                    occurrences,
                    tokens,
                }
            })
            .collect()
    };
    let (a, b) = (read(&groups.a, 0), read(&groups.b, 1));
    if totals.contains(&0) {
        return Err("Each group needs tokens.".into());
    }
    let mut words = words
        .into_iter()
        .map(|(word, [a, b])| {
            let (expected, difference, _) = rate_difference(a, b, totals[0], totals[1]);
            KeynessPartWord {
                word,
                a,
                b,
                expected,
                difference,
            }
        })
        .collect::<Vec<_>>();
    // The words are in alphabetical order, which decides between equal differences.
    words.sort_by(|one, other| other.difference.total_cmp(&one.difference));
    let mut fewer = words
        .iter()
        .filter(|word| word.difference < 0.0)
        .cloned()
        .collect::<Vec<_>>();
    fewer.sort_by(|one, other| {
        one.difference
            .total_cmp(&other.difference)
            .then_with(|| one.word.cmp(&other.word))
    });
    fewer.truncate(WORDS);
    words.truncate(WORDS);
    words.retain(|word| word.difference > 0.0);
    Ok(KeynessPartResult {
        upos: query.upos,
        a,
        b,
        more: words,
        fewer,
    })
}

const ALL: [UniversalPos; CLASSES] = [
    UniversalPos::Adj,
    UniversalPos::Adp,
    UniversalPos::Adv,
    UniversalPos::Aux,
    UniversalPos::Cconj,
    UniversalPos::Det,
    UniversalPos::Intj,
    UniversalPos::Noun,
    UniversalPos::Num,
    UniversalPos::Part,
    UniversalPos::Pron,
    UniversalPos::Propn,
    UniversalPos::Punct,
    UniversalPos::Sconj,
    UniversalPos::Sym,
    UniversalPos::Verb,
    UniversalPos::X,
];

/// Lanczos' approximation, for arguments above zero.
fn ln_gamma(x: f64) -> f64 {
    const TERMS: [f64; 6] = [
        76.180_091_729_471_46,
        -86.505_320_329_416_77,
        24.014_098_240_830_91,
        -1.231_739_572_450_155,
        0.120_865_097_386_617_9e-2,
        -0.539_523_938_495_3e-5,
    ];
    let sum = TERMS
        .iter()
        .zip(1..)
        .fold(1.000_000_000_190_015, |sum, (term, place)| {
            sum + term / (x + f64::from(place))
        });
    let t = x + 5.5;
    (2.506_628_274_631_000_5 * sum / x).ln() - t + (x + 0.5) * t.ln()
}

/// The regularised incomplete beta function, by its continued fraction (Lentz).
fn incomplete_beta(x: f64, a: f64, b: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    if x > (a + 1.0) / (a + b + 2.0) {
        return 1.0 - incomplete_beta(1.0 - x, b, a);
    }
    let kept = |value: f64| if value.abs() < 1e-300 { 1e-300 } else { value };
    let front =
        (ln_gamma(a + b) - ln_gamma(a) - ln_gamma(b) + a * x.ln() + b * (1.0 - x).ln()).exp() / a;
    let (mut c, mut d) = (1.0, 1.0 / kept(1.0 - (a + b) * x / (a + 1.0)));
    let mut fraction = d;
    for step in 1..=300 {
        let m = f64::from(step);
        for numerator in [
            m * (b - m) * x / ((a + 2.0 * m - 1.0) * (a + 2.0 * m)),
            -(a + m) * (a + b + m) * x / ((a + 2.0 * m) * (a + 2.0 * m + 1.0)),
        ] {
            d = 1.0 / kept(1.0 + numerator * d);
            c = kept(1.0 + numerator / c);
            fraction *= c * d;
        }
        if (c * d - 1.0).abs() < 1e-14 {
            break;
        }
    }
    front * fraction
}

/// The two-sided p-value of Student's t.
pub(super) fn student_p(t: f64, freedom: f64) -> f64 {
    incomplete_beta(freedom / (freedom + t * t), freedom / 2.0, 0.5)
}

/// The value that Student's t passes, on either side, 5% of the time.
pub(in crate::analysis) fn student_limit(freedom: f64) -> f64 {
    let (mut low, mut high) = (0.0, 700.0);
    for _ in 0..80 {
        let middle = f64::midpoint(low, high);
        if middle == low || middle == high {
            break;
        }
        if student_p(middle, freedom) > 0.05 {
            low = middle;
        } else {
            high = middle;
        }
    }
    high
}

#[cfg(test)]
#[path = "parts_tests.rs"]
mod tests;
