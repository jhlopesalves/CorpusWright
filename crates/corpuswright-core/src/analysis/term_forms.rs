//! Opens a row of the frequency lists: the forms behind it and the texts that hold most of it.

use super::build::{AnalysisCorpus, AnalysisDocument, AnalysisDocumentSelection};
use super::distribution::{TermDistributionItem, selected_document_mask};
use super::frequency::{
    FrequencyGroupMode, FrequencyMatchMode, FrequencyQuery, FrequencySortKey, FrequencyTerm,
    FrequencyTermRules, FrequencyTokenClass, SortDirection,
};
use super::shared::MAX_QUERY_WINDOW;
use crate::annotation::UniversalPos;
use crate::text::tokenisation::type_key;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use ts_rs::TS;

/// A row of one of the four frequency lists, with the options that change its frequency.
///
/// The options must equal the list's for the forms and the texts to add up to the row.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(
    tag = "unit",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum FrequencyRowSelector {
    Type {
        token: String,
        token_class: FrequencyTokenClass,
        case_fold: bool,
    },
    Stem {
        token: String,
        token_class: FrequencyTokenClass,
        #[serde(default)]
        language: Option<String>,
    },
    Lemma {
        lemma: String,
        upos: String,
    },
    PartOfSpeech {
        upos: String,
    },
}

/// Parameters for the forms of a stem or of a lemma, and for the texts of any row.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FrequencyRowQuery {
    pub selection: AnalysisDocumentSelection,
    pub row: FrequencyRowSelector,
    /// At most 500.
    pub limit: usize,
}

/// A type that a stem or a lemma stands for, without regard to case.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TermForm {
    pub token: String,
    #[ts(type = "number")]
    pub frequency: u64,
}

/// The forms of a stem or of a lemma, the most frequent first and then in alphabetical order.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TermForms {
    /// All the forms, of which `items` holds the first.
    pub total_forms: usize,
    /// Frequency of all the forms, which is that of the row.
    #[ts(type = "number")]
    pub frequency: u64,
    pub items: Vec<TermForm>,
}

/// The texts with most occurrences of a row. Texts with as many follow the order of the corpus.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TermTopDocuments {
    /// Selected texts in which the row occurs.
    pub documents_with_term: usize,
    pub items: Vec<TermDistributionItem>,
}

/// Returns the types behind a stem, or behind a lemma with its part of speech.
///
/// # Errors
///
/// Returns an error for a type and for a part of speech, which have no forms.
pub fn query_term_forms(
    corpus: &AnalysisCorpus,
    query: &FrequencyRowQuery,
) -> Result<TermForms, String> {
    if !matches!(
        query.row,
        FrequencyRowSelector::Stem { .. } | FrequencyRowSelector::Lemma { .. }
    ) {
        return Err("Only stems and lemmas have forms.".to_string());
    }
    let (selected, _) = selected_document_mask(corpus, &query.selection);
    let mut counts = HashMap::<u32, u64>::new();
    let mut counter = RowCounter::new(corpus, &query.row, &query.selection, &selected);
    for document in selected_documents(corpus, &selected) {
        counter.visit(document, |surface_term_id, count| {
            *counts.entry(surface_term_id).or_default() += count;
        });
    }
    let mut frequencies = HashMap::<String, u64>::new();
    for (surface_term_id, count) in counts {
        let surface = &corpus.surface_terms[surface_term_id as usize].token;
        *frequencies.entry(type_key(surface, true)).or_default() += count;
    }
    let mut items = frequencies
        .into_iter()
        .map(|(token, frequency)| TermForm { token, frequency })
        .collect::<Vec<_>>();
    items.sort_unstable_by(|left, right| {
        right
            .frequency
            .cmp(&left.frequency)
            .then_with(|| left.token.cmp(&right.token))
    });
    let total_forms = items.len();
    let frequency = items.iter().map(|form| form.frequency).sum();
    items.truncate(query.limit.min(MAX_QUERY_WINDOW));
    Ok(TermForms {
        total_forms,
        frequency,
        items,
    })
}

/// Returns the texts with most occurrences of a row of any of the four lists.
pub fn query_term_top_documents(
    corpus: &AnalysisCorpus,
    query: &FrequencyRowQuery,
) -> TermTopDocuments {
    let (selected, _) = selected_document_mask(corpus, &query.selection);
    let mut counter = RowCounter::new(corpus, &query.row, &query.selection, &selected);
    let mut documents = selected_documents(corpus, &selected)
        .filter_map(|document| {
            let mut occurrences = 0;
            counter.visit(document, |_, count| occurrences += count);
            (occurrences > 0).then_some((occurrences, document))
        })
        .collect::<Vec<_>>();
    // The sort is stable, so equal counts stay in corpus order.
    documents.sort_by_key(|(occurrences, _)| std::cmp::Reverse(*occurrences));
    TermTopDocuments {
        documents_with_term: documents.len(),
        items: documents
            .into_iter()
            .take(query.limit.min(MAX_QUERY_WINDOW))
            .map(|(count, document)| {
                let summary = &document.summary;
                // A text with an occurrence has tokens.
                let rate = count as f64 / summary.token_count as f64;
                TermDistributionItem {
                    document_id: summary.id,
                    source_path: summary.source_path.clone(),
                    relative_path: summary.relative_path.clone(),
                    token_count: summary.token_count,
                    count,
                    rate_per_10k: rate * 10_000.0,
                    rate_per_million: rate * 1_000_000.0,
                }
            })
            .collect(),
    }
}

fn selected_documents<'corpus>(
    corpus: &'corpus AnalysisCorpus,
    selected: &[bool],
) -> impl Iterator<Item = &'corpus AnalysisDocument> {
    corpus
        .documents
        .iter()
        .filter(|document| selected[document.summary.id])
}

/// Finds the occurrences of one row in a text, with the rule of the list that shows the row.
enum RowCounter<'query> {
    Term {
        corpus: &'query AnalysisCorpus,
        rules: FrequencyTermRules<'static>,
        token: &'query str,
        /// A term recurs in many texts, but its key needs to be worked out only once.
        is_counted: HashMap<FrequencyTerm, bool>,
    },
    Annotated {
        upos: Option<UniversalPos>,
        /// For each entry of the lemma table, whether it is the lemma of the row. Absent for a
        /// part of speech.
        lemmas: Option<Vec<bool>>,
    },
}

impl<'query> RowCounter<'query> {
    fn new(
        corpus: &'query AnalysisCorpus,
        row: &'query FrequencyRowSelector,
        selection: &AnalysisDocumentSelection,
        selected: &[bool],
    ) -> Self {
        let term = |token, group_by, token_class, case_fold, language: Option<&String>| {
            let list_query = FrequencyQuery {
                selection: selection.clone(),
                query: String::new(),
                match_mode: FrequencyMatchMode::Contains,
                minimum_frequency: 1,
                token_class,
                hide_stopwords: false,
                group_by,
                case_fold,
                language: language.cloned(),
                pos_filter: None,
                sort_key: FrequencySortKey::Token,
                sort_direction: SortDirection::Asc,
                offset: 0,
                limit: 1,
            };
            Self::Term {
                corpus,
                rules: FrequencyTermRules::resolve(corpus, selected, &list_query)
                    .without_pos_filter(),
                token,
                is_counted: HashMap::new(),
            }
        };
        match row {
            FrequencyRowSelector::Type {
                token,
                token_class,
                case_fold,
            } => term(
                token,
                FrequencyGroupMode::Surface,
                *token_class,
                *case_fold,
                None,
            ),
            FrequencyRowSelector::Stem {
                token,
                token_class,
                language,
            } => term(
                token,
                FrequencyGroupMode::Stem,
                *token_class,
                true,
                language.as_ref(),
            ),
            FrequencyRowSelector::Lemma { lemma, upos } => {
                let key = type_key(lemma, false);
                Self::Annotated {
                    upos: UniversalPos::from_known_upos(upos),
                    lemmas: Some(
                        corpus
                            .lemma_table
                            .entries()
                            .iter()
                            .map(|candidate| type_key(candidate, false) == key)
                            .collect(),
                    ),
                }
            }
            FrequencyRowSelector::PartOfSpeech { upos } => Self::Annotated {
                upos: UniversalPos::from_known_upos(upos),
                lemmas: None,
            },
        }
    }

    fn visit(&mut self, document: &AnalysisDocument, mut count: impl FnMut(u32, u64)) {
        match self {
            Self::Term {
                corpus,
                rules,
                token,
                is_counted,
            } => rules.for_each_term(document, |term, occurrences| {
                // The token is compared as it stands: the stem of a stem can be another word.
                if *is_counted
                    .entry(term)
                    .or_insert_with(|| rules.group_key(corpus, term).as_deref() == Some(*token))
                {
                    count(term.surface_term_id, occurrences);
                }
            }),
            Self::Annotated { upos, lemmas } => {
                for term in &document.annotated_term_counts {
                    let is_lemma = lemmas.as_ref().is_none_or(|lemmas| {
                        lemmas
                            .get(term.lemma_id as usize)
                            .copied()
                            .unwrap_or_default()
                    });
                    if Some(term.upos) == *upos && is_lemma {
                        count(term.surface_term_id, term.count);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "term_forms_tests.rs"]
mod tests;
