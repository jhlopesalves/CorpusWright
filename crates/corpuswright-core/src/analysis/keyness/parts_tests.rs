use super::*;
use crate::analysis::test_support::{add_document_annotations, assert_close, corpus_for};

fn select(ids: Vec<usize>) -> AnalysisDocumentSelection {
    AnalysisDocumentSelection {
        all_documents: false,
        ids,
        excluded_ids: vec![],
    }
}

/// Nine texts, five and four. Their nouns are known, and every other token is a verb.
fn corpus() -> AnalysisCorpus {
    let texts = [
        (30, 100),
        (45, 150),
        (12, 60),
        (60, 160),
        (28, 90),
        (20, 120),
        (18, 90),
        (40, 200),
        (15, 100),
    ];
    let names = (0..texts.len())
        .map(|place| format!("/{}/{place}.txt", if place < 5 { "a" } else { "b" }))
        .collect::<Vec<_>>();
    let sources = names
        .iter()
        .map(|name| (name.as_str(), "Tree tree river runs"))
        .collect::<Vec<_>>();
    let mut corpus = corpus_for(&sources);
    for (id, (nouns, tokens)) in texts.into_iter().enumerate() {
        // The river is in every text of the first group and in none of the second.
        let river = if id < 5 { 5 } else { 0 };
        add_document_annotations(
            &mut corpus,
            id,
            &[
                ("Tree", "tree", UniversalPos::Noun, 2),
                ("tree", "tree", UniversalPos::Noun, nouns - 2 - river),
                ("river", "river", UniversalPos::Noun, river),
                ("runs", "run", UniversalPos::Verb, tokens - nouns),
            ],
        );
    }
    corpus
}

fn query() -> KeynessPartsQuery {
    KeynessPartsQuery {
        a: select(vec![0, 1, 2, 3, 4]),
        b: None,
    }
}

#[test]
fn the_t_distribution_agrees_with_scipy() {
    for (t, freedom, p) in [
        (2.0, 5.0, 0.101_939_478_829_858_35),
        (0.5, 30.0, 0.620_723_004_885_127_2),
        (4.1, 12.3, 0.001_400_529_846_364_797_2),
    ] {
        assert!((student_p(t, freedom) - p).abs() < 1e-11);
    }
    assert!((student_p(10.0, 60.0) / 2.137_685_914_674_084_5e-14 - 1.0).abs() < 1e-8);
    for (freedom, limit) in [
        (1.5, 6.016_663_104_427_929),
        (3.0, 3.182_446_305_283_708),
        (60.0, 2.000_297_822_014_260_4),
    ] {
        assert!((student_limit(freedom) - limit).abs() < 1e-8);
    }
}

#[test]
fn ratio_and_interval_leave_out_one_text_at_a_time() {
    let result = query_keyness_parts(&corpus(), &query()).unwrap();
    assert_eq!((result.a.texts, result.a.tokens), (5, 560));
    assert_eq!((result.b.texts, result.b.tokens), (4, 510));
    assert_close(result.a.longest_share, 160.0 / 560.0);
    assert_eq!(result.compared, 2);
    let nouns = &result.rows[0];
    assert_eq!(
        (nouns.upos, nouns.a, nouns.b),
        (UniversalPos::Noun, 175, 93)
    );
    // Reference values of NumPy and SciPy.
    for (value, reference) in [
        (nouns.expected, 102.117_647_058_823_52),
        (nouns.ratio.unwrap(), 1.713_709_677_419_355),
        (nouns.low.unwrap(), 1.316_608_366_071_121_2),
        (nouns.high.unwrap(), 2.230_580_432_391_167),
    ] {
        assert!((value - reference).abs() < 1e-7, "{value} {reference}");
    }
    // Corrected over the two parts of speech.
    assert!((nouns.adjusted_p.unwrap() - 0.003_791_026_414_511_934_6).abs() < 1e-9);
    assert!(!nouns.is_key);
}

#[test]
fn differences_sum_to_zero_and_share_the_evidence_of_the_ratio() {
    let result = query_keyness_parts(&corpus(), &query()).unwrap();
    assert!(
        result
            .rows
            .iter()
            .map(|row| row.difference)
            .sum::<f64>()
            .abs()
            < 1e-9
    );
    for row in &result.rows {
        let above = row.low.unwrap() > 1.0;
        let below = row.high.unwrap() < 1.0;
        assert_eq!(above, row.difference_low.unwrap() > 0.0);
        assert_eq!(below, row.difference_high.unwrap() < 0.0);
    }
}

#[test]
fn the_words_of_a_part_add_up_to_its_difference() {
    let corpus = corpus();
    let part = query_keyness_part(
        &corpus,
        &KeynessPartQuery {
            comparison: query(),
            upos: UniversalPos::Noun,
        },
    )
    .unwrap();
    assert_eq!(part.a.len(), 5);
    assert_eq!((part.a[1].occurrences, part.a[1].tokens), (45, 150));
    // The two spellings of tree are one word.
    let words = part
        .more
        .iter()
        .map(|w| (w.word.as_str(), w.a, w.b))
        .collect::<Vec<_>>();
    assert_eq!(words, [("tree", 150, 93), ("river", 25, 0)]);
    assert!(part.fewer.is_empty());
    let nouns = query_keyness_parts(&corpus, &query()).unwrap().rows[0].difference;
    let sum = part.more.iter().map(|word| word.difference).sum::<f64>();
    assert_close(sum, nouns);
}

#[test]
fn a_part_in_a_single_text_has_no_interval() {
    let mut corpus = corpus();
    let river = corpus
        .surface_terms
        .iter()
        .position(|term| term.token == "river")
        .unwrap();
    let mut entry = corpus.documents[0].annotated_term_counts[2].clone();
    assert_eq!(entry.surface_term_id as usize, river);
    entry.upos = UniversalPos::Intj;
    entry.count = 40;
    corpus.documents[0].annotated_term_counts.push(entry);
    let result = query_keyness_parts(&corpus, &query()).unwrap();
    let row = result
        .rows
        .iter()
        .find(|row| row.upos == UniversalPos::Intj)
        .unwrap();
    assert_eq!(
        (row.ratio, row.low, row.adjusted_p, row.is_key),
        (None, None, None, false)
    );
    assert!(row.difference > 0.0);
}

#[test]
fn groups_that_cannot_be_compared_say_why() {
    let mut corpus = corpus();
    let ask = |corpus: &AnalysisCorpus, a: Vec<usize>, b: Option<Vec<usize>>| {
        query_keyness_parts(
            corpus,
            &KeynessPartsQuery {
                a: select(a),
                b: b.map(select),
            },
        )
        .unwrap_err()
    };
    assert_eq!(
        ask(&corpus, vec![0, 1], Some(vec![1, 2])),
        "The two groups must not share texts."
    );
    assert_eq!(
        ask(&corpus, vec![0], None),
        "Each group needs at least two texts."
    );
    corpus.documents[7].annotation_available = false;
    assert_eq!(
        ask(&corpus, vec![0, 1], None),
        "Parts of speech need an annotated corpus."
    );
}

#[test]
fn adjusted_values_remain_available_while_marks_are_withheld() {
    for (size_a, size_b) in [(19, 20), (20, 19), (20, 20), (21, 25)] {
        let names = (0..size_a + size_b + 2)
            .map(|id| format!("/{id:03}.txt"))
            .collect::<Vec<_>>();
        let sources = names
            .iter()
            .enumerate()
            .map(|(id, name)| {
                (
                    name.as_str(),
                    if id < size_a + size_b {
                        "tree runs"
                    } else {
                        "!?..."
                    },
                )
            })
            .collect::<Vec<_>>();
        let mut corpus = corpus_for(&sources);
        for id in 0..size_a + size_b {
            let nouns = if id < size_a {
                75 + id % 5
            } else {
                20 + id % 5
            };
            add_document_annotations(
                &mut corpus,
                id,
                &[
                    ("tree", "tree", UniversalPos::Noun, nouns as u64),
                    ("runs", "run", UniversalPos::Verb, (100 - nouns) as u64),
                ],
            );
        }
        for id in [size_a + size_b, size_a + size_b + 1] {
            corpus.documents[id].annotation_available = true;
            assert!(corpus.documents[id].annotated_term_counts.is_empty());
        }
        let result = query_keyness_parts(
            &corpus,
            &KeynessPartsQuery {
                a: select((0..size_a).collect()),
                b: Some(select((size_a..size_a + size_b).collect())),
            },
        )
        .unwrap();
        let nouns = result
            .rows
            .iter()
            .find(|row| row.upos == UniversalPos::Noun)
            .unwrap();
        assert!(nouns.adjusted_p.unwrap() < super::super::KEY_THRESHOLD);
        assert!(!result.test_available);
        assert!(!nouns.is_key);
        assert!(nouns.low.is_some());
        let with_empty = query_keyness_parts(
            &corpus,
            &KeynessPartsQuery {
                a: select((0..size_a).chain([size_a + size_b]).collect()),
                b: Some(select(
                    (size_a..size_a + size_b)
                        .chain([size_a + size_b + 1])
                        .collect(),
                )),
            },
        )
        .unwrap();
        assert_eq!(with_empty.rows, result.rows);
        assert_eq!(
            (with_empty.a.texts, with_empty.a.contributing_texts),
            (size_a + 1, size_a)
        );
        assert_eq!(
            (with_empty.b.texts, with_empty.b.contributing_texts),
            (size_b + 1, size_b)
        );
    }
}

#[test]
fn zero_exposure_texts_do_not_change_the_estimates() {
    let mut corpus = corpus();
    // Use two selected annotation-available texts with no annotated parts.
    for id in [0, 5] {
        corpus.documents[id].annotated_term_counts.clear();
    }
    let a = vec![1, 2, 3, 4];
    let b = vec![6, 7, 8];
    let ask = |a, b| {
        query_keyness_parts(
            &corpus,
            &KeynessPartsQuery {
                a: select(a),
                b: Some(select(b)),
            },
        )
        .unwrap()
    };
    let original = ask(a.clone(), b.clone());
    for (add_a, add_b) in [(true, false), (false, true), (true, true)] {
        let mut a = a.clone();
        let mut b = b.clone();
        if add_a {
            a.push(0);
        }
        if add_b {
            b.push(5);
        }
        let extended = ask(a, b);
        assert_eq!(extended.rows, original.rows);
        assert_eq!(extended.compared, original.compared);
        assert_eq!(extended.test_available, original.test_available);
        assert_eq!(extended.a.contributing_texts, 4);
        assert_eq!(extended.b.contributing_texts, 3);
        assert_eq!(extended.a.texts, 4 + usize::from(add_a));
        assert_eq!(extended.b.texts, 3 + usize::from(add_b));
        assert_eq!(extended.a.tokens, original.a.tokens);
        assert_eq!(extended.b.tokens, original.b.tokens);
        assert_eq!(extended.a.longest_share, original.a.longest_share);
        assert_eq!(extended.b.longest_share, original.b.longest_share);
    }
}

#[test]
fn equal_integer_rates_have_exact_zero_difference() {
    for (a, b, ta, tb) in [
        (29, 29, 100, 100),
        (29, 87, 100, 300),
        (87, 29, 300, 100),
        (0, 0, 100, 300),
    ] {
        let (expected, difference, ratio) = rate_difference(a, b, ta, tb);
        assert_eq!(expected, a as f64);
        assert_eq!(difference.to_bits(), 0.0f64.to_bits());
        assert_eq!(ratio, (a > 0).then_some(1.0));
    }
    let (_, difference, _) = rate_difference(u64::MAX - 1, u64::MAX - 2, u64::MAX, u64::MAX - 1);
    assert!(difference > 0.0);
    let (_, reverse, _) = rate_difference(u64::MAX - 2, u64::MAX - 1, u64::MAX - 1, u64::MAX);
    assert!(reverse < 0.0);
}

#[test]
fn equal_annotated_classes_and_words_have_no_direction() {
    let corpus_paths = ["/a/0.txt", "/a/1.txt", "/b/0.txt", "/b/1.txt"];
    let sources = corpus_paths.map(|path| (path, "Tree runs"));
    let mut corpus = corpus_for(&sources);
    for id in 0..4 {
        add_document_annotations(
            &mut corpus,
            id,
            &[
                ("Tree", "tree", UniversalPos::Noun, 29),
                ("runs", "run", UniversalPos::Verb, 71),
            ],
        );
    }
    let comparison = KeynessPartsQuery {
        a: select(vec![0, 1]),
        b: None,
    };
    let answer = query_keyness_parts(&corpus, &comparison).unwrap();
    for row in &answer.rows {
        assert_eq!(row.difference, 0.0);
        assert_eq!(row.expected, row.a as f64);
        assert_eq!(row.ratio, Some(1.0));
    }
    let detail = query_keyness_part(
        &corpus,
        &KeynessPartQuery {
            comparison,
            upos: UniversalPos::Noun,
        },
    )
    .unwrap();
    assert!(detail.more.is_empty() && detail.fewer.is_empty());
}
