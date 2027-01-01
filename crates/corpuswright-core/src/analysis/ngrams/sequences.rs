//! Recurrent word-sequence counting (lengths 2..=5) with a byte-accounted cache.

use super::corpus::NgramsCorpusSlice;
use super::matcher::selection_mask;
use super::measures::deviation_of_proportions;
use crate::analysis::AnalysisDocumentSelection;
use crate::analysis::concordance::index::{IndexStore, TokenBreak};
use crate::analysis::shared::stopword_matches;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use ts_rs::TS;

/// Maximum resident bytes retained by the cached recurrent-sequence tables (64 MiB).
pub const DEFAULT_MAX_SEQUENCE_CACHE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NgramsSequenceSort {
    #[default]
    Count,
    Texts,
    Dp,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsSequenceQuery {
    pub selection: AnalysisDocumentSelection,
    pub length: u8,
    pub minimum_texts: usize,
    pub include_stopwords_only: bool,
    pub sort: NgramsSequenceSort,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsSequenceRow {
    pub text: String,
    #[ts(type = "number")]
    pub count: u64,
    pub texts: usize,
    pub dp: Option<f64>,
    pub random_dp: Option<f64>,
    /// Occurrences in each group, in the order of the groups.
    #[ts(type = "number[]")]
    pub group_counts: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NgramsSequenceResult {
    pub corpus_name: String,
    pub length: u8,
    pub total_sequences: usize,
    pub offset: usize,
    pub limit: usize,
    pub groups: Vec<String>,
    pub selected_texts: usize,
    #[ts(type = "number")]
    pub selected_tokens: u64,
    /// Tokens of the selected texts of each group.
    #[ts(type = "number[]")]
    pub group_tokens: Vec<u64>,
    pub rows: Vec<NgramsSequenceRow>,
}

/// One recurrent n-gram (`count >= 2`) retained inside the bounded cache.
#[derive(Debug, Clone)]
struct CachedSequence {
    /// First token position in `store` (length tokens follow with `TokenBreak::Nothing`).
    sample_pos: u32,
    count: u32,
    texts: u32,
    dp: f64,
    all_stopwords: bool,
}

#[derive(Debug)]
struct CachedLength {
    length: u8,
    entries: Vec<CachedSequence>,
    bytes: usize,
    last_used: u64,
}

/// Caches recurrent sequence tables for one corpus build and document selection.
#[derive(Debug, Default)]
pub struct NgramsSequenceCache {
    selection_key: Option<(String, Vec<bool>)>,
    lengths: HashMap<u8, CachedLength>,
    total_bytes: usize,
    max_bytes: usize,
    tick: u64,
}

impl NgramsSequenceCache {
    pub fn new() -> Self {
        Self::with_limit(DEFAULT_MAX_SEQUENCE_CACHE_BYTES)
    }

    pub fn with_limit(max_bytes: usize) -> Self {
        Self {
            selection_key: None,
            lengths: HashMap::new(),
            total_bytes: 0,
            max_bytes,
            tick: 0,
        }
    }

    pub fn clear(&mut self) {
        self.selection_key = None;
        self.lengths.clear();
        self.total_bytes = 0;
    }

    pub fn retained_bytes(&self) -> usize {
        self.total_bytes
    }

    pub fn query(
        &mut self,
        slice: &NgramsCorpusSlice,
        query: &NgramsSequenceQuery,
    ) -> NgramsSequenceResult {
        let n = query.length.clamp(2, 5);
        let allowed = selection_mask(slice, &query.selection);
        let key = (slice.id.clone(), allowed.clone());
        if self.selection_key.as_ref() != Some(&key) {
            self.clear();
            self.selection_key = Some(key);
        }
        self.tick += 1;
        let current_tick = self.tick;

        if !self.lengths.contains_key(&n) {
            let entries = compute_recurrent_sequences(slice, &allowed, n as usize);
            let bytes = entries.len() * std::mem::size_of::<CachedSequence>();
            while self.total_bytes.saturating_add(bytes) > self.max_bytes
                && let Some(oldest) = self
                    .lengths
                    .values()
                    .min_by_key(|entry| entry.last_used)
                    .map(|entry| entry.length)
            {
                if let Some(removed) = self.lengths.remove(&oldest) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
                }
            }
            if bytes <= self.max_bytes {
                self.total_bytes += bytes;
                self.lengths.insert(
                    n,
                    CachedLength {
                        length: n,
                        entries,
                        bytes,
                        last_used: current_tick,
                    },
                );
            } else {
                // Single length exceeds the cache limit: answer directly without retaining.
                return project_sequences(slice, &allowed, n, query, &entries);
            }
        }
        let cached = self.lengths.get_mut(&n).expect("entry inserted above");
        cached.last_used = current_tick;
        project_sequences(slice, &allowed, n, query, &cached.entries)
    }
}

fn project_sequences(
    slice: &NgramsCorpusSlice,
    allowed: &[bool],
    n: u8,
    query: &NgramsSequenceQuery,
    entries: &[CachedSequence],
) -> NgramsSequenceResult {
    let min_texts = query.minimum_texts.max(1);
    let mut picked: Vec<&CachedSequence> = entries
        .iter()
        .filter(|entry| {
            entry.texts as usize >= min_texts
                && (query.include_stopwords_only || !entry.all_stopwords)
        })
        .collect();

    match query.sort {
        NgramsSequenceSort::Count => picked.sort_unstable_by(|a, b| {
            b.count
                .cmp(&a.count)
                .then_with(|| b.texts.cmp(&a.texts))
                .then_with(|| a.sample_pos.cmp(&b.sample_pos))
        }),
        NgramsSequenceSort::Texts => picked.sort_unstable_by(|a, b| {
            b.texts
                .cmp(&a.texts)
                .then_with(|| b.count.cmp(&a.count))
                .then_with(|| a.sample_pos.cmp(&b.sample_pos))
        }),
        NgramsSequenceSort::Dp => picked.sort_unstable_by(|a, b| {
            a.dp.total_cmp(&b.dp)
                .then_with(|| b.count.cmp(&a.count))
                .then_with(|| a.sample_pos.cmp(&b.sample_pos))
        }),
    }

    let total_sequences = picked.len();
    let offset = query.offset.min(total_sequences);
    let limit = query.limit.clamp(1, 500);
    let page = &picked[offset..total_sequences.min(offset + limit)];

    let mut group_tokens = vec![0u64; slice.groups.len()];
    let mut selected_texts = 0;
    let mut selected_tokens = 0;
    for doc in &slice.docs {
        if allowed[doc.store_index] {
            selected_texts += 1;
            selected_tokens += doc.token_count as u64;
            if let Some(group_idx) = doc.subcorpus_index {
                group_tokens[group_idx] += doc.token_count as u64;
            }
        }
    }

    // Compute per-subcorpus counts for the returned page in one pass over the corpus.
    let token_surfaces = slice.store.token_surface_ids();
    let surface_to_norm = slice.store.surface_to_normalised();
    let norm_symbols = slice.store.normalised_symbols();
    let n_usize = n as usize;

    let mut page_lookup: HashMap<Vec<u32>, usize> = HashMap::with_capacity(page.len());
    let mut group_counts = vec![vec![0u64; slice.groups.len()]; page.len()];
    let mut texts = Vec::with_capacity(page.len());
    for (idx, entry) in page.iter().enumerate() {
        let start = entry.sample_pos as usize;
        let key: Vec<u32> = (0..n_usize)
            .map(|offset| surface_to_norm[token_surfaces[start + offset] as usize])
            .collect();
        let label = key
            .iter()
            .map(|&id| norm_symbols[id as usize].as_str())
            .collect::<Vec<_>>()
            .join(" ");
        texts.push(label);
        page_lookup.insert(key, idx);
    }

    if !page.is_empty() {
        let doc_of = slice.doc_of_token.as_slice();
        let mut key_buf = vec![0u32; n_usize];
        for doc in &slice.docs {
            if !allowed[doc.store_index] {
                continue;
            }
            let doc_start = doc.global_token_start as usize;
            let doc_end = doc_start + doc.token_count as usize;
            if doc.token_count as usize >= n_usize {
                let mut run = 0usize;
                for pos in doc_start..doc_end {
                    let norm_id = surface_to_norm[token_surfaces[pos] as usize];
                    if run < n_usize {
                        key_buf[run] = norm_id;
                        run += 1;
                    } else {
                        key_buf.rotate_left(1);
                        key_buf[n_usize - 1] = norm_id;
                    }
                    if run == n_usize {
                        let start = pos + 1 - n_usize;
                        if let Some(&idx) = page_lookup.get(&key_buf)
                            && let Some(group_idx) =
                                slice.docs[doc_of[start] as usize].subcorpus_index
                        {
                            group_counts[idx][group_idx] += 1;
                        }
                    }
                    if slice.store.token_break_after(pos as u32) != TokenBreak::Nothing {
                        run = 0;
                    }
                }
            }
        }
    }

    let mut random = super::super::dispersion_reference::RandomDispersion::new(
        slice
            .docs
            .iter()
            .filter(|doc| allowed[doc.store_index])
            .map(|doc| doc.token_count as u64),
    );
    let rows = page
        .iter()
        .enumerate()
        .map(|(idx, entry)| NgramsSequenceRow {
            text: std::mem::take(&mut texts[idx]),
            count: entry.count as u64,
            texts: entry.texts as usize,
            dp: Some(entry.dp),
            random_dp: random.mean(entry.count as u64),
            group_counts: std::mem::take(&mut group_counts[idx]),
        })
        .collect();

    NgramsSequenceResult {
        corpus_name: slice.name.clone(),
        length: n,
        total_sequences,
        offset,
        limit,
        groups: slice.groups.clone(),
        selected_texts,
        selected_tokens,
        group_tokens,
        rows,
    }
}

/// Counts every contiguous sequence of `n` word tokens (not crossing punctuation or sentence
/// breaks) that occurs at least twice, using a single pass of doc-ordered accumulation for exact
/// Gries DP.
fn compute_recurrent_sequences(
    slice: &NgramsCorpusSlice,
    allowed: &[bool],
    n: usize,
) -> Vec<CachedSequence> {
    let token_surfaces = slice.store.token_surface_ids();
    let surface_to_norm = slice.store.surface_to_normalised();
    let norm_symbols = slice.store.normalised_symbols();
    let total_base_tokens: u64 = slice
        .docs
        .iter()
        .filter(|doc| allowed[doc.store_index])
        .map(|doc| doc.token_count as u64)
        .sum();
    if total_base_tokens == 0 || n < 2 {
        return Vec::new();
    }

    let is_stop: Vec<bool> = norm_symbols
        .iter()
        .map(|symbol| stopword_matches(symbol, slice.language))
        .collect();

    let vocab_bits = (norm_symbols.len().max(1) as f64).log2().ceil() as u32;
    let can_pack_u128 = (n as u32) * vocab_bits.max(1) <= 128;

    if can_pack_u128 {
        count_packed(
            slice,
            allowed,
            n,
            vocab_bits.max(1),
            total_base_tokens,
            token_surfaces,
            surface_to_norm,
            &is_stop,
        )
    } else {
        count_slice(
            slice,
            allowed,
            n,
            total_base_tokens,
            token_surfaces,
            surface_to_norm,
            &is_stop,
        )
    }
}

struct SequenceStat {
    sample_pos: u32,
    count: u32,
    texts: u32,
    last_doc: u32,
    cur_doc_count: u32,
    dp_abs_sum: f64,
    dp_seen_share: f64,
}

#[allow(clippy::too_many_arguments)]
fn count_packed(
    slice: &NgramsCorpusSlice,
    allowed: &[bool],
    n: usize,
    bits: u32,
    total_base_tokens: u64,
    token_surfaces: &[u32],
    surface_to_norm: &[u32],
    is_stop: &[bool],
) -> Vec<CachedSequence> {
    let shift = bits;
    let mask: u128 = if n as u32 * shift >= 128 {
        u128::MAX
    } else {
        (1u128 << (n as u32 * shift)) - 1
    };

    // First pass: count occurrences and track sample_pos, texts, and stopword status.
    let mut stats: HashMap<u128, (u32, u32, u32, u32, bool)> = HashMap::new();
    let mut key: u128 = 0;
    for doc in &slice.docs {
        if !allowed[doc.store_index] {
            continue;
        }
        let doc_idx = doc.store_index as u32;
        let doc_start = doc.global_token_start as usize;
        let doc_end = doc_start + doc.token_count as usize;
        let mut run = 0usize;
        let mut stop_run = 0usize;
        for pos in doc_start..doc_end {
            let norm_id = surface_to_norm[token_surfaces[pos] as usize];
            key = ((key << shift) | norm_id as u128) & mask;
            run += 1;
            if is_stop[norm_id as usize] {
                stop_run += 1;
            } else {
                stop_run = 0;
            }
            if run >= n {
                let start = (pos + 1 - n) as u32;
                let entry = stats
                    .entry(key)
                    .or_insert((start, 0, 0, u32::MAX, stop_run >= n));
                entry.1 += 1;
                if entry.3 != doc_idx {
                    entry.3 = doc_idx;
                    entry.2 += 1;
                }
            }
            if slice.store.token_break_after(pos as u32) != TokenBreak::Nothing {
                run = 0;
                stop_run = 0;
            }
        }
    }

    // Retain only recurrent sequences (`count >= 2`) and assign compact IDs for DP pass.
    let mut kept_map: HashMap<u128, usize> = HashMap::new();
    let mut kept: Vec<SequenceStat> = Vec::new();
    let mut all_stops: Vec<bool> = Vec::new();
    for (k, (sample_pos, count, texts, _, all_stop)) in stats {
        if count >= 2 {
            let idx = kept.len();
            kept_map.insert(k, idx);
            kept.push(SequenceStat {
                sample_pos,
                count,
                texts,
                last_doc: u32::MAX,
                cur_doc_count: 0,
                dp_abs_sum: 0.0,
                dp_seen_share: 0.0,
            });
            all_stops.push(all_stop);
        }
    }
    if kept.is_empty() {
        return Vec::new();
    }

    // Second pass: exact unnormalised Gries DP in one linear scan.
    let t_f = total_base_tokens as f64;
    let mut key2: u128 = 0;
    for doc in &slice.docs {
        if !allowed[doc.store_index] {
            continue;
        }
        let doc_idx = doc.store_index as u32;
        let doc_start = doc.global_token_start as usize;
        let doc_end = doc_start + doc.token_count as usize;
        let mut run = 0usize;
        for pos in doc_start..doc_end {
            let norm_id = surface_to_norm[token_surfaces[pos] as usize];
            key2 = ((key2 << shift) | norm_id as u128) & mask;
            run += 1;
            if run >= n
                && let Some(&idx) = kept_map.get(&key2)
            {
                let st = &mut kept[idx];
                if st.last_doc != doc_idx {
                    if st.last_doc != u32::MAX {
                        let expected = slice.docs[st.last_doc as usize].token_count as f64 / t_f;
                        st.dp_abs_sum +=
                            (st.cur_doc_count as f64 / st.count as f64 - expected).abs();
                        st.dp_seen_share += expected;
                    }
                    st.last_doc = doc_idx;
                    st.cur_doc_count = 1;
                } else {
                    st.cur_doc_count += 1;
                }
            }
            if slice.store.token_break_after(pos as u32) != TokenBreak::Nothing {
                run = 0;
            }
        }
    }

    kept.into_iter()
        .enumerate()
        .map(|(idx, mut st)| {
            if st.last_doc != u32::MAX {
                let expected = slice.docs[st.last_doc as usize].token_count as f64 / t_f;
                st.dp_abs_sum += (st.cur_doc_count as f64 / st.count as f64 - expected).abs();
                st.dp_seen_share += expected;
            }
            let dp = (st.dp_abs_sum + (1.0 - st.dp_seen_share).max(0.0)) * 0.5;
            CachedSequence {
                sample_pos: st.sample_pos,
                count: st.count,
                texts: st.texts,
                dp,
                all_stopwords: all_stops[idx],
            }
        })
        .collect()
}

fn count_slice(
    slice: &NgramsCorpusSlice,
    allowed: &[bool],
    n: usize,
    total_base_tokens: u64,
    token_surfaces: &[u32],
    surface_to_norm: &[u32],
    is_stop: &[bool],
) -> Vec<CachedSequence> {
    type SliceEntry = (u32, bool, Vec<(u32, u64)>);
    let mut map: HashMap<Vec<u32>, SliceEntry> = HashMap::new();
    let mut buf = vec![0u32; n];
    for doc in &slice.docs {
        if !allowed[doc.store_index] {
            continue;
        }
        let doc_idx = doc.store_index as u32;
        let doc_start = doc.global_token_start as usize;
        let doc_end = doc_start + doc.token_count as usize;
        let mut run = 0usize;
        let mut stop_run = 0usize;
        for pos in doc_start..doc_end {
            let norm_id = surface_to_norm[token_surfaces[pos] as usize];
            if run < n {
                buf[run] = norm_id;
                run += 1;
            } else {
                buf.rotate_left(1);
                buf[n - 1] = norm_id;
            }
            if is_stop[norm_id as usize] {
                stop_run += 1;
            } else {
                stop_run = 0;
            }
            if run == n {
                let start = (pos + 1 - n) as u32;
                let entry = map
                    .entry(buf.clone())
                    .or_insert_with(|| (start, stop_run >= n, Vec::new()));
                if let Some((last, c)) = entry.2.last_mut()
                    && *last == doc_idx
                {
                    *c += 1;
                } else {
                    entry.2.push((doc_idx, 1));
                }
            }
            if slice.store.token_break_after(pos as u32) != TokenBreak::Nothing {
                run = 0;
                stop_run = 0;
            }
        }
    }

    let mut out = Vec::new();
    for (_, (sample_pos, all_stopwords, doc_counts)) in map {
        let count: u64 = doc_counts.iter().map(|(_, c)| *c).sum();
        if count < 2 {
            continue;
        }
        let dp = deviation_of_proportions(
            count,
            total_base_tokens,
            doc_counts
                .iter()
                .map(|&(d, c)| (c, slice.docs[d as usize].token_count as u64)),
        )
        .unwrap_or(0.0);
        out.push(CachedSequence {
            sample_pos,
            count: count as u32,
            texts: doc_counts.len() as u32,
            dp,
            all_stopwords,
        });
    }
    out
}
