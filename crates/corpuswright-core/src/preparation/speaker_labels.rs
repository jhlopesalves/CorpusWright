//! What the Speakers screen of Prepare shows: the labels of each text, the text itself with its
//! labels apart, and the labels that a person writes.

use crate::corpus::DocumentRecord;
use crate::preparation::cleaning::CleaningConfig;
use crate::preparation::exclusions::SourceSpeakerLabels;
use crate::sources::cache::{
    DocumentTextMode, ExtractionCache, SpeakerLabelOutcome, document_text_for_record,
    preparation_cache,
};
use crate::text::speaker_labels::{
    CountedSpeakerLabel, SpeakerLabel, SpeakerLabelForm, count_chosen, label_positions,
    recurring_labels, same_form,
};
use rayon::prelude::*;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use ts_rs::TS;

/// The labels of one text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TextSpeakerLabels {
    pub source_path: PathBuf,
    /// Whether the labels found alternate as speakers do.
    pub speakers: bool,
    /// The labels found by the rule.
    pub found: Vec<CountedSpeakerLabel>,
    /// The labels that are not counted.
    pub chosen: Vec<CountedSpeakerLabel>,
    /// The cleaning rules change the text so that its labels cannot be left out of the counts.
    pub not_applied: bool,
}

/// Reads the labels of every text. Texts with no label, found or chosen, are not in the answer.
pub fn speaker_labels_of_texts(
    records: &[DocumentRecord],
    config: &CleaningConfig,
    cache: Option<&ExtractionCache>,
) -> Result<Vec<TextSpeakerLabels>, String> {
    let scoped = preparation_cache(cache, config)?;
    let chosen = chosen_labels(scoped.as_ref());
    let texts = records
        .par_iter()
        .map(|record| speaker_labels_of_text(record, config, scoped.as_ref(), &chosen))
        .collect::<Result<Vec<_>, String>>()?;
    Ok(texts.into_iter().flatten().collect())
}

/// Those that are not counted, by text.
pub(super) fn chosen_labels(
    scoped: Option<&ExtractionCache>,
) -> HashMap<PathBuf, Vec<SpeakerLabel>> {
    scoped
        .map(ExtractionCache::speaker_labels)
        .unwrap_or_default()
        .into_iter()
        .map(|text| (text.source_path, text.labels))
        .collect()
}

pub(super) fn speaker_labels_of_text(
    record: &DocumentRecord,
    config: &CleaningConfig,
    scoped: Option<&ExtractionCache>,
    chosen: &HashMap<PathBuf, Vec<SpeakerLabel>>,
) -> Result<Option<TextSpeakerLabels>, String> {
    let Some(text) = original_text(record, config, scoped) else {
        return Ok(None);
    };
    let found = recurring_labels(&text);
    let decided = chosen
        .get(&record.source_path)
        .map(Vec::as_slice)
        .unwrap_or_default();
    if found.is_none() && decided.is_empty() {
        return Ok(None);
    }
    let not_applied = !decided.is_empty()
        && matches!(
            document_text_for_record(record, config, DocumentTextMode::Processed, scoped)?
                .speaker_labels,
            SpeakerLabelOutcome::NotApplied
        );
    Ok(Some(TextSpeakerLabels {
        source_path: record.source_path.clone(),
        speakers: found.as_ref().is_some_and(|found| found.speakers),
        found: found.map(|found| found.labels).unwrap_or_default(),
        chosen: count_chosen(&text, decided),
        not_applied,
    }))
}

/// A text that cannot be read has no labels to show. The other screens say why it cannot.
fn original_text(
    record: &DocumentRecord,
    config: &CleaningConfig,
    cache: Option<&ExtractionCache>,
) -> Option<String> {
    document_text_for_record(record, config, DocumentTextMode::Original, cache)
        .ok()
        .map(|document| document.text)
}

/// Where a label is in the original text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SpeakerLabelPlace {
    /// Position of the label in the list of the same answer.
    pub label: usize,
    /// Line of the original text, from 0.
    pub line: usize,
    /// Where the label begins and ends in its line, in the units of JavaScript strings.
    pub start: usize,
    pub end: usize,
}

/// The labels of a text, found by the rule or chosen, and every place where they are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SpeakerLabelPlaces {
    pub labels: Vec<SpeakerLabel>,
    pub places: Vec<SpeakerLabelPlace>,
}

pub fn speaker_label_places(
    record: &DocumentRecord,
    config: &CleaningConfig,
    cache: Option<&ExtractionCache>,
) -> Result<SpeakerLabelPlaces, String> {
    let scoped = preparation_cache(cache, config)?;
    let cache = scoped.as_ref();
    let text = document_text_for_record(record, config, DocumentTextMode::Original, cache)?.text;
    let mut labels = cache
        .map(ExtractionCache::speaker_labels)
        .unwrap_or_default()
        .into_iter()
        .find(|text| text.source_path == record.source_path)
        .map(|text| text.labels)
        .unwrap_or_default();
    if let Some(found) = recurring_labels(&text) {
        for label in found.labels {
            if !labels.contains(&label.label) {
                labels.push(label.label);
            }
        }
    }
    let mut places = Vec::new();
    let mut found = label_positions(&text, &labels).into_iter().peekable();
    let mut line_start = 0;
    for (line, content) in text.split('\n').enumerate() {
        let line_end = line_start + content.len();
        let units = |end: usize| text[line_start..end].encode_utf16().count();
        while let Some((start, end, label)) = found.next_if(|(start, _, _)| *start <= line_end) {
            places.push(SpeakerLabelPlace {
                label,
                line,
                start: units(start),
                end: units(end),
            });
        }
        line_start = line_end + 1;
    }
    Ok(SpeakerLabelPlaces { labels, places })
}

/// A choice for a label written by the person, in one text and in the whole project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WrittenSpeakerLabels {
    /// The labels in the text where it was written, from the most frequent.
    pub labels: Vec<CountedSpeakerLabel>,
    /// Every text that has the same labels, including the one where it was written.
    pub texts: Vec<SourceSpeakerLabels>,
    /// Occurrences in all those texts.
    pub count: usize,
}

/// The label alone, and every label of the same form when the text has others.
pub fn written_speaker_labels(
    records: &[DocumentRecord],
    source_path: &Path,
    written: &str,
    config: &CleaningConfig,
    cache: Option<&ExtractionCache>,
) -> Result<Vec<WrittenSpeakerLabels>, String> {
    let record = records
        .iter()
        .find(|record| record.source_path == source_path)
        .ok_or("The text is not in the project.")?;
    let text = document_text_for_record(record, config, DocumentTextMode::Original, cache)?.text;
    let alone = SpeakerLabel {
        form: SpeakerLabelForm::Written,
        name: written.trim().to_string(),
    };
    if alone.name.is_empty() {
        return Ok(Vec::new());
    }
    let mut choices = vec![count_chosen(&text, std::slice::from_ref(&alone))];
    choices[0].retain(|label| label.count > 0);
    let form = same_form(&text, written);
    if form.len() > choices[0].len() {
        choices.push(form);
    }
    choices.retain(|labels| !labels.is_empty());
    let only_this = choices
        .iter()
        .map(|labels| labels.iter().map(|label| label.label.clone()).collect())
        .collect::<Vec<Vec<_>>>();
    let everywhere = records
        .par_iter()
        .filter_map(|record| {
            let text = original_text(record, config, cache)?;
            Some((record.source_path.clone(), text))
        })
        .map(|(path, text)| {
            let found = only_this
                .iter()
                .map(|labels| {
                    let mut counted = count_chosen(&text, labels);
                    counted.retain(|label| label.count > 0);
                    counted
                })
                .collect::<Vec<_>>();
            (path, found)
        })
        .collect::<Vec<_>>();
    Ok(choices
        .into_iter()
        .enumerate()
        .map(|(choice, labels)| {
            let mut count = 0;
            let texts = everywhere
                .iter()
                .filter(|(_, found)| !found[choice].is_empty())
                .map(|(path, found)| {
                    count += found[choice].iter().map(|label| label.count).sum::<usize>();
                    SourceSpeakerLabels {
                        source_path: path.clone(),
                        labels: found[choice]
                            .iter()
                            .map(|label| label.label.clone())
                            .collect(),
                    }
                })
                .collect();
            WrittenSpeakerLabels {
                labels,
                texts,
                count,
            }
        })
        .collect())
}
