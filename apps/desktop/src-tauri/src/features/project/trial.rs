//! Progressive preparation trials. Each selected page gets an independent
//! renderer; only the OCR process used by the normal extractor runs in the
//! parent. Images have a measured memory budget and never touch the project.

use super::{
    project_language_for_root,
    trial_worker::{TrialRequest, run_page},
    validated_project_root,
};
use crate::runtime::{cancellation::ActiveCancellation, sync::lock_recover};
use corpuswright_core::{
    project::batch::{FileBatchSource, file_batch_sources},
    sources::pdf::{
        ocr,
        recognition::{PageOrigin, PdfKind},
        tesseract::Tesseract,
        trial::{TrialPage, complete_trial_reading},
    },
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::PathBuf,
    sync::Mutex,
};
use tauri::{Emitter, Window, ipc::Response};

const IMAGE_BUDGET: usize = 64 * 1024 * 1024;
const SAMPLE_PAGES: usize = 12;
const TRIAL_WORKERS: usize = 3;

#[derive(Clone)]
struct Candidate {
    source_id: String,
    file_name: String,
    path: PathBuf,
    digest: String,
    page_index: usize,
}

// SplitMix64 after a fixed-seed FNV fold supplies a stable sample across
// launches and platforms without relying on iteration or arrival order.
fn sample_key(text: &str, page: usize) -> u64 {
    let mut value = 0xcbf29ce484222325u64 ^ 20261226;
    for byte in text.bytes().chain((page as u64).to_le_bytes()) {
        value = (value ^ u64::from(byte)).wrapping_mul(0x100000001b3);
    }
    value = value.wrapping_add(0x9e3779b97f4a7c15);
    value = (value ^ (value >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94d049bb133111eb);
    value ^ (value >> 31)
}

fn sample(sources: Vec<FileBatchSource>, ids: &HashSet<String>, kind: PdfKind) -> Vec<Candidate> {
    let mut groups = Vec::new();
    for item in sources {
        if !ids.contains(&item.source.id)
            || item
                .source
                .file_intake
                .as_ref()
                .is_some_and(|s| s.set_aside)
        {
            continue;
        }
        let Some(recognition) = item.recognition else {
            continue;
        };
        let effective = if recognition.measured.kind == PdfKind::Unreadable {
            PdfKind::Unreadable
        } else {
            recognition.moved_to.unwrap_or(recognition.measured.kind)
        };
        if effective != kind {
            continue;
        }
        let mut pages = recognition
            .measured
            .pages
            .iter()
            .enumerate()
            .filter(|(_, p)| matches!(p.origin, PageOrigin::Digital | PageOrigin::Scanned))
            .map(|(i, _)| i)
            .collect::<Vec<_>>();
        pages.sort_by_key(|&page| sample_key(&item.source.id, page));
        let candidates = pages
            .into_iter()
            .map(|page_index| Candidate {
                source_id: item.source.id.clone(),
                file_name: item.source.file_name.clone(),
                path: item.source.path.clone(),
                digest: recognition.digest.clone(),
                page_index,
            })
            .collect::<VecDeque<_>>();
        if !candidates.is_empty() {
            groups.push((sample_key(&item.source.id, 0), candidates))
        }
    }
    groups.sort_by_key(|g| g.0);
    let mut chosen = Vec::new();
    while chosen.len() < SAMPLE_PAGES {
        let previous = chosen.len();
        for (_, group) in &mut groups {
            if let Some(page) = group.pop_front() {
                chosen.push(page)
            }
            if chosen.len() == SAMPLE_PAGES {
                break;
            }
        }
        if previous == chosen.len() {
            break;
        }
    }
    chosen
}

#[derive(Default)]
struct TrialCache {
    root: PathBuf,
    readings: HashMap<String, Vec<u8>>,
    images: HashMap<String, Vec<u8>>,
    order: VecDeque<String>,
    image_bytes: usize,
}

impl TrialCache {
    fn project(&mut self, root: &std::path::Path) {
        if self.root != root {
            *self = Self {
                root: root.to_path_buf(),
                ..Default::default()
            }
        }
    }
    fn insert_image(&mut self, key: String, image: Vec<u8>) {
        if let Some(old) = self.images.remove(&key) {
            self.image_bytes -= old.capacity()
        }
        self.order.retain(|k| k != &key);
        if image.capacity() > IMAGE_BUDGET {
            return;
        }
        while self.image_bytes + image.capacity() > IMAGE_BUDGET {
            let Some(old) = self.order.pop_front() else {
                break;
            };
            if let Some(image) = self.images.remove(&old) {
                self.image_bytes -= image.capacity()
            }
        }
        self.image_bytes += image.capacity();
        self.order.push_back(key.clone());
        self.images.insert(key, image);
    }
    fn image(&mut self, key: &str) -> Option<Vec<u8>> {
        let image = self.images.get(key)?.clone();
        self.order.retain(|k| k != key);
        self.order.push_back(key.to_string());
        Some(image)
    }
}

#[derive(Default)]
pub(crate) struct FileTrialState {
    cancel: ActiveCancellation,
    cache: Mutex<TrialCache>,
}

#[derive(Clone, Serialize)]
pub(crate) struct TrialEvent {
    request_id: String,
    source_id: String,
    file_name: String,
    page_index: usize,
    image_key: String,
    reading: Option<TrialPage>,
    error: Option<String>,
    completed: usize,
    total: usize,
}

#[tauri::command(async)]
pub(crate) fn run_file_trial_command(
    window: Window,
    root_path: String,
    request_id: String,
    ids: Vec<String>,
    kind: PdfKind,
    width: u32,
    state: tauri::State<'_, FileTrialState>,
) -> Result<Vec<TrialEvent>, String> {
    let root = validated_project_root(&root_path)?;
    let language = project_language_for_root(&root)?;
    let engine = Tesseract::bundled(language).ok();
    let candidates = sample(file_batch_sources(&root)?, &ids.into_iter().collect(), kind);
    let total = candidates.len();
    lock_recover(&state.cache, "file trial cache").project(&root);
    state.cancel.run(|cancel| {
        let mut events = Vec::new();
        let mut pending = VecDeque::new();
        for candidate in candidates {
            let key = format!(
                "{}:{}:{}:{}:{}",
                candidate.source_id,
                candidate.digest,
                candidate.page_index,
                width,
                language.code()
            );
            let cached = {
                let cache = lock_recover(&state.cache, "file trial cache");
                cache
                    .readings
                    .get(&key)
                    .and_then(|bytes| serde_json::from_slice::<TrialPage>(bytes).ok())
                    .map(|reading| (reading, cache.images.contains_key(&key)))
            };
            if let Some((reading, true)) = cached {
                let event = TrialEvent {
                    request_id: request_id.clone(),
                    source_id: candidate.source_id,
                    file_name: candidate.file_name,
                    page_index: candidate.page_index,
                    image_key: key,
                    reading: Some(reading),
                    error: None,
                    completed: events.len() + 1,
                    total,
                };
                let _ = window.emit("file-trial-page", &event);
                events.push(event);
            } else {
                pending.push_back((candidate, key, cached.map(|(reading, _)| reading)));
            }
        }
        let pending = Mutex::new(pending);
        std::thread::scope(|scope| {
            let (send, receive) = std::sync::mpsc::channel();
            for _ in 0..TRIAL_WORKERS {
                let send = send.clone();
                let pending = &pending;
                let engine = engine.as_ref();
                scope.spawn(move || {
                    loop {
                        if cancel.is_cancelled() {
                            break;
                        }
                        let Some((candidate, key, previous)) =
                            lock_recover(pending, "file trial queue").pop_front()
                        else {
                            break;
                        };
                        let request = TrialRequest {
                            path: candidate.path.clone(),
                            page_index: candidate.page_index,
                            width,
                            need_ocr: engine.is_some() && previous.is_none(),
                            resource_dir: ocr::configured_ocr_resource_dir(),
                        };
                        let result = run_page(&request, cancel).map(|rendered| {
                            if let Some(page) = previous {
                                (page, rendered.png)
                            } else {
                                let image = complete_trial_reading(rendered, engine, cancel);
                                (image.page, image.png)
                            }
                        });
                        if send.send((candidate, key, result)).is_err() {
                            break;
                        }
                    }
                });
            }
            drop(send);
            for (candidate, key, result) in receive {
                if cancel.is_cancelled() {
                    continue;
                }
                let (reading, error) = match result {
                    Ok((reading, png)) => {
                        let metadata = serde_json::to_vec(&reading).map_err(|e| e.to_string())?;
                        let mut cache = lock_recover(&state.cache, "file trial cache");
                        if cache.root != root {
                            continue;
                        }
                        cache.readings.insert(key.clone(), metadata);
                        cache.insert_image(key.clone(), png);
                        (Some(reading), None)
                    }
                    Err(error) => (None, Some(error)),
                };
                let event = TrialEvent {
                    request_id: request_id.clone(),
                    source_id: candidate.source_id,
                    file_name: candidate.file_name,
                    page_index: candidate.page_index,
                    image_key: key,
                    reading,
                    error,
                    completed: events.len() + 1,
                    total,
                };
                let _ = window.emit("file-trial-page", &event);
                events.push(event);
            }
            Ok::<(), String>(())
        })?;
        cancel.check().map_err(|e| e.to_string())?;
        Ok(events)
    })
}

#[tauri::command]
pub(crate) fn cancel_file_trial_command(state: tauri::State<'_, FileTrialState>) {
    state.cancel.cancel();
}

#[tauri::command(async)]
pub(crate) fn file_trial_image_command(
    key: String,
    state: tauri::State<'_, FileTrialState>,
) -> Result<Response, String> {
    lock_recover(&state.cache, "file trial cache")
        .image(&key)
        .map(Response::new)
        .ok_or_else(|| "Trial page image is no longer available.".to_owned())
}

#[tauri::command]
pub(crate) fn file_trial_memory_command(state: tauri::State<'_, FileTrialState>) -> usize {
    lock_recover(&state.cache, "file trial cache").image_bytes
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn image_cache_counts_capacity_and_evicts_least_recent_image() {
        let mut cache = TrialCache::default();
        cache.insert_image("first".into(), Vec::with_capacity(40 * 1024 * 1024));
        cache.insert_image("second".into(), Vec::with_capacity(30 * 1024 * 1024));
        assert!(!cache.images.contains_key("first"));
        assert!(cache.images.contains_key("second"));
        assert_eq!(cache.image_bytes, 30 * 1024 * 1024);
        assert!(cache.image_bytes <= IMAGE_BUDGET);
    }
    #[test]
    fn stable_sampling_hash_is_deterministic_and_spreads_pages() {
        let keys = (0..12)
            .map(|i| sample_key("test-source", i))
            .collect::<HashSet<_>>();
        assert_eq!(keys.len(), 12);
        assert_eq!(sample_key("test-source", 3), sample_key("test-source", 3));
    }
}
