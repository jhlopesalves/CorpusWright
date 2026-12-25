//! Fast postings-anchored matcher for N-grams queries over one or more corpus slices.

use super::corpus::NgramsCorpusSlice;
use super::syntax::{MAX_NGRAMS_GAP_WORDS, ParsedNgramsQuery, ParsedSlot, glob_matches};
use crate::analysis::AnalysisDocumentSelection;
use crate::analysis::concordance::index::{IndexStore, TokenBreak};
use crate::analysis::ngrams::syntax::scope_slug;
use std::collections::HashSet;

#[derive(Debug, Clone)]
pub enum SymbolSet {
    Empty,
    Small(Vec<u32>),
    Bitset { bits: Vec<u64>, len: usize },
}

impl SymbolSet {
    pub fn from_ids(mut ids: Vec<u32>, vocab_len: usize) -> Self {
        if ids.is_empty() {
            return Self::Empty;
        }
        ids.sort_unstable();
        ids.dedup();
        if ids.len() <= 32 {
            Self::Small(ids)
        } else {
            let words = vocab_len.div_ceil(64);
            let mut bits = vec![0u64; words];
            for &id in &ids {
                let idx = id as usize;
                if idx < vocab_len {
                    bits[idx >> 6] |= 1u64 << (idx & 63);
                }
            }
            Self::Bitset {
                bits,
                len: ids.len(),
            }
        }
    }

    #[inline]
    pub fn contains(&self, id: u32) -> bool {
        match self {
            Self::Empty => false,
            Self::Small(ids) => ids.binary_search(&id).is_ok(),
            Self::Bitset { bits, .. } => {
                let idx = id as usize;
                bits.get(idx >> 6)
                    .is_some_and(|word| (word & (1u64 << (idx & 63))) != 0)
            }
        }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        matches!(self, Self::Empty)
    }

    pub fn for_each_id(&self, mut f: impl FnMut(u32)) {
        match self {
            Self::Empty => {}
            Self::Small(ids) => {
                for &id in ids {
                    f(id);
                }
            }
            Self::Bitset { bits, .. } => {
                for (word_idx, &word) in bits.iter().enumerate() {
                    let mut w = word;
                    while w != 0 {
                        let bit = w.trailing_zeros();
                        f(((word_idx << 6) + bit as usize) as u32);
                        w &= w - 1;
                    }
                }
            }
        }
    }

    pub fn total_postings(&self, slice: &NgramsCorpusSlice) -> usize {
        let mut total = 0usize;
        self.for_each_id(|id| {
            total += slice.store.posting_count_for_symbol_id(id);
        });
        total
    }

    pub fn postings_in_base(&self, slice: &NgramsCorpusSlice, base_docs: &[bool]) -> usize {
        if base_docs.iter().all(|&b| b) {
            return self.total_postings(slice);
        }
        let doc_of = slice.doc_of_token.as_slice();
        let mut total = 0usize;
        self.for_each_id(|id| {
            for &pos in slice.store.postings_by_symbol_id(id) {
                if base_docs[doc_of[pos as usize] as usize] {
                    total += 1;
                }
            }
        });
        total
    }
}

#[derive(Debug, Clone)]
pub enum CompiledSlot {
    Gap,
    Any,
    Set(SymbolSet),
}

impl CompiledSlot {
    #[inline]
    fn matches(&self, norm_id: u32) -> bool {
        match self {
            Self::Gap => false,
            Self::Any => true,
            Self::Set(set) => set.contains(norm_id),
        }
    }
}

#[derive(Debug, Clone)]
pub struct CompiledQuery {
    pub slots: Vec<CompiledSlot>,
    pub sentence_start: bool,
    pub sentence_end: bool,
    pub is_simple_pair: bool,
    pub pair_f1: u64,
    pub pair_f2: u64,
    pub has_scope_filter: bool,
    pub impossible: bool,
}

#[derive(Debug, Clone)]
pub struct SliceHits {
    pub starts: Vec<u32>,
    /// Inclusive end token position in `slice.store`.
    pub ends: Vec<u32>,
    /// Per-document allowed mask indexed by `store_index`.
    pub base_docs: Vec<bool>,
    pub base_tokens: u64,
    pub base_texts: usize,
    /// `(store_index, count)` sorted by `store_index`, only entries with `count > 0`.
    pub by_doc: Vec<(usize, u64)>,
    pub requires_annotation: bool,
    pub no_matching_scope: bool,
    pub pair_f1: u64,
    pub pair_f2: u64,
    pub is_simple_pair: bool,
}

impl SliceHits {
    pub fn count(&self) -> usize {
        self.starts.len()
    }
}

pub fn selection_mask(
    slice: &NgramsCorpusSlice,
    selection: &AnalysisDocumentSelection,
) -> Vec<bool> {
    let mut allowed = vec![false; slice.docs.len()];
    if selection.all_documents {
        allowed.fill(true);
    } else {
        let include: HashSet<usize> = selection.ids.iter().copied().collect();
        for doc in &slice.docs {
            if include.contains(&doc.document_id) {
                allowed[doc.store_index] = true;
            }
        }
    }
    if !selection.excluded_ids.is_empty() {
        let exclude: HashSet<usize> = selection.excluded_ids.iter().copied().collect();
        for doc in &slice.docs {
            if exclude.contains(&doc.document_id) {
                allowed[doc.store_index] = false;
            }
        }
    }
    allowed
}

/// The text selection belongs to the first (open) corpus. Other corpora have independent IDs.
pub fn selection_masks(
    slices: &[NgramsCorpusSlice],
    selection: &AnalysisDocumentSelection,
) -> Vec<Vec<bool>> {
    slices
        .iter()
        .enumerate()
        .map(|(index, slice)| {
            if index == 0 {
                selection_mask(slice, selection)
            } else {
                vec![true; slice.docs.len()]
            }
        })
        .collect()
}

/// Computes which documents match `@` filters across all open slices.
///
/// Returns `(per_slice_masks, matched_any_scope)`. When `scope_filters` is empty, every selected
/// document passes.
pub fn resolve_scope_masks(
    slices: &[NgramsCorpusSlice],
    selection: &AnalysisDocumentSelection,
    scope_filters: &[String],
) -> (Vec<Vec<bool>>, bool) {
    let multi = slices.len() > 1;
    let mut matched_any = scope_filters.is_empty();
    let mut masks = Vec::with_capacity(slices.len());
    for (slice, mut mask) in slices.iter().zip(selection_masks(slices, selection)) {
        if !scope_filters.is_empty() {
            let corpus_id_slug = scope_slug(&slice.id);
            let corpus_name_slug = scope_slug(&slice.name);
            let corpus_matches = multi
                && scope_filters.iter().any(|filter| {
                    corpus_id_slug.starts_with(filter) || corpus_name_slug.starts_with(filter)
                });
            if corpus_matches {
                matched_any = true;
            } else if slice.groups.is_empty() {
                mask.fill(false);
            } else {
                let group_matches: Vec<bool> = slice
                    .groups
                    .iter()
                    .map(|group| {
                        let slug = scope_slug(group);
                        scope_filters.iter().any(|filter| slug.starts_with(filter))
                    })
                    .collect();
                if group_matches.iter().any(|&m| m) {
                    matched_any = true;
                }
                for doc in &slice.docs {
                    let ok = doc.subcorpus_index.is_some_and(|idx| group_matches[idx]);
                    if !ok {
                        mask[doc.store_index] = false;
                    }
                }
            }
        }
        masks.push(mask);
    }
    (masks, matched_any)
}

pub fn compile_query(query: &ParsedNgramsQuery, slice: &NgramsCorpusSlice) -> CompiledQuery {
    let vocab = slice.store.normalised_symbols();
    let mut slots = Vec::with_capacity(query.slots.len());
    let mut impossible = false;

    for slot in &query.slots {
        match slot {
            ParsedSlot::Gap => slots.push(CompiledSlot::Gap),
            ParsedSlot::Any => slots.push(CompiledSlot::Any),
            ParsedSlot::Terms(terms) => {
                let mut ids = Vec::new();
                for term in terms {
                    if term.is_wildcard {
                        let min_len = term.pattern.chars().filter(|&c| c != '*').count();
                        for (id, symbol) in vocab.iter().enumerate() {
                            if symbol.chars().count() >= min_len
                                && glob_matches(&term.pattern, symbol)
                            {
                                ids.push(id as u32);
                            }
                        }
                    } else if term.is_lemma {
                        if let (Some(lemmas), Some(lemma_index)) =
                            (&slice.lemmas, &slice.lemma_index)
                        {
                            ids.extend_from_slice(lemma_index.family_ids(&term.pattern, lemmas));
                        }
                    } else if let Some(id) = slice.store.concordance_symbol_id(&term.pattern, false)
                    {
                        ids.push(id);
                    }
                }
                let set = SymbolSet::from_ids(ids, vocab.len());
                if set.is_empty() {
                    impossible = true;
                }
                slots.push(CompiledSlot::Set(set));
            }
        }
    }

    let is_simple_pair = slots.len() == 2
        && !query.sentence_start
        && !query.sentence_end
        && query.scope_filters.is_empty()
        && matches!(
            (&slots[0], &slots[1]),
            (CompiledSlot::Set(_), CompiledSlot::Set(_))
        );
    let (pair_f1, pair_f2) = if is_simple_pair {
        match (&slots[0], &slots[1]) {
            (CompiledSlot::Set(a), CompiledSlot::Set(b)) => (
                a.total_postings(slice) as u64,
                b.total_postings(slice) as u64,
            ),
            _ => (0, 0),
        }
    } else {
        (0, 0)
    };

    CompiledQuery {
        slots,
        sentence_start: query.sentence_start,
        sentence_end: query.sentence_end,
        is_simple_pair,
        pair_f1,
        pair_f2,
        has_scope_filter: !query.scope_filters.is_empty(),
        impossible,
    }
}

/// Executes a single parsed query across one slice with its resolved document mask.
pub fn match_slice(
    query: &ParsedNgramsQuery,
    slice: &NgramsCorpusSlice,
    base_docs: Vec<bool>,
    no_matching_scope: bool,
) -> SliceHits {
    let mut base_tokens = 0u64;
    let mut base_texts = 0usize;
    for doc in &slice.docs {
        if base_docs[doc.store_index] {
            base_tokens += doc.token_count as u64;
            base_texts += 1;
        }
    }

    let requires_annotation = query.uses_lemma && slice.lemmas.is_none() && base_texts > 0;
    if query.invalid_reason.is_some()
        || requires_annotation
        || no_matching_scope
        || base_tokens == 0
    {
        return SliceHits {
            starts: Vec::new(),
            ends: Vec::new(),
            base_docs,
            base_tokens,
            base_texts,
            by_doc: Vec::new(),
            requires_annotation,
            no_matching_scope,
            pair_f1: 0,
            pair_f2: 0,
            is_simple_pair: false,
        };
    }

    let compiled = compile_query(query, slice);
    let (pair_f1, pair_f2) = if compiled.is_simple_pair {
        match (&compiled.slots[0], &compiled.slots[1]) {
            (CompiledSlot::Set(a), CompiledSlot::Set(b)) => (
                a.postings_in_base(slice, &base_docs) as u64,
                b.postings_in_base(slice, &base_docs) as u64,
            ),
            _ => (0, 0),
        }
    } else {
        (0, 0)
    };
    if compiled.impossible {
        return SliceHits {
            starts: Vec::new(),
            ends: Vec::new(),
            base_docs,
            base_tokens,
            base_texts,
            by_doc: Vec::new(),
            requires_annotation: false,
            no_matching_scope: false,
            pair_f1,
            pair_f2,
            is_simple_pair: compiled.is_simple_pair,
        };
    }

    let token_surfaces = slice.store.token_surface_ids();
    let surface_to_norm = slice.store.surface_to_normalised();
    let doc_of = slice.doc_of_token.as_slice();
    let total_tokens = token_surfaces.len();

    // Find the word-set slot with the fewest postings.
    let mut anchor_idx = 0usize;
    let mut min_postings = usize::MAX;
    for (idx, slot) in compiled.slots.iter().enumerate() {
        if let CompiledSlot::Set(set) = slot {
            let count = set.total_postings(slice);
            if count < min_postings {
                min_postings = count;
                anchor_idx = idx;
            }
        }
    }

    let mut min_dist = vec![0usize; compiled.slots.len()];
    let mut max_dist = vec![0usize; compiled.slots.len()];
    let mut d_min = 0usize;
    let mut d_max = 0usize;
    for (idx, slot) in compiled.slots.iter().enumerate() {
        min_dist[idx] = d_min;
        max_dist[idx] = d_max;
        match slot {
            CompiledSlot::Gap => {
                // Gap itself occupies 0..=4 intervening tokens; the next slot follows +1 after it.
                d_max += MAX_NGRAMS_GAP_WORDS;
            }
            CompiledSlot::Any | CompiledSlot::Set(_) => {
                d_min += 1;
                d_max += 1;
            }
        }
    }

    let has_gap = compiled
        .slots
        .iter()
        .any(|slot| matches!(slot, CompiledSlot::Gap));
    let mut starts = Vec::new();
    let mut ends = Vec::new();

    if !has_gap && min_postings <= total_tokens / 4 {
        // Direct exact-offset verification from the rarest anchor postings.
        let mut candidates = Vec::new();
        if let CompiledSlot::Set(set) = &compiled.slots[anchor_idx] {
            set.for_each_id(|sym_id| {
                for &pos in slice.store.postings_by_symbol_id(sym_id) {
                    let p = pos as usize;
                    if p < anchor_idx {
                        continue;
                    }
                    let start = p - anchor_idx;
                    let doc_idx = doc_of[p] as usize;
                    if !base_docs[doc_idx] {
                        continue;
                    }
                    let doc = &slice.docs[doc_idx];
                    let doc_start = doc.global_token_start as usize;
                    let doc_end = doc_start + doc.token_count as usize;
                    let end = start + compiled.slots.len() - 1;
                    if start < doc_start || end >= doc_end {
                        continue;
                    }
                    if compiled.sentence_start
                        && start > doc_start
                        && slice.store.token_break_after((start - 1) as u32) != TokenBreak::Sentence
                    {
                        continue;
                    }
                    if compiled.sentence_end
                        && slice.store.token_break_after(end as u32) != TokenBreak::Sentence
                    {
                        continue;
                    }
                    if matches_no_gap(
                        &compiled.slots,
                        start,
                        token_surfaces,
                        surface_to_norm,
                        slice,
                    ) {
                        candidates.push((start as u32, end as u32));
                    }
                }
            });
        }
        candidates.sort_unstable();
        candidates.dedup();
        starts.reserve(candidates.len());
        ends.reserve(candidates.len());
        for (s, e) in candidates {
            starts.push(s);
            ends.push(e);
        }
    } else if has_gap && min_postings <= total_tokens / 8 {
        // Deduplicate candidate start positions before running greedy left-to-right matching so
        // every beginning yields at most one match (its nearest continuation).
        let back_min = min_dist[anchor_idx];
        let back_max = max_dist[anchor_idx];
        let mut candidate_starts = Vec::new();
        if let CompiledSlot::Set(set) = &compiled.slots[anchor_idx] {
            set.for_each_id(|sym_id| {
                for &pos in slice.store.postings_by_symbol_id(sym_id) {
                    let p = pos as usize;
                    let doc_idx = doc_of[p] as usize;
                    if !base_docs[doc_idx] {
                        continue;
                    }
                    let doc_start = slice.docs[doc_idx].global_token_start as usize;
                    if p < doc_start + back_min {
                        continue;
                    }
                    let lo = p.saturating_sub(back_max).max(doc_start);
                    let hi = p - back_min;
                    for start in lo..=hi {
                        candidate_starts.push(start as u32);
                    }
                }
            });
        }
        candidate_starts.sort_unstable();
        candidate_starts.dedup();
        for start_u32 in candidate_starts {
            let start = start_u32 as usize;
            let doc_idx = doc_of[start] as usize;
            let doc = &slice.docs[doc_idx];
            let doc_start = doc.global_token_start as usize;
            let doc_end = doc_start + doc.token_count as usize;
            if compiled.sentence_start
                && start > doc_start
                && slice.store.token_break_after((start - 1) as u32) != TokenBreak::Sentence
            {
                continue;
            }
            if let Some(end) = match_from_greedy(
                &compiled.slots,
                0,
                start,
                doc_end,
                token_surfaces,
                surface_to_norm,
                slice,
            ) {
                if compiled.sentence_end
                    && slice.store.token_break_after(end as u32) != TokenBreak::Sentence
                {
                    continue;
                }
                starts.push(start_u32);
                ends.push(end as u32);
            }
        }
    } else {
        // Linear document scan for very frequent patterns (e.g. `*a*`).
        for doc in &slice.docs {
            if !base_docs[doc.store_index] {
                continue;
            }
            let doc_start = doc.global_token_start as usize;
            let doc_end = doc_start + doc.token_count as usize;
            for start in doc_start..doc_end {
                if compiled.sentence_start
                    && start > doc_start
                    && slice.store.token_break_after((start - 1) as u32) != TokenBreak::Sentence
                {
                    continue;
                }
                let matched_end = if has_gap {
                    match_from_greedy(
                        &compiled.slots,
                        0,
                        start,
                        doc_end,
                        token_surfaces,
                        surface_to_norm,
                        slice,
                    )
                } else {
                    let end = start + compiled.slots.len() - 1;
                    (end < doc_end
                        && matches_no_gap(
                            &compiled.slots,
                            start,
                            token_surfaces,
                            surface_to_norm,
                            slice,
                        ))
                    .then_some(end)
                };
                if let Some(end) = matched_end {
                    if compiled.sentence_end
                        && slice.store.token_break_after(end as u32) != TokenBreak::Sentence
                    {
                        continue;
                    }
                    starts.push(start as u32);
                    ends.push(end as u32);
                }
            }
        }
    }

    let mut by_doc: Vec<(usize, u64)> = Vec::new();
    for &start in &starts {
        let doc_idx = doc_of[start as usize] as usize;
        if let Some((last_doc, count)) = by_doc.last_mut()
            && *last_doc == doc_idx
        {
            *count += 1;
        } else {
            by_doc.push((doc_idx, 1));
        }
    }

    SliceHits {
        starts,
        ends,
        base_docs,
        base_tokens,
        base_texts,
        by_doc,
        requires_annotation: false,
        no_matching_scope: false,
        pair_f1,
        pair_f2,
        is_simple_pair: compiled.is_simple_pair,
    }
}

#[inline]
fn matches_no_gap(
    slots: &[CompiledSlot],
    start: usize,
    token_surfaces: &[u32],
    surface_to_norm: &[u32],
    slice: &NgramsCorpusSlice,
) -> bool {
    for (offset, slot) in slots.iter().enumerate() {
        let pos = start + offset;
        if offset > 0 && slice.store.token_break_after((pos - 1) as u32) != TokenBreak::Nothing {
            return false;
        }
        let norm_id = surface_to_norm[token_surfaces[pos] as usize];
        if !slot.matches(norm_id) {
            return false;
        }
    }
    true
}

/// Greedy left-to-right matcher returning the nearest valid inclusive end token index for `start`.
fn match_from_greedy(
    slots: &[CompiledSlot],
    slot_idx: usize,
    pos: usize,
    doc_end: usize,
    token_surfaces: &[u32],
    surface_to_norm: &[u32],
    slice: &NgramsCorpusSlice,
) -> Option<usize> {
    if pos >= doc_end {
        return None;
    }
    let norm_id = surface_to_norm[token_surfaces[pos] as usize];
    if !slots[slot_idx].matches(norm_id) {
        return None;
    }
    if slot_idx + 1 == slots.len() {
        return Some(pos);
    }
    if matches!(slots[slot_idx + 1], CompiledSlot::Gap) {
        let after_gap = slot_idx + 2;
        if after_gap >= slots.len() {
            return Some(pos);
        }
        for gap_words in 0..=MAX_NGRAMS_GAP_WORDS {
            let break_pos = pos + gap_words;
            if break_pos >= doc_end
                || slice.store.token_break_after(break_pos as u32) == TokenBreak::Sentence
            {
                return None;
            }
            let next_pos = break_pos + 1;
            if next_pos >= doc_end {
                return None;
            }
            if let Some(end) = match_from_greedy(
                slots,
                after_gap,
                next_pos,
                doc_end,
                token_surfaces,
                surface_to_norm,
                slice,
            ) {
                return Some(end);
            }
        }
        None
    } else {
        if slice.store.token_break_after(pos as u32) != TokenBreak::Nothing {
            return None;
        }
        match_from_greedy(
            slots,
            slot_idx + 1,
            pos + 1,
            doc_end,
            token_surfaces,
            surface_to_norm,
            slice,
        )
    }
}
