//! Transient inspection of cleaning effects and location-specific exclusions.
use super::{ordered_records, words};
use crate::CleaningConfig;
use crate::corpus::{DocumentRecord, DocumentType};
use crate::sources::cache::{
    CacheEntry, DocumentText, DocumentTextMode, ExtractionCache, clean_document_entry,
    document_text_for_record, preparation_cache, raw_document_entry,
};
use serde::{Deserialize, Serialize};
use similar::{Algorithm, DiffOp, capture_diff_slices};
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PreparationBlockKind {
    Kept,
    Cut,
    Changed,
}

/// A contiguous block of original lines. For a changed block, `was` contains
/// the original and `lines` the replacement. Otherwise `lines` is the original.
/// An insertion has an empty `was` and is anchored at the next original line
/// (or one past the end). A replacement split by an explicit exclusion carries
/// its new lines once, in the first changed block.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct PreparationBlock {
    pub kind: PreparationBlockKind,
    pub start: usize,
    pub lines: Vec<String>,
    pub was: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PreparationTextSummary {
    pub source_path: PathBuf,
    pub lines: usize,
    pub before: usize,
    /// Tokens that are counted after the exclusions and the cleaning rules.
    pub after: usize,
    /// Tokens of speaker labels, which stay in the processed text and are not counted.
    pub speakers: usize,
    pub spans: Vec<PreparationLineRange>,
}

/// The effect of one rule, added text by text.
pub(super) struct RuleEffectCount {
    effect: CleaningRuleEffect,
    config: CleaningConfig,
    most: usize,
}

impl RuleEffectCount {
    pub(super) fn new(rule: PreparationRule) -> Self {
        Self {
            effect: CleaningRuleEffect {
                rule,
                removed: 0,
                changed: 0,
                texts: 0,
                example: None,
            },
            config: rule.config(),
            most: 0,
        }
    }

    pub(super) fn add(
        &mut self,
        record: &DocumentRecord,
        extraction: &CleaningConfig,
        ranges: &[PreparationLineRange],
        cache: Option<&ExtractionCache>,
    ) -> Result<(), String> {
        let raw = document_text_for_record(record, extraction, DocumentTextMode::Original, cache)?;
        let original: Vec<_> = raw.text.lines().collect();
        let cut = combined_cut(record, &raw.text, ranges, extraction, cache)?;
        let kept = retained_text(&original, &cut);
        let cleaned = processed_text(record, &raw, &kept, &cut, &self.config)?;
        if kept == cleaned {
            return Ok(());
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
            return Ok(());
        }
        self.effect.removed += removed;
        self.effect.changed += changed;
        self.effect.texts += 1;
        if total > self.most {
            self.most = total;
            self.effect.example = Some(record.source_path.clone());
        }
        Ok(())
    }

    pub(super) fn finish(self) -> CleaningRuleEffect {
        self.effect
    }
}

/// Count one rule's effects after any transient location-specific exclusions.
pub fn cleaning_rule_effect(
    records: &[DocumentRecord],
    extraction: &CleaningConfig,
    rule: PreparationRule,
    exclusions: &[PreparationExclusions],
    cache: Option<&ExtractionCache>,
) -> Result<CleaningRuleEffect, String> {
    let scoped_cache = preparation_cache(cache, extraction)?;
    let cache = scoped_cache.as_ref();
    let exclusions = exclusions_by_path(records, exclusions)?;
    let mut count = RuleEffectCount::new(rule);
    for record in ordered_records(records) {
        let ranges = ranges_for(&exclusions, &record.source_path);
        count.add(record, extraction, ranges, cache)?;
    }
    Ok(count.finish())
}

/// Compare the original text with the output of the normal document cleaner.
pub fn preparation_blocks(
    record: &DocumentRecord,
    config: &CleaningConfig,
    ranges: &[PreparationLineRange],
    cache: Option<&ExtractionCache>,
) -> Result<Vec<PreparationBlock>, String> {
    let scoped_cache = preparation_cache(cache, config)?;
    let cache = scoped_cache.as_ref();
    let raw = document_text_for_record(record, config, DocumentTextMode::Original, cache)?;
    let original: Vec<_> = raw.text.lines().collect();
    let cut = combined_cut(record, &raw.text, ranges, config, cache)?;
    let cleaned = inspection_text(record, &raw, &cut, config, cache)?;
    Ok(diff_blocks(&original, &cut, &cleaned))
}

/// Compute original and cleaned lexical counts for each selected text.
pub fn preparation_text_summaries(
    records: &[DocumentRecord],
    config: &CleaningConfig,
    exclusions: &[PreparationExclusions],
    cache: Option<&ExtractionCache>,
) -> Result<Vec<PreparationTextSummary>, String> {
    let scoped_cache = preparation_cache(cache, config)?;
    let cache = scoped_cache.as_ref();
    let exclusions = exclusions_by_path(records, exclusions)?;
    ordered_records(records)
        .into_iter()
        .map(|record| {
            let ranges = ranges_for(&exclusions, &record.source_path);
            text_summary(record, config, ranges, cache)
        })
        .collect()
}

/// The lexical counts of one text, with the cache of the active project.
pub(super) fn text_summary(
    record: &DocumentRecord,
    config: &CleaningConfig,
    ranges: &[PreparationLineRange],
    cache: Option<&ExtractionCache>,
) -> Result<PreparationTextSummary, String> {
    let raw = document_text_for_record(record, config, DocumentTextMode::Original, cache)?;
    let original: Vec<_> = raw.text.lines().collect();
    let cut = combined_cut(record, &raw.text, ranges, config, cache)?;
    // Persisted decisions follow the route of the analysis. Transient ones have no labels.
    let transient = !ranges.is_empty();
    let (after, speakers) = if transient {
        (
            words(&inspection_text(record, &raw, &cut, config, cache)?),
            0,
        )
    } else {
        let cleaned = document_text_for_record(record, config, DocumentTextMode::Processed, cache)?;
        let all = words(&cleaned.text);
        let counted = words(&cleaned.into_analysis_text());
        (counted, all - counted)
    };
    Ok(PreparationTextSummary {
        source_path: record.source_path.clone(),
        lines: original.len(),
        before: words(&raw.text),
        after,
        speakers,
        spans: excluded_ranges(&cut),
    })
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

fn combined_cut(
    record: &DocumentRecord,
    original: &str,
    ranges: &[PreparationLineRange],
    config: &CleaningConfig,
    cache: Option<&ExtractionCache>,
) -> Result<Vec<bool>, String> {
    let mut combined = ranges.to_vec();
    if let Some(cache) = cache {
        combined.extend(cache.decisions_for_original(record, original, config)?.0);
    }
    cut_lines(original.lines().count(), &combined)
}

fn excluded_ranges(cut: &[bool]) -> Vec<PreparationLineRange> {
    let mut ranges: Vec<PreparationLineRange> = Vec::new();
    for (at, excluded) in cut.iter().enumerate() {
        if !excluded {
            continue;
        }
        if let Some(last) = ranges.last_mut().filter(|last| last.end + 1 == at) {
            last.end = at;
        } else {
            ranges.push(PreparationLineRange { start: at, end: at });
        }
    }
    ranges
}

fn retained_text(original: &[&str], cut: &[bool]) -> String {
    original
        .iter()
        .zip(cut)
        .filter_map(|(line, excluded)| (!excluded).then_some(*line))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The unexcluded preview follows the same extraction and cleaning route as
/// analysis, including extraction-time DOCX options. Exclusions refer to the
/// original extraction and are applied before normal cleaning.
fn inspection_text(
    record: &DocumentRecord,
    raw: &DocumentText,
    cut: &[bool],
    config: &CleaningConfig,
    cache: Option<&ExtractionCache>,
) -> Result<String, String> {
    if !cut.iter().any(|excluded| *excluded) {
        return document_text_for_record(record, config, DocumentTextMode::Processed, cache)
            .map(|document| document.text);
    }
    let configured = if record.document_type == DocumentType::Docx {
        raw_document_entry(record, config, DocumentTextMode::Processed, cache)?.extracted_text
    } else {
        raw.text.clone()
    };
    let entry = exclude_original_lines(record, raw, &excluded_ranges(cut), &configured)?;
    Ok(clean_document_entry(record, config, DocumentTextMode::Processed, entry).text)
}

/// Apply ranges in original coordinates, preserving the page structure and projecting
/// extraction-time DOCX transformations exactly as the line inspection does.
pub(crate) fn exclude_original_lines(
    record: &DocumentRecord,
    raw: &DocumentText,
    ranges: &[PreparationLineRange],
    configured: &str,
) -> Result<CacheEntry, String> {
    let original: Vec<_> = raw.text.lines().collect();
    let cut = cut_lines(original.len(), ranges)?;
    let retained = if record.document_type == DocumentType::Docx && configured != raw.text {
        project_docx_exclusions(&original, &cut, configured)?
    } else {
        retained_text(&original, &cut)
    };
    retained_entry(raw, &retained, &cut)
}

/// Project original-line exclusions through DOCX extraction-time deletions or
/// table reformatting. Refuse an ambiguous partial replacement or a repeated
/// line whose surviving occurrence cannot be identified from the extraction.
fn project_docx_exclusions(
    original: &[&str],
    cut: &[bool],
    configured: &str,
) -> Result<String, String> {
    let after: Vec<_> = configured.lines().collect();
    let mut counts = BTreeMap::<&str, (usize, usize, usize)>::new();
    for (&line, excluded) in original.iter().zip(cut) {
        let count = counts.entry(line).or_default();
        count.0 += 1;
        count.1 += usize::from(*excluded);
    }
    for &line in &after {
        counts.entry(line).or_default().2 += 1;
    }
    let ambiguous = "DOCX extraction changed the selected line locations ambiguously. The exclusions could not be applied safely.";
    if counts.values().any(|&(original, selected, retained)| {
        selected > 0 && selected < original && retained != original
    }) {
        return Err(ambiguous.into());
    }
    let mut kept = Vec::new();
    for op in capture_diff_slices(Algorithm::Patience, original, &after) {
        match op {
            DiffOp::Equal {
                old_index,
                new_index,
                len,
            } => {
                kept.extend(
                    after[new_index..new_index + len]
                        .iter()
                        .zip(&cut[old_index..old_index + len])
                        .filter_map(|(line, excluded)| (!excluded).then_some(*line)),
                );
            }
            DiffOp::Replace {
                old_index,
                old_len,
                new_index,
                new_len,
            } => {
                let selected = &cut[old_index..old_index + old_len];
                if selected.iter().all(|excluded| *excluded) {
                    continue;
                }
                if selected.iter().any(|excluded| *excluded) {
                    return Err(ambiguous.into());
                }
                kept.extend_from_slice(&after[new_index..new_index + new_len]);
            }
            DiffOp::Insert {
                new_index, new_len, ..
            } => kept.extend_from_slice(&after[new_index..new_index + new_len]),
            DiffOp::Delete { .. } => {}
        }
    }
    Ok(kept.join("\n"))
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
    Ok(clean_document_entry(
        record,
        config,
        DocumentTextMode::Processed,
        retained_entry(raw, retained, cut)?,
    )
    .text)
}

fn retained_entry(raw: &DocumentText, retained: &str, cut: &[bool]) -> Result<CacheEntry, String> {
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
    Ok(CacheEntry {
        extracted_text: retained.to_string(),
        warnings: raw.warnings.clone(),
        page_count: raw.page_count,
        page_texts,
    })
}

fn diff_blocks(original: &[&str], cut: &[bool], cleaned: &str) -> Vec<PreparationBlock> {
    use PreparationBlockKind::{Changed, Cut, Kept};
    let kept: Vec<_> = (0..original.len()).filter(|&at| !cut[at]).collect();
    let before: Vec<_> = kept.iter().map(|&at| original[at]).collect();
    let after: Vec<_> = cleaned.lines().collect();
    let mut state = vec![(Cut, None); original.len()];
    let mut insertions = BTreeMap::new();
    for op in capture_diff_slices(Algorithm::Patience, &before, &after) {
        match op {
            DiffOp::Equal { old_index, len, .. } => {
                for &at in &kept[old_index..old_index + len] {
                    state[at] = (Kept, None);
                }
            }
            DiffOp::Replace {
                old_index,
                old_len,
                new_index,
                new_len,
            } => {
                for &at in &kept[old_index..old_index + old_len] {
                    state[at] = (Changed, Some((new_index, new_len)));
                }
            }
            DiffOp::Insert {
                old_index,
                new_index,
                new_len,
            } => {
                let anchor = kept.get(old_index).copied().unwrap_or(original.len());
                let lines = after[new_index..new_index + new_len]
                    .iter()
                    .map(|line| line.to_string())
                    .collect::<Vec<_>>();
                insertions
                    .entry(anchor)
                    .or_insert_with(Vec::new)
                    .extend(lines);
            }
            DiffOp::Delete { .. } => {}
        }
    }
    let mut blocks: Vec<PreparationBlock> = Vec::new();
    let mut last = None;
    let mut emitted_replacements = std::collections::HashSet::new();
    for (at, line) in original.iter().enumerate() {
        if let Some(lines) = insertions.remove(&at) {
            blocks.push(PreparationBlock {
                kind: Changed,
                start: at,
                lines,
                was: Vec::new(),
            });
            last = None;
        }
        // Blank lines removed incidentally by cleaning follow their preceding block.
        let (kind, new) = if line.trim().is_empty() && state[at].0 == Cut && !cut[at] {
            (
                blocks.last().map_or(Kept, |block| {
                    if block.kind == Changed {
                        Kept
                    } else {
                        block.kind
                    }
                }),
                None,
            )
        } else {
            state[at]
        };
        if last != Some((kind, new)) {
            blocks.push(PreparationBlock {
                kind,
                start: at,
                lines: new
                    .filter(|range| emitted_replacements.insert(*range))
                    .map(|(from, len)| {
                        after[from..from + len]
                            .iter()
                            .map(|line| line.to_string())
                            .collect()
                    })
                    .unwrap_or_default(),
                was: Vec::new(),
            });
        }
        last = Some((kind, new));
        let block = blocks
            .last_mut()
            .expect("one block for every original line");
        if kind == Changed {
            block.was.push(line.to_string());
        } else {
            block.lines.push(line.to_string());
        }
    }
    if let Some(lines) = insertions.remove(&original.len()) {
        blocks.push(PreparationBlock {
            kind: Changed,
            start: original.len(),
            lines,
            was: Vec::new(),
        });
    }
    blocks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inserted_lines_have_an_original_anchor() {
        let blocks = diff_blocks(&["one", "two"], &[false, false], "one\ninserted\ntwo\nlast");
        assert_eq!(blocks.len(), 4);
        assert_eq!(blocks[1].kind, PreparationBlockKind::Changed);
        assert_eq!(blocks[1].start, 1);
        assert!(blocks[1].was.is_empty());
        assert_eq!(blocks[1].lines, ["inserted"]);
        assert_eq!(blocks[3].start, 2);
        assert_eq!(blocks[3].lines, ["last"]);
    }

    #[test]
    fn replacement_spanning_a_cut_reports_new_lines_once() {
        let blocks = diff_blocks(&["one", "cut", "two"], &[false, true, false], "one two");
        assert_eq!(blocks.len(), 3);
        assert_eq!(blocks[0].lines, ["one two"]);
        assert_eq!(blocks[0].was, ["one"]);
        assert_eq!(blocks[1].kind, PreparationBlockKind::Cut);
        assert_eq!(blocks[2].was, ["two"]);
        assert!(blocks[2].lines.is_empty());
    }
}
