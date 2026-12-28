//! Applies deterministic text preparation and discovers repeated source artefacts.

pub mod cleaning;
pub mod counting;
pub mod exclusions;
pub mod inspection;
pub mod literals;
pub mod repeated_artifacts;
pub mod repeated_passages;
pub mod settings_file;
pub mod speaker_labels;

/// Map reliable PDF pages to zero-based half-open ranges in the original flat
/// extraction. The extractor trims each non-empty page and inserts a blank line
/// between pages. Empty pages have no original line interval.
fn original_page_ranges(
    text: &str,
    pages: &[String],
) -> Option<Vec<Option<std::ops::Range<usize>>>> {
    let flat = pages
        .iter()
        .map(|page| page.trim())
        .filter(|page| !page.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    if flat != text {
        return None;
    }
    let mut offset = 0;
    Some(
        pages
            .iter()
            .map(|page| {
                let page = page.trim();
                if page.is_empty() {
                    return None;
                }
                let end = offset + page.lines().count();
                let range = offset..end;
                offset = end + 1;
                Some(range)
            })
            .collect(),
    )
}

use crate::corpus::DocumentRecord;
use crate::{TokenizationConfig, tokenize};

/// Counts words using the same lexical population as the analysis.
fn words(text: &str) -> usize {
    tokenize(text, 0, &TokenizationConfig::default())
        .iter()
        .filter(|token| token.counts_as_word())
        .count()
}

fn ordered_records(records: &[DocumentRecord]) -> Vec<&DocumentRecord> {
    let mut ordered: Vec<_> = records.iter().collect();
    ordered.sort_by(|a, b| {
        a.relative_path
            .cmp(&b.relative_path)
            .then_with(|| a.source_path.cmp(&b.source_path))
    });
    ordered.dedup_by(|a, b| a.source_path == b.source_path);
    ordered
}
