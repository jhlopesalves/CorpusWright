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
    CountedSpeakerLabel, SpeakerLabel, SpeakerLabelForm, count_chosen, label_paragraphs,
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
    chosen: &[SourceSpeakerLabels],
    cache: Option<&ExtractionCache>,
) -> Result<Vec<TextSpeakerLabels>, String> {
    let scoped = preparation_cache(cache, config)?;
    let chosen = chosen
        .iter()
        .map(|text| (text.source_path.as_path(), text.labels.as_slice()))
        .collect::<HashMap<_, _>>();
    let texts = records
        .par_iter()
        .map(|record| {
            let Some(text) = original_text(record, config, scoped.as_ref()) else {
                return Ok(None);
            };
            let found = recurring_labels(&text);
            let decided = chosen
                .get(record.source_path.as_path())
                .copied()
                .unwrap_or_default();
            if found.is_none() && decided.is_empty() {
                return Ok(None);
            }
            let not_applied = !decided.is_empty()
                && matches!(
                    document_text_for_record(
                        record,
                        config,
                        DocumentTextMode::Processed,
                        scoped.as_ref(),
                    )?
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
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(texts.into_iter().flatten().collect())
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

/// One paragraph of a text, with the label that begins it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SpeakerParagraph {
    /// Position of the label in the list that was asked for.
    pub label: Option<usize>,
    /// The label as it is written, with its signs and its time.
    pub beginning: String,
    pub text: String,
}

/// The paragraphs of a text. The labels found by the rule and those chosen come apart.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SpeakerTextView {
    pub labels: Vec<SpeakerLabel>,
    pub paragraphs: Vec<SpeakerParagraph>,
}

pub fn speaker_text_view(
    record: &DocumentRecord,
    config: &CleaningConfig,
    chosen: Vec<SpeakerLabel>,
    cache: Option<&ExtractionCache>,
) -> Result<SpeakerTextView, String> {
    let text = document_text_for_record(record, config, DocumentTextMode::Original, cache)?.text;
    let mut labels = chosen;
    if let Some(found) = recurring_labels(&text) {
        for label in found.labels {
            if !labels.contains(&label.label) {
                labels.push(label.label);
            }
        }
    }
    let paragraphs = label_paragraphs(&text, &labels)
        .into_iter()
        .map(|(label, beginning, text)| SpeakerParagraph {
            label,
            beginning: beginning.to_string(),
            text: text.trim_start().to_string(),
        })
        .collect();
    Ok(SpeakerTextView { labels, paragraphs })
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
