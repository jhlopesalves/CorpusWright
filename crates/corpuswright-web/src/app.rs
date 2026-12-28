//! Project and Prepare workspace runtime shared by native parity fixtures and WebAssembly.

use crate::{Workspace, argument, value};
use corpuswright_core::corpus::DocumentRecord;
use corpuswright_core::corpus::preview::{
    PreviewOptions, preview_file_with_config, preview_files_with_config, preview_processed_files,
};
use corpuswright_core::corpus::search::search_corpus;
use corpuswright_core::corpus::word_count::count_words_for_record;
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::project::exclusions::bind_project_preparation;
use corpuswright_core::project::intake::inspect_project_intake;
use corpuswright_core::project::manifest::{
    ProjectSourceInventoryState, confirm_project_source_files_import,
    confirm_project_source_folder_import, create_corpus_project, fast_import_project_source_files,
    fast_import_project_source_folder, initialise_folder_as_corpus_project,
    load_project_source_records, open_corpus_project,
    query_project_source_selection_action_summary, query_project_sources,
    review_project_source_files_import, review_project_source_folder_import,
    upgrade_project_language, validated_project_root,
};
use corpuswright_core::project::sources::{
    ProjectSource, ProjectSourceKind, ProjectSourcePreviewItem, ProjectSourcePreviewViewport,
    ProjectSourceQuery, ProjectSourceSelectionDescriptor, ProjectSourceStatus,
};
use corpuswright_core::project::suspension::SuspendedProjectSources;
use corpuswright_core::sources::cache::{
    DocumentTextMode, ExtractionCache, document_text_for_record,
};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[derive(Debug, Clone, Serialize)]
pub struct EmittedEvent {
    pub event: String,
    pub payload: Value,
}

pub struct AppWorkspace {
    inventory: ProjectSourceInventoryState,
    suspended: SuspendedProjectSources,
    cache: ExtractionCache,
    records: Vec<DocumentRecord>,
    corpus_root: Option<PathBuf>,
    corpus_version: u64,
    analysis: Workspace,
    events: Vec<EmittedEvent>,
}

impl Default for AppWorkspace {
    fn default() -> Self {
        Self::new()
    }
}

impl AppWorkspace {
    pub fn new() -> Self {
        Self {
            inventory: ProjectSourceInventoryState::new(),
            suspended: SuspendedProjectSources::new(),
            cache: ExtractionCache::new(),
            records: Vec::new(),
            corpus_root: None,
            corpus_version: 0,
            analysis: Workspace::new("en").expect("english language is valid"),
            events: Vec::new(),
        }
    }

    pub fn take_events(&mut self) -> Vec<EmittedEvent> {
        std::mem::take(&mut self.events)
    }

    pub fn read_document_text(
        &self,
        source_path: &Path,
        cleaning_config: &CleaningConfig,
        processed: bool,
    ) -> Result<String, String> {
        let record = self
            .records
            .iter()
            .find(|record| record.source_path == source_path)
            .ok_or_else(|| "Text is not in the current corpus.".to_string())?;
        let mode = if processed {
            DocumentTextMode::Processed
        } else {
            DocumentTextMode::Original
        };
        document_text_for_record(record, cleaning_config, mode, Some(&self.cache))
            .map(|doc| doc.text)
    }

    fn emit<T: Serialize>(&mut self, event: &str, payload: T) {
        if let Ok(payload) = serde_json::to_value(payload) {
            self.events.push(EmittedEvent {
                event: event.to_string(),
                payload,
            });
        }
    }

    fn clear_corpus(&mut self) {
        self.suspended.clear();
        self.cache.clear();
        self.records.clear();
        self.corpus_root = None;
    }

    fn check_corpus_version(&self, corpus_version: u64) -> Result<(), String> {
        if self.corpus_version != corpus_version {
            return Err("Corpus has changed. Refresh before continuing.".to_string());
        }
        Ok(())
    }

    fn records_for_indices(
        &self,
        indices: &[usize],
        corpus_version: u64,
    ) -> Result<Vec<DocumentRecord>, String> {
        self.check_corpus_version(corpus_version)?;
        let mut selected = Vec::with_capacity(indices.len());
        for &index in indices {
            let record = self
                .records
                .get(index)
                .ok_or_else(|| "Selected text is not in the current corpus.".to_string())?;
            selected.push(record.clone());
        }
        Ok(selected)
    }

    fn records_for_paths(
        &self,
        paths: &[PathBuf],
        corpus_version: u64,
    ) -> Result<Vec<DocumentRecord>, String> {
        self.check_corpus_version(corpus_version)?;
        let by_path: HashMap<&Path, &DocumentRecord> = self
            .records
            .iter()
            .map(|record| (record.source_path.as_path(), record))
            .collect();
        let mut selected = Vec::with_capacity(paths.len());
        for path in paths {
            if let Some(record) = by_path.get(path.as_path()) {
                selected.push((*record).clone());
            }
        }
        Ok(selected)
    }

    fn record_for_path(
        &self,
        path: &Path,
        corpus_version: u64,
    ) -> Result<Option<DocumentRecord>, String> {
        self.check_corpus_version(corpus_version)?;
        Ok(self
            .records
            .iter()
            .find(|record| record.source_path == path)
            .cloned())
    }

    fn records_window(
        &self,
        offset: usize,
        limit: usize,
        corpus_version: u64,
    ) -> Result<(Vec<DocumentRecord>, usize), String> {
        self.check_corpus_version(corpus_version)?;
        let total = self.records.len();
        let slice = self
            .records
            .iter()
            .skip(offset)
            .take(limit)
            .cloned()
            .collect();
        Ok((slice, total))
    }

    fn preparation_records(&self, args: &Value) -> Result<Vec<DocumentRecord>, String> {
        let corpus_version: u64 = argument(args, "corpusVersion")?;
        let root_path: Option<String> = opt_argument(args, "rootPath")?;
        let all_matching_query: Option<String> = opt_argument(args, "allMatchingQuery")?;
        let source_paths: Option<Vec<String>> = opt_argument(args, "sourcePaths")?;
        let indices: Option<Vec<usize>> = opt_argument(args, "indices")?;

        if let (Some(root_path), Some(selection_query)) = (root_path, all_matching_query) {
            let excluded_source_ids: Vec<String> =
                opt_argument(args, "excludedSourceIds")?.unwrap_or_default();
            let root = validated_project_root(&root_path)?;
            let paths =
                self.inventory
                    .matching_paths(&root, &selection_query, &excluded_source_ids)?;
            self.records_for_paths(&paths, corpus_version)
        } else if let Some(paths) = source_paths {
            let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
            self.records_for_paths(&paths, corpus_version)
        } else if let Some(indices) = indices {
            self.records_for_indices(&indices, corpus_version)
        } else {
            self.check_corpus_version(corpus_version)?;
            Ok(self.records.clone())
        }
    }

    pub fn command(&mut self, name: &str, args: &Value, built_at: &str) -> Result<Value, String> {
        match name {
            "set_window_titlebar_color"
            | "cancel_analysis_build_command"
            | "cancel_pdf_intake_materialization_command"
            | "cancel_repeated_artifacts_command" => Ok(Value::Null),

            "inspect_project_intake_command" => {
                value(inspect_project_intake(argument(args, "paths")?)?)
            }
            "create_corpus_project_command" => {
                value(create_corpus_project(argument(args, "request")?)?)
            }
            "open_corpus_project_command" => {
                value(open_corpus_project(&argument::<String>(args, "path")?)?)
            }
            "initialise_folder_as_corpus_project_command" => value(
                initialise_folder_as_corpus_project(argument(args, "request")?)?,
            ),
            "upgrade_project_language_command" => value(upgrade_project_language(
                &argument::<String>(args, "path")?,
                argument(args, "language")?,
            )?),
            "query_project_sources_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let query = ProjectSourceQuery {
                    query: argument(args, "query")?,
                    status_filter: opt_argument(args, "statusFilter")?,
                    kind_filter: opt_argument(args, "kindFilter")?,
                    offset: argument(args, "offset")?,
                    limit: argument(args, "limit")?,
                };
                value(query_project_sources(&self.inventory, &root_path, query)?)
            }
            "query_project_source_selection_action_summary_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let selection: ProjectSourceSelectionDescriptor = argument(args, "selection")?;
                value(query_project_source_selection_action_summary(
                    &self.inventory,
                    &root_path,
                    &selection,
                )?)
            }
            "fast_import_project_source_files_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let paths: Vec<String> = argument(args, "paths")?;
                let mut progress_events = Vec::new();
                let result =
                    fast_import_project_source_files(&self.inventory, &root_path, paths, |p| {
                        progress_events.push(p);
                    })?;
                for progress in progress_events {
                    self.emit("project-source-import-progress", progress);
                }
                value(result)
            }
            "fast_import_project_source_folder_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let folder_path: String = argument(args, "folderPath")?;
                let mut progress_events = Vec::new();
                let result = fast_import_project_source_folder(
                    &self.inventory,
                    &root_path,
                    &folder_path,
                    |p| {
                        progress_events.push(p);
                    },
                )?;
                for progress in progress_events {
                    self.emit("project-source-import-progress", progress);
                }
                value(result)
            }
            "review_project_source_files_import_command" => {
                value(review_project_source_files_import(
                    &argument::<String>(args, "rootPath")?,
                    argument(args, "paths")?,
                )?)
            }
            "review_project_source_folder_import_command" => {
                value(review_project_source_folder_import(
                    &argument::<String>(args, "rootPath")?,
                    &argument::<String>(args, "folderPath")?,
                )?)
            }
            "confirm_project_source_files_import_command" => {
                value(confirm_project_source_files_import(
                    &argument::<String>(args, "rootPath")?,
                    argument(args, "paths")?,
                    argument(args, "pdfHandlingOverrides")?,
                )?)
            }
            "confirm_project_source_folder_import_command" => {
                value(confirm_project_source_folder_import(
                    &argument::<String>(args, "rootPath")?,
                    &argument::<String>(args, "folderPath")?,
                    argument(args, "pdfHandlingOverrides")?,
                )?)
            }
            "remove_project_source_selection_command" => value(self.suspended.remove_selection(
                &argument::<String>(args, "rootPath")?,
                argument(args, "session")?,
                argument(args, "allMatching")?,
                argument(args, "query")?,
                argument(args, "ids")?,
                argument(args, "excludedIds")?,
                &self.inventory,
            )?),
            "restore_project_sources_command" => value(self.suspended.restore(
                &argument::<String>(args, "rootPath")?,
                argument(args, "session")?,
                &self.inventory,
            )?),
            "load_project_source_records_command" => {
                let root_path: String = argument(args, "rootPath")?;
                self.cache.clear();
                let report = match load_project_source_records(&root_path) {
                    Ok(report) => report,
                    Err(error) => {
                        self.records.clear();
                        self.corpus_root = None;
                        return Err(error);
                    }
                };
                if let Err(error) =
                    bind_project_preparation(&report.root, &report.files, &self.cache, None)
                {
                    self.records.clear();
                    self.corpus_root = None;
                    return Err(error);
                }
                self.corpus_version = self.corpus_version.saturating_add(1);
                let record_count = report.files.len();
                self.corpus_root = Some(report.root);
                self.records = report.files;
                Ok(json!({
                    "summary": report.summary,
                    "corpusVersion": self.corpus_version,
                    "recordCount": record_count,
                }))
            }
            "clear_corpus_command" => {
                self.clear_corpus();
                Ok(Value::Null)
            }
            "preview_files_command" => {
                let indices: Vec<usize> = argument(args, "indices")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let max_chars_per_file = preview_char_limit_for_explicit_selection(
                    indices.len(),
                    opt_argument(args, "maxCharsPerFile")?,
                );
                let include_paths: bool = argument(args, "includePaths")?;
                let max_files: Option<usize> = opt_argument(args, "maxFiles")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let records = self.records_for_indices(&indices, corpus_version)?;
                let options = PreviewOptions {
                    max_chars_per_file,
                    include_paths,
                    max_files,
                };
                value(
                    preview_files_with_config(
                        &records,
                        &options,
                        &cleaning_config,
                        Some(&self.cache),
                    )
                    .map_err(|error| format!("{error:?}"))?,
                )
            }
            "preview_processed_files_command" => {
                let indices: Vec<usize> = argument(args, "indices")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let max_chars_per_file = preview_char_limit_for_explicit_selection(
                    indices.len(),
                    opt_argument(args, "maxCharsPerFile")?,
                );
                let include_paths: bool = argument(args, "includePaths")?;
                let max_files: Option<usize> = opt_argument(args, "maxFiles")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let records = self.records_for_indices(&indices, corpus_version)?;
                let options = PreviewOptions {
                    max_chars_per_file,
                    include_paths,
                    max_files,
                };
                value(
                    preview_processed_files(
                        &records,
                        &options,
                        &cleaning_config,
                        Some(&self.cache),
                    )
                    .map_err(|error| format!("{error:?}"))?,
                )
            }
            "read_project_source_preview_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let source_id: String = argument(args, "sourceId")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let processed: bool = argument(args, "processed")?;
                let max_chars: usize = argument(args, "maxChars")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let root = validated_project_root(&root_path)?;
                let source = self
                    .inventory
                    .source_by_id(&root, &source_id)?
                    .ok_or_else(|| "The selected project source no longer exists.".to_string())?;
                let record = self
                    .record_for_path(&source.path, corpus_version)?
                    .ok_or_else(|| "The selected project source is not loaded.".to_string())?;
                let options = PreviewOptions {
                    max_chars_per_file: Some(max_chars.clamp(1, 250_000)),
                    include_paths: true,
                    max_files: Some(1),
                };
                let records = [record];
                if processed {
                    value(
                        preview_processed_files(
                            &records,
                            &options,
                            &cleaning_config,
                            Some(&self.cache),
                        )
                        .map_err(|error| format!("{error:?}"))?,
                    )
                } else {
                    value(
                        preview_files_with_config(
                            &records,
                            &options,
                            &cleaning_config,
                            Some(&self.cache),
                        )
                        .map_err(|error| format!("{error:?}"))?,
                    )
                }
            }
            "query_selected_source_preview_viewport_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let selection: ProjectSourceSelectionDescriptor = argument(args, "selection")?;
                let viewport_start: usize = argument(args, "viewportStart")?;
                let viewport_size: usize = argument(args, "viewportSize")?;
                let preview_text_cap: Option<usize> = opt_argument(args, "previewTextCap")?;
                let processed: bool = argument(args, "processed")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let root = validated_project_root(&root_path)?;
                let max_chars_per_file =
                    preview_char_limit_for_project_selection(&selection, preview_text_cap);
                let viewport = self.inventory.selection_viewport(
                    &root,
                    &selection,
                    viewport_start,
                    viewport_size,
                )?;
                let options = PreviewOptions {
                    max_chars_per_file,
                    include_paths: true,
                    max_files: Some(1),
                };
                let mut items = Vec::with_capacity(viewport.items.len());
                for source in viewport.items {
                    let can_preview = project_source_has_previewable_text(&source);
                    let (preview, preview_error) = if can_preview {
                        match self.record_for_path(&source.path, corpus_version)? {
                            Some(record) => {
                                let result = if processed {
                                    preview_processed_files(
                                        std::slice::from_ref(&record),
                                        &options,
                                        &cleaning_config,
                                        Some(&self.cache),
                                    )
                                    .map(|combined| combined.files.into_iter().next())
                                } else {
                                    preview_file_with_config(
                                        &record,
                                        &options,
                                        &cleaning_config,
                                        Some(&self.cache),
                                    )
                                    .map(Some)
                                };
                                match result {
                                    Ok(preview) => (preview, None),
                                    Err(error) => (None, Some(format!("{error:?}"))),
                                }
                            }
                            None => (
                                None,
                                Some("The selected project source is not loaded.".to_string()),
                            ),
                        }
                    } else {
                        (None, None)
                    };
                    items.push(ProjectSourcePreviewItem {
                        source,
                        preview,
                        preview_error,
                    });
                }
                value(ProjectSourcePreviewViewport {
                    total_selected: viewport.total_selected,
                    viewport_start: viewport.viewport_start,
                    viewport_size: viewport.viewport_size,
                    items,
                })
            }
            "search_corpus_command" => {
                let records = self.preparation_records(args)?;
                let query: String = argument(args, "query")?;
                let is_processed: bool = argument(args, "isProcessed")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let max_hits: usize = argument(args, "maxHits")?;
                value(search_corpus(
                    &records,
                    &query,
                    is_processed,
                    &cleaning_config,
                    max_hits,
                    Some(&self.cache),
                )?)
            }
            "compute_word_count_command" => {
                let indices: Vec<usize> = argument(args, "indices")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let records = self.records_for_indices(&indices, corpus_version)?;
                let scoped = self.cache.for_preparation(&cleaning_config)?;
                let mut total_words = 0u64;
                let mut skipped_ocr_mode = false;
                for record in &records {
                    let outcome = count_words_for_record(record, &cleaning_config, Some(&scoped))?;
                    total_words += outcome.count as u64;
                    skipped_ocr_mode |= outcome.skipped_ocr_mode;
                }
                Ok(json!({
                    "totalWords": total_words,
                    "skippedOcrMode": skipped_ocr_mode,
                }))
            }
            "compute_word_count_window_command" => {
                let offset: usize = argument(args, "offset")?;
                let limit: usize = argument(args, "limit")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let (records, total_count) =
                    self.records_window(offset, limit.min(1_000), corpus_version)?;
                let scoped = self.cache.for_preparation(&cleaning_config)?;
                let mut total_words = 0u64;
                let mut skipped_ocr_mode = false;
                for record in &records {
                    let outcome = count_words_for_record(record, &cleaning_config, Some(&scoped))?;
                    total_words += outcome.count as u64;
                    skipped_ocr_mode |= outcome.skipped_ocr_mode;
                }
                Ok(json!({
                    "totalWords": total_words,
                    "skippedOcrMode": skipped_ocr_mode,
                    "processedCount": records.len(),
                    "totalCount": total_count,
                }))
            }
            _ => self.analysis.command(name, args, built_at),
        }
    }
}

fn opt_argument<T: serde::de::DeserializeOwned>(
    args: &Value,
    name: &str,
) -> Result<Option<T>, String> {
    match args.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(raw) => serde_json::from_value(raw.clone())
            .map(Some)
            .map_err(|error| format!("{name}: {error}")),
    }
}

fn preview_char_limit_for_explicit_selection(
    selected_count: usize,
    requested_limit: Option<usize>,
) -> Option<usize> {
    if selected_count == 1 {
        None
    } else {
        Some(requested_limit.unwrap_or(5_000).max(1))
    }
}

fn preview_char_limit_for_project_selection(
    selection: &ProjectSourceSelectionDescriptor,
    requested_limit: Option<usize>,
) -> Option<usize> {
    if !selection.all_matching && selection.ids.len() == 1 {
        None
    } else {
        Some(requested_limit.unwrap_or(2_000).clamp(1, 10_000))
    }
}

fn project_source_has_previewable_text(source: &ProjectSource) -> bool {
    source.kind != ProjectSourceKind::Unknown
        && source.status != ProjectSourceStatus::Failed
        && (source.kind != ProjectSourceKind::Pdf
            || matches!(
                source.status,
                ProjectSourceStatus::TextExtracted
                    | ProjectSourceStatus::TextExtractedWithWarnings
                    | ProjectSourceStatus::Processed
                    | ProjectSourceStatus::ProcessedWithWarnings
            ))
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub struct BrowserAppWorkspace {
    inner: AppWorkspace,
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl BrowserAppWorkspace {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: AppWorkspace::new(),
        }
    }

    pub fn clear_fs(&mut self) {
        corpuswright_core::support::fs::memory::clear();
        self.inner = AppWorkspace::new();
    }

    pub fn seed_file(&self, path: &str, bytes: &[u8]) {
        corpuswright_core::support::fs::memory::seed_file(Path::new(path), bytes.to_vec());
    }

    pub fn read_file(&self, path: &str) -> Result<Vec<u8>, JsValue> {
        corpuswright_core::support::fs::memory::get_file(Path::new(path))
            .ok_or_else(|| JsValue::from_str(&format!("File not found: {path}")))
    }

    pub fn remove_tree_clean(&self, prefix: &str) {
        corpuswright_core::support::fs::memory::remove_tree_clean(Path::new(prefix));
    }

    /// Removes the files of texts that were taken out of the project before it was closed. Nothing
    /// can restore them any more. A project that does not have all its files is left as it is.
    pub fn remove_files_left(&self, root: &str) -> Result<usize, JsValue> {
        use corpuswright_core::project::sources::load_project_source_manifest;
        use corpuswright_core::support::fs;
        use std::collections::HashSet;
        let root = Path::new(root);
        let sources = load_project_source_manifest(root)
            .map_err(|error| JsValue::from_str(&error))?
            .sources;
        let kept: HashSet<PathBuf> = sources
            .into_iter()
            .map(|source| root.join(source.path))
            .collect();
        let files = fs::memory::list_files(&root.join("sources"));
        if files.iter().filter(|file| kept.contains(*file)).count() < kept.len() {
            return Ok(0);
        }
        let left: Vec<_> = files.iter().filter(|file| !kept.contains(*file)).collect();
        for file in &left {
            fs::remove_file(file).map_err(|error| JsValue::from_str(&error.to_string()))?;
        }
        Ok(left.len())
    }

    pub fn list_files(&self, prefix: &str) -> String {
        let files: Vec<String> =
            corpuswright_core::support::fs::memory::list_files(Path::new(prefix))
                .into_iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
        serde_json::to_string(&files).unwrap_or_else(|_| "[]".to_string())
    }

    pub fn take_dirty_paths(&self) -> String {
        let entries: Vec<Value> = corpuswright_core::support::fs::memory::take_dirty()
            .into_iter()
            .map(|(path, exists)| {
                json!({
                    "path": path.to_string_lossy(),
                    "exists": exists,
                })
            })
            .collect();
        serde_json::to_string(&entries).unwrap_or_else(|_| "[]".to_string())
    }

    /// The number and the size of the files below a path.
    pub fn usage(&self, prefix: &str) -> String {
        use corpuswright_core::support::fs;
        let files = fs::memory::list_files(Path::new(prefix));
        let bytes: u64 = files
            .iter()
            .filter_map(|path| fs::metadata(path).ok())
            .map(|file| file.len)
            .sum();
        json!({ "files": files.len(), "bytes": bytes }).to_string()
    }

    pub fn take_events(&mut self) -> String {
        serde_json::to_string(&self.inner.take_events()).unwrap_or_else(|_| "[]".to_string())
    }

    pub fn read_document_text(
        &self,
        source_path: &str,
        cleaning_config_json: &str,
        processed: bool,
    ) -> Result<String, JsValue> {
        let config: CleaningConfig = serde_json::from_str(cleaning_config_json)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        self.inner
            .read_document_text(Path::new(source_path), &config, processed)
            .map_err(|e| JsValue::from_str(&e))
    }

    pub fn command(
        &mut self,
        name: &str,
        arguments: &str,
        built_at: &str,
    ) -> Result<String, JsValue> {
        let args: Value = serde_json::from_str(arguments)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        self.inner
            .command(name, &args, built_at)
            .and_then(|value| serde_json::to_string(&value).map_err(|error| error.to_string()))
            .map_err(|error| JsValue::from_str(&error))
    }
}

#[cfg(target_arch = "wasm32")]
impl Default for BrowserAppWorkspace {
    fn default() -> Self {
        Self::new()
    }
}
