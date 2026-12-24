use super::*;
use crate::analysis::concordance::{
    ConcordanceBackend, ConcordanceDocument, ConcordancePhase, ConcordanceQuery, ConcordanceResult,
    ConcordanceSearchContext, search_concordance_index,
};
use crate::analysis::test_support::*;
use crate::text::tokenisation::TokenizationConfig;
use std::cmp::Ordering;
use std::time::Instant;

const KEYS: [ConcordanceSortKey; 7] = [
    ConcordanceSortKey::Node,
    ConcordanceSortKey::Left1,
    ConcordanceSortKey::Left2,
    ConcordanceSortKey::Left3,
    ConcordanceSortKey::Right1,
    ConcordanceSortKey::Right2,
    ConcordanceSortKey::Right3,
];

/// Every order of one, two and three different keys, and corpus order.
fn every_order() -> Vec<Vec<ConcordanceSortKey>> {
    let mut orders = vec![vec![ConcordanceSortKey::FilePosition]];
    for first in KEYS {
        orders.push(vec![first]);
        for second in KEYS.into_iter().filter(|key| *key != first) {
            orders.push(vec![first, second]);
            for third in KEYS
                .into_iter()
                .filter(|key| *key != first && *key != second)
            {
                orders.push(vec![first, second, third]);
            }
        }
    }
    orders
}

/// A generator of its own keeps the texts the same on every computer.
struct Random(u64);

impl Random {
    fn below(&mut self, bound: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % bound as u64) as usize
    }
}

fn random_documents(seed: u64) -> Vec<ConcordanceDocument> {
    const WORDS: [&str; 10] = [
        "a",
        "A",
        "b",
        "B",
        "c",
        "é",
        "É",
        "don't",
        "Don\u{2019}t",
        "ab",
    ];
    let mut random = Random(seed);
    (0..9)
        .map(|index| {
            let length = [0, 1, 4, 25, 40, 40][random.below(6)];
            let words = (0..length)
                .map(|_| WORDS[random.below(WORDS.len())])
                .collect::<Vec<_>>();
            // A text without words still belongs to the selection.
            let text = if words.is_empty() {
                "...".to_string()
            } else {
                words.join(" ")
            };
            concordance_document(index, &format!("{index}.txt"), &text)
        })
        .collect()
}

/// The key of a word as the reader sees it: apostrophes are one, and case counts when asked.
fn plain_key(word: &str, case_sensitive: bool) -> String {
    let word = word.replace('\u{2019}', "'");
    if case_sensitive {
        word
    } else {
        word.to_lowercase()
    }
}

/// Lines as text and token, found and sorted without the index.
fn plain_lines(documents: &[ConcordanceDocument], query: &ConcordanceQuery) -> Vec<(usize, usize)> {
    let node = query.query.split(' ').collect::<Vec<_>>();
    let filter_window = query
        .context_filter_window_tokens
        .unwrap_or(query.window_tokens);
    let mut lines = Vec::new();
    for document in documents {
        if !query.selection.all_documents && !query.selection.ids.contains(&document.document_index)
        {
            continue;
        }
        let words = document
            .text
            .split(' ')
            .filter(|word| *word != "...")
            .collect::<Vec<_>>();
        let keys = words
            .iter()
            .map(|word| plain_key(word, query.case_sensitive))
            .collect::<Vec<_>>();
        for token in 0..words.len().saturating_sub(node.len() - 1) {
            let end = token + node.len();
            if !keys[token..end]
                .iter()
                .zip(&node)
                .all(|(key, word)| *key == plain_key(word, query.case_sensitive))
            {
                continue;
            }
            if let Some(filter) = &query.context_filter {
                let filter = plain_key(filter, query.case_sensitive);
                let left = &keys[token.saturating_sub(filter_window)..token];
                let right = &keys[end..(end + filter_window).min(keys.len())];
                let found = match query.context_filter_direction {
                    ConcordanceContextFilterDirection::Left => left.contains(&filter),
                    ConcordanceContextFilterDirection::Right => right.contains(&filter),
                    ConcordanceContextFilterDirection::Both => {
                        left.contains(&filter) || right.contains(&filter)
                    }
                };
                if !found {
                    continue;
                }
            }
            let neighbour = |distance: isize| {
                let index = if distance < 0 {
                    token.checked_add_signed(distance)
                } else {
                    Some(end + distance as usize - 1)
                };
                index.and_then(|index| keys.get(index)).cloned()
            };
            let sort_values = query
                .sort_keys
                .iter()
                .map(|key| match key {
                    ConcordanceSortKey::FilePosition => None,
                    ConcordanceSortKey::Node => Some(
                        words[token..end]
                            .iter()
                            .map(|word| plain_key(word, true))
                            .collect::<Vec<_>>()
                            .join(" "),
                    ),
                    ConcordanceSortKey::Left1 => neighbour(-1),
                    ConcordanceSortKey::Left2 => neighbour(-2),
                    ConcordanceSortKey::Left3 => neighbour(-3),
                    ConcordanceSortKey::Right1 => neighbour(1),
                    ConcordanceSortKey::Right2 => neighbour(2),
                    ConcordanceSortKey::Right3 => neighbour(3),
                })
                .collect::<Vec<_>>();
            lines.push((sort_values, document.document_index, token));
        }
    }
    lines.sort_by(|left, right| {
        left.0
            .iter()
            .zip(&right.0)
            .map(|(left, right)| match (left, right) {
                (Some(left), Some(right)) => left.cmp(right),
                // A line without the word comes after those that have it.
                (left, right) => right.is_some().cmp(&left.is_some()),
            })
            .find(|order| *order != Ordering::Equal)
            .unwrap_or(Ordering::Equal)
            .then_with(|| (left.1, left.2).cmp(&(right.1, right.2)))
    });
    lines
        .into_iter()
        .map(|(_, document, token)| (document, token))
        .collect()
}

fn page_lines(result: &ConcordanceResult) -> Vec<(usize, usize)> {
    result
        .rows
        .as_ref()
        .unwrap()
        .iter()
        .map(|row| (row.document_index, row.token_index))
        .collect()
}

fn queries() -> Vec<ConcordanceQuery> {
    let base = |text: &str| ConcordanceQuery {
        include_distribution: false,
        window_tokens: 20,
        limit: 7,
        ..concordance_query(text)
    };
    let some_texts = AnalysisDocumentSelection {
        all_documents: false,
        ids: vec![1, 3, 4],
        excluded_ids: Vec::new(),
    };
    let mut queries = vec![
        base("a"),
        base("a b"),
        base("a a"),
        base("a b c"),
        base("missing"),
        ConcordanceQuery {
            selection: some_texts,
            ..base("a")
        },
    ];
    for (direction, window) in [
        (ConcordanceContextFilterDirection::Left, Some(1)),
        (ConcordanceContextFilterDirection::Right, Some(1)),
        (ConcordanceContextFilterDirection::Both, Some(3)),
        (ConcordanceContextFilterDirection::Both, None),
    ] {
        queries.push(ConcordanceQuery {
            context_filter: Some("don't".to_string()),
            context_filter_direction: direction,
            context_filter_window_tokens: window,
            ..base("a")
        });
    }
    let with_case = queries.clone().into_iter().map(|query| ConcordanceQuery {
        case_sensitive: true,
        ..query
    });
    queries.iter().cloned().chain(with_case).collect()
}

#[test]
fn every_page_of_every_order_equals_a_plain_sort() {
    for seed in [3, 71, 90_210] {
        let documents = random_documents(seed);
        let mut context = ConcordanceSearchContext::default();
        let mut lines_checked = 0;
        for mut query in queries() {
            for sort_keys in every_order() {
                query.sort_keys = sort_keys;
                let expected = plain_lines(&documents, &query);
                for offset in (0..=expected.len()).step_by(query.limit) {
                    query.offset = offset;
                    let page = routed_concordance_for(
                        &documents,
                        &query,
                        &mut context,
                        ConcordanceBackend::Index,
                    )
                    .unwrap()
                    .result;
                    assert_eq!(page.total_hits, expected.len());
                    let end = (offset + query.limit).min(expected.len());
                    assert_eq!(page_lines(&page), expected[offset..end], "{query:?}");
                    lines_checked += end - offset;
                }
            }
        }
        assert!(lines_checked > 10_000, "{lines_checked}");
        assert_eq!(context.index_build_count(), 1);
    }
}

#[test]
fn the_scan_gives_the_same_pages_as_the_index() {
    let documents = random_documents(12);
    let mut context = ConcordanceSearchContext::default();
    for query in queries() {
        for (index, sort_keys) in every_order().into_iter().enumerate().step_by(5) {
            let query = ConcordanceQuery {
                sort_keys,
                offset: index % 9,
                ..query.clone()
            };
            let [scan, indexed] =
                [ConcordanceBackend::Scan, ConcordanceBackend::Index].map(|backend| {
                    routed_concordance_for(&documents, &query, &mut context, backend)
                        .unwrap()
                        .result
                });
            assert_eq!(indexed, scan, "{query:?}");
        }
    }
}

fn index_of(documents: &[ConcordanceDocument]) -> ConcordanceIndex {
    let mut context = ConcordanceSearchContext::default();
    let resolve = |index: usize| documents.get(index).cloned();
    context
        .index_for_provider(
            documents.len(),
            &TokenizationConfig::default(),
            &CancellationToken::new(),
            resolve,
            |_| {},
        )
        .unwrap()
        .0
}

use crate::analysis::concordance::{ConcordanceExecutionStats, ConcordanceIndex};

fn search(
    index: &ConcordanceIndex,
    documents: &[ConcordanceDocument],
    query: &ConcordanceQuery,
    cancellation: &CancellationToken,
) -> Result<(ConcordanceResult, ConcordanceExecutionStats), ConcordanceError> {
    search_concordance_index(
        index,
        query,
        &TokenizationConfig::default(),
        cancellation,
        |document| documents.get(document).cloned(),
        |_| {},
    )
}

/// About 300,000 occurrences of `the` among 40 texts of different lengths, with neighbours that
/// repeat.
fn frequent_word_documents() -> Vec<ConcordanceDocument> {
    let mut random = Random(2_026);
    (0..40)
        .map(|index| {
            let mut text = String::new();
            for _ in 0..5_000 + index * 128 {
                text.push_str(["the ", "The ", "the "][random.below(3)]);
                text.push_str(&format!("w{} v{} ", random.below(400), random.below(90)));
            }
            concordance_document(index, &format!("{index}.txt"), &text)
        })
        .collect()
}

#[test]
fn first_middle_and_last_pages_of_a_frequent_word_are_reached_in_every_order() {
    let documents = frequent_word_documents();
    let index = index_of(&documents);
    let cancellation = CancellationToken::new();
    for sort_keys in [
        vec![ConcordanceSortKey::FilePosition],
        vec![ConcordanceSortKey::Left1, ConcordanceSortKey::Node],
        vec![
            ConcordanceSortKey::Right1,
            ConcordanceSortKey::Right2,
            ConcordanceSortKey::Right3,
        ],
    ] {
        let mut query = ConcordanceQuery {
            sort_keys,
            window_tokens: 20,
            include_distribution: false,
            ..concordance_query("the")
        };
        let started = Instant::now();
        let (first, stats) = search(&index, &documents, &query, &cancellation).unwrap();
        let first_elapsed = started.elapsed();
        assert!(first.total_hits > 250_000);
        assert!(stats.candidate_traversals <= 1);

        let expected = plain_lines(&documents, &query);
        assert_eq!(first.total_hits, expected.len());
        assert_eq!(page_lines(&first), expected[..100]);
        for offset in [expected.len() / 2, expected.len() - 100] {
            query.offset = offset;
            let started = Instant::now();
            let (page, stats) = search(&index, &documents, &query, &cancellation).unwrap();
            eprintln!(
                "{:?}: first page {first_elapsed:?}, page at {offset} {:?}",
                query.sort_keys,
                started.elapsed()
            );
            assert_eq!(page_lines(&page), expected[offset..offset + 100]);
            assert_eq!(
                stats.candidate_traversals, 0,
                "a later page is read from the order that was kept"
            );
        }
    }
    // Four bytes for each line of three orders, and the ranks and counts beside them.
    let lines = 3 * 4 * 300_000;
    assert!(index.retained_order_bytes() > lines as u64 / 2);
    assert!(index.retained_order_bytes() < lines as u64 * 2);
}

#[test]
fn a_cancelled_search_leaves_the_former_order_usable() {
    let documents = frequent_word_documents();
    let index = index_of(&documents);
    let query = ConcordanceQuery {
        sort_keys: vec![ConcordanceSortKey::Right1],
        ..concordance_query("the")
    };
    let (before, _) = search(&index, &documents, &query, &CancellationToken::new()).unwrap();
    let kept_bytes = index.retained_order_bytes();

    let cancelled = CancellationToken::new();
    let other = ConcordanceQuery {
        case_sensitive: true,
        ..query.clone()
    };
    let mut reported = Vec::new();
    let error = search_concordance_index(
        &index,
        &other,
        &TokenizationConfig::default(),
        &cancelled,
        |_| panic!("a cancelled search reads no page"),
        |progress| {
            reported.push(progress.files_done);
            if progress.files_done == 5 {
                cancelled.cancel();
            }
        },
    )
    .unwrap_err();

    assert_eq!(error, ConcordanceError::Index(SurfaceIndexError::Cancelled));
    assert!(error.prevents_unbounded_scan_fallback());
    assert!(reported.last().is_some_and(|text| *text < documents.len()));
    assert_eq!(index.retained_order_bytes(), kept_bytes);
    let (after, stats) = search(&index, &documents, &query, &CancellationToken::new()).unwrap();
    assert_eq!(after, before);
    assert_eq!(stats.candidate_traversals, 0);
}

#[test]
fn a_search_reports_the_texts_it_has_read() {
    let documents = random_documents(3);
    let index = index_of(&documents);
    let mut reported = Vec::new();
    search_concordance_index(
        &index,
        &concordance_query("a"),
        &TokenizationConfig::default(),
        &CancellationToken::new(),
        |document| documents.get(document).cloned(),
        |progress| {
            assert_eq!(progress.current_phase, ConcordancePhase::Searching);
            assert_eq!(progress.files_total, documents.len());
            reported.push(progress.files_done);
        },
    )
    .unwrap();

    assert_eq!(reported.first(), Some(&0));
    assert_eq!(reported.last(), Some(&documents.len()));
    assert!(reported.is_sorted());
}

#[test]
fn building_an_index_reports_each_text_and_stops_when_cancelled() {
    let documents = random_documents(3);
    let mut context = ConcordanceSearchContext::default();
    let cancellation = CancellationToken::new();
    let mut reported = Vec::new();
    let error = context
        .index_for_provider(
            documents.len(),
            &TokenizationConfig::default(),
            &cancellation,
            |index| documents.get(index).cloned(),
            |progress| {
                reported.push(progress.files_done);
                if progress.files_done == 2 {
                    cancellation.cancel();
                }
            },
        )
        .unwrap_err();

    assert_eq!(error, ConcordanceError::Index(SurfaceIndexError::Cancelled));
    assert_eq!(reported, [0, 1, 2]);
    assert_eq!(context.index_build_count(), 0);
}

#[test]
fn a_new_index_starts_without_orders() {
    let documents = random_documents(3);
    let mut context = ConcordanceSearchContext::default();
    let query = concordance_query("a");
    let search = |context: &mut ConcordanceSearchContext, documents: &[ConcordanceDocument]| {
        routed_concordance_for(documents, &query, context, ConcordanceBackend::Index).unwrap()
    };
    let config = TokenizationConfig::default();
    assert_eq!(
        search(&mut context, &documents)
            .execution_stats
            .candidate_traversals,
        1
    );
    assert_eq!(
        search(&mut context, &documents)
            .execution_stats
            .candidate_traversals,
        0
    );
    let former =
        std::sync::Arc::downgrade(&context.index_for(&documents, &config).unwrap().0.orders);

    let mut changed = documents.clone();
    changed[0].text.push_str(" a");
    let rebuilt = search(&mut context, &changed);
    assert!(rebuilt.index_rebuilt);
    assert_eq!(rebuilt.execution_stats.candidate_traversals, 1);
    assert_eq!(
        rebuilt.result.total_hits,
        plain_lines(&changed, &query).len()
    );
    assert!(former.upgrade().is_none(), "the former orders are freed");
}

#[test]
fn the_kept_orders_stay_within_their_number_and_their_bytes() {
    let documents = random_documents(3);
    let index = index_of(&documents);
    for sort_keys in every_order().into_iter().take(20) {
        let query = ConcordanceQuery {
            sort_keys,
            ..concordance_query("a")
        };
        search(&index, &documents, &query, &CancellationToken::new()).unwrap();
        assert!(index.orders.count() <= MAX_RETAINED_ORDERS);
    }
    assert_eq!(index.orders.count(), MAX_RETAINED_ORDERS);

    let limits = |bytes| SurfaceIndexResourceLimits {
        max_retained_order_bytes: bytes,
        ..SurfaceIndexResourceLimits::conservative()
    };
    let order = |positions: usize| {
        Arc::new(RetainedOrder {
            question: OccurrenceQuestion {
                query_keys: vec![positions.to_string()],
                case_sensitive: false,
                selection: AnalysisDocumentSelection::default(),
                filter: None,
            },
            sort_keys: vec![ConcordanceSortKey::FilePosition],
            positions: vec![0; positions],
            document_counts: Vec::new(),
        })
    };
    let orders = RetainedOrders::default();
    orders.insert(order(10), limits(100));
    orders.insert(order(11), limits(100));
    assert_eq!((orders.count(), orders.bytes()), (2, 84));
    orders.insert(order(12), limits(100));
    assert_eq!((orders.count(), orders.bytes()), (2, 92));
    assert_eq!(
        admit_order(26, 4, 100),
        Err(ConcordanceError::Index(
            SurfaceIndexError::RetainedOrderExceedsBudget {
                requested_bytes: 104,
                limit_bytes: 100,
            }
        ))
    );
    assert_eq!(admit_order(25, 4, 100), Ok(()));
}
