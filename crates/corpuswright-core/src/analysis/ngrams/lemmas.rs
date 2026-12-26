//! Compact form-to-lemma lookup shared by full annotations and Playground lemma lists.
//!
//! Because annotations are stored as counts per text rather than per token, each folded word form
//! maps to its single most frequent lemma across the whole corpus. A contraction maps to one lemma
//! for each of its parts, so that `[be]` finds *it's* and `[homme]` finds *l'homme*. Only entries
//! that say more than the form itself are stored.

use crate::analysis::AnalysisCorpus;
use crate::analysis::annotation_build::{AnnotatedTermCount, AnnotationLayer};
use crate::annotation::LemmaTable;
use crate::text::tokenisation::type_key;
use std::collections::{BTreeMap, HashMap};

/// Occurrences of each lemma for each part of a folded form.
type LemmaCounts = BTreeMap<String, BTreeMap<u8, HashMap<String, u64>>>;

/// Deterministic mapping from folded word form to its most frequent folded lemmas.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NgramsLemmaMap {
    /// The lemmas follow the parts of the form. A form that is its own lemma is absent.
    entries: BTreeMap<String, Vec<String>>,
}

impl NgramsLemmaMap {
    pub fn from_pairs(entries: BTreeMap<String, String>) -> Self {
        let entries = entries
            .into_iter()
            .filter(|(form, lemma)| !form.is_empty() && !lemma.is_empty() && form != lemma)
            .map(|(form, lemma)| (form, vec![lemma]))
            .collect();
        Self { entries }
    }

    /// Derives the most-frequent-lemma table from an attached `AnalysisCorpus` annotation.
    pub fn from_analysis_corpus(corpus: &AnalysisCorpus) -> Option<Self> {
        if !corpus.overview().annotation_available {
            return None;
        }
        let mut counts = LemmaCounts::new();
        for document in &corpus.documents {
            for annotated in &document.annotated_term_counts {
                let surface = corpus
                    .surface_terms
                    .get(annotated.surface_term_id as usize)
                    .map(|term| term.token.as_str());
                add_lemma(&mut counts, surface, &corpus.lemma_table, annotated);
            }
        }
        Some(Self::select_most_frequent(counts))
    }

    /// Derives the most-frequent-lemma table from a standalone `AnnotationLayer` and its surface
    /// token list (used by `corpuswright-xtask` when building compact Playground lemma lists).
    pub fn from_annotation_layer(layer: &AnnotationLayer, surface_tokens: &[String]) -> Self {
        let mut counts = LemmaCounts::new();
        for document in &layer.documents {
            for annotated in &document.term_counts {
                let surface = surface_tokens
                    .get(annotated.surface_term_id as usize)
                    .map(String::as_str);
                add_lemma(&mut counts, surface, &layer.lemma_table, annotated);
            }
        }
        Self::select_most_frequent(counts)
    }

    /// Picks the highest-count lemma for each part of a form. A form that is a contraction only at
    /// times, such as *nos*, has the parts that it has in most of its occurrences. Ties prefer
    /// `lemma == form`, then ascending lexicographical order, so the result never depends on
    /// HashMap iteration order.
    fn select_most_frequent(counts: LemmaCounts) -> Self {
        let mut entries = BTreeMap::new();
        for (form, parts) in counts {
            let occurrences = parts
                .get(&0)
                .map_or(0, |lemmas| lemmas.values().sum::<u64>());
            let lemmas = parts
                .into_values()
                .filter(|lemmas| lemmas.values().sum::<u64>() * 2 > occurrences)
                .filter_map(|lemmas| {
                    lemmas
                        .into_iter()
                        .max_by(|(left, left_count), (right, right_count)| {
                            left_count
                                .cmp(right_count)
                                .then_with(|| (*left == form).cmp(&(*right == form)))
                                .then_with(|| right.cmp(left))
                        })
                        .map(|(lemma, _)| lemma)
                })
                .collect::<Vec<_>>();
            if lemmas != [form.as_str()] && !lemmas.is_empty() {
                entries.insert(form, lemmas);
            }
        }
        Self { entries }
    }

    /// Parses a tab-separated `form\tlemma` list produced by `to_tsv`. The lines of a contraction
    /// follow one another, one for each part.
    pub fn from_tsv(raw: &str) -> Result<Self, String> {
        let mut entries = BTreeMap::<String, Vec<String>>::new();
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
                entries.entry(form_key).or_default().push(lemma_key);
            }
        }
        Ok(Self { entries })
    }

    /// Formats the map as sorted `form\tlemma\n` lines with UTF-8 LF endings.
    pub fn to_tsv(&self) -> String {
        let mut out = String::new();
        for (form, lemmas) in &self.entries {
            for lemma in lemmas {
                out.push_str(form);
                out.push('\t');
                out.push_str(lemma);
                out.push('\n');
            }
        }
        out
    }

    /// The lemmas of a form, one for each part. A form outside the map is its own lemma.
    pub fn lemmas_of<'a>(&'a self, folded_form: &'a str) -> impl Iterator<Item = &'a str> {
        let lemmas = self.entries.get(folded_form);
        lemmas
            .into_iter()
            .flatten()
            .map(String::as_str)
            .chain(lemmas.is_none().then_some(folded_form))
    }

    /// The lemma of a form, or of the first part of a contraction.
    #[inline]
    pub fn lemma_of<'a>(&'a self, folded_form: &'a str) -> &'a str {
        self.lemmas_of(folded_form).next().unwrap_or(folded_form)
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

fn add_lemma(
    counts: &mut LemmaCounts,
    surface: Option<&str>,
    lemmas: &LemmaTable,
    annotated: &AnnotatedTermCount,
) {
    let (Some(surface), Some(lemma)) = (surface, lemmas.lookup(annotated.lemma_id)) else {
        return;
    };
    let form_key = type_key(surface, true);
    let lemma_key = type_key(lemma, true);
    if form_key.is_empty() || lemma_key.is_empty() {
        return;
    }
    *counts
        .entry(form_key)
        .or_default()
        .entry(annotated.part)
        .or_default()
        .entry(lemma_key)
        .or_default() += annotated.count;
}

/// Precomputed lemma-family lookup bound to one `InMemoryIndexStore`'s normalised vocabulary.
#[derive(Debug, Default)]
pub struct LemmaFamilyIndex {
    family: HashMap<String, Vec<u32>>,
    lemmas_of_symbol: Vec<Vec<String>>,
}

impl LemmaFamilyIndex {
    pub fn build(normalised_symbols: &[String], lemmas: &NgramsLemmaMap) -> Self {
        let mut family: HashMap<String, Vec<u32>> = HashMap::new();
        let mut lemmas_of_symbol = Vec::with_capacity(normalised_symbols.len());
        for (id, symbol) in normalised_symbols.iter().enumerate() {
            let of_symbol = lemmas
                .lemmas_of(symbol)
                .map(str::to_string)
                .collect::<Vec<_>>();
            for lemma in &of_symbol {
                let ids = family.entry(lemma.clone()).or_default();
                // The two parts of a form can have the same lemma.
                if ids.last() != Some(&(id as u32)) {
                    ids.push(id as u32);
                }
            }
            lemmas_of_symbol.push(of_symbol);
        }
        Self {
            family,
            lemmas_of_symbol,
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

    /// The lemmas of one symbol, one for each part.
    #[inline]
    pub fn lemmas_for_symbol_id(&self, symbol_id: u32) -> &[String] {
        self.lemmas_of_symbol
            .get(symbol_id as usize)
            .map(Vec::as_slice)
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analysis::annotation_build::AnnotationLayerDocument;
    use crate::annotation::UniversalPos;

    /// A form with its lemmas: each lemma, the part it belongs to and its count.
    type CountedForm<'a> = (&'a str, &'a [(&'a str, u8, u64)]);

    fn map(counts: &[CountedForm]) -> NgramsLemmaMap {
        let mut lemma_table = LemmaTable::new();
        let mut term_counts = Vec::new();
        for (surface_term_id, (_, lemmas)) in counts.iter().enumerate() {
            for &(lemma, part, count) in *lemmas {
                term_counts.push(AnnotatedTermCount {
                    surface_term_id: surface_term_id as u32,
                    lemma_id: lemma_table.intern(lemma),
                    upos: UniversalPos::X,
                    part,
                    count,
                });
            }
        }
        let layer = AnnotationLayer {
            documents: vec![AnnotationLayerDocument {
                analysis_document_index: 0,
                source_path: "a.txt".into(),
                relative_path: "a.txt".into(),
                term_counts,
            }],
            lemma_table,
            languages_used: vec!["en".into()],
        };
        let surfaces = counts
            .iter()
            .map(|(surface, _)| (*surface).to_string())
            .collect::<Vec<_>>();
        NgramsLemmaMap::from_annotation_layer(&layer, &surfaces)
    }

    #[test]
    fn a_contraction_belongs_to_the_family_of_each_part() {
        let lemmas = map(&[
            ("it's", &[("it", 0, 9), ("be", 1, 8), ("'s", 1, 1)]),
            ("is", &[("be", 0, 5)]),
            ("it", &[("it", 0, 5)]),
        ]);
        assert_eq!(lemmas.to_tsv(), "is\tbe\nit's\tit\nit's\tbe\n");
        assert_eq!(
            NgramsLemmaMap::from_tsv(&lemmas.to_tsv()),
            Ok(lemmas.clone())
        );

        let symbols = ["is", "it", "it's"].map(str::to_string);
        let index = LemmaFamilyIndex::build(&symbols, &lemmas);
        assert_eq!(index.family_ids("be", &lemmas), [0, 2]);
        assert_eq!(index.family_ids("it", &lemmas), [1, 2]);
        assert_eq!(index.lemmas_for_symbol_id(2), ["it", "be"]);
    }

    #[test]
    fn a_form_that_is_seldom_a_contraction_has_one_lemma() {
        let lemmas = map(&[("nos", &[("n\u{f3}s", 0, 6), ("em", 0, 2), ("o", 1, 2)])]);
        assert_eq!(lemmas.lemmas_of("nos").collect::<Vec<_>>(), ["n\u{f3}s"]);
    }
}
