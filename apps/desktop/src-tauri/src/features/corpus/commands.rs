use crate::features::analysis::state::AnalysisState;
use crate::features::concordance::state::{
    ConcordanceCollocationCache, ConcordanceIndexContextState,
};
use crate::features::pdf::state::PdfPageRangeCache;
use crate::features::project;
use crate::features::sources::{bind_preparation_project, hydrate_project_source_text_cache};
use corpuswright_core::corpus::search::{SearchResult, search_corpus};
use corpuswright_core::corpus::word_count::count_words_for_record;
use corpuswright_core::corpus::{CorpusSummary, load_files, scan_directory};
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::sources::cache::ExtractionCache;
use serde::Serialize;
use std::path::PathBuf;

use super::state::{CorpusLoadResult, CorpusState};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectCorpusLoadResult {
    summary: CorpusSummary,
    corpus_version: u64,
    record_count: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WordCountBatchResult {
    total_words: u64,
    skipped_ocr_mode: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WordCountWindowResult {
    total_words: u64,
    skipped_ocr_mode: bool,
    processed_count: usize,
    total_count: usize,
}

#[tauri::command(async)]
pub(crate) fn scan_directory_command(
    path: String,
    corpus_state: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<CorpusLoadResult, String> {
    analysis.clear();
    cache.clear();
    page_cache.clear();
    collocation_cache.clear();
    index_context.clear();
    let report = scan_directory(&path).map_err(|e| format!("{:?}", e))?;
    let version = corpus_state.load(Some(PathBuf::from(&path)), report.files.clone());
    Ok(CorpusLoadResult {
        report,
        corpus_version: version,
    })
}

#[tauri::command(async)]
pub(crate) fn load_files_command(
    paths: Vec<String>,
    corpus_state: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<CorpusLoadResult, String> {
    analysis.clear();
    cache.clear();
    page_cache.clear();
    collocation_cache.clear();
    index_context.clear();
    let path_bufs = paths.into_iter().map(PathBuf::from).collect();
    let report = load_files(path_bufs).map_err(|e| format!("{:?}", e))?;
    let version = corpus_state.load(None, report.files.clone());
    Ok(CorpusLoadResult {
        report,
        corpus_version: version,
    })
}

#[tauri::command(async)]
pub(crate) fn load_project_source_records_command(
    root_path: String,
    corpus_state: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<ProjectCorpusLoadResult, String> {
    analysis.clear();
    cache.clear();
    page_cache.clear();
    collocation_cache.clear();
    index_context.clear();
    let report = match project::load_project_source_records(root_path) {
        Ok(report) => report,
        Err(error) => {
            corpus_state.clear();
            return Err(error);
        }
    };
    hydrate_project_source_text_cache(&report.root, &report.files, &cache);
    if let Err(error) = bind_preparation_project(&report.root, &report.files, &cache) {
        corpus_state.clear();
        return Err(error);
    }
    let version = corpus_state.load(Some(report.root.clone()), report.files.clone());
    Ok(ProjectCorpusLoadResult {
        summary: report.summary,
        corpus_version: version,
        record_count: report.files.len(),
    })
}

#[tauri::command(async)]
pub(crate) fn clear_corpus_command(
    suspended: tauri::State<'_, project::suspension::Suspended>,
    corpus_state: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<(), String> {
    suspended.clear();
    analysis.clear();
    cache.clear();
    page_cache.clear();
    collocation_cache.clear();
    index_context.clear();
    corpus_state.clear();
    Ok(())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn search_corpus_command(
    indices: Option<Vec<usize>>,
    source_paths: Option<Vec<String>>,
    root_path: Option<String>,
    all_matching_query: Option<String>,
    excluded_source_ids: Option<Vec<String>>,
    corpus_version: u64,
    corpus: tauri::State<'_, CorpusState>,
    query: String,
    is_processed: bool,
    cleaning_config: CleaningConfig,
    max_hits: usize,
    cache: tauri::State<'_, ExtractionCache>,
    inventory: tauri::State<'_, project::ProjectSourceInventoryState>,
) -> Result<SearchResult, String> {
    let records = if let (Some(root_path), Some(selection_query)) = (root_path, all_matching_query)
    {
        let root = project::validated_project_root(&root_path)?;
        let paths = inventory.matching_paths(
            &root,
            &selection_query,
            excluded_source_ids.as_deref().unwrap_or_default(),
        )?;
        corpus.records_for_paths(paths, corpus_version)?
    } else if let Some(paths) = source_paths {
        corpus.records_for_paths(
            paths.into_iter().map(PathBuf::from).collect(),
            corpus_version,
        )?
    } else if let Some(indices) = indices {
        corpus.records_for_indices(&indices, corpus_version)?
    } else {
        corpus.all_records_and_root(corpus_version)?.0
    };
    search_corpus(
        &records,
        &query,
        is_processed,
        &cleaning_config,
        max_hits,
        Some(&*cache),
    )
}

#[tauri::command(async)]
pub(crate) fn compute_word_count_command(
    indices: Vec<usize>,
    corpus_version: u64,
    corpus: tauri::State<'_, CorpusState>,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<WordCountBatchResult, String> {
    let records = corpus.records_for_indices(&indices, corpus_version)?;
    let scoped = cache.for_preparation(&cleaning_config)?;
    let mut total_words = 0;
    let mut skipped_ocr_mode = false;
    for record in &records {
        let outcome = count_words_for_record(record, &cleaning_config, Some(&scoped))?;
        total_words += outcome.count as u64;
        skipped_ocr_mode |= outcome.skipped_ocr_mode;
    }
    Ok(WordCountBatchResult {
        total_words,
        skipped_ocr_mode,
    })
}

#[tauri::command(async)]
pub(crate) fn compute_word_count_window_command(
    offset: usize,
    limit: usize,
    corpus_version: u64,
    corpus: tauri::State<'_, CorpusState>,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<WordCountWindowResult, String> {
    let (records, total_count) = corpus.records_window(offset, limit.min(1_000), corpus_version)?;
    let scoped = cache.for_preparation(&cleaning_config)?;
    let mut total_words = 0;
    let mut skipped_ocr_mode = false;
    for record in &records {
        let outcome = count_words_for_record(record, &cleaning_config, Some(&scoped))?;
        total_words += outcome.count as u64;
        skipped_ocr_mode |= outcome.skipped_ocr_mode;
    }
    Ok(WordCountWindowResult {
        total_words,
        skipped_ocr_mode,
        processed_count: records.len(),
        total_count,
    })
}
