//! Adapts Tauri analysis requests to core builds and bounded queries.
//!
//! Commands own state extraction, build generations, cancellation, progress events, and response
//! serialisation. Corpus construction and analytical definitions remain core responsibilities.

use crate::features::concordance::state::{
    ConcordanceCollocationCache, ConcordanceIndexContextState,
};
use crate::features::corpus::state::CorpusState;
use crate::features::pdf::service::duration_ms;
use crate::features::project;
use crate::features::sources::{project_annotation_cache_dir, resolve_analysis_input_for_record};
use crate::runtime::config::DesktopRuntimeConfig;
use crate::runtime::sync::{read_checked, write_checked};
use corpuswright_core::analysis::commands::AnalysisBuildEnvironment;
use corpuswright_core::analysis::{
    AnalysisBuildError, AnalysisBuildProgress, AnalysisCorpus, AnalysisDocumentPage,
    AnalysisDocumentSelection, AnnotatedFrequencyQuery, AnnotatedFrequencyResult,
    AnnotatedGroupFrequencyQuery, AnnotatedGroupFrequencyResult, AnnotatedTermDistributionQuery,
    AnnotationLayerBuildOptions, CorpusOverview, CorpusOverviewContext, CorpusProfile,
    DocumentGroup, FrequencyGroupMode, FrequencyPage, FrequencyQuery, FrequencyRowQuery,
    FrequencyTokenClass, GroupFrequencyQuery, GroupFrequencyResult,
    OverviewDistributionEvidencePage, OverviewDistributionEvidenceQuery, OverviewDistributionQuery,
    OverviewDistributionResult, TermDistributionPage, TermDistributionQuery, TermForms,
    TermTopDocuments, VocabularyMap, annotation_cache_availability_for_corpus,
    build_analysis_corpus, build_and_write_annotation_cache_with_reusable_surface_corpus,
    export_annotated_frequency, export_annotated_group_frequencies, export_frequency_list,
    export_group_frequencies, query_analysis_documents, query_annotated_frequency,
    query_annotated_group_frequencies, query_annotated_term_distribution, query_corpus_profile,
    query_document_groups, query_frequency_list, query_group_frequencies,
    query_overview_distribution, query_overview_distribution_evidence, query_term_distribution,
    query_term_forms, query_term_top_documents, query_vocabulary_map,
};
#[cfg(test)]
use corpuswright_core::analysis::{AnalysisBuildOptions, cleaning_config_signature};
use corpuswright_core::corpus::DocumentRecord;
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::sources::cache::ExtractionCache;
use corpuswright_core::text::language::resolve_effective_document_languages;
#[cfg(test)]
use corpuswright_core::text::tokenisation::TokenizationConfig;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::path::BaseDirectory;
use tauri::{Emitter, Manager, Window};

use super::annotation_state::AnnotationBuildState;
use super::state::{
    ANALYSIS_STATE_RESOURCE, AnalysisBuildProgressPayload, AnalysisBuildRequest,
    AnalysisBuildStateKind, AnalysisBuildStatus, AnalysisState,
};

fn udpipe_model_dir(window: &Window, runtime: &DesktopRuntimeConfig) -> Option<std::path::PathBuf> {
    runtime
        .udpipe_model_override()
        .map(ToOwned::to_owned)
        .or_else(|| {
            window
                .app_handle()
                .path()
                .resolve("udpipe", BaseDirectory::Resource)
                .ok()
        })
}

pub(crate) fn project_effective_language_overrides(
    project_root: Option<&Path>,
    records: &[DocumentRecord],
) -> Result<HashMap<usize, String>, String> {
    let Some(project_root) = project_root else {
        return Ok(HashMap::new());
    };
    let language = project::project_language_for_root(project_root)?;
    Ok(resolve_effective_document_languages(language, records))
}

pub(crate) fn analysis_progress_payload(
    progress: AnalysisBuildProgress,
    started_at: Instant,
) -> AnalysisBuildProgressPayload {
    AnalysisBuildProgressPayload {
        files_done: progress.files_done,
        files_total: progress.files_total,
        tokens_seen: progress.tokens_seen,
        types_seen: progress.types_seen,
        current_phase: progress.current_phase,
        elapsed_ms: duration_ms(started_at.elapsed()),
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn build_annotation_cache_command(
    request: AnalysisBuildRequest,
    corpus: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
    inventory: tauri::State<'_, project::ProjectSourceInventoryState>,
    analysis: tauri::State<'_, AnalysisState>,
    annotation: tauri::State<'_, AnnotationBuildState>,
    runtime: tauri::State<'_, DesktopRuntimeConfig>,
    window: Window,
) -> Result<
    corpuswright_core::analysis::AnnotationCacheBuildReport,
    corpuswright_core::analysis::AnnotationCacheBuildError,
> {
    let (records, project_root) = match request.indices {
        Some(indices) => corpus
            .records_and_root_for_indices(&indices, request.corpus_version)
            .map_err(|e| {
                corpuswright_core::analysis::AnnotationCacheBuildError::SurfaceBuildFailed {
                    error: e,
                }
            })?,
        None => corpus
            .all_records_and_root(request.corpus_version)
            .map_err(|e| {
                corpuswright_core::analysis::AnnotationCacheBuildError::SurfaceBuildFailed {
                    error: e,
                }
            })?,
    };
    if records.is_empty() {
        return Err(
            corpuswright_core::analysis::AnnotationCacheBuildError::SurfaceBuildFailed {
                error: "No text is available for analysis.".to_string(),
            },
        );
    }

    let overview_context = if let Some(root) = project_root.as_deref() {
        let summary = inventory.summary(root).map_err(|e| {
            corpuswright_core::analysis::AnnotationCacheBuildError::SurfaceBuildFailed { error: e }
        })?;
        CorpusOverviewContext {
            sources_in_project: Some(summary.total_count),
            sources_with_warnings: Some(summary.warning_count),
            failed_sources: summary.status_counts.failed,
            config_version: None,
            metadata_attached: false,
        }
    } else {
        CorpusOverviewContext {
            sources_in_project: Some(records.len()),
            sources_with_warnings: None,
            failed_sources: 0,
            config_version: None,
            metadata_attached: false,
        }
    };

    let cache_dir = project_root.as_deref().map(project_annotation_cache_dir);
    let language_overrides =
        project_effective_language_overrides(project_root.as_deref(), &records).map_err(|e| {
            corpuswright_core::analysis::AnnotationCacheBuildError::SurfaceBuildFailed { error: e }
        })?;

    let udpipe_model_dir = udpipe_model_dir(&window, &runtime);

    let analysis_options = AnalysisBuildEnvironment {
        built_at: jiff::Timestamp::now().to_string(),
        overview_context,
        udpipe_model_dir: udpipe_model_dir.clone(),
        language_overrides: language_overrides.clone(),
        annotation_cache_root: cache_dir,
    }
    .options(request.build_signature, &request.cleaning_config);

    let annotation_options = AnnotationLayerBuildOptions {
        udpipe_model_dir,
        language_overrides,
    };

    let cleaning_config = request.cleaning_config;
    let cache_inner = cache.for_preparation(&cleaning_config).map_err(|error| {
        corpuswright_core::analysis::AnnotationCacheBuildError::SurfaceBuildFailed { error }
    })?;
    let reusable_surface_corpus = analysis.reusable_corpus_for_annotation();
    let cancel = annotation.begin();
    let cancel_for_task = cancel.clone();

    let task_result = tauri::async_runtime::spawn_blocking(move || {
        build_and_write_annotation_cache_with_reusable_surface_corpus(
            &records,
            analysis_options,
            annotation_options,
            &cancel_for_task,
            |record| {
                Ok(resolve_analysis_input_for_record(
                    record,
                    project_root.as_deref(),
                    &cleaning_config,
                    &cache_inner,
                ))
            },
            move |progress| {
                let _ = window.emit("annotation-build-progress", progress);
            },
            reusable_surface_corpus.as_deref(),
        )
    })
    .await
    .map_err(
        |e| corpuswright_core::analysis::AnnotationCacheBuildError::SurfaceBuildFailed {
            error: e.to_string(),
        },
    );

    annotation.finish(&cancel);

    let report = task_result??;

    Ok(report)
}

#[tauri::command]
pub(crate) fn cancel_annotation_cache_build_command(
    annotation: tauri::State<'_, AnnotationBuildState>,
) -> Result<(), String> {
    annotation.cancel();
    Ok(())
}

fn ensure_analysis_not_building(analysis: &AnalysisState) -> Result<(), String> {
    if read_checked(&analysis.inner, ANALYSIS_STATE_RESOURCE)?.state
        == AnalysisBuildStateKind::Building
    {
        return Err("An analysis corpus build is already running.".to_string());
    }
    Ok(())
}

fn compute_corpus_overview(
    analysis: &AnalysisState,
    cleaning_config: &CleaningConfig,
) -> Result<CorpusOverview, String> {
    Ok(analysis.corpus(cleaning_config)?.overview().clone())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn build_analysis_corpus_command(
    request: AnalysisBuildRequest,
    corpus: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
    analysis: tauri::State<'_, AnalysisState>,
    inventory: tauri::State<'_, project::ProjectSourceInventoryState>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    runtime: tauri::State<'_, DesktopRuntimeConfig>,
    window: Window,
) -> Result<CorpusOverview, String> {
    let (records, project_root) = match request.indices {
        Some(indices) => corpus.records_and_root_for_indices(&indices, request.corpus_version)?,
        None => corpus.all_records_and_root(request.corpus_version)?,
    };
    if records.is_empty() {
        return Err("No text is available for analysis.".to_string());
    }
    ensure_analysis_not_building(&analysis)?;

    let overview_context = if let Some(root) = project_root.as_deref() {
        let summary = inventory.summary(root)?;
        CorpusOverviewContext {
            sources_in_project: Some(summary.total_count),
            sources_with_warnings: Some(summary.warning_count),
            failed_sources: summary.status_counts.failed,
            config_version: None,
            metadata_attached: false,
        }
    } else {
        CorpusOverviewContext {
            sources_in_project: Some(records.len()),
            sources_with_warnings: None,
            failed_sources: 0,
            config_version: None,
            metadata_attached: false,
        }
    };
    let language_overrides =
        project_effective_language_overrides(project_root.as_deref(), &records)?;
    let annotation_cache_root = project_root.as_deref().map(project_annotation_cache_dir);
    let scoped_cache = cache.for_preparation(&request.cleaning_config)?;
    let live_cache = scoped_cache.clone();

    let cancel = analysis.cancel.begin();
    // Each build receives a generation before background work begins. Progress and completion may
    // update shared state only while that generation remains current.
    let build_generation = match analysis.begin_build() {
        Ok(generation) => generation,
        Err(error) => {
            analysis.cancel.finish(&cancel);
            return Err(error);
        }
    };

    let analysis_inner = analysis.inner.clone();
    let cancel_for_task = cancel.clone();
    let cache = scoped_cache;
    let started_at = Instant::now();
    let built_at = jiff::Timestamp::now().to_string();
    let build_signature = request.build_signature;
    let cleaning_config = request.cleaning_config;
    let udpipe_model_dir = udpipe_model_dir(&window, &runtime);
    let task = tauri::async_runtime::spawn_blocking(move || {
        let mut last_emit = Instant::now()
            .checked_sub(Duration::from_secs(1))
            .unwrap_or_else(Instant::now);
        let mut last_phase = None;
        build_analysis_corpus(
            &records,
            AnalysisBuildEnvironment {
                built_at,
                overview_context,
                udpipe_model_dir,
                language_overrides,
                annotation_cache_root,
            }
            .options(build_signature, &cleaning_config),
            &cancel_for_task,
            |record| {
                Ok(resolve_analysis_input_for_record(
                    record,
                    project_root.as_deref(),
                    &cleaning_config,
                    &cache,
                ))
            },
            |progress| {
                let phase_changed = last_phase != Some(progress.current_phase);
                let complete = progress.files_done == progress.files_total;
                if !phase_changed && !complete && last_emit.elapsed() < Duration::from_millis(100) {
                    return;
                }
                last_phase = Some(progress.current_phase);
                last_emit = Instant::now();
                let payload = analysis_progress_payload(progress, started_at);
                let Ok(mut inner) = write_checked(&analysis_inner, ANALYSIS_STATE_RESOURCE) else {
                    return;
                };
                if inner.generation != build_generation {
                    return;
                }
                inner.progress = Some(payload.clone());
                drop(inner);
                let _ = window.emit("analysis-build-progress", payload);
            },
        )
    });

    let task_result = task.await;
    analysis.cancel.finish(&cancel);
    if read_checked(&analysis.inner, ANALYSIS_STATE_RESOURCE)?.generation != build_generation {
        return Err("Analysis build cancelled.".to_string());
    }
    let answer = match task_result {
        Ok(Ok(corpus)) => {
            let overview = corpus.overview().clone();
            if overview.document_count == 0 {
                let message = "No usable text is available for analysis.".to_string();
                analysis.fail_build(&message)?;
                Err(message)
            } else {
                analysis.finish_build(corpus, live_cache)?;
                Ok(overview)
            }
        }
        Ok(Err(AnalysisBuildError::Cancelled)) => {
            analysis.leave_build()?;
            return Err("Analysis build cancelled.".to_string());
        }
        Ok(Err(error)) => {
            let message = error.to_string();
            eprintln!(
                "[desktop-error] boundary=analysis_build code={}",
                crate::runtime::error::classify_message(&message).code()
            );
            analysis.fail_build(&message)?;
            Err(message)
        }
        Err(error) => {
            let message = format!("Analysis build task failed: {error}");
            eprintln!(
                "[desktop-error] boundary=analysis_build code={}",
                crate::runtime::error::classify_message(&message).code()
            );
            analysis.fail_build(&message)?;
            Err(message)
        }
    };
    // The former analysis has gone, and what was kept for its queries goes with it.
    index_context.clear();
    collocation_cache.clear();
    answer
}

#[tauri::command(async)]
pub(crate) fn cancel_analysis_build_command(analysis: tauri::State<'_, AnalysisState>) {
    analysis.cancel.cancel();
}

#[tauri::command(async)]
pub(crate) fn get_analysis_build_status_command(
    analysis: tauri::State<'_, AnalysisState>,
    cleaning_config: CleaningConfig,
) -> AnalysisBuildStatus {
    analysis.status(&cleaning_config)
}

#[tauri::command(async)]
pub(crate) fn compute_corpus_overview_command(
    analysis: tauri::State<'_, AnalysisState>,
    cleaning_config: CleaningConfig,
) -> Result<CorpusOverview, String> {
    compute_corpus_overview(&analysis, &cleaning_config)
}

/// Owned input for the profile of the whole corpus. The command and the tests both build it with
/// [`prepare_corpus_profile`].
pub(crate) struct CorpusProfileRequest {
    analysis_corpus: Arc<AnalysisCorpus>,
}

pub(crate) fn prepare_corpus_profile(
    cleaning_config: &CleaningConfig,
    analysis: &AnalysisState,
) -> Result<CorpusProfileRequest, String> {
    Ok(CorpusProfileRequest {
        analysis_corpus: analysis.corpus(cleaning_config)?,
    })
}

impl CorpusProfileRequest {
    pub(crate) fn run(self) -> CorpusProfile {
        query_corpus_profile(&self.analysis_corpus)
    }
}

#[tauri::command]
pub(crate) async fn query_corpus_profile_command(
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<CorpusProfile, String> {
    let request = prepare_corpus_profile(&cleaning_config, &analysis)?;
    tauri::async_runtime::spawn_blocking(move || request.run())
        .await
        .map_err(|error| format!("Corpus profile query task failed: {error}"))
}

/// Owned input for the vocabulary map of the whole corpus. The command and the tests both build
/// it with [`prepare_vocabulary_map`].
pub(crate) struct VocabularyMapRequest {
    analysis_corpus: Arc<AnalysisCorpus>,
    minimum_frequency: u64,
}

pub(crate) fn prepare_vocabulary_map(
    minimum_frequency: u64,
    cleaning_config: &CleaningConfig,
    analysis: &AnalysisState,
) -> Result<VocabularyMapRequest, String> {
    Ok(VocabularyMapRequest {
        analysis_corpus: analysis.corpus(cleaning_config)?,
        minimum_frequency,
    })
}

impl VocabularyMapRequest {
    pub(crate) fn run(self) -> VocabularyMap {
        query_vocabulary_map(&self.analysis_corpus, self.minimum_frequency)
    }
}

#[tauri::command]
pub(crate) async fn query_vocabulary_map_command(
    minimum_frequency: u64,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<VocabularyMap, String> {
    let request = prepare_vocabulary_map(minimum_frequency, &cleaning_config, &analysis)?;
    tauri::async_runtime::spawn_blocking(move || request.run())
        .await
        .map_err(|error| format!("Vocabulary map query task failed: {error}"))
}

/// Owned input for the document groups of the whole corpus. The command and the tests both build
/// it with [`prepare_document_groups`].
pub(crate) struct DocumentGroupsRequest {
    analysis_corpus: Arc<AnalysisCorpus>,
}

pub(crate) fn prepare_document_groups(
    cleaning_config: &CleaningConfig,
    analysis: &AnalysisState,
) -> Result<DocumentGroupsRequest, String> {
    Ok(DocumentGroupsRequest {
        analysis_corpus: analysis.corpus(cleaning_config)?,
    })
}

impl DocumentGroupsRequest {
    pub(crate) fn run(self) -> Vec<DocumentGroup> {
        query_document_groups(&self.analysis_corpus)
    }
}

#[tauri::command]
pub(crate) async fn query_document_groups_command(
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<Vec<DocumentGroup>, String> {
    let request = prepare_document_groups(&cleaning_config, &analysis)?;
    tauri::async_runtime::spawn_blocking(move || request.run())
        .await
        .map_err(|error| format!("Document group query task failed: {error}"))
}

/// Owned input for the counts by document group. The command and the tests both build it with
/// [`prepare_group_frequencies`].
pub(crate) struct GroupFrequenciesRequest {
    analysis_corpus: Arc<AnalysisCorpus>,
    query: GroupFrequencyQuery,
}

pub(crate) fn prepare_group_frequencies(
    query: GroupFrequencyQuery,
    cleaning_config: &CleaningConfig,
    analysis: &AnalysisState,
) -> Result<GroupFrequenciesRequest, String> {
    Ok(GroupFrequenciesRequest {
        analysis_corpus: analysis.corpus(cleaning_config)?,
        query,
    })
}

impl GroupFrequenciesRequest {
    pub(crate) fn run(self) -> Result<GroupFrequencyResult, String> {
        query_group_frequencies(&self.analysis_corpus, &self.query)
    }
}

#[tauri::command]
pub(crate) async fn query_group_frequencies_command(
    query: GroupFrequencyQuery,
    export_rows: Option<bool>,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<GroupFrequencyResult, String> {
    if export_rows == Some(true) {
        let corpus = analysis.corpus(&cleaning_config)?;
        return tauri::async_runtime::spawn_blocking(move || {
            export_group_frequencies(&corpus, &query)
        })
        .await
        .map_err(|error| format!("Group frequency export failed: {error}"))?;
    }
    let request = prepare_group_frequencies(query, &cleaning_config, &analysis)?;
    tauri::async_runtime::spawn_blocking(move || request.run())
        .await
        .map_err(|error| format!("Group frequency query task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn query_annotated_group_frequencies_command(
    query: AnnotatedGroupFrequencyQuery,
    export_rows: Option<bool>,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<AnnotatedGroupFrequencyResult, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || {
        if export_rows == Some(true) {
            export_annotated_group_frequencies(&corpus, &query)
        } else {
            query_annotated_group_frequencies(&corpus, &query)
        }
    })
    .await
    .map_err(|error| format!("Annotated group frequency query task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn query_term_forms_command(
    query: FrequencyRowQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<TermForms, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_term_forms(&corpus, &query))
        .await
        .map_err(|error| format!("Term form query task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn query_term_top_documents_command(
    query: FrequencyRowQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<TermTopDocuments, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_term_top_documents(&corpus, &query))
        .await
        .map_err(|error| format!("Term document query task failed: {error}"))
}

#[tauri::command]
pub(crate) async fn query_frequency_list_command(
    query: FrequencyQuery,
    export_rows: Option<bool>,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
    runtime: tauri::State<'_, DesktopRuntimeConfig>,
) -> Result<FrequencyPage, String> {
    let timing_enabled = runtime.annotation_timing();
    let started_at = Instant::now();
    if timing_enabled {
        eprintln!(
            "annotation-frequency-query entry offset={} limit={} group_by={:?} case_fold={} pos_filter={:?}",
            query.offset, query.limit, query.group_by, query.case_fold, query.pos_filter
        );
    }

    let corpus = match analysis.corpus(&cleaning_config) {
        Ok(corpus) => corpus,
        Err(error) => {
            if timing_enabled {
                eprintln!(
                    "annotation-frequency-query exit duration_ms={} error={:?}",
                    duration_ms(started_at.elapsed()),
                    error
                );
            }
            return Err(error);
        }
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        if export_rows == Some(true) {
            export_frequency_list(&corpus, &query)
        } else {
            query_frequency_list(&corpus, &query)
        }
    })
    .await
    .map_err(|error| format!("Frequency query task failed: {error}"));

    if timing_enabled {
        match &result {
            Ok(page) => {
                if let Some(error) = &page.query_error {
                    eprintln!(
                        "annotation-frequency-query exit duration_ms={} error={:?}",
                        duration_ms(started_at.elapsed()),
                        error
                    );
                } else {
                    eprintln!(
                        "annotation-frequency-query exit duration_ms={} rows={} total_terms={}",
                        duration_ms(started_at.elapsed()),
                        page.items.len(),
                        page.total_terms
                    );
                }
            }
            Err(error) => {
                eprintln!(
                    "annotation-frequency-query exit duration_ms={} error={:?}",
                    duration_ms(started_at.elapsed()),
                    error
                );
            }
        }
    }

    result
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn query_annotated_frequency_command(
    query: AnnotatedFrequencyQuery,
    export_rows: Option<bool>,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    runtime: tauri::State<'_, DesktopRuntimeConfig>,
    window: Window,
) -> Result<AnnotatedFrequencyResult, String> {
    let analysis_corpus = analysis.corpus(&cleaning_config)?;
    let (records, project_root) = corpus.all_records_and_root(corpus_version)?;
    let language_overrides =
        project_effective_language_overrides(project_root.as_deref(), &records)?;
    let cache_root = project_root.as_deref().map(project_annotation_cache_dir);
    let udpipe_model_dir = udpipe_model_dir(&window, &runtime);
    tauri::async_runtime::spawn_blocking(move || {
        let cache = annotation_cache_availability_for_corpus(
            &analysis_corpus,
            &records,
            cache_root.as_deref(),
            udpipe_model_dir.as_deref(),
            &language_overrides,
        );
        if export_rows == Some(true) {
            export_annotated_frequency(&analysis_corpus, &query, cache)
        } else {
            query_annotated_frequency(&analysis_corpus, &query, cache)
        }
    })
    .await
    .map_err(|error| format!("Annotated frequency query task failed: {error}"))
}

#[tauri::command]
pub(crate) async fn query_analysis_documents_command(
    selection: AnalysisDocumentSelection,
    query: String,
    offset: usize,
    limit: usize,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<AnalysisDocumentPage, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || {
        query_analysis_documents(&corpus, &selection, &query, offset, limit)
    })
    .await
    .map_err(|error| format!("Analysis document query task failed: {error}"))
}

#[tauri::command]
pub(crate) async fn query_overview_distribution_command(
    query: OverviewDistributionQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<OverviewDistributionResult, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_overview_distribution(&corpus, &query))
        .await
        .map_err(|error| format!("Overview distribution query task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn query_overview_distribution_evidence_command(
    query: OverviewDistributionEvidenceQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<OverviewDistributionEvidencePage, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || {
        query_overview_distribution_evidence(&corpus, &query)
    })
    .await
    .map_err(|error| format!("Overview distribution evidence task failed: {error}"))?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn query_term_distribution_command(
    token: String,
    selection: AnalysisDocumentSelection,
    group_by: FrequencyGroupMode,
    case_fold: bool,
    language: Option<String>,
    token_class: FrequencyTokenClass,
    pos_filter: Option<String>,
    offset: usize,
    limit: usize,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<TermDistributionPage, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || {
        query_term_distribution(
            &corpus,
            &token,
            &TermDistributionQuery {
                selection,
                group_by,
                case_fold,
                language,
                token_class,
                pos_filter,
                offset,
                limit,
            },
        )
    })
    .await
    .map_err(|error| format!("Term distribution query task failed: {error}"))
}

#[tauri::command]
pub(crate) async fn query_annotated_term_distribution_command(
    query: AnnotatedTermDistributionQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<TermDistributionPage, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_annotated_term_distribution(&corpus, &query))
        .await
        .map_err(|error| format!("Annotated term distribution query task failed: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use corpuswright_core::analysis::resolve_analysis_input;
    use corpuswright_core::corpus::DocumentType;
    use corpuswright_core::preparation::cleaning::PdfOcrQuality;
    use corpuswright_core::project::sources::{
        ProjectSourceExtractionRoute, ProjectSourcePdfProfile,
    };
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "corpuswright-desktop-{label}-{}-{nanos}",
            std::process::id()
        ))
    }

    fn pdf_record(
        name: &str,
        profile: Option<ProjectSourcePdfProfile>,
        route: Option<ProjectSourceExtractionRoute>,
    ) -> DocumentRecord {
        DocumentRecord {
            source_path: PathBuf::from(name),
            relative_path: PathBuf::from(name),
            document_type: DocumentType::Pdf,
            size_bytes: 0,
            extraction_route: route,
            pdf_profile: profile,
            ocr_quality: Some(PdfOcrQuality::Balanced),
        }
    }

    fn ready_analysis_state(
        texts: &[(&str, &str)],
        cleaning_config: &CleaningConfig,
    ) -> AnalysisState {
        let text_by_name = texts.iter().copied().collect::<HashMap<_, _>>();
        let records = texts
            .iter()
            .map(|(name, _)| DocumentRecord {
                document_type: DocumentType::Text,
                ocr_quality: None,
                ..pdf_record(name, None, None)
            })
            .collect::<Vec<_>>();
        ready_analysis_state_for(&records, cleaning_config, |record| {
            text_by_name[record.source_path.to_str().unwrap()].to_string()
        })
    }

    fn ready_analysis_state_for(
        records: &[DocumentRecord],
        cleaning_config: &CleaningConfig,
        read: impl Fn(&DocumentRecord) -> String + Sync,
    ) -> AnalysisState {
        let analysis_corpus = build_analysis_corpus(
            records,
            AnalysisBuildOptions {
                built_at: "2026-12-23T12:00:00Z".to_string(),
                build_signature: "whole-corpus-test".to_string(),
                processing_config_signature: cleaning_config_signature(cleaning_config),
                overview_context: CorpusOverviewContext::default(),
                udpipe_model_dir: None,
                force_compute_hashes: false,
                language_overrides: HashMap::new(),
                tokenization: TokenizationConfig::default(),
                annotation_cache_root: None,
            },
            &AtomicBool::new(false),
            |record| {
                let text = read(record);
                Ok(resolve_analysis_input(
                    record,
                    cleaning_config,
                    |_, _| Ok(text.clone()),
                    |_, _| Ok(text.clone()),
                ))
            },
            |_| {},
        )
        .unwrap();
        let analysis = AnalysisState::new();
        {
            let mut inner = analysis.inner.write().unwrap();
            inner.state = AnalysisBuildStateKind::Ready;
            inner.corpus = Some(Arc::new(analysis_corpus));
        }
        analysis
    }

    /// Asserts that a command refuses a missing and a stale analysis with the messages of the
    /// frequency list, whose command calls [`AnalysisState::corpus`] directly.
    fn assert_requires_current_analysis<Prepared>(
        prepare: impl Fn(&CleaningConfig, &AnalysisState) -> Result<Prepared, String>,
    ) {
        let cleaning = CleaningConfig::default();
        let changed = CleaningConfig {
            lowercase: !cleaning.lowercase,
            ..cleaning.clone()
        };
        let missing = AnalysisState::new();
        let stale = ready_analysis_state(&[("a.txt", "one two")], &cleaning);
        for (config, analysis, expected) in [
            (
                &cleaning,
                &missing,
                "Build the analysis corpus before querying it.",
            ),
            (
                &changed,
                &stale,
                "The analysis corpus is stale because processing settings changed. Rebuild it before querying.",
            ),
        ] {
            let error = prepare(config, analysis).err().unwrap();
            assert_eq!(error, expected);
            assert_eq!(error, analysis.corpus(config).unwrap_err());
        }
        assert!(prepare(&cleaning, &stale).is_ok());
    }

    #[test]
    fn corpus_profile_requires_a_current_analysis() {
        assert_requires_current_analysis(prepare_corpus_profile);
    }

    #[test]
    fn corpus_profile_describes_the_whole_analysis() {
        let cleaning = CleaningConfig::default();
        let analysis = ready_analysis_state(
            &[("a.txt", "one two two"), ("b.txt", "two 3 one four five")],
            &cleaning,
        );
        let profile = prepare_corpus_profile(&cleaning, &analysis).unwrap().run();

        assert_eq!(profile.document_lengths, [3, 5]);
        assert_eq!(profile.coverage_curve[0].token, "two");
        assert_eq!(profile.coverage_curve.last().unwrap().cumulative_share, 1.0);
        assert_eq!(profile.numeric_only_types.total_count, 1);
        assert_eq!(profile.widespread_types.total_count, 2);
    }

    #[test]
    fn a_cancelled_build_leaves_the_analysis_before_it() {
        let cleaning = CleaningConfig::default();
        let former = ready_analysis_state(&[("a.txt", "one two two")], &cleaning);
        let kept = former.corpus(&cleaning).unwrap();
        former.begin_build().unwrap();
        assert!(matches!(
            former.status(&cleaning).state,
            AnalysisBuildStateKind::Building
        ));
        assert!(ensure_analysis_not_building(&former).is_err());
        assert!(Arc::ptr_eq(&kept, &former.corpus(&cleaning).unwrap()));
        former.leave_build().unwrap();
        let status = former.status(&cleaning);
        assert_eq!(status.state, AnalysisBuildStateKind::Ready);
        assert_eq!(status.overview.unwrap().total_tokens, 3);
        assert!(Arc::ptr_eq(&kept, &former.corpus(&cleaning).unwrap()));

        // Without one before it there is none afterwards, and a failure leaves none either.
        let first = AnalysisState::new();
        first.begin_build().unwrap();
        first.leave_build().unwrap();
        assert_eq!(
            first.status(&cleaning).state,
            AnalysisBuildStateKind::Cancelled
        );
        assert!(first.corpus(&cleaning).is_err());
        former.begin_build().unwrap();
        former.fail_build("No memory.").unwrap();
        assert_eq!(
            former.status(&cleaning).state,
            AnalysisBuildStateKind::Failed
        );
        assert!(former.corpus(&cleaning).is_err());

        // A decision during a build takes the former analysis away, as it does at rest.
        let decided = ready_analysis_state(&[("a.txt", "one two two")], &cleaning);
        decided.begin_build().unwrap();
        decided.mark_stale();
        assert_eq!(
            decided.status(&cleaning).state,
            AnalysisBuildStateKind::Stale
        );
        assert!(decided.corpus(&cleaning).is_err());
    }

    #[test]
    fn vocabulary_map_requires_a_current_analysis() {
        assert_requires_current_analysis(|cleaning, analysis| {
            prepare_vocabulary_map(10, cleaning, analysis)
        });
    }

    #[test]
    fn vocabulary_map_applies_the_requested_minimum_frequency() {
        let cleaning = CleaningConfig::default();
        let analysis = ready_analysis_state(
            &[("a.txt", "one two two"), ("b.txt", "two 3 one four five")],
            &cleaning,
        );
        let map = prepare_vocabulary_map(2, &cleaning, &analysis)
            .unwrap()
            .run();

        assert_eq!(map.tokens, ["two", "one"]);
        assert_eq!(map.frequencies, [3, 2]);
        assert_eq!(map.document_frequencies, [2, 2]);
        assert_eq!(map.dispersions.len(), 2);
        assert_eq!(map.total_types, 2);
        assert!(!map.truncated);
    }

    #[test]
    fn document_groups_require_a_current_analysis() {
        assert_requires_current_analysis(prepare_document_groups);
    }

    #[test]
    fn document_groups_are_the_same_with_and_without_a_project() {
        let root = fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(unique_temp_dir("document-groups").file_name().unwrap());
        // The two texts of `one` share their file name, and `two` has no folders of its own.
        for (file, text) in [
            ("one/spoken/a.txt", "one two"),
            ("one/written/a.txt", "one two three"),
            ("two/b.txt", "one"),
        ] {
            let file = root.join(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        let cleaning = CleaningConfig::default();
        let groups_of = |records: &[DocumentRecord]| {
            let analysis = ready_analysis_state_for(records, &cleaning, |record| {
                fs::read_to_string(&record.source_path).unwrap()
            });
            prepare_document_groups(&cleaning, &analysis)
                .unwrap()
                .run()
                .into_iter()
                .map(|group| (group.name, group.path, group.token_count))
                .collect::<Vec<_>>()
        };
        let group = |folder: &str, tokens: u64| {
            let folder = folder
                .split('/')
                .fold(root.clone(), |path, name| path.join(name));
            (
                Some(folder.file_name().unwrap().to_string_lossy().into_owned()),
                Some(folder.to_string_lossy().into_owned()),
                tokens,
            )
        };

        let project = root.join("project");
        project::create_corpus_project_command(corpuswright_core::CreateCorpusProjectRequest {
            root_path: project.to_string_lossy().into_owned(),
            name: "Document Groups".to_string(),
            language: corpuswright_core::ProjectLanguage::En,
            description: None,
        })
        .unwrap();
        let import = |folder: &str| {
            project::confirm_project_source_folder_import_command(
                project.to_string_lossy().into_owned(),
                root.join(folder).to_string_lossy().into_owned(),
                Vec::new(),
            )
            .unwrap();
            project::load_project_source_records(project.to_string_lossy().into_owned())
                .unwrap()
                .files
        };

        let registers = vec![group("one/written", 3), group("one/spoken", 2)];
        let records = import("one");
        assert!(
            records
                .iter()
                .all(|record| record.relative_path == Path::new("a.txt")),
            "a project keeps showing file names alone"
        );
        assert_eq!(groups_of(&records), registers);
        let opened_folder = corpuswright_core::corpus::scan_directory(root.join("one")).unwrap();
        assert_eq!(groups_of(&opened_folder.files), registers);

        assert_eq!(
            groups_of(&import("two")),
            [group("one", 5), group("two", 1)]
        );
        let _ = fs::remove_dir_all(root);
    }

    fn group_frequency_query(tokens: Vec<String>) -> GroupFrequencyQuery {
        GroupFrequencyQuery {
            tokens,
            token_class: FrequencyTokenClass::Alphabetic,
            group_by: FrequencyGroupMode::Surface,
            case_fold: true,
            language: None,
            pos_filter: None,
        }
    }

    #[test]
    fn group_frequencies_require_a_current_analysis() {
        assert_requires_current_analysis(|cleaning, analysis| {
            prepare_group_frequencies(group_frequency_query(Vec::new()), cleaning, analysis)
        });
    }

    #[test]
    fn group_frequencies_follow_the_order_of_the_document_groups() {
        let cleaning = CleaningConfig::default();
        let analysis = ready_analysis_state(
            &[
                ("/texts/spoken/a.txt", "one Two two"),
                ("/texts/written/b.txt", "two one one three"),
            ],
            &cleaning,
        );
        let groups = prepare_document_groups(&cleaning, &analysis).unwrap().run();
        let query = |tokens: &[&str]| {
            let tokens = tokens.iter().map(|token| token.to_string()).collect();
            prepare_group_frequencies(group_frequency_query(tokens), &cleaning, &analysis)
                .unwrap()
                .run()
        };

        assert_eq!(
            groups
                .iter()
                .map(|group| group.name.as_deref())
                .collect::<Vec<_>>(),
            [Some("written"), Some("spoken")]
        );
        assert_eq!(
            query(&["two", "one"])
                .unwrap()
                .rows
                .into_iter()
                .map(|row| (row.token, row.counts))
                .collect::<Vec<_>>(),
            [
                ("two".to_string(), vec![1, 2]),
                ("one".to_string(), vec![2, 1])
            ]
        );
        assert_eq!(
            query(&["one"; 501]).unwrap_err(),
            "Counts by group are limited to 500 types at a time."
        );
    }

    #[test]
    fn analysis_request_uses_project_language() {
        let root = unique_temp_dir("analysis-project-language");
        let project =
            project::create_corpus_project_command(corpuswright_core::CreateCorpusProjectRequest {
                root_path: root.to_string_lossy().into_owned(),
                name: "Project Language".to_string(),
                language: corpuswright_core::ProjectLanguage::Pt,
                description: None,
            })
            .unwrap();
        let records = vec![
            pdf_record("first.txt", None, None),
            pdf_record("second.txt", None, None),
        ];

        let overrides =
            project_effective_language_overrides(Some(Path::new(&project.root_path)), &records)
                .unwrap();

        assert_eq!(overrides.len(), records.len());
        assert!(overrides.values().all(|language| language == "pt"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn poisoned_analysis_lock_returns_typed_error_instead_of_panicking() {
        let analysis = AnalysisState::new();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut guard = analysis.inner.write().unwrap();
            guard.state = AnalysisBuildStateKind::Failed;
            guard.error = Some("stale error before panic".to_string());
            panic!("simulated panic while holding analysis write lock");
        }));
        assert!(analysis.inner.is_poisoned());

        let build_error = ensure_analysis_not_building(&analysis).unwrap_err();
        assert!(!build_error.contains(ANALYSIS_STATE_RESOURCE));
        assert!(build_error.contains("Clear or reload the corpus"));

        let overview_error =
            compute_corpus_overview(&analysis, &CleaningConfig::default()).unwrap_err();
        assert!(!overview_error.contains(ANALYSIS_STATE_RESOURCE));
        assert!(overview_error.contains("Clear or reload the corpus"));

        let status = analysis.status(&CleaningConfig::default());
        assert_eq!(status.state, AnalysisBuildStateKind::Failed);
        assert!(status.error.as_deref().is_some_and(|message| {
            !message.contains(ANALYSIS_STATE_RESOURCE)
                && message.contains("Clear or reload the corpus")
        }));
        assert!(analysis.reusable_corpus_for_annotation().is_none());

        analysis.clear();
        assert!(!analysis.inner.is_poisoned());
        let reset_status = analysis.status(&CleaningConfig::default());
        assert_eq!(reset_status.state, AnalysisBuildStateKind::NotBuilt);
        assert!(reset_status.error.is_none());
        assert!(reset_status.progress.is_none());
        assert!(reset_status.overview.is_none());
    }
}
