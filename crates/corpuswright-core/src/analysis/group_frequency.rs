//! Counts the terms of the frequency list in each document group.

use super::build::{AnalysisCorpus, AnalysisDocumentSelection};
use super::document_groups::query_document_groups;
use super::frequency::{
    FrequencyGroupMode, FrequencyMatchMode, FrequencyNotice, FrequencyQuery, FrequencySortKey,
    FrequencyTerm, FrequencyTermRules, FrequencyTokenClass, SortDirection,
};
use super::shared::MAX_QUERY_WINDOW;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use ts_rs::TS;

/// Terms to count in each document group, with the options of the frequency list that shows them.
///
/// The options are those that change the frequency of a term, so they must equal the list's for
/// the counts to add up to it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GroupFrequencyQuery {
    /// Terms as the list shows them, at most 500.
    pub tokens: Vec<String>,
    pub token_class: FrequencyTokenClass,
    #[serde(default)]
    pub group_by: FrequencyGroupMode,
    #[serde(default)]
    pub case_fold: bool,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub pos_filter: Option<String>,
}

/// Occurrences of one term in each document group.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GroupFrequencyRow {
    pub token: String,
    /// One count per group, in the order of [`query_document_groups`]. They add up to the
    /// frequency that the list shows without a document selection.
    #[ts(type = "Array<number>")]
    pub counts: Vec<u64>,
}

/// Counts by group for the requested terms, in the order of the request.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GroupFrequencyResult {
    pub rows: Vec<GroupFrequencyRow>,
    /// The fallbacks that the list reports for the same options.
    pub notices: Vec<FrequencyNotice>,
}

/// Counts each term in each document group. A term that the list does not show has zeros, and a
/// corpus without groups gives rows without counts.
///
/// # Errors
///
/// Returns an error when the query asks for more than 500 terms.
pub fn query_group_frequencies(
    corpus: &AnalysisCorpus,
    query: &GroupFrequencyQuery,
) -> Result<GroupFrequencyResult, String> {
    if query.tokens.len() > MAX_QUERY_WINDOW {
        return Err(format!(
            "Counts by group are limited to {MAX_QUERY_WINDOW} types at a time."
        ));
    }
    let list_query = FrequencyQuery {
        selection: AnalysisDocumentSelection::default(),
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
    let rules =
        FrequencyTermRules::resolve(corpus, &vec![true; corpus.documents.len()], &list_query);
    let groups = query_document_groups(corpus);

    // Tokens are compared as they stand: the stem of a stem can be another word.
    let mut counts_by_token = query
        .tokens
        .iter()
        .map(|token| (token.as_str(), vec![0; groups.len()]))
        .collect::<HashMap<_, _>>();
    // A term recurs in many documents, but its key needs to be worked out only once.
    let mut token_by_term = HashMap::<FrequencyTerm, Option<&str>>::new();
    for (group_index, group) in groups.iter().enumerate() {
        for &document_id in &group.document_ids {
            rules.for_each_term(&corpus.documents[document_id], |term, count| {
                let token = *token_by_term.entry(term).or_insert_with(|| {
                    let key = rules.group_key(corpus, term)?;
                    counts_by_token
                        .get_key_value(key.as_str())
                        .map(|(token, _)| *token)
                });
                if let Some(counts) = token.and_then(|token| counts_by_token.get_mut(token)) {
                    counts[group_index] += count;
                }
            });
        }
    }

    Ok(GroupFrequencyResult {
        rows: query
            .tokens
            .iter()
            .map(|token| GroupFrequencyRow {
                token: token.clone(),
                counts: counts_by_token[token.as_str()].clone(),
            })
            .collect(),
        notices: rules.grouping.notices,
    })
}

#[cfg(test)]
#[path = "group_frequency_tests.rs"]
mod tests;
