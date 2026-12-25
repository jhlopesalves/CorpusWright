//! Compact form-to-lemma lookup shared by full annotations and Playground lemma lists.
//!
//! Because annotations are stored as counts per text rather than per token, each folded word form
//! maps to its single most frequent lemma across the whole corpus. Only entries where the lemma
//! differs from the form are stored.

use crate::analysis::AnalysisCorpus;
use crate::analysis::annotation_build::AnnotationLayer;
use crate::text::tokenisation::type_key;
use std::collections::{BTreeMap, HashMap};

/// Deterministic mapping from folded word form to its most frequent folded lemma.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NgramsLemmaMap {
    /// Only pairs where `form != lemma` are present.
    entries: BTreeMap<String, String>,
}

impl NgramsLemmaMap {
    pub fn from_pairs(entries: BTreeMap<String, String>) -> Self {
        let filtered = entries
            .into_iter()
            .filter(|(form, lemma)| !form.is_empty() && !lemma.is_empty() && form != lemma)
            .collect();
        Self { entries: filtered }
    }

    /// Derives the most-frequent-lemma table from an attached `AnalysisCorpus` annotation.
    pub fn from_analysis_corpus(corpus: &AnalysisCorpus) -> Option<Self> {
        if !corpus.overview().annotation_available {
            return None;
        }
        let mut counts: HashMap<(String, String), u64> = HashMap::new();
        for document in &corpus.documents {
            for annotated in &document.annotated_term_counts {
                let Some(surface_term) =
                    corpus.surface_terms.get(annotated.surface_term_id as usize)
                else {
                    continue;
                };
                let Some(lemma) = corpus.lemma_table.lookup(annotated.lemma_id) else {
                    continue;
                };
                let form_key = type_key(&surface_term.token, true);
                let lemma_key = type_key(lemma, true);
                if form_key.is_empty() || lemma_key.is_empty() {
                    continue;
                }
                *counts.entry((form_key, lemma_key)).or_insert(0) += annotated.count;
            }
        }
        Some(Self::select_most_frequent(counts))
    }

    /// Derives the most-frequent-lemma table from a standalone `AnnotationLayer` and its surface
    /// token list (used by `corpuswright-xtask` when building compact Playground lemma lists).
    pub fn from_annotation_layer(layer: &AnnotationLayer, surface_tokens: &[String]) -> Self {
        let mut counts: HashMap<(String, String), u64> = HashMap::new();
        for document in &layer.documents {
            for annotated in &document.term_counts {
                let Some(surface) = surface_tokens.get(annotated.surface_term_id as usize) else {
                    continue;
                };
                let Some(lemma) = layer.lemma_table.lookup(annotated.lemma_id) else {
                    continue;
                };
                let form_key = type_key(surface, true);
                let lemma_key = type_key(lemma, true);
                if form_key.is_empty() || lemma_key.is_empty() {
                    continue;
                }
                *counts.entry((form_key, lemma_key)).or_insert(0) += annotated.count;
            }
        }
        Self::select_most_frequent(counts)
    }

    /// Picks the highest-count lemma per form. Ties prefer `lemma == form`, then ascending
    /// lexicographical order so the result never depends on HashMap iteration order.
    fn select_most_frequent(counts: HashMap<(String, String), u64>) -> Self {
        let mut best: BTreeMap<String, (String, u64)> = BTreeMap::new();
        for ((form, lemma), count) in counts {
            match best.get_mut(&form) {
                None => {
                    best.insert(form, (lemma, count));
                }
                Some((current_lemma, current_count)) => {
                    let is_better = count > *current_count
                        || (count == *current_count
                            && ((lemma == form && *current_lemma != form)
                                || (lemma != form
                                    && *current_lemma != form
                                    && lemma < *current_lemma)));
                    if is_better {
                        *current_lemma = lemma;
                        *current_count = count;
                    }
                }
            }
        }
        let entries = best
            .into_iter()
            .filter_map(|(form, (lemma, _))| (form != lemma).then_some((form, lemma)))
            .collect();
        Self { entries }
    }

    /// Parses a tab-separated `form\tlemma` list produced by `to_tsv`.
    pub fn from_tsv(raw: &str) -> Result<Self, String> {
        let mut entries = BTreeMap::new();
        for (line_number, line) in raw.lines().enumerate() {
            let trimmed = line.trim_end_matches('\r');
            if trimmed.is_empty() {
                continue;
            }
            let Some((form, lemma)) = trimmed.split_once('\t') else {
                return Err(format!(
                    "Invalid lemma list entry on line {}: expected form and lemma separated by a tab.",
                    line_number + 1
                ));
            };
            if lemma.contains('\t') {
                return Err(format!(
                    "Invalid lemma list entry on line {}: unexpected extra column.",
                    line_number + 1
                ));
            }
            let form_key = type_key(form, true);
            let lemma_key = type_key(lemma, true);
            if !form_key.is_empty() && !lemma_key.is_empty() && form_key != lemma_key {
                entries.insert(form_key, lemma_key);
            }
        }
        Ok(Self { entries })
    }

    /// Formats the map as sorted `form\tlemma\n` lines with UTF-8 LF endings.
    pub fn to_tsv(&self) -> String {
        let mut out = String::new();
        for (form, lemma) in &self.entries {
            out.push_str(form);
            out.push('\t');
            out.push_str(lemma);
            out.push('\n');
        }
        out
    }

    #[inline]
    pub fn lemma_of<'a>(&'a self, folded_form: &'a str) -> &'a str {
        self.entries
            .get(folded_form)
            .map(String::as_str)
            .unwrap_or(folded_form)
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// Precomputed lemma-family lookup bound to one `InMemoryIndexStore`'s normalised vocabulary.
#[derive(Debug, Default)]
pub struct LemmaFamilyIndex {
    family: HashMap<String, Vec<u32>>,
    lemma_of_symbol: Vec<String>,
}

impl LemmaFamilyIndex {
    pub fn build(normalised_symbols: &[String], lemmas: &NgramsLemmaMap) -> Self {
        let mut family: HashMap<String, Vec<u32>> = HashMap::new();
        let mut lemma_of_symbol = Vec::with_capacity(normalised_symbols.len());
        for (id, symbol) in normalised_symbols.iter().enumerate() {
            let lemma = lemmas.lemma_of(symbol);
            lemma_of_symbol.push(lemma.to_string());
            family.entry(lemma.to_string()).or_default().push(id as u32);
        }
        Self {
            family,
            lemma_of_symbol,
        }
    }

    /// Resolves `[word]` to every normalised symbol ID in its lemma family.
    ///
    /// If `word` names an existing lemma family, that family is returned; otherwise `word`'s own
    /// lemma is looked up so `[brought]` resolves to the family of `bring`.
    pub fn family_ids(&self, folded_word: &str, lemmas: &NgramsLemmaMap) -> &[u32] {
        let key = if self.family.contains_key(folded_word) {
            folded_word
        } else {
            lemmas.lemma_of(folded_word)
        };
        self.family.get(key).map(Vec::as_slice).unwrap_or(&[])
    }

    #[inline]
    pub fn lemma_for_symbol_id(&self, symbol_id: u32) -> Option<&str> {
        self.lemma_of_symbol
            .get(symbol_id as usize)
            .map(String::as_str)
    }
}
