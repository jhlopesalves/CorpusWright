use crate::clean::{CleaningConfig, clean_text};
use crate::scan::{DocumentRecord, DocumentType};
use serde::{Deserialize, Serialize};
use rayon::prelude::*;
use crate::preview::read_bounded_lossy_text;
use crate::pdf::extract_pdf;
use crate::docx::extract_docx;
use crate::html::extract_html;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResult {
    pub total_matches: usize,
    pub matching_file_indices: Vec<usize>,
}

/// Searches the provided files (up to their preview limits) for the given query.
/// If `is_processed` is true, applies the cleaning_config before searching.
pub fn search_corpus(
    records: &[DocumentRecord],
    query: &str,
    is_processed: bool,
    cleaning_config: &CleaningConfig,
    max_chars_per_file: usize,
) -> Result<SearchResult, String> {
    if query.is_empty() {
        return Ok(SearchResult {
            total_matches: 0,
            matching_file_indices: vec![],
        });
    }

    let query_lower = query.to_lowercase();

    // Use Rayon to process files in parallel!
    let results: Vec<(usize, usize)> = records
        .par_iter()
        .enumerate()
        .filter_map(|(index, record)| {
            let mut source_text = String::new();

            if record.document_type == DocumentType::Docx {
                if let Ok(bytes) = std::fs::read(&record.source_path) {
                    if let Ok(extracted) = extract_docx(&bytes, cleaning_config) {
                        source_text = extracted.text.chars().take(max_chars_per_file).collect();
                    }
                }
            } else if record.document_type == DocumentType::Pdf {
                if let Ok(bytes) = std::fs::read(&record.source_path) {
                    if let Ok(extracted) = extract_pdf(
                        &bytes,
                        Some(max_chars_per_file),
                        cleaning_config.pdf_embedded_text_strategy,
                        cleaning_config.remove_repeated_pdf_headers_footers,
                        cleaning_config.remove_pdf_page_labels,
                        cleaning_config.remove_pdf_symbol_heavy_artifacts,
                        cleaning_config.remove_pdf_code_like_blocks,
                        cleaning_config.remove_pdf_formula_like_lines,
                        false,
                    ) {
                        source_text = extracted.text;
                    }
                }
            } else {
                if let Ok(read) = read_bounded_lossy_text(&record.source_path, max_chars_per_file) {
                    source_text = read.text;
                }
            }

            if is_processed {
                if cleaning_config.extract_html {
                    source_text = extract_html(&source_text);
                }
                source_text = clean_text(&source_text, cleaning_config);
            }

            let count = source_text.to_lowercase().matches(&query_lower).count();
            if count > 0 {
                Some((index, count))
            } else {
                None
            }
        })
        .collect();

    let mut total_matches = 0;
    let mut matching_file_indices = Vec::new();

    for (index, count) in results {
        matching_file_indices.push(index);
        total_matches += count;
    }
    
    matching_file_indices.sort_unstable();

    Ok(SearchResult {
        total_matches,
        matching_file_indices,
    })
}
