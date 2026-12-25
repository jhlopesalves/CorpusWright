//! Parser for the single N-grams query field.
//!
//! Returns both the structured queries for matching and verbatim display segments whose
//! concatenation equals the input string, so the interface colours the field without parsing
//! it again.

use crate::text::tokenisation::type_key;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use unicode_normalization::UnicodeNormalization;

pub const MAX_NGRAMS_QUERIES: usize = 6;
pub const MAX_NGRAMS_GAP_WORDS: usize = 4;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NgramsSegmentRole {
    QueryText,
    Operator,
    Comma,
    Omitted,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsFieldSegment {
    pub text: String,
    pub role: NgramsSegmentRole,
    pub query_index: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsParsedField {
    pub segments: Vec<NgramsFieldSegment>,
    pub omitted_queries: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedTerm {
    pub pattern: String,
    pub is_lemma: bool,
    pub is_wildcard: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedSlot {
    Gap,
    Any,
    Terms(Vec<ParsedTerm>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedNgramsQuery {
    pub text: String,
    pub slots: Vec<ParsedSlot>,
    pub sentence_start: bool,
    pub sentence_end: bool,
    /// Accent-, case-, and space-folded `@` prefix filters.
    pub scope_filters: Vec<String>,
    pub uses_lemma: bool,
    pub invalid_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedNgramsInput {
    pub segments: Vec<NgramsFieldSegment>,
    pub queries: Vec<ParsedNgramsQuery>,
    pub omitted_queries: usize,
}

/// Normalises a subcorpus or corpus label (or `@` filter) for prefix matching:
/// removes accents, folds to lower case, and collapses non-alphanumeric runs to `-`.
pub fn scope_slug(input: &str) -> String {
    let mut out = String::new();
    let mut pending_dash = false;
    for ch in input.nfd() {
        if is_combining_mark(ch) {
            continue;
        }
        if ch.is_alphanumeric() {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            for lower in ch.to_lowercase() {
                out.push(lower);
            }
        } else {
            pending_dash = true;
        }
    }
    out
}

fn is_combining_mark(ch: char) -> bool {
    let code = ch as u32;
    (0x0300..=0x036F).contains(&code)
        || (0x1AB0..=0x1AFF).contains(&code)
        || (0x1DC0..=0x1DFF).contains(&code)
        || (0x20D0..=0x20FF).contains(&code)
        || (0xFE20..=0xFE2F).contains(&code)
}

/// Linear-time glob matcher supporting `*` for zero or more characters.
pub fn glob_matches(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0usize;

    while ti < t.len() {
        if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if let Some(sp) = star_pi {
            star_ti += 1;
            ti = star_ti;
            pi = sp + 1;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn push_segment(
    segments: &mut Vec<NgramsFieldSegment>,
    text: &str,
    role: NgramsSegmentRole,
    query_index: Option<u8>,
) {
    if text.is_empty() {
        return;
    }
    if let Some(last) = segments.last_mut()
        && last.role == role
        && last.query_index == query_index
    {
        last.text.push_str(text);
        return;
    }
    segments.push(NgramsFieldSegment {
        text: text.to_string(),
        role,
        query_index,
    });
}

fn push_highlighted_part(segments: &mut Vec<NgramsFieldSegment>, raw: &str, query_index: u8) {
    let bytes = raw.as_bytes();
    let mut index = 0usize;
    let mut chars = raw.char_indices().peekable();
    while let Some((start, ch)) = chars.next() {
        let _ = (bytes, &mut index);
        if raw[start..].starts_with("...") {
            push_segment(
                segments,
                "...",
                NgramsSegmentRole::Operator,
                Some(query_index),
            );
            chars.next();
            chars.next();
            continue;
        }
        let is_boundary_dot =
            ch == '.' && chars.peek().is_none_or(|(_, next)| next.is_whitespace());
        let is_standalone_dot = is_boundary_dot
            && (start == 0
                || raw[..start]
                    .chars()
                    .next_back()
                    .is_some_and(char::is_whitespace));
        if matches!(ch, '[' | ']' | '|' | '@' | '*' | '…') || is_standalone_dot {
            let mut buf = [0u8; 4];
            push_segment(
                segments,
                ch.encode_utf8(&mut buf),
                NgramsSegmentRole::Operator,
                Some(query_index),
            );
        } else {
            let mut buf = [0u8; 4];
            push_segment(
                segments,
                ch.encode_utf8(&mut buf),
                NgramsSegmentRole::QueryText,
                Some(query_index),
            );
        }
    }
}

/// Parses the whole query field into up to six queries plus exact display segments.
pub fn parse_ngrams_input(raw: &str) -> ParsedNgramsInput {
    let mut segments = Vec::new();
    let mut queries = Vec::new();
    let mut omitted_queries = 0usize;

    let mut chunk_start = 0usize;
    for (idx, ch) in raw.char_indices() {
        if ch == ',' {
            let part = &raw[chunk_start..idx];
            handle_part(part, &mut segments, &mut queries, &mut omitted_queries);
            let role = if omitted_queries > 0 {
                NgramsSegmentRole::Omitted
            } else {
                NgramsSegmentRole::Comma
            };
            push_segment(&mut segments, ",", role, None);
            chunk_start = idx + ch.len_utf8();
        }
    }
    let tail = &raw[chunk_start..];
    handle_part(tail, &mut segments, &mut queries, &mut omitted_queries);

    ParsedNgramsInput {
        segments,
        queries,
        omitted_queries,
    }
}

fn handle_part(
    part: &str,
    segments: &mut Vec<NgramsFieldSegment>,
    queries: &mut Vec<ParsedNgramsQuery>,
    omitted_queries: &mut usize,
) {
    let normalised = part.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalised.is_empty() {
        let role = if *omitted_queries > 0 {
            NgramsSegmentRole::Omitted
        } else {
            NgramsSegmentRole::QueryText
        };
        push_segment(segments, part, role, None);
        return;
    }
    if queries.len() >= MAX_NGRAMS_QUERIES {
        *omitted_queries += 1;
        push_segment(segments, part, NgramsSegmentRole::Omitted, None);
        return;
    }
    let query_index = queries.len() as u8;
    push_highlighted_part(segments, part, query_index);
    queries.push(parse_single_query(&normalised));
}

fn strip_term_punctuation(raw: &str) -> String {
    raw.trim_matches(|ch: char| !ch.is_alphanumeric() && ch != '*')
        .to_string()
}

/// Expands balanced `[...]` brackets so `[bring up]` becomes `[bring] [up]` and
/// `[make|do]` becomes `[make]|[do]`. Unclosed `[bring` loses the lone bracket and is read as
/// plain words.
fn expand_brackets(input: &str) -> String {
    let mut out = String::new();
    let mut chars = input.char_indices().peekable();
    while let Some((idx, ch)) = chars.next() {
        if ch == '[' {
            let rest = &input[idx + 1..];
            if let Some(close_rel) = rest.find(']') {
                let inside = rest[..close_rel].trim();
                for word in inside.split_whitespace() {
                    if !out.is_empty() && !out.ends_with(' ') && !out.ends_with('|') {
                        out.push(' ');
                    }
                    let alts: Vec<String> = word
                        .split('|')
                        .filter(|v| !v.is_empty())
                        .map(|v| format!("[{v}]"))
                        .collect();
                    out.push_str(&alts.join("|"));
                }
                for _ in 0..=close_rel {
                    chars.next();
                }
            } else {
                // Unclosed bracket: drop '[' and let the text follow as plain words.
                if !out.is_empty() && !out.ends_with(' ') {
                    out.push(' ');
                }
            }
        } else if ch == ']' {
            // Stray closing bracket: ignore.
        } else {
            out.push(ch);
        }
    }
    out
}

fn extract_scope_filters(input: &str) -> (String, Vec<String>) {
    let mut body = String::new();
    let mut filters = Vec::new();
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '@' {
            let mut label = String::new();
            while let Some(&next) = chars.peek() {
                if next.is_alphanumeric() || next == '-' {
                    label.push(next);
                    chars.next();
                } else {
                    break;
                }
            }
            let slug = scope_slug(&label);
            if !slug.is_empty() {
                filters.push(slug);
            }
            body.push(' ');
        } else {
            body.push(ch);
        }
    }
    (body, filters)
}

fn tokenise_query_parts(input: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut chars = input.char_indices().peekable();
    while let Some((idx, ch)) = chars.next() {
        if ch.is_whitespace() {
            if !current.is_empty() {
                parts.push(std::mem::take(&mut current));
            }
            continue;
        }
        if input[idx..].starts_with("...") {
            if !current.is_empty() {
                parts.push(std::mem::take(&mut current));
            }
            parts.push("...".to_string());
            chars.next();
            chars.next();
            continue;
        }
        if ch == '.' && chars.peek().is_none_or(|(_, next)| next.is_whitespace()) {
            if !current.is_empty() {
                parts.push(std::mem::take(&mut current));
            }
            parts.push(".".to_string());
            continue;
        }
        current.push(ch);
    }
    if !current.is_empty() {
        parts.push(current);
    }
    parts
}

fn parse_single_query(text: &str) -> ParsedNgramsQuery {
    let (without_scope, scope_filters) = extract_scope_filters(text);
    let expanded = expand_brackets(&without_scope).replace('…', "...");
    let parts = tokenise_query_parts(&expanded);

    let mut slots = Vec::new();
    let mut sentence_start = false;
    let mut sentence_end = false;
    let mut uses_lemma = false;

    for part in &parts {
        if part == "..." {
            if !slots.is_empty() && !matches!(slots.last(), Some(ParsedSlot::Gap)) {
                slots.push(ParsedSlot::Gap);
            }
            continue;
        }
        if part == "." {
            if slots.is_empty() {
                sentence_start = true;
            } else {
                sentence_end = true;
            }
            continue;
        }
        if part == "*" {
            slots.push(ParsedSlot::Any);
            continue;
        }
        let mut terms = Vec::new();
        for raw_alt in part.split('|') {
            if raw_alt.is_empty() {
                continue;
            }
            let is_lemma = raw_alt.starts_with('[') && raw_alt.ends_with(']') && raw_alt.len() > 2;
            let inner = if is_lemma {
                &raw_alt[1..raw_alt.len() - 1]
            } else {
                raw_alt
            };
            let cleaned = strip_term_punctuation(&type_key(inner, true));
            if cleaned.is_empty() {
                continue;
            }
            let is_wildcard = cleaned.contains('*');
            let is_effective_lemma = is_lemma && !is_wildcard;
            if is_effective_lemma {
                uses_lemma = true;
            }
            terms.push(ParsedTerm {
                pattern: cleaned,
                is_lemma: is_effective_lemma,
                is_wildcard,
            });
        }
        if !terms.is_empty() {
            slots.push(ParsedSlot::Terms(terms));
        }
    }

    // Trailing `...` has no following slot, so ignore it.
    while matches!(slots.last(), Some(ParsedSlot::Gap)) {
        slots.pop();
    }

    let has_word = slots
        .iter()
        .any(|slot| matches!(slot, ParsedSlot::Terms(_)));
    let invalid_reason = (!has_word).then(|| "A query needs at least one word.".to_string());

    ParsedNgramsQuery {
        text: text.to_string(),
        slots,
        sentence_start,
        sentence_end,
        scope_filters,
        uses_lemma,
        invalid_reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segments_reconstruct_input_verbatim() {
        let raw = " [bring] about,  look * to , make|do a mistake , a, b, c, d ";
        let parsed = parse_ngrams_input(raw);
        let joined: String = parsed.segments.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(joined, raw);
        assert_eq!(parsed.queries.len(), 6);
        assert_eq!(parsed.omitted_queries, 1);
    }

    #[test]
    fn unclosed_bracket_falls_back_to_plain_word() {
        let parsed = parse_ngrams_input("[bring up");
        assert_eq!(parsed.queries.len(), 1);
        let q = &parsed.queries[0];
        assert!(!q.uses_lemma);
        assert!(q.invalid_reason.is_none());
        assert_eq!(q.slots.len(), 2);
    }

    #[test]
    fn scope_slug_strips_accents_case_and_spaces() {
        assert_eq!(scope_slug("Non-Fiction Books"), "non-fiction-books");
        assert_eq!(scope_slug("Ficção Científica"), "ficcao-cientifica");
        assert_eq!(scope_slug("  Época  "), "epoca");
    }

    #[test]
    fn glob_matches_zero_or_more_chars() {
        assert!(glob_matches("*ing", "ing"));
        assert!(glob_matches("*ing", "seeing"));
        assert!(!glob_matches("*ing", "seen"));
        assert!(glob_matches("un*", "un"));
        assert!(glob_matches("un*", "undo"));
        assert!(glob_matches("*ship*", "relationship"));
        assert!(glob_matches("*a*b*", "ab"));
        assert!(!glob_matches("*a*b*", "ba"));
    }

    #[test]
    fn ellipsis_at_ends_is_ignored_and_wildcard_only_is_invalid() {
        let q = &parse_ngrams_input("... [pick] ... up …").queries[0];
        assert_eq!(q.slots.len(), 3);
        assert!(matches!(q.slots[0], ParsedSlot::Terms(_)));
        assert!(matches!(q.slots[1], ParsedSlot::Gap));
        assert!(matches!(q.slots[2], ParsedSlot::Terms(_)));

        let invalid = &parse_ngrams_input("* *").queries[0];
        assert_eq!(
            invalid.invalid_reason.as_deref(),
            Some("A query needs at least one word.")
        );
    }
}
