//! Finds repeated passages in original extracted text.
//!
//! The legacy repeated-artefact finder remains available. Places are zero-based,
//! inclusive line intervals in the original text, indexed by the report's ordered paths.
mod kinds;
use super::{ordered_records, words};
use crate::CleaningConfig;
use crate::corpus::DocumentRecord;
use crate::preparation::repeated_artifacts::{
    CancellationFlag, RepeatedArtifactMemoryStage, RepeatedArtifactScanError,
    RepeatedArtifactScanPhase, RepeatedArtifactScanProgress,
};
use crate::sources::cache::{DocumentTextMode, ExtractionCache, document_text_for_record};
use crate::sources::structured_document::StructuredDocument;
use crate::support::steps::{AtOnce, InSteps, Pace, complete};
use crate::text::normalisation::normalize_line_for_repeated_artifact as normalise;
use kinds::{Around, Item, TextLayout, classify};
pub use kinds::{PassageKind, PassageReason};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::PathBuf;
use ts_rs::TS;

const MAX_SHORT_GAP: usize = 3;
const MAX_SHORT_LINE_CHARS: usize = 100;
const MIN_OPENING_SHARE: f64 = 0.8;
const DEFAULT_MEMORY_CEILING_BYTES: usize = 1_288_490_188;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export)]
pub struct PassageScanConfig {
    /// Minimum distinct texts for passages. A passage always needs at least two.
    /// Repeated single lines also retain candidates with five occurrences.
    pub minimum_texts: usize,
    /// Ceiling for the conservative estimate of scan working memory.
    pub memory_ceiling_bytes: usize,
}
impl Default for PassageScanConfig {
    fn default() -> Self {
        Self {
            minimum_texts: 3,
            memory_ceiling_bytes: DEFAULT_MEMORY_CEILING_BYTES,
        }
    }
}

/// A zero-based inclusive interval in an original extracted text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PassagePlace {
    pub text: usize,
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PassagePosition {
    Start,
    End,
    Inside,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepeatedPassage {
    pub kind: PassageKind,
    pub reason: PassageReason,
    pub first: String,
    pub last: String,
    pub lines: usize,
    pub texts: usize,
    pub texts_total: usize,
    pub varying: usize,
    pub position: f64,
    pub place: PassagePosition,
    pub words: usize,
    pub places: Vec<PassagePlace>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepeatedLine {
    pub kind: PassageKind,
    pub reason: PassageReason,
    pub place: PassagePosition,
    /// The representative line's lexical count multiplied by its occurrences.
    pub words: usize,
    pub line: String,
    pub forms: usize,
    pub occurrences: usize,
    pub texts: usize,
    pub places: Vec<PassagePlace>,
}

#[derive(Debug, Default, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepeatedPassageReport {
    /// Source paths in stable order; place indices refer to this list.
    pub texts: Vec<PathBuf>,
    pub passages: Vec<RepeatedPassage>,
    pub lines: Vec<RepeatedLine>,
}

struct PreparationText {
    text: String,
    page_edges: BTreeSet<usize>,
}

async fn checkpoint(
    cancel: &CancellationFlag,
    pace: &impl Pace,
) -> Result<(), RepeatedArtifactScanError> {
    pace.pause().await;
    cancel
        .check()
        .map_err(|_| RepeatedArtifactScanError::Cancelled)
}
fn report_progress(
    progress: &mut impl FnMut(RepeatedArtifactScanProgress),
    phase: RepeatedArtifactScanPhase,
    files_completed: usize,
    files_total: usize,
) {
    progress(RepeatedArtifactScanProgress {
        phase,
        files_completed,
        files_total,
    });
}

/// Scan the canonical original text, with a pre-allocation ceiling on estimated
/// working memory. Charge each line for its two frequency keys, membership,
/// possible run and normalised evidence, even when the indexes share keys.
/// This deliberately overestimates the usual cost of highly repetitive texts.
pub fn scan_repeated_passages(
    records: &[DocumentRecord],
    config: &PassageScanConfig,
    cleaning: &CleaningConfig,
    cache: Option<&ExtractionCache>,
    cancel: &CancellationFlag,
    progress: impl FnMut(RepeatedArtifactScanProgress),
) -> Result<RepeatedPassageReport, RepeatedArtifactScanError> {
    complete(scan(
        records, config, cleaning, cache, cancel, progress, &AtOnce,
    ))
}

/// The same scan in steps.
pub async fn scan_repeated_passages_in_steps(
    records: &[DocumentRecord],
    config: &PassageScanConfig,
    cleaning: &CleaningConfig,
    cache: Option<&ExtractionCache>,
    progress: impl FnMut(RepeatedArtifactScanProgress),
) -> Result<RepeatedPassageReport, RepeatedArtifactScanError> {
    let cancel = CancellationFlag::new();
    scan(
        records, config, cleaning, cache, &cancel, progress, &InSteps,
    )
    .await
}

async fn scan(
    records: &[DocumentRecord],
    config: &PassageScanConfig,
    cleaning: &CleaningConfig,
    cache: Option<&ExtractionCache>,
    cancel: &CancellationFlag,
    mut progress: impl FnMut(RepeatedArtifactScanProgress),
    pace: &impl Pace,
) -> Result<RepeatedPassageReport, RepeatedArtifactScanError> {
    let records = ordered_records(records);
    let mut report = RepeatedPassageReport {
        texts: records
            .iter()
            .map(|record| record.source_path.clone())
            .collect(),
        ..Default::default()
    };
    let mut documents = Vec::new();
    let mut estimated = 0usize;
    let mut maximum_line_bytes = 0usize;
    report_progress(
        &mut progress,
        RepeatedArtifactScanPhase::Pass1Scanning,
        0,
        records.len(),
    );
    let total = records.len();
    for (index, record) in records.into_iter().enumerate() {
        checkpoint(cancel, pace).await?;
        let extracted =
            document_text_for_record(record, cleaning, DocumentTextMode::Original, cache)?;
        maximum_line_bytes =
            maximum_line_bytes.max(extracted.text.lines().map(str::len).max().unwrap_or(0));
        estimated = estimated
            .saturating_add(extracted.text.len().saturating_mul(12))
            .saturating_add(extracted.text.lines().count().saturating_mul(768))
            .saturating_add(512);
        let peak_estimate = estimated.saturating_add(maximum_line_bytes.saturating_mul(128));
        if peak_estimate > config.memory_ceiling_bytes {
            return Err(RepeatedArtifactScanError::CorpusTooLarge {
                stage: RepeatedArtifactMemoryStage::Pass1Counting,
                ceiling_bytes: config.memory_ceiling_bytes,
                estimated_bytes: peak_estimate,
                suggestions: vec!["Scan fewer texts at a time.".into()],
            });
        }
        let mut page_edges = BTreeSet::new();
        if let Some(pages) = extracted.page_texts
            && let Some(ranges) = super::original_page_ranges(&extracted.text, &pages)
        {
            let structured = StructuredDocument::from_pages(pages.iter().map(|page| page.trim()));
            for (page, range) in structured.pages.iter().zip(ranges) {
                if let Some(range) = range {
                    for line in &page.lines {
                        if line.is_page_top || line.is_page_bottom {
                            page_edges.insert(range.start + line.line_index_in_page);
                        }
                    }
                }
            }
        }
        documents.push(PreparationText {
            text: extracted.text,
            page_edges,
        });
        report_progress(
            &mut progress,
            RepeatedArtifactScanPhase::Pass1Scanning,
            index + 1,
            total,
        );
    }
    report
        .find(&documents, config, cancel, &mut progress, pace)
        .await?;
    Ok(report)
}

/// How a short line begins. A long line that begins alike is a paragraph with content of its own.
fn opening(line: &str) -> Option<String> {
    if line.chars().count() > MAX_SHORT_LINE_CHARS {
        return None;
    }
    let words: Vec<&str> = line.split_whitespace().collect();
    if let Some(at) = words.iter().take(5).position(|word| word.ends_with(':')) {
        return Some(words[..=at].join(" "));
    }
    (words.len() > 5).then(|| words[..5].join(" "))
}
impl RepeatedPassageReport {
    async fn find(
        &mut self,
        documents: &[PreparationText],
        config: &PassageScanConfig,
        cancel: &CancellationFlag,
        progress: &mut impl FnMut(RepeatedArtifactScanProgress),
        pace: &impl Pace,
    ) -> Result<(), RepeatedArtifactScanError> {
        let min_texts = config.minimum_texts.max(2);
        checkpoint(cancel, pace).await?;
        if documents.is_empty() {
            return Ok(());
        }
        let mut split: Vec<Vec<&str>> = Vec::with_capacity(documents.len());
        let mut layout = TextLayout::default();
        for raw in documents {
            checkpoint(cancel, pace).await?;
            let text: Vec<&str> = raw.text.lines().map(str::trim).collect();
            layout.add(&text);
            split.push(text);
        }
        let lengths: Vec<usize> = split.iter().map(Vec::len).collect();
        report_progress(
            progress,
            RepeatedArtifactScanPhase::Filtering,
            0,
            documents.len(),
        );
        let mut lines: HashMap<&str, BTreeSet<usize>> = HashMap::new();
        let mut openings: HashMap<String, BTreeSet<usize>> = HashMap::new();
        for (id, text) in split.iter().enumerate() {
            checkpoint(cancel, pace).await?;
            for (at, line) in text.iter().enumerate() {
                if at % 1024 == 0 {
                    checkpoint(cancel, pace).await?;
                }
                if line.chars().count() < 2 {
                    continue;
                }
                lines.entry(line).or_default().insert(id);
                if let Some(key) = opening(line) {
                    openings.entry(key).or_default().insert(id);
                }
            }
            report_progress(
                progress,
                RepeatedArtifactScanPhase::Filtering,
                id + 1,
                documents.len(),
            );
        }
        let exact = |line: &str| {
            lines
                .get(line)
                .is_some_and(|texts| texts.len() >= min_texts)
        };
        let groups = passage_groups(&split, &lines, &openings, min_texts, cancel, pace).await?;
        let mut covered: Vec<HashSet<usize>> = vec![HashSet::new(); split.len()];
        for group in groups.into_iter().filter(|group| {
            group
                .iter()
                .map(|run| run.text)
                .collect::<HashSet<_>>()
                .len()
                >= min_texts
        }) {
            let mut word_count = 0;
            for run in &group {
                checkpoint(cancel, pace).await?;
                covered[run.text].extend(run.start..=run.end);
                // Token boundaries cannot cross line breaks. Counting one line at a
                // time avoids a second allocation proportional to a whole passage.
                for (index, line) in split[run.text][run.start..=run.end].iter().enumerate() {
                    if index % 1024 == 0 {
                        checkpoint(cancel, pace).await?;
                    }
                    word_count += words(line);
                }
            }
            let sample = &group[0];
            let body = &split[sample.text][sample.start..=sample.end];
            let mut position: Vec<f64> = group
                .iter()
                .map(|run| (run.start + run.end) as f64 / 2.0 / split[run.text].len() as f64)
                .collect();
            position.sort_by(f64::total_cmp);
            // Up to three lines may come before a passage at the start of a text, or after one at its end.
            let edge = |near: &dyn Fn(&Run) -> usize| {
                group.iter().filter(|run| near(run) <= 3).count() * 5 >= group.len() * 4
            };
            let filled = |lines: &[&str]| lines.iter().filter(|line| !line.is_empty()).count();
            let place = if edge(&|run| filled(&split[run.text][..run.start])) {
                PassagePosition::Start
            } else if edge(&|run| filled(&split[run.text][run.end + 1..])) {
                PassagePosition::End
            } else {
                PassagePosition::Inside
            };
            let filled_body: Vec<&str> = body
                .iter()
                .copied()
                .filter(|line| !line.is_empty())
                .collect();
            let texts = group
                .iter()
                .map(|run| run.text)
                .collect::<HashSet<_>>()
                .len();
            let (kind, reason) = classify(&Item {
                lines: filled_body,
                passage: true,
                occurrences: group.len(),
                texts,
                place,
                places: group
                    .iter()
                    .map(|run| (run.text, run.start, split[run.text][run.start]))
                    .collect(),
                lengths: &lengths,
                around: Around::default(),
                page_edge_share: group
                    .iter()
                    .filter(|run| {
                        documents[run.text].page_edges.contains(&run.start)
                            && documents[run.text].page_edges.contains(&run.end)
                    })
                    .count() as f64
                    / group.len() as f64,
            });
            checkpoint(cancel, pace).await?;
            self.passages.push(RepeatedPassage {
                kind,
                reason,
                place,
                first: body[0].into(),
                last: body[body.len() - 1].into(),
                lines: body.iter().filter(|line| !line.is_empty()).count(),
                texts,
                texts_total: split.len(),
                varying: body
                    .iter()
                    .filter(|line| !line.is_empty() && !exact(line))
                    .count(),
                position: position[position.len() / 2],
                words: word_count,
                places: group
                    .iter()
                    .map(|run| PassagePlace {
                        text: run.text,
                        start: run.start,
                        end: run.end,
                    })
                    .collect(),
            });
        }
        self.passages
            .sort_by_key(|passage| std::cmp::Reverse(passage.words));
        // What is left: single lines, grouped as the finder groups them, with numbers set aside.
        let mut single: BTreeMap<String, (HashSet<&str>, Vec<PassagePlace>)> = BTreeMap::new();
        report_progress(
            progress,
            RepeatedArtifactScanPhase::Pass2Materialising,
            0,
            documents.len(),
        );
        for (id, text) in split.iter().enumerate() {
            checkpoint(cancel, pace).await?;
            for (at, line) in text.iter().enumerate() {
                if at % 1024 == 0 {
                    checkpoint(cancel, pace).await?;
                }
                if line.chars().count() < 2 || covered[id].contains(&at) {
                    continue;
                }
                let entry = single.entry(normalise(line)).or_default();
                entry.0.insert(line);
                entry.1.push(PassagePlace {
                    text: id,
                    start: at,
                    end: at,
                });
            }
            report_progress(
                progress,
                RepeatedArtifactScanPhase::Pass2Materialising,
                id + 1,
                documents.len(),
            );
        }
        for (forms, places) in single.into_values().filter(|(_, places)| {
            places.len() >= 3
                && (places.len() >= 5
                    || places
                        .iter()
                        .map(|place| place.text)
                        .collect::<HashSet<_>>()
                        .len()
                        >= config.minimum_texts.max(1))
        }) {
            let line = split[places[0].text][places[0].start];
            let texts = places
                .iter()
                .map(|place| place.text)
                .collect::<HashSet<_>>()
                .len();
            // At the start: among the first three lines of the text with words in them. At the end: among the last three.
            let edge = |near: &dyn Fn(&PassagePlace) -> bool| {
                places.iter().filter(|place| near(place)).count() * 5 >= places.len() * 4
            };
            let place = if edge(&|place| {
                split[place.text][..place.start]
                    .iter()
                    .filter(|line| !line.is_empty())
                    .take(4)
                    .count()
                    < 3
            }) {
                PassagePosition::Start
            } else if edge(&|place| {
                split[place.text][place.end + 1..]
                    .iter()
                    .filter(|line| !line.is_empty())
                    .take(4)
                    .count()
                    < 3
            }) {
                PassagePosition::End
            } else {
                PassagePosition::Inside
            };
            let (kind, reason) = classify(&Item {
                lines: vec![line],
                passage: false,
                occurrences: places.len(),
                texts,
                place,
                places: places
                    .iter()
                    .map(|at| (at.text, at.start, split[at.text][at.start]))
                    .collect(),
                lengths: &lengths,
                around: layout.around(&split, &places),
                page_edge_share: places
                    .iter()
                    .filter(|place| documents[place.text].page_edges.contains(&place.start))
                    .count() as f64
                    / places.len() as f64,
            });
            checkpoint(cancel, pace).await?;
            self.lines.push(RepeatedLine {
                kind,
                reason,
                place,
                words: words(line) * places.len(),
                line: line.into(),
                forms: forms.len(),
                occurrences: places.len(),
                texts,
                places,
            });
        }

        // A conversation has at least two people in it: a single name in capitals is more likely a heading.
        let with: Vec<HashSet<usize>> = self
            .lines
            .iter()
            .filter(|single| single.kind == PassageKind::SpeakerLabel)
            .map(|single| single.places.iter().map(|place| place.text).collect())
            .collect();
        for single in self
            .lines
            .iter_mut()
            .filter(|single| single.kind == PassageKind::SpeakerLabel)
        {
            checkpoint(cancel, pace).await?;
            if with
                .iter()
                .filter(|texts| {
                    single
                        .places
                        .iter()
                        .any(|place| texts.contains(&place.text))
                })
                .count()
                < 2
            {
                (single.kind, single.reason) = (
                    PassageKind::Heading,
                    PassageReason::LineInCapitalsBeforeRunningText,
                );
            }
        }
        self.lines.sort_by(|a, b| {
            b.occurrences
                .cmp(&a.occurrences)
                .then_with(|| a.line.cmp(&b.line))
        });
        checkpoint(cancel, pace).await?;
        Ok(())
    }
}

// Every stretch of a text whose lines come back in the same other texts. Where the other texts change, a new stretch begins.
struct Run {
    text: usize,
    start: usize,
    end: usize,
    keys: BTreeSet<String>,
    lines: usize,
    matched: usize,
    has_distinctive_exact_line: bool,
}
async fn passage_groups(
    split: &[Vec<&str>],
    lines: &HashMap<&str, BTreeSet<usize>>,
    openings: &HashMap<String, BTreeSet<usize>>,
    minimum_texts: usize,
    cancel: &CancellationFlag,
    pace: &impl Pace,
) -> Result<Vec<Vec<Run>>, RepeatedArtifactScanError> {
    let most = lines.values().map(BTreeSet::len).max().unwrap_or(0) as f64;
    let exact = |line: &str| {
        lines
            .get(line)
            .is_some_and(|texts| texts.len() >= minimum_texts)
    };
    let similar_opening = |line: &str| {
        opening(line).filter(|key| {
            let count = openings[key].len();
            count >= minimum_texts && count as f64 >= most * MIN_OPENING_SHARE
        })
    };
    // A passage needs at least one shared line of three words: “Yeah.” and “CHAPTER II” come back in many texts and say nothing about their source.
    let distinctive = |line: &str| {
        line.split_whitespace()
            .filter(|word| word.chars().any(char::is_alphabetic))
            .count()
            >= 3
    };
    let alike = |a: &BTreeSet<usize>, b: &BTreeSet<usize>| {
        if std::ptr::eq(a, b) || (a.len() == split.len() && b.len() == split.len()) {
            return true;
        }
        let shared = a.intersection(b).count();
        shared * 2 >= a.len() + b.len() - shared
    };
    let mut runs: Vec<Run> = Vec::new();
    for (id, text) in split.iter().enumerate() {
        checkpoint(cancel, pace).await?;
        let mut from = 0;
        while from < text.len() {
            let mut active_run: Option<(Run, &BTreeSet<usize>)> = None;
            let mut gap = 0;
            let mut next_match = None;
            let mut next = text.len();
            for (at, &line) in text.iter().enumerate().skip(from) {
                if at % 1024 == 0 {
                    checkpoint(cancel, pace).await?;
                }
                if line.is_empty() {
                    continue;
                }
                let key = if exact(line) {
                    Some((line.to_string(), true, &lines[line]))
                } else if line.chars().count() > 1 {
                    similar_opening(line).map(|key| {
                        let texts = &openings[&key];
                        (format!("{key}…"), false, texts)
                    })
                } else {
                    None
                };
                match (key, &mut active_run) {
                    (Some((key, is_exact, texts)), None) => {
                        active_run = Some((
                            Run {
                                text: id,
                                start: at,
                                end: at,
                                keys: BTreeSet::from([key]),
                                lines: 1,
                                matched: 1,
                                has_distinctive_exact_line: is_exact && distinctive(line),
                            },
                            texts,
                        ))
                    }
                    (Some((key, is_exact, texts)), Some((run, shared))) if alike(texts, shared) => {
                        run.lines += gap + 1;
                        run.matched += 1;
                        run.has_distinctive_exact_line |= is_exact && distinctive(line);
                        gap = 0;
                        next_match = None;
                        run.end = at;
                        run.keys.insert(key);
                    }
                    (found, Some(_)) => {
                        gap += 1;
                        if found.is_some() && next_match.is_none() {
                            next_match = Some(at);
                        }
                        if gap > MAX_SHORT_GAP || line.chars().count() > MAX_SHORT_LINE_CHARS {
                            next = next_match.unwrap_or(at + 1);
                            break;
                        }
                    }
                    (None, None) => {}
                }
            }
            if next == text.len()
                && let Some(at) = next_match
            {
                next = at;
            }
            runs.extend(active_run.map(|(run, _)| run));
            from = next;
        }
    }
    // Stretches with most of their lines in common are one passage.
    let mut groups: Vec<Vec<Run>> = Vec::new();
    for run in runs.into_iter().filter(|run| {
        run.keys.len() > 1 && run.has_distinctive_exact_line && run.matched * 3 >= run.lines * 2
    }) {
        checkpoint(cancel, pace).await?;
        let same = |other: &Run| {
            let shared = run.keys.intersection(&other.keys).count() as f64;
            shared / (run.keys.len() + other.keys.len()) as f64 * 2.0 >= 0.6
        };
        match groups.iter_mut().find(|group| same(&group[0])) {
            Some(group) => group.push(run),
            None => groups.push(vec![run]),
        }
    }
    Ok(groups)
}
