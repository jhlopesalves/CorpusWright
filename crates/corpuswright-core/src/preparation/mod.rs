//! Applies deterministic text preparation and discovers repeated source artefacts.

pub mod cleaning;
pub mod repeated_artifacts;
pub mod repeated_passages;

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
