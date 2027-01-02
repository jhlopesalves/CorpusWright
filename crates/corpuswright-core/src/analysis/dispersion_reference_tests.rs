use super::*;
use crate::analysis::overview::median_f64;
use crate::analysis::test_support::*;
use crate::analysis::vocabulary::ranked_corpus_types;
use crate::analysis::{query_corpus_profile, query_vocabulary_map};

/// The lowest DP and the random mean of a frequency, for documents of these lengths.
fn references(frequency: u64, token_counts: &[u64]) -> (f64, f64) {
    let lengths = document_lengths(token_counts.iter().copied());
    let total = total_tokens(&lengths);
    (
        lowest_dispersion(frequency, &lengths, total),
        random_dispersion(frequency, &lengths, total),
    )
}

fn assert_near(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-12, "{actual} != {expected}");
}

/// DP from its definition, for a count in each document.
fn plain_dispersion(counts: &[u64], token_counts: &[u64]) -> f64 {
    let frequency = counts.iter().sum::<u64>() as f64;
    let total = token_counts.iter().sum::<u64>() as f64;
    counts
        .iter()
        .zip(token_counts)
        .map(|(count, tokens)| (*count as f64 / frequency - *tokens as f64 / total).abs())
        .sum::<f64>()
        / 2.0
}

/// Places every occurrence on every token in turn, and returns the lowest DP and the mean.
fn every_placement(frequency: u32, token_counts: &[u64]) -> (f64, f64) {
    let document_of_token = token_counts
        .iter()
        .enumerate()
        .flat_map(|(document, tokens)| (0..*tokens).map(move |_| document))
        .collect::<Vec<_>>();
    let placements = document_of_token.len().pow(frequency);
    let mut lowest = f64::INFINITY;
    let mut sum = 0.0;
    for mut placement in 0..placements {
        let mut counts = vec![0; token_counts.len()];
        for _ in 0..frequency {
            counts[document_of_token[placement % document_of_token.len()]] += 1;
            placement /= document_of_token.len();
        }
        let dispersion = plain_dispersion(&counts, token_counts);
        lowest = lowest.min(dispersion);
        sum += dispersion;
    }
    (lowest, sum / placements as f64)
}

#[test]
fn references_match_the_worked_examples() {
    for (frequency, lowest, random) in [(1, 0.75, 0.75), (2, 0.5, 0.5625), (4, 0.0, 0.316_406_25)] {
        let actual = references(frequency, &[25, 25, 25, 25]);
        assert_near(actual.0, lowest);
        assert_near(actual.1, random);
    }
    for (frequency, lowest, random) in [
        (1, 0.5, 0.62),
        (2, 0.2, 0.4),
        (3, 1.0 / 6.0, 0.3303),
        (10, 0.0, 0.165_876),
    ] {
        let actual = references(frequency, &[5, 3, 2]);
        assert_near(actual.0, lowest);
        assert!((actual.1 - random).abs() < 5e-7, "{} != {random}", actual.1);
    }
}

#[test]
fn references_match_every_placement_counted_in_full() {
    for token_counts in [
        &[1, 1][..],
        &[1, 2, 3],
        &[4, 1, 1],
        &[2, 2, 2],
        &[1, 1, 1, 1, 2],
        &[5],
        &[3, 0, 2],
    ] {
        for frequency in 1..=6 {
            let actual = references(u64::from(frequency), token_counts);
            let expected = every_placement(frequency, token_counts);
            assert_near(actual.0, expected.0);
            assert_near(actual.1, expected.1);
        }
    }
}

#[test]
fn one_document_has_no_dispersion() {
    for frequency in [1, 5, 40, 100_000] {
        assert_eq!(references(frequency, &[100_000]), (0.0, 0.0));
    }
}

#[test]
fn whole_shares_come_from_whole_tokens() {
    // 3 * 0.1 is a little more than 0.3 as a rounded share; three occurrences in ten documents of
    // equal length leave seven without one.
    let token_counts = [1; 10];
    assert_near(references(3, &token_counts).0, 0.7);
    assert_near(references(10, &token_counts).0, 0.0);
    assert_near(references(30, &token_counts).0, 0.0);
}

#[test]
fn logarithms_of_factorials_join_at_the_series() {
    let mut exact = 0.0;
    for number in 1..200u64 {
        exact += (number as f64).ln();
        assert!((ln_factorial(number) - exact).abs() < 1e-11, "{number}");
    }
}

#[test]
fn random_mean_stays_within_asymptotic_tolerance_for_frequent_types() {
    // For large counts half the mean absolute deviation of a binomial count approaches
    // sqrt(variance / (2 * pi)), to within one part in the number of occurrences.
    let frequency = 1_000_000u64;
    let expected =
        2.0 * (0.25 * frequency as f64 / std::f64::consts::TAU).sqrt() / frequency as f64;
    let actual = references(frequency, &[2_000_000, 2_000_000]).1;
    assert!(
        (actual / expected - 1.0).abs() < 1e-5,
        "{actual} {expected}"
    );
}

#[test]
fn no_type_is_below_the_lowest_possible_dispersion() {
    let texts = [
        "a b a c d a b e f g a a b",
        "a",
        "",
        "b b b c a d d a h i j k l m n a a a a b c",
        "a c c c e",
    ];
    let names = ["1.txt", "2.txt", "3.txt", "4.txt", "5.txt"];
    let corpus = corpus_for(&names.into_iter().zip(texts).collect::<Vec<_>>());
    let types = ranked_corpus_types(&corpus, 1);
    assert!(!types.is_empty());
    for corpus_type in types {
        let reference = reference_for(&corpus.dispersion_references, corpus_type.frequency)
            .expect("every frequency has a reference");
        assert!(corpus_type.dispersion >= reference.lowest_dispersion - 1e-12);
        assert!(reference.random_dispersion >= reference.lowest_dispersion - 1e-12);
    }
}

#[test]
fn a_type_as_even_as_the_texts_has_the_lowest_dispersion() {
    let corpus = corpus_for(&[("1.txt", "a b c"), ("2.txt", "a d e"), ("3.txt", "a f g")]);
    let map = query_vocabulary_map(&corpus, 3);
    assert_eq!(map.tokens, ["a"]);
    assert_near(map.dispersions[0], 0.0);
    assert_near(map.dispersion_references[0].lowest_dispersion, 0.0);
}

#[test]
fn the_map_returns_one_reference_for_each_frequency_of_its_types() {
    let corpus = corpus_for(&[("1.txt", "a a a b b c c d"), ("2.txt", "a b c e e e e e")]);
    // a 4, b 3, c 3, d 1, e 5
    let frequencies = |minimum| {
        query_vocabulary_map(&corpus, minimum)
            .dispersion_references
            .iter()
            .map(|reference| reference.frequency)
            .collect::<Vec<_>>()
    };
    assert_eq!(frequencies(1), [1, 3, 4, 5]);
    assert_eq!(frequencies(4), [4, 5]);
    assert_eq!(frequencies(6), Vec::<u64>::new());
    let three = query_vocabulary_map(&corpus, 3).dispersion_references[0];
    let (lowest, random) = references(3, &[8, 8]);
    assert_near(three.lowest_dispersion, lowest);
    assert_near(three.random_dispersion, random);
}

#[test]
fn bands_and_overview_give_the_median_of_the_random_mean() {
    // x and w have 10 occurrences, y 20 and z 40; "rare" is below the limit of ten.
    let first = format!("{}{}{}", "x ".repeat(10), "y ".repeat(5), "z ".repeat(25));
    let second = format!(
        "{}{}{}rare",
        "y ".repeat(15),
        "z ".repeat(15),
        "w ".repeat(10)
    );
    let corpus = corpus_for(&[("1.txt", &first), ("2.txt", &second)]);
    let random = |frequency| references(frequency, &[40, 41]).1;

    let bands = query_corpus_profile(&corpus).dispersion_bands;
    assert_near(bands[0].median_random_dispersion.unwrap(), random(10));
    assert_near(bands[1].median_random_dispersion.unwrap(), random(40));
    assert!(
        bands[2..]
            .iter()
            .all(|band| band.median_random_dispersion.is_none())
    );

    let mut all = [random(10), random(10), random(20), random(40)];
    let dispersion = &corpus.overview().dispersion;
    assert_eq!(dispersion.frequent_types, 4);
    assert_near(
        dispersion.median_random_dp.unwrap(),
        median_f64(&mut all).unwrap(),
    );

    let one = corpus_for(&[("1.txt", &first)]);
    assert_eq!(one.overview().dispersion.median_dp, None);
    assert_eq!(one.overview().dispersion.median_random_dp, None);
}

#[test]
fn query_reference_matches_every_placement() {
    let mut reference = RandomDispersion::new([5, 3, 2, 0].into_iter());
    for count in 1..=4 {
        assert_near(
            reference.mean(count).unwrap(),
            every_placement(count as u32, &[5, 3, 2, 0]).1,
        );
    }
    assert_eq!(reference.mean(0), None);
    assert_eq!(RandomDispersion::new([0].into_iter()).mean(1), None);
    assert_eq!(RandomDispersion::new([12].into_iter()).mean(9), Some(0.0));
}

#[test]
fn equal_exposure_random_mean_matches_high_precision_oracle() {
    // 80-digit log-gamma evaluation of binomial(f,f/2)/2^(f+1).
    for (frequency, reference) in [
        (1_000, 0.012_612_509_089_180_4),
        (1_000_000, 0.000_398_942_180_665_875),
        (100_000_000, 0.000_039_894_227_940_407_7),
        (1_000_000_000, 0.000_012_615_662_606_946_885),
    ] {
        let actual = references(frequency, &[frequency * 2, frequency * 2]).1;
        assert!(
            (actual - reference).abs() < 3e-11,
            "{frequency}: {actual} vs {reference}"
        );
    }
}

#[test]
#[ignore = "explicit performance measurement"]
fn distinct_lengths_random_reference_timing() {
    use std::hint::black_box;
    use std::time::Instant;
    let sizes = (1..=4096u64).map(|n| 200 + n).collect::<Vec<_>>();
    let start = Instant::now();
    let mut reference = RandomDispersion::new(sizes.iter().copied());
    let build = start.elapsed();
    let start = Instant::now();
    let expected = (10..110)
        .map(|f| black_box(reference.mean(f)))
        .collect::<Vec<_>>();
    let first = start.elapsed();
    let start = Instant::now();
    let actual = (10..110)
        .map(|f| black_box(reference.mean(f)))
        .collect::<Vec<_>>();
    let repeat = start.elapsed();
    assert_eq!(expected, actual);
    let start = Instant::now();
    let rebuilt = (10..110)
        .map(|f| black_box(RandomDispersion::new(sizes.iter().copied()).mean(f)))
        .collect::<Vec<_>>();
    assert_eq!(expected, rebuilt);
    eprintln!(
        "4096 distinct lengths, 100 frequencies: histogram {:?}; cold {:?}; repeat {:?}; rebuild {:?}",
        build,
        first,
        repeat,
        start.elapsed()
    );
}
