//! Repeated, decision-only measurements of the frozen key word rule.

use super::*;
use rayon::prelude::*;
use serde_json::{Value, json};

/// Normalised vocabulary and merged document postings, reused across draws.
pub struct BenchmarkVocabulary {
    class: FrequencyTokenClass,
    names: Vec<String>,
    postings: Vec<Vec<(usize, u64)>>,
}

impl BenchmarkVocabulary {
    pub fn new(corpus: &AnalysisCorpus, class: FrequencyTokenClass) -> Self {
        let mut keys = BTreeMap::<String, Vec<Cell>>::new();
        for term in &corpus.surface_terms {
            let name = type_key(&term.token, true);
            if token_matches_class(&name, class) {
                keys.entry(name).or_default().extend(
                    term.document_counts
                        .iter()
                        .map(|&(text, count)| Cell { text, count }),
                );
            }
        }
        let mut names = Vec::new();
        let mut postings = vec![Vec::new(); corpus.document_count()];
        for (name, mut cells) in keys {
            if cells.iter().map(|c| c.count).sum::<u64>() < MIN_OCCURRENCES {
                continue;
            }
            cells.sort_unstable_by_key(|c| c.text);
            let mut merged: Vec<Cell> = Vec::with_capacity(cells.len());
            for cell in cells {
                if let Some(prior) = merged.last_mut().filter(|p| p.text == cell.text) {
                    prior.count += cell.count;
                } else {
                    merged.push(cell);
                }
            }
            if merged.len() < MIN_TEXTS {
                continue;
            }
            let id = names.len();
            names.push(name);
            for cell in merged {
                postings[cell.text].push((id, cell.count));
            }
        }
        Self {
            class,
            names,
            postings,
        }
    }

    pub fn token_class(&self) -> FrequencyTokenClass {
        self.class
    }

    fn prepare(&self, corpus: &AnalysisCorpus, query: &KeynessQuery) -> Result<Prepared, String> {
        let (a, na) = selected_document_mask(corpus, &query.a);
        let b = query.b.as_ref().map_or_else(
            || a.iter().map(|v| !v).collect::<Vec<_>>(),
            |b| selected_document_mask(corpus, b).0,
        );
        if a.iter().zip(&b).any(|(&a, &b)| a && b) {
            return Err("The two groups must not share texts.".into());
        }
        if na < 2 || b.iter().filter(|v| **v).count() < 2 {
            return Err("Each group needs at least two texts.".into());
        }
        let mut ids = Vec::new();
        let mut side = Vec::new();
        let mut lengths = Vec::new();
        let mut by_word = vec![Vec::<Cell>::new(); self.names.len()];
        for (id, &first) in a.iter().enumerate() {
            if first || b[id] {
                let index = ids.len();
                ids.push(id);
                side.push(first);
                lengths.push(corpus.documents[id].summary.token_count as f64);
                for &(word, count) in &self.postings[id] {
                    by_word[word].push(Cell { text: index, count });
                }
            }
        }
        let split = Split::new(&lengths, &side);
        if split.a.tokens == 0 || split.b.tokens == 0 {
            return Err("Each group needs tokens.".into());
        }
        let words = by_word
            .into_iter()
            .enumerate()
            .filter_map(|(i, cells)| {
                let total = cells.iter().map(|c| c.count).sum();
                (total >= MIN_OCCURRENCES && cells.len() >= MIN_TEXTS).then(|| Word {
                    name: self.names[i].clone(),
                    cells,
                    total,
                })
            })
            .collect();
        Ok(Prepared {
            ids,
            lengths,
            a: side,
            words,
        })
    }

    /// Rule f only. The full family is retained even when no fit is needed.
    pub fn measure(
        &self,
        corpus: &AnalysisCorpus,
        query: &KeynessQuery,
        plant_seed: u64,
        ratio: f64,
    ) -> Result<Value, String> {
        if !ratio.is_finite() || ratio < 1.0 {
            return Err("Invalid planted ratio".into());
        }
        let tick = std::time::Instant::now();
        let prepared = self.prepare(corpus, query)?;
        let split = Split::new(&prepared.lengths, &prepared.a);
        let prepare_seconds = tick.elapsed().as_secs_f64();
        // SplitMix64: selection and thinning use an independent, explicit seed.
        let mut state = plant_seed;
        let mut draw = || {
            state = state.wrapping_add(0x9e3779b97f4a7c15);
            let mut z = state;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
            z ^ (z >> 31)
        };
        let mut selected = vec![false; prepared.words.len()];
        if ratio > 1.0 && !selected.is_empty() {
            let mut indices: Vec<_> = (0..selected.len()).collect();
            let count = (indices.len() / 10).max(1);
            for i in 0..count {
                let range = (indices.len() - i) as u64;
                let cutoff = u64::MAX - u64::MAX % range;
                let mut value = draw();
                while value >= cutoff {
                    value = draw();
                }
                let j = i + (value % range) as usize;
                indices.swap(i, j);
                selected[indices[i]] = true;
            }
        }
        let band = |total: u64| usize::from(total >= 50) + usize::from(total >= 200);
        let mut planted = [0_usize; 3];
        let mut words = prepared.words;
        let raw_bands = words.iter().map(|w| band(w.total)).collect::<Vec<_>>();
        for (i, word) in words.iter_mut().enumerate() {
            if !selected[i] {
                continue;
            }
            planted[raw_bands[i]] += 1;
            for cell in &mut word.cells {
                if !prepared.a[cell.text] {
                    cell.count = (0..cell.count)
                        .filter(|_| (draw() >> 11) as f64 / 9007199254740992.0 < 1.0 / ratio)
                        .count() as u64;
                }
            }
            word.cells.retain(|c| c.count != 0);
            word.total = word.cells.iter().map(|c| c.count).sum();
        }
        let planting_seconds = tick.elapsed().as_secs_f64() - prepare_seconds;
        let evaluation = std::time::Instant::now();
        let tokens_a: Vec<_> = split.a_lengths.iter().map(|&x| x as u64).collect();
        let tokens_b: Vec<_> = split.b_lengths.iter().map(|&x| x as u64).collect();
        let interval = |cells: &[Cell], tokens: &[u64]| {
            if tokens.len() < MIN_INTERVAL_TEXTS {
                return None;
            }
            let mut counts = vec![0; tokens.len()];
            for cell in cells {
                counts[cell.text] = cell.count;
            }
            parts::rate(&counts, tokens)
        };
        let rows = words
            .par_iter()
            .enumerate()
            .filter(|(_, w)| w.total >= MIN_OCCURRENCES && w.cells.len() >= MIN_TEXTS)
            .map(|(i, word)| {
                let (a, b, ca, cb) = split.partition(word);
                let one_side = ca == 0 || cb == 0;
                let pe = ratio_interval_available(split.a.texts, split.b.texts)
                    .then(|| interval(&a, &tokens_a).zip(interval(&b, &tokens_b)))
                    .flatten()
                    .and_then(|(a, b)| parts::compare_p(&a, &b));
                let jackknife = pe.unwrap_or(1.0);
                // A raw p >= threshold cannot be rejected by BH or cause another rejection.
                // The family and the exact likelihood and direction of possible marks are unchanged.
                let fit = !one_side && jackknife < KEY_THRESHOLD;
                let (p, disagree) = if fit {
                    let (evidence, fa, fb, _) = split.fit(word, &a, &b, ca, cb);
                    (
                        jackknife.max(model::p_value(evidence)),
                        opposing_direction(ca, cb, split.a.tokens, split.b.tokens, fa, fb),
                    )
                } else {
                    (jackknife, false)
                };
                (
                    i,
                    p,
                    one_side,
                    disagree,
                    pe.is_some(),
                    fit,
                    (u128::from(ca) * u128::from(split.b.tokens))
                        .cmp(&(u128::from(cb) * u128::from(split.a.tokens))),
                )
            })
            .collect::<Vec<_>>();
        let evaluation_seconds = evaluation.elapsed().as_secs_f64();
        let adjust = std::time::Instant::now();
        let adjusted = model::adjust(&rows.iter().map(|r| r.1).collect::<Vec<_>>());
        let mut recovered = [0_usize; 3];
        let mut wrong_direction = [0_usize; 3];
        let mut equal_direction = [0_usize; 3];
        let (mut false_words, mut legacy) = (0, 0);
        let mut marked_words = Vec::new();
        for (r, q) in rows.iter().zip(adjusted) {
            if q >= KEY_THRESHOLD || r.2 {
                continue;
            }
            legacy += 1;
            if r.3 {
                continue;
            }
            marked_words.push(words[r.0].name.clone());
            if selected[r.0] {
                let band = raw_bands[r.0];
                recovered[band] += 1;
                wrong_direction[band] += usize::from(r.6.is_lt());
                equal_direction[band] += usize::from(r.6.is_eq());
            } else {
                false_words += 1;
            }
        }
        Ok(json!({
            "a_texts":split.a.texts,"b_texts":split.b.texts,"tested":rows.len(),
            "planted":planted,"one_side_eligible":rows.iter().filter(|r|r.2).count(),
            "interval_available":rows.iter().filter(|r|r.4).count(),
            "fits":rows.iter().filter(|r|r.5).count(),
            "marked_words":marked_words,
            "f":{"marked":marked_words.len(),"false":false_words,"recovered":recovered,
                 "one_side":0,"before_direction_filter":legacy,"wrong_direction":wrong_direction,
                 "equal_direction":equal_direction},
            "seconds_by_stage":{"prepare":prepare_seconds,"planting":planting_seconds,
                "evaluate":evaluation_seconds,"adjust":adjust.elapsed().as_secs_f64()}
        }))
    }
}
