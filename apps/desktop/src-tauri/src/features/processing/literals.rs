//! Counts in the original extraction, independent of the order of cleaning rules.
use crate::features::corpus::state::CorpusState;
use corpuswright_core::CleaningConfig;
use corpuswright_core::sources::cache::{
    DocumentTextMode, ExtractionCache, document_text_for_record,
};
use corpuswright_core::text::profile::KNOWN_INLINE_PATTERNS;
use serde::Serialize;
use std::path::PathBuf;

/// Occurrences of the custom exclusions, in the order of the settings, and of the
/// known inline markup that the texts contain.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct LiteralCounts {
    custom: Vec<usize>,
    markup: Vec<(&'static str, usize)>,
}

#[tauri::command(async)]
pub(crate) fn preparation_literal_counts_command(
    source_paths: Vec<PathBuf>,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<LiteralCounts, String> {
    let records = corpus.records_for_paths(source_paths, corpus_version)?;
    let patterns = &cleaning_config.remove_patterns;
    let mut custom = vec![0; patterns.len()];
    let mut markup = [0; KNOWN_INLINE_PATTERNS.len()];
    for record in records {
        let original = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Original,
            Some(&cache),
        )?;
        add_counts(&original.text, patterns, &mut custom);
        add_counts(&original.text, KNOWN_INLINE_PATTERNS, &mut markup);
    }
    Ok(LiteralCounts {
        custom,
        markup: found(&markup),
    })
}

fn add_counts(text: &str, patterns: &[impl AsRef<str>], counts: &mut [usize]) {
    // Keep config order, including duplicate entries in imported settings.
    for (pattern, count) in patterns.iter().map(AsRef::as_ref).zip(counts) {
        if !pattern.is_empty() {
            *count += text.matches(pattern).count();
        }
    }
}

/// The known inline markup with at least one occurrence.
fn found(counts: &[usize]) -> Vec<(&'static str, usize)> {
    KNOWN_INLINE_PATTERNS
        .iter()
        .copied()
        .zip(counts.iter().copied())
        .filter(|(_, count)| *count > 0)
        .collect()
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

    #[test]
    fn each_known_markup_is_counted_as_written_and_absent_markup_is_left_out() {
        let mut counts = [0; KNOWN_INLINE_PATTERNS.len()];
        for (index, pattern) in KNOWN_INLINE_PATTERNS.iter().enumerate() {
            add_counts(
                &format!("a{pattern}b").repeat(index + 1),
                KNOWN_INLINE_PATTERNS,
                &mut counts,
            );
        }
        let expected: Vec<_> = KNOWN_INLINE_PATTERNS.iter().copied().zip(1..).collect();
        assert_eq!(expected.len(), 12);
        assert_eq!(found(&counts), expected);

        let mut counts = [0; KNOWN_INLINE_PATTERNS.len()];
        add_counts(
            "One<br>two<br>three&nbsp;four & five < six",
            KNOWN_INLINE_PATTERNS,
            &mut counts,
        );
        assert_eq!(found(&counts), [("<br>", 2), ("&nbsp;", 1)]);
        assert!(found(&[0; KNOWN_INLINE_PATTERNS.len()]).is_empty());
    }
}
