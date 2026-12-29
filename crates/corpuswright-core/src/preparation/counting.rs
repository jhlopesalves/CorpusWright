//! The counts of Prepare, taken one text at a time.
//!
//! A caller with a single thread can answer something else between two texts, and leaves a count
//! that is no longer needed by dropping it. The answers are those of the functions that count all
//! the texts at once.

use super::inspection::{
    CleaningRuleEffect, PreparationRule, PreparationTextSummary, RuleEffectCount, text_summary,
};
use super::literals::{LiteralCounts, LiteralTally};
use super::ordered_records;
use super::speaker_labels::{TextSpeakerLabels, chosen_labels, speaker_labels_of_text};
use crate::CleaningConfig;
use crate::corpus::DocumentRecord;
use crate::sources::cache::{ExtractionCache, preparation_cache};
use crate::text::speaker_labels::SpeakerLabel;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;

/// What is counted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CountedMaterial {
    RuleEffect(PreparationRule),
    TextSummaries,
    Literals,
    SpeakerLabels,
}

/// The answer of a finished count, in the form of the function that counts at once.
#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum CountAnswer {
    RuleEffect(CleaningRuleEffect),
    TextSummaries(Vec<PreparationTextSummary>),
    Literals(LiteralCounts),
    SpeakerLabels(Vec<TextSpeakerLabels>),
}

enum Progress {
    RuleEffect(RuleEffectCount),
    TextSummaries(Vec<PreparationTextSummary>),
    Literals(LiteralTally),
    SpeakerLabels {
        chosen: HashMap<PathBuf, Vec<SpeakerLabel>>,
        texts: Vec<TextSpeakerLabels>,
    },
}

/// A count that has not ended.
pub struct SteppedCount {
    records: std::vec::IntoIter<DocumentRecord>,
    config: CleaningConfig,
    cache: Option<ExtractionCache>,
    progress: Progress,
}

impl SteppedCount {
    /// Start a count with the decisions of the active project, which `config` has to name.
    pub fn new(
        records: &[DocumentRecord],
        config: &CleaningConfig,
        material: CountedMaterial,
        cache: Option<&ExtractionCache>,
    ) -> Result<Self, String> {
        let records: Vec<_> = ordered_records(records).into_iter().cloned().collect();
        let cache = preparation_cache(cache, config)?;
        Ok(Self {
            records: records.into_iter(),
            config: config.clone(),
            progress: match material {
                CountedMaterial::RuleEffect(rule) => {
                    Progress::RuleEffect(RuleEffectCount::new(rule))
                }
                CountedMaterial::TextSummaries => Progress::TextSummaries(Vec::new()),
                CountedMaterial::Literals => Progress::Literals(LiteralTally::new(config)),
                CountedMaterial::SpeakerLabels => Progress::SpeakerLabels {
                    chosen: chosen_labels(cache.as_ref()),
                    texts: Vec::new(),
                },
            },
            cache,
        })
    }

    /// Count the next text. False when no text was left.
    pub fn step(&mut self) -> Result<bool, String> {
        let Some(record) = self.records.next() else {
            return Ok(false);
        };
        let cache = self.cache.as_ref();
        match &mut self.progress {
            Progress::RuleEffect(count) => count.add(&record, &self.config, &[], cache)?,
            Progress::TextSummaries(summaries) => {
                summaries.push(text_summary(&record, &self.config, &[], cache)?);
            }
            Progress::Literals(tally) => tally.add(&record, &self.config, cache)?,
            Progress::SpeakerLabels { chosen, texts } => {
                texts.extend(speaker_labels_of_text(
                    &record,
                    &self.config,
                    cache,
                    chosen,
                )?);
            }
        }
        Ok(true)
    }

    /// The answer, for the texts that were counted.
    pub fn finish(self) -> CountAnswer {
        match self.progress {
            Progress::RuleEffect(count) => CountAnswer::RuleEffect(count.finish()),
            Progress::TextSummaries(summaries) => CountAnswer::TextSummaries(summaries),
            Progress::Literals(tally) => CountAnswer::Literals(tally.finish()),
            Progress::SpeakerLabels { texts, .. } => CountAnswer::SpeakerLabels(texts),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::corpus::scan_directory;
    use crate::preparation::inspection::{cleaning_rule_effect, preparation_text_summaries};
    use crate::preparation::literals::preparation_literal_counts;
    use crate::preparation::speaker_labels::speaker_labels_of_texts;

    fn counted(
        records: &[DocumentRecord],
        config: &CleaningConfig,
        material: CountedMaterial,
        cache: &ExtractionCache,
    ) -> (CountAnswer, usize) {
        let mut count = SteppedCount::new(records, config, material, Some(cache)).unwrap();
        let mut steps = 0;
        while count.step().unwrap() {
            steps += 1;
        }
        (count.finish(), steps)
    }

    #[test]
    fn a_stepped_count_gives_the_answer_of_the_whole_count() {
        let root = tempfile::tempdir().unwrap();
        for (name, text) in [
            ("a.txt", "One LINE\nhttps://example.org\nCAPS &amp; caps"),
            ("b.txt", "all in lower case\nstop"),
            ("c.txt", "MORE Capitals\nHere\nAnd HERE\nstop"),
        ] {
            std::fs::write(root.path().join(name), text).unwrap();
        }
        let mut records = scan_directory(root.path()).unwrap().files;
        records.reverse();
        let cache = ExtractionCache::new();
        let config = CleaningConfig {
            lowercase: true,
            remove_patterns: vec!["stop".into(), "absent".into()],
            ..CleaningConfig::default()
        };

        for rule in [
            PreparationRule::Lowercase,
            PreparationRule::RemoveUrlOnlyLines,
            PreparationRule::ExpandLigatures,
        ] {
            let whole = cleaning_rule_effect(&records, &config, rule, &[], Some(&cache)).unwrap();
            assert_eq!(
                counted(&records, &config, CountedMaterial::RuleEffect(rule), &cache),
                (CountAnswer::RuleEffect(whole), 3)
            );
        }
        let whole = preparation_text_summaries(&records, &config, &[], Some(&cache)).unwrap();
        assert_eq!(
            counted(&records, &config, CountedMaterial::TextSummaries, &cache),
            (CountAnswer::TextSummaries(whole), 3)
        );
        let whole = preparation_literal_counts(&records, &config, Some(&cache)).unwrap();
        assert_eq!(
            counted(&records, &config, CountedMaterial::Literals, &cache),
            (CountAnswer::Literals(whole), 3)
        );
        let whole = speaker_labels_of_texts(&records, &config, Some(&cache)).unwrap();
        let (CountAnswer::SpeakerLabels(mut stepped), 3) =
            counted(&records, &config, CountedMaterial::SpeakerLabels, &cache)
        else {
            panic!("the labels are counted text by text");
        };
        stepped.sort_by(|a, b| b.source_path.cmp(&a.source_path));
        assert_eq!(stepped, whole);
    }
}
