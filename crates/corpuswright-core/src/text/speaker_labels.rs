//! Speaker labels: how they are recognised, and how they are marked in a text.
//!
//! Transcriptions, debates and plays name whoever speaks at the beginning of a paragraph: *A:*,
//! *Lindsay Hoyle:*, *[Speaker 1]*, *CLARA*. The rule proposes them and the person decides. A label
//! that is not counted stays in the text between two marks, and the tokeniser gives its words a kind
//! of their own. The marks are noncharacters, which Unicode reserves for use inside a program, so no
//! file that a person opens has them.

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::sync::LazyLock;
use ts_rs::TS;

/// Stands before a label that is not counted.
pub const LABEL_START: char = '\u{FDD0}';
/// Stands after a label that is not counted.
pub const LABEL_END: char = '\u{FDD1}';
/// Increment when the rule changes, because a saved decision names the labels that the rule reads.
pub const SPEAKER_RULE_VERSION: u32 = 1;

/// What a label looks like.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SpeakerLabelForm {
    /// *A:*, *Lindsay Hoyle:*
    Colon,
    /// *CLARA*, alone in its paragraph
    Line,
    /// *[Speaker 1]*
    Bracket,
    /// *S1*
    Number,
    /// *Paul 00:01:12*
    Time,
    /// Written by the person, exactly as it begins the paragraph
    Written,
}

/// A label of a text: every paragraph of the text that begins with it.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct SpeakerLabel {
    pub form: SpeakerLabelForm,
    pub name: String,
}

/// A label with its occurrences in one text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CountedSpeakerLabel {
    pub label: SpeakerLabel,
    pub count: usize,
    /// Tokens that leave the counts with it.
    pub tokens: usize,
}

const TIME: &str = r"[\[(]?\d{1,2}:\d{2}(?::\d{2})?[\])]?";
/// A letter that is not a lower-case one of the three languages.
const CAPITAL: &str = r"[^\W\d_a-zà-ÿ]";

static WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[^\W_]+(?:[-'’][^\W_]+)*").expect("a fixed pattern"));

/// The automatic forms in the order in which they are tried. The label is the first group, and what
/// is left out of the counts is the second. Speech follows on the same line, except after `Line`.
static FORMS: LazyLock<[(SpeakerLabelForm, Regex); 4]> = LazyLock::new(|| {
    let name = format!(r"{CAPITAL}[\w.'’-]*(?: {CAPITAL}[\w.'’-]*)?");
    let pattern =
        |body: String| Regex::new(&format!(r"^(?P<whole>{body})\s+\S")).expect("a fixed pattern");
    [
        (
            SpeakerLabelForm::Colon,
            pattern(format!(
                r"(?:{TIME}\s+)?(?P<a>[^\W\d_][^\n:!?]{{0,59}}?)\s?:(?:\s+{TIME})?"
            )),
        ),
        (
            SpeakerLabelForm::Bracket,
            pattern(format!(
                r"(?:{TIME}\s+)?\[(?P<a>[^\[\]\n]{{1,30}})\]:?(?:\s+{TIME})?"
            )),
        ),
        (
            SpeakerLabelForm::Number,
            pattern(format!(
                r"(?:{TIME}\s+)?(?P<a>[^\W\d_]{{1,14}} ?\d{{1,2}}):?(?:\s+{TIME})?"
            )),
        ),
        (
            SpeakerLabelForm::Time,
            pattern(format!(
                r"(?:{TIME}\s+(?P<a>{name}):?|(?P<b>{name}):?\s+{TIME})"
            )),
        ),
    ]
});

/// The paragraphs of a text: where each one begins, and what it holds.
fn paragraphs(text: &str) -> Vec<(usize, &str)> {
    let mut start = 0;
    let mut found = Vec::new();
    for line in text.split('\n') {
        let paragraph = line.trim();
        if !paragraph.is_empty() {
            found.push((start + (line.len() - line.trim_start().len()), paragraph));
        }
        start += line.len() + 1;
    }
    found
}

fn has_lower_case(text: &str) -> bool {
    text.chars()
        .any(|character| matches!(character, 'a'..='z' | 'à'..='ÿ'))
}

/// The label that begins a paragraph in one form, without its signs or time, and its whole length.
fn read_label<'text>(
    form: SpeakerLabelForm,
    paragraph: &'text str,
    following: &str,
) -> Option<(&'text str, usize)> {
    if form == SpeakerLabelForm::Line {
        let words = WORD.find_iter(paragraph).count();
        let capitals = paragraph.to_uppercase() == paragraph
            && paragraph.chars().any(char::is_alphabetic)
            && !paragraph.chars().any(char::is_numeric);
        return (capitals && (1..=5).contains(&words) && has_lower_case(following))
            .then(|| (paragraph.trim_end_matches(['.', ':']), paragraph.len()));
    }
    let (_, pattern) = FORMS.iter().find(|(known, _)| *known == form)?;
    let found = pattern.captures(paragraph)?;
    let name = found.name("a").or_else(|| found.name("b"))?.as_str();
    (WORD.find_iter(name).count() <= 6).then(|| (name, found["whole"].len()))
}

/// The labels that recur in a text, in the form that begins most of its paragraphs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecurringLabels {
    pub form: SpeakerLabelForm,
    /// Whether they alternate as speakers do.
    pub speakers: bool,
    /// From the most frequent, and in order of appearance when equally frequent.
    pub labels: Vec<CountedSpeakerLabel>,
}

const MINIMUM_TURNS: usize = 6;

/// Finds the labels of a text. A form is that of speakers when its recurring labels are at least
/// two, begin at least six paragraphs and a fifth of them all, and alternate in at least 30% of the
/// turns. When more than one form is, the one that begins most paragraphs is kept. A form that recurs
/// as often and does not alternate is given only when no form is that of speakers.
pub fn recurring_labels(text: &str) -> Option<RecurringLabels> {
    let paragraphs = paragraphs(text);
    let following = |index: usize| paragraphs.get(index + 1).map_or("", |(_, next)| next);
    let mut best: Option<(f64, RecurringLabels)> = None;
    for form in [
        SpeakerLabelForm::Colon,
        SpeakerLabelForm::Line,
        SpeakerLabelForm::Bracket,
        SpeakerLabelForm::Number,
        SpeakerLabelForm::Time,
    ] {
        let read = paragraphs
            .iter()
            .enumerate()
            .filter_map(|(index, (_, paragraph))| {
                read_label(form, paragraph, following(index))
                    .map(|(name, length)| (name, &paragraph[..length]))
            })
            .collect::<Vec<_>>();
        let mut counts = HashMap::<&str, usize>::new();
        for (name, _) in &read {
            *counts.entry(name).or_default() += 1;
        }
        let turns = read
            .iter()
            .filter(|(name, _)| counts[name] >= 2)
            .copied()
            .collect::<Vec<_>>();
        let weight = if form == SpeakerLabelForm::Line {
            2.0
        } else {
            1.0
        };
        let share = turns.len() as f64 / paragraphs.len().max(1) as f64 * weight;
        if turns.len() < MINIMUM_TURNS || share < 0.2 {
            continue;
        }
        let changes = turns
            .windows(2)
            .filter(|pair| pair[0].0 != pair[1].0)
            .count();
        let kinds = turns.iter().map(|(name, _)| name).collect::<BTreeSet<_>>();
        let speakers = kinds.len() >= 2 && changes as f64 >= 0.3 * (turns.len() - 1) as f64;
        if best
            .as_ref()
            .is_none_or(|(most, kept)| (speakers, share) > (kept.speakers, *most))
        {
            best = Some((
                share,
                RecurringLabels {
                    form,
                    speakers,
                    labels: count_labels(form, &turns),
                },
            ));
        }
    }
    best.map(|(_, found)| found)
}

fn count_labels(form: SpeakerLabelForm, turns: &[(&str, &str)]) -> Vec<CountedSpeakerLabel> {
    let mut positions = HashMap::new();
    let mut labels = Vec::<CountedSpeakerLabel>::new();
    for (name, whole) in turns {
        let position = *positions.entry(*name).or_insert_with(|| {
            labels.push(CountedSpeakerLabel {
                label: SpeakerLabel {
                    form,
                    name: (*name).to_string(),
                },
                count: 0,
                tokens: 0,
            });
            labels.len() - 1
        });
        labels[position].count += 1;
        labels[position].tokens += words(whole);
    }
    labels.sort_by_key(|label| std::cmp::Reverse(label.count));
    labels
}

fn words(text: &str) -> usize {
    use super::tokenisation::{TokenizationConfig, tokenize};
    tokenize(text, 0, &TokenizationConfig::default())
        .iter()
        .filter(|token| token.counts_as_word())
        .count()
}

/// The labels of a text that a decision reaches, with their positions: start, end and which one.
fn positions(text: &str, chosen: &[SpeakerLabel], after: &str) -> Vec<(usize, usize, usize)> {
    if chosen.is_empty() {
        return Vec::new();
    }
    let mut automatic = HashMap::<SpeakerLabelForm, HashMap<&str, usize>>::new();
    let mut written = Vec::new();
    for (index, label) in chosen.iter().enumerate() {
        if label.form == SpeakerLabelForm::Written {
            written.push((label.name.as_str(), index));
        } else {
            automatic
                .entry(label.form)
                .or_default()
                .insert(label.name.as_str(), index);
        }
    }
    // The longest written label wins: "PT – 2" before "PT –".
    written.sort_by_key(|(name, _)| std::cmp::Reverse(name.len()));
    let paragraphs = paragraphs(text);
    let mut found = Vec::new();
    for (index, (start, paragraph)) in paragraphs.iter().enumerate() {
        let following = paragraphs.get(index + 1).map_or(after, |(_, next)| next);
        let by_hand = written.iter().find_map(|(name, chosen)| {
            let rest = paragraph.strip_prefix(name)?;
            (rest.is_empty() || rest.starts_with(char::is_whitespace))
                .then_some((name.len(), *chosen))
        });
        let label = by_hand.or_else(|| {
            automatic.iter().find_map(|(form, names)| {
                let (name, length) = read_label(*form, paragraph, following)?;
                names.get(name).map(|chosen| (length, *chosen))
            })
        });
        if let Some((length, chosen)) = label {
            found.push((*start, start + length, chosen));
        }
    }
    found
}

/// The paragraphs of a text: which of the given labels begins each one, that label as it is written,
/// and the rest of the paragraph.
pub fn label_paragraphs<'text>(
    text: &'text str,
    labels: &[SpeakerLabel],
) -> Vec<(Option<usize>, &'text str, &'text str)> {
    let mut found = positions(text, labels, "").into_iter().peekable();
    paragraphs(text)
        .into_iter()
        .map(
            |(start, paragraph)| match found.next_if(|(labelled, _, _)| *labelled == start) {
                Some((_, end, label)) => {
                    let (beginning, rest) = paragraph.split_at(end - start);
                    (Some(label), beginning, rest)
                }
                None => (None, "", paragraph),
            },
        )
        .collect()
}

/// Counts chosen labels in a text, in the order in which they were given.
pub fn count_chosen(text: &str, chosen: &[SpeakerLabel]) -> Vec<CountedSpeakerLabel> {
    let mut counted = chosen
        .iter()
        .map(|label| CountedSpeakerLabel {
            label: label.clone(),
            count: 0,
            tokens: 0,
        })
        .collect::<Vec<_>>();
    for (start, end, index) in positions(text, chosen, "") {
        counted[index].count += 1;
        counted[index].tokens += words(&text[start..end]);
    }
    counted
}

/// Puts the chosen labels of a text between marks. Returns the text and the number of labels.
pub fn mark_labels(text: &str, chosen: &[SpeakerLabel]) -> (String, usize) {
    mark_before(text, chosen, "")
}

fn mark_before(text: &str, chosen: &[SpeakerLabel], after: &str) -> (String, usize) {
    let found = positions(text, chosen, after)
        .into_iter()
        .map(|(start, end, _)| (start, end))
        .collect::<Vec<_>>();
    (mark_ranges(text, &found), found.len())
}

/// Marks the labels of a text that is kept page by page.
pub fn mark_pages(pages: &[String], chosen: &[SpeakerLabel]) -> Vec<String> {
    pages
        .iter()
        .enumerate()
        .map(|(index, page)| {
            let after = pages[index + 1..]
                .iter()
                .find_map(|page| paragraphs(page).first().map(|(_, first)| *first))
                .unwrap_or("");
            mark_before(page, chosen, after).0
        })
        .collect()
}

/// Puts ranges of a text between marks. The ranges are in order and apart from one another.
pub fn mark_ranges(text: &str, ranges: &[(usize, usize)]) -> String {
    let mut marked = String::with_capacity(text.len() + ranges.len() * 6);
    let mut done = 0;
    for &(start, end) in ranges {
        marked.push_str(&text[done..start]);
        marked.push(LABEL_START);
        marked.push_str(&text[start..end]);
        marked.push(LABEL_END);
        done = end;
    }
    marked.push_str(&text[done..]);
    marked
}

/// The text as a person reads it, without marks.
pub fn without_marks(text: &str) -> String {
    text.replace([LABEL_START, LABEL_END], "")
}

/// The written labels of the same form as one: digits stand for any digits, capitals for any
/// capitals and a capitalised word for any capitalised word. Signs and spaces stay as they are.
pub fn same_form(text: &str, written: &str) -> Vec<CountedSpeakerLabel> {
    static PIECES: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\d+|\p{L}+|\s+|[^\d\p{L}\s]+").expect("a fixed pattern"));
    let written = written.trim();
    if written.is_empty() {
        return Vec::new();
    }
    let form = PIECES
        .find_iter(written)
        .map(|piece| {
            let piece = piece.as_str();
            let mut letters = piece.chars();
            let first = letters.next().unwrap_or_default();
            let second = letters.next();
            if first.is_numeric() {
                r"\d+".to_string()
            } else if first.is_whitespace() {
                r"\s+".to_string()
            } else if !first.is_alphabetic() {
                regex::escape(piece)
            } else if first.is_uppercase() && second.is_some_and(char::is_lowercase) {
                r"\p{Lu}[\p{L}'’-]+".to_string()
            } else if piece.chars().all(char::is_uppercase) {
                r"\p{Lu}+".to_string()
            } else {
                r"\p{Ll}+".to_string()
            }
        })
        .collect::<String>();
    let Ok(pattern) = Regex::new(&format!(r"^(?:{form})(?:\s|$)")) else {
        return Vec::new();
    };
    let mut names = Vec::<SpeakerLabel>::new();
    let mut known = BTreeSet::new();
    for (_, paragraph) in paragraphs(text) {
        if let Some(found) = pattern.find(paragraph) {
            let name = found.as_str().trim_end();
            if known.insert(name.to_string()) {
                names.push(SpeakerLabel {
                    form: SpeakerLabelForm::Written,
                    name: name.to_string(),
                });
            }
        }
    }
    let mut counted = count_chosen(text, &names);
    counted.retain(|label| label.count > 0);
    counted.sort_by_key(|label| std::cmp::Reverse(label.count));
    counted
}

#[cfg(test)]
#[path = "speaker_labels_tests.rs"]
mod tests;
