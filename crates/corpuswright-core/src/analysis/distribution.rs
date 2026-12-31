//! Provides bounded document and term distributions for analytical drill-down.
//!
//! Selection and grouping reuse Frequency semantics, while offsets and limits keep evidence
//! responses independent of the complete result size.

use super::build::{AnalysisCorpus, AnalysisDocumentSelection};
use super::frequency::{
    FrequencyGroupMode, FrequencyMatchMode, FrequencyQuery, FrequencySortKey, FrequencyTerm,
    FrequencyTermRules, FrequencyTokenClass, SortDirection,
};
use super::shared::MAX_QUERY_WINDOW;
use crate::text::tokenisation::type_key;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use ts_rs::TS;

/// One document in a bounded file-scope picker response.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisDocumentPageItem {
    pub id: usize,
    pub source_path: String,
    pub relative_path: String,
    pub token_count: u64,
    pub type_count: usize,
    pub selected: bool,
}

/// Bounded analysis-document response.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisDocumentPage {
    pub total_count: usize,
    pub offset: usize,
    pub limit: usize,
    pub items: Vec<AnalysisDocumentPageItem>,
    pub selected_count: usize,
    pub total_document_count: usize,
}

/// One document row in a term-distribution response.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TermDistributionItem {
    pub document_id: usize,
    pub source_path: String,
    pub relative_path: String,
    #[ts(type = "number")]
    pub token_count: u64,
    #[ts(type = "number")]
    pub count: u64,
    pub rate_per_10k: f64,
    pub rate_per_million: f64,
}

/// Bounded per-document term distribution.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TermDistributionPage {
    pub token: String,
    pub total_documents: usize,
    pub offset: usize,
    pub limit: usize,
    pub items: Vec<TermDistributionItem>,
    pub max_rate_per_10k: f64,
    pub max_rate_per_million: f64,
}

/// Parameters for one bounded per-document frequency distribution.
///
/// The options are those that change the frequency of a term, so they must equal the list's for
/// the counts to add up to it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TermDistributionQuery {
    pub selection: AnalysisDocumentSelection,
    pub group_by: FrequencyGroupMode,
    pub case_fold: bool,
    pub language: Option<String>,
    pub token_class: FrequencyTokenClass,
    pub pos_filter: Option<String>,
    pub offset: usize,
    pub limit: usize,
}

/// Typed selector for an annotated term distribution.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(tag = "mode", rename_all = "camelCase")]
#[ts(export)]
pub enum AnnotatedTermSelector {
    Pos { upos: String },
    LemmaPos { lemma: String, upos: String },
}

impl AnnotatedTermSelector {
    fn label(&self) -> String {
        match self {
            Self::Pos { upos } => upos.trim().to_string(),
            Self::LemmaPos { lemma, upos } => format!("{} / {}", lemma, upos.trim()),
        }
    }
}

/// Parameters for one bounded annotated per-document distribution.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AnnotatedTermDistributionQuery {
    pub selection: AnalysisDocumentSelection,
    pub selector: AnnotatedTermSelector,
    pub offset: usize,
    pub limit: usize,
}

pub(super) fn selected_document_mask(
    corpus: &AnalysisCorpus,
    selection: &AnalysisDocumentSelection,
) -> (Vec<bool>, usize) {
    let mut mask = vec![false; corpus.documents.len()];
    if selection.all_documents {
        mask.fill(true);
        for &id in &selection.excluded_ids {
            if let Some(selected) = mask.get_mut(id) {
                *selected = false;
            }
        }
    } else {
        for &id in &selection.ids {
            if let Some(selected) = mask.get_mut(id) {
                *selected = true;
            }
        }
    }
    let selected_count = mask.iter().filter(|selected| **selected).count();
    (mask, selected_count)
}

/// Returns one bounded, searchable document window for the file-scope picker.
pub fn query_analysis_documents(
    corpus: &AnalysisCorpus,
    selection: &AnalysisDocumentSelection,
    query: &str,
    offset: usize,
    limit: usize,
) -> AnalysisDocumentPage {
    let (selected, selected_count) = selected_document_mask(corpus, selection);
    let query = query.trim().to_lowercase();
    let limit = limit.min(MAX_QUERY_WINDOW);
    let mut total_count = 0usize;
    let mut items = Vec::with_capacity(limit);
    for document in &corpus.documents {
        let summary = &document.summary;
        if !query.is_empty()
            && !summary.relative_path.to_lowercase().contains(&query)
            && !summary.source_path.to_lowercase().contains(&query)
        {
            continue;
        }
        if total_count >= offset && items.len() < limit {
            items.push(AnalysisDocumentPageItem {
                id: summary.id,
                source_path: summary.source_path.clone(),
                relative_path: summary.relative_path.clone(),
                token_count: summary.token_count,
                type_count: document.type_count,
                selected: selected[summary.id],
            });
        }
        total_count += 1;
    }
    AnalysisDocumentPage {
        total_count,
        offset: offset.min(total_count),
        limit,
        items,
        selected_count,
        total_document_count: corpus.documents.len(),
    }
}

/// Returns one bounded per-document distribution window for a token, as the frequency list shows it.
///
/// The counts of all the documents add up to the frequency in the list.
pub fn query_term_distribution(
    corpus: &AnalysisCorpus,
    token: &str,
    query: &TermDistributionQuery,
) -> TermDistributionPage {
    let (selected, selected_count) = selected_document_mask(corpus, &query.selection);
    let list_query = FrequencyQuery {
        selection: query.selection.clone(),
        query: String::new(),
        match_mode: FrequencyMatchMode::Contains,
        minimum_frequency: 1,
        token_class: query.token_class,
        hide_stopwords: false,
        group_by: query.group_by,
        case_fold: query.case_fold,
        language: query.language.clone(),
        pos_filter: query.pos_filter.clone(),
        sort_key: FrequencySortKey::Token,
        sort_direction: SortDirection::Asc,
        offset: 0,
        limit: 1,
    };
    let rules = FrequencyTermRules::resolve(corpus, &selected, &list_query);
    let mut counts = HashMap::<usize, u64>::new();
    // A term recurs in many documents, but its key needs to be worked out only once.
    let mut is_counted = HashMap::<FrequencyTerm, bool>::new();
    for document in corpus
        .documents
        .iter()
        .filter(|document| selected[document.summary.id])
    {
        rules.for_each_term(document, |term, count| {
            // The token is compared as it stands: the stem of a stem can be another word.
            if *is_counted
                .entry(term)
                .or_insert_with(|| rules.group_key(corpus, term).as_deref() == Some(token))
            {
                *counts.entry(document.summary.id).or_default() += count;
            }
        });
    }
    let mut max_rate_per_10k = 0.0f64;
    let mut max_rate_per_million = 0.0f64;
    for document in corpus
        .documents
        .iter()
        .filter(|document| selected[document.summary.id])
    {
        let count = counts.get(&document.summary.id).copied().unwrap_or(0);
        let rate = if document.summary.token_count > 0 {
            count as f64 / document.summary.token_count as f64 * 10_000.0
        } else {
            0.0
        };
        max_rate_per_10k = max_rate_per_10k.max(rate);
        max_rate_per_million = max_rate_per_million.max(rate * 100.0);
    }

    let limit = query.limit.min(MAX_QUERY_WINDOW);
    let offset = query.offset.min(selected_count);
    let items = corpus
        .documents
        .iter()
        .filter(|document| selected[document.summary.id])
        .skip(offset)
        .take(limit)
        .map(|document| {
            let summary = &document.summary;
            let count = counts.get(&summary.id).copied().unwrap_or(0);
            TermDistributionItem {
                document_id: summary.id,
                source_path: summary.source_path.clone(),
                relative_path: summary.relative_path.clone(),
                token_count: summary.token_count,
                count,
                rate_per_10k: if summary.token_count > 0 {
                    count as f64 / summary.token_count as f64 * 10_000.0
                } else {
                    0.0
                },
                rate_per_million: if summary.token_count > 0 {
                    count as f64 / summary.token_count as f64 * 1_000_000.0
                } else {
                    0.0
                },
            }
        })
        .collect();

    TermDistributionPage {
        token: token.to_string(),
        total_documents: selected_count,
        offset,
        limit,
        items,
        max_rate_per_10k,
        max_rate_per_million,
    }
}

/// Returns one bounded per-document distribution window for an annotated term.
pub fn query_annotated_term_distribution(
    corpus: &AnalysisCorpus,
    query: &AnnotatedTermDistributionQuery,
) -> TermDistributionPage {
    let (selected, selected_count) = selected_document_mask(corpus, &query.selection);
    let mut counts = HashMap::<usize, u64>::new();
    let lemma_matches = match &query.selector {
        AnnotatedTermSelector::Pos { .. } => Vec::new(),
        AnnotatedTermSelector::LemmaPos { lemma, .. } => {
            let key = type_key(lemma, false);
            corpus
                .lemma_table
                .entries()
                .iter()
                .map(|candidate| type_key(candidate, false) == key)
                .collect::<Vec<_>>()
        }
    };

    for document in corpus
        .documents
        .iter()
        .filter(|document| selected[document.summary.id])
    {
        for annotated_count in &document.annotated_term_counts {
            let matches = match &query.selector {
                AnnotatedTermSelector::Pos { upos } => annotated_count.upos.matches_filter(upos),
                AnnotatedTermSelector::LemmaPos { upos, .. } => {
                    annotated_count.upos.matches_filter(upos)
                        && lemma_matches
                            .get(annotated_count.lemma_id as usize)
                            .copied()
                            .unwrap_or_default()
                }
            };
            if matches {
                *counts.entry(document.summary.id).or_default() += annotated_count.count;
            }
        }
    }

    let mut max_rate_per_10k = 0.0f64;
    let mut max_rate_per_million = 0.0f64;
    for document in corpus
        .documents
        .iter()
        .filter(|document| selected[document.summary.id])
    {
        let count = counts.get(&document.summary.id).copied().unwrap_or(0);
        let rate = if document.summary.token_count > 0 {
            count as f64 / document.summary.token_count as f64 * 10_000.0
        } else {
            0.0
        };
        max_rate_per_10k = max_rate_per_10k.max(rate);
        max_rate_per_million = max_rate_per_million.max(rate * 100.0);
    }

    let limit = query.limit.min(MAX_QUERY_WINDOW);
    let offset = query.offset.min(selected_count);
    let items = corpus
        .documents
        .iter()
        .filter(|document| selected[document.summary.id])
        .skip(offset)
        .take(limit)
        .map(|document| {
            let summary = &document.summary;
            let count = counts.get(&summary.id).copied().unwrap_or(0);
            TermDistributionItem {
                document_id: summary.id,
                source_path: summary.source_path.clone(),
                relative_path: summary.relative_path.clone(),
                token_count: summary.token_count,
                count,
                rate_per_10k: if summary.token_count > 0 {
                    count as f64 / summary.token_count as f64 * 10_000.0
                } else {
                    0.0
                },
                rate_per_million: if summary.token_count > 0 {
                    count as f64 / summary.token_count as f64 * 1_000_000.0
                } else {
                    0.0
                },
            }
        })
        .collect();

    TermDistributionPage {
        token: query.selector.label(),
        total_documents: selected_count,
        offset,
        limit,
        items,
        max_rate_per_10k,
        max_rate_per_million,
    }
}

#[cfg(test)]
#[path = "distribution_tests.rs"]
mod tests;
