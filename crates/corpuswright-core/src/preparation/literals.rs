//! Counts in the original extraction, independent of the order of cleaning rules.

use crate::CleaningConfig;
use crate::corpus::DocumentRecord;
use crate::sources::cache::{DocumentTextMode, ExtractionCache, document_text_for_record};
use crate::text::profile::KNOWN_INLINE_PATTERNS;
use serde::Serialize;

/// Markup left inside a line, with the text it stands for and its occurrences.
#[derive(Debug, PartialEq, Serialize)]
pub struct InlineMarkup {
    pub pattern: &'static str,
    pub replacement: &'static str,
    pub count: usize,
}

/// Occurrences of the custom exclusions, in the order of the settings, and of the
/// known inline markup, in the order in which it can be replaced.
#[derive(Debug, PartialEq, Serialize)]
pub struct LiteralCounts {
    pub custom: Vec<usize>,
    pub markup: Vec<InlineMarkup>,
}

/// The occurrences of the literals, added text by text.
pub(super) struct LiteralTally {
    custom: Vec<usize>,
    markup: Vec<usize>,
}

impl LiteralTally {
    pub(super) fn new(cleaning_config: &CleaningConfig) -> Self {
        Self {
            custom: vec![0; cleaning_config.remove_patterns.len()],
            markup: vec![0; KNOWN_INLINE_PATTERNS.len()],
        }
    }

    pub(super) fn add(
        &mut self,
        record: &DocumentRecord,
        cleaning_config: &CleaningConfig,
        cache: Option<&ExtractionCache>,
    ) -> Result<(), String> {
        let original =
            document_text_for_record(record, cleaning_config, DocumentTextMode::Original, cache)?;
        add_counts(
            &original.text,
            &cleaning_config.remove_patterns,
            &mut self.custom,
        );
        add_counts(&original.text, KNOWN_INLINE_PATTERNS, &mut self.markup);
        Ok(())
    }

    pub(super) fn finish(self) -> LiteralCounts {
        LiteralCounts {
            custom: self.custom,
            markup: inline_markup(&self.markup),
        }
    }
}

pub fn preparation_literal_counts(
    records: &[DocumentRecord],
    cleaning_config: &CleaningConfig,
    cache: Option<&ExtractionCache>,
) -> Result<LiteralCounts, String> {
    let mut tally = LiteralTally::new(cleaning_config);
    for record in records {
        tally.add(record, cleaning_config, cache)?;
    }
    Ok(tally.finish())
}

fn add_counts(text: &str, patterns: &[impl AsRef<str>], counts: &mut [usize]) {
    // Keep config order, including duplicate entries in imported settings.
    for (pattern, count) in patterns.iter().map(AsRef::as_ref).zip(counts) {
        if !pattern.is_empty() {
            *count += text.matches(pattern).count();
        }
    }
}

/// Pairs the known inline markup with its text and its count.
///
/// The ampersand comes last: `&amp;lt;` is the text `&lt;`, and not a sign to decode again.
fn inline_markup(counts: &[usize]) -> Vec<InlineMarkup> {
    let mut markup: Vec<_> = KNOWN_INLINE_PATTERNS
        .iter()
        .copied()
        .zip(counts.iter().copied())
        .map(|(pattern, count)| InlineMarkup {
            pattern,
            replacement: replacement(pattern),
            count,
        })
        .collect();
    markup.sort_by_key(|entry| entry.pattern == AMPERSAND);
    markup
}

const AMPERSAND: &str = "&amp;";

/// The text that known inline markup stands for. A line break becomes a space, which keeps the
/// words on its two sides apart and the lines of the text as they are.
fn replacement(pattern: &str) -> &'static str {
    match pattern {
        AMPERSAND => "&",
        "&lt;" => "<",
        "&gt;" => ">",
        "&quot;" => "\"",
        "&apos;" => "'",
        _ => " ",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ReplacementRule, clean_text};

    #[test]
    fn exact_non_overlapping_matches_do_not_cross_text_boundaries() {
        let patterns = ["Notice", " ", "a\nb", "aa", "", "Notice", "ba", "é."].map(String::from);
        let mut counts = [0; 8];
        add_counts("Notice notice Notice  endé.é!a\nb", &patterns, &mut counts);
        add_counts("aaaaa", &patterns, &mut counts);
        assert_eq!(counts, [2, 4, 1, 2, 0, 2, 0, 1]);
    }

    #[test]
    fn each_known_markup_is_counted_as_written() {
        let mut counts = [0; KNOWN_INLINE_PATTERNS.len()];
        for (index, pattern) in KNOWN_INLINE_PATTERNS.iter().enumerate() {
            add_counts(
                &format!("a{pattern}b").repeat(index + 1),
                KNOWN_INLINE_PATTERNS,
                &mut counts,
            );
        }
        let markup = inline_markup(&counts);
        assert_eq!(markup.len(), KNOWN_INLINE_PATTERNS.len());
        for (index, pattern) in KNOWN_INLINE_PATTERNS.iter().enumerate() {
            let entry = markup.iter().find(|entry| entry.pattern == *pattern);
            assert_eq!(entry.unwrap().count, index + 1);
        }

        let mut counts = [0; KNOWN_INLINE_PATTERNS.len()];
        let text = "One<br>two<br>three&nbsp;four & five < six";
        add_counts(text, KNOWN_INLINE_PATTERNS, &mut counts);
        assert_eq!(counts.iter().sum::<usize>(), 3);
    }

    #[test]
    fn replaced_markup_keeps_words_apart_and_is_decoded_once() {
        let config = CleaningConfig {
            replace_patterns: inline_markup(&[0; KNOWN_INLINE_PATTERNS.len()])
                .into_iter()
                .map(|entry| ReplacementRule {
                    pattern: entry.pattern.to_string(),
                    replacement: entry.replacement.to_string(),
                })
                .collect(),
            ..CleaningConfig::default()
        };
        assert_eq!(
            clean_text(
                "One<br>two<BR />three&nbsp;four\nR&amp;D &lt;b&gt; &quot;it&apos;s&quot; &amp;lt; & <i>",
                &config
            ),
            "One two three four\nR&D <b> \"it's\" &lt; & <i>"
        );
    }
}
