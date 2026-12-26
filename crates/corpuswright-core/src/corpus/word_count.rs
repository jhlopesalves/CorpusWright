//! Word-count helper for configured text extraction and cleaning.
//!
//! Counts follow the active `CleaningConfig` so the Tauri layer aligns with
//! export and preview processing.
//!
//! OCR modes only use matching cached extraction results. Automatic word counts
//! skip uncached OCR PDFs instead of counting a different text source.

use crate::corpus::DocumentRecord;
use crate::preparation::cleaning::CleaningConfig;
#[cfg(test)]
use crate::preparation::cleaning::clean_text;
use crate::sources::cache::{
    DocumentTextMode, ExtractionCache, document_text_for_record, preparation_cache,
};
use crate::text::tokenisation::{TokenizationConfig, tokenize};

pub const OCR_WORD_COUNT_SKIPPED_STATUS: &str =
    "Cleaned token count unavailable until sources are processed with cleaning settings.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WordCountOutcome {
    pub count: usize,
    pub skipped_ocr_mode: bool,
}

impl WordCountOutcome {
    fn count(count: usize) -> Self {
        Self {
            count,
            skipped_ocr_mode: false,
        }
    }

    fn skipped_ocr_mode() -> Self {
        Self {
            count: 0,
            skipped_ocr_mode: true,
        }
    }
}

/// Count words in a single document after applying the configured extraction
/// and post-extraction cleaning.
///
/// I/O and extraction errors yield a zero count. OCR-mode PDFs return a skipped
/// result unless a matching extraction is already cached.
pub fn count_words_for_record(
    record: &DocumentRecord,
    cleaning_config: &CleaningConfig,
    cache: Option<&ExtractionCache>,
) -> Result<WordCountOutcome, String> {
    let scoped = preparation_cache(cache, cleaning_config)?;
    match document_text_for_record(
        record,
        cleaning_config,
        DocumentTextMode::Processed,
        scoped.as_ref(),
    ) {
        Ok(document) => Ok(WordCountOutcome::count(
            tokenize(
                &document.into_analysis_text(),
                0,
                &TokenizationConfig::default(),
            )
            .iter()
            .filter(|token| token.counts_as_word())
            .count(),
        )),
        Err(error) if error.contains("OCR text is not materialised") => {
            Ok(WordCountOutcome::skipped_ocr_mode())
        }
        Err(error) if cleaning_config.prepare_exclusions_digest.is_some() => Err(error),
        Err(_) => Ok(WordCountOutcome::count(0)),
    }
}

/// Counts words after optional HTML extraction and `clean_text`.
#[cfg(test)]
fn count_words_in_processed_text(raw: &str, cleaning_config: &CleaningConfig) -> usize {
    let cleaned = cleaned_word_count_text(raw, cleaning_config);
    tokenize(&cleaned, 0, &TokenizationConfig::default())
        .into_iter()
        .filter(|token| token.counts_as_word())
        .count()
}

#[cfg(test)]
pub(crate) fn word_token_surfaces_in_processed_text(
    raw: &str,
    cleaning_config: &CleaningConfig,
) -> Vec<String> {
    let cleaned = cleaned_word_count_text(raw, cleaning_config);
    tokenize(&cleaned, 0, &TokenizationConfig::default())
        .into_iter()
        .filter(|token| token.counts_as_word())
        .map(|token| token.surface.to_string())
        .collect()
}

#[cfg(test)]
fn cleaned_word_count_text(raw: &str, cleaning_config: &CleaningConfig) -> String {
    let text = if cleaning_config.extract_html {
        crate::sources::html::extract_html(raw)
    } else {
        raw.to_string()
    };
    clean_text(&text, cleaning_config)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::corpus::DocumentRecord;
    #[cfg(test)]
    use crate::corpus::DocumentType;
    use crate::preparation::cleaning::{CleaningConfig, PdfTextSource, ReplacementRule};
    use std::fs;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn text_record(source_dir: &std::path::Path, content: &str) -> DocumentRecord {
        let path = source_dir.join("test.txt");
        fs::write(&path, content).unwrap();
        DocumentRecord {
            source_path: path.clone(),
            relative_path: PathBuf::from("test.txt"),
            document_type: DocumentType::Text,
            size_bytes: content.len() as u64,
            extraction_route: None,
            pdf_profile: None,
            ocr_quality: None,
        }
    }

    #[test]
    fn custom_removal_reduces_word_count() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "hello REMOVE world");

        let config = CleaningConfig {
            remove_patterns: vec!["REMOVE".to_string()],
            ..CleaningConfig::default()
        };

        let count = count_words_for_record(&record, &config, None)
            .unwrap()
            .count;
        assert_eq!(
            count, 2,
            "expected 2 words after removing REMOVE, got {count}"
        );
    }

    #[test]
    fn default_config_gives_raw_word_count() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "hello REMOVE world");

        let config = CleaningConfig::default();
        let count = count_words_for_record(&record, &config, None)
            .unwrap()
            .count;
        assert_eq!(
            count, 3,
            "expected 3 words with default config, got {count}"
        );
    }

    #[test]
    fn shared_boundaries_preserve_compounds_and_split_numeric_separators() {
        let config = CleaningConfig::default();
        assert_eq!(
            count_words_in_processed_text("well-being twenty-one", &config),
            2
        );
        assert_eq!(count_words_in_processed_text("don't don’t", &config), 2);
        assert_eq!(count_words_in_processed_text("3.14 1,000", &config), 4);
        assert_eq!(
            count_words_in_processed_text("-leading trailing- alpha—beta", &config),
            4
        );
    }

    #[test]
    fn lowercase_preserves_word_count() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "Hello WORLD");

        let config = CleaningConfig {
            lowercase: true,
            ..CleaningConfig::default()
        };
        let count = count_words_for_record(&record, &config, None)
            .unwrap()
            .count;
        assert_eq!(count, 2, "lowercase should not change the word count");
    }

    #[test]
    fn replace_pattern_affects_word_count() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "hello old world");

        let config = CleaningConfig {
            replace_patterns: vec![ReplacementRule {
                pattern: "old".to_string(),
                replacement: "".to_string(),
            }],
            ..CleaningConfig::default()
        };
        let count = count_words_for_record(&record, &config, None)
            .unwrap()
            .count;
        assert_eq!(count, 2, "expected 2 words after replacing 'old' with ''");
    }

    #[test]
    fn missing_file_returns_zero() {
        let record = DocumentRecord {
            source_path: PathBuf::from("/tmp/does_not_exist_12345.txt"),
            relative_path: PathBuf::from("does_not_exist_12345.txt"),
            document_type: DocumentType::Text,
            size_bytes: 0,
            extraction_route: None,
            pdf_profile: None,
            ocr_quality: None,
        };
        let config = CleaningConfig::default();
        let count = count_words_for_record(&record, &config, None)
            .unwrap()
            .count;
        assert_eq!(count, 0, "missing file should yield 0");
    }

    #[test]
    fn uncached_ocr_pdf_word_count_is_skipped() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("scan.pdf");
        fs::write(&path, b"%PDF-1.4").unwrap();
        let record = DocumentRecord {
            source_path: path,
            relative_path: PathBuf::from("scan.pdf"),
            document_type: DocumentType::Pdf,
            size_bytes: 8,
            extraction_route: None,
            pdf_profile: None,
            ocr_quality: None,
        };
        let config = CleaningConfig {
            pdf_text_source: PdfTextSource::Ocr,
            ..CleaningConfig::default()
        };

        let outcome = count_words_for_record(&record, &config, None).unwrap();

        assert_eq!(outcome.count, 0);
        assert!(outcome.skipped_ocr_mode);
    }
}
