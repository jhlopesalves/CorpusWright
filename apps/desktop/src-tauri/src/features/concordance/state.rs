use crate::runtime::identity::{IndexIdentity, ProjectRootIdentity};
use crate::runtime::sync::{lock_recover, lock_recover_with};
use corpuswright_core::CancellationToken;
use corpuswright_core::analysis::{
    AnalysisDocumentSelection, ConcordanceCollocationAggregate,
    ConcordanceCollocationAggregationSignature, ConcordanceSearchContext,
};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

const COLLOCATION_CACHE_RESOURCE: &str = "concordance collocation cache";
const INDEX_CONTEXT_RESOURCE: &str = "concordance index context";
const JOBS_RESOURCE: &str = "concordance jobs";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ConcordanceCollocationCacheKey {
    pub(crate) index: IndexIdentity,
    pub(crate) project_root: Option<ProjectRootIdentity>,
    pub(crate) selection: AnalysisDocumentSelection,
    pub(crate) aggregation: ConcordanceCollocationAggregationSignature,
}

pub(crate) struct ConcordanceCollocationCache {
    // Last-one cache for the expensive corpus scan. Presentation filters are
    // intentionally excluded from the key so measure/sort/floor changes reuse it.
    pub(crate) inner: Mutex<
        Option<(
            ConcordanceCollocationCacheKey,
            Arc<ConcordanceCollocationAggregate>,
        )>,
    >,
}

impl ConcordanceCollocationCache {
    pub(crate) fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    pub(crate) fn get(
        &self,
        key: &ConcordanceCollocationCacheKey,
    ) -> Option<Arc<ConcordanceCollocationAggregate>> {
        let inner = lock_recover(&self.inner, COLLOCATION_CACHE_RESOURCE);
        inner
            .as_ref()
            .and_then(|(cached_key, aggregate)| (cached_key == key).then(|| Arc::clone(aggregate)))
    }

    pub(crate) fn insert(
        &self,
        key: ConcordanceCollocationCacheKey,
        aggregate: Arc<ConcordanceCollocationAggregate>,
    ) {
        *lock_recover(&self.inner, COLLOCATION_CACHE_RESOURCE) = Some((key, aggregate));
    }

    pub(crate) fn clear(&self) {
        *lock_recover(&self.inner, COLLOCATION_CACHE_RESOURCE) = None;
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ConcordanceIndexContextKey {
    pub(crate) index: IndexIdentity,
}

pub(crate) struct ConcordanceIndexContextEntry {
    pub(crate) key: ConcordanceIndexContextKey,
    pub(crate) context: ConcordanceSearchContext,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ConcordanceDefaultIndexFailureState {
    RetryPending,
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ConcordanceDefaultIndexFailure {
    pub(crate) key: ConcordanceIndexContextKey,
    pub(crate) state: ConcordanceDefaultIndexFailureState,
}

#[derive(Default)]
pub(crate) struct ConcordanceIndexContextCache {
    pub(crate) entry: Option<ConcordanceIndexContextEntry>,
    pub(crate) default_index_failure: Option<ConcordanceDefaultIndexFailure>,
    pub(crate) document_languages: Option<(ConcordanceIndexContextKey, Vec<Option<String>>)>,
    pub(crate) cache_root: Option<PathBuf>,
}

/// The words that a concordance request looks for, and the texts it looks in.
///
/// The lines, the collocates and the profile of one node run side by side. A request for another
/// node replaces them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ConcordanceNode {
    pub(crate) index: ConcordanceIndexContextKey,
    pub(crate) query: String,
    pub(crate) case_sensitive: bool,
    pub(crate) selection: AnalysisDocumentSelection,
}

#[derive(Default)]
struct RunningConcordanceJobs {
    node: Option<ConcordanceNode>,
    query: CancellationToken,
    index: CancellationToken,
}

/// Cancellation of the running concordance requests.
///
/// It has a lock of its own, because the lock of the index is held while an index is built and a
/// cancellation must reach the job that holds it.
#[derive(Default)]
pub(crate) struct ConcordanceJobs {
    running: Mutex<RunningConcordanceJobs>,
}

impl ConcordanceJobs {
    /// Returns the token of a node, and cancels the requests of any other node.
    ///
    /// An index that is being built serves every node of its corpus, so only a request for another
    /// corpus stops it.
    pub(crate) fn begin(&self, node: ConcordanceNode) -> CancellationToken {
        let mut running = lock_recover(&self.running, JOBS_RESOURCE);
        if running.node.as_ref() != Some(&node) || running.query.is_cancelled() {
            running.query.cancel();
            running.query = CancellationToken::new();
        }
        if running
            .node
            .as_ref()
            .is_some_and(|former| former.index != node.index)
        {
            running.index.cancel();
        }
        if running.index.is_cancelled() {
            running.index = CancellationToken::new();
        }
        running.node = Some(node);
        running.query.clone()
    }

    /// The token of the index that the running requests wait for.
    pub(crate) fn index_token(&self) -> CancellationToken {
        lock_recover(&self.running, JOBS_RESOURCE).index.clone()
    }

    pub(crate) fn cancel(&self) {
        let running = lock_recover(&self.running, JOBS_RESOURCE);
        running.query.cancel();
        running.index.cancel();
    }
}

#[derive(Default)]
pub(crate) struct ConcordanceIndexContext {
    pub(crate) cache: Mutex<ConcordanceIndexContextCache>,
    pub(crate) jobs: ConcordanceJobs,
}

pub(crate) type ConcordanceIndexContextHandle = Arc<ConcordanceIndexContext>;

pub(crate) fn lock_index_context(
    handle: &ConcordanceIndexContextHandle,
) -> MutexGuard<'_, ConcordanceIndexContextCache> {
    lock_recover_with(&handle.cache, INDEX_CONTEXT_RESOURCE, |cache| {
        // Discard any warm index context that may have been left half-mutated by a panic.
        cache.entry = None;
    })
}

pub(crate) struct ConcordanceIndexContextState {
    pub(crate) inner: ConcordanceIndexContextHandle,
}

impl ConcordanceIndexContextState {
    pub(crate) fn new(cache_root: Option<PathBuf>) -> Self {
        Self {
            inner: Arc::new(ConcordanceIndexContext {
                cache: Mutex::new(ConcordanceIndexContextCache {
                    cache_root,
                    ..ConcordanceIndexContextCache::default()
                }),
                jobs: ConcordanceJobs::default(),
            }),
        }
    }

    pub(crate) fn context_handle(&self) -> ConcordanceIndexContextHandle {
        Arc::clone(&self.inner)
    }

    pub(crate) fn cancel(&self) {
        self.inner.jobs.cancel();
    }

    /// Drops the index with the orders kept for it, and stops the requests that use them.
    pub(crate) fn clear(&self) {
        // A build that holds the lock ends as soon as it is cancelled.
        self.cancel();
        let mut inner = lock_index_context(&self.inner);
        let cache_root = inner.cache_root.clone();
        *inner = ConcordanceIndexContextCache {
            cache_root,
            ..ConcordanceIndexContextCache::default()
        };
    }
}

impl ConcordanceIndexContextCache {
    pub(crate) fn set_document_languages(
        &mut self,
        key: &ConcordanceIndexContextKey,
        languages: Vec<Option<String>>,
    ) {
        self.document_languages = Some((key.clone(), languages));
    }

    pub(crate) fn default_index_disabled_for(&self, key: &ConcordanceIndexContextKey) -> bool {
        self.default_index_failure.as_ref().is_some_and(|failure| {
            failure.key == *key && failure.state == ConcordanceDefaultIndexFailureState::Disabled
        })
    }

    pub(crate) fn clear_default_index_failure_for(&mut self, key: &ConcordanceIndexContextKey) {
        if self
            .default_index_failure
            .as_ref()
            .is_some_and(|failure| failure.key == *key)
        {
            self.default_index_failure = None;
        }
    }

    pub(crate) fn record_default_index_error(
        &mut self,
        key: &ConcordanceIndexContextKey,
    ) -> ConcordanceDefaultIndexFailureState {
        if self
            .entry
            .as_ref()
            .is_some_and(|cached_entry| cached_entry.key == *key)
        {
            self.entry = None;
        }

        let next_state = if self.default_index_failure.as_ref().is_some_and(|failure| {
            failure.key == *key
                && failure.state == ConcordanceDefaultIndexFailureState::RetryPending
        }) {
            ConcordanceDefaultIndexFailureState::Disabled
        } else {
            ConcordanceDefaultIndexFailureState::RetryPending
        };
        self.default_index_failure = Some(ConcordanceDefaultIndexFailure {
            key: key.clone(),
            state: next_state.clone(),
        });
        next_state
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use corpuswright_core::analysis::{
        ConcordanceCollocationQuery, ConcordanceCollocationResult,
        concordance_collocation_aggregation_signature,
        query_concordance_collocations_from_aggregate,
    };

    fn collocation_cache_key(
        corpus_version: u64,
        documents_signature: &str,
        selection: AnalysisDocumentSelection,
        query: &str,
        case_sensitive: bool,
    ) -> ConcordanceCollocationCacheKey {
        ConcordanceCollocationCacheKey {
            index: IndexIdentity::from_ipc(corpus_version, "cleaning-v1", documents_signature),
            project_root: Some(ProjectRootIdentity::new("project")),
            selection,
            aggregation: ConcordanceCollocationAggregationSignature {
                query: query.to_string(),
                case_sensitive,
            },
        }
    }

    fn collocation_aggregate(
        signature: ConcordanceCollocationAggregationSignature,
    ) -> ConcordanceCollocationAggregate {
        ConcordanceCollocationAggregate {
            signature,
            candidate_counts: std::collections::HashMap::new(),
            collocate_frequencies: vec![],
            symbols: vec![],
            r1: Default::default(),
            n: 0,
            f_node: 0,
        }
    }

    fn desktop_collocation_query(
        query: &str,
        case_sensitive: bool,
        span: usize,
        direction: corpuswright_core::analysis::ConcordanceCollocationDirection,
    ) -> ConcordanceCollocationQuery {
        ConcordanceCollocationQuery {
            selection: AnalysisDocumentSelection::default(),
            query: query.to_string(),
            case_sensitive,
            span,
            direction,
            min_cooccurrence: 1,
            min_collocate_frequency: 1,
            hide_stopwords: false,
            language: None,
            sort_measure: corpuswright_core::analysis::ConcordanceCollocationMeasure::G2,
            sort_key: corpuswright_core::analysis::ConcordanceCollocationSortKey::Association,
            sort_direction: corpuswright_core::analysis::SortDirection::Desc,
            limit: 100,
        }
    }

    fn query_cached_collocations_for_test(
        cache: &ConcordanceCollocationCache,
        query: &ConcordanceCollocationQuery,
        aggregate: &mut impl FnMut(
            ConcordanceCollocationAggregationSignature,
        ) -> ConcordanceCollocationAggregate,
    ) -> ConcordanceCollocationResult {
        let tokenization_config =
            corpuswright_core::text::tokenisation::TokenizationConfig::default();
        let aggregation =
            concordance_collocation_aggregation_signature(query, &tokenization_config).unwrap();
        let cache_key = ConcordanceCollocationCacheKey {
            index: IndexIdentity::from_ipc(7, "cleaning-v1", "docs-v1"),
            project_root: Some(ProjectRootIdentity::new("project")),
            selection: query.selection.clone(),
            aggregation: aggregation.clone(),
        };
        if let Some(aggregate) = cache.get(&cache_key) {
            return query_concordance_collocations_from_aggregate(&aggregate, query);
        }

        let aggregate = Arc::new(aggregate(aggregation));
        cache.insert(cache_key, Arc::clone(&aggregate));
        query_concordance_collocations_from_aggregate(&aggregate, query)
    }

    #[test]
    fn concordance_collocation_cache_is_keyed_by_aggregation_inputs() {
        let cache = ConcordanceCollocationCache::new();
        let key = collocation_cache_key(
            7,
            "docs-v1",
            AnalysisDocumentSelection::default(),
            "movie",
            false,
        );
        cache.insert(
            key.clone(),
            Arc::new(collocation_aggregate(key.aggregation.clone())),
        );

        assert!(cache.get(&key).is_some());
        let mut other_project = key.clone();
        other_project.project_root = Some(ProjectRootIdentity::new("other-project"));
        assert!(cache.get(&other_project).is_none());
        let mut other_cleaning = key.clone();
        other_cleaning.index.cleaning =
            crate::runtime::identity::CleaningConfigSignature::new("cleaning-v2");
        assert!(cache.get(&other_cleaning).is_none());
        assert!(
            cache
                .get(&collocation_cache_key(
                    7,
                    "docs-v2",
                    AnalysisDocumentSelection::default(),
                    "movie",
                    false,
                ))
                .is_none()
        );
        assert!(
            cache
                .get(&collocation_cache_key(
                    8,
                    "docs-v1",
                    AnalysisDocumentSelection::default(),
                    "movie",
                    false,
                ))
                .is_none()
        );
        assert!(
            cache
                .get(&collocation_cache_key(
                    7,
                    "docs-v1",
                    AnalysisDocumentSelection {
                        all_documents: false,
                        ids: vec![1],
                        excluded_ids: Vec::new(),
                    },
                    "movie",
                    false,
                ))
                .is_none()
        );
        assert!(
            cache
                .get(&collocation_cache_key(
                    7,
                    "docs-v1",
                    AnalysisDocumentSelection::default(),
                    "film",
                    false,
                ))
                .is_none()
        );
        assert!(
            cache
                .get(&collocation_cache_key(
                    7,
                    "docs-v1",
                    AnalysisDocumentSelection::default(),
                    "movie",
                    true,
                ))
                .is_none()
        );
    }

    #[test]
    fn concordance_collocation_cache_shares_and_releases_aggregate_allocations() {
        let cache = ConcordanceCollocationCache::new();
        let key = collocation_cache_key(
            7,
            "docs-v1",
            AnalysisDocumentSelection::default(),
            "movie",
            false,
        );
        let mut owned = collocation_aggregate(key.aggregation.clone());
        owned.symbols.push("candidate".to_string());
        owned.collocate_frequencies.push(11);
        owned.candidate_counts.insert(0, Default::default());
        let aggregate = Arc::new(owned);
        let symbol_ptr = aggregate.symbols[0].as_ptr();
        cache.insert(key.clone(), Arc::clone(&aggregate));

        let first = cache.get(&key).unwrap();
        let second = cache.get(&key).unwrap();
        assert!(Arc::ptr_eq(&aggregate, &first));
        assert!(Arc::ptr_eq(&first, &second));
        assert_eq!(first.symbols[0].as_ptr(), symbol_ptr);
        let strong_count = Arc::strong_count(&aggregate);

        let query = desktop_collocation_query(
            "movie",
            false,
            5,
            corpuswright_core::analysis::ConcordanceCollocationDirection::Both,
        );
        let _ = query_concordance_collocations_from_aggregate(&first, &query);
        assert_eq!(Arc::strong_count(&aggregate), strong_count);
        assert_eq!(first.symbols[0].as_ptr(), symbol_ptr);

        drop(first);
        drop(second);
        let weak = Arc::downgrade(&aggregate);
        drop(aggregate);
        let replacement = Arc::new(collocation_aggregate(key.aggregation.clone()));
        cache.insert(key.clone(), replacement);
        assert!(weak.upgrade().is_none());

        let replacement = cache.get(&key).unwrap();
        let replacement_weak = Arc::downgrade(&replacement);
        drop(replacement);
        cache.clear();
        assert!(cache.get(&key).is_none());
        assert!(replacement_weak.upgrade().is_none());
    }

    #[test]
    fn concordance_collocation_cache_hit_reuses_across_span_and_direction() {
        let cache = ConcordanceCollocationCache::new();
        let aggregation_runs = std::cell::Cell::new(0usize);
        let mut aggregate = |signature| {
            aggregation_runs.set(aggregation_runs.get() + 1);
            collocation_aggregate(signature)
        };
        let query = desktop_collocation_query(
            "movie",
            false,
            1,
            corpuswright_core::analysis::ConcordanceCollocationDirection::Both,
        );

        let first = query_cached_collocations_for_test(&cache, &query, &mut aggregate);
        assert_eq!(aggregation_runs.get(), 1);
        assert_eq!(first.span, 1);
        assert_eq!(
            first.direction,
            corpuswright_core::analysis::ConcordanceCollocationDirection::Both
        );

        let mut span_query = query.clone();
        span_query.span = 20;
        let span_change = query_cached_collocations_for_test(&cache, &span_query, &mut aggregate);
        assert_eq!(aggregation_runs.get(), 1);
        assert_eq!(span_change.span, 20);

        let mut direction_query = query.clone();
        direction_query.direction =
            corpuswright_core::analysis::ConcordanceCollocationDirection::Left;
        let direction_change =
            query_cached_collocations_for_test(&cache, &direction_query, &mut aggregate);
        assert_eq!(aggregation_runs.get(), 1);
        assert_eq!(
            direction_change.direction,
            corpuswright_core::analysis::ConcordanceCollocationDirection::Left
        );

        let mut frequency_query = query.clone();
        frequency_query.min_collocate_frequency = 10;
        frequency_query.min_cooccurrence = 4;
        let frequency_change =
            query_cached_collocations_for_test(&cache, &frequency_query, &mut aggregate);
        assert_eq!(aggregation_runs.get(), 1);
        assert_eq!(frequency_change.min_collocate_frequency, 10);
        assert_eq!(frequency_change.min_cooccurrence, 4);
    }

    #[test]
    fn concordance_collocation_cache_misses_for_query_or_case_change() {
        let cache = ConcordanceCollocationCache::new();
        let aggregation_runs = std::cell::Cell::new(0usize);
        let mut aggregate = |signature| {
            aggregation_runs.set(aggregation_runs.get() + 1);
            collocation_aggregate(signature)
        };
        let query = desktop_collocation_query(
            "movie",
            false,
            5,
            corpuswright_core::analysis::ConcordanceCollocationDirection::Both,
        );
        query_cached_collocations_for_test(&cache, &query, &mut aggregate);
        assert_eq!(aggregation_runs.get(), 1);

        let mut different_query = query.clone();
        different_query.query = "film".to_string();
        query_cached_collocations_for_test(&cache, &different_query, &mut aggregate);
        assert_eq!(aggregation_runs.get(), 2);

        let mut different_case = query.clone();
        different_case.case_sensitive = true;
        query_cached_collocations_for_test(&cache, &different_case, &mut aggregate);
        assert_eq!(aggregation_runs.get(), 3);
    }

    #[test]
    fn poisoned_concordance_locks_recover_without_panicking() {
        let cache = ConcordanceCollocationCache::new();
        let key = collocation_cache_key(
            7,
            "docs-v1",
            AnalysisDocumentSelection::default(),
            "movie",
            false,
        );
        cache.insert(
            key.clone(),
            Arc::new(collocation_aggregate(key.aggregation.clone())),
        );
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = cache.inner.lock().unwrap();
            panic!("simulated panic while holding collocation cache lock");
        }));
        assert!(cache.inner.is_poisoned());
        assert!(cache.get(&key).is_some());

        let index_state = ConcordanceIndexContextState::new(None);
        let context_key = ConcordanceIndexContextKey {
            index: IndexIdentity::from_ipc(7, "cleaning-v1", "docs-v1"),
        };
        lock_index_context(&index_state.inner).entry = Some(ConcordanceIndexContextEntry {
            key: context_key,
            context: ConcordanceSearchContext::default(),
        });
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = index_state.inner.cache.lock().unwrap();
            panic!("simulated panic while holding concordance index context lock");
        }));
        assert!(index_state.inner.cache.is_poisoned());

        assert!(lock_index_context(&index_state.inner).entry.is_none());
        assert!(!index_state.inner.cache.is_poisoned());
    }

    fn node(corpus_version: u64, query: &str) -> ConcordanceNode {
        ConcordanceNode {
            index: ConcordanceIndexContextKey {
                index: IndexIdentity::from_ipc(corpus_version, "cleaning-v1", "docs-v1"),
            },
            query: query.to_string(),
            case_sensitive: false,
            selection: AnalysisDocumentSelection::default(),
        }
    }

    #[test]
    fn requests_of_one_node_run_together_and_another_node_replaces_them() {
        let jobs = ConcordanceJobs::default();
        let lines = jobs.begin(node(1, "movie"));
        let index = jobs.index_token();
        let profile = jobs.begin(node(1, "movie"));
        assert!(lines.same_job(&profile) && !lines.is_cancelled());

        let other = jobs.begin(node(1, "film"));
        assert!(lines.is_cancelled() && !other.is_cancelled());
        assert!(!index.is_cancelled(), "the index serves the new node too");

        let other_corpus = jobs.begin(node(2, "film"));
        assert!(other.is_cancelled() && index.is_cancelled());
        assert!(!other_corpus.is_cancelled() && !jobs.index_token().is_cancelled());
    }

    #[test]
    fn a_cancellation_does_not_wait_for_the_index_and_the_next_request_starts_afresh() {
        let state = ConcordanceIndexContextState::new(None);
        let jobs = &state.inner.jobs;
        let query = jobs.begin(node(1, "movie"));
        let index = jobs.index_token();
        {
            // The lock is held as it is while an index is built.
            let _building = lock_index_context(&state.inner);
            state.cancel();
        }
        assert!(query.is_cancelled() && index.is_cancelled());

        let again = jobs.begin(node(1, "movie"));
        assert!(!again.is_cancelled() && !jobs.index_token().is_cancelled());
    }
}
