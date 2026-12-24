use super::*;
use crate::analysis::test_support::*;
use crate::analysis::*;

#[test]
fn corpus_types_match_the_unselected_frequency_list() {
    // "Café" is written precomposed in one document and decomposed in the other.
    let corpus = corpus_for(&[
        ("a.txt", "The the caf\u{e9} pear 7"),
        ("b.txt", "THE cafe\u{301} pear pear fig fig fig"),
    ]);
    let page = query_frequency_list(
        &corpus,
        &FrequencyQuery {
            case_fold: true,
            sort_key: FrequencySortKey::Frequency,
            sort_direction: SortDirection::Desc,
            ..base_frequency_query()
        },
    );
    let types = ranked_corpus_types(&corpus, 1);

    assert_eq!(
        types
            .iter()
            .map(|corpus_type| (corpus_type.token.as_str(), corpus_type.frequency))
            .collect::<Vec<_>>(),
        [
            ("fig", 3),
            ("pear", 3),
            ("the", 3),
            ("caf\u{e9}", 2),
            ("7", 1)
        ]
    );
    assert_eq!(types.len(), corpus.overview().total_types);
    assert_eq!(types.len(), page.items.len());
    for (corpus_type, item) in types.iter().zip(&page.items) {
        assert_eq!(corpus_type.token, item.token);
        assert_eq!(corpus_type.frequency, item.frequency);
        assert_eq!(corpus_type.document_frequency, item.document_frequency);
        assert_eq!(corpus_type.dispersion, item.dispersion);
    }
}

#[test]
fn vocabulary_map_of_an_empty_corpus_is_empty() {
    let map = query_vocabulary_map(&corpus_for(&[]), 10);

    assert_eq!(map.total_types, 0);
    assert!(!map.truncated);
    assert!(map.tokens.is_empty());
    assert!(map.frequencies.is_empty());
    assert!(map.document_frequencies.is_empty());
    assert!(map.dispersions.is_empty());
    assert!(map.dispersion_references.is_empty());
}

#[test]
fn vocabulary_map_keeps_types_that_reach_the_minimum_frequency() {
    // Each document has 6 of the 12 tokens. DP: "only" and "tail" are in one document, 0.5;
    // "even" has 1 and 3 of 4 occurrences, 0.5 * (0.25 + 0.25) = 0.25.
    let corpus = corpus_for(&[
        ("a.txt", "only only only ONLY even once"),
        ("b.txt", "even even even tail tail tail"),
    ]);
    let map = query_vocabulary_map(&corpus, 3);

    assert_eq!(map.tokens, ["even", "only", "tail"]);
    assert_eq!(map.frequencies, [4, 4, 3]);
    assert_eq!(map.document_frequencies, [2, 1, 1]);
    for (dispersion, expected) in map.dispersions.iter().zip([0.25, 0.5, 0.5]) {
        assert_close(*dispersion, expected);
    }
    assert_eq!(map.total_types, 3);
    assert!(!map.truncated);
    assert_eq!(
        query_vocabulary_map(&corpus, 1).total_types,
        corpus.overview().total_types
    );
    assert_eq!(query_vocabulary_map(&corpus, 5).total_types, 0);
}

#[test]
fn vocabulary_map_reports_the_types_that_it_leaves_out() {
    let corpus = corpus_for(&[("a.txt", "c c c b b a a d")]);
    let types = ranked_corpus_types(&corpus, 1);

    let cut = vocabulary_map(types.clone(), &corpus.dispersion_references, 3);
    assert_eq!(cut.tokens, ["c", "a", "b"]);
    assert_eq!(cut.frequencies.len(), 3);
    assert_eq!(cut.document_frequencies.len(), 3);
    assert_eq!(cut.dispersions.len(), 3);
    assert_eq!(
        cut.dispersion_references
            .iter()
            .map(|reference| reference.frequency)
            .collect::<Vec<_>>(),
        [2, 3]
    );
    assert_eq!(cut.total_types, 4);
    assert!(cut.truncated);

    let complete = vocabulary_map(types, &corpus.dispersion_references, 4);
    assert_eq!(complete.total_types, 4);
    assert!(!complete.truncated);
}
