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
    assert!(nouns.is_key);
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
