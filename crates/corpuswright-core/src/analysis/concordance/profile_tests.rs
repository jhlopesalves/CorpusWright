use super::*;
use crate::analysis::concordance::{ConcordanceDocument, ConcordanceSearchContext};
use crate::analysis::frequency::{
    FrequencyQuery, FrequencySortKey, SortDirection, query_frequency_list,
};
use crate::analysis::test_support::*;

type Text<'text> = (&'text str, &'text str);

fn index_of(corpus: &AnalysisCorpus, texts: &[Text]) -> ConcordanceIndex {
    let documents = corpus
        .documents
        .iter()
        .map(|document| {
            let path = document.summary.source_path.as_str();
            let (_, text) = texts.iter().find(|(name, _)| *name == path).unwrap();
            concordance_document(document.summary.id, path, text)
        })
        .collect::<Vec<ConcordanceDocument>>();
    let mut context = ConcordanceSearchContext::default();
    context
        .index_for(&documents, &TokenizationConfig::default())
        .unwrap()
        .0
}

fn query(text: &str) -> ConcordanceProfileQuery {
    ConcordanceProfileQuery {
        selection: AnalysisDocumentSelection::default(),
        query: text.to_string(),
        case_sensitive: false,
        intervals: 8,
    }
}

fn profile(
    corpus: &AnalysisCorpus,
    texts: &[Text],
    query: &ConcordanceProfileQuery,
) -> ConcordanceProfile {
    let profile = query_concordance_profile(
        corpus,
        &index_of(corpus, texts),
        query,
        &TokenizationConfig::default(),
        &CancellationToken::new(),
        |_| {},
    )
    .unwrap();
    assert_adds_up(corpus, &profile);
    profile
}

/// The groups, the intervals and the texts each add up to the occurrences.
fn assert_adds_up(corpus: &AnalysisCorpus, profile: &ConcordanceProfile) {
    let total = profile.total_hits as u64;
    let groups = &profile.groups;
    assert_eq!(
        groups.iter().map(|group| group.occurrences).sum::<u64>(),
        total
    );
    for group in groups {
        if !group.intervals.is_empty() {
            assert_eq!(group.intervals.iter().sum::<u64>(), group.occurrences);
        }
        assert!(group.documents_with_hits <= group.selected_documents);
    }
    assert_eq!(profile.document_counts.iter().sum::<u64>(), total);
    assert_eq!(profile.document_counts.len(), profile.document_ids.len());
    assert!(profile.document_counts.iter().all(|count| *count > 0));
    assert!(profile.document_ids.is_sorted());
    let expected_groups = query_document_groups(corpus);
    assert_eq!(groups.len(), expected_groups.len().max(1));
    for (group, expected) in groups.iter().zip(&expected_groups) {
        let texts = profile
            .document_ids
            .iter()
            .zip(&profile.document_counts)
            .filter(|(id, _)| expected.document_ids.contains(id))
            .map(|(_, count)| *count)
            .collect::<Vec<_>>();
        assert_eq!(texts.len(), group.documents_with_hits);
        assert_eq!(texts.iter().sum::<u64>(), group.occurrences);
    }
}

fn id_of(corpus: &AnalysisCorpus, path: &str) -> usize {
    corpus
        .documents
        .iter()
        .find(|document| document.summary.source_path == path)
        .unwrap()
        .summary
        .id
}

fn neighbours(items: &[ConcordanceNeighbour]) -> Vec<(&str, u64)> {
    items
        .iter()
        .map(|item| (item.token.as_str(), item.count))
        .collect()
}

/// `spoken` has eight tokens, `written` six, and one written text has none.
const GROUPED: [Text; 5] = [
    ("/c/spoken/a.txt", "the cat saw the dog"),
    ("/c/spoken/b.txt", "The end the"),
    ("/c/written/c.txt", "a cat and a dog"),
    ("/c/written/d.txt", "..."),
    ("/c/written/e.txt", "the"),
];

#[test]
fn counts_follow_the_groups_the_intervals_and_the_texts() {
    let corpus = corpus_for(&GROUPED);
    let result = profile(
        &corpus,
        &GROUPED,
        &ConcordanceProfileQuery {
            intervals: 14,
            ..query("the")
        },
    );

    assert_eq!(result.total_hits, 5);
    // One interval for each token shows where each occurrence stands.
    assert_eq!(
        result.groups,
        [
            ConcordanceGroupProfile {
                occurrences: 4,
                selected_documents: 2,
                documents_with_hits: 2,
                selected_tokens: 8,
                intervals: vec![1, 0, 0, 1, 0, 1, 0, 1],
            },
            ConcordanceGroupProfile {
                occurrences: 1,
                selected_documents: 3,
                documents_with_hits: 1,
                selected_tokens: 6,
                intervals: vec![0, 0, 0, 0, 0, 1],
            },
        ]
    );
    let ids =
        ["/c/spoken/a.txt", "/c/spoken/b.txt", "/c/written/e.txt"].map(|path| id_of(&corpus, path));
    assert_eq!(result.document_ids, ids);
    assert_eq!(result.document_counts, [2, 2, 1]);
    assert_eq!(neighbours(&result.left), [("end", 1), ("saw", 1)]);
    // `cat` and `dog` occur twice in the corpus and `end` once.
    assert_eq!(
        neighbours(&result.right),
        [("cat", 1), ("dog", 1), ("end", 1)]
    );
}

#[test]
fn a_selection_changes_the_counts_and_not_the_intervals() {
    let corpus = corpus_for(&GROUPED);
    let selection = AnalysisDocumentSelection {
        all_documents: false,
        ids: vec![
            id_of(&corpus, "/c/spoken/b.txt"),
            id_of(&corpus, "/c/written/c.txt"),
        ],
        excluded_ids: Vec::new(),
    };
    let result = profile(
        &corpus,
        &GROUPED,
        &ConcordanceProfileQuery {
            selection,
            intervals: 14,
            ..query("the")
        },
    );

    assert_eq!(result.total_hits, 2);
    assert_eq!(result.groups[0].intervals, [0, 0, 0, 0, 0, 1, 0, 1]);
    assert_eq!(
        result
            .groups
            .iter()
            .map(|group| (group.selected_documents, group.selected_tokens))
            .collect::<Vec<_>>(),
        [(1, 3), (1, 5)]
    );
    assert_eq!(result.groups[1].documents_with_hits, 0);
}

#[test]
fn a_corpus_without_groups_is_one_group() {
    let texts = [
        ("/c/a.txt", "one two one"),
        ("/c/b.txt", "..."),
        ("/c/c.txt", "two one"),
    ];
    let corpus = corpus_for(&texts);
    let result = profile(&corpus, &texts, &query("one"));

    assert_eq!(result.groups.len(), 1);
    assert_eq!(result.groups[0].selected_tokens, 5);
    assert_eq!(result.groups[0].selected_documents, 3);
    assert_eq!(result.groups[0].documents_with_hits, 2);
    assert_eq!(result.groups[0].intervals.len(), 8);
}

#[test]
fn queries_of_three_words_overlapping_occurrences_and_no_occurrences_add_up() {
    let texts = [
        ("/c/one/a.txt", "na na na na the end of the road"),
        ("/c/two/b.txt", "end of the end of the"),
        ("/c/two/c.txt", "..."),
    ];
    let corpus = corpus_for(&texts);
    let three = profile(&corpus, &texts, &query("end of the"));
    assert_eq!(three.total_hits, 3);
    assert_eq!(neighbours(&three.left), [("the", 2)]);
    assert_eq!(neighbours(&three.right), [("end", 1), ("road", 1)]);

    let overlapping = profile(&corpus, &texts, &query("na na"));
    assert_eq!(overlapping.total_hits, 3);
    assert_eq!(overlapping.document_ids, [id_of(&corpus, "/c/one/a.txt")]);
    assert_eq!(neighbours(&overlapping.left), [("na", 2)]);
    assert_eq!(neighbours(&overlapping.right), [("na", 2), ("the", 1)]);

    let none = profile(&corpus, &texts, &query("absent"));
    assert_eq!(none.total_hits, 0);
    assert!(none.left.is_empty() && none.right.is_empty() && none.document_ids.is_empty());
}

#[test]
fn case_separates_the_occurrences_and_the_neighbours_when_asked() {
    let texts = [("/c/a.txt", "Go now go Now go now")];
    let corpus = corpus_for(&texts);
    assert_eq!(
        neighbours(&profile(&corpus, &texts, &query("go")).right),
        [("now", 3)]
    );
    let with_case = profile(
        &corpus,
        &texts,
        &ConcordanceProfileQuery {
            case_sensitive: true,
            ..query("go")
        },
    );
    assert_eq!(with_case.total_hits, 2);
    assert_eq!(neighbours(&with_case.right), [("now", 1), ("Now", 1)]);
}

#[test]
fn twenty_neighbours_are_returned_and_ties_follow_the_frequency_list() {
    // Every letter follows `x` once, and the later letters recur elsewhere.
    let letters = ('a'..='w')
        .map(|letter| letter.to_string())
        .collect::<Vec<_>>();
    let mut text = letters
        .iter()
        .map(|letter| format!("x {letter}"))
        .collect::<Vec<_>>()
        .join(" ");
    text.push_str(" w w w v v u");
    let texts = [("/c/a.txt", text.as_str())];
    let corpus = corpus_for(&texts);
    let result = profile(&corpus, &texts, &query("x"));

    let list = query_frequency_list(
        &corpus,
        &FrequencyQuery {
            case_fold: true,
            sort_key: FrequencySortKey::Frequency,
            sort_direction: SortDirection::Desc,
            ..base_frequency_query()
        },
    );
    let expected = frequency_tokens(&list)
        .into_iter()
        .filter(|(token, _)| *token != "x")
        .map(|(token, _)| (token, 1))
        .take(20)
        .collect::<Vec<_>>();
    assert_eq!(expected.len(), 20);
    assert_eq!(expected[..3], [("w", 1), ("v", 1), ("u", 1)]);
    assert_eq!(neighbours(&result.right), expected);
}

#[test]
fn random_texts_give_the_counts_of_a_plain_reading() {
    let mut state = 77_u64;
    let mut below = |bound: u64| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) % bound
    };
    for _ in 0..40 {
        let owned = (0..9)
            .map(|index| {
                let words = (0..=below(30))
                    .map(|_| ["a", "b", "c"][below(3) as usize])
                    .collect::<Vec<_>>();
                (format!("/c/{}/{index}.txt", below(3)), words.join(" "))
            })
            .collect::<Vec<_>>();
        let texts = owned
            .iter()
            .map(|(path, text)| (path.as_str(), text.as_str()))
            .collect::<Vec<_>>();
        let corpus = corpus_for(&texts);
        for node in ["a", "a b", "a a"] {
            let result = profile(
                &corpus,
                &texts,
                &ConcordanceProfileQuery {
                    intervals: 1 + below(40) as usize,
                    ..query(node)
                },
            );
            let node = node.split(' ').collect::<Vec<_>>();
            let expected = texts
                .iter()
                .map(|(path, text)| {
                    let words = text.split(' ').collect::<Vec<_>>();
                    let count = words
                        .windows(node.len())
                        .filter(|part| *part == node)
                        .count();
                    (id_of(&corpus, path), count as u64)
                })
                .filter(|(_, count)| *count > 0)
                .collect::<std::collections::BTreeMap<_, _>>();
            let counts = result.document_ids.into_iter().zip(result.document_counts);
            assert_eq!(
                counts.collect::<std::collections::BTreeMap<_, _>>(),
                expected
            );
        }
    }
}

#[test]
fn intervals_are_shared_by_the_size_of_the_groups() {
    assert_eq!(share_intervals(&[600, 300, 100], 100), [59, 30, 11]);
    assert_eq!(share_intervals(&[1_000_000, 1, 0], 10), [9, 1, 0]);
    assert_eq!(share_intervals(&[5, 5, 5], 2), [1, 1, 1]);
    assert_eq!(share_intervals(&[0, 0], 10), [0, 0]);
    for (groups, intervals) in [([7, 11, 13], 4_000), ([1, 1, 999], 37), ([5, 5, 5], 100)] {
        assert_eq!(
            share_intervals(&groups, intervals).iter().sum::<usize>(),
            intervals
        );
    }
}

#[test]
fn a_cancelled_profile_gives_no_counts() {
    let corpus = corpus_for(&GROUPED);
    let cancellation = CancellationToken::new();
    cancellation.cancel();
    let result = query_concordance_profile(
        &corpus,
        &index_of(&corpus, &GROUPED),
        &query("the"),
        &TokenizationConfig::default(),
        &cancellation,
        |_| {},
    );
    assert_eq!(
        result,
        Err(ConcordanceError::Index(
            crate::analysis::concordance::index::SurfaceIndexError::Cancelled
        ))
    );
}
