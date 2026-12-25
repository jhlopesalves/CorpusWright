//! Warm index contexts, indexed search, indexed collocation aggregation, and rebuild state.

use super::super::state::{
    ConcordanceIndexContextEntry, ConcordanceIndexContextHandle, ConcordanceIndexContextKey,
    lock_index_context,
};
use corpuswright_core::CancellationToken;
use corpuswright_core::analysis::concordance::index::SurfaceIndexError;
use corpuswright_core::analysis::{
    ConcordanceBackend, ConcordanceBackendUsed, ConcordanceCollocationQuery, ConcordanceDocument,
    ConcordanceError, ConcordanceIndex, ConcordanceProgress, ConcordanceQuery,
    ConcordanceSearchContext, RoutedConcordanceCollocationAggregate, RoutedConcordanceResult,
    aggregate_concordance_collocations_index, search_concordance_documents_routed,
    search_concordance_index,
};
use corpuswright_core::text::tokenisation::TokenizationConfig;

pub(crate) fn search_concordance_documents_with_warm_index(
    documents: &[ConcordanceDocument],
    query: &ConcordanceQuery,
    tokenization_config: &TokenizationConfig,
    context_state: &ConcordanceIndexContextHandle,
    key: ConcordanceIndexContextKey,
) -> Result<RoutedConcordanceResult, ConcordanceError> {
    let mut cache = lock_index_context(context_state);
    if cache
        .entry
        .as_ref()
        .is_none_or(|cached_entry| cached_entry.key != key)
    {
        let context = cache
            .cache_root
            .clone()
            .map(ConcordanceSearchContext::with_cache_root)
            .unwrap_or_default();
        cache.entry = Some(ConcordanceIndexContextEntry {
            key: key.clone(),
            context,
        });
    }
    let entry = cache
        .entry
        .as_mut()
        .expect("concordance index context exists after insertion");
    let routed = search_concordance_documents_routed(
        documents,
        query,
        tokenization_config,
        &mut entry.context,
        ConcordanceBackend::Index,
    )?;
    if routed.backend_used == ConcordanceBackendUsed::Index {
        cache.clear_default_index_failure_for(&key);
    }
    Ok(routed)
}

/// Returns the index of a corpus, and builds it when the context has none.
///
/// Only the building holds the context. The queries run on the index that is returned, so a page of
/// lines does not wait for the collocates.
#[allow(clippy::too_many_arguments)]
pub(crate) fn warm_concordance_index<Resolve, Progress>(
    document_slots: usize,
    tokenization_config: &TokenizationConfig,
    context_state: &ConcordanceIndexContextHandle,
    key: &ConcordanceIndexContextKey,
    cancellation: &CancellationToken,
    resolve: Resolve,
    report_progress: Progress,
) -> Result<(ConcordanceIndex, bool), ConcordanceError>
where
    Resolve: FnMut(usize) -> Option<ConcordanceDocument>,
    Progress: FnMut(ConcordanceProgress),
{
    let stored_languages = lock_index_context(context_state)
        .document_languages
        .as_ref()
        .filter(|(stored_key, _)| stored_key == key)
        .map(|(_, langs)| langs.clone())
        .unwrap_or_default();
    warm_concordance_index_with_languages(
        document_slots,
        tokenization_config,
        context_state,
        key,
        cancellation,
        resolve,
        &stored_languages,
        report_progress,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn warm_concordance_index_with_languages<Resolve, Progress>(
    document_slots: usize,
    tokenization_config: &TokenizationConfig,
    context_state: &ConcordanceIndexContextHandle,
    key: &ConcordanceIndexContextKey,
    cancellation: &CancellationToken,
    resolve: Resolve,
    document_languages: &[Option<String>],
    report_progress: Progress,
) -> Result<(ConcordanceIndex, bool), ConcordanceError>
where
    Resolve: FnMut(usize) -> Option<ConcordanceDocument>,
    Progress: FnMut(ConcordanceProgress),
{
    let index_cancellation = context_state.jobs.index_token();
    let mut cache = lock_index_context(context_state);
    if cancellation.is_cancelled() {
        // The request was replaced while it waited for the index.
        return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
    }
    if cache
        .entry
        .as_ref()
        .is_none_or(|cached_entry| cached_entry.key != *key)
    {
        let context = cache
            .cache_root
            .clone()
            .map(ConcordanceSearchContext::with_cache_root)
            .unwrap_or_default();
        cache.entry = Some(ConcordanceIndexContextEntry {
            key: key.clone(),
            context,
        });
    }
    let entry = cache.entry.as_mut().expect("inserted above");
    let index = entry.context.index_for_provider_with_languages(
        document_slots,
        tokenization_config,
        &index_cancellation,
        resolve,
        |doc_index| document_languages.get(doc_index).and_then(Option::as_deref),
        report_progress,
    )?;
    cache.clear_default_index_failure_for(key);
    Ok(index)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn search_concordance_with_warm_index_provider<Resolve, Progress>(
    document_slots: usize,
    query: &ConcordanceQuery,
    tokenization_config: &TokenizationConfig,
    context_state: &ConcordanceIndexContextHandle,
    key: ConcordanceIndexContextKey,
    cancellation: &CancellationToken,
    mut resolve: Resolve,
    mut report_progress: Progress,
) -> Result<RoutedConcordanceResult, ConcordanceError>
where
    Resolve: FnMut(usize) -> Option<ConcordanceDocument>,
    Progress: FnMut(ConcordanceProgress),
{
    let (index, index_rebuilt) = warm_concordance_index(
        document_slots,
        tokenization_config,
        context_state,
        &key,
        cancellation,
        &mut resolve,
        &mut report_progress,
    )?;
    let (result, execution_stats) = search_concordance_index(
        &index,
        query,
        tokenization_config,
        cancellation,
        resolve,
        report_progress,
    )?;
    Ok(RoutedConcordanceResult {
        result,
        backend_used: ConcordanceBackendUsed::Index,
        index_rebuilt,
        execution_stats,
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn aggregate_concordance_collocations_with_warm_index_provider<Resolve, Progress>(
    document_slots: usize,
    query: &ConcordanceCollocationQuery,
    tokenization_config: &TokenizationConfig,
    context_state: &ConcordanceIndexContextHandle,
    key: ConcordanceIndexContextKey,
    cancellation: &CancellationToken,
    resolve: Resolve,
    report_progress: Progress,
) -> Result<RoutedConcordanceCollocationAggregate, ConcordanceError>
where
    Resolve: FnMut(usize) -> Option<ConcordanceDocument>,
    Progress: FnMut(ConcordanceProgress),
{
    let (index, index_rebuilt) = warm_concordance_index(
        document_slots,
        tokenization_config,
        context_state,
        &key,
        cancellation,
        resolve,
        report_progress,
    )?;
    let (aggregate, _stats) = aggregate_concordance_collocations_index(
        index.store(),
        query,
        tokenization_config,
        cancellation.clone(),
    )?;
    Ok(RoutedConcordanceCollocationAggregate {
        aggregate,
        backend_used: ConcordanceBackendUsed::Index,
        index_rebuilt,
    })
}
