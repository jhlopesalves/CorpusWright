use super::*;
use crate::analysis::concordance::ConcordanceDocument;
use crate::analysis::concordance::index::classify_token_break;
use crate::analysis::shared::StopwordLanguage;
use std::collections::BTreeMap;
use std::sync::Arc;

fn build_test_slice(
    id: &str,
    name: &str,
    language: StopwordLanguage,
    docs: &[(&str, &str, &str, Option<i32>)],
    lemmas: Option<BTreeMap<String, String>>,
    dates_comparable: bool,
) -> NgramsCorpusSlice {
    let mut concordance_docs = Vec::new();
    let mut meta = HashMap::new();
    for (idx, &(path, subcorpus, text, year)) in docs.iter().enumerate() {
        concordance_docs.push(ConcordanceDocument {
            document_index: idx,
            source_path: path.to_string(),
            display_name: path.to_string(),
            text: text.to_string(),
        });
        meta.insert(
            idx,
            (
                path.to_string(),
                (!subcorpus.is_empty()).then(|| subcorpus.to_string()),
                year,
            ),
        );
    }
    let lemma_map = lemmas.map(|pairs| Arc::new(NgramsLemmaMap::from_pairs(pairs)));
    NgramsCorpusSlice::from_documents(
        id.to_string(),
        name.to_string(),
        language,
        &concordance_docs,
        &meta,
        lemma_map,
        dates_comparable,
        &TokenizationConfig::default(),
    )
    .expect("build test slice")
}

fn all_docs() -> AnalysisDocumentSelection {
    AnalysisDocumentSelection::default()
}

fn english_lemmas() -> BTreeMap<String, String> {
    [
        ("brings", "bring"),
        ("brought", "bring"),
        ("bringing", "bring"),
        ("picks", "pick"),
        ("picked", "pick"),
        ("picking", "pick"),
        ("changes", "change"),
        ("children", "child"),
        ("runs", "run"),
        ("running", "run"),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect()
}

#[test]
fn sentence_breaks_respect_en_pt_fr_abbreviations_decimals_quotes_and_paragraphs() {
    // English
    assert_eq!(
        classify_token_break(". ", "Mr", "word", StopwordLanguage::English),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(". ", "Dr", "word", StopwordLanguage::English),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(". ", "Prof", "word", StopwordLanguage::English),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(". ", "etc", "word", StopwordLanguage::English),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break("., ", "etc", "word", StopwordLanguage::English),
        TokenBreak::Punctuation
    );
    assert_eq!(
        classify_token_break(". ", "J", "word", StopwordLanguage::English),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(".", "3", "word", StopwordLanguage::English),
        TokenBreak::Punctuation
    );
    assert_eq!(
        classify_token_break(".", "example", "word", StopwordLanguage::English),
        TokenBreak::Punctuation
    );
    assert_eq!(
        classify_token_break(".” ", "said", "word", StopwordLanguage::English),
        TokenBreak::Sentence
    );
    assert_eq!(
        classify_token_break("... ", "wait", "word", StopwordLanguage::English),
        TokenBreak::Sentence
    );
    assert_eq!(
        classify_token_break("… ", "wait", "word", StopwordLanguage::English),
        TokenBreak::Sentence
    );
    assert_eq!(
        classify_token_break("\n\n", "heading", "word", StopwordLanguage::English),
        TokenBreak::Sentence
    );
    assert_eq!(
        classify_token_break("\n  \t \n", "heading", "word", StopwordLanguage::English),
        TokenBreak::Sentence
    );
    assert_eq!(
        classify_token_break("\n", "line", "word", StopwordLanguage::English),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(" - ", "one", "word", StopwordLanguage::English),
        TokenBreak::Punctuation
    );
    assert_eq!(
        classify_token_break("-", "well", "word", StopwordLanguage::English),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(" — ", "one", "word", StopwordLanguage::English),
        TokenBreak::Punctuation
    );
    assert_eq!(
        classify_token_break(", ", "one", "word", StopwordLanguage::English),
        TokenBreak::Punctuation
    );

    // Portuguese
    assert_eq!(
        classify_token_break(". ", "Sr", "word", StopwordLanguage::Portuguese),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(". ", "Sra", "word", StopwordLanguage::Portuguese),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(". ", "V", "word", StopwordLanguage::Portuguese),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(". ", "casa", "word", StopwordLanguage::Portuguese),
        TokenBreak::Sentence
    );

    // French
    assert_eq!(
        classify_token_break(". ", "M", "word", StopwordLanguage::French),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(". ", "Mme", "word", StopwordLanguage::French),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(". ", "maison", "word", StopwordLanguage::French),
        TokenBreak::Sentence
    );
}

#[test]
fn syntax_elements_overlapping_matches_and_conservation_agree_with_reference_counts() {
    let slice = build_test_slice(
        "sample",
        "Sample",
        StopwordLanguage::English,
        &[
            (
                "texts/fiction/a.txt",
                "Fiction",
                "She brought about enormous changes. He brings up children! Pick the very old book up. Pick it up again.",
                Some(1992),
            ),
            (
                "texts/fiction/b.txt",
                "Fiction",
                "However, they pick up speed and pick up pace. Do not look back to example.org or 3.5.",
                Some(1998),
            ),
            (
                "texts/science/c.txt",
                "Science",
                "Mr. Smith brought about change. Make a mistake, or make a mistake? Nobody brought up issues",
                None,
            ),
        ],
        Some(english_lemmas()),
        true,
    );
    let slices = vec![slice];

    let summary = query_ngrams_summary(
        &slices,
        &NgramsBaseQuery {
            input: "[bring] about, [bring] up, [pick] ... up, make|do a mistake, look * to, . however, [brought] about, *ing".to_string(),
            selection: all_docs(),
        },
    );
    // Only six queries are accepted; the remaining two are counted as omitted.
    assert_eq!(summary.queries.len(), 6);
    assert_eq!(summary.omitted_queries, 2);
    assert_eq!(summary.queries[0].stats.count, 2);
    assert_eq!(summary.queries[0].stats.texts, 2);
    assert_eq!(summary.queries[1].stats.count, 2);
    assert_eq!(summary.queries[1].stats.texts, 2);
    // "[pick] ... up":
    // doc a: "Pick the very old book up" (4 intervening words) + "Pick it up" (1 word) = 2
    // doc b: "pick up" (0) + "pick up" (0) = 2
    assert_eq!(summary.queries[2].stats.count, 4);
    assert_eq!(summary.queries[3].stats.count, 2);
    // "look * to" matches "look back to".
    assert_eq!(summary.queries[4].stats.count, 1);
    // ". however" matches start of doc b.
    assert_eq!(summary.queries[5].stats.count, 1);

    // Conservation: subcorpora, places, forms, lines, and time (+ undated) agree with summary.
    let q_input = "[bring] about, [pick] ... up";
    let sum = query_ngrams_summary(
        &slices,
        &NgramsBaseQuery {
            input: q_input.to_string(),
            selection: all_docs(),
        },
    );
    // Three texts do not support the calibrated interval of the share.
    assert!(sum.share_of_first.is_none());
    for (qi, qs) in sum.queries.iter().enumerate() {
        let group_sum: u64 = sum.rows.iter().map(|row| row.queries[qi].count).sum();
        assert_eq!(group_sum, qs.stats.count);
    }

    let places = query_ngrams_places(
        &slices,
        &NgramsPlacesQuery {
            input: q_input.to_string(),
            selection: all_docs(),
            bins: 128,
        },
    );
    for (qi, qs) in sum.queries.iter().enumerate() {
        let place_sum: u64 = places.series[qi].iter().map(|&v| v as u64).sum();
        assert_eq!(place_sum, qs.stats.count);
    }

    let forms = query_ngrams_forms(
        &slices,
        &NgramsFormsQuery {
            input: q_input.to_string(),
            selection: all_docs(),
            offset: 0,
            limit: 50,
        },
    );
    for (qi, qs) in sum.queries.iter().enumerate() {
        let form_sum: u64 = forms.queries[qi].rows.iter().map(|r| r.count).sum();
        assert_eq!(form_sum, qs.stats.count);
    }

    for (qi, qs) in sum.queries.iter().enumerate() {
        let lines = query_ngrams_lines(
            &slices,
            &NgramsLinesQuery {
                input: q_input.to_string(),
                selection: all_docs(),
                query_index: qi,
                filter: None,
                sort: NgramsLineSort::Order,
                offset: 0,
                limit: 50,
            },
            &TokenizationConfig::default(),
        );
        assert_eq!(lines.total_lines as u64, qs.stats.count);
        assert_eq!(lines.rows.len() as u64, qs.stats.count);
    }

    let time = query_ngrams_time(
        &slices,
        &NgramsTimeQuery {
            input: q_input.to_string(),
            selection: all_docs(),
            period_years: 10,
        },
    );
    assert_eq!(time.undated_texts, 1);
    let dated_bring: u64 = time.bins.iter().map(|b| b.counts[0]).sum();
    // doc c (undated) has 1 occurrence of "[bring] about".
    assert_eq!(dated_bring, sum.queries[0].stats.count - 1);
}

#[test]
fn periods_give_their_texts_and_the_interval_of_the_occurrences() {
    let slice = build_test_slice(
        "dated",
        "Dated",
        StopwordLanguage::English,
        &[
            ("a.txt", "One", "sea sea wind rain", Some(1901)),
            ("b.txt", "One", "sea wind rain rain rain", Some(1905)),
            ("c.txt", "Two", "wind rain", Some(1909)),
            ("d.txt", "Two", "sea wind", Some(1912)),
        ],
        None,
        true,
    );
    let time = query_ngrams_time(
        &[slice],
        &NgramsTimeQuery {
            input: "sea, storm".to_string(),
            selection: all_docs(),
            period_years: 10,
        },
    );
    let first = &time.bins[0];
    assert_eq!((first.counts[0], first.texts[0]), (3, 2));
    assert_eq!((first.base_texts[0], first.base_tokens[0]), (3, 11));
    // The first period contains three texts, fewer than the calibrated minimum.
    assert_eq!(first.interval_factors[0], None);
    assert_eq!(first.interval_factors[1], None);
    assert_eq!(time.bins[1].interval_factors[0], None);
}

#[test]
fn different_scope_bases_suppress_two_query_share_sentence() {
    let slice = build_test_slice(
        "sample",
        "Sample",
        StopwordLanguage::English,
        &[
            (
                "a.txt",
                "Fiction",
                "look at the moon. look at the star.",
                None,
            ),
            ("b.txt", "Science", "look at the cell.", None),
        ],
        None,
        false,
    );
    let sum = query_ngrams_summary(
        &[slice],
        &NgramsBaseQuery {
            input: "look at @fiction, look at @science".to_string(),
            selection: all_docs(),
        },
    );
    assert!(sum.share_of_first.is_none());
    assert_eq!(sum.queries[0].stats.count, 2);
    assert_eq!(sum.queries[1].stats.count, 1);
    let ratio = sum.queries[1].ratio_to_first.as_ref().unwrap();
    assert!(!ratio.same_base);
    assert_eq!((ratio.low, ratio.high), (None, None));
}

#[test]
fn missing_annotation_marks_only_lemma_queries_and_keeps_others() {
    let slice = build_test_slice(
        "sample",
        "Sample",
        StopwordLanguage::English,
        &[("a.txt", "Fiction", "She brought about change.", None)],
        None,
        false,
    );
    let sum = query_ngrams_summary(
        &[slice],
        &NgramsBaseQuery {
            input: "[bring] about, brought about".to_string(),
            selection: all_docs(),
        },
    );
    assert!(sum.queries[0].requires_annotation);
    assert_eq!(sum.queries[0].stats.count, 0);
    assert!(!sum.queries[1].requires_annotation);
    assert_eq!(sum.queries[1].stats.count, 1);
}

#[test]
fn unknown_subcorpus_and_selection_filter_work_deterministically() {
    let slice = build_test_slice(
        "sample",
        "Sample",
        StopwordLanguage::English,
        &[
            ("a.txt", "Fiction", "one two three", None),
            ("b.txt", "Science", "one two three", None),
        ],
        None,
        false,
    );
    let sum = query_ngrams_summary(
        std::slice::from_ref(&slice),
        &NgramsBaseQuery {
            input: "one two @missing".to_string(),
            selection: all_docs(),
        },
    );
    assert!(sum.queries[0].no_matching_subcorpus);
    assert_eq!(sum.queries[0].stats.count, 0);

    let selected = query_ngrams_summary(
        &[slice],
        &NgramsBaseQuery {
            input: "one two".to_string(),
            selection: AnalysisDocumentSelection {
                all_documents: false,
                ids: vec![1],
                excluded_ids: Vec::new(),
            },
        },
    );
    assert_eq!(selected.queries[0].stats.count, 1);
    assert_eq!(selected.queries[0].stats.base_texts, 1);
}

#[test]
fn selected_extent_covers_the_same_texts_as_the_ngram_answer() {
    let first = build_test_slice(
        "first",
        "First",
        StopwordLanguage::English,
        &[
            ("a.txt", "Fiction", "one two three", None),
            ("b.txt", "Science", "one two four five", None),
        ],
        None,
        false,
    );
    let second = build_test_slice(
        "second",
        "Second",
        StopwordLanguage::English,
        &[("c.txt", "", "one two six seven eight", None)],
        None,
        false,
    );
    let query = NgramsBaseQuery {
        input: "one two, two four".into(),
        selection: AnalysisDocumentSelection {
            all_documents: false,
            ids: vec![1],
            excluded_ids: vec![],
        },
    };
    let selected = query_ngrams_summary(std::slice::from_ref(&first), &query);
    assert_eq!((selected.selected_texts, selected.selected_tokens), (1, 4));
    assert!(
        selected
            .queries
            .iter()
            .all(|q| (q.stats.base_texts, q.stats.base_tokens) == (1, 4))
    );
    let grouped = query_ngrams_summary(&[first, second.clone()], &query);
    assert_eq!((grouped.selected_texts, grouped.selected_tokens), (2, 9));
    assert!(
        grouped
            .queries
            .iter()
            .all(|q| (q.stats.base_texts, q.stats.base_tokens) == (2, 9))
    );
    let sequences = NgramsSequenceCache::new().query(
        &second,
        &NgramsSequenceQuery {
            selection: all_docs(),
            length: 2,
            minimum_texts: 1,
            include_stopwords_only: true,
            sort: NgramsSequenceSort::Dp,
            offset: 0,
            limit: 10,
        },
    );
    assert!(sequences.group_tokens.is_empty());
    assert_eq!(
        (sequences.selected_texts, sequences.selected_tokens),
        (1, 5)
    );
}

#[test]
fn tsv_lemma_list_round_trips_identically_to_map() {
    let original = NgramsLemmaMap::from_pairs(english_lemmas());
    let tsv = original.to_tsv();
    let parsed = NgramsLemmaMap::from_tsv(&tsv).expect("valid tsv");
    assert_eq!(original, parsed);

    let docs = vec![("a.txt", "Fiction", "He brings and brought it.", None)];
    let s1 = build_test_slice(
        "s",
        "S",
        StopwordLanguage::English,
        &docs,
        Some(english_lemmas()),
        false,
    );
    let s2 = NgramsCorpusSlice::from_store(
        "s".into(),
        "S".into(),
        StopwordLanguage::English,
        s1.store.clone(),
        &HashMap::new(),
        Some(Arc::new(parsed)),
        false,
        s1.texts.clone(),
    );
    let q = NgramsBaseQuery {
        input: "[brought]".to_string(),
        selection: all_docs(),
    };
    assert_eq!(
        query_ngrams_summary(&[s1], &q).queries[0].stats.count,
        query_ngrams_summary(&[s2], &q).queries[0].stats.count
    );
}

#[test]
fn recurrent_sequences_never_cross_punctuation_and_respect_cache() {
    let slice = build_test_slice(
        "sample",
        "Sample",
        StopwordLanguage::English,
        &[
            (
                "a.txt",
                "Fiction",
                "big red dog, big red dog. Red dog sleeps.",
                None,
            ),
            (
                "b.txt",
                "Science",
                "big red dog runs fast. big red dog jumps.",
                None,
            ),
        ],
        None,
        false,
    );
    let mut cache = NgramsSequenceCache::new();
    let res = cache.query(
        &slice,
        &NgramsSequenceQuery {
            selection: all_docs(),
            length: 2,
            minimum_texts: 2,
            include_stopwords_only: true,
            sort: NgramsSequenceSort::Count,
            offset: 0,
            limit: 50,
        },
    );
    assert!(
        res.rows
            .iter()
            .any(|r| r.text == "big red" && r.count == 4 && r.texts == 2)
    );
    assert!(
        res.rows
            .iter()
            .any(|r| r.text == "red dog" && r.count == 5 && r.texts == 2)
    );
    // "dog big" crosses a comma and must never appear.
    assert!(!res.rows.iter().any(|r| r.text == "dog big"));
    assert!(cache.retained_bytes() > 0);
}

#[test]
fn randomised_small_texts_match_naive_reference_matcher() {
    let vocab = [
        "alpha", "beta", "gamma", "brings", "brought", "bring", "pick", "picked", "up",
    ];
    let seps = [" ", " ", " ", ", ", ". ", "! "];
    let mut seed: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut next = || {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) as usize
    };
    let mut docs = Vec::new();
    for d in 0..8 {
        let mut text = String::new();
        let len = 12 + (next() % 20);
        for i in 0..len {
            if i > 0 {
                text.push_str(seps[next() % seps.len()]);
            }
            text.push_str(vocab[next() % vocab.len()]);
        }
        docs.push((
            format!("texts/g{}/{d}.txt", d % 2),
            format!("G{}", d % 2),
            text,
        ));
    }
    let borrowed: Vec<(&str, &str, &str, Option<i32>)> = docs
        .iter()
        .map(|(p, g, t)| (p.as_str(), g.as_str(), t.as_str(), None))
        .collect();
    let slice = build_test_slice(
        "rand",
        "Rand",
        StopwordLanguage::English,
        &borrowed,
        Some(english_lemmas()),
        false,
    );

    // Naive reference counter scanning every (doc, start_pos) directly.
    let naive_count = |q_str: &str, sel: &AnalysisDocumentSelection| -> u64 {
        let q = &parse_ngrams_input(q_str).queries[0];
        let (masks, matched) =
            resolve_scope_masks(std::slice::from_ref(&slice), sel, &q.scope_filters);
        if !q.scope_filters.is_empty() && !matched {
            return 0;
        }
        let compiled = matcher::compile_query(q, &slice);
        if compiled.impossible {
            return 0;
        }
        let surfaces = slice.store.token_surface_ids();
        let to_norm = slice.store.surface_to_normalised();
        let mut hits = 0u64;
        fn rec(
            slots: &[matcher::CompiledSlot],
            si: usize,
            pos: usize,
            end_lim: usize,
            surfaces: &[u32],
            to_norm: &[u32],
            slice: &NgramsCorpusSlice,
        ) -> Option<usize> {
            if pos >= end_lim {
                return None;
            }
            let nid = to_norm[surfaces[pos] as usize];
            let ok = match &slots[si] {
                matcher::CompiledSlot::Any => true,
                matcher::CompiledSlot::Set(s) => s.contains(nid),
                matcher::CompiledSlot::Gap => false,
            };
            if !ok {
                return None;
            }
            if si + 1 == slots.len() {
                return Some(pos);
            }
            if matches!(slots[si + 1], matcher::CompiledSlot::Gap) {
                for g in 0..=4 {
                    if pos + g >= end_lim
                        || slice.store.token_break_after((pos + g) as u32) == TokenBreak::Sentence
                    {
                        return None;
                    }
                    if let Some(e) = rec(
                        slots,
                        si + 2,
                        pos + g + 1,
                        end_lim,
                        surfaces,
                        to_norm,
                        slice,
                    ) {
                        return Some(e);
                    }
                }
                None
            } else if slice.store.token_break_after(pos as u32) == TokenBreak::Nothing {
                rec(slots, si + 1, pos + 1, end_lim, surfaces, to_norm, slice)
            } else {
                None
            }
        }
        for doc in &slice.docs {
            if !masks[0][doc.store_index] {
                continue;
            }
            let s0 = doc.global_token_start as usize;
            let e0 = s0 + doc.token_count as usize;
            for start in s0..e0 {
                if q.sentence_start
                    && start > s0
                    && slice.store.token_break_after((start - 1) as u32) != TokenBreak::Sentence
                {
                    continue;
                }
                if let Some(end) = rec(&compiled.slots, 0, start, e0, surfaces, to_norm, &slice)
                    && (!q.sentence_end
                        || slice.store.token_break_after(end as u32) == TokenBreak::Sentence)
                {
                    hits += 1;
                }
            }
        }
        hits
    };

    let queries = [
        "alpha beta",
        "[bring] * gamma",
        "[pick] ... up",
        "alpha|beta ... *a",
        ". alpha|beta",
        "gamma .",
        "[bring] ... [pick] @g0",
        "*ing ... alpha",
    ];
    let selections = [
        all_docs(),
        AnalysisDocumentSelection {
            all_documents: false,
            ids: vec![0, 2, 3, 5, 7],
            excluded_ids: Vec::new(),
        },
    ];
    for sel in &selections {
        for q in queries {
            let sum = query_ngrams_summary(
                std::slice::from_ref(&slice),
                &NgramsBaseQuery {
                    input: q.to_string(),
                    selection: sel.clone(),
                },
            );
            assert_eq!(
                sum.queries[0].stats.count,
                naive_count(q, sel),
                "mismatch for query `{q}`"
            );
        }
    }
}

#[test]
fn filtered_lines_mark_the_neighbour_word() {
    let slices = [build_test_slice(
        "test",
        "Test",
        StopwordLanguage::English,
        &[(
            "a.txt",
            "",
            "They bring children. They bring a child.",
            None,
        )],
        Some(english_lemmas()),
        false,
    )];
    let lines = query_ngrams_lines(
        &slices,
        &NgramsLinesQuery {
            input: "[bring]".to_string(),
            selection: all_docs(),
            query_index: 0,
            filter: Some(NgramsLineFilter {
                form: None,
                neighbour_kind: Some(NgramsNeighbourKind::Word),
                neighbour_word: Some("child".to_string()),
                after: true,
                wide: true,
            }),
            sort: NgramsLineSort::Order,
            offset: 0,
            limit: 20,
        },
        &TokenizationConfig::default(),
    );
    assert_eq!(lines.total_lines, 2);
    for item in &lines.rows {
        assert_eq!(item.marked_tokens, ["child", "children"]);
    }
}

#[test]
fn english_no_ends_a_sentence_unless_a_number_follows() {
    let slices = [build_test_slice(
        "test",
        "Test",
        StopwordLanguage::English,
        &[(
            "a.txt",
            "",
            "No. I do not know. No. 5 is missing. no. really.",
            None,
        )],
        None,
        false,
    )];
    let result = query_ngrams_summary(
        &slices,
        &NgramsBaseQuery {
            input: "no ., . i, no 5, . 5, . really".to_string(),
            selection: all_docs(),
        },
    );
    let counts: Vec<_> = result.queries.iter().map(|q| q.stats.count).collect();
    assert_eq!(counts, [2, 1, 1, 0, 1]);
    assert_eq!(
        classify_token_break(". ", "No", "5", StopwordLanguage::English),
        TokenBreak::Nothing
    );
    assert_eq!(
        classify_token_break(". ", "No", "I", StopwordLanguage::English),
        TokenBreak::Sentence
    );
}

#[test]
fn multi_corpus_selection_belongs_to_the_open_corpus() {
    let primary = build_test_slice(
        "one",
        "One",
        StopwordLanguage::English,
        &[
            ("a.txt", "", "green tree", None),
            ("b.txt", "", "green tree", None),
        ],
        None,
        false,
    );
    let extra = build_test_slice(
        "two",
        "Two",
        StopwordLanguage::English,
        &[
            ("a.txt", "", "green tree", None),
            ("b.txt", "", "green tree green tree", None),
        ],
        None,
        false,
    );
    let selection = AnalysisDocumentSelection {
        all_documents: false,
        ids: vec![0],
        excluded_ids: vec![],
    };
    let slices = [primary, extra];
    let summary = query_ngrams_summary(
        &slices,
        &NgramsBaseQuery {
            input: "green tree".into(),
            selection: selection.clone(),
        },
    );
    assert_eq!(summary.queries[0].stats.count, 4);
    assert_eq!(summary.queries[0].stats.base_texts, 3);
    assert_eq!(summary.rows[0].tokens, 2);
    assert_eq!(summary.rows[1].tokens, 6);
    let places = query_ngrams_places(
        &slices,
        &NgramsPlacesQuery {
            input: "green tree".into(),
            selection,
            bins: 64,
        },
    );
    assert_eq!(places.series[0].iter().copied().sum::<u32>(), 4);
    assert_eq!(places.parts.len(), 2);
}

#[test]
fn incomplete_lemma_map_never_reports_partial_occurrences() {
    let annotated = build_test_slice(
        "one",
        "One",
        StopwordLanguage::English,
        &[("a.txt", "", "brought it", None)],
        Some(english_lemmas()),
        false,
    );
    let unannotated = build_test_slice(
        "two",
        "Two",
        StopwordLanguage::English,
        &[("a.txt", "", "brought it", None)],
        None,
        false,
    );
    let summary = query_ngrams_summary(
        &[annotated, unannotated],
        &NgramsBaseQuery {
            input: "[bring], brought, [bring] @one".into(),
            selection: all_docs(),
        },
    );
    assert!(summary.queries[0].requires_annotation);
    assert_eq!(summary.queries[0].stats.count, 0);
    assert_eq!(summary.queries[1].stats.count, 2);
    assert!(!summary.queries[2].requires_annotation);
    assert_eq!(summary.queries[2].stats.count, 1);
}
