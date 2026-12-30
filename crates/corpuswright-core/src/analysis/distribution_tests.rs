use super::*;
use crate::analysis::frequency::{
    AnnotatedFrequencyMode, AnnotatedFrequencyQuery, query_annotated_frequency,
    query_frequency_list,
};
use crate::analysis::test_support::*;
use crate::annotation::UniversalPos::{self, Det, Noun, Num, Verb};

/// Opens a row with the options of the list that shows it, and returns its count in each text.
fn opened_row(corpus: &AnalysisCorpus, list: &FrequencyQuery, token: &str) -> Vec<u64> {
    let page = query_term_distribution(
        corpus,
        token,
        &TermDistributionQuery {
            selection: list.selection.clone(),
            group_by: list.group_by,
            case_fold: list.case_fold,
            language: list.language.clone(),
            token_class: list.token_class,
            pos_filter: list.pos_filter.clone(),
            offset: 0,
            limit: 100,
        },
    );
    assert_eq!(page.items.len(), page.total_documents);
    page.items.iter().map(|item| item.count).collect()
}

/// Replaces the annotation of every text, in the order of the documents.
fn annotate(corpus: &mut AnalysisCorpus, texts: &[&[(&str, &str, UniversalPos, u64)]]) {
    assert_eq!(corpus.documents.len(), texts.len());
    for (document_id, entries) in texts.iter().enumerate() {
        add_document_annotations(corpus, document_id, entries);
    }
}

/// Texts whose terms differ in stem, case, lemma, part of speech and type of token.
fn varied_corpus() -> AnalysisCorpus {
    corpus_for(&[
        ("a.txt", "decision decisions run Run a"),
        ("b.txt", "deci running runs run an"),
        ("c.txt", "Run a 1984 cats"),
    ])
}

fn annotate_varied_corpus(corpus: &mut AnalysisCorpus) {
    annotate(
        corpus,
        &[
            &[
                ("decision", "decision", Noun, 1),
                ("decisions", "decision", Noun, 1),
                ("run", "run", Noun, 1),
                ("Run", "run", Verb, 1),
                ("a", "a", Det, 1),
            ],
            &[
                ("deci", "deci", Noun, 1),
                ("running", "run", Verb, 1),
                ("runs", "run", Noun, 1),
                ("run", "run", Verb, 1),
                ("an", "a", Det, 1),
            ],
            &[
                ("Run", "Run", Noun, 1),
                ("a", "a", Det, 1),
                ("1984", "1984", Num, 1),
                ("cats", "cat", Noun, 1),
            ],
        ],
    );
}

fn selections() -> [AnalysisDocumentSelection; 2] {
    [
        AnalysisDocumentSelection::default(),
        AnalysisDocumentSelection {
            all_documents: false,
            ids: vec![0, 2],
            excluded_ids: Vec::new(),
        },
    ]
}

#[test]
fn document_and_distribution_queries_are_bounded() {
    let corpus = corpus_for(&[("one.txt", "alpha"), ("two.txt", "alpha beta")]);
    let documents =
        query_analysis_documents(&corpus, &AnalysisDocumentSelection::default(), "txt", 1, 1);
    assert_eq!(documents.total_count, 2);
    assert_eq!(documents.items.len(), 1);
    assert_eq!(documents.items[0].relative_path, "two.txt");
    assert_eq!(documents.items[0].type_count, 2);

    let distribution = query_term_distribution(
        &corpus,
        "alpha",
        &TermDistributionQuery {
            selection: AnalysisDocumentSelection::default(),
            group_by: FrequencyGroupMode::Surface,
            case_fold: false,
            language: None,
            token_class: FrequencyTokenClass::All,
            pos_filter: None,
            offset: 0,
            limit: 1,
        },
    );
    assert_eq!(distribution.total_documents, 2);
    assert_eq!(distribution.items.len(), 1);
    assert_eq!(distribution.items[0].count, 1);
}

#[test]
fn annotated_term_distribution_counts_pos_and_lemma_pos_per_document() {
    let mut corpus = corpus_for(&[("a.txt", "Cats run run"), ("b.txt", "cat run")]);
    add_document_annotations(
        &mut corpus,
        0,
        &[
            ("Cats", "cat", UniversalPos::Noun, 1),
            ("run", "run", UniversalPos::Verb, 2),
        ],
    );
    add_document_annotations(
        &mut corpus,
        1,
        &[
            ("cat", "cat", UniversalPos::Noun, 1),
            ("run", "run", UniversalPos::Verb, 1),
        ],
    );

    let pos_distribution = query_annotated_term_distribution(
        &corpus,
        &AnnotatedTermDistributionQuery {
            selection: AnalysisDocumentSelection::default(),
            selector: AnnotatedTermSelector::Pos {
                upos: "VERB".to_string(),
            },
            offset: 0,
            limit: 10,
        },
    );
    let lemma_distribution = query_annotated_term_distribution(
        &corpus,
        &AnnotatedTermDistributionQuery {
            selection: AnalysisDocumentSelection::default(),
            selector: AnnotatedTermSelector::LemmaPos {
                lemma: "cat".to_string(),
                upos: "NOUN".to_string(),
            },
            offset: 0,
            limit: 10,
        },
    );

    assert_eq!(pos_distribution.total_documents, 2);
    assert_eq!(
        pos_distribution
            .items
            .iter()
            .map(|item| (item.relative_path.as_str(), item.count))
            .collect::<Vec<_>>(),
        vec![("a.txt", 2), ("b.txt", 1)]
    );
    assert_close(pos_distribution.items[0].rate_per_10k, 20_000.0 / 3.0);
    assert_eq!(
        lemma_distribution
            .items
            .iter()
            .map(|item| (item.relative_path.as_str(), item.count))
            .collect::<Vec<_>>(),
        vec![("a.txt", 1), ("b.txt", 1)]
    );
}

#[test]
fn an_opened_stem_is_not_stemmed_again() {
    // The stem of `decision` is `decis`, whose own stem would be `deci`, which is another row.
    let stems = FrequencyQuery {
        group_by: FrequencyGroupMode::Stem,
        language: Some("en".to_string()),
        ..base_frequency_query()
    };
    let corpus = varied_corpus();
    assert_eq!(opened_row(&corpus, &stems, "decis"), [2, 0, 0]);
    assert_eq!(opened_row(&corpus, &stems, "deci"), [0, 1, 0]);
}

#[test]
fn an_opened_row_counts_the_part_of_speech_of_the_list() {
    let mut corpus = varied_corpus();
    annotate_varied_corpus(&mut corpus);
    let nouns = FrequencyQuery {
        pos_filter: Some("NOUN".to_string()),
        ..base_frequency_query()
    };
    assert_eq!(opened_row(&corpus, &nouns, "run"), [1, 0, 0]);
    let lemmas = FrequencyQuery {
        group_by: FrequencyGroupMode::Lemma,
        ..nouns
    };
    assert_eq!(opened_row(&corpus, &lemmas, "run"), [1, 1, 0]);
}

#[test]
fn an_opened_row_counts_the_type_of_token_of_the_list() {
    let mut corpus = varied_corpus();
    annotate_varied_corpus(&mut corpus);
    // The lemma `a` covers `a`, which has a single character, and `an`.
    let lemmas = FrequencyQuery {
        group_by: FrequencyGroupMode::Lemma,
        ..base_frequency_query()
    };
    assert_eq!(opened_row(&corpus, &lemmas, "a"), [1, 1, 1]);
    let alphabetic = FrequencyQuery {
        token_class: FrequencyTokenClass::Alphabetic,
        ..lemmas
    };
    assert_eq!(opened_row(&corpus, &alphabetic, "a"), [0, 1, 0]);
}

#[test]
fn every_opened_row_adds_up_to_the_list() {
    let mut corpus = varied_corpus();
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
                for pos_filter in [None, Some("NOUN"), Some("VERB")] {
                    for language in [None, Some("en"), Some("pt")] {
                        for (case_fold, selection) in [false, true]
                            .into_iter()
                            .flat_map(|fold| selections().map(|selection| (fold, selection)))
                        {
                            let list = FrequencyQuery {
                                selection,
                                token_class,
                                group_by,
                                case_fold,
                                language: language.map(str::to_string),
                                pos_filter: pos_filter.map(str::to_string),
                                ..base_frequency_query()
                            };
                            let page = query_frequency_list(corpus, &list);
                            assert!(!page.items.is_empty());
                            assert_eq!(page.items.len(), page.total_terms);
                            for item in &page.items {
                                let counts = opened_row(corpus, &list, &item.token);
                                assert_eq!(
                                    (
                                        counts.iter().sum::<u64>(),
                                        counts.iter().filter(|count| **count > 0).count(),
                                    ),
                                    (item.frequency, item.document_frequency),
                                    "{} in {list:?}",
                                    item.token
                                );
                            }
                        }
                    }
                }
            }
        }
    };
    // Without annotation, the list and its rows fall back to surface terms alike.
    check_all(&corpus);
    annotate_varied_corpus(&mut corpus);
    check_all(&corpus);
}

#[test]
fn every_opened_annotated_row_adds_up_to_its_list() {
    let mut corpus = varied_corpus();
    annotate_varied_corpus(&mut corpus);
    for selection in selections() {
        let rows = |mode, pos_filter: Option<&str>| {
            query_annotated_frequency(
                &corpus,
                &AnnotatedFrequencyQuery {
                    selection: selection.clone(),
                    case_fold: true,
                    pos_filter: pos_filter.map(str::to_string),
                    ..annotated_frequency_query(mode)
                },
                ready_annotation_cache(),
            )
        };
        let tags = rows(AnnotatedFrequencyMode::Pos, None).pos_rows;
        let lemmas = [None, Some("NOUN")]
            .into_iter()
            .flat_map(|filter| rows(AnnotatedFrequencyMode::LemmaPos, filter).lex_rows)
            .collect::<Vec<_>>();
        assert!(!tags.is_empty() && !lemmas.is_empty());
        let opened = tags
            .into_iter()
            .map(|row| {
                let selector = AnnotatedTermSelector::Pos { upos: row.upos };
                (selector, row.raw, row.doc_freq)
            })
            .chain(lemmas.into_iter().map(|row| {
                let selector = AnnotatedTermSelector::LemmaPos {
                    lemma: row.lemma,
                    upos: row.upos,
                };
                (selector, row.raw, row.doc_freq)
            }));
        for (selector, raw, document_frequency) in opened {
            let page = query_annotated_term_distribution(
                &corpus,
                &AnnotatedTermDistributionQuery {
                    selection: selection.clone(),
                    selector: selector.clone(),
                    offset: 0,
                    limit: 100,
                },
            );
            assert_eq!(
                (
                    page.items.iter().map(|item| item.count).sum::<u64>(),
                    page.items.iter().filter(|item| item.count > 0).count(),
                ),
                (raw, document_frequency),
                "{selector:?}"
            );
        }
    }
}

#[test]
fn document_type_counts_use_the_build_aggregation_keys() {
    let corpus = corpus_for(&[("one.txt", "Alpha alpha beta"), ("two.txt", "beta beta")]);
    let page = query_analysis_documents(&corpus, &AnalysisDocumentSelection::default(), "", 0, 500);
    assert_eq!(
        page.items
            .iter()
            .map(|item| (item.token_count, item.type_count))
            .collect::<Vec<_>>(),
        vec![(3, 2), (2, 1)]
    );
}
