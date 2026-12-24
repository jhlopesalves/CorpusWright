//! Describes where the occurrences of a query lie and which words stand beside it.
//!
//! One reading of the occurrences counts them by document group, by equal intervals of each group,
//! by text and by the types immediately before and after.

use super::index::{InMemoryIndexStore, IndexStore, SurfaceIndexQuery};
use super::{
    ConcordanceError, ConcordanceIndex, ConcordanceProgress, SearchedTexts, check_cancelled,
    concordance_error_from_surface_index, inconsistent_hit, selected_indexed_document_ids,
    visit_index_query_hits,
};
use crate::analysis::build::{AnalysisCorpus, AnalysisDocumentSelection};
use crate::analysis::document_groups::{DocumentGroup, query_document_groups};
use crate::support::cancellation::CancellationToken;
use crate::text::tokenisation::TokenizationConfig;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

const MAX_INTERVALS: usize = 4_000;
const NEIGHBOURS_PER_SIDE: usize = 20;

/// Parameters for the profile of a query.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConcordanceProfileQuery {
    #[serde(default)]
    pub selection: AnalysisDocumentSelection,
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
    /// Intervals for the whole corpus, at most 4,000. The groups share them by their size.
    pub intervals: usize,
}

/// Occurrences of the query in one document group.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConcordanceGroupProfile {
    #[ts(type = "number")]
    pub occurrences: u64,
    pub selected_documents: usize,
    /// Selected texts in which the query occurs.
    pub documents_with_hits: usize,
    #[ts(type = "number")]
    pub selected_tokens: u64,
    /// Occurrences in equal intervals of all the tokens of the group, selected or not, with its
    /// texts in ascending order of their IDs.
    #[ts(type = "Array<number>")]
    pub intervals: Vec<u64>,
}

/// A type beside the query, with the number of occurrences that it stands beside.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConcordanceNeighbour {
    pub token: String,
    #[ts(type = "number")]
    pub count: u64,
}

/// Where the occurrences of a query lie. The groups, the intervals and the texts each add up to
/// `total_hits`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConcordanceProfile {
    pub query: String,
    pub case_sensitive: bool,
    pub total_hits: usize,
    /// In the order of [`query_document_groups`]. A corpus without groups gives one.
    pub groups: Vec<ConcordanceGroupProfile>,
    /// Texts with occurrences, in ascending order.
    pub document_ids: Vec<usize>,
    /// Occurrences in each text of `document_ids`.
    #[ts(type = "Array<number>")]
    pub document_counts: Vec<u64>,
    /// The 20 most frequent types immediately before the query. Equal counts follow the order of
    /// the frequency list of the selected texts.
    pub left: Vec<ConcordanceNeighbour>,
    /// The 20 most frequent types immediately after it.
    pub right: Vec<ConcordanceNeighbour>,
}

/// Counts the occurrences of a query by group, interval, text and neighbouring type.
///
/// # Errors
///
/// Returns an error for a query without words, for an index of another corpus and after a
/// cancellation.
pub fn query_concordance_profile(
    corpus: &AnalysisCorpus,
    index: &ConcordanceIndex,
    query: &ConcordanceProfileQuery,
    tokenization_config: &TokenizationConfig,
    cancellation: &CancellationToken,
    mut report_progress: impl FnMut(ConcordanceProgress),
) -> Result<ConcordanceProfile, ConcordanceError> {
    let store = index.store();
    let index_query = SurfaceIndexQuery::from_surface_text_with_case(
        &query.query,
        query.case_sensitive,
        tokenization_config,
    )
    .map_err(concordance_error_from_surface_index)?;
    let selected = selected_indexed_document_ids(store, &query.selection);
    let mut groups = document_groups(corpus);
    let mut map = CorpusMap::new(corpus, &groups, query.intervals.min(MAX_INTERVALS));
    for document in &corpus.documents {
        let summary = &document.summary;
        if selected.contains(&summary.id) {
            let group = &mut map.profiles[map.places[summary.id].group];
            group.selected_documents += 1;
            group.selected_tokens += summary.token_count;
        }
    }
    groups.clear();

    let mut total_hits = 0usize;
    let mut hits_seen = 0usize;
    let mut document_ids = Vec::new();
    let mut document_counts = Vec::<u64>::new();
    let mut left = HashMap::<u32, u64>::new();
    let mut right = HashMap::<u32, u64>::new();
    let mut texts = SearchedTexts::new(store, &mut report_progress);
    visit_index_query_hits(store, &index_query, |hit| {
        check_cancelled(hits_seen, cancellation)?;
        hits_seen += 1;
        texts.reach(hit.document_id);
        if !selected.contains(&hit.document_id) {
            return Ok(());
        }
        let records = store
            .records_for_document(hit.document_id)
            .ok_or_else(|| inconsistent_hit(&hit))?;
        let token = hit.token_ordinal_in_document;
        total_hits += 1;
        let is_new_text = document_ids.last() != Some(&hit.document_id);
        if is_new_text {
            document_ids.push(hit.document_id);
            document_counts.push(0);
        }
        *document_counts.last_mut().expect("pushed above") += 1;
        if !map.add(hit.document_id, token, is_new_text) {
            return Err(ConcordanceError::InvalidDocumentIdentity);
        }
        for (neighbours, record) in [
            (&mut left, token.checked_sub(1).map(|index| &records[index])),
            (&mut right, records.get(token + hit.node_token_length)),
        ] {
            if let Some(record) = record {
                let symbol = store
                    .concordance_symbol_id_for_record(record, query.case_sensitive)
                    .ok_or_else(|| inconsistent_hit(&hit))?;
                *neighbours.entry(symbol).or_default() += 1;
            }
        }
        Ok(())
    })?;
    texts.finish();

    let neighbours = |counts| most_frequent_neighbours(store, counts, query, &selected);
    Ok(ConcordanceProfile {
        query: index_query
            .terms()
            .iter()
            .map(|term| term.surface.as_str())
            .collect::<Vec<_>>()
            .join(" "),
        case_sensitive: query.case_sensitive,
        total_hits,
        groups: map.profiles,
        document_ids,
        document_counts,
        left: neighbours(left),
        right: neighbours(right),
    })
}

/// The document groups, or the whole corpus as one.
fn document_groups(corpus: &AnalysisCorpus) -> Vec<DocumentGroup> {
    let groups = query_document_groups(corpus);
    if !groups.is_empty() {
        return groups;
    }
    vec![DocumentGroup {
        name: None,
        path: None,
        document_ids: corpus
            .documents
            .iter()
            .map(|document| document.summary.id)
            .collect(),
        token_count: corpus
            .documents
            .iter()
            .map(|document| document.summary.token_count)
            .sum(),
    }]
}

/// Where a text lies in its group.
#[derive(Debug, Clone, Copy, Default)]
struct TextPlace {
    group: usize,
    /// Tokens of the group before the text.
    start: u64,
}

/// The groups from end to end, cut into intervals.
struct CorpusMap {
    /// One place for each text of the corpus, by ID.
    places: Vec<TextPlace>,
    group_tokens: Vec<u64>,
    profiles: Vec<ConcordanceGroupProfile>,
}

impl CorpusMap {
    fn new(corpus: &AnalysisCorpus, groups: &[DocumentGroup], intervals: usize) -> Self {
        let group_tokens = groups
            .iter()
            .map(|group| group.token_count)
            .collect::<Vec<_>>();
        let profiles = share_intervals(&group_tokens, intervals)
            .into_iter()
            .map(|share| ConcordanceGroupProfile {
                intervals: vec![0; share],
                ..Default::default()
            })
            .collect();
        let mut places = vec![TextPlace::default(); corpus.documents.len()];
        for (group_index, group) in groups.iter().enumerate() {
            let mut start = 0;
            for &document_id in &group.document_ids {
                places[document_id] = TextPlace {
                    group: group_index,
                    start,
                };
                start += corpus.documents[document_id].summary.token_count;
            }
        }
        Self {
            places,
            group_tokens,
            profiles,
        }
    }

    /// Counts an occurrence where its first token stands. Returns false for a token that the
    /// corpus does not have.
    fn add(&mut self, document_id: usize, token: usize, is_new_text: bool) -> bool {
        let Some(place) = self.places.get(document_id) else {
            return false;
        };
        let tokens = self.group_tokens[place.group];
        let position = place.start + token as u64;
        if position >= tokens {
            return false;
        }
        let profile = &mut self.profiles[place.group];
        profile.occurrences += 1;
        profile.documents_with_hits += usize::from(is_new_text);
        let count = profile.intervals.len() as u64;
        if count > 0 {
            let interval = u128::from(position) * u128::from(count) / u128::from(tokens);
            profile.intervals[interval as usize] += 1;
        }
        true
    }
}

/// Shares intervals by the size of the groups, with at least one for each group that has tokens.
///
/// The shares add up to the number asked for, unless there are fewer intervals than groups. What
/// is left after rounding down goes to the groups that lost the most.
fn share_intervals(group_tokens: &[u64], intervals: usize) -> Vec<usize> {
    let total = group_tokens
        .iter()
        .map(|tokens| u128::from(*tokens))
        .sum::<u128>();
    if total == 0 || intervals == 0 {
        return vec![0; group_tokens.len()];
    }
    let filled = group_tokens.iter().filter(|tokens| **tokens > 0).count();
    // One interval for each group first, and the others by size.
    let spare = intervals.saturating_sub(filled);
    let mut remainders = Vec::with_capacity(filled);
    let mut shares = group_tokens
        .iter()
        .enumerate()
        .map(|(index, &tokens)| {
            if tokens == 0 {
                return 0;
            }
            let share = u128::from(tokens) * spare as u128;
            remainders.push((share % total, index));
            1 + (share / total) as usize
        })
        .collect::<Vec<_>>();
    let shared = shares.iter().sum::<usize>();
    remainders.sort_unstable_by(|left, right| right.0.cmp(&left.0).then(left.1.cmp(&right.1)));
    for (_, index) in remainders
        .into_iter()
        .take(intervals.saturating_sub(shared))
    {
        shares[index] += 1;
    }
    shares
}

/// Returns the types with the highest counts. Equal counts follow the frequency list: the more
/// frequent type in the selected texts first, then the alphabet.
fn most_frequent_neighbours(
    store: &InMemoryIndexStore,
    counts: HashMap<u32, u64>,
    query: &ConcordanceProfileQuery,
    selected: &HashSet<usize>,
) -> Vec<ConcordanceNeighbour> {
    let mut neighbours = counts.into_iter().collect::<Vec<_>>();
    neighbours.sort_unstable_by_key(|(_, count)| std::cmp::Reverse(*count));
    if let Some(&(_, lowest)) = neighbours.get(NEIGHBOURS_PER_SIDE - 1) {
        // Only types that can still be among the first need their frequency.
        neighbours.retain(|(_, count)| *count >= lowest);
    }
    let mut neighbours = neighbours
        .into_iter()
        .filter_map(|(symbol, count)| {
            let token = store.concordance_symbol_for_id(symbol, query.case_sensitive)?;
            let frequency = store.key_frequency(token, query.case_sensitive, |document_id| {
                selected.contains(&document_id)
            });
            Some((count, frequency, token))
        })
        .collect::<Vec<_>>();
    neighbours.sort_unstable_by(|left, right| {
        (right.0, right.1)
            .cmp(&(left.0, left.1))
            .then_with(|| left.2.cmp(right.2))
    });
    neighbours
        .into_iter()
        .take(NEIGHBOURS_PER_SIDE)
        .map(|(count, _, token)| ConcordanceNeighbour {
            token: token.to_string(),
            count,
        })
        .collect()
}

#[cfg(test)]
#[path = "profile_tests.rs"]
mod tests;
