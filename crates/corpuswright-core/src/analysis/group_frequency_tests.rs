use super::*;
use crate::analysis::frequency::{FrequencyNoticeKind, FrequencyPage, query_frequency_list};
use crate::analysis::test_support::*;
use crate::annotation::UniversalPos;

fn query(tokens: &[&str]) -> GroupFrequencyQuery {
    GroupFrequencyQuery {
        tokens: tokens.iter().map(|token| token.to_string()).collect(),
        token_class: FrequencyTokenClass::All,
        group_by: FrequencyGroupMode::Surface,
        case_fold: false,
        language: None,
        pos_filter: None,
    }
}

fn counts(corpus: &AnalysisCorpus, query: &GroupFrequencyQuery) -> Vec<Vec<u64>> {
    query_group_frequencies(corpus, query)
        .unwrap()
        .rows
        .into_iter()
        .map(|row| row.counts)
        .collect()
}

/// The groups are `spoken` and `written`, with four tokens each, and the unnamed group.
fn grouped_corpus() -> AnalysisCorpus {
    corpus_for(&[
        ("/c/spoken/a.txt", "run running Run"),
        ("/c/spoken/b.txt", "decision"),
        ("/c/written/c.txt", "runs run cats 1984"),
        ("/c/loose.txt", "cat a"),
    ])
}

/// Asks for every term that the list shows with the same options, and checks the counts and the
/// notices against it.
fn assert_adds_up_to_the_list(corpus: &AnalysisCorpus, options: &GroupFrequencyQuery) {
    let list: FrequencyPage = query_frequency_list(
        corpus,
        &FrequencyQuery {
            token_class: options.token_class,
            group_by: options.group_by,
            case_fold: options.case_fold,
            language: options.language.clone(),
            pos_filter: options.pos_filter.clone(),
            ..base_frequency_query()
        },
    );
    assert!(!list.items.is_empty() && list.items.len() == list.total_terms);
    let result = query_group_frequencies(
        corpus,
        &GroupFrequencyQuery {
            tokens: list.items.iter().map(|item| item.token.clone()).collect(),
            ..options.clone()
        },
    )
    .unwrap();
    assert_eq!(
        result
            .rows
            .iter()
            .map(|row| (row.token.as_str(), row.counts.iter().sum::<u64>()))
            .collect::<Vec<_>>(),
        frequency_tokens(&list),
        "{options:?}"
    );
    assert_eq!(result.notices, list.notices);
}

#[test]
fn counts_follow_the_order_of_the_groups_and_the_grouping_of_the_list() {
    let corpus = grouped_corpus();
    assert_eq!(
        query_document_groups(&corpus)
            .iter()
            .map(|group| (group.name.as_deref(), group.token_count))
            .collect::<Vec<_>>(),
        [(Some("spoken"), 4), (Some("written"), 4), (None, 2)]
    );

    let surfaces = query(&["run", "Run", "cat", "absent"]);
    assert_eq!(
        counts(&corpus, &surfaces),
        [[1, 1, 0], [1, 0, 0], [0, 0, 1], [0, 0, 0]]
    );
    let folded = GroupFrequencyQuery {
        case_fold: true,
        ..surfaces.clone()
    };
    assert_eq!(
        counts(&corpus, &folded),
        [[2, 1, 0], [0, 0, 0], [0, 0, 1], [0, 0, 0]]
    );
    // `run`, `running` and `Run` are spoken, `runs` and `run` written.
    let stems = GroupFrequencyQuery {
        group_by: FrequencyGroupMode::Stem,
        language: Some("en".to_string()),
        ..query(&["run", "cat"])
    };
    assert_eq!(counts(&corpus, &stems), [[3, 2, 0], [0, 1, 1]]);
}

#[test]
fn a_stem_is_not_stemmed_again() {
    // The stem of `decision` is `decis`, whose own stem would be `deci`.
    let stems = GroupFrequencyQuery {
        group_by: FrequencyGroupMode::Stem,
        language: Some("en".to_string()),
        ..query(&["decis", "deci"])
    };
    assert_eq!(counts(&grouped_corpus(), &stems), [[1, 0, 0], [0, 0, 0]]);
}

#[test]
fn rows_keep_the_order_and_the_repetitions_of_the_request() {
    let result =
        query_group_frequencies(&grouped_corpus(), &query(&["run", "cats", "run"])).unwrap();
    assert_eq!(
        result
            .rows
            .iter()
            .map(|row| (row.token.as_str(), row.counts.as_slice()))
            .collect::<Vec<_>>(),
        [
            ("run", [1, 1, 0].as_slice()),
            ("cats", &[0, 1, 0]),
            ("run", &[1, 1, 0]),
        ]
    );
}

#[test]
fn counts_add_up_to_the_frequency_list() {
    let mut corpus = grouped_corpus();
    let check_all = |corpus: &AnalysisCorpus| {
        for group_by in [
            FrequencyGroupMode::Surface,
            FrequencyGroupMode::Stem,
            FrequencyGroupMode::Lemma,
        ] {
            for token_class in [
                FrequencyTokenClass::Alphabetic,
                FrequencyTokenClass::IncludeSingles,
                FrequencyTokenClass::IncludeNumerals,
                FrequencyTokenClass::All,
            ] {
                for (case_fold, language, pos_filter) in [
                    (false, None, None),
                    (true, Some("en"), None),
                    (false, Some("en"), Some("NOUN")),
                ] {
                    assert_adds_up_to_the_list(
                        corpus,
                        &GroupFrequencyQuery {
                            token_class,
                            group_by,
                            case_fold,
                            language: language.map(str::to_string),
                            pos_filter: pos_filter.map(str::to_string),
                            ..query(&[])
                        },
                    );
                }
            }
        }
    };
    // Without annotation, lemma grouping and the POS filter fall back with a notice.
    check_all(&corpus);

    use UniversalPos::{Det, Noun, Num, Verb};
    for (path, entries) in [
        (
            "/c/spoken/a.txt",
            vec![
                ("run", "run", Noun, 1),
                ("running", "run", Verb, 1),
                ("Run", "run", Verb, 1),
            ],
        ),
        ("/c/spoken/b.txt", vec![("decision", "decision", Noun, 1)]),
        (
            "/c/written/c.txt",
            vec![
                ("runs", "run", Noun, 1),
                ("run", "run", Verb, 1),
                ("cats", "cat", Noun, 1),
                ("1984", "1984", Num, 1),
            ],
        ),
        (
            "/c/loose.txt",
            vec![("cat", "cat", Noun, 1), ("a", "a", Det, 1)],
        ),
    ] {
        let id = corpus
            .documents
            .iter()
            .position(|document| document.summary.source_path == path)
            .unwrap();
        add_document_annotations(&mut corpus, id, &entries);
    }
    check_all(&corpus);

    let lemmas = GroupFrequencyQuery {
        group_by: FrequencyGroupMode::Lemma,
        ..query(&["run"])
    };
    assert_eq!(counts(&corpus, &lemmas), [[3, 2, 0]]);
    let nouns = GroupFrequencyQuery {
        pos_filter: Some("NOUN".to_string()),
        ..lemmas
    };
    assert_eq!(counts(&corpus, &nouns), [[1, 1, 0]]);
}

#[test]
fn the_token_class_decides_which_surfaces_a_lemma_counts() {
    let mut corpus = corpus_for(&[("/c/one/a.txt", "a an"), ("/c/two/b.txt", "an")]);
    for (path, entries) in [
        (
            "/c/one/a.txt",
            vec![
                ("a", "a", UniversalPos::Det, 1),
                ("an", "a", UniversalPos::Det, 1),
            ],
        ),
        ("/c/two/b.txt", vec![("an", "a", UniversalPos::Det, 1)]),
    ] {
        let id = corpus
            .documents
            .iter()
            .position(|document| document.summary.source_path == path)
            .unwrap();
        add_document_annotations(&mut corpus, id, &entries);
    }
    let all = GroupFrequencyQuery {
        group_by: FrequencyGroupMode::Lemma,
        ..query(&["a"])
    };
    let alphabetic = GroupFrequencyQuery {
        token_class: FrequencyTokenClass::Alphabetic,
        ..all.clone()
    };
    assert_eq!(counts(&corpus, &all), [[2, 1]]);
    assert_eq!(counts(&corpus, &alphabetic), [[1, 1]]);
}

#[test]
fn unavailable_annotation_is_reported_as_in_the_list() {
    let result = query_group_frequencies(
        &grouped_corpus(),
        &GroupFrequencyQuery {
            group_by: FrequencyGroupMode::Lemma,
            pos_filter: Some("NOUN".to_string()),
            ..query(&["run"])
        },
    )
    .unwrap();
    assert_eq!(result.rows[0].counts, [1, 1, 0]);
    assert_eq!(
        result
            .notices
            .iter()
            .map(|notice| notice.kind)
            .collect::<Vec<_>>(),
        [
            FrequencyNoticeKind::AnnotationUnavailable,
            FrequencyNoticeKind::PosFilterUnavailable,
        ]
    );
}

#[test]
fn a_corpus_without_groups_has_no_counts() {
    for texts in [
        [].as_slice(),
        &[("/c/a.txt", "run")],
        &[("/c/a.txt", "run"), ("/c/b.txt", "run")],
    ] {
        assert_eq!(
            counts(&corpus_for(texts), &query(&["run"])),
            [Vec::<u64>::new()]
        );
    }
}

#[test]
fn a_request_holds_at_most_500_types() {
    let corpus = grouped_corpus();
    let full = query(&["run"; 500]);
    assert_eq!(counts(&corpus, &full), vec![vec![1, 1, 0]; 500]);
    assert_eq!(
        query_group_frequencies(&corpus, &query(&["run"; 501])),
        Err("Counts by group are limited to 500 types at a time.".to_string())
    );
    assert_eq!(counts(&corpus, &query(&[])), Vec::<Vec<u64>>::new());
}

#[test]
fn lemmas_and_parts_of_speech_are_counted_by_group() {
    use crate::analysis::frequency::{
        AnnotatedFrequencyMode, LexFrequencyRow, query_annotated_frequency,
    };
    use UniversalPos::{Noun, Verb};
    let mut corpus = grouped_corpus();
    for (path, entries) in [
        (
            "/c/spoken/a.txt",
            vec![
                ("run", "run", Noun, 1),
                ("running", "run", Verb, 1),
                ("Run", "run", Verb, 1),
            ],
        ),
        ("/c/spoken/b.txt", Vec::new()),
        (
            "/c/written/c.txt",
            vec![("runs", "run", Verb, 1), ("cats", "cat", Noun, 1)],
        ),
        ("/c/loose.txt", vec![("cat", "cat", Noun, 1)]),
    ] {
        let id = corpus
            .documents
            .iter()
            .position(|document| document.summary.source_path == path)
            .unwrap();
        add_document_annotations(&mut corpus, id, &entries);
    }
    let list = |mode| {
        query_annotated_frequency(
            &corpus,
            &annotated_frequency_query(mode),
            ready_annotation_cache(),
        )
    };
    let lemmas = list(AnnotatedFrequencyMode::LemmaPos)
        .lex_rows
        .into_iter()
        .map(|item| {
            let LexFrequencyRow { lemma, upos, .. } = item;
            (AnnotatedTermSelector::LemmaPos { lemma, upos }, item.raw)
        });
    let parts = list(AnnotatedFrequencyMode::Pos)
        .pos_rows
        .into_iter()
        .map(|item| (AnnotatedTermSelector::Pos { upos: item.upos }, item.raw));
    let (rows, frequencies): (Vec<_>, Vec<_>) = lemmas.chain(parts).unzip();
    let result =
        query_annotated_group_frequencies(&corpus, &AnnotatedGroupFrequencyQuery { rows }).unwrap();
    // `run` as a verb, `cat` and `run` as nouns, then the two parts of speech.
    assert_eq!(
        result.counts,
        [[2, 1, 0], [0, 1, 1], [1, 0, 0], [1, 1, 1], [2, 1, 0]]
    );
    assert_eq!(
        result
            .counts
            .iter()
            .map(|row| row.iter().sum::<u64>())
            .collect::<Vec<_>>(),
        frequencies
    );
}
