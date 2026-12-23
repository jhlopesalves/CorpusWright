//! What a repeated passage or line probably is. Every answer comes with the reason for it, so that it can be checked by eye.
use super::{PassagePlace, PassagePosition};
use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Heuristic classification of repeated text. It is advisory and never excludes text automatically.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PassageKind {
    Separator,
    PageNumber,
    Notice,
    WebBoilerplate,
    RunningHeaderFooter,
    ListItemField,
    Heading,
    Unclassified,
    DateNumeral,
    SentenceFragment,
    SpeakerLabel,
}

/// Criterion responsible for a heuristic classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PassageReason {
    NoAlphanumericCharacters,
    PageLabel,
    IncreasingNumeralsAtRegularIntervals,
    LegalVocabulary,
    UrlOrWebInterfaceVocabulary,
    BibliographicFormula,
    PostalTelephoneOrEmailAddress,
    PageLabelWithinALongerLine,
    RecurrenceAtRegularIntervalsThroughoutTheText,
    LabelAndValueSeparatedByAColon,
    NumberedDivision,
    NoCriterionMet,
    DateExpression,
    SentenceInterruptedByALineBreak,
    PredominantlyNumeric,
    RecurrentTitleOrFormOfAddress,
    RecurrentLabelInCapitalsBeforeRunningText,
    AdjacentToOtherShortLines,
    ShortUnpunctuatedLineBeforeRunningText,
    TextInitialLineInCapitals,
    ShortLineInCapitals,
    LineInCapitalsBeforeRunningText,
    PageEdgeRecurrence,
    NumeralsAtPageEdges,
}

use std::sync::LazyLock;

pub struct Item<'a> {
    pub lines: Vec<&'a str>,
    pub passage: bool,
    pub occurrences: usize,
    pub texts: usize,
    pub place: PassagePosition,
    /** Text, line and the line's own words, in reading order. */
    pub places: Vec<(usize, usize, &'a str)>,
    /** Lines in each text. */
    pub lengths: &'a [usize],
    pub around: Around,
    pub page_edge_share: f64,
}
/// Shares of the occurrences, from what stands before and after each: in the middle of a broken sentence, among other short lines, with running text after it.
#[derive(Default, Clone, Copy)]
pub struct Around {
    pub broken: f64,
    pub listed: f64,
    pub followed: f64,
}

macro_rules! pattern {
    ($name:ident, $text:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($text).unwrap());
    };
}
pattern!(
    PAGE_WORD,
    r"(?i)^[\s\-–—_|\[]*(?:page|pages|pag|pág|página|p|pg|folha|fls?)\b\.?\s*(?:n\.?º?\s*)?\d{1,4}(?:\s*(?:/|of|de|sur)\s*\d{1,4})?[\s\-–—_|\]]*$"
);
pattern!(
    PAGE_AND_WORDS,
    r"(?i)^(?:page|página|pág\.)\s+\d{1,4}\s+\S|\S\s+(?:page|página|pág\.)\s+\d{1,4}$"
);
pattern!(BARE_NUMBER, r"^[\W_]*\d{1,4}[\W_]*$");
pattern!(
    MONTH,
    r"(?i)\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|fev|abr|mai|ago|set|out|dez|janvier|février|mars|avril|juin|juillet|août|septembre|octobre|novembre|décembre)\b"
);
pattern!(
    DATE,
    r"\b\d{1,2}\s*[/.\-]\s*\d{1,2}\s*[/.\-]\s*\d{2,4}\b|\b(?:1[5-9]|20)\d{2}\b"
);
pattern!(
    LEGAL,
    r"(?i)©|\(c\)\s*(?:19|20)\d\d|copyright|all rights reserved|rights reserved|(?:todos os )?direitos reservados|\blicen[cs]ed (?:under|by|to)\b|\b(?:this|under (?:the|a)|open|public|full|gutenberg|commons|mit)\W+licen[cs]e\b|\bsob (?:a |uma )?licença\b|\blicença (?:creative|aberta|de uso)|creative commons|\bdisclaimer\b|terms (?:of use|and conditions)|termos de uso|\btrademark\b|(?:may|must) not be (?:reproduced|copied)|proibida a reprodução|não substitui o publicado"
);
pattern!(
    SOURCE,
    r"(?i)\bisbn\b|\bissn\b|\bdoi:|project gutenberg|proofread(?:ers|ing)|\bproduced by\b|transcriber.s note|texto[- ]fonte|^\s*(?:fonte|source|publisher|editora|published by|publicado (?:originalmente )?(?:em|por|no|na)|reprinted from|first published|originally published|available (?:at|from)|disponível em)\b|\bnihil obstat\b"
);
pattern!(
    IMPRINT,
    r"^\p{Lu}[\p{L}. ]+:\s*\p{Lu}[\p{L}.&\- ]+,.*\b(?:1[5-9]|20)\d\d\b\W*$|^\p{Lu}[\p{L}. ]+,\s*\p{Lu}[\p{L}. ]+,\s*(?:1[89]|20)\d\d\W*$"
);
pattern!(
    CONTACT,
    r"(?i)\b(?:e-?mail|telephone|telefone|tel\.?|fax|po box|caixa postal|postcode|cep)\b.*[\d@]|^\S+@\S+\.\S+$|^\+?[\d ()\-]{9,}$"
);
pattern!(YEARS, r"^\W*(?:(?:1[5-9]|20)\d\d\W*)+$");
pattern!(
    FIELD,
    r"^(?:\p{Lu}[\p{Lu}./()\- ]{1,30}|\p{Lu}[\p{L}.]+(?: [\p{L}.]+)?)\s?:(?:\s*\S+){0,10}$"
);
pattern!(
    WEB,
    r"(?i)>>|^\W*(?:https?://|www\.)\S+|»\s*$|\b(?:read more|leia mais|saiba mais|leia também|veja também|share this|compartilhe|print this|imprimir|skip to|click here|clique aqui|back to top|voltar ao topo|previous version|next page|previous page|related (?:links|content|articles)|follow us|siga-nos|newsletter|subscribe|assine|cookies|web resources|site map|mapa do site|sign up|log in|assistive technology|accessible format|download)\b|\b(?:pdf|csv|docx?|xlsx?|html|odt|ods)\b,\s*[\d.,]+\s*[km]b"
);
pattern!(
    NUMBERED_HEADING,
    r"(?i)^[\W_]*(?:chapter|capítulo|capitulo|chapitre|cena|scene|act|ato|acto|part|parte|book|livro|section|seção|secção|volume|vol|tomo|appendix|apêndice|anexo|annex|table|tabela|figure|figura|experiment|study|estudo|stage|step|item|canto|letter|carta|article|artigo|art|lesson|unit|n)\b[.º°]*\s*(?:[ivxlcdm]+|\d+|[a-h]|primeir[oa]|segund[oa]|terceir[oa]|únic[oa]|one|two|three|four|five|six|first|second|third|the \w+)\b[\W_]*$"
);
pattern!(ROMAN, r"^[\W_]*[IVXLCDM]{1,8}[\W_]*$");
pattern!(
    TURN,
    r"(?i)^\s*(?:o sr\.?|a sra\.?|mr\.?|mrs\.?|ms\.?|dr\.?|the (?:speaker|chairman|president|chair))\s*(?:presidente|speaker|chairman|president|\p{Lu}[\p{L}.\-]+(?:\s+\p{Lu}[\p{L}.\-]+){0,3})\s*(?:\([^)]*\))?\s*(?:[-–—:.]\s*)*$"
);

fn count(line: &str) -> usize {
    line.split_whitespace()
        .filter(|word| word.chars().any(char::is_alphanumeric))
        .count()
}
fn number(line: &str) -> Option<u64> {
    let digits: String = line
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().ok()
}

/// The line comes back at least five times from one end of a text to the other, about as far apart as pages are. A refrain stays inside its poem.
fn regular(item: &Item) -> bool {
    let (mut inside, mut start) = (0, 0);
    while start < item.places.len() {
        let end = start
            + item.places[start..]
                .iter()
                .take_while(|place| place.0 == item.places[start].0)
                .count();
        if end - start >= 5 {
            let gaps: Vec<f64> = item.places[start..end]
                .windows(2)
                .map(|pair| (pair[1].1 - pair[0].1) as f64)
                .collect();
            let mean = gaps.iter().sum::<f64>() / gaps.len() as f64;
            let spread = (gaps.iter().map(|gap| (gap - mean).powi(2)).sum::<f64>()
                / gaps.len() as f64)
                .sqrt();
            let across = (item.places[end - 1].1 - item.places[start].1) as f64
                / item.lengths[item.places[start].0].max(1) as f64;
            if (20.0..=120.0).contains(&mean) && spread / mean < 0.5 && across >= 0.6 {
                inside += end - start;
            }
        }
        start = end;
    }
    inside * 2 >= item.places.len()
}
/// Numbers that grow from one occurrence to the next, as page numbers do.
fn growing(item: &Item) -> bool {
    let (mut steps, mut up) = (0, 0);
    for pair in item.places.windows(2).filter(|pair| pair[0].0 == pair[1].0) {
        if let (Some(a), Some(b)) = (number(pair[0].2), number(pair[1].2)) {
            steps += 1;
            up += usize::from(b > a);
        }
    }
    steps >= 3 && up * 10 >= steps * 9
}
pub fn heading(line: &str) -> bool {
    let line = line.trim();
    let first = line.chars().find(|c| c.is_alphanumeric());
    count(line) <= 9
        && !line.ends_with(['.', '!', '?', ';', ',', '…', '-', '–', '—', '"', '”'])
        && !line.starts_with(['-', '–', '—', '"', '“', '«', '(', '\'', '‘', '…'])
        && first.is_some_and(|c| c.is_uppercase() || c.is_ascii_digit())
}

/// The shape of an item in a list: a short line, even when it ends in an ellipsis.
pub fn listlike(line: &str) -> bool {
    heading(line.trim_end().trim_end_matches("...").trim_end())
}

pub fn classify(item: &Item) -> (PassageKind, PassageReason) {
    let edge = item.place != PassagePosition::Inside;
    let line = item.lines[0].trim();
    let around = item.around;
    let share = |found: &dyn Fn(&str) -> bool| {
        let k = item.lines.iter().filter(|line| found(line)).count();
        if item.passage && !edge {
            k * 4 >= item.lines.len()
        } else {
            k > 0
        }
    };
    let letters = line.chars().filter(|c| c.is_alphabetic()).count();
    let digits = line.chars().filter(char::is_ascii_digit).count();
    let words = count(line);
    let short = item.lines.iter().map(|line| count(line)).sum::<usize>() <= 40 * item.lines.len();
    if !item.passage {
        if letters + digits == 0 {
            return (
                PassageKind::Separator,
                PassageReason::NoAlphanumericCharacters,
            );
        }
        if PAGE_WORD.is_match(line) {
            return (PassageKind::PageNumber, PassageReason::PageLabel);
        }
        if BARE_NUMBER.is_match(line) && item.page_edge_share >= 0.8 {
            return (PassageKind::PageNumber, PassageReason::NumeralsAtPageEdges);
        }
        if BARE_NUMBER.is_match(line) && growing(item) && regular(item) {
            return (
                PassageKind::PageNumber,
                PassageReason::IncreasingNumeralsAtRegularIntervals,
            );
        }
    }
    // Words about rights are telling wherever they stand; the other signs count inside a passage only when they fill a good part of it.
    if item.lines.iter().any(|line| LEGAL.is_match(line)) && short {
        return (PassageKind::Notice, PassageReason::LegalVocabulary);
    }
    if share(&|line| WEB.is_match(line)) && short {
        return (
            PassageKind::WebBoilerplate,
            PassageReason::UrlOrWebInterfaceVocabulary,
        );
    }
    if share(&|line| SOURCE.is_match(line) || IMPRINT.is_match(line)) && short {
        return (PassageKind::Notice, PassageReason::BibliographicFormula);
    }
    if share(&|line| CONTACT.is_match(line) && !YEARS.is_match(line)) && short {
        return (
            PassageKind::Notice,
            PassageReason::PostalTelephoneOrEmailAddress,
        );
    }
    if !item.passage && words <= 12 && PAGE_AND_WORDS.is_match(line) {
        return (
            PassageKind::RunningHeaderFooter,
            PassageReason::PageLabelWithinALongerLine,
        );
    }
    if item.page_edge_share >= 0.8 {
        return (
            PassageKind::RunningHeaderFooter,
            PassageReason::PageEdgeRecurrence,
        );
    }
    if regular(item) {
        return (
            PassageKind::RunningHeaderFooter,
            PassageReason::RecurrenceAtRegularIntervalsThroughoutTheText,
        );
    }
    if item.passage {
        if item
            .lines
            .iter()
            .all(|line| FIELD.is_match(line) || (heading(line) && count(line) <= 6))
            && item.lines.iter().any(|line| FIELD.is_match(line))
        {
            return (
                PassageKind::ListItemField,
                PassageReason::LabelAndValueSeparatedByAColon,
            );
        }
        if item
            .lines
            .iter()
            .all(|line| NUMBERED_HEADING.is_match(line) || ROMAN.is_match(line))
        {
            return (PassageKind::Heading, PassageReason::NumberedDivision);
        }
        return (PassageKind::Unclassified, PassageReason::NoCriterionMet);
    }
    if NUMBERED_HEADING.is_match(line) || (ROMAN.is_match(line) && around.broken < 0.5) {
        return (PassageKind::Heading, PassageReason::NumberedDivision);
    }
    if words <= 8
        && ((MONTH.is_match(line) && digits > 0 && letters <= 24)
            || DATE.is_match(line) && letters <= 12)
    {
        return (PassageKind::DateNumeral, PassageReason::DateExpression);
    }
    if around.broken >= 0.5 {
        return (
            PassageKind::SentenceFragment,
            PassageReason::SentenceInterruptedByALineBreak,
        );
    }
    if digits >= letters {
        return (
            PassageKind::DateNumeral,
            PassageReason::PredominantlyNumeric,
        );
    }
    if FIELD.is_match(line) {
        return (
            PassageKind::ListItemField,
            PassageReason::LabelAndValueSeparatedByAColon,
        );
    }
    let often = item.occurrences as f64 / item.texts as f64;
    let ends = line.ends_with(['.', '!', '?', ';', ',', '…', '-']);
    let capitals = letters > 1
        && line
            .chars()
            .filter(|c| c.is_alphabetic())
            .all(char::is_uppercase);
    if TURN.is_match(line) && often >= 2.0 && digits == 0 && around.followed >= 0.6 {
        return (
            PassageKind::SpeakerLabel,
            PassageReason::RecurrentTitleOrFormOfAddress,
        );
    }
    if words <= 4 && often >= 5.0 && !ends && digits == 0 && capitals && around.followed >= 0.6 {
        return (
            PassageKind::SpeakerLabel,
            PassageReason::RecurrentLabelInCapitalsBeforeRunningText,
        );
    }
    if around.listed >= 0.6 && words <= 9 && (!ends || line.ends_with("...")) {
        return (
            PassageKind::ListItemField,
            PassageReason::AdjacentToOtherShortLines,
        );
    }
    if capitals
        && letters > 3
        && often < 5.0
        && (words <= 6 || (item.place == PassagePosition::Start && words <= 30))
    {
        return (
            PassageKind::Heading,
            if words <= 6 {
                PassageReason::ShortLineInCapitals
            } else {
                PassageReason::TextInitialLineInCapitals
            },
        );
    }
    if heading(line) && !line.ends_with(':') && often <= 2.5 && around.followed >= 0.6 {
        return (
            PassageKind::Heading,
            PassageReason::ShortUnpunctuatedLineBeforeRunningText,
        );
    }
    (PassageKind::Unclassified, PassageReason::NoCriterionMet)
}

/// Layout evidence used to distinguish a recurring line from a sentence fragment.
pub(super) struct TextLayout {
    folded: Vec<bool>,
    spaced: Vec<bool>,
}
impl TextLayout {
    pub(super) fn new(split: &[Vec<&str>]) -> Self {
        // A text with lines broken by the width of the page: most are nearly as long as the longest ones, and those are not very long.
        let folded: Vec<bool> = split
            .iter()
            .map(|text| {
                let mut sizes: Vec<usize> = text
                    .iter()
                    .map(|line| line.chars().count())
                    .filter(|&size| size > 0)
                    .collect();
                sizes.sort_unstable();
                let Some(&wide) = sizes.get(sizes.len() * 9 / 10) else {
                    return false;
                };
                (35..=110).contains(&wide)
                    && sizes.iter().filter(|&&size| size * 10 >= wide * 6).count() * 2
                        >= sizes.len()
            })
            .collect();
        // In a double-spaced text a blank line separates nothing.
        let spaced: Vec<bool> = split
            .iter()
            .map(|text| {
                let full = text.iter().filter(|line| !line.is_empty()).count();
                text.windows(2)
                    .filter(|pair| !pair[0].is_empty() && pair[1].is_empty())
                    .count()
                    * 10
                    >= full * 9
            })
            .collect();
        Self { folded, spaced }
    }
    pub(super) fn around(&self, split: &[Vec<&str>], places: &[PassagePlace]) -> Around {
        let step = places.len().div_ceil(24).max(1);
        let (mut total, mut broken, mut listed, mut followed) = (0.0, 0.0, 0.0, 0.0);
        for place in places.iter().step_by(step) {
            let text = &split[place.text];
            let line = text[place.start];
            total += 1.0;
            let before = text[..place.start]
                .iter()
                .rposition(|line| !line.is_empty());
            let after = text[place.end + 1..]
                .iter()
                .position(|line| !line.is_empty())
                .map(|at| at + place.end + 1);
            let small = |line: &str| {
                line.chars()
                    .find(|c| c.is_alphabetic())
                    .is_some_and(char::is_lowercase)
            };
            let (prior, next) = (
                before.map_or("", |at| text[at]),
                after.map_or("", |at| text[at]),
            );
            let from_prior = before
                .is_some_and(|at| self.spaced[place.text] || at + 1 == place.start)
                && !prior.ends_with(['.', '!', '?', ':', ';', '"', '”', '»', '…'])
                && (prior.chars().count() >= 40 || small(line));
            let to_next = after.is_some_and(|at| self.spaced[place.text] || at == place.end + 1)
                && small(next)
                && !line.ends_with(['.', '!', '?', ':', ';']);
            if self.folded[place.text] && (from_prior || to_next) {
                broken += 1.0;
            }
            if listlike(prior) && listlike(next) {
                listed += 1.0;
            }
            if next.chars().count() >= 50
                || (!next.is_empty() && next.ends_with(['.', '!', '?', '…', ':', ';', ',', '-']))
            {
                followed += 1.0;
            }
        }
        Around {
            broken: broken / total,
            listed: listed / total,
            followed: followed / total,
        }
    }
}
