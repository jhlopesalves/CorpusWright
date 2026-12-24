//! Keeps the occurrences of a query in the order of its sort keys.
//!
//! The first page of a query sorts all of its occurrences once. The pages after it are read from
//! the order that was kept, so the last line costs what the first one does. An occurrence takes
//! four bytes: its position in the token stream of the index, which stands for the text and the
//! token. The orders belong to one index and are dropped with it.

use super::index::{InMemoryIndexStore, IndexStore, SurfaceIndexError, SurfaceIndexResourceLimits};
use super::{
    ConcordanceContextFilterDirection, ConcordanceError, ConcordanceSortKey, sort_key_context,
};
use crate::analysis::build::AnalysisDocumentSelection;
use crate::support::cancellation::CancellationToken;
use rayon::prelude::*;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// Orders kept at a time: the former search stays usable while the reader tries other keys.
const MAX_RETAINED_ORDERS: usize = 4;
/// Position of a neighbour that does not exist, which sorts after every word.
const NO_NEIGHBOUR: u32 = u32::MAX;
const CANCELLATION_INTERVAL: usize = 16_384;

/// Words that must stand near an occurrence for it to count.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ContextFilter {
    pub(super) keys: Vec<String>,
    pub(super) direction: ConcordanceContextFilterDirection,
    pub(super) window_tokens: usize,
}

/// The part of a query that decides which tokens are occurrences, whatever their order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct OccurrenceQuestion {
    pub(super) query_keys: Vec<String>,
    pub(super) case_sensitive: bool,
    pub(super) selection: AnalysisDocumentSelection,
    pub(super) filter: Option<ContextFilter>,
}

/// All the occurrences that answer a question, in one order.
#[derive(Debug)]
pub(super) struct RetainedOrder {
    pub(super) question: OccurrenceQuestion,
    pub(super) sort_keys: Vec<ConcordanceSortKey>,
    /// Positions of the first token of each occurrence in the token stream of the index.
    pub(super) positions: Vec<u32>,
    /// Texts with occurrences, in ascending order, with their counts.
    pub(super) document_counts: Vec<(usize, u64)>,
}

impl RetainedOrder {
    fn bytes(&self) -> u64 {
        let selected =
            self.question.selection.ids.len() + self.question.selection.excluded_ids.len();
        (self.positions.capacity() * size_of::<u32>()
            + self.document_counts.capacity() * size_of::<(usize, u64)>()
            + selected * size_of::<usize>()) as u64
    }
}

/// The orders of one index, the latest used last.
#[derive(Debug, Default)]
pub(super) struct RetainedOrders {
    inner: Mutex<RetainedOrdersInner>,
}

#[derive(Debug, Default)]
struct RetainedOrdersInner {
    orders: Vec<Arc<RetainedOrder>>,
    /// Alphabetical rank of the key of each surface, without and with case.
    ranks: [Option<Arc<Vec<u32>>>; 2],
}

impl RetainedOrdersInner {
    fn bytes(&self) -> u64 {
        let ranks = self.ranks.iter().flatten();
        self.orders.iter().map(|order| order.bytes()).sum::<u64>()
            + ranks
                .map(|ranks| (ranks.capacity() * size_of::<u32>()) as u64)
                .sum::<u64>()
    }
}

impl RetainedOrders {
    fn lock(&self) -> MutexGuard<'_, RetainedOrdersInner> {
        // Each change leaves the list valid, so a panic elsewhere does not spoil it.
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Returns the kept order that answers a question under the given keys.
    pub(super) fn get(
        &self,
        question: &OccurrenceQuestion,
        sort_keys: &[ConcordanceSortKey],
    ) -> Option<Arc<RetainedOrder>> {
        let mut inner = self.lock();
        let index = inner
            .orders
            .iter()
            .position(|order| order.sort_keys == sort_keys && order.question == *question)?;
        let order = inner.orders.remove(index);
        inner.orders.push(Arc::clone(&order));
        Some(order)
    }

    /// Returns the occurrences that answer a question, under any keys.
    pub(super) fn occurrences(&self, question: &OccurrenceQuestion) -> Option<Arc<RetainedOrder>> {
        let inner = self.lock();
        inner
            .orders
            .iter()
            .find(|order| order.question == *question)
            .cloned()
    }

    /// Keeps an order and drops the least recent ones that no longer fit the budget.
    pub(super) fn insert(&self, order: Arc<RetainedOrder>, limits: SurfaceIndexResourceLimits) {
        let mut inner = self.lock();
        inner
            .orders
            .retain(|kept| kept.sort_keys != order.sort_keys || kept.question != order.question);
        inner.orders.push(order);
        while inner.orders.len() > 1
            && (inner.orders.len() > MAX_RETAINED_ORDERS
                || inner.bytes() > limits.max_retained_order_bytes)
        {
            inner.orders.remove(0);
        }
    }

    /// Bytes held by the orders and by the ranks that sort them.
    pub(super) fn bytes(&self) -> u64 {
        self.lock().bytes()
    }

    #[cfg(test)]
    pub(super) fn count(&self) -> usize {
        self.lock().orders.len()
    }

    fn ranks(
        &self,
        store: &InMemoryIndexStore,
        case_sensitive: bool,
    ) -> Result<Arc<Vec<u32>>, ConcordanceError> {
        let slot = usize::from(case_sensitive);
        if let Some(ranks) = &self.lock().ranks[slot] {
            return Ok(Arc::clone(ranks));
        }
        let ranks = Arc::new(
            store
                .key_ranks_by_surface(case_sensitive)
                .map_err(ConcordanceError::Index)?,
        );
        self.lock().ranks[slot] = Some(Arc::clone(&ranks));
        Ok(ranks)
    }
}

/// Refuses occurrences that would take more bytes than the budget.
pub(super) fn admit_order(
    occurrences: usize,
    bytes_per_occurrence: usize,
    limit_bytes: u64,
) -> Result<(), ConcordanceError> {
    let requested_bytes = (occurrences as u64).saturating_mul(bytes_per_occurrence as u64);
    if requested_bytes > limit_bytes {
        return Err(ConcordanceError::Index(
            SurfaceIndexError::RetainedOrderExceedsBudget {
                requested_bytes,
                limit_bytes,
            },
        ));
    }
    Ok(())
}

/// One occurrence with the ranks of its sort keys. The derived order is the order of the lines:
/// the keys in turn, then the corpus.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct SortRecord {
    ranks: [u32; 3],
    position: u32,
}

/// Puts occurrences in the order of the keys. Equal lines keep the order of the corpus.
pub(super) fn sort_positions(
    store: &InMemoryIndexStore,
    orders: &RetainedOrders,
    question: &OccurrenceQuestion,
    mut positions: Vec<u32>,
    sort_keys: &[ConcordanceSortKey],
    limits: SurfaceIndexResourceLimits,
    cancellation: &CancellationToken,
) -> Result<Vec<u32>, ConcordanceError> {
    if sort_keys == [ConcordanceSortKey::FilePosition] {
        positions.par_sort_unstable();
        return Ok(positions);
    }
    admit_order(
        positions.len(),
        size_of::<SortRecord>() + size_of::<u32>(),
        limits.max_retained_order_bytes.saturating_mul(2),
    )?;
    let node_length = question.query_keys.len();
    let context_ranks = orders.ranks(store, question.case_sensitive)?;
    let node_ranks = if sort_keys.contains(&ConcordanceSortKey::Node) {
        Some(NodeRanks {
            surface_ranks: orders.ranks(store, true)?,
            ranks_by_phrase: HashMap::new(),
        })
    } else {
        None
    };
    let node_ranks = node_ranks
        .map(|ranks| ranks.with_phrases_of(store, &positions, node_length))
        .transpose()?;

    let mut records = Vec::new();
    records
        .try_reserve_exact(positions.len())
        .map_err(|error| allocation("concordance order", error))?;
    for (index, &position) in positions.iter().enumerate() {
        check_cancelled(index, cancellation)?;
        let (text, token) = text_of(store, position, node_length)?;
        let mut ranks = [0; 3];
        for (rank, key) in ranks.iter_mut().zip(sort_keys) {
            *rank = match (sort_key_context(*key), &node_ranks) {
                (Some((true, distance)), _) => token
                    .checked_sub(distance + 1)
                    .map_or(NO_NEIGHBOUR, |index| context_ranks[text[index] as usize]),
                (Some((false, distance)), _) => text
                    .get(token + node_length + distance)
                    .map_or(NO_NEIGHBOUR, |surface| context_ranks[*surface as usize]),
                (None, Some(node_ranks)) => node_ranks.rank(&text[token..token + node_length]),
                (None, None) => 0,
            };
        }
        records.push(SortRecord { ranks, position });
    }
    records.par_sort_unstable();
    check_cancelled(0, cancellation)?;
    for (position, record) in positions.iter_mut().zip(&records) {
        *position = record.position;
    }
    Ok(positions)
}

/// Ranks of the forms that the query takes in the corpus, with their case.
struct NodeRanks {
    surface_ranks: Arc<Vec<u32>>,
    /// Empty for a query of one word, whose form has a rank of its own.
    ranks_by_phrase: HashMap<Vec<u32>, u32>,
}

impl NodeRanks {
    /// Words are compared in turn, which gives the order of the phrases as they are written.
    fn with_phrases_of(
        mut self,
        store: &InMemoryIndexStore,
        positions: &[u32],
        node_length: usize,
    ) -> Result<Self, ConcordanceError> {
        if node_length == 1 {
            return Ok(self);
        }
        for &position in positions {
            let (text, token) = text_of(store, position, node_length)?;
            let phrase = self.phrase(&text[token..token + node_length]);
            self.ranks_by_phrase.entry(phrase).or_default();
        }
        let mut phrases = self.ranks_by_phrase.keys().cloned().collect::<Vec<_>>();
        phrases.sort_unstable();
        for (rank, phrase) in phrases.into_iter().enumerate() {
            self.ranks_by_phrase.insert(phrase, rank as u32);
        }
        Ok(self)
    }

    fn phrase(&self, surfaces: &[u32]) -> Vec<u32> {
        surfaces
            .iter()
            .map(|surface| self.surface_ranks[*surface as usize])
            .collect()
    }

    fn rank(&self, surfaces: &[u32]) -> u32 {
        match surfaces {
            [surface] => self.surface_ranks[*surface as usize],
            phrase => self.ranks_by_phrase[&self.phrase(phrase)],
        }
    }
}

/// Returns the surfaces of the text that holds a position, and the token of the position in it.
fn text_of(
    store: &InMemoryIndexStore,
    position: u32,
    node_length: usize,
) -> Result<(&[u32], usize), ConcordanceError> {
    store
        .document_and_ordinal_for_position(position)
        .and_then(|(document_id, token)| Some((store.records_for_document(document_id)?, token)))
        .filter(|(text, token)| token + node_length <= text.len())
        .ok_or(ConcordanceError::Index(
            SurfaceIndexError::InconsistentStore {
                document_id: 0,
                token_ordinal_in_document: position as usize,
                node_token_length: node_length,
            },
        ))
}

pub(super) fn check_cancelled(
    index: usize,
    cancellation: &CancellationToken,
) -> Result<(), ConcordanceError> {
    if index.is_multiple_of(CANCELLATION_INTERVAL) && cancellation.is_cancelled() {
        return Err(ConcordanceError::Index(SurfaceIndexError::Cancelled));
    }
    Ok(())
}

pub(super) fn allocation(purpose: &str, error: impl std::fmt::Display) -> ConcordanceError {
    ConcordanceError::Index(SurfaceIndexError::Allocation(format!("{purpose}: {error}")))
}

#[cfg(test)]
#[path = "order_tests.rs"]
mod tests;
