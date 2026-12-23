//! Transient inspection of cleaning effects and location-specific exclusions.
use super::ordered_records;
use crate::CleaningConfig;
use crate::corpus::DocumentRecord;
use crate::sources::cache::{
    CacheEntry, DocumentText, DocumentTextMode, ExtractionCache, document_text_for_record,
    document_text_from_cache_entry,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use ts_rs::TS;

/// A cleaning toggle shown in Prepare. Each effect applies only the selected rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PreparationRule {
    NormalizeUnicode,
    ExpandLigatures,
    RemoveInvisibleControls,
    ReplaceDiacritics,
    Lowercase,
    NormalizeWhitespaceLineEndings,
    RepairWrappedPdfLineBreaks,
    RemoveIsolatedPageMarkers,
    RemoveFigureTableCaptions,
    RemoveUrlOnlyLines,
    RemoveEmailOnlyLines,
    RemoveDoiOnlyLines,
    RemoveObviousExtractionNoise,
    RemovePdfCodeLikeBlocks,
    RemovePdfFormulaLikeLines,
    RemovePdfPageLabels,
    RemovePdfSymbolHeavyArtifacts,
}

impl PreparationRule {
    fn config(self) -> CleaningConfig {
        let mut config = CleaningConfig::default();
        match self {
            Self::NormalizeUnicode => config.normalize_unicode = true,
            Self::ExpandLigatures => config.expand_ligatures = true,
            Self::RemoveInvisibleControls => config.remove_invisible_controls = true,
            Self::ReplaceDiacritics => config.replace_diacritics = true,
            Self::Lowercase => config.lowercase = true,
            Self::NormalizeWhitespaceLineEndings => config.normalize_whitespace_line_endings = true,
            Self::RepairWrappedPdfLineBreaks => config.repair_wrapped_pdf_line_breaks = true,
            Self::RemoveIsolatedPageMarkers => config.remove_isolated_page_markers = true,
            Self::RemoveFigureTableCaptions => config.remove_figure_table_captions = true,
            Self::RemoveUrlOnlyLines => config.remove_url_only_lines = true,
            Self::RemoveEmailOnlyLines => config.remove_email_only_lines = true,
            Self::RemoveDoiOnlyLines => config.remove_doi_only_lines = true,
            Self::RemoveObviousExtractionNoise => config.remove_obvious_extraction_noise = true,
            Self::RemovePdfCodeLikeBlocks => config.remove_pdf_code_like_blocks = true,
            Self::RemovePdfFormulaLikeLines => config.remove_pdf_formula_like_lines = true,
            Self::RemovePdfPageLabels => config.remove_pdf_page_labels = true,
            Self::RemovePdfSymbolHeavyArtifacts => config.remove_pdf_symbol_heavy_artifacts = true,
        }
        config
    }
}

/// Counts of non-blank lines removed or modified by one cleaning rule.
/// If a rule changes the number of lines, count the net reduction. Individual
/// replacements in a reflowed text cannot be attributed by line position.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct CleaningRuleEffect {
    pub rule: PreparationRule,
    pub removed: usize,
    pub changed: usize,
    pub texts: usize,
    pub example: Option<PathBuf>,
}

/// A zero-based inclusive range of original lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PreparationLineRange {
    pub start: usize,
    pub end: usize,
}

/// Exclusions supplied for this inspection only, keyed by source path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PreparationExclusions {
    pub source_path: PathBuf,
    pub ranges: Vec<PreparationLineRange>,
}

/// Count one rule's effects after any transient location-specific exclusions.
pub fn cleaning_rule_effect(
    records: &[DocumentRecord],
    extraction: &CleaningConfig,
    rule: PreparationRule,
    exclusions: &[PreparationExclusions],
    cache: Option<&ExtractionCache>,
) -> Result<CleaningRuleEffect, String> {
    let mut effect = CleaningRuleEffect {
        rule,
        removed: 0,
        changed: 0,
        texts: 0,
        example: None,
    };
    let mut most = 0;
    let config = rule.config();
    let exclusions = exclusions_by_path(records, exclusions)?;
    for record in ordered_records(records) {
        let raw = document_text_for_record(record, extraction, DocumentTextMode::Original, cache)?;
        let original: Vec<_> = raw.text.lines().collect();
        let cut = cut_lines(original.len(), ranges_for(&exclusions, &record.source_path))?;
        let kept = retained_text(&original, &cut);
        let cleaned = processed_text(record, &raw, &kept, &cut, &config)?;
        if kept == cleaned {
            continue;
        }
        let old: Vec<_> = kept
            .lines()
            .filter(|line| !line.trim().is_empty())
            .collect();
        let new: Vec<_> = cleaned
            .lines()
            .filter(|line| !line.trim().is_empty())
            .collect();
        let removed = old.len().saturating_sub(new.len());
        let changed = if old.len() == new.len() {
            old.iter().zip(&new).filter(|(a, b)| a != b).count()
        } else {
            0
        };
        let total = removed + changed;
        if total == 0 {
            continue;
        }
        effect.removed += removed;
        effect.changed += changed;
        effect.texts += 1;
        if total > most {
            most = total;
            effect.example = Some(record.source_path.clone());
        }
    }
    Ok(effect)
}

fn exclusions_by_path<'a>(
    records: &[DocumentRecord],
    exclusions: &'a [PreparationExclusions],
) -> Result<BTreeMap<&'a Path, Vec<PreparationLineRange>>, String> {
    let mut by_path: BTreeMap<&Path, Vec<PreparationLineRange>> = BTreeMap::new();
    for exclusion in exclusions {
        if !records
            .iter()
            .any(|record| record.source_path == exclusion.source_path)
        {
            return Err(format!(
                "Exclusions refer to an unselected text: {}",
                exclusion.source_path.display()
            ));
        }
        by_path
            .entry(&exclusion.source_path)
            .or_default()
            .extend_from_slice(&exclusion.ranges);
    }
    Ok(by_path)
}

fn ranges_for<'a>(
    exclusions: &'a BTreeMap<&Path, Vec<PreparationLineRange>>,
    path: &Path,
) -> &'a [PreparationLineRange] {
    exclusions.get(path).map_or(&[], Vec::as_slice)
}

fn cut_lines(count: usize, ranges: &[PreparationLineRange]) -> Result<Vec<bool>, String> {
    let mut cut = vec![false; count];
    for range in ranges {
        if range.start > range.end || range.end >= count {
            return Err(format!(
                "Excluded line range {}–{} is outside this text ({count} lines).",
                range.start, range.end
            ));
        }
        cut[range.start..=range.end].fill(true);
    }
    Ok(cut)
}

fn retained_text(original: &[&str], cut: &[bool]) -> String {
    original
        .iter()
        .zip(cut)
        .filter_map(|(line, excluded)| (!excluded).then_some(*line))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Use the application's actual document cleaner, retaining reliable page
/// metadata when the supplied line range can be mapped to it.
fn processed_text(
    record: &DocumentRecord,
    raw: &DocumentText,
    retained: &str,
    cut: &[bool],
    config: &CleaningConfig,
) -> Result<String, String> {
    let page_texts = if !cut.iter().any(|excluded| *excluded) {
        raw.page_texts.clone()
    } else if let Some(pages) = &raw.page_texts {
        let ranges = super::original_page_ranges(&raw.text, pages).ok_or_else(|| {
            "Original PDF page lines could not be mapped to the extracted text.".to_string()
        })?;
        Some(
            pages
                .iter()
                .zip(ranges)
                .map(|(page, range)| match range {
                    Some(range) => {
                        retained_text(&page.trim().lines().collect::<Vec<_>>(), &cut[range])
                    }
                    None => String::new(),
                })
                .collect(),
        )
    } else {
        None
    };
    let entry = CacheEntry {
        extracted_text: retained.to_string(),
        warnings: raw.warnings.clone(),
        page_count: raw.page_count,
        page_texts,
    };
    Ok(document_text_from_cache_entry(record, config, DocumentTextMode::Processed, entry).text)
}
