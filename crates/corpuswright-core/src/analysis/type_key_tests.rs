//! Checks that every analysis compares forms by the same key.

use super::concordance::index::{
    INDEX_SCHEMA_VERSION, InMemoryIndexStore, SurfaceIndexCacheLoad, SurfaceIndexDocumentInput,
    SurfaceIndexManifest, load_surface_index_cache, surface_index_cache_path,
    write_surface_index_cache,
};
use super::test_support::*;
use super::*;
use crate::annotation::UniversalPos;
use crate::annotation::cache::{AnnotationModelIdentity, build_annotation_manifest};
use crate::support::hash::sha256_hex;
use crate::text::tokenisation::{TokenizationConfig, TokenizationManifest};
use std::collections::HashMap;

const TEXTS: [(&str, &str); 2] = [
    (
        "a.txt",
        "I don't know. You don’t know; Don’t ask me. The café is open.",
    ),
    (
        "b.txt",
        "We donʼt mind, they DON'T mind. The cafe\u{301} doesn‘t open, it doesn't.",
    ),
];

fn documents() -> Vec<ConcordanceDocument> {
    TEXTS
        .iter()
        .enumerate()
        .map(|(index, (name, text))| concordance_document(index, name, text))
        .collect()
}

fn list(query: &str, match_mode: FrequencyMatchMode, case_fold: bool) -> Vec<(String, u64)> {
    let page = query_frequency_list(
        &corpus_for(&TEXTS),
        &FrequencyQuery {
            query: query.to_string(),
            match_mode,
            case_fold,
            ..base_frequency_query()
        },
    );
    assert_eq!(page.query_error, None);
    page.items
        .into_iter()
        .map(|item| (item.token, item.frequency))
        .collect()
}

#[test]
fn both_apostrophes_give_the_same_types_in_every_view_of_the_corpus() {
    let corpus = corpus_for(&TEXTS);
    let map = query_vocabulary_map(&corpus, 1);
    let mapped = map
        .tokens
        .iter()
        .cloned()
        .zip(map.frequencies.iter().copied())
        .collect::<HashMap<_, _>>();
    assert_eq!(mapped["don't"], 5);
    assert_eq!(mapped["doesn't"], 2);
    assert_eq!(mapped["café"], 2);
    assert_eq!(map.total_types, corpus.overview().total_types);

    let folded = list("", FrequencyMatchMode::Contains, true);
    assert_eq!(folded.iter().cloned().collect::<HashMap<_, _>>(), mapped);
    assert!(folded.iter().all(|(token, _)| !token.contains('’')));

    assert_eq!(
        list("don", FrequencyMatchMode::StartsWith, false),
        [("don't".to_string(), 3)]
    );
    assert_eq!(
        list("café", FrequencyMatchMode::Exact, false),
        [("café".to_string(), 2)]
    );
}

#[test]
fn the_filter_reads_either_apostrophe_in_every_mode() {
    for case_fold in [true, false] {
        for mode in [
            FrequencyMatchMode::Contains,
            FrequencyMatchMode::Exact,
            FrequencyMatchMode::StartsWith,
            FrequencyMatchMode::Regex,
        ] {
            let straight = list("don't", mode, case_fold);
            assert_eq!(straight, [("don't".into(), if case_fold { 5 } else { 3 })]);
            for typed in ["don’t", "don‘t", "donʼt", "don＇t"] {
                assert_eq!(list(typed, mode, case_fold), straight, "{typed} {mode:?}");
            }
        }
        assert_eq!(
            list("n[’]t$", FrequencyMatchMode::Regex, case_fold),
            list("n't$", FrequencyMatchMode::Regex, case_fold)
        );
    }
}

#[test]
fn stopwords_and_stems_read_either_apostrophe() {
    let corpus = corpus_for(&TEXTS);
    let tokens = |hide_stopwords, group_by| {
        query_frequency_list(
            &corpus,
            &FrequencyQuery {
                hide_stopwords,
                group_by,
                language: Some("en".to_string()),
                ..base_frequency_query()
            },
        )
        .items
        .into_iter()
        .map(|item| (item.token, item.frequency))
        .collect::<Vec<_>>()
    };
    assert!(
        tokens(true, FrequencyGroupMode::Surface)
            .iter()
            .all(|(token, _)| !token.contains('\''))
    );
    let stems = tokens(false, FrequencyGroupMode::Stem);
    assert!(stems.contains(&("don't".to_string(), 5)));
    assert_eq!(
        stems
            .iter()
            .filter(|(token, _)| token.starts_with("don"))
            .count(),
        1
    );
}

#[test]
fn a_search_finds_as_many_occurrences_as_the_list_counts() {
    let documents = documents();
    for case_sensitive in [false, true] {
        for (token, frequency) in list("", FrequencyMatchMode::Contains, !case_sensitive) {
            let query = ConcordanceQuery {
                case_sensitive,
                ..concordance_query(&token)
            };
            for backend in [ConcordanceBackend::Scan, ConcordanceBackend::Index] {
                let mut context = ConcordanceSearchContext::default();
                let result = routed_concordance_for(&documents, &query, &mut context, backend)
                    .unwrap()
                    .result;
                assert_eq!(result.total_hits as u64, frequency, "{token} {backend:?}");
            }
            assert_routed_index_parity(&documents, &token, case_sensitive);
        }
    }
    // Lines keep the text as it was written, whichever apostrophe was typed.
    let nodes = |typed: &str| {
        concordance_for(&documents, concordance_query(typed))
            .unwrap()
            .rows
            .into_iter()
            .flatten()
            .map(|row| row.node)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        nodes("don’t"),
        ["don't", "don’t", "Don’t", "donʼt", "DON'T"]
    );
    assert_eq!(nodes("don't"), nodes("don’t"));
}

#[test]
fn collocates_and_distribution_agree_with_the_list() {
    let documents = documents();
    let corpus = corpus_for(&TEXTS);
    for (case_sensitive, expected) in [(false, 5), (true, 3)] {
        for typed in ["don't", "don’t"] {
            let query = ConcordanceCollocationQuery {
                case_sensitive,
                ..collocation_query(typed)
            };
            assert_eq!(
                collocations_for(&documents, query).unwrap().f_node,
                expected
            );
        }
        let around_know = collocations_for(
            &documents,
            ConcordanceCollocationQuery {
                case_sensitive,
                direction: ConcordanceCollocationDirection::Left,
                ..collocation_query("know")
            },
        )
        .unwrap();
        let row = collocate(&around_know, "don't");
        assert_eq!((row.o11, row.collocate_frequency), (2, expected));

        let distribution = query_term_distribution(
            &corpus,
            "don't",
            &TermDistributionQuery {
                selection: AnalysisDocumentSelection::default(),
                group_by: FrequencyGroupMode::Surface,
                case_fold: !case_sensitive,
                language: None,
                token_class: FrequencyTokenClass::All,
                pos_filter: None,
                offset: 0,
                limit: 10,
            },
        );
        assert_eq!(
            distribution
                .items
                .iter()
                .map(|item| item.count)
                .sum::<u64>(),
            expected
        );
    }
}

#[test]
fn lemmas_are_compared_by_their_key_and_the_forms_stay_as_written() {
    let mut corpus = corpus_for(&[("a.txt", "don't don’t")]);
    assert_eq!(surface_term_table(&corpus), ["don't", "don’t"]);
    add_document_annotations(
        &mut corpus,
        0,
        &[
            ("don't", "don't", UniversalPos::Verb, 1),
            ("don’t", "don’t", UniversalPos::Verb, 1),
        ],
    );
    let result = query_annotated_frequency(
        &corpus,
        &AnnotatedFrequencyQuery {
            query: "n’t".to_string(),
            ..annotated_frequency_query(AnnotatedFrequencyMode::LemmaPos)
        },
        ready_annotation_cache(),
    );
    assert_eq!(result.lex_rows.len(), 1);
    assert_eq!(result.lex_rows[0].lemma, "don't");
    assert_eq!(result.lex_rows[0].raw, 2);
    let distribution = query_annotated_term_distribution(
        &corpus,
        &AnnotatedTermDistributionQuery {
            selection: AnalysisDocumentSelection::default(),
            selector: AnnotatedTermSelector::LemmaPos {
                lemma: "don't".to_string(),
                upos: "VERB".to_string(),
            },
            offset: 0,
            limit: 10,
        },
    );
    assert_eq!(distribution.items[0].count, 2);
    let lemmas = query_frequency_list(
        &corpus,
        &FrequencyQuery {
            group_by: FrequencyGroupMode::Lemma,
            ..base_frequency_query()
        },
    );
    assert_eq!(frequency_tokens(&lemmas), [("don't", 2)]);
}

/// The historical digest is preserved after restoring the explicitly changed tokenisation version.
/// The current manifest must differ, so annotations made under the earlier rules cannot be reused.
#[test]
fn the_identity_of_an_annotation_does_not_depend_on_the_keys() {
    let corpus = corpus_for(&TEXTS);
    let records = TEXTS.map(|(name, _)| record(name));
    let manifest = build_annotation_manifest(
        &corpus,
        &records,
        TokenizationManifest {
            unicode_segmentation_version: "recorded".to_string(),
            ..TokenizationManifest::default()
        },
        &HashMap::new(),
        vec![AnnotationModelIdentity {
            language: "en".to_string(),
            model_filename: "model".to_string(),
            udpipe_model_name: "model".to_string(),
            sha256: "0".to_string(),
        }],
        &TEXTS.map(|(_, text)| sha256_hex(text.as_bytes())),
        &["en".to_string(), "en".to_string()],
    )
    .unwrap();
    assert_eq!(
        manifest.corpus.surface_terms_hash_sha256,
        "45eff2f2b0f3fcc4cd7a4081973e88ed3014f23679df8723bc0bb27668ea8f4c"
    );
    let mut historical = manifest.clone();
    historical.tokenization.version = "1".to_string();
    assert_eq!(manifest.annotation_pipeline_version, 3);
    assert_ne!(manifest, historical);
    assert_eq!(
        sha256_hex(&serde_json::to_vec(&historical).unwrap()),
        "0f737bfa056964da10a45c4f680ed3e62c25a1907ce8fff86bf824b90917bcca"
    );
}

#[test]
fn an_index_saved_with_the_earlier_keys_is_not_used() {
    let documents = TEXTS
        .iter()
        .enumerate()
        .map(|(document_id, (name, text))| SurfaceIndexDocumentInput {
            document_id,
            source_path: name.to_string(),
            display_name: name.to_string(),
            prepared_text: text,
        })
        .collect::<Vec<_>>();
    let store = InMemoryIndexStore::build(&documents, &TokenizationConfig::default()).unwrap();
    let manifest = SurfaceIndexManifest::new("texts".to_string(), TokenizationManifest::default());
    let earlier = SurfaceIndexManifest {
        schema_version: INDEX_SCHEMA_VERSION - 1,
        ..manifest.clone()
    };
    let cache = tempfile::tempdir().unwrap();

    write_surface_index_cache(cache.path(), &earlier, &store).unwrap();
    assert!(matches!(
        load_surface_index_cache(cache.path(), &manifest),
        SurfaceIndexCacheLoad::Missing
    ));
    std::fs::rename(
        surface_index_cache_path(cache.path(), &earlier),
        surface_index_cache_path(cache.path(), &manifest),
    )
    .unwrap();
    assert!(matches!(
        load_surface_index_cache(cache.path(), &manifest),
        SurfaceIndexCacheLoad::Stale
    ));

    write_surface_index_cache(cache.path(), &manifest, &store).unwrap();
    let SurfaceIndexCacheLoad::Ready(loaded) = load_surface_index_cache(cache.path(), &manifest)
    else {
        panic!("the index just written should be used");
    };
    assert_eq!(*loaded, store);
}
