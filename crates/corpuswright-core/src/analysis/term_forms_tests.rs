use super::*;
use crate::analysis::frequency::{
    AnnotatedFrequencyMode, AnnotatedFrequencyQuery, query_annotated_frequency,
    query_frequency_list,
};
use crate::analysis::test_support::*;

fn row_query(row: FrequencyRowSelector) -> FrequencyRowQuery {
    FrequencyRowQuery {
        selection: AnalysisDocumentSelection::default(),
        row,
        limit: 500,
    }
}

fn stem(token: &str) -> FrequencyRowSelector {
    FrequencyRowSelector::Stem {
        token: token.to_string(),
        token_class: FrequencyTokenClass::Alphabetic,
        language: Some("en".to_string()),
    }
}

fn lemma(lemma: &str, upos: &str) -> FrequencyRowSelector {
    FrequencyRowSelector::Lemma {
        lemma: lemma.to_string(),
        upos: upos.to_string(),
    }
}

fn forms(result: &TermForms) -> Vec<(&str, u64)> {
    result
        .items
        .iter()
        .map(|form| (form.token.as_str(), form.frequency))
        .collect()
}

fn corpus() -> AnalysisCorpus {
    use UniversalPos::{Det, Noun, Verb};
    let mut corpus = corpus_for(&[
        ("/c/a.txt", "run running Run runs the"),
        ("/c/b.txt", "run run the"),
        ("/c/c.txt", "..."),
        ("/c/d.txt", "running the cat"),
    ]);
    for (id, entries) in [
        (
            0,
            vec![
                ("run", "run", Noun, 1),
                ("running", "run", Verb, 1),
                ("Run", "Run", Verb, 1),
                ("runs", "run", Verb, 1),
                ("the", "the", Det, 1),
            ],
        ),
        (1, vec![("run", "run", Verb, 2), ("the", "the", Det, 1)]),
        (2, Vec::new()),
        (
            3,
            vec![
                ("running", "run", Verb, 1),
                ("the", "the", Det, 1),
                ("cat", "cat", Noun, 1),
            ],
        ),
    ] {
        add_document_annotations(&mut corpus, id, &entries);
    }
    corpus
}

fn some_texts() -> AnalysisDocumentSelection {
    AnalysisDocumentSelection {
        all_documents: false,
        ids: vec![1, 2, 3],
        excluded_ids: Vec::new(),
    }
}

#[test]
fn a_stem_shows_its_types_with_the_most_frequent_first() {
    let corpus = corpus();
    let all = query_term_forms(&corpus, &row_query(stem("run"))).unwrap();
    assert_eq!(forms(&all), [("run", 4), ("running", 2), ("runs", 1)]);
    assert_eq!((all.total_forms, all.frequency), (3, 7));

    let first = FrequencyRowQuery {
        limit: 1,
        ..row_query(stem("run"))
    };
    let first = query_term_forms(&corpus, &first).unwrap();
    assert_eq!(forms(&first), [("run", 4)]);
    assert_eq!((first.total_forms, first.frequency), (3, 7));

    let selected = FrequencyRowQuery {
        selection: some_texts(),
        ..row_query(stem("run"))
    };
    let selected = query_term_forms(&corpus, &selected).unwrap();
    assert_eq!(forms(&selected), [("run", 2), ("running", 1)]);
}

#[test]
fn a_lemma_shows_the_types_of_its_part_of_speech_alone() {
    let corpus = corpus();
    let verb = query_term_forms(&corpus, &row_query(lemma("run", "VERB"))).unwrap();
    assert_eq!(forms(&verb), [("run", 2), ("running", 2), ("runs", 1)]);
    let noun = query_term_forms(&corpus, &row_query(lemma("run", "NOUN"))).unwrap();
    assert_eq!(forms(&noun), [("run", 1)]);
    let unknown = query_term_forms(&corpus, &row_query(lemma("run", "THING"))).unwrap();
    assert_eq!((unknown.total_forms, unknown.frequency), (0, 0));
}

#[test]
fn a_type_and_a_part_of_speech_have_no_forms() {
    let corpus = corpus();
    for row in [
        FrequencyRowSelector::Type {
            token: "run".to_string(),
            token_class: FrequencyTokenClass::All,
            case_fold: true,
        },
        FrequencyRowSelector::PartOfSpeech {
            upos: "NOUN".to_string(),
        },
    ] {
        assert!(query_term_forms(&corpus, &row_query(row)).is_err());
    }
}

/// Checks the forms and the texts of each row of a list against its frequency and its number of
/// texts.
fn assert_adds_up(
    corpus: &AnalysisCorpus,
    selection: &AnalysisDocumentSelection,
    row: FrequencyRowSelector,
    frequency: u64,
    documents: usize,
) {
    let query = FrequencyRowQuery {
        selection: selection.clone(),
        ..row_query(row)
    };
    let texts = query_term_top_documents(corpus, &query);
    let counts = texts
        .items
        .iter()
        .map(|item| item.count)
        .collect::<Vec<_>>();
    assert_eq!(counts.iter().sum::<u64>(), frequency, "{query:?}");
    assert_eq!(texts.documents_with_term, documents, "{query:?}");
    assert!(counts.is_sorted_by(|left, right| left >= right));
    if let Ok(forms) = query_term_forms(corpus, &query) {
        assert_eq!(forms.frequency, frequency, "{query:?}");
        let sum = forms.items.iter().map(|form| form.frequency).sum::<u64>();
        assert_eq!(sum, frequency, "{query:?}");
    }
}

#[test]
fn every_row_of_the_four_lists_adds_up() {
    let corpus = corpus();
    for selection in [AnalysisDocumentSelection::default(), some_texts()] {
        for token_class in [
            FrequencyTokenClass::Alphabetic,
            FrequencyTokenClass::IncludeNumerals,
            FrequencyTokenClass::All,
        ] {
            for (group_by, case_fold) in [
                (FrequencyGroupMode::Surface, false),
                (FrequencyGroupMode::Surface, true),
                (FrequencyGroupMode::Stem, true),
            ] {
                let list = query_frequency_list(
                    &corpus,
                    &FrequencyQuery {
                        selection: selection.clone(),
                        token_class,
                        group_by,
                        case_fold,
                        language: Some("en".to_string()),
                        ..base_frequency_query()
                    },
                );
                assert!(!list.items.is_empty());
                for item in list.items {
                    let row = if group_by == FrequencyGroupMode::Stem {
                        FrequencyRowSelector::Stem {
                            token: item.token,
                            token_class,
                            language: Some("en".to_string()),
                        }
                    } else {
                        FrequencyRowSelector::Type {
                            token: item.token,
                            token_class,
                            case_fold,
                        }
                    };
                    assert_adds_up(
                        &corpus,
                        &selection,
                        row,
                        item.frequency,
                        item.document_frequency,
                    );
                }
            }
        }
        let annotated = |mode| {
            query_annotated_frequency(
                &corpus,
                &AnnotatedFrequencyQuery {
                    selection: selection.clone(),
                    ..annotated_frequency_query(mode)
                },
                ready_annotation_cache(),
            )
        };
        let lemmas = annotated(AnnotatedFrequencyMode::LemmaPos).lex_rows;
        let parts = annotated(AnnotatedFrequencyMode::Pos).pos_rows;
        assert!(!lemmas.is_empty() && !parts.is_empty());
        for item in lemmas {
            let row = lemma(&item.lemma, &item.upos);
            assert_adds_up(&corpus, &selection, row, item.raw, item.doc_freq);
        }
        for item in parts {
            let row = FrequencyRowSelector::PartOfSpeech { upos: item.upos };
            assert_adds_up(&corpus, &selection, row, item.raw, item.doc_freq);
        }
    }
}

#[test]
fn texts_with_as_many_occurrences_follow_the_order_of_the_corpus() {
    let texts = query_term_top_documents(
        &corpus(),
        &FrequencyRowQuery {
            limit: 2,
            ..row_query(FrequencyRowSelector::Type {
                token: "the".to_string(),
                token_class: FrequencyTokenClass::Alphabetic,
                case_fold: true,
            })
        },
    );
    assert_eq!(texts.documents_with_term, 3);
    assert_eq!(
        texts
            .items
            .iter()
            .map(|item| (item.document_id, item.count, item.token_count))
            .collect::<Vec<_>>(),
        [(0, 1, 5), (1, 1, 3)]
    );
    assert_close(texts.items[1].rate_per_10k, 10_000.0 / 3.0);
}
