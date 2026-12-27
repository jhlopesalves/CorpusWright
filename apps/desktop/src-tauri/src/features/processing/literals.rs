//! Thin Tauri wrapper over `corpuswright_core::preparation::literals`.
use crate::features::corpus::state::CorpusState;
use corpuswright_core::CleaningConfig;
use corpuswright_core::preparation::literals::{LiteralCounts, preparation_literal_counts};
use corpuswright_core::sources::cache::ExtractionCache;
use std::path::PathBuf;

#[tauri::command(async)]
pub(crate) fn preparation_literal_counts_command(
    source_paths: Vec<PathBuf>,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<LiteralCounts, String> {
    let records = corpus.records_for_paths(source_paths, corpus_version)?;
    preparation_literal_counts(&records, &cleaning_config, Some(&*cache))
}
