//! Thin Tauri wrappers over `corpuswright_core::project::exclusions`.
use crate::features::analysis::{annotation_state::AnnotationBuildState, state::AnalysisState};
use crate::features::concordance::state::{
    ConcordanceCollocationCache, ConcordanceIndexContextState,
};
use crate::features::pdf::state::PdfPageRangeCache;
use crate::features::sources::bind_preparation_project;
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::preparation::exclusions::{PreparationExclusionReport, SourceSpeakerLabels};
use corpuswright_core::preparation::inspection::PreparationExclusions;
use corpuswright_core::project::exclusions::{
    PreparationDecisionChange, read_prepare_exclusions, update_prepare_exclusions,
};
use corpuswright_core::sources::cache::ExtractionCache;
use serde::Serialize;
use std::path::PathBuf;
use tauri::{Emitter, Window};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreparationChanged {
    root_path: PathBuf,
    digest: Option<String>,
    project_version: u32,
}

#[tauri::command(async)]
pub(crate) fn read_prepare_exclusions_command(
    root_path: String,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<PreparationExclusionReport, String> {
    read_prepare_exclusions(
        &root_path,
        &cleaning_config,
        &cache,
        bind_preparation_project,
    )
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn replace_prepare_exclusions_command(
    root_path: String,
    exclusions: Vec<PreparationExclusions>,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
    analysis: tauri::State<'_, AnalysisState>,
    annotation: tauri::State<'_, AnnotationBuildState>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    window: Window,
) -> Result<PreparationExclusionReport, String> {
    update_exclusions(
        root_path,
        PreparationDecisionChange::Lines(exclusions),
        cleaning_config,
        &cache,
        &analysis,
        &annotation,
        &page_cache,
        &collocation_cache,
        &index_context,
        &window,
    )
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn clear_prepare_exclusions_command(
    root_path: String,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
    analysis: tauri::State<'_, AnalysisState>,
    annotation: tauri::State<'_, AnnotationBuildState>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    window: Window,
) -> Result<PreparationExclusionReport, String> {
    update_exclusions(
        root_path,
        PreparationDecisionChange::NoLines,
        cleaning_config,
        &cache,
        &analysis,
        &annotation,
        &page_cache,
        &collocation_cache,
        &index_context,
        &window,
    )
}

/// Replace the speaker labels of the given texts that are not counted. The excluded lines stay.
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn replace_speaker_labels_command(
    root_path: String,
    labels: Vec<SourceSpeakerLabels>,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
    analysis: tauri::State<'_, AnalysisState>,
    annotation: tauri::State<'_, AnnotationBuildState>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    window: Window,
) -> Result<PreparationExclusionReport, String> {
    update_exclusions(
        root_path,
        PreparationDecisionChange::Labels(labels),
        cleaning_config,
        &cache,
        &analysis,
        &annotation,
        &page_cache,
        &collocation_cache,
        &index_context,
        &window,
    )
}

#[allow(clippy::too_many_arguments)]
fn update_exclusions(
    root_path: String,
    decisions: PreparationDecisionChange,
    config: CleaningConfig,
    cache: &ExtractionCache,
    analysis: &AnalysisState,
    annotation: &AnnotationBuildState,
    page_cache: &PdfPageRangeCache,
    collocation_cache: &ConcordanceCollocationCache,
    index_context: &ConcordanceIndexContextState,
    window: &Window,
) -> Result<PreparationExclusionReport, String> {
    let result = update_prepare_exclusions(
        &root_path,
        decisions,
        &config,
        cache,
        bind_preparation_project,
        || {
            analysis.mark_stale();
            annotation.cancel();
            page_cache.clear();
            collocation_cache.clear();
            index_context.cancel();
            index_context.clear();
        },
    )?;
    if result.changed {
        let _ = window.emit(
            "prepare-exclusions-changed",
            PreparationChanged {
                root_path: result.root_path,
                digest: result.digest,
                project_version: result.project_version,
            },
        );
    }
    Ok(result.report)
}
