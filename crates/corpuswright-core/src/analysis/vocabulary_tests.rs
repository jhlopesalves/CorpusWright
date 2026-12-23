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
