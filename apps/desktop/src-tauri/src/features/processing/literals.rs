//! Counts in the original extraction, independent of the order of cleaning rules.
use crate::features::corpus::state::CorpusState;
use corpuswright_core::CleaningConfig;
use corpuswright_core::sources::cache::{
    DocumentTextMode, ExtractionCache, document_text_for_record,
};
use std::path::PathBuf;

#[tauri::command(async)]
pub(crate) fn preparation_literal_counts_command(
    source_paths: Vec<PathBuf>,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<Vec<usize>, String> {
    let records = corpus.records_for_paths(source_paths, corpus_version)?;
    let patterns = &cleaning_config.remove_patterns;
    let mut counts = vec![0; patterns.len()];
    for record in records {
        let original = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Original,
            Some(&cache),
        )?;
        add_counts(&original.text, patterns, &mut counts);
    }
    Ok(counts)
}

fn add_counts(text: &str, patterns: &[String], counts: &mut [usize]) {
    // Keep config order, including duplicate entries in imported settings.
    for (pattern, count) in patterns.iter().zip(counts) {
        if !pattern.is_empty() {
            *count += text.matches(pattern.as_str()).count();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_non_overlapping_matches_do_not_cross_text_boundaries() {
        let patterns = ["Notice", " ", "a\nb", "aa", "", "Notice", "ba", "é."].map(String::from);
        let mut counts = [0; 8];
        add_counts("Notice notice Notice  endé.é!a\nb", &patterns, &mut counts);
        add_counts("aaaaa", &patterns, &mut counts);
        assert_eq!(counts, [2, 4, 1, 2, 0, 2, 0, 1]);
    }
}
