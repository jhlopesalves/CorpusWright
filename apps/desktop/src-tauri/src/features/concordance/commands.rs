use crate::features::analysis::state::AnalysisState;
use crate::features::corpus::state::{CorpusState, project_root_cache_key};
use crate::features::sources::concordance_document_from_record;
use crate::runtime::config::DesktopRuntimeConfig;
use crate::runtime::identity::{IndexIdentity, ProjectRootIdentity};
use corpuswright_core::analysis::{
    AnalysisCorpus, CompareExpressionsQuery, CompareExpressionsResult,
    ConcordanceCollocationAggregate, ConcordanceCollocationQuery, ConcordanceCollocationResult,
    ConcordanceDocument, ConcordanceExpansionQuery, ConcordanceExpansionResult, ConcordancePhase,
    ConcordanceProfile, ConcordanceProfileQuery, ConcordanceProgress, ConcordanceQuery,
    ConcordanceResult, cleaning_config_signature, compare_expressions,
    concordance_collocation_aggregation_signature, expand_concordance_context,
    query_concordance_collocations_from_aggregate, query_concordance_profile,
};
use corpuswright_core::corpus::DocumentRecord;
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::sources::cache::ExtractionCache;
use corpuswright_core::text::tokenisation::TokenizationConfig;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::Emitter;

use super::service::{
    ConcordanceBackendMode, aggregate_concordance_collocations_audit_mode,
    aggregate_concordance_collocations_scan_provider,
    aggregate_concordance_collocations_with_warm_index_provider,
    concordance_default_index_disabled_for_key, log_concordance_collocation_index_error,
    log_concordance_collocation_index_result,
    log_concordance_default_index_previous_error_recovery, log_concordance_default_index_recovery,
    log_concordance_default_index_recovery_scan_error, log_concordance_index_error,
    log_concordance_index_result, record_concordance_default_index_error,
    search_concordance_documents_audit_mode, search_concordance_documents_routed_scan_provider,
    search_concordance_with_warm_index_provider, warm_concordance_index,
};
use super::state::{
    ConcordanceCollocationCache, ConcordanceCollocationCacheKey, ConcordanceIndexContextHandle,
    ConcordanceIndexContextKey, ConcordanceIndexContextState, ConcordanceNode,
};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(50);

fn resolve_analysis_concordance_document(
    analysis_records: &[Option<DocumentRecord>],
    document_index: usize,
    project_root: Option<&Path>,
    cleaning_config: &CleaningConfig,
    cache: &ExtractionCache,
) -> Option<ConcordanceDocument> {
    analysis_records
        .get(document_index)
        .and_then(Option::as_ref)
        .and_then(|record| {
            concordance_document_from_record(
                record,
                document_index,
                project_root,
                cleaning_config,
                cache,
            )
        })
}

#[allow(clippy::too_many_arguments)]
fn search_concordance_for_records<Progress>(
    analysis_records: &[Option<DocumentRecord>],
    project_root: Option<&Path>,
    context_key: ConcordanceIndexContextKey,
    query: &ConcordanceQuery,
    cleaning_config: &CleaningConfig,
    cache: &ExtractionCache,
    index_context: &ConcordanceIndexContextHandle,
    mode: ConcordanceBackendMode,
    mut report_progress: Progress,
) -> Result<ConcordanceResult, String>
where
    Progress: FnMut(ConcordanceProgress),
{
    let tokenization_config = TokenizationConfig::default();
    let cancellation = index_context.jobs.begin(ConcordanceNode {
        index: context_key.clone(),
        query: query.query.clone(),
        case_sensitive: query.case_sensitive,
        selection: query.selection.clone(),
    });
    let resolve = |document_index| {
        resolve_analysis_concordance_document(
            analysis_records,
            document_index,
            project_root,
            cleaning_config,
            cache,
        )
    };
    match mode {
        ConcordanceBackendMode::DefaultIndex | ConcordanceBackendMode::StrictIndex => {
            if mode == ConcordanceBackendMode::DefaultIndex
                && concordance_default_index_disabled_for_key(index_context, &context_key)
            {
                let scan_started = Instant::now();
                let scan = search_concordance_documents_routed_scan_provider(
                    analysis_records.len(),
                    query,
                    &tokenization_config,
                    &cancellation,
                    resolve,
                    report_progress,
                )
                .map_err(|error| error.to_string())?;
                log_concordance_default_index_previous_error_recovery(
                    query,
                    &scan.result,
                    scan_started.elapsed(),
                );
                return Ok(scan.result);
            }
            let started = Instant::now();

            let routed = search_concordance_with_warm_index_provider(
                analysis_records.len(),
                query,
                &tokenization_config,
                index_context,
                context_key.clone(),
                &cancellation,
                resolve,
                &mut report_progress,
            );

            match routed {
                Ok(routed) => {
                    log_concordance_index_result(mode, query, &routed, started.elapsed());
                    Ok(routed.result)
                }
                Err(error) => {
                    let index_elapsed = started.elapsed();
                    log_concordance_index_error(mode, query, index_elapsed, &error);
                    if mode == ConcordanceBackendMode::StrictIndex
                        || error.prevents_unbounded_scan_fallback()
                    {
                        return Err(error.to_string());
                    }
                    let failure_state =
                        record_concordance_default_index_error(index_context, &context_key);
                    let scan_started = Instant::now();
                    let scan = search_concordance_documents_routed_scan_provider(
                        analysis_records.len(),
                        query,
                        &tokenization_config,
                        &cancellation,
                        resolve,
                        report_progress,
                    );
                    let scan_elapsed = scan_started.elapsed();
                    match scan {
                        Ok(scan) => {
                            log_concordance_default_index_recovery(
                                query,
                                &scan.result,
                                index_elapsed,
                                scan_elapsed,
                                &error,
                                failure_state,
                            );
                            Ok(scan.result)
                        }
                        Err(scan_error) => {
                            log_concordance_default_index_recovery_scan_error(
                                query,
                                index_elapsed,
                                scan_elapsed,
                                &error,
                                &scan_error,
                                failure_state,
                            );
                            Err(scan_error.to_string())
                        }
                    }
                }
            }
        }
        ConcordanceBackendMode::Scan => search_concordance_documents_routed_scan_provider(
            analysis_records.len(),
            query,
            &tokenization_config,
            &cancellation,
            resolve,
            report_progress,
        )
        .map(|routed| routed.result)
        .map_err(|error| error.to_string()),
        ConcordanceBackendMode::Audit => {
            let mut documents = Vec::new();
            for document_index in 0..analysis_records.len() {
                if let Some(document) = resolve(document_index) {
                    documents.push(document);
                }
            }
            search_concordance_documents_audit_mode(
                &documents,
                query,
                &tokenization_config,
                index_context,
                context_key,
            )
        }
    }
}

fn compare_expressions_for_records(
    analysis_records: &[Option<DocumentRecord>],
    project_root: Option<&Path>,
    query: &CompareExpressionsQuery,
    cleaning_config: &CleaningConfig,
    cache: &ExtractionCache,
) -> Result<CompareExpressionsResult, String> {
    let mut documents = Vec::new();
    for (document_index, record) in analysis_records.iter().enumerate() {
        let Some(record) = record.as_ref() else {
            continue;
        };
        if let Some(document) = concordance_document_from_record(
            record,
            document_index,
            project_root,
            cleaning_config,
            cache,
        ) {
            documents.push(document);
        }
    }
    compare_expressions(&documents, query, &TokenizationConfig::default())
        .map_err(|error| error.to_string())
}

#[allow(clippy::too_many_arguments)]
fn aggregate_concordance_collocations_for_records<Progress>(
    analysis_records: &[Option<DocumentRecord>],
    project_root: Option<&Path>,
    context_key: ConcordanceIndexContextKey,
    query: &ConcordanceCollocationQuery,
    cleaning_config: &CleaningConfig,
    cache: &ExtractionCache,
    index_context: &ConcordanceIndexContextHandle,
    mode: ConcordanceBackendMode,
    report_progress: Progress,
) -> Result<corpuswright_core::analysis::ConcordanceCollocationAggregate, String>
where
    Progress: FnMut(ConcordanceProgress) + Clone,
{
    let tokenization_config = TokenizationConfig::default();
    let cancellation = index_context.jobs.begin(ConcordanceNode {
        index: context_key.clone(),
        query: query.query.clone(),
        case_sensitive: query.case_sensitive,
        selection: query.selection.clone(),
    });
    let resolve = |document_index| {
        resolve_analysis_concordance_document(
            analysis_records,
            document_index,
            project_root,
            cleaning_config,
            cache,
        )
    };
    match mode {
        ConcordanceBackendMode::DefaultIndex | ConcordanceBackendMode::StrictIndex => {
            let started = Instant::now();

            let routed = aggregate_concordance_collocations_with_warm_index_provider(
                analysis_records.len(),
                query,
                &tokenization_config,
                index_context,
                context_key,
                &cancellation,
                resolve,
                report_progress,
            );

            match routed {
                Ok(routed) => {
                    log_concordance_collocation_index_result(
                        mode,
                        query,
                        &routed,
                        started.elapsed(),
                    );
                    Ok(routed.aggregate)
                }
                Err(error) => {
                    log_concordance_collocation_index_error(mode, query, started.elapsed(), &error);
                    Err(error.to_string())
                }
            }
        }
        ConcordanceBackendMode::Scan | ConcordanceBackendMode::Audit => {
            if mode == ConcordanceBackendMode::Scan {
                aggregate_concordance_collocations_scan_provider(
                    analysis_records.len(),
                    query,
                    &tokenization_config,
                    &cancellation,
                    resolve,
                )
                .map(|r| r.aggregate)
                .map_err(|error| error.to_string())
            } else {
                aggregate_concordance_collocations_audit_mode(
                    analysis_records.len(),
                    query,
                    &tokenization_config,
                    index_context,
                    context_key,
                    &cancellation,
                    resolve,
                    report_progress,
                )
            }
        }
    }
}

/// Everything a concordance search needs once the application state has been read.
///
/// The request owns its inputs so it can move into a blocking task. Both the
/// command and the tests build it with [`prepare_concordance_search`].
pub(crate) struct ConcordanceSearchRequest {
    analysis_records: Vec<Option<DocumentRecord>>,
    project_root: Option<PathBuf>,
    context_key: ConcordanceIndexContextKey,
    query: ConcordanceQuery,
    cleaning_config: CleaningConfig,
    cache: ExtractionCache,
    index_context: ConcordanceIndexContextHandle,
    mode: ConcordanceBackendMode,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn prepare_concordance_search(
    query: &ConcordanceQuery,
    corpus_version: u64,
    cleaning_config: &CleaningConfig,
    corpus: &CorpusState,
    analysis: &AnalysisState,
    cache: &ExtractionCache,
    index_context: &ConcordanceIndexContextHandle,
    mode: ConcordanceBackendMode,
) -> Result<ConcordanceSearchRequest, String> {
    let analysis_corpus = analysis.corpus(cleaning_config)?;
    let (analysis_records, project_root) =
        corpus.analysis_records_and_root(&analysis_corpus, corpus_version)?;
    let context_key = ConcordanceIndexContextKey {
        index: IndexIdentity::from_ipc(
            corpus_version,
            cleaning_config_signature(cleaning_config),
            analysis_corpus.documents_signature(),
        ),
    };
    let document_languages: Vec<Option<String>> = (0..analysis_records.len())
        .map(|doc_id| {
            analysis_corpus
                .document_summary(doc_id)
                .and_then(|summary| summary.language.clone())
        })
        .collect();
    super::state::lock_index_context(index_context)
        .set_document_languages(&context_key, document_languages);
    Ok(ConcordanceSearchRequest {
        analysis_records,
        project_root,
        context_key,
        query: query.clone(),
        cleaning_config: cleaning_config.clone(),
        cache: cache.for_preparation(cleaning_config)?,
        index_context: Arc::clone(index_context),
        mode,
    })
}

impl ConcordanceSearchRequest {
    pub(crate) fn run<Progress>(
        self,
        report_progress: Progress,
    ) -> Result<ConcordanceResult, String>
    where
        Progress: FnMut(ConcordanceProgress),
    {
        search_concordance_for_records(
            &self.analysis_records,
            self.project_root.as_deref(),
            self.context_key,
            &self.query,
            &self.cleaning_config,
            &self.cache,
            &self.index_context,
            self.mode,
            report_progress,
        )
    }
}

/// Owned input for the profile of a query, which reads the index and the analysed corpus.
pub(crate) struct ConcordanceProfileRequest {
    analysis_corpus: Arc<AnalysisCorpus>,
    analysis_records: Vec<Option<DocumentRecord>>,
    project_root: Option<PathBuf>,
    context_key: ConcordanceIndexContextKey,
    query: ConcordanceProfileQuery,
    cleaning_config: CleaningConfig,
    cache: ExtractionCache,
    index_context: ConcordanceIndexContextHandle,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn prepare_concordance_profile(
    query: ConcordanceProfileQuery,
    corpus_version: u64,
    cleaning_config: &CleaningConfig,
    corpus: &CorpusState,
    analysis: &AnalysisState,
    cache: &ExtractionCache,
    index_context: &ConcordanceIndexContextHandle,
) -> Result<ConcordanceProfileRequest, String> {
    let analysis_corpus = analysis.corpus(cleaning_config)?;
    let (analysis_records, project_root) =
        corpus.analysis_records_and_root(&analysis_corpus, corpus_version)?;
    let context_key = ConcordanceIndexContextKey {
        index: IndexIdentity::from_ipc(
            corpus_version,
            cleaning_config_signature(cleaning_config),
            analysis_corpus.documents_signature(),
        ),
    };
    let document_languages: Vec<Option<String>> = (0..analysis_records.len())
        .map(|doc_id| {
            analysis_corpus
                .document_summary(doc_id)
                .and_then(|summary| summary.language.clone())
        })
        .collect();
    super::state::lock_index_context(index_context)
        .set_document_languages(&context_key, document_languages);
    Ok(ConcordanceProfileRequest {
        analysis_corpus,
        analysis_records,
        project_root,
        context_key,
        query,
        cleaning_config: cleaning_config.clone(),
        cache: cache.for_preparation(cleaning_config)?,
        index_context: Arc::clone(index_context),
    })
}

impl ConcordanceProfileRequest {
    pub(crate) fn run(
        self,
        mut report_progress: impl FnMut(ConcordanceProgress),
    ) -> Result<ConcordanceProfile, String> {
        let tokenization_config = TokenizationConfig::default();
        let cancellation = self.index_context.jobs.begin(ConcordanceNode {
            index: self.context_key.clone(),
            query: self.query.query.clone(),
            case_sensitive: self.query.case_sensitive,
            selection: self.query.selection.clone(),
        });
        let resolve = |document_index| {
            resolve_analysis_concordance_document(
                &self.analysis_records,
                document_index,
                self.project_root.as_deref(),
                &self.cleaning_config,
                &self.cache,
            )
        };
        let (index, _) = warm_concordance_index(
            self.analysis_records.len(),
            &tokenization_config,
            &self.index_context,
            &self.context_key,
            &cancellation,
            resolve,
            &mut report_progress,
        )
        .map_err(|error| error.to_string())?;
        query_concordance_profile(
            &self.analysis_corpus,
            &index,
            &self.query,
            &tokenization_config,
            &cancellation,
            report_progress,
        )
        .map_err(|error| error.to_string())
    }
}

/// Owned input for comparing expressions across the analysed documents.
pub(crate) struct CompareExpressionsRequest {
    analysis_records: Vec<Option<DocumentRecord>>,
    project_root: Option<PathBuf>,
    query: CompareExpressionsQuery,
    cleaning_config: CleaningConfig,
    cache: ExtractionCache,
}

pub(crate) fn prepare_compare_expressions(
    query: &CompareExpressionsQuery,
    corpus_version: u64,
    cleaning_config: &CleaningConfig,
    corpus: &CorpusState,
    analysis: &AnalysisState,
    cache: &ExtractionCache,
) -> Result<CompareExpressionsRequest, String> {
    let analysis_corpus = analysis.corpus(cleaning_config)?;
    let (analysis_records, project_root) =
        corpus.analysis_records_and_root(&analysis_corpus, corpus_version)?;
    Ok(CompareExpressionsRequest {
        analysis_records,
        project_root,
        query: query.clone(),
        cleaning_config: cleaning_config.clone(),
        cache: cache.for_preparation(cleaning_config)?,
    })
}

impl CompareExpressionsRequest {
    pub(crate) fn run(self) -> Result<CompareExpressionsResult, String> {
        compare_expressions_for_records(
            &self.analysis_records,
            self.project_root.as_deref(),
            &self.query,
            &self.cleaning_config,
            &self.cache,
        )
    }
}

/// The outcome of preparing a collocation query: either the cache already holds
/// the aggregate, or work remains to be done.
pub(crate) enum ConcordanceCollocationPlan {
    Cached(ConcordanceCollocationResult),
    Pending(Box<ConcordanceCollocationRequest>),
}

/// Owned input for aggregating collocations, with the cache key it will be stored under.
pub(crate) struct ConcordanceCollocationRequest {
    analysis_records: Vec<Option<DocumentRecord>>,
    project_root: Option<PathBuf>,
    context_key: ConcordanceIndexContextKey,
    cache_key: ConcordanceCollocationCacheKey,
    query: ConcordanceCollocationQuery,
    cleaning_config: CleaningConfig,
    cache: ExtractionCache,
    index_context: ConcordanceIndexContextHandle,
    mode: ConcordanceBackendMode,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn prepare_concordance_collocations(
    query: &ConcordanceCollocationQuery,
    corpus_version: u64,
    cleaning_config: &CleaningConfig,
    corpus: &CorpusState,
    analysis: &AnalysisState,
    cache: &ExtractionCache,
    collocation_cache: &ConcordanceCollocationCache,
    index_context: &ConcordanceIndexContextHandle,
    mode: ConcordanceBackendMode,
) -> Result<ConcordanceCollocationPlan, String> {
    let tokenization_config = TokenizationConfig::default();
    let aggregation = concordance_collocation_aggregation_signature(query, &tokenization_config)
        .map_err(|error| error.to_string())?;
    let analysis_corpus = analysis.corpus(cleaning_config)?;
    let (analysis_records, project_root) =
        corpus.analysis_records_and_root(&analysis_corpus, corpus_version)?;
    let project_root_key = project_root_cache_key(project_root.as_deref());
    let index = IndexIdentity::from_ipc(
        corpus_version,
        cleaning_config_signature(cleaning_config),
        analysis_corpus.documents_signature(),
    );
    let context_key = ConcordanceIndexContextKey {
        index: index.clone(),
    };
    let document_languages: Vec<Option<String>> = (0..analysis_records.len())
        .map(|doc_id| {
            analysis_corpus
                .document_summary(doc_id)
                .and_then(|summary| summary.language.clone())
        })
        .collect();
    super::state::lock_index_context(index_context)
        .set_document_languages(&context_key, document_languages);
    let cache_key = ConcordanceCollocationCacheKey {
        index,
        project_root: project_root_key.map(ProjectRootIdentity::new),
        selection: query.selection.clone(),
        aggregation,
    };
    if let Some(aggregate) = collocation_cache.get(&cache_key) {
        return Ok(ConcordanceCollocationPlan::Cached(
            query_concordance_collocations_from_aggregate(&aggregate, query),
        ));
    }
    Ok(ConcordanceCollocationPlan::Pending(Box::new(
        ConcordanceCollocationRequest {
            analysis_records,
            project_root,
            context_key,
            cache_key,
            query: query.clone(),
            cleaning_config: cleaning_config.clone(),
            cache: cache.for_preparation(cleaning_config)?,
            index_context: Arc::clone(index_context),
            mode,
        },
    )))
}

impl ConcordanceCollocationRequest {
    /// Runs the aggregation. Safe to call from a blocking task.
    pub(crate) fn aggregate<Progress>(
        &self,
        report_progress: Progress,
    ) -> Result<ConcordanceCollocationAggregate, String>
    where
        Progress: FnMut(ConcordanceProgress) + Clone,
    {
        aggregate_concordance_collocations_for_records(
            &self.analysis_records,
            self.project_root.as_deref(),
            self.context_key.clone(),
            &self.query,
            &self.cleaning_config,
            &self.cache,
            &self.index_context,
            self.mode,
            report_progress,
        )
    }

    /// Stores the aggregate under this request's key and answers the query from it.
    pub(crate) fn complete(
        self,
        collocation_cache: &ConcordanceCollocationCache,
        aggregate: ConcordanceCollocationAggregate,
    ) -> ConcordanceCollocationResult {
        let aggregate = Arc::new(aggregate);
        collocation_cache.insert(self.cache_key, Arc::clone(&aggregate));
        query_concordance_collocations_from_aggregate(&aggregate, &self.query)
    }
}

/// Owned input for widening the context of one concordance line.
pub(crate) struct ConcordanceExpansionRequest {
    record: DocumentRecord,
    project_root: Option<PathBuf>,
    query: ConcordanceExpansionQuery,
    cleaning_config: CleaningConfig,
    cache: ExtractionCache,
}

pub(crate) fn prepare_concordance_expansion(
    query: &ConcordanceExpansionQuery,
    corpus_version: u64,
    cleaning_config: &CleaningConfig,
    corpus: &CorpusState,
    analysis: &AnalysisState,
    cache: &ExtractionCache,
) -> Result<ConcordanceExpansionRequest, String> {
    let analysis_corpus = analysis.corpus(cleaning_config)?;
    let summary = analysis_corpus
        .document_summary(query.document_index)
        .cloned()
        .ok_or(corpuswright_core::analysis::ConcordanceError::InvalidDocumentIdentity)
        .map_err(|error| error.to_string())?;
    let (record, project_root) =
        corpus.record_for_path_and_root(Path::new(&summary.source_path), corpus_version)?;
    let record = record
        .ok_or(corpuswright_core::analysis::ConcordanceError::InvalidDocumentIdentity)
        .map_err(|error| error.to_string())?;
    Ok(ConcordanceExpansionRequest {
        record,
        project_root,
        query: query.clone(),
        cleaning_config: cleaning_config.clone(),
        cache: cache.for_preparation(cleaning_config)?,
    })
}

impl ConcordanceExpansionRequest {
    pub(crate) fn run(self) -> Result<ConcordanceExpansionResult, String> {
        let document = concordance_document_from_record(
            &self.record,
            self.query.document_index,
            self.project_root.as_deref(),
            &self.cleaning_config,
            &self.cache,
        )
        .ok_or(corpuswright_core::analysis::ConcordanceError::InvalidDocumentIdentity)
        .map_err(|error| error.to_string())?;
        expand_concordance_context(&document, &self.query, &TokenizationConfig::default())
            .map_err(|error| error.to_string())
    }
}

/// Sends progress to the window, at most once every 50 ms within a phase.
fn concordance_progress(app: tauri::AppHandle) -> impl FnMut(ConcordanceProgress) + Clone {
    let mut last = None::<(Instant, ConcordancePhase)>;
    move |progress| {
        let is_due = progress.files_done == progress.files_total
            || last.is_none_or(|(sent, phase)| {
                phase != progress.current_phase || sent.elapsed() >= PROGRESS_INTERVAL
            });
        if is_due {
            last = Some((Instant::now(), progress.current_phase));
            let _ = app.emit("concordance-progress", progress);
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn search_concordance_command(
    query: ConcordanceQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    runtime: tauri::State<'_, DesktopRuntimeConfig>,
    app: tauri::AppHandle,
) -> Result<ConcordanceResult, String> {
    let request = prepare_concordance_search(
        &query,
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &index_context.context_handle(),
        runtime.concordance_backend(),
    )?;
    tauri::async_runtime::spawn_blocking(move || request.run(concordance_progress(app)))
        .await
        .map_err(|error| format!("Concordance query task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn compare_expressions_command(
    query: CompareExpressionsQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<CompareExpressionsResult, String> {
    let request = prepare_compare_expressions(
        &query,
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
    )?;
    tauri::async_runtime::spawn_blocking(move || request.run())
        .await
        .map_err(|error| format!("Compare expressions task failed: {error}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn query_concordance_collocations_command(
    query: ConcordanceCollocationQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    runtime: tauri::State<'_, DesktopRuntimeConfig>,
    app: tauri::AppHandle,
) -> Result<ConcordanceCollocationResult, String> {
    let plan = prepare_concordance_collocations(
        &query,
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &collocation_cache,
        &index_context.context_handle(),
        runtime.concordance_backend(),
    )?;
    let request = match plan {
        ConcordanceCollocationPlan::Cached(result) => return Ok(result),
        ConcordanceCollocationPlan::Pending(request) => request,
    };
    let (request, aggregate) = tauri::async_runtime::spawn_blocking(move || {
        let aggregate = request.aggregate(concordance_progress(app))?;
        Ok::<_, String>((request, aggregate))
    })
    .await
    .map_err(|error| format!("Concordance collocation task failed: {error}"))??;
    Ok(request.complete(&collocation_cache, aggregate))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn query_concordance_profile_command(
    query: ConcordanceProfileQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    app: tauri::AppHandle,
) -> Result<ConcordanceProfile, String> {
    let request = prepare_concordance_profile(
        query,
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &index_context.context_handle(),
    )?;
    tauri::async_runtime::spawn_blocking(move || request.run(concordance_progress(app)))
        .await
        .map_err(|error| format!("Concordance profile task failed: {error}"))?
}

#[tauri::command]
pub(crate) fn cancel_concordance_command(
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
) {
    index_context.cancel();
}

#[tauri::command]
pub(crate) async fn expand_concordance_context_command(
    query: ConcordanceExpansionQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<ConcordanceExpansionResult, String> {
    let request = prepare_concordance_expansion(
        &query,
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
    )?;
    tauri::async_runtime::spawn_blocking(move || request.run())
        .await
        .map_err(|error| format!("Concordance expansion task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::analysis::state::AnalysisBuildStateKind;
    use crate::features::sources::resolve_analysis_input_for_record;
    use corpuswright_core::analysis::{
        AnalysisBuildOptions, AnalysisDocumentSelection, ConcordanceCollocationDirection,
        ConcordanceCollocationMeasure, ConcordanceCollocationSortKey,
        ConcordanceContextFilterDirection, ConcordanceSortKey, CorpusOverviewContext,
        FrequencyGroupMode, FrequencyMatchMode, FrequencyQuery, FrequencySortKey,
        FrequencyTokenClass, OverviewDistributionMetric, SortDirection, TermDistributionQuery,
        build_analysis_corpus, query_analysis_documents, query_frequency_list,
        query_overview_distribution_evidence, query_term_distribution,
    };
    use corpuswright_core::corpus::{DocumentRecord, DocumentType};
    use std::collections::HashMap;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::time::{SystemTime, UNIX_EPOCH};

    // Thin wrappers over the shared prepare and run steps the commands use.
    #[allow(clippy::too_many_arguments)]
    fn search_concordance_with_state<Progress>(
        query: &ConcordanceQuery,
        corpus_version: u64,
        cleaning_config: &CleaningConfig,
        corpus: &CorpusState,
        analysis: &AnalysisState,
        cache: &ExtractionCache,
        index_context: &ConcordanceIndexContextHandle,
        mode: ConcordanceBackendMode,
        report_progress: Progress,
    ) -> Result<ConcordanceResult, String>
    where
        Progress: FnMut(ConcordanceProgress),
    {
        prepare_concordance_search(
            query,
            corpus_version,
            cleaning_config,
            corpus,
            analysis,
            cache,
            index_context,
            mode,
        )?
        .run(report_progress)
    }

    fn compare_expressions_with_state(
        query: &CompareExpressionsQuery,
        corpus_version: u64,
        cleaning_config: &CleaningConfig,
        corpus: &CorpusState,
        analysis: &AnalysisState,
        cache: &ExtractionCache,
    ) -> Result<CompareExpressionsResult, String> {
        prepare_compare_expressions(
            query,
            corpus_version,
            cleaning_config,
            corpus,
            analysis,
            cache,
        )?
        .run()
    }

    #[allow(clippy::too_many_arguments)]
    fn query_concordance_collocations_with_state<Progress>(
        query: &ConcordanceCollocationQuery,
        corpus_version: u64,
        cleaning_config: &CleaningConfig,
        corpus: &CorpusState,
        analysis: &AnalysisState,
        cache: &ExtractionCache,
        collocation_cache: &ConcordanceCollocationCache,
        index_context: &ConcordanceIndexContextHandle,
        mode: ConcordanceBackendMode,
        report_progress: Progress,
    ) -> Result<ConcordanceCollocationResult, String>
    where
        Progress: FnMut(ConcordanceProgress) + Clone,
    {
        match prepare_concordance_collocations(
            query,
            corpus_version,
            cleaning_config,
            corpus,
            analysis,
            cache,
            collocation_cache,
            index_context,
            mode,
        )? {
            ConcordanceCollocationPlan::Cached(result) => Ok(result),
            ConcordanceCollocationPlan::Pending(request) => {
                let aggregate = request.aggregate(report_progress)?;
                Ok(request.complete(collocation_cache, aggregate))
            }
        }
    }

    fn expand_concordance_context_with_state(
        query: &ConcordanceExpansionQuery,
        corpus_version: u64,
        cleaning_config: &CleaningConfig,
        corpus: &CorpusState,
        analysis: &AnalysisState,
        cache: &ExtractionCache,
    ) -> Result<ConcordanceExpansionResult, String> {
        prepare_concordance_expansion(
            query,
            corpus_version,
            cleaning_config,
            corpus,
            analysis,
            cache,
        )?
        .run()
    }

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "corpuswright-concordance-identity-{label}-{}-{nanos}",
            std::process::id()
        ))
    }

    fn write_text_record(dir: &Path, name: &str, text: &str) -> DocumentRecord {
        let path = dir.join(name);
        fs::write(&path, text).unwrap();
        DocumentRecord {
            source_path: path,
            relative_path: PathBuf::from(name),
            document_type: DocumentType::Text,
            size_bytes: text.len() as u64,
            extraction_route: None,
            pdf_profile: None,
            ocr_quality: None,
        }
    }

    fn build_analysis_state(
        records: &[DocumentRecord],
        project_root: Option<&Path>,
        cleaning_config: &CleaningConfig,
        cache: &ExtractionCache,
    ) -> AnalysisState {
        let analysis_corpus = build_analysis_corpus(
            records,
            AnalysisBuildOptions {
                built_at: "2026-12-23T12:00:00Z".to_string(),
                build_signature: "identity-test".to_string(),
                processing_config_signature: cleaning_config_signature(cleaning_config),
                overview_context: CorpusOverviewContext {
                    sources_in_project: Some(records.len()),
                    ..CorpusOverviewContext::default()
                },
                udpipe_model_dir: None,
                force_compute_hashes: false,
                language_overrides: HashMap::new(),
                tokenization: TokenizationConfig::default(),
                annotation_cache_root: None,
            },
            &AtomicBool::new(false),
            |record| {
                Ok(resolve_analysis_input_for_record(
                    record,
                    project_root,
                    cleaning_config,
                    cache,
                ))
            },
            |_| {},
        )
        .unwrap();
        let state = AnalysisState::new();
        {
            let mut inner = state.inner.write().unwrap();
            inner.state = AnalysisBuildStateKind::Ready;
            inner.corpus = Some(Arc::new(analysis_corpus));
        }
        state
    }

    fn concordance_query(query: &str, selection: AnalysisDocumentSelection) -> ConcordanceQuery {
        ConcordanceQuery {
            selection,
            query: query.to_string(),
            context_filter: None,
            context_filter_direction: ConcordanceContextFilterDirection::Both,
            context_filter_window_tokens: None,
            case_sensitive: false,
            sort_keys: vec![ConcordanceSortKey::FilePosition],
            window_tokens: 5,
            offset: 0,
            limit: 50,
            include_rows: true,
            distribution_offset: 0,
            distribution_limit: 50,
            include_distribution: true,
        }
    }

    fn collocation_query(
        query: &str,
        selection: AnalysisDocumentSelection,
    ) -> ConcordanceCollocationQuery {
        ConcordanceCollocationQuery {
            selection,
            query: query.to_string(),
            language: None,
            case_sensitive: false,
            span: 5,
            direction: ConcordanceCollocationDirection::Both,
            min_cooccurrence: 1,
            min_collocate_frequency: 1,
            hide_stopwords: false,
            sort_measure: ConcordanceCollocationMeasure::Mi,
            sort_key: ConcordanceCollocationSortKey::Association,
            sort_direction: SortDirection::Desc,
            limit: 50,
        }
    }

    fn frequency_query(selection: AnalysisDocumentSelection) -> FrequencyQuery {
        FrequencyQuery {
            selection,
            query: String::new(),
            match_mode: FrequencyMatchMode::Contains,
            minimum_frequency: 1,
            token_class: FrequencyTokenClass::All,
            hide_stopwords: false,
            group_by: FrequencyGroupMode::Surface,
            case_fold: true,
            language: None,
            pos_filter: None,
            sort_key: FrequencySortKey::Frequency,
            sort_direction: SortDirection::Desc,
            offset: 0,
            limit: 50,
        }
    }

    fn compare_query(
        expressions: &[&str],
        selection: AnalysisDocumentSelection,
    ) -> CompareExpressionsQuery {
        CompareExpressionsQuery {
            selection,
            expressions: expressions.iter().map(|s| (*s).to_string()).collect(),
            case_sensitive: false,
            min_document_tokens: 1,
            offset: 0,
            limit: 50,
        }
    }

    fn picker_id_for(
        analysis_corpus: &corpuswright_core::analysis::AnalysisCorpus,
        name: &str,
    ) -> usize {
        let picker = query_analysis_documents(
            analysis_corpus,
            &AnalysisDocumentSelection::default(),
            "",
            0,
            50,
        );
        picker
            .items
            .iter()
            .find(|item| item.relative_path == name)
            .unwrap_or_else(|| panic!("missing {name} in picker"))
            .id
    }

    #[test]
    fn evidence_table_holds_with_empty_file_first_middle_and_last_on_both_routes() {
        let layouts: [(&str, [(&str, &str); 3]); 3] = [
            (
                "empty-first",
                [
                    ("a.txt", ""),
                    ("b.txt", "apple apple apple pear"),
                    ("c.txt", "pear pear plum fig"),
                ],
            ),
            (
                "empty-middle",
                [
                    ("b.txt", "apple apple apple pear"),
                    ("a.txt", ""),
                    ("c.txt", "pear pear plum fig"),
                ],
            ),
            (
                "empty-last",
                [
                    ("b.txt", "apple apple apple pear"),
                    ("c.txt", "pear pear plum fig"),
                    ("a.txt", ""),
                ],
            ),
        ];

        for (label, files) in layouts {
            for mode in [
                ConcordanceBackendMode::StrictIndex,
                ConcordanceBackendMode::Scan,
                ConcordanceBackendMode::DefaultIndex,
                ConcordanceBackendMode::Audit,
            ] {
                let dir = unique_temp_dir(&format!("evidence-{label}"));
                fs::create_dir_all(&dir).unwrap();
                let records = files
                    .iter()
                    .map(|(name, text)| write_text_record(&dir, name, text))
                    .collect::<Vec<_>>();
                let cleaning = CleaningConfig::default();
                let corpus = CorpusState::new();
                let corpus_version = corpus.load(Some(dir.clone()), records.clone());
                let cache = ExtractionCache::new();
                let analysis = build_analysis_state(&records, Some(&dir), &cleaning, &cache);
                let analysis_corpus = analysis.corpus(&cleaning).unwrap();
                let b_id = picker_id_for(&analysis_corpus, "b.txt");
                let c_id = picker_id_for(&analysis_corpus, "c.txt");
                assert_eq!(b_id, 0, "{label}/{mode:?}");
                assert_eq!(c_id, 1, "{label}/{mode:?}");

                let index_state = ConcordanceIndexContextState::new(None);
                let index_context = index_state.context_handle();
                let collocation_cache = ConcordanceCollocationCache::new();

                let b_scope = AnalysisDocumentSelection {
                    all_documents: false,
                    ids: vec![b_id],
                    excluded_ids: Vec::new(),
                };
                let c_scope = AnalysisDocumentSelection {
                    all_documents: false,
                    ids: vec![c_id],
                    excluded_ids: Vec::new(),
                };

                // Scope b.txt -> 1 line from b.txt
                let b_result = search_concordance_with_state(
                    &concordance_query("pear", b_scope.clone()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                    &index_context,
                    mode,
                    |_| {},
                )
                .unwrap();
                let b_freq =
                    query_frequency_list(&analysis_corpus, &frequency_query(b_scope.clone()));
                assert_eq!(
                    b_result.selected_documents_total,
                    b_freq.selected_document_count
                );
                assert_eq!(b_result.selected_tokens_total, b_freq.scoped_total_tokens);
                assert_eq!(b_result.total_hits, 1, "{label}/{mode:?}");
                let b_rows = b_result.rows.unwrap();
                assert_eq!(b_rows[0].document_index, b_id);
                assert_eq!(b_rows[0].display_name, "b.txt");
                assert_eq!(b_result.distribution.unwrap().items[0].document_id, b_id);

                let b_colloc = query_concordance_collocations_with_state(
                    &collocation_query("pear", b_scope.clone()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                    &collocation_cache,
                    &index_context,
                    mode,
                    |_| {},
                )
                .unwrap();
                // One token for each occurrence of the query is left out.
                assert_eq!(b_colloc.n + b_colloc.f_node, b_freq.scoped_total_tokens);
                assert_eq!(b_colloc.f_node, 1);
                assert!(b_colloc.rows.iter().any(|row| row.surface == "apple"));
                assert!(b_colloc.rows.iter().all(|row| row.surface != "plum"));

                let b_compare = compare_expressions_with_state(
                    &compare_query(&["apple", "plum"], b_scope),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                )
                .unwrap();
                assert_eq!(
                    b_compare.selected_documents_total,
                    b_freq.selected_document_count
                );
                assert_eq!(b_compare.selected_tokens_total, b_freq.scoped_total_tokens);
                assert_eq!(b_compare.documents[0].document_id, b_id);
                assert_eq!(b_compare.documents[0].display_name, "b.txt");
                assert_eq!(b_compare.expressions[0].total_hits, 3);
                assert_eq!(b_compare.expressions[1].total_hits, 0);

                // Scope c.txt -> 2 lines from c.txt
                let c_result = search_concordance_with_state(
                    &concordance_query("pear", c_scope.clone()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                    &index_context,
                    mode,
                    |_| {},
                )
                .unwrap();
                let c_freq =
                    query_frequency_list(&analysis_corpus, &frequency_query(c_scope.clone()));
                assert_eq!(
                    c_result.selected_documents_total,
                    c_freq.selected_document_count
                );
                assert_eq!(c_result.selected_tokens_total, c_freq.scoped_total_tokens);
                assert_eq!(c_result.total_hits, 2, "{label}/{mode:?}");
                let c_rows = c_result.rows.unwrap();
                assert!(c_rows.iter().all(|row| row.document_index == c_id));
                assert!(c_rows.iter().all(|row| row.display_name == "c.txt"));
                assert_eq!(c_result.distribution.unwrap().items[0].document_id, c_id);

                let c_colloc = query_concordance_collocations_with_state(
                    &collocation_query("pear", c_scope.clone()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                    &collocation_cache,
                    &index_context,
                    mode,
                    |_| {},
                )
                .unwrap();
                // One token for each occurrence of the query is left out.
                assert_eq!(c_colloc.n + c_colloc.f_node, c_freq.scoped_total_tokens);
                assert_eq!(c_colloc.f_node, 2);
                assert!(c_colloc.rows.iter().any(|row| row.surface == "plum"));
                assert!(c_colloc.rows.iter().all(|row| row.surface != "apple"));

                let c_compare = compare_expressions_with_state(
                    &compare_query(&["apple", "plum"], c_scope),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                )
                .unwrap();
                assert_eq!(
                    c_compare.selected_documents_total,
                    c_freq.selected_document_count
                );
                assert_eq!(c_compare.selected_tokens_total, c_freq.scoped_total_tokens);
                assert_eq!(c_compare.documents[0].document_id, c_id);
                assert_eq!(c_compare.documents[0].display_name, "c.txt");
                assert_eq!(c_compare.expressions[0].total_hits, 0);
                assert_eq!(c_compare.expressions[1].total_hits, 1);

                // Wider context of line from b.txt -> b.txt
                let expanded_b = expand_concordance_context_with_state(
                    &ConcordanceExpansionQuery {
                        document_index: b_rows[0].document_index,
                        token_index: b_rows[0].token_index,
                        node_token_length: b_rows[0].node_token_length,
                        window_tokens: 10,
                    },
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                )
                .unwrap();
                assert_eq!(expanded_b.document_index, b_id);
                assert_eq!(expanded_b.display_name, "b.txt");
                assert_eq!(expanded_b.left_context, vec!["apple", "apple", "apple"]);

                // Wider context of line from c.txt -> c.txt
                let expanded_c = expand_concordance_context_with_state(
                    &ConcordanceExpansionQuery {
                        document_index: c_rows[0].document_index,
                        token_index: c_rows[0].token_index,
                        node_token_length: c_rows[0].node_token_length,
                        window_tokens: 10,
                    },
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                )
                .unwrap();
                assert_eq!(expanded_c.document_index, c_id);
                assert_eq!(expanded_c.display_name, "c.txt");
                assert!(expanded_c.right_context.contains(&"plum".to_string()));

                let _ = fs::remove_dir_all(&dir);
            }
        }
    }

    #[test]
    fn non_analysis_record_order_shares_one_document_identity_across_all_views() {
        let dir = unique_temp_dir("unsorted-records");
        fs::create_dir_all(&dir).unwrap();
        // Deliberately reversed relative to compare_document_records, with empty files mixed in.
        let records = vec![
            write_text_record(&dir, "z_empty.txt", ""),
            write_text_record(&dir, "d.txt", "pear quince elder"),
            write_text_record(&dir, "m_empty.txt", "   \n  "),
            write_text_record(&dir, "c.txt", "pear pear plum fig"),
            write_text_record(&dir, "b.txt", "apple apple apple pear"),
            write_text_record(&dir, "a_empty.txt", ""),
        ];
        let cleaning = CleaningConfig::default();
        let corpus = CorpusState::new();
        let corpus_version = corpus.load(Some(dir.clone()), records.clone());
        let cache = ExtractionCache::new();
        let analysis = build_analysis_state(&records, Some(&dir), &cleaning, &cache);
        let analysis_corpus = analysis.corpus(&cleaning).unwrap();

        let picker = query_analysis_documents(
            &analysis_corpus,
            &AnalysisDocumentSelection::default(),
            "",
            0,
            20,
        );
        let expected_ids = picker
            .items
            .iter()
            .map(|item| (item.id, item.relative_path.clone()))
            .collect::<Vec<_>>();
        assert_eq!(
            expected_ids,
            vec![
                (0, "b.txt".to_string()),
                (1, "c.txt".to_string()),
                (2, "d.txt".to_string()),
            ]
        );

        let overview_evidence = query_overview_distribution_evidence(
            &analysis_corpus,
            &corpuswright_core::analysis::OverviewDistributionEvidenceQuery {
                metric: OverviewDistributionMetric::DocumentLength,
                lower_bound: None,
                upper_bound: None,
                lower_inclusive: true,
                upper_inclusive: true,
                descending: false,
                offset: 0,
                limit: 20,
            },
        )
        .unwrap();
        let mut overview_ids = overview_evidence
            .items
            .iter()
            .map(|item| (item.document_id, item.relative_path.clone()))
            .collect::<Vec<_>>();
        overview_ids.sort_by_key(|(id, _)| *id);
        assert_eq!(overview_ids, expected_ids);

        let term_dist = query_term_distribution(
            &analysis_corpus,
            "pear",
            &TermDistributionQuery {
                selection: AnalysisDocumentSelection::default(),
                group_by: FrequencyGroupMode::Surface,
                case_fold: true,
                language: None,
                token_class: FrequencyTokenClass::All,
                pos_filter: None,
                offset: 0,
                limit: 20,
            },
        );
        let mut freq_dist_ids = term_dist
            .items
            .iter()
            .map(|item| (item.document_id, item.relative_path.clone()))
            .collect::<Vec<_>>();
        freq_dist_ids.sort_by_key(|(id, _)| *id);
        assert_eq!(freq_dist_ids, expected_ids);

        // Check inclusion of [b.txt, d.txt] and exclusion of [c.txt] produce identical results.
        let include_bd = AnalysisDocumentSelection {
            all_documents: false,
            ids: vec![0, 2],
            excluded_ids: Vec::new(),
        };
        let exclude_c = AnalysisDocumentSelection {
            all_documents: true,
            ids: Vec::new(),
            excluded_ids: vec![1],
        };

        for selection in [include_bd, exclude_c] {
            let freq = query_frequency_list(&analysis_corpus, &frequency_query(selection.clone()));
            assert_eq!(freq.selected_document_count, 2);
            assert_eq!(freq.scoped_total_tokens, 7);

            for mode in [
                ConcordanceBackendMode::StrictIndex,
                ConcordanceBackendMode::Scan,
            ] {
                let index_state = ConcordanceIndexContextState::new(None);
                let index_context = index_state.context_handle();
                let collocation_cache = ConcordanceCollocationCache::new();

                let conc = search_concordance_with_state(
                    &concordance_query("pear", selection.clone()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                    &index_context,
                    mode,
                    |_| {},
                )
                .unwrap();
                assert_eq!(conc.selected_documents_total, freq.selected_document_count);
                assert_eq!(conc.selected_tokens_total, freq.scoped_total_tokens);
                assert_eq!(conc.total_hits, 2);
                let conc_docs = conc
                    .rows
                    .unwrap()
                    .into_iter()
                    .map(|row| (row.document_index, row.display_name))
                    .collect::<Vec<_>>();
                assert_eq!(
                    conc_docs,
                    vec![(0, "b.txt".to_string()), (2, "d.txt".to_string())]
                );
                let mut dist_docs = conc
                    .distribution
                    .unwrap()
                    .items
                    .into_iter()
                    .map(|item| (item.document_id, item.display_name))
                    .collect::<Vec<_>>();
                dist_docs.sort_by_key(|(id, _)| *id);
                assert_eq!(
                    dist_docs,
                    vec![(0, "b.txt".to_string()), (2, "d.txt".to_string())]
                );

                let colloc = query_concordance_collocations_with_state(
                    &collocation_query("pear", selection.clone()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                    &collocation_cache,
                    &index_context,
                    mode,
                    |_| {},
                )
                .unwrap();
                // One token for each occurrence of the query is left out.
                assert_eq!(colloc.n + colloc.f_node, freq.scoped_total_tokens);
                assert_eq!(colloc.f_node, 2);
                assert!(colloc.rows.iter().any(|row| row.surface == "apple"));
                assert!(colloc.rows.iter().any(|row| row.surface == "quince"));
                assert!(colloc.rows.iter().all(|row| row.surface != "plum"));

                let compare = compare_expressions_with_state(
                    &compare_query(&["apple", "plum", "quince"], selection.clone()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                )
                .unwrap();
                assert_eq!(
                    compare.selected_documents_total,
                    freq.selected_document_count
                );
                assert_eq!(compare.selected_tokens_total, freq.scoped_total_tokens);
                assert_eq!(
                    compare
                        .documents
                        .iter()
                        .map(|doc| (doc.document_id, doc.display_name.clone()))
                        .collect::<Vec<_>>(),
                    vec![(0, "b.txt".to_string()), (2, "d.txt".to_string())]
                );
                assert_eq!(compare.expressions[0].total_hits, 3);
                assert_eq!(compare.expressions[1].total_hits, 0);
                assert_eq!(compare.expressions[2].total_hits, 1);

                // Wider context matches both b.txt (0) and d.txt (2).
                let expanded_d = expand_concordance_context_with_state(
                    &ConcordanceExpansionQuery {
                        document_index: 2,
                        token_index: 0,
                        node_token_length: 1,
                        window_tokens: 10,
                    },
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                )
                .unwrap();
                assert_eq!(expanded_d.document_index, 2);
                assert_eq!(expanded_d.display_name, "d.txt");
            }
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn caches_never_reuse_concordance_or_collocations_across_different_analyses() {
        let dir = unique_temp_dir("cache-isolation");
        fs::create_dir_all(&dir).unwrap();
        let records = vec![
            write_text_record(&dir, "a.txt", ""),
            write_text_record(&dir, "b.txt", "apple apple apple pear"),
            write_text_record(&dir, "c.txt", "pear pear plum fig"),
        ];
        let cleaning = CleaningConfig::default();
        let corpus = CorpusState::new();
        let corpus_version = corpus.load(Some(dir.clone()), records.clone());
        let cache = ExtractionCache::new();
        let index_state = ConcordanceIndexContextState::new(None);
        let index_context = index_state.context_handle();
        let collocation_cache = ConcordanceCollocationCache::new();

        // First analysis covers only [b.txt, c.txt] because a.txt is empty.
        let analysis_one = build_analysis_state(&records, Some(&dir), &cleaning, &cache);
        let all = AnalysisDocumentSelection::default();
        let conc_one = search_concordance_with_state(
            &concordance_query("pear", all.clone()),
            corpus_version,
            &cleaning,
            &corpus,
            &analysis_one,
            &cache,
            &index_context,
            ConcordanceBackendMode::StrictIndex,
            |_| {},
        )
        .unwrap();
        assert_eq!(conc_one.selected_documents_total, 2);
        assert_eq!(conc_one.selected_tokens_total, 8);
        assert_eq!(conc_one.total_hits, 3);

        let colloc_one = query_concordance_collocations_with_state(
            &collocation_query("pear", all.clone()),
            corpus_version,
            &cleaning,
            &corpus,
            &analysis_one,
            &cache,
            &collocation_cache,
            &index_context,
            ConcordanceBackendMode::StrictIndex,
            |_| {},
        )
        .unwrap();
        // Eight tokens, three of them occurrences of the query.
        assert_eq!(colloc_one.n, 5);
        assert_eq!(colloc_one.f_node, 3);

        // Populate a.txt and rebuild analysis under the same corpus_version and cleaning_config.
        fs::write(dir.join("a.txt"), "pear mango mango").unwrap();
        cache.clear();
        let analysis_two = build_analysis_state(&records, Some(&dir), &cleaning, &cache);
        assert_ne!(
            analysis_one
                .corpus(&cleaning)
                .unwrap()
                .documents_signature(),
            analysis_two
                .corpus(&cleaning)
                .unwrap()
                .documents_signature()
        );

        let conc_two = search_concordance_with_state(
            &concordance_query("pear", all.clone()),
            corpus_version,
            &cleaning,
            &corpus,
            &analysis_two,
            &cache,
            &index_context,
            ConcordanceBackendMode::StrictIndex,
            |_| {},
        )
        .unwrap();
        assert_eq!(conc_two.selected_documents_total, 3);
        assert_eq!(conc_two.selected_tokens_total, 11);
        assert_eq!(conc_two.total_hits, 4);
        assert_eq!(conc_two.rows.unwrap()[0].display_name, "a.txt");

        let colloc_two = query_concordance_collocations_with_state(
            &collocation_query("pear", all),
            corpus_version,
            &cleaning,
            &corpus,
            &analysis_two,
            &cache,
            &collocation_cache,
            &index_context,
            ConcordanceBackendMode::StrictIndex,
            |_| {},
        )
        .unwrap();
        assert_eq!(colloc_two.n, 7);
        assert_eq!(colloc_two.f_node, 4);
        assert!(colloc_two.rows.iter().any(|row| row.surface == "mango"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_profile_reads_the_index_and_the_groups_of_its_own_analysis() {
        let dir = unique_temp_dir("profile");
        for folder in ["one", "two"] {
            fs::create_dir_all(dir.join(folder)).unwrap();
        }
        // The empty text is not part of the analysis, so the IDs differ from the list of files.
        let records = vec![
            write_text_record(&dir, "one/a.txt", ""),
            write_text_record(&dir, "one/b.txt", "pear apple pear"),
            write_text_record(&dir, "two/c.txt", "fig pear"),
        ];
        let cleaning = CleaningConfig::default();
        let corpus = CorpusState::new();
        let corpus_version = corpus.load(Some(dir.clone()), records.clone());
        let cache = ExtractionCache::new();
        let index_state = ConcordanceIndexContextState::new(None);
        let index_context = index_state.context_handle();
        let analysis = build_analysis_state(&records, Some(&dir), &cleaning, &cache);
        let profile = |analysis: &AnalysisState| {
            prepare_concordance_profile(
                ConcordanceProfileQuery {
                    selection: AnalysisDocumentSelection::default(),
                    query: "pear".to_string(),
                    case_sensitive: false,
                    intervals: 5,
                },
                corpus_version,
                &cleaning,
                &corpus,
                analysis,
                &cache,
                &index_context,
            )?
            .run(|_| {})
        };

        let first = profile(&analysis).unwrap();
        assert_eq!(first.total_hits, 3);
        assert_eq!(
            first
                .groups
                .iter()
                .map(|group| (
                    group.occurrences,
                    group.selected_tokens,
                    group.intervals.clone()
                ))
                .collect::<Vec<_>>(),
            [(2, 3, vec![1, 0, 1]), (1, 2, vec![0, 1])]
        );
        assert_eq!(first.document_ids, [0, 1]);
        assert_eq!(first.document_counts, [2, 1]);

        fs::write(dir.join("one/a.txt"), "pear pear").unwrap();
        cache.clear();
        let rebuilt = build_analysis_state(&records, Some(&dir), &cleaning, &cache);
        index_state.clear();
        assert!(index_context.cache.lock().unwrap().entry.is_none());
        let second = profile(&rebuilt).unwrap();
        assert_eq!(second.total_hits, 5);
        assert_eq!(second.document_ids, [0, 1, 2]);

        rebuilt.mark_stale();
        assert!(profile(&rebuilt).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disappearing_or_mutated_files_after_build_do_not_shift_other_document_ids() {
        for mutation in ["remove-middle", "empty-middle", "populate-skipped"] {
            let dir = unique_temp_dir(&format!("mutation-{mutation}"));
            fs::create_dir_all(&dir).unwrap();
            let records = vec![
                write_text_record(&dir, "0_skipped.txt", ""),
                write_text_record(&dir, "a.txt", "pear alpha"),
                write_text_record(&dir, "b.txt", "pear beta beta"),
                write_text_record(&dir, "c.txt", "pear gamma"),
            ];
            let cleaning = CleaningConfig::default();
            let corpus = CorpusState::new();
            let corpus_version = corpus.load(Some(dir.clone()), records.clone());
            let cache = ExtractionCache::new();
            let analysis = build_analysis_state(&records, Some(&dir), &cleaning, &cache);
            let analysis_corpus = analysis.corpus(&cleaning).unwrap();
            assert_eq!(picker_id_for(&analysis_corpus, "a.txt"), 0);
            assert_eq!(picker_id_for(&analysis_corpus, "b.txt"), 1);
            assert_eq!(picker_id_for(&analysis_corpus, "c.txt"), 2);

            cache.clear();
            match mutation {
                "remove-middle" => fs::remove_file(dir.join("b.txt")).unwrap(),
                "empty-middle" => fs::write(dir.join("b.txt"), "").unwrap(),
                "populate-skipped" => {
                    fs::write(dir.join("0_skipped.txt"), "pear intruder").unwrap();
                }
                _ => unreachable!(),
            }

            let expected_docs = if mutation == "populate-skipped" {
                vec![
                    (0, "a.txt".to_string()),
                    (1, "b.txt".to_string()),
                    (2, "c.txt".to_string()),
                ]
            } else {
                vec![(0, "a.txt".to_string()), (2, "c.txt".to_string())]
            };

            for mode in [
                ConcordanceBackendMode::StrictIndex,
                ConcordanceBackendMode::Scan,
            ] {
                let index_state = ConcordanceIndexContextState::new(None);
                let index_context = index_state.context_handle();
                let collocation_cache = ConcordanceCollocationCache::new();

                let conc = search_concordance_with_state(
                    &concordance_query("pear", AnalysisDocumentSelection::default()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                    &index_context,
                    mode,
                    |_| {},
                )
                .unwrap();
                let rows = conc.rows.unwrap();
                assert_eq!(
                    rows.iter()
                        .map(|row| (row.document_index, row.display_name.clone()))
                        .collect::<Vec<_>>(),
                    expected_docs,
                    "{mutation}/{mode:?}"
                );
                assert!(rows.iter().all(|row| row.display_name != "0_skipped.txt"));

                let colloc = query_concordance_collocations_with_state(
                    &collocation_query("pear", AnalysisDocumentSelection::default()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                    &collocation_cache,
                    &index_context,
                    mode,
                    |_| {},
                )
                .unwrap();
                assert!(colloc.rows.iter().any(|row| row.surface == "alpha"));
                assert!(colloc.rows.iter().any(|row| row.surface == "gamma"));
                assert!(colloc.rows.iter().all(|row| row.surface != "intruder"));

                let compare = compare_expressions_with_state(
                    &compare_query(&["alpha", "gamma"], AnalysisDocumentSelection::default()),
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                )
                .unwrap();
                assert_eq!(
                    compare
                        .documents
                        .iter()
                        .map(|doc| (doc.document_id, doc.display_name.clone()))
                        .collect::<Vec<_>>(),
                    expected_docs,
                    "{mutation}/compare"
                );

                // Wider context for c.txt (index 2) stays on c.txt.
                let expanded_c = expand_concordance_context_with_state(
                    &ConcordanceExpansionQuery {
                        document_index: 2,
                        token_index: 0,
                        node_token_length: 1,
                        window_tokens: 10,
                    },
                    corpus_version,
                    &cleaning,
                    &corpus,
                    &analysis,
                    &cache,
                )
                .unwrap();
                assert_eq!(expanded_c.document_index, 2);
                assert_eq!(expanded_c.display_name, "c.txt");
            }

            let _ = fs::remove_dir_all(&dir);
        }
    }
    #[test]
    fn persisted_exclusions_invalidate_old_analysis_and_wider_context() {
        use corpuswright_core::preparation::exclusions::project_context::ProjectPreparation;
        use corpuswright_core::preparation::exclusions::{
            PreparationExclusionSet, save_exclusions,
        };
        use corpuswright_core::preparation::inspection::PreparationLineRange;
        use corpuswright_core::project::sources::stable_project_source_id;
        let dir = unique_temp_dir("persisted-exclusions");
        fs::create_dir_all(&dir).unwrap();
        let records = vec![
            write_text_record(&dir, "a.txt", "alpha notice\npear survives"),
            write_text_record(&dir, "b.txt", "alpha notice\npear remains"),
        ];
        let corpus = CorpusState::new();
        let corpus_version = corpus.load(Some(dir.clone()), records.clone());
        let cache = ExtractionCache::new();
        let index = ConcordanceIndexContextState::new(None);
        let handle = index.context_handle();
        let initial = CleaningConfig::default();
        let analysis = build_analysis_state(&records, Some(&dir), &initial, &cache);
        let before = search_concordance_with_state(
            &concordance_query("notice", AnalysisDocumentSelection::default()),
            corpus_version,
            &initial,
            &corpus,
            &analysis,
            &cache,
            &handle,
            ConcordanceBackendMode::StrictIndex,
            |_| {},
        )
        .unwrap();
        assert_eq!(before.total_hits, 2);
        let mut set = PreparationExclusionSet::default();
        set.replace(
            stable_project_source_id(&dir, &records[0].source_path),
            "alpha notice\npear survives",
            vec![PreparationLineRange { start: 0, end: 0 }],
        )
        .unwrap();
        save_exclusions(&dir, &set).unwrap();
        let ids = records
            .iter()
            .map(|record| stable_project_source_id(&dir, &record.source_path))
            .collect();
        cache.bind_preparation_project(
            ProjectPreparation::new(dir.clone(), true, records.clone(), ids, None).unwrap(),
        );
        let changed = CleaningConfig {
            prepare_exclusions_digest: set.digest(),
            ..initial.clone()
        };
        analysis.mark_stale();
        index.cancel();
        index.clear();
        assert!(
            prepare_concordance_search(
                &concordance_query("notice", AnalysisDocumentSelection::default()),
                corpus_version,
                &initial,
                &corpus,
                &analysis,
                &cache,
                &handle,
                ConcordanceBackendMode::StrictIndex
            )
            .is_err()
        );
        assert!(
            prepare_concordance_expansion(
                &ConcordanceExpansionQuery {
                    document_index: 0,
                    token_index: 1,
                    node_token_length: 1,
                    window_tokens: 10
                },
                corpus_version,
                &changed,
                &corpus,
                &analysis,
                &cache
            )
            .is_err()
        );
        let rebuilt = build_analysis_state(&records, Some(&dir), &changed, &cache);
        let after = search_concordance_with_state(
            &concordance_query("notice", AnalysisDocumentSelection::default()),
            corpus_version,
            &changed,
            &corpus,
            &rebuilt,
            &cache,
            &handle,
            ConcordanceBackendMode::StrictIndex,
            |_| {},
        )
        .unwrap();
        assert_eq!(after.total_hits, 1);
        assert_eq!(after.rows.as_ref().unwrap()[0].display_name, "b.txt");
        let context = expand_concordance_context_with_state(
            &ConcordanceExpansionQuery {
                document_index: 0,
                token_index: 0,
                node_token_length: 1,
                window_tokens: 10,
            },
            corpus_version,
            &changed,
            &corpus,
            &rebuilt,
            &cache,
        )
        .unwrap();
        assert_eq!(context.display_name, "a.txt");
        assert_eq!(context.node, "pear");
        assert!(context.left_context.is_empty());
        assert_eq!(context.right_context, ["survives"]);
        let _ = fs::remove_dir_all(&dir);
    }
}
