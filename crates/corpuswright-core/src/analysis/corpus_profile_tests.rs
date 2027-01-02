use super::*;
use crate::analysis::test_support::*;

fn listed(list: &ProfileTypeList) -> Vec<(&str, u64)> {
    list.items
        .iter()
        .map(|item| (item.token.as_str(), item.frequency))
        .collect()
}

fn spectrum(profile: &CorpusProfile) -> Vec<(u64, usize)> {
    profile
        .frequency_spectrum
        .iter()
        .map(|point| (point.frequency, point.type_count))
        .collect()
}

#[test]
fn empty_corpus_has_an_empty_profile() {
    let profile = query_corpus_profile(&corpus_for(&[]));

    assert!(profile.document_lengths.is_empty());
    assert!(profile.frequency_spectrum.is_empty());
    assert!(profile.coverage_curve.is_empty());
    assert_eq!(profile.dispersion_bands.len(), 6);
    for band in &profile.dispersion_bands {
        assert_eq!(band.type_count, 0);
        assert_eq!(band.percentiles, None);
    }
    for list in [
        &profile.numeric_only_types,
        &profile.single_character_types,
        &profile.frequent_concentrated_types,
        &profile.widespread_types,
    ] {
        assert_eq!(list.total_count, 0);
        assert!(list.items.is_empty());
    }
}

#[test]
fn one_document_profile_orders_tied_types_by_token() {
    let profile = query_corpus_profile(&corpus_for(&[("a.txt", "b B a c a 7")]));

    assert_eq!(profile.document_lengths, [6]);
    assert_eq!(spectrum(&profile), [(1, 2), (2, 2)]);
    assert_eq!(
        profile
            .coverage_curve
            .iter()
            .map(|point| (point.rank, point.token.as_str(), point.frequency))
            .collect::<Vec<_>>(),
        [(1, "a", 2), (2, "b", 2), (3, "7", 1), (4, "c", 1)]
    );
    for (point, expected) in
        profile
            .coverage_curve
            .iter()
            .zip([2.0 / 6.0, 4.0 / 6.0, 5.0 / 6.0, 1.0])
    {
        assert_close(point.cumulative_share, expected);
    }
    assert_eq!(listed(&profile.numeric_only_types), [("7", 1)]);
    assert_eq!(
        listed(&profile.single_character_types),
        [("a", 2), ("b", 2), ("c", 1)]
    );
    // One document is all of the documents, and nothing can be unevenly spread in it.
    assert_eq!(profile.widespread_types.total_count, 4);
    assert!(
        profile
            .widespread_types
            .items
            .iter()
            .all(|item| item.document_frequency == 1 && item.dispersion == 0.0)
    );
}

#[test]
fn dispersion_bands_interpolate_percentiles_and_leave_empty_bands_without_them() {
    // Each document has 20 of the 40 tokens. DP: x is only in a.txt, 0.5; y is even, 0;
    // z has 5 and 15 of 20, so 0.5 * (0.25 + 0.25) = 0.25.
    let first = format!("{}{}{}", "x ".repeat(10), "y ".repeat(5), "z ".repeat(5));
    let second = format!("{}{}", "y ".repeat(5), "z ".repeat(15));
    let profile = query_corpus_profile(&corpus_for(&[("a.txt", &first), ("b.txt", &second)]));

    assert_eq!(
        profile
            .dispersion_bands
            .iter()
            .map(|band| (
                band.minimum_frequency,
                band.maximum_frequency,
                band.type_count
            ))
            .collect::<Vec<_>>(),
        [
            (10, Some(29), 3),
            (30, Some(99), 0),
            (100, Some(299), 0),
            (300, Some(999), 0),
            (1_000, Some(2_999), 0),
            (3_000, None, 0),
        ]
    );
    // Over 0, 0.25 and 0.5 the percentiles sit at positions 0.1, 0.5, 1, 1.5 and 1.9.
    let percentiles = profile.dispersion_bands[0].percentiles.unwrap();
    assert_close(percentiles.p5, 0.025);
    assert_close(percentiles.p25, 0.125);
    assert_close(percentiles.p50, 0.25);
    assert_close(percentiles.p75, 0.375);
    assert_close(percentiles.p95, 0.475);
    assert!(
        profile.dispersion_bands[1..]
            .iter()
            .all(|band| band.percentiles.is_none())
    );
}

#[test]
fn band_edges_belong_to_the_band_that_they_open() {
    let text = [("low", 9), ("ten", 10), ("top", 29), ("next", 30)]
        .map(|(token, count)| format!("{token} ").repeat(count))
        .concat();
    let profile = query_corpus_profile(&corpus_for(&[("a.txt", &text)]));

    assert_eq!(profile.dispersion_bands[0].type_count, 2);
    assert_eq!(profile.dispersion_bands[1].type_count, 1);
}

#[test]
fn concentrated_types_start_with_the_highest_dispersion() {
    // Shares of the 4,999 tokens: 1,000, 1,000, 2,000 and 999. A type confined to one document
    // has DP 1 - share, so the smaller the document, the higher the DP.
    let texts = [
        ("solo", 1_000),
        ("other", 1_000),
        ("rest", 2_000),
        ("near", 999),
    ]
    .map(|(token, count)| format!("{token} ").repeat(count));
    let corpus = corpus_for(&[
        ("a.txt", &texts[0]),
        ("b.txt", &texts[1]),
        ("c.txt", &texts[2]),
        ("d.txt", &texts[3]),
    ]);
    let list = query_corpus_profile(&corpus).frequent_concentrated_types;

    assert_eq!(list.total_count, 3);
    assert_eq!(
        listed(&list),
        [("other", 1_000), ("solo", 1_000), ("rest", 2_000)]
    );
    assert_close(list.items[0].dispersion, 1.0 - 1_000.0 / 4_999.0);
    assert_close(list.items[2].dispersion, 1.0 - 2_000.0 / 4_999.0);
}

#[test]
fn widespread_types_need_nine_tenths_of_the_documents() {
    let names = (0..10)
        .map(|index| format!("{index}.txt"))
        .collect::<Vec<_>>();
    let texts = (0..10)
        .map(|index| match index {
            0 => "filler",
            1 => "nine",
            _ => "nine eight",
        })
        .collect::<Vec<_>>();
    let documents = names
        .iter()
        .map(String::as_str)
        .zip(texts)
        .collect::<Vec<_>>();
    let list = query_corpus_profile(&corpus_for(&documents)).widespread_types;

    assert_eq!(list.total_count, 1);
    assert_eq!(listed(&list), [("nine", 9)]);
    assert_eq!(list.items[0].document_frequency, 9);
}

#[test]
fn lists_keep_the_full_count_when_they_stop() {
    let text = (100..120)
        .map(|number| format!("{number} "))
        .collect::<String>();
    let list = query_corpus_profile(&corpus_for(&[("a.txt", &text)])).numeric_only_types;

    assert_eq!(list.total_count, 20);
    assert_eq!(list.items.len(), 18);
    assert_eq!(list.items[0].token, "100");
    assert_eq!(list.items[17].token, "117");
}

#[test]
fn spectrum_keeps_every_frequency_and_totals_agree_with_the_overview() {
    // Type wN occurs N times: 210 frequencies, more than the 200 points of the overview.
    let first = (1..=210)
        .map(|count| format!("w{count} ").repeat(count))
        .collect::<String>();
    let corpus = corpus_for(&[("a.txt", &first), ("b.txt", "W1 W2 extra")]);
    let overview = corpus.overview();
    let profile = query_corpus_profile(&corpus);

    // Case folding adds one occurrence to w1 and to w2, so frequency 2 has w1 alone,
    // frequency 3 has w2 and w3, and "extra" is the only type that occurs once.
    assert_eq!(overview.lexical_spectrum.frequency_spectrum.len(), 200);
    assert_eq!(profile.frequency_spectrum.len(), 210);
    assert_eq!(spectrum(&profile)[..4], [(1, 1), (2, 1), (3, 2), (4, 1)]);

    assert_eq!(
        profile.document_lengths.iter().sum::<u64>(),
        overview.total_tokens
    );
    assert_eq!(
        profile
            .frequency_spectrum
            .iter()
            .map(|point| point.type_count)
            .sum::<usize>(),
        overview.total_types
    );
    assert_eq!(
        profile
            .frequency_spectrum
            .iter()
            .map(|point| point.frequency * point.type_count as u64)
            .sum::<u64>(),
        overview.total_tokens
    );
    let last = profile.coverage_curve.last().unwrap();
    assert_eq!(last.rank, overview.total_types);
    assert_eq!(last.cumulative_share, 1.0);
}

#[test]
fn curve_ranks_are_consecutive_then_logarithmic_and_end_on_the_last_type() {
    assert!(curve_ranks(0).is_empty());
    assert_eq!(curve_ranks(1), [1]);
    assert_eq!(curve_ranks(60), (1..=60).collect::<Vec<_>>());
    assert_eq!(curve_ranks(61), (1..=61).collect::<Vec<_>>());

    for type_count in [100, 401, 11_083, 56_956, 500_000, 5_000_000] {
        let ranks = curve_ranks(type_count);
        assert!(ranks.len() <= 400, "{type_count}: {}", ranks.len());
        assert_eq!(ranks[..60], (1..=60).collect::<Vec<_>>());
        assert_eq!(ranks.last(), Some(&type_count));
        assert!(ranks.windows(2).all(|pair| pair[0] < pair[1]));
        // Beyond rank 5,000 rounding moves a logarithmic step by less than 0.0002.
        let step = (type_count as f64 / 60.0).ln() / 340.0;
        for pair in ranks.windows(2).filter(|pair| pair[0] >= 5_000) {
            let observed = (pair[1] as f64 / pair[0] as f64).ln();
            assert!((observed - step).abs() < 0.0003, "{type_count}: {observed}");
        }
    }
}

#[test]
fn concentrated_types_rank_excess_not_absolute_dp() {
    let first = format!(
        "{}{}{}{}",
        "higher ".repeat(520),
        "lower ".repeat(5170),
        "even ".repeat(500),
        "fill ".repeat(810)
    );
    let second = format!(
        "{}{}{}{}",
        "higher ".repeat(480),
        "lower ".repeat(4830),
        "even ".repeat(500),
        "fill ".repeat(1190)
    );
    let corpus = corpus_for(&[("first.txt", &first), ("second.txt", &second)]);
    let list = query_corpus_profile(&corpus).frequent_concentrated_types;
    let higher = list
        .items
        .iter()
        .position(|row| row.token == "higher")
        .unwrap();
    let lower = list
        .items
        .iter()
        .position(|row| row.token == "lower")
        .unwrap();
    assert!(lower < higher);
    assert!(list.items[lower].dispersion < list.items[higher].dispersion);
    assert!(
        list.items[lower].dispersion - list.items[lower].random_dp.unwrap()
            > list.items[higher].dispersion - list.items[higher].random_dp.unwrap()
    );
    assert!(!list.items.iter().any(|row| row.token == "even"));
}
