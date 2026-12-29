//! Project and Prepare workspace runtime shared by native parity fixtures and WebAssembly.

use crate::{Workspace, argument, value};
use corpuswright_core::analysis::commands::{
    AnalysisBuildEnvironment, AnalysisBuildRequest, checked_corpus, concordance_document,
};
use corpuswright_core::analysis::{
    AnalysisCorpus, ConcordanceDocument, CorpusOverviewContext, build_analysis_corpus_in_steps,
    resolve_analysis_input,
};
use corpuswright_core::corpus::DocumentRecord;
use corpuswright_core::corpus::preview::{
    PreviewOptions, preview_file_with_config, preview_files_with_config, preview_processed_files,
};
use corpuswright_core::corpus::search::search_corpus;
use corpuswright_core::corpus::word_count::count_words_for_record;
use corpuswright_core::export::archive::ExportArchive;
use corpuswright_core::export::{ExportError, ExportOptions, export_corpus_in_steps};
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::preparation::counting::{CountedMaterial, SteppedCount};
use corpuswright_core::preparation::inspection::{
    PreparationExclusions, PreparationLineRange, cleaning_rule_effect, preparation_blocks,
    preparation_text_summaries,
};
use corpuswright_core::preparation::literals::preparation_literal_counts;
use corpuswright_core::preparation::repeated_passages::{
    PassageScanConfig, scan_repeated_passages_in_steps,
};
use corpuswright_core::preparation::settings_file::read_settings_file;
use corpuswright_core::preparation::speaker_labels::{
    speaker_label_places, speaker_labels_of_texts, written_speaker_labels,
};
use corpuswright_core::project::exclusions::{
    PreparationDecisionChange, bind_project_preparation, read_prepare_exclusions,
    update_prepare_exclusions,
};
use corpuswright_core::project::file::{ProjectFileLimits, read_project_file, write_project_file};
use corpuswright_core::project::intake::inspect_project_intake;
use corpuswright_core::project::manifest::{
    PROJECT_LANGUAGE_UPGRADE_REQUIRED, ProjectSourceInventoryState,
    confirm_project_source_files_import, confirm_project_source_folder_import,
    create_corpus_project, fast_import_project_source_files, fast_import_project_source_folder,
    initialise_folder_as_corpus_project, load_project_source_records,
    load_repeated_artifact_decisions, open_corpus_project, project_language_for_root,
    query_project_source_selection_action_summary, query_project_sources,
    review_project_source_files_import, review_project_source_folder_import,
    save_repeated_artifact_decisions, upgrade_project_language, validated_project_root,
};
use corpuswright_core::project::settings::{read_prepare_settings, save_prepare_settings};
use corpuswright_core::project::sources::{
    ProjectSource, ProjectSourceKind, ProjectSourcePreviewItem, ProjectSourcePreviewViewport,
    ProjectSourceQuery, ProjectSourceSelectionDescriptor, ProjectSourceStatus,
};
use corpuswright_core::project::suspension::SuspendedProjectSources;
#[cfg(target_arch = "wasm32")]
use corpuswright_core::project::{
    manifest::ProjectSourceFastImportResult,
    sources::{ProjectSourceManifest, add_project_source_paths_in_steps},
};
use corpuswright_core::sources::cache::{
    DocumentText, DocumentTextMode, ExtractionCache, document_text_for_record,
};
use corpuswright_core::support::steps::{InSteps, Pace, Steps};
use corpuswright_core::{ProjectLanguage, resolve_effective_document_languages};
use serde::Serialize;
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use std::rc::Rc;

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum AnalysisBuildStateKind {
    NotBuilt,
    Ready,
    Stale,
}

#[derive(Debug, Clone, Serialize)]
pub struct EmittedEvent {
    pub event: String,
    pub payload: Value,
}

/// How far each work has gone. Only the last word counts: nobody can read the ones between.
#[derive(Clone, Default)]
struct ProgressBoard(Rc<RefCell<BTreeMap<&'static str, Value>>>);

impl ProgressBoard {
    fn write(&self, event: &'static str, payload: impl Serialize) {
        if let Ok(payload) = serde_json::to_value(payload) {
            self.0.borrow_mut().insert(event, payload);
        }
    }

    fn take(&self) -> impl Iterator<Item = EmittedEvent> {
        std::mem::take(&mut *self.0.borrow_mut())
            .into_iter()
            .map(|(event, payload)| EmittedEvent {
                event: event.to_string(),
                payload,
            })
    }
}

/// What work leaves when it ends. Until then nothing of the workspace has changed.
enum Finished {
    Answer(Value),
    Files {
        root: PathBuf,
        readings: Vec<corpuswright_core::project::batch::PortableFileReading>,
        summary: corpuswright_core::project::batch::FileExtractionSummary,
    },
    Analysis(Box<BuiltAnalysis>),
    Archive {
        bytes: Vec<u8>,
        answer: Value,
    },
    #[cfg(target_arch = "wasm32")]
    Import(Box<FinishedImport>),
}

struct BuiltAnalysis {
    language: ProjectLanguage,
    corpus: AnalysisCorpus,
    documents: Vec<ConcordanceDocument>,
    corpus_version: u64,
    preparation_cache: ExtractionCache,
}

type Work = Steps<Result<Finished, String>>;

const PROJECT_FILE_PROGRESS: &str = "project-file-progress";

fn amount(current: usize, total: usize) -> Value {
    json!({ "current": current, "total": total })
}

/// The folder of a project that came from a file. It goes away when the project cannot be opened.
struct NewProject<'a> {
    root: &'a Path,
    kept: bool,
}

impl NewProject<'_> {
    /// Read the records as the application reads them when the project opens.
    fn check(mut self) -> Result<(), String> {
        let path = self.root.to_string_lossy();
        match open_corpus_project(&path) {
            // An old project asks for its language when it opens.
            Err(error) if error == PROJECT_LANGUAGE_UPGRADE_REQUIRED => {}
            opened => {
                opened?;
                let records = load_project_source_records(&path)?.files;
                bind_project_preparation(self.root, &records, &ExtractionCache::new(), None)?;
                read_prepare_settings(&path)?;
                load_repeated_artifact_decisions(&path)?;
            }
        }
        self.kept = true;
        Ok(())
    }
}

#[cfg(target_arch = "wasm32")]
impl Drop for NewProject<'_> {
    fn drop(&mut self) {
        if !self.kept {
            corpuswright_core::support::fs::memory::remove_tree_clean(self.root);
        }
    }
}

pub struct AppWorkspace {
    inventory: ProjectSourceInventoryState,
    suspended: SuspendedProjectSources,
    cache: ExtractionCache,
    records: Vec<DocumentRecord>,
    corpus_root: Option<PathBuf>,
    corpus_version: u64,
    analysis: Workspace,
    analysis_state: AnalysisBuildStateKind,
    analysis_preparation_cache: Option<ExtractionCache>,
    events: Vec<EmittedEvent>,
    progress: ProgressBoard,
    work: HashMap<u32, Work>,
    /// The files of the exports that have ended, until they are taken.
    archives: HashMap<u32, Vec<u8>>,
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
            analysis_state: AnalysisBuildStateKind::NotBuilt,
            analysis_preparation_cache: None,
            events: Vec::new(),
            progress: ProgressBoard::default(),
            work: HashMap::new(),
            archives: HashMap::new(),
        }
    }

    pub fn take_events(&mut self) -> Vec<EmittedEvent> {
        let mut events = std::mem::take(&mut self.events);
        events.extend(self.progress.take());
        events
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

    /// Start the work of a command that takes long, under a number of the caller. False for a
    /// command that is answered at once.
    pub fn begin_work(
        &mut self,
        id: u32,
        name: &str,
        args: &Value,
        built_at: &str,
    ) -> Result<bool, String> {
        let work = match name {
            "build_analysis_corpus_command" => {
                Some(self.analysis_work(argument(args, "request")?, built_at)?)
            }
            "scan_repeated_passages_command" => Some(self.scan_work(args)?),
            "export_corpus_command" => Some(self.export_work(args)?),
            "write_project_file_command" => Some(self.project_file_work(args)?),
            "extract_project_file_batches_command" => Some(self.portable_files_work(args)?),
            #[cfg(target_arch = "wasm32")]
            "fast_import_project_source_files_command"
            | "fast_import_project_source_folder_command" => Some(self.import_work(args)?),
            _ => self.count_work(name, args)?,
        };
        let begun = work.is_some();
        self.work.extend(work.map(|work| (id, work)));
        Ok(begun)
    }

    /// Go on with a work for one step. The answer comes with the last one, and ends the work.
    pub fn step_work(&mut self, id: u32) -> Result<Option<Value>, String> {
        let work = self
            .work
            .get_mut(&id)
            .ok_or_else(|| "The work is not running.".to_string())?;
        let Some(finished) = work.step() else {
            return Ok(None);
        };
        self.work.remove(&id);
        self.accept(id, finished?).map(Some)
    }

    /// Leave a work that is no longer needed. Nothing of it stays.
    pub fn drop_work(&mut self, id: u32) {
        self.work.remove(&id);
        self.archives.remove(&id);
    }

    /// The file of an export that has ended.
    pub fn take_archive(&mut self, id: u32) -> Option<Vec<u8>> {
        self.archives.remove(&id)
    }

    fn accept(&mut self, id: u32, finished: Finished) -> Result<Value, String> {
        match finished {
            Finished::Answer(answer) => Ok(answer),
            Finished::Files {
                root,
                readings,
                summary,
            } => {
                let result = corpuswright_core::project::batch::complete_portable_file_readings(
                    &root, readings, summary,
                )?;
                self.inventory.replace(
                    &root,
                    corpuswright_core::project::sources::load_project_source_manifest(&root)?,
                );
                value(result)
            }
            Finished::Analysis(built) => {
                let overview = value(built.corpus.overview())?;
                self.clear_analysis();
                self.analysis.set_built_analysis(
                    built.language,
                    built.corpus,
                    built.documents,
                    built.corpus_version,
                );
                self.analysis_preparation_cache = Some(built.preparation_cache);
                self.analysis_state = AnalysisBuildStateKind::Ready;
                Ok(overview)
            }
            Finished::Archive { bytes, answer } => {
                self.archives.insert(id, bytes);
                Ok(answer)
            }
            #[cfg(target_arch = "wasm32")]
            Finished::Import(import) => {
                self.inventory.replace(&import.root, import.manifest);
                value(import.result)
            }
        }
    }

    /// Do the work of a command to its end.
    fn work_at_once(&mut self, mut work: Work) -> Result<Value, String> {
        loop {
            if let Some(finished) = work.step() {
                return self.accept(0, finished?);
            }
        }
    }

    fn portable_files_work(&self, args: &Value) -> Result<Work, String> {
        use corpuswright_core::project::batch::{
            FileExtractionSummary, plan_file_extraction, read_portable_file,
        };
        let root = validated_project_root(&argument::<String>(args, "rootPath")?)?;
        let config: CleaningConfig = argument(args, "cleaningConfig")?;
        let plan = plan_file_extraction(&root)?
            .into_iter()
            .filter(|item| item.profile.is_none() && item.source.kind != ProjectSourceKind::Pdf)
            .collect::<Vec<_>>();
        let board = self.progress.clone();
        let cache = self.cache.clone();
        Ok(Steps::new(async move {
            let total = plan.len();
            let mut readings = Vec::new();
            let mut summary = FileExtractionSummary {
                extracted: 0,
                failures: Vec::new(),
            };
            for (index, item) in plan.into_iter().enumerate() {
                match read_portable_file(&item, &config, &cache) {
                    Ok(reading) => readings.push(reading),
                    Err(error) => summary
                        .failures
                        .push(format!("{}: {error}", item.source.file_name)),
                }
                board.write("file-batch-progress", json!({"completed": index+1, "total": total, "file_name": item.source.file_name, "extracted": readings.len(), "failed": summary.failures.len()}));
                InSteps.pause().await;
            }
            Ok(Finished::Files {
                root,
                readings,
                summary,
            })
        }))
    }

    fn count_work(&self, name: &str, args: &Value) -> Result<Option<Work>, String> {
        let material = match name {
            "cleaning_rule_effect_command" => CountedMaterial::RuleEffect(argument(args, "rule")?),
            "preparation_text_summaries_command" => CountedMaterial::TextSummaries,
            "preparation_literal_counts_command" => CountedMaterial::Literals,
            "speaker_labels_command" => CountedMaterial::SpeakerLabels,
            _ => return Ok(None),
        };
        let transient: Option<Vec<PreparationExclusions>> = opt_argument(args, "exclusions")?;
        if transient.is_some_and(|exclusions| !exclusions.is_empty()) {
            return Ok(None);
        }
        let records = self.preparation_records(args)?;
        let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
        let mut count = SteppedCount::new(&records, &cleaning_config, material, Some(&self.cache))?;
        Ok(Some(Steps::new(async move {
            while count.step()? {
                InSteps.pause().await;
            }
            value(count.finish()).map(Finished::Answer)
        })))
    }

    fn scan_work(&self, args: &Value) -> Result<Work, String> {
        let records = self.preparation_records(args)?;
        let config: PassageScanConfig = argument(args, "config")?;
        let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
        let cache = self.cache.clone();
        let board = self.progress.clone();
        Ok(Steps::new(async move {
            let report = scan_repeated_passages_in_steps(
                &records,
                &config,
                &cleaning_config,
                Some(&cache),
                |progress| board.write("repeated-passage-scan-progress", progress),
            )
            .await
            .map_err(|error| {
                serde_json::to_string(&error).unwrap_or_else(|_| format!("{error:?}"))
            })?;
            value(report).map(Finished::Answer)
        }))
    }

    /// The export of the texts as one `.zip` file, with the names and the contents of the folder
    /// that the desktop application writes.
    fn export_work(&self, args: &Value) -> Result<Work, String> {
        let corpus_version: u64 = argument(args, "corpusVersion")?;
        let records = match opt_argument::<Vec<usize>>(args, "indices")? {
            Some(indices) => self.records_for_indices(&indices, corpus_version)?,
            None => {
                self.check_corpus_version(corpus_version)?;
                self.records.clone()
            }
        };
        let output_dir: String = argument(args, "outputDir")?;
        let folder = output_dir
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .to_string();
        let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
        let cache = self.cache.clone();
        let board = self.progress.clone();
        Ok(Steps::new(async move {
            let total = records.len();
            let mut archive = ExportArchive::new(&folder);
            let manifest = export_corpus_in_steps(
                &records,
                &cleaning_config,
                &ExportOptions::default(),
                Some(&cache),
                |path, contents| {
                    archive
                        .add(path, contents)
                        .map_err(|message| ExportError::Io {
                            path: path.to_path_buf(),
                            message,
                        })
                },
                |current, current_file| {
                    board.write(
                        "export-progress",
                        json!({ "current": current, "total": total, "current_file": current_file }),
                    );
                },
            )
            .await
            .map_err(|error| match error {
                ExportError::Io { message, .. } => {
                    format!("File system error during save: {message}")
                }
                ExportError::Json { message, .. } => {
                    format!("Error generating manifest: {message}")
                }
                other => format!("{other:?}"),
            })?;
            Ok(Finished::Archive {
                bytes: archive.finish()?,
                answer: json!({
                    "files_exported": manifest.files_exported,
                    "warnings_count": manifest.warnings_count,
                }),
            })
        }))
    }

    /// The project of a folder as one `.zip` file.
    fn project_file_work(&self, args: &Value) -> Result<Work, String> {
        let root = validated_project_root(&argument::<String>(args, "rootPath")?)?;
        let folder: String = argument(args, "folder")?;
        let time: String = argument(args, "time")?;
        let board = self.progress.clone();
        Ok(Steps::new(async move {
            let bytes = write_project_file(
                &root,
                &folder,
                &time,
                |current, total| board.write(PROJECT_FILE_PROGRESS, amount(current, total)),
                &InSteps,
            )
            .await?;
            Ok(Finished::Archive {
                bytes,
                answer: json!({}),
            })
        }))
    }

    /// Start to bring the project of a file into a folder that has none. The folder appears whole
    /// with the last step, or not at all.
    pub fn begin_open_file(
        &mut self,
        id: u32,
        file: impl Read + Seek + 'static,
        root: PathBuf,
        limits: ProjectFileLimits,
    ) {
        let board = self.progress.clone();
        self.work.insert(
            id,
            Steps::new(async move {
                let project = read_project_file(
                    file,
                    limits,
                    |current, total| board.write(PROJECT_FILE_PROGRESS, amount(current, total)),
                    &InSteps,
                )
                .await?;
                let pdf_files = project.pdf_files.clone();
                let written = NewProject {
                    root: &root,
                    kept: false,
                };
                project.write(&root)?;
                written.check()?;
                value(pdf_files).map(Finished::Answer)
            }),
        );
    }

    /// Read the exclusions and the speaker labels of the open project again, after another
    /// workspace has written them.
    pub fn adopt_decisions(&mut self) -> Result<(), String> {
        let Some(root) = self.corpus_root.clone() else {
            return Ok(());
        };
        bind_project_preparation(&root, &self.records, &self.cache, None)?;
        self.mark_analysis_stale();
        Ok(())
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
        self.work.clear();
        self.archives.clear();
        self.suspended.clear();
        self.clear_analysis();
        self.cache.clear();
        self.records.clear();
        self.corpus_root = None;
    }

    fn clear_analysis(&mut self) {
        self.analysis.clear_analysis();
        self.analysis_state = AnalysisBuildStateKind::NotBuilt;
        self.analysis_preparation_cache = None;
    }

    fn mark_analysis_stale(&mut self) {
        let was_built = self.analysis.analysis_corpus().is_some()
            || self.analysis_state == AnalysisBuildStateKind::Stale;
        self.clear_analysis();
        if was_built {
            self.analysis_state = AnalysisBuildStateKind::Stale;
        }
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

    /// The build of the analysis. The one before it stays in use until this one ends.
    fn analysis_work(&self, request: AnalysisBuildRequest, built_at: &str) -> Result<Work, String> {
        let records = match request.indices {
            Some(ref indices) => self.records_for_indices(indices, request.corpus_version)?,
            None => {
                self.check_corpus_version(request.corpus_version)?;
                self.records.clone()
            }
        };
        if records.is_empty() {
            return Err("No text is available for analysis.".to_string());
        }
        let project_root = self.corpus_root.clone();

        let overview_context = if let Some(root) = project_root.as_deref() {
            let summary = self.inventory.summary(root)?;
            CorpusOverviewContext {
                sources_in_project: Some(summary.total_count),
                sources_with_warnings: Some(summary.warning_count),
                failed_sources: summary.status_counts.failed,
                config_version: None,
                metadata_attached: false,
            }
        } else {
            CorpusOverviewContext {
                sources_in_project: Some(records.len()),
                sources_with_warnings: None,
                failed_sources: 0,
                config_version: None,
                metadata_attached: false,
            }
        };

        let language = match project_root.as_deref() {
            Some(root) => project_language_for_root(root)?,
            None => corpuswright_core::ProjectLanguage::En,
        };
        let language_overrides = if project_root.is_some() {
            resolve_effective_document_languages(language, &records)
        } else {
            HashMap::new()
        };

        let preparation_cache = self.cache.for_preparation(&request.cleaning_config)?;
        let cleaning_config = request.cleaning_config;
        let corpus_version = request.corpus_version;
        let options = AnalysisBuildEnvironment {
            built_at: built_at.to_string(),
            overview_context,
            udpipe_model_dir: None,
            language_overrides,
            annotation_cache_root: None,
        }
        .options(request.build_signature, &cleaning_config);
        let board = self.progress.clone();

        Ok(Steps::new(async move {
            let resolve = |record: &DocumentRecord| {
                let text = |record: &DocumentRecord, cleaning: &CleaningConfig, mode| {
                    document_text_for_record(record, cleaning, mode, Some(&preparation_cache))
                        .map(DocumentText::into_analysis_text)
                };
                resolve_analysis_input(
                    record,
                    &cleaning_config,
                    |record, cleaning| text(record, cleaning, DocumentTextMode::Processed),
                    |record, cleaning| text(record, cleaning, DocumentTextMode::Original),
                )
            };
            // The texts are prepared once, for the counts and for the concordance.
            let mut prepared = HashMap::with_capacity(records.len());
            let corpus = build_analysis_corpus_in_steps(
                &records,
                options,
                |record| {
                    let resolution = resolve(record);
                    prepared.insert(
                        record.source_path.to_string_lossy().into_owned(),
                        resolution.clone(),
                    );
                    Ok(resolution)
                },
                |progress| board.write("analysis-build-progress", progress),
            )
            .await
            .map_err(|error| error.to_string())?;
            if corpus.document_count() == 0 {
                return Err("No usable text is available for analysis.".to_string());
            }
            let by_path: HashMap<_, _> = records
                .iter()
                .map(|record| (record.source_path.to_string_lossy(), record))
                .collect();
            let documents = corpus
                .document_summaries()
                .map(|summary| {
                    let record = by_path.get(summary.source_path.as_str())?;
                    let resolution = prepared.remove(&summary.source_path)?;
                    concordance_document(record, summary.id, resolution)
                })
                .collect::<Option<Vec<_>>>()
                .ok_or("A text is missing from the corpus.")?;
            Ok(Finished::Analysis(Box::new(BuiltAnalysis {
                language,
                corpus,
                documents,
                corpus_version,
                preparation_cache: preparation_cache.clone(),
            })))
        }))
    }

    fn analysis_build_status(&self, cleaning_config: &CleaningConfig) -> Value {
        if let Some(cache) = &self.analysis_preparation_cache
            && let Err(error) = cache.validate_preparation_digest(cleaning_config)
        {
            return json!({
                "state": AnalysisBuildStateKind::Stale,
                "progress": null,
                "error": error,
                "overview": null,
            });
        }
        let stale = self
            .analysis
            .analysis_corpus()
            .is_some_and(|corpus| corpus.is_stale_for_cleaning_config(cleaning_config));
        json!({
            "state": if stale { AnalysisBuildStateKind::Stale } else { self.analysis_state },
            "progress": null,
            "error": null,
            "overview": (!stale)
                .then(|| self.analysis.analysis_corpus().map(AnalysisCorpus::overview))
                .flatten(),
        })
    }

    fn update_exclusions(
        &mut self,
        root_path: &str,
        decisions: PreparationDecisionChange,
        cleaning_config: &CleaningConfig,
    ) -> Result<Value, String> {
        let mut changed = false;
        let result = update_prepare_exclusions(
            root_path,
            decisions,
            cleaning_config,
            &self.cache,
            |root, records, cache| bind_project_preparation(root, records, cache, None),
            || {
                changed = true;
            },
        )?;
        if changed {
            self.mark_analysis_stale();
        }
        if result.changed {
            self.emit(
                "prepare-exclusions-changed",
                json!({
                    "rootPath": result.root_path,
                    "digest": result.digest,
                    "projectVersion": result.project_version,
                }),
            );
        }
        value(result.report)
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
            "project_file_extraction_count_command" => {
                let root = validated_project_root(&argument::<String>(args, "rootPath")?)?;
                value(
                    corpuswright_core::project::batch::plan_file_extraction(&root)?
                        .iter()
                        .filter(|item| {
                            item.profile.is_none() && item.source.kind != ProjectSourceKind::Pdf
                        })
                        .count(),
                )
            }
            "extract_project_file_batches_command" => {
                let work = self.portable_files_work(args)?;
                self.work_at_once(work)
            }
            "get_project_files_command" => {
                let root = validated_project_root(&argument::<String>(args, "rootPath")?)?;
                value(corpuswright_core::project::batch::file_batch_sources(
                    &root,
                )?)
            }
            "set_project_files_aside_command" => {
                let root = validated_project_root(&argument::<String>(args, "rootPath")?)?;
                let ids: Vec<String> = argument(args, "ids")?;
                let aside: bool = argument(args, "aside")?;
                let required =
                    corpuswright_core::project::manifest::project_version_for_root(&root)? >= 3;
                corpuswright_core::project::batch::set_files_aside(&root, &ids, aside, required)?;
                self.inventory.replace(
                    &root,
                    corpuswright_core::project::sources::load_project_source_manifest(&root)?,
                );
                Ok(Value::Null)
            }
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
            "read_prepare_settings_command" => value(read_prepare_settings(&argument::<String>(
                args, "rootPath",
            )?)?),
            "read_config_file_command" => value(read_settings_file(Path::new(
                &argument::<String>(args, "path")?,
            ))?),
            "save_prepare_settings_command" => {
                save_prepare_settings(
                    &argument::<String>(args, "rootPath")?,
                    argument(args, "cleaningConfig")?,
                )?;
                Ok(Value::Null)
            }
            "load_repeated_artifact_decisions_command" => value(load_repeated_artifact_decisions(
                &argument::<String>(args, "rootPath")?,
            )?),
            "save_repeated_artifact_decisions_command" => {
                save_repeated_artifact_decisions(
                    &argument::<String>(args, "rootPath")?,
                    &argument::<String>(args, "content")?,
                    &argument::<String>(args, "expectedContent")?,
                )?;
                Ok(Value::Null)
            }
            "read_prepare_exclusions_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let report = read_prepare_exclusions(
                    &root_path,
                    &cleaning_config,
                    &self.cache,
                    |root, records, cache| bind_project_preparation(root, records, cache, None),
                )?;
                value(report)
            }
            "replace_prepare_exclusions_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let exclusions: Vec<PreparationExclusions> = argument(args, "exclusions")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                self.update_exclusions(
                    &root_path,
                    PreparationDecisionChange::Lines(exclusions),
                    &cleaning_config,
                )
            }
            "clear_prepare_exclusions_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                self.update_exclusions(
                    &root_path,
                    PreparationDecisionChange::NoLines,
                    &cleaning_config,
                )
            }
            "replace_speaker_labels_command" => {
                let root_path: String = argument(args, "rootPath")?;
                let labels = argument(args, "labels")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                self.update_exclusions(
                    &root_path,
                    PreparationDecisionChange::Labels(labels),
                    &cleaning_config,
                )
            }
            "load_project_source_records_command" => {
                let root_path: String = argument(args, "rootPath")?;
                self.clear_analysis();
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
            "preparation_text_summaries_command" => {
                let records = self.preparation_records(args)?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let exclusions: Vec<PreparationExclusions> = argument(args, "exclusions")?;
                value(preparation_text_summaries(
                    &records,
                    &cleaning_config,
                    &exclusions,
                    Some(&self.cache),
                )?)
            }
            "preparation_blocks_command" => {
                let source_path: PathBuf = argument(args, "sourcePath")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let ranges: Vec<PreparationLineRange> = argument(args, "ranges")?;
                let records = self.records_for_paths(&[source_path], corpus_version)?;
                let record = records
                    .first()
                    .ok_or_else(|| "Text is not in the current corpus.".to_string())?;
                value(preparation_blocks(
                    record,
                    &cleaning_config,
                    &ranges,
                    Some(&self.cache),
                )?)
            }
            "cleaning_rule_effect_command" => {
                let records = self.preparation_records(args)?;
                let rule = argument(args, "rule")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let exclusions: Vec<PreparationExclusions> = argument(args, "exclusions")?;
                value(cleaning_rule_effect(
                    &records,
                    &cleaning_config,
                    rule,
                    &exclusions,
                    Some(&self.cache),
                )?)
            }
            "scan_repeated_passages_command" => {
                let work = self.scan_work(args)?;
                self.work_at_once(work)
            }
            "preparation_literal_counts_command" => {
                let source_paths: Vec<PathBuf> = argument(args, "sourcePaths")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let records = self.records_for_paths(&source_paths, corpus_version)?;
                value(preparation_literal_counts(
                    &records,
                    &cleaning_config,
                    Some(&self.cache),
                )?)
            }
            "speaker_labels_command" => {
                let source_paths: Vec<PathBuf> = argument(args, "sourcePaths")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let records = self.records_for_paths(&source_paths, corpus_version)?;
                value(speaker_labels_of_texts(
                    &records,
                    &cleaning_config,
                    Some(&self.cache),
                )?)
            }
            "speaker_label_places_command" => {
                let source_path: PathBuf = argument(args, "sourcePath")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let records = self.records_for_paths(&[source_path], corpus_version)?;
                let record = records
                    .first()
                    .ok_or_else(|| "Text is not in the current corpus.".to_string())?;
                value(speaker_label_places(
                    record,
                    &cleaning_config,
                    Some(&self.cache),
                )?)
            }
            "written_speaker_labels_command" => {
                let source_paths: Vec<PathBuf> = argument(args, "sourcePaths")?;
                let source_path: PathBuf = argument(args, "sourcePath")?;
                let written: String = argument(args, "written")?;
                let corpus_version: u64 = argument(args, "corpusVersion")?;
                let cleaning_config: CleaningConfig = argument(args, "cleaningConfig")?;
                let records = self.records_for_paths(&source_paths, corpus_version)?;
                value(written_speaker_labels(
                    &records,
                    &source_path,
                    &written,
                    &cleaning_config,
                    Some(&self.cache),
                )?)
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
            "build_analysis_corpus_command" => {
                let work = self.analysis_work(argument(args, "request")?, built_at)?;
                self.work_at_once(work)
            }
            "get_analysis_build_status_command" => {
                let config: CleaningConfig = argument(args, "cleaningConfig")?;
                Ok(self.analysis_build_status(&config))
            }
            _ => {
                if !matches!(
                    name,
                    "parse_ngrams_input_command"
                        | "cancel_concordance_command"
                        | "cancel_ngrams_command"
                        | "cancel_keyness_command"
                        | "step_keyness"
                        | "step_keyness_chance"
                ) && let Some(config_value) = args.get("cleaningConfig")
                {
                    let config: CleaningConfig = serde_json::from_value(config_value.clone())
                        .map_err(|error| format!("cleaningConfig: {error}"))?;
                    if let Some(cache) = &self.analysis_preparation_cache {
                        cache.validate_preparation_digest(&config)?;
                    }
                    if self.analysis_state == AnalysisBuildStateKind::Stale {
                        return Err("The analysis corpus is stale because processing settings changed. Rebuild it before querying.".into());
                    }
                    checked_corpus(self.analysis.analysis_corpus(), &config)?;
                }
                self.analysis.command(name, args, built_at)
            }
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
struct FinishedImport {
    root: PathBuf,
    manifest: ProjectSourceManifest,
    result: ProjectSourceFastImportResult,
}

/// Files that were chosen, on their way into the folder of the project. They go back to where they
/// were when the import does not end.
#[cfg(target_arch = "wasm32")]
#[derive(Default)]
struct MovedFiles {
    moves: Vec<(PathBuf, PathBuf, bool)>,
    kept: bool,
}

#[cfg(target_arch = "wasm32")]
impl MovedFiles {
    fn add(&mut self, source: PathBuf, sources_dir: &Path) -> Result<PathBuf, String> {
        use corpuswright_core::support::fs::memory;
        let name = source.to_string_lossy().into_owned();
        let bytes =
            memory::get_file(&source).ok_or_else(|| format!("Staged file missing: {name}"))?;
        let destination =
            disambiguate_destination(sources_dir, strip_intake_prefix(&name)?, &bytes);
        let new = memory::get_file(&destination).is_none();
        if new {
            memory::put_file(&destination, bytes);
        }
        memory::remove_file_clean(&source);
        self.moves.push((source, destination.clone(), new));
        Ok(destination)
    }
}

#[cfg(target_arch = "wasm32")]
impl Drop for MovedFiles {
    fn drop(&mut self) {
        use corpuswright_core::support::fs::memory;
        if self.kept {
            return;
        }
        for (source, destination, new) in self.moves.drain(..).rev() {
            if let Some(bytes) = memory::get_file(&destination) {
                memory::seed_file(&source, bytes);
            }
            if new {
                memory::remove_file_clean(&destination);
            }
        }
    }
}

#[cfg(target_arch = "wasm32")]
impl AppWorkspace {
    /// Bring the chosen files, or those of a chosen folder, into the project.
    fn import_work(&self, args: &Value) -> Result<Work, String> {
        use corpuswright_core::support::fs::memory;
        let root = validated_project_root(&argument::<String>(args, "rootPath")?)?;
        let chosen: Vec<PathBuf> = match opt_argument::<Vec<String>>(args, "paths")? {
            Some(paths) => paths
                .iter()
                .map(|path| PathBuf::from(path.replace('\\', "/")))
                .collect(),
            None => {
                let folder = argument::<String>(args, "folderPath")?.replace('\\', "/");
                memory::list_files(Path::new(folder.trim_end_matches('/')))
            }
        };
        let board = self.progress.clone();
        Ok(Steps::new(async move {
            let total = chosen.len();
            let sources_dir = root.join("sources");
            let mut moved = MovedFiles::default();
            let mut paths = Vec::with_capacity(total);
            let report = |current| {
                board.write(
                    "project-source-import-progress",
                    json!({ "current": current, "total": total, "status": "registering" }),
                );
            };
            for path in chosen {
                paths.push(if path.starts_with("/intake") {
                    moved.add(path, &sources_dir)?
                } else {
                    path
                });
                InSteps.pause().await;
            }
            let update =
                add_project_source_paths_in_steps(&root, paths, |current, _| report(current))
                    .await?;
            moved.kept = true;
            Ok(Finished::Import(Box::new(FinishedImport {
                root,
                manifest: update.manifest,
                result: ProjectSourceFastImportResult {
                    imported: true,
                    requires_pdf_handling: false,
                    added_count: update.added_count,
                    duplicate_count: update.duplicate_count,
                    ignored_count: 0,
                },
            })))
        }))
    }
}

#[cfg(target_arch = "wasm32")]
fn strip_intake_prefix(path: &str) -> Result<&str, String> {
    let stripped = path
        .strip_prefix("/intake/")
        .ok_or_else(|| "Path is not staged under /intake/.".to_string())?;
    let (_, rest) = stripped
        .split_once('/')
        .ok_or_else(|| "Invalid staged intake path.".to_string())?;
    if rest.is_empty() || rest.split('/').any(|part| part == ".." || part.is_empty()) {
        return Err("Invalid staged intake path.".to_string());
    }
    Ok(rest)
}

#[cfg(target_arch = "wasm32")]
fn disambiguate_destination(base: &Path, relative: &str, incoming: &[u8]) -> PathBuf {
    use corpuswright_core::support::fs::memory;
    let candidate = base.join(relative);
    match memory::get_file(&candidate) {
        None => candidate,
        Some(existing) if existing == incoming => candidate,
        Some(_) => {
            let rel_path = Path::new(relative);
            let parent = rel_path.parent().unwrap_or_else(|| Path::new(""));
            let stem = rel_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("file");
            let ext = rel_path.extension().and_then(|e| e.to_str());
            let mut n = 2usize;
            loop {
                let name = match ext {
                    Some(ext) if !ext.is_empty() => format!("{stem}-{n}.{ext}"),
                    _ => format!("{stem}-{n}"),
                };
                let alt = base.join(parent).join(name);
                match memory::get_file(&alt) {
                    None => return alt,
                    Some(existing) if existing == incoming => return alt,
                    Some(_) => n += 1,
                }
            }
        }
    }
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

    pub fn begin_work(
        &mut self,
        id: u32,
        name: &str,
        arguments: &str,
        built_at: &str,
    ) -> Result<bool, JsValue> {
        let args: Value = serde_json::from_str(arguments)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        self.inner
            .begin_work(id, name, &args, built_at)
            .map_err(|error| JsValue::from_str(&error))
    }

    /// The answer of a work that has ended, and nothing while there is more to do.
    pub fn step_work(&mut self, id: u32) -> Result<Option<String>, JsValue> {
        self.inner
            .step_work(id)
            .map(|answer| answer.map(|answer| answer.to_string()))
            .map_err(|error| JsValue::from_str(&error))
    }

    /// Start to open a project file. The work ends with the names of the PDF files, which are left
    /// out.
    pub fn begin_open_file(
        &mut self,
        id: u32,
        file: crate::project_file::FileBytes,
        root: &str,
        most_texts: usize,
        most_bytes: f64,
    ) {
        self.inner.begin_open_file(
            id,
            crate::project_file::FileReader::new(file),
            PathBuf::from(root),
            ProjectFileLimits {
                texts: most_texts,
                bytes: most_bytes as u64,
            },
        );
    }

    pub fn drop_work(&mut self, id: u32) {
        self.inner.drop_work(id);
    }

    pub fn take_archive(&mut self, id: u32) -> Option<Vec<u8>> {
        self.inner.take_archive(id)
    }

    pub fn adopt_decisions(&mut self) -> Result<(), JsValue> {
        self.inner
            .adopt_decisions()
            .map_err(|error| JsValue::from_str(&error))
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
