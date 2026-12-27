pub(crate) mod exclusions;
pub(crate) mod intake;
pub(crate) mod settings;
pub(crate) mod suspension;
use corpuswright_core::corpus::{ScanReport, load_files, scan_directory};
use corpuswright_core::preparation::cleaning::PdfOcrQuality;
use corpuswright_core::preparation::exclusions::{
    PreparationExclusionSet, load_exclusions, save_exclusions,
};
use corpuswright_core::project::sources::{
    ProjectSource, ProjectSourceExtractionRoute, ProjectSourceImportPolicy,
    ProjectSourceImportReview, ProjectSourceKind, ProjectSourceManifest, ProjectSourcePage,
    ProjectSourcePdfHandlingOverride, ProjectSourcePdfProfile, ProjectSourceQuery,
    ProjectSourceSelectionDescriptor, ProjectSourceSelectionViewport, ProjectSourceStatus,
    ProjectSourceSummary, add_project_source_paths_with_pdf_handling,
    add_project_source_paths_with_progress, kind_for_path, load_project_source_manifest,
    project_source_matches_query, query_project_source_manifest, query_project_source_selection,
    review_project_source_paths, save_project_source_manifest, source_manifest_path,
    update_project_source_pdf_handling, update_project_source_pdf_profiles,
};
use corpuswright_core::support::fs::{self, FileTime};
use corpuswright_core::support::now_rfc3339;
use corpuswright_core::{ActiveProject, CreateCorpusProjectRequest, ProjectLanguage};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use tauri::{Emitter, Window};

const PROJECT_DIR: &str = ".corpuswright";
const MANIFEST_FILE: &str = "project.json";
const REPEATED_ARTIFACTS_FILE: &str = "repeated-artifacts.json";
const PROJECT_VERSION: u32 = 2;
const MAX_SUPPORTED_PROJECT_VERSION: u32 = 3;
const PREPARATION_UPGRADE_FILE: &str = "prepare-exclusions.upgrade.json";
const MIN_SUPPORTED_PROJECT_VERSION: u32 = 1;
const PROJECT_LANGUAGE_UPGRADE_REQUIRED: &str = "Project language upgrade required.";

struct CachedProjectSourceInventory {
    root: PathBuf,
    modified: Option<FileTime>,
    file_size: u64,
    manifest: ProjectSourceManifest,
}

/// Process-local cache of the persisted project source manifest.
pub(crate) struct ProjectSourceInventoryState {
    inner: RwLock<Option<CachedProjectSourceInventory>>,
}

impl ProjectSourceInventoryState {
    pub(crate) fn new() -> Self {
        Self {
            inner: RwLock::new(None),
        }
    }

    fn with_manifest<T>(
        &self,
        root: &Path,
        read: impl FnOnce(&ProjectSourceManifest) -> T,
    ) -> Result<T, String> {
        let inventory_path = source_manifest_path(root);
        let metadata = fs::metadata(&inventory_path).ok();
        let modified = metadata.and_then(|value| value.modified);
        let file_size = metadata.map_or(0, |value| value.len);
        let mut cached = self.inner.write().unwrap_or_else(|e| e.into_inner());
        let needs_reload = cached.as_ref().is_none_or(|current| {
            current.root != root || current.modified != modified || current.file_size != file_size
        });
        if needs_reload {
            *cached = Some(CachedProjectSourceInventory {
                root: root.to_path_buf(),
                modified,
                file_size,
                manifest: load_project_source_manifest(root)?,
            });
        }
        Ok(read(&cached.as_ref().unwrap().manifest))
    }

    fn replace(&self, root: &Path, manifest: ProjectSourceManifest) {
        let metadata = fs::metadata(&source_manifest_path(root)).ok();
        *self.inner.write().unwrap_or_else(|e| e.into_inner()) =
            Some(CachedProjectSourceInventory {
                root: root.to_path_buf(),
                modified: metadata.and_then(|value| value.modified),
                file_size: metadata.map_or(0, |value| value.len),
                manifest,
            });
    }

    pub(crate) fn source_by_id(
        &self,
        root: &Path,
        source_id: &str,
    ) -> Result<Option<ProjectSource>, String> {
        self.with_manifest(root, |manifest| {
            manifest
                .sources
                .iter()
                .find(|source| source.id == source_id)
                .cloned()
        })
    }

    pub(crate) fn summary(&self, root: &Path) -> Result<ProjectSourceSummary, String> {
        self.with_manifest(root, |manifest| {
            query_project_source_manifest(manifest, &ProjectSourceQuery::default())
                .inventory_summary
        })
    }

    pub(crate) fn matching_paths(
        &self,
        root: &Path,
        query: &str,
        excluded_ids: &[String],
    ) -> Result<Vec<PathBuf>, String> {
        let query = query.trim().to_lowercase();
        let excluded_ids = excluded_ids.iter().collect::<HashSet<_>>();
        self.with_manifest(root, |manifest| {
            manifest
                .sources
                .iter()
                .filter(|source| {
                    source.kind != ProjectSourceKind::Unknown
                        && source.status != ProjectSourceStatus::Failed
                        && !excluded_ids.contains(&source.id)
                        && project_source_matches_query(source, &query)
                })
                .map(|source| source.path.clone())
                .collect()
        })
    }

    pub(crate) fn selection_viewport(
        &self,
        root: &Path,
        selection: &ProjectSourceSelectionDescriptor,
        viewport_start: usize,
        viewport_size: usize,
    ) -> Result<ProjectSourceSelectionViewport, String> {
        self.with_manifest(root, |manifest| {
            query_project_source_selection(manifest, selection, viewport_start, viewport_size)
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct CorpusProjectManifest {
    pub project_version: u32,
    #[serde(default = "legacy_tokenizer_version")]
    pub tokenizer_version: String,
    pub name: String,
    pub root_path: PathBuf,
    pub created_at: String,
    pub updated_at: String,
    pub source_roots: Vec<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<ProjectLanguage>,
    pub notes: Option<String>,
}

fn legacy_tokenizer_version() -> String {
    "1".into()
}

#[derive(Debug, Deserialize)]
struct CorpusProjectManifestVersion {
    project_version: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSourcePdfHandlingOverrideRequest {
    path: String,
    pdf_profile: ProjectSourcePdfProfile,
    ocr_quality: PdfOcrQuality,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSourceFastImportResult {
    imported: bool,
    requires_pdf_handling: bool,
    added_count: usize,
    duplicate_count: usize,
    ignored_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSourceImportResult {
    added_count: usize,
    duplicate_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSourceRemovalResult {
    removed_count: usize,
    digest: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSourceImportProgress {
    current: usize,
    total: usize,
    status: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSourceSelectionActionSummary {
    total_selected: usize,
    all_selected_are_pdfs: bool,
    usable_pdf_count: usize,
    extractable_pdf_count: usize,
    reextractable_pdf_count: usize,
    failed_pdf_count: usize,
}

fn selected_project_sources(
    manifest: &ProjectSourceManifest,
    selection: &ProjectSourceSelectionDescriptor,
    mut visit: impl FnMut(&ProjectSource),
) {
    let query = selection.query.trim().to_lowercase();
    let ids = selection.ids.iter().collect::<HashSet<_>>();
    let excluded_ids = selection.excluded_ids.iter().collect::<HashSet<_>>();

    for source in &manifest.sources {
        let selected = if selection.all_matching {
            !excluded_ids.contains(&source.id) && project_source_matches_query(source, &query)
        } else {
            ids.contains(&source.id)
        };
        if selected {
            visit(source);
        }
    }
}

fn pdf_source_has_usable_route(source: &ProjectSource) -> bool {
    source.kind == ProjectSourceKind::Pdf
        && source.extraction_route != ProjectSourceExtractionRoute::Unsupported
        && !source
            .reason_codes
            .iter()
            .any(|code| code == "missing_file")
}

fn pdf_source_has_extracted_text(source: &ProjectSource) -> bool {
    matches!(
        source.status,
        ProjectSourceStatus::TextExtracted
            | ProjectSourceStatus::TextExtractedWithWarnings
            | ProjectSourceStatus::Processed
            | ProjectSourceStatus::ProcessedWithWarnings
    )
}

fn selection_action_summary(
    manifest: &ProjectSourceManifest,
    selection: &ProjectSourceSelectionDescriptor,
) -> ProjectSourceSelectionActionSummary {
    let mut total_selected = 0;
    let mut pdf_count = 0;
    let mut usable_pdf_count = 0;
    let mut extractable_pdf_count = 0;
    let mut reextractable_pdf_count = 0;
    let mut failed_pdf_count = 0;

    selected_project_sources(manifest, selection, |source| {
        total_selected += 1;
        if source.kind != ProjectSourceKind::Pdf {
            return;
        }

        pdf_count += 1;
        if !pdf_source_has_usable_route(source) {
            return;
        }

        usable_pdf_count += 1;
        if pdf_source_has_extracted_text(source) {
            reextractable_pdf_count += 1;
        } else if source.status == ProjectSourceStatus::Failed {
            failed_pdf_count += 1;
        } else {
            extractable_pdf_count += 1;
        }
    });

    ProjectSourceSelectionActionSummary {
        total_selected,
        all_selected_are_pdfs: total_selected > 0 && total_selected == pdf_count,
        usable_pdf_count,
        extractable_pdf_count,
        reextractable_pdf_count,
        failed_pdf_count,
    }
}

#[tauri::command(async)]
pub(crate) fn create_corpus_project_command(
    request: CreateCorpusProjectRequest,
) -> Result<ActiveProject, String> {
    create_corpus_project(request)
}

fn create_corpus_project(request: CreateCorpusProjectRequest) -> Result<ActiveProject, String> {
    let root = normalise_selected_path(&request.root_path)?;
    if fs::exists(&root) && !fs::is_dir(&root) {
        return Err("Choose a folder for the CorpusWright project.".to_string());
    }
    let name = normalise_project_name(&request.name)?;
    let description = normalise_project_description(request.description);

    fs::create_dir_all(&root)
        .map_err(|error| format!("Could not create project folder: {error}"))?;
    let root = canonical_or_original(root);
    let manifest_path = manifest_path_for_root(&root);
    if fs::exists(&manifest_path) {
        return Err("This folder already contains a CorpusWright project.".to_string());
    }

    fs::create_dir_all(&root.join(PROJECT_DIR).join("cache"))
        .map_err(|error| format!("Could not create project metadata folder: {error}"))?;
    fs::create_dir_all(&root.join("sources"))
        .map_err(|error| format!("Could not create project sources folder: {error}"))?;
    fs::create_dir_all(&root.join("processed"))
        .map_err(|error| format!("Could not create project processed folder: {error}"))?;
    fs::create_dir_all(&root.join("exports"))
        .map_err(|error| format!("Could not create project exports folder: {error}"))?;

    let manifest = new_manifest(&root, Vec::new(), name, Some(request.language), description);
    write_manifest(&manifest_path, &manifest)?;
    save_project_source_manifest(&root, &ProjectSourceManifest::default())?;
    active_project_from_manifest(&manifest, &manifest_path)
}

#[tauri::command(async)]
pub(crate) fn open_corpus_project_command(path: String) -> Result<ActiveProject, String> {
    open_corpus_project(&path)
}

fn open_corpus_project(path: &str) -> Result<ActiveProject, String> {
    let selected = normalise_selected_path(path)?;
    let manifest_path = selected_manifest_path(&selected);
    let manifest = read_manifest(&manifest_path)?;
    active_project_from_manifest(&manifest, &manifest_path)
}

#[tauri::command(async)]
pub(crate) fn initialise_folder_as_corpus_project_command(
    request: CreateCorpusProjectRequest,
) -> Result<ActiveProject, String> {
    initialise_folder_as_corpus_project(request)
}

fn initialise_folder_as_corpus_project(
    request: CreateCorpusProjectRequest,
) -> Result<ActiveProject, String> {
    let root = normalise_selected_path(&request.root_path)?;
    if !fs::exists(&root) {
        return Err("Choose an existing folder to open as a CorpusWright project.".to_string());
    }
    if !fs::is_dir(&root) {
        return Err("Choose a folder to open as a CorpusWright project.".to_string());
    }

    let root = canonical_or_original(root);
    let manifest_path = manifest_path_for_root(&root);
    if fs::exists(&manifest_path) {
        let manifest = read_manifest(&manifest_path)?;
        return active_project_from_manifest(&manifest, &manifest_path);
    }

    let name = normalise_project_name(&request.name)?;
    let description = normalise_project_description(request.description);

    fs::create_dir_all(&root.join(PROJECT_DIR).join("cache"))
        .map_err(|error| format!("Could not create project metadata folder: {error}"))?;
    fs::create_dir_all(&root.join(PROJECT_DIR).join("processed"))
        .map_err(|error| format!("Could not create project processed folder: {error}"))?;
    fs::create_dir_all(&root.join(PROJECT_DIR).join("exports"))
        .map_err(|error| format!("Could not create project exports folder: {error}"))?;

    let manifest = new_manifest(
        &root,
        vec![root.clone()],
        name,
        Some(request.language),
        description,
    );
    write_manifest(&manifest_path, &manifest)?;
    save_project_source_manifest(&root, &ProjectSourceManifest::default())?;
    active_project_from_manifest(&manifest, &manifest_path)
}

#[tauri::command(async)]
pub(crate) fn upgrade_project_language_command(
    path: String,
    language: ProjectLanguage,
) -> Result<ActiveProject, String> {
    upgrade_project_language(&path, language)
}

fn upgrade_project_language(
    path: &str,
    language: ProjectLanguage,
) -> Result<ActiveProject, String> {
    let selected = normalise_selected_path(path)?;
    let manifest_path = selected_manifest_path(&selected);
    let mut manifest = read_manifest(&manifest_path)?;
    manifest.language = Some(language);
    manifest.updated_at = now_rfc3339();
    write_manifest(&manifest_path, &manifest)?;
    active_project_from_manifest(&manifest, &manifest_path)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn query_project_sources_command(
    root_path: String,
    query: String,
    status_filter: Option<ProjectSourceStatus>,
    kind_filter: Option<ProjectSourceKind>,
    offset: usize,
    limit: usize,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<ProjectSourcePage, String> {
    query_project_sources(
        &inventory,
        &root_path,
        ProjectSourceQuery {
            query,
            status_filter,
            kind_filter,
            offset,
            limit,
        },
    )
}

fn query_project_sources(
    inventory: &ProjectSourceInventoryState,
    root_path: &str,
    query: ProjectSourceQuery,
) -> Result<ProjectSourcePage, String> {
    let root = validated_project_root(root_path)?;
    inventory.with_manifest(&root, |manifest| {
        query_project_source_manifest(manifest, &query)
    })
}

#[tauri::command(async)]
pub(crate) fn query_project_source_selection_action_summary_command(
    root_path: String,
    selection: ProjectSourceSelectionDescriptor,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<ProjectSourceSelectionActionSummary, String> {
    query_project_source_selection_action_summary(&inventory, &root_path, &selection)
}

fn query_project_source_selection_action_summary(
    inventory: &ProjectSourceInventoryState,
    root_path: &str,
    selection: &ProjectSourceSelectionDescriptor,
) -> Result<ProjectSourceSelectionActionSummary, String> {
    let root = validated_project_root(root_path)?;
    inventory.with_manifest(&root, |manifest| {
        selection_action_summary(manifest, selection)
    })
}

#[tauri::command(async)]
pub(crate) fn resolve_project_source_selection_pdf_paths_command(
    root_path: String,
    selection: ProjectSourceSelectionDescriptor,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<Vec<String>, String> {
    resolve_project_source_selection_pdf_paths(&inventory, &root_path, &selection)
}

fn resolve_project_source_selection_pdf_paths(
    inventory: &ProjectSourceInventoryState,
    root_path: &str,
    selection: &ProjectSourceSelectionDescriptor,
) -> Result<Vec<String>, String> {
    let root = validated_project_root(root_path)?;
    inventory.with_manifest(&root, |manifest| {
        let mut total_selected = 0;
        let mut non_pdf_selected = false;
        let mut paths = Vec::new();

        selected_project_sources(manifest, selection, |source| {
            total_selected += 1;
            if source.kind != ProjectSourceKind::Pdf {
                non_pdf_selected = true;
                return;
            }
            if pdf_source_has_usable_route(source) {
                paths.push(source.path.to_string_lossy().to_string());
            }
        });

        if total_selected == 0 {
            return Err("Select at least one PDF source.".to_string());
        }
        if non_pdf_selected {
            return Err("Select PDF sources only.".to_string());
        }
        if paths.is_empty() {
            return Err("No selected PDF sources can be extracted.".to_string());
        }

        Ok(paths)
    })?
}

#[tauri::command(async)]
pub(crate) fn fast_import_project_source_files_command(
    root_path: String,
    paths: Vec<String>,
    window: Window,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<ProjectSourceFastImportResult, String> {
    fast_import_project_source_files(&inventory, &root_path, paths, |progress| {
        let _ = window.emit("project-source-import-progress", progress);
    })
}

fn fast_import_project_source_files(
    inventory: &ProjectSourceInventoryState,
    root_path: &str,
    paths: Vec<String>,
    mut on_progress: impl FnMut(ProjectSourceImportProgress),
) -> Result<ProjectSourceFastImportResult, String> {
    let root = validated_project_root(root_path)?;
    let paths = paths.into_iter().map(PathBuf::from).collect::<Vec<_>>();
    if paths_require_pdf_handling(&paths) {
        return Ok(ProjectSourceFastImportResult {
            imported: false,
            requires_pdf_handling: true,
            added_count: 0,
            duplicate_count: 0,
            ignored_count: 0,
        });
    }

    let update = add_project_source_paths_with_progress(&root, paths, |current, total| {
        on_progress(ProjectSourceImportProgress {
            current,
            total,
            status: "registering",
        });
    })?;
    let result = ProjectSourceFastImportResult {
        imported: true,
        requires_pdf_handling: false,
        added_count: update.added_count,
        duplicate_count: update.duplicate_count,
        ignored_count: 0,
    };
    inventory.replace(&root, update.manifest);
    Ok(result)
}

fn paths_require_pdf_handling(paths: &[PathBuf]) -> bool {
    paths
        .iter()
        .any(|path| kind_for_path(path) == ProjectSourceKind::Pdf)
}

#[tauri::command(async)]
pub(crate) fn fast_import_project_source_folder_command(
    root_path: String,
    folder_path: String,
    window: Window,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<ProjectSourceFastImportResult, String> {
    fast_import_project_source_folder(&inventory, &root_path, &folder_path, |progress| {
        let _ = window.emit("project-source-import-progress", progress);
    })
}

fn fast_import_project_source_folder(
    inventory: &ProjectSourceInventoryState,
    root_path: &str,
    folder_path: &str,
    mut on_progress: impl FnMut(ProjectSourceImportProgress),
) -> Result<ProjectSourceFastImportResult, String> {
    let root = validated_project_root(root_path)?;
    on_progress(ProjectSourceImportProgress {
        current: 0,
        total: 0,
        status: "scanning",
    });
    let report = scan_source_folder(folder_path)?;
    if report.summary.document_type_counts.pdf > 0 {
        return Ok(ProjectSourceFastImportResult {
            imported: false,
            requires_pdf_handling: true,
            added_count: 0,
            duplicate_count: 0,
            ignored_count: report.files_ignored,
        });
    }

    let paths = report
        .files
        .into_iter()
        .map(|record| record.source_path)
        .collect();
    let update = add_project_source_paths_with_progress(&root, paths, |current, total| {
        on_progress(ProjectSourceImportProgress {
            current,
            total,
            status: "registering",
        });
    })?;
    let result = ProjectSourceFastImportResult {
        imported: true,
        requires_pdf_handling: false,
        added_count: update.added_count,
        duplicate_count: update.duplicate_count,
        ignored_count: report.files_ignored,
    };
    inventory.replace(&root, update.manifest);
    Ok(result)
}

#[tauri::command(async)]
pub(crate) fn review_project_source_files_import_command(
    root_path: String,
    paths: Vec<String>,
) -> Result<ProjectSourceImportReview, String> {
    review_project_source_files_import(&root_path, paths)
}

fn review_project_source_files_import(
    root_path: &str,
    paths: Vec<String>,
) -> Result<ProjectSourceImportReview, String> {
    let root = validated_project_root(root_path)?;
    let paths = paths.into_iter().map(PathBuf::from).collect();
    review_project_source_paths(root, paths, 0)
}

#[tauri::command(async)]
pub(crate) fn review_project_source_folder_import_command(
    root_path: String,
    folder_path: String,
) -> Result<ProjectSourceImportReview, String> {
    review_project_source_folder_import(&root_path, &folder_path)
}

fn review_project_source_folder_import(
    root_path: &str,
    folder_path: &str,
) -> Result<ProjectSourceImportReview, String> {
    let root = validated_project_root(root_path)?;
    let report = scan_source_folder(folder_path)?;
    let paths = report
        .files
        .into_iter()
        .map(|record| record.source_path)
        .collect();
    review_project_source_paths(root, paths, report.files_ignored)
}

#[tauri::command(async)]
pub(crate) fn confirm_project_source_files_import_command(
    root_path: String,
    paths: Vec<String>,
    pdf_handling_overrides: Vec<ProjectSourcePdfHandlingOverrideRequest>,
) -> Result<ProjectSourceImportResult, String> {
    confirm_project_source_files_import(&root_path, paths, pdf_handling_overrides)
}

fn confirm_project_source_files_import(
    root_path: &str,
    paths: Vec<String>,
    pdf_handling_overrides: Vec<ProjectSourcePdfHandlingOverrideRequest>,
) -> Result<ProjectSourceImportResult, String> {
    let root = validated_project_root(root_path)?;
    let paths = paths.into_iter().map(PathBuf::from).collect();
    let update = add_project_source_paths_with_pdf_handling(
        root,
        paths,
        ProjectSourceImportPolicy::Recommended,
        PdfOcrQuality::Balanced,
        pdf_handling_overrides
            .into_iter()
            .map(pdf_handling_override_from_request)
            .collect(),
    )?;
    Ok(ProjectSourceImportResult {
        added_count: update.added_count,
        duplicate_count: update.duplicate_count,
    })
}

#[tauri::command(async)]
pub(crate) fn confirm_project_source_folder_import_command(
    root_path: String,
    folder_path: String,
    pdf_handling_overrides: Vec<ProjectSourcePdfHandlingOverrideRequest>,
) -> Result<ProjectSourceImportResult, String> {
    confirm_project_source_folder_import(&root_path, &folder_path, pdf_handling_overrides)
}

fn confirm_project_source_folder_import(
    root_path: &str,
    folder_path: &str,
    pdf_handling_overrides: Vec<ProjectSourcePdfHandlingOverrideRequest>,
) -> Result<ProjectSourceImportResult, String> {
    let root = validated_project_root(root_path)?;
    let report = scan_source_folder(folder_path)?;
    let paths = report
        .files
        .into_iter()
        .map(|record| record.source_path)
        .collect();
    let update = add_project_source_paths_with_pdf_handling(
        root,
        paths,
        ProjectSourceImportPolicy::Recommended,
        PdfOcrQuality::Balanced,
        pdf_handling_overrides
            .into_iter()
            .map(pdf_handling_override_from_request)
            .collect(),
    )?;
    Ok(ProjectSourceImportResult {
        added_count: update.added_count,
        duplicate_count: update.duplicate_count,
    })
}

pub(crate) fn load_project_source_records(root_path: String) -> Result<ScanReport, String> {
    let root = validated_project_root(&root_path)?;
    let manifest = load_project_source_manifest(&root)?;
    let route_by_path = manifest
        .sources
        .iter()
        .map(|source| (canonical_or_original(source.path.clone()), source))
        .collect::<HashMap<_, _>>();
    let paths = manifest
        .sources
        .iter()
        .filter(|source| source.kind != ProjectSourceKind::Unknown)
        .filter(|source| source.status != ProjectSourceStatus::Failed)
        .map(|source| source.path.clone())
        .collect::<Vec<_>>();
    let mut report = load_files(paths).map_err(|error| format!("{error:?}"))?;

    for record in &mut report.files {
        let key = canonical_or_original(record.source_path.clone());
        if let Some(source) = route_by_path.get(&key) {
            record.extraction_route = Some(source.extraction_route);
            record.pdf_profile = source.pdf_profile;
            record.ocr_quality = source.ocr_quality;
        }
    }

    report.root = root.clone();
    report.summary.root = root;
    Ok(report)
}

pub(crate) fn load_project_source_inventory(
    root_path: String,
) -> Result<(PathBuf, ProjectSourceManifest), String> {
    let root = validated_project_root(&root_path)?;
    let manifest = load_project_source_manifest(&root)?;
    Ok((root, manifest))
}

pub(crate) fn update_project_source_pdf_profiles_command(
    root_path: String,
    paths: Vec<String>,
    profile: ProjectSourcePdfProfile,
    ocr_quality: PdfOcrQuality,
) -> Result<(), String> {
    update_project_source_pdf_profiles_for_root(&root_path, paths, profile, ocr_quality)
}

fn update_project_source_pdf_profiles_for_root(
    root_path: &str,
    paths: Vec<String>,
    profile: ProjectSourcePdfProfile,
    ocr_quality: PdfOcrQuality,
) -> Result<(), String> {
    let root = validated_project_root(root_path)?;
    let paths = paths.into_iter().map(PathBuf::from).collect();
    update_project_source_pdf_profiles(root, paths, profile, ocr_quality)?;
    Ok(())
}

/// Applies per-source PDF handling overrides to existing project sources.
/// Unlike the bulk profile command, this preserves per-source handling choices
/// so that re-extract can change handling at the row level.
#[tauri::command(async)]
pub(crate) fn update_project_source_pdf_handling_command(
    root_path: String,
    overrides: Vec<ProjectSourcePdfHandlingOverrideRequest>,
) -> Result<(), String> {
    update_project_source_pdf_handling_for_root(&root_path, overrides)
}

/// Applies per-source PDF handling overrides to existing project sources.
/// Unlike the bulk profile command, this preserves per-source handling choices
/// so that re-extract can change handling at the row level.
fn update_project_source_pdf_handling_for_root(
    root_path: &str,
    overrides: Vec<ProjectSourcePdfHandlingOverrideRequest>,
) -> Result<(), String> {
    let root = validated_project_root(root_path)?;
    update_project_source_pdf_handling(
        root,
        overrides
            .into_iter()
            .map(pdf_handling_override_from_request)
            .collect(),
    )?;
    Ok(())
}

/// Only a genuinely absent file is an empty set. Damage and inaccessible files
/// are errors, not a licence to replace existing decisions.
fn read_repeated_artifact_decisions(path: &Path) -> Result<String, String> {
    let content = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if !fs::is_absent(path) {
                return Err("Repeated artefact decisions path cannot be read.".into());
            }
            return Ok(empty_repeated_artifact_decisions_json());
        }
        Err(error) => return Err(format!("Could not read decisions: {error}")),
    };
    validate_repeated_artifact_decisions_json(&content)?;
    Ok(content)
}

#[tauri::command(async)]
pub(crate) fn load_repeated_artifact_decisions_command(
    root_path: String,
) -> Result<String, String> {
    load_repeated_artifact_decisions(&root_path)
}

fn load_repeated_artifact_decisions(root_path: &str) -> Result<String, String> {
    let root = validated_project_root(root_path)?;
    let path = root.join(PROJECT_DIR).join(REPEATED_ARTIFACTS_FILE);
    read_repeated_artifact_decisions(&path)
}

fn replace_repeated_artifact_decisions(
    path: &Path,
    expected: &str,
    content: &str,
) -> Result<(), String> {
    // The comparison and staged replacement must be indivisible with respect to
    // another decision save in this process.
    static DECISIONS_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = DECISIONS_LOCK
        .lock()
        .map_err(|_| "Decision file lock is unavailable.".to_string())?;
    validate_repeated_artifact_decisions_json(content)?;
    let current = read_repeated_artifact_decisions(path)?;
    if current != expected {
        return Err(
            "Repeated artefact decisions have changed. Reopen the project before saving.".into(),
        );
    }
    fs::atomic_write(path, content.as_bytes())
}

#[tauri::command(async)]
pub(crate) fn save_repeated_artifact_decisions_command(
    root_path: String,
    content: String,
    expected_content: String,
) -> Result<(), String> {
    save_repeated_artifact_decisions(&root_path, &content, &expected_content)
}

fn save_repeated_artifact_decisions(
    root_path: &str,
    content: &str,
    expected: &str,
) -> Result<(), String> {
    let root = validated_project_root(root_path)?;
    let path = root.join(PROJECT_DIR).join(REPEATED_ARTIFACTS_FILE);
    replace_repeated_artifact_decisions(&path, expected, content)
}

fn pdf_handling_override_from_request(
    request: ProjectSourcePdfHandlingOverrideRequest,
) -> ProjectSourcePdfHandlingOverride {
    ProjectSourcePdfHandlingOverride {
        path: PathBuf::from(request.path),
        pdf_profile: request.pdf_profile,
        ocr_quality: request.ocr_quality,
    }
}

fn scan_source_folder(folder_path: &str) -> Result<ScanReport, String> {
    let folder = normalise_selected_path(folder_path)?;
    if !fs::exists(&folder) {
        return Err("Choose an existing folder to add source files.".to_string());
    }
    if !fs::is_dir(&folder) {
        return Err("Choose a folder to add source files.".to_string());
    }

    scan_directory(&folder).map_err(|error| format!("{error:?}"))
}

fn normalise_selected_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Choose a project folder.".to_string());
    }
    Ok(PathBuf::from(trimmed))
}

fn manifest_path_for_root(root: &Path) -> PathBuf {
    root.join(PROJECT_DIR).join(MANIFEST_FILE)
}

fn selected_manifest_path(selected: &Path) -> PathBuf {
    if fs::is_file(selected)
        && selected
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case(MANIFEST_FILE))
    {
        return selected.to_path_buf();
    }
    manifest_path_for_root(selected)
}

pub(crate) fn validated_project_root(root_path: &str) -> Result<PathBuf, String> {
    let selected = normalise_selected_path(root_path)?;
    let manifest_path = manifest_path_for_root(&selected);
    let manifest = read_manifest(&manifest_path)?;
    Ok(project_root_from_manifest_path(&manifest_path)
        .map(canonical_or_original)
        .unwrap_or(manifest.root_path))
}

pub(crate) fn processed_output_dir_for_root(root: &Path) -> Result<PathBuf, String> {
    let manifest = read_manifest(&manifest_path_for_root(root))?;
    if manifest.source_roots.is_empty() {
        Ok(root.join("processed"))
    } else {
        Ok(root.join(PROJECT_DIR).join("processed"))
    }
}

pub(crate) fn project_language_for_root(root: &Path) -> Result<ProjectLanguage, String> {
    read_manifest(&manifest_path_for_root(root))?
        .language
        .ok_or_else(|| PROJECT_LANGUAGE_UPGRADE_REQUIRED.to_string())
}

fn project_root_from_manifest_path(manifest_path: &Path) -> Option<PathBuf> {
    manifest_path
        .parent()
        .and_then(|metadata_dir| metadata_dir.parent())
        .map(Path::to_path_buf)
}

fn canonical_or_original(path: PathBuf) -> PathBuf {
    fs::canonicalize_or_original(path)
}

fn empty_repeated_artifact_decisions_json() -> String {
    "{\n  \"version\": 1,\n  \"decisions\": {}\n}".to_string()
}

fn validate_repeated_artifact_decisions_json(content: &str) -> Result<(), String> {
    let value: serde_json::Value = serde_json::from_str(content)
        .map_err(|error| format!("Repeated artefact decisions are not valid JSON: {error}"))?;
    let object = value
        .as_object()
        .ok_or_else(|| "Repeated artefact decisions must be a JSON object.".to_string())?;
    if object.get("version").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err("Repeated artefact decisions must use version 1.".to_string());
    }
    let decisions = object
        .get("decisions")
        .and_then(serde_json::Value::as_object)
        .ok_or_else(|| {
            "Repeated artefact decisions must contain a decisions object.".to_string()
        })?;
    for entry in decisions.values() {
        let string = |name: &str| entry.get(name).and_then(serde_json::Value::as_str);
        if !matches!(
            string("decision"),
            Some("accepted" | "dismissed" | "kept" | "ignored")
        ) || !matches!(string("matcher_kind"), Some("literal" | "normalized_line"))
            || !matches!(
                string("scope"),
                Some("anywhere" | "whole_line" | "page_top" | "page_bottom" | "page_top_or_bottom")
            )
            || [
                "candidate_signature",
                "candidate_text",
                "rule_id",
                "updated_at",
            ]
            .iter()
            .any(|field| string(field).is_none())
        {
            return Err("Repeated artefact decisions are damaged.".into());
        }
    }
    Ok(())
}

fn normalise_project_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Project name is required.".to_string());
    }
    Ok(name.to_string())
}

fn normalise_project_description(description: Option<String>) -> Option<String> {
    description
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn new_manifest(
    root: &Path,
    source_roots: Vec<PathBuf>,
    name: String,
    language: Option<ProjectLanguage>,
    notes: Option<String>,
) -> CorpusProjectManifest {
    let now = now_rfc3339();
    CorpusProjectManifest {
        project_version: PROJECT_VERSION,
        tokenizer_version: corpuswright_core::text::tokenisation::TOKENIZER_VERSION.to_string(),
        name,
        root_path: root.to_path_buf(),
        created_at: now.clone(),
        updated_at: now,
        source_roots,
        language,
        notes,
    }
}

fn write_manifest(manifest_path: &Path, manifest: &CorpusProjectManifest) -> Result<(), String> {
    if let Some(parent) = manifest_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create project metadata folder: {error}"))?;
    }
    let json = serde_json::to_string_pretty(manifest)
        .map_err(|error| format!("Could not serialise project manifest: {error}"))?;
    fs::atomic_write(manifest_path, json.as_bytes())
        .map_err(|error| format!("Could not write project manifest: {error}"))
}

fn read_manifest(manifest_path: &Path) -> Result<CorpusProjectManifest, String> {
    if let Some(root) = project_root_from_manifest_path(manifest_path)
        && fs::exists(&root.join(PROJECT_DIR).join(PREPARATION_UPGRADE_FILE))
    {
        let _guard =
            corpuswright_core::preparation::exclusions::project_context::exclusions_file_lock()?;
        recover_preparation_upgrade(&root)?;
    }
    read_manifest_unlocked(manifest_path)
}

fn read_manifest_unlocked(manifest_path: &Path) -> Result<CorpusProjectManifest, String> {
    if !fs::exists(manifest_path) {
        return Err("This folder does not contain a CorpusWright project.".to_string());
    }
    if !fs::is_file(manifest_path) {
        return Err("The CorpusWright project manifest is not a file.".to_string());
    }
    let content = fs::read_to_string(manifest_path)
        .map_err(|error| format!("Could not read project manifest: {error}"))?;
    let version: CorpusProjectManifestVersion = serde_json::from_str(&content)
        .map_err(|error| format!("Project manifest is not valid JSON: {error}"))?;
    if !(MIN_SUPPORTED_PROJECT_VERSION..=MAX_SUPPORTED_PROJECT_VERSION)
        .contains(&version.project_version)
    {
        return Err(format!(
            "Unsupported CorpusWright project version: {}. This build supports project versions {}-{}.",
            version.project_version, MIN_SUPPORTED_PROJECT_VERSION, MAX_SUPPORTED_PROJECT_VERSION
        ));
    }
    let manifest: CorpusProjectManifest = serde_json::from_str(&content)
        .map_err(|error| format!("Project manifest is not valid JSON: {error}"))?;
    if manifest.name.trim().is_empty() {
        return Err("Project manifest is missing a project name.".to_string());
    }
    Ok(manifest)
}

pub(crate) fn project_version_for_root(root: &Path) -> Result<u32, String> {
    Ok(read_manifest(&manifest_path_for_root(root))?.project_version)
}

/// A pending first-exclusion write can only be interrupted between two whole-file
/// replacements. If no decisions reached disk, restore the previous manifest bytes.
fn recover_preparation_upgrade(root: &Path) -> Result<(), String> {
    let marker = root.join(PROJECT_DIR).join(PREPARATION_UPGRADE_FILE);
    let old = match fs::read(&marker) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Could not recover preparation exclusions: {error}")),
    };
    let previous: CorpusProjectManifest = serde_json::from_slice(&old)
        .map_err(|error| format!("Invalid preparation upgrade recovery file: {error}"))?;
    if !(MIN_SUPPORTED_PROJECT_VERSION..=PROJECT_VERSION).contains(&previous.project_version) {
        return Err("Invalid previous project version in preparation recovery file.".into());
    }
    if load_exclusions(root, false)?.entries.is_empty() {
        fs::atomic_write(&manifest_path_for_root(root), &old)?;
    } else if read_manifest_unlocked(&manifest_path_for_root(root))?.project_version != 3 {
        return Err(
            "Preparation upgrade was interrupted with inconsistent project metadata.".into(),
        );
    }
    fs::remove_file(&marker)
        .map_err(|error| format!("Could not finish preparation upgrade recovery: {error}"))
}

/// Called under the exclusions file lock. Old projects are upgraded only when
/// committing their first non-empty decision set. A recovery marker covers the
/// interval between the atomic manifest and sidecar replacements.
fn save_project_exclusion_set(root: &Path, set: &PreparationExclusionSet) -> Result<u32, String> {
    let path = manifest_path_for_root(root);
    recover_preparation_upgrade(root)?;
    let mut manifest = read_manifest_unlocked(&path)?;
    if manifest.project_version >= 3 {
        save_exclusions(root, set)?;
        return Ok(manifest.project_version);
    }
    if set.entries.is_empty() {
        return Ok(manifest.project_version);
    }
    let old =
        fs::read(&path).map_err(|error| format!("Could not read project metadata: {error}"))?;
    let marker = root.join(PROJECT_DIR).join(PREPARATION_UPGRADE_FILE);
    fs::atomic_write(&marker, &old)?;
    manifest.project_version = 3;
    manifest.updated_at = now_rfc3339();
    let upgraded = serde_json::to_vec_pretty(&manifest).map_err(|error| error.to_string())?;
    if let Err(error) = fs::atomic_write(&path, &upgraded).and_then(|_| save_exclusions(root, set))
    {
        // If rollback is interrupted, opening through this version recovers from the marker.
        fs::atomic_write(&path, &old)?;
        fs::remove_file(&marker).map_err(|error| {
            format!("Could not remove preparation upgrade recovery file: {error}")
        })?;
        return Err(error);
    }
    fs::remove_file(&marker)
        .map_err(|error| format!("Could not finish preparation upgrade: {error}"))?;
    Ok(manifest.project_version)
}

fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn active_project_from_manifest(
    manifest: &CorpusProjectManifest,
    manifest_path: &Path,
) -> Result<ActiveProject, String> {
    let language = manifest
        .language
        .ok_or_else(|| PROJECT_LANGUAGE_UPGRADE_REQUIRED.to_string())?;
    let actual_root = project_root_from_manifest_path(manifest_path)
        .map(canonical_or_original)
        .unwrap_or_else(|| manifest.root_path.clone());
    let source_roots = manifest
        .source_roots
        .iter()
        .map(|source_root| {
            if *source_root == manifest.root_path {
                path_to_string(&actual_root)
            } else {
                path_to_string(source_root)
            }
        })
        .collect();

    settings::load_prepare_settings(&actual_root)?;
    let set = load_exclusions(&actual_root, manifest.project_version >= 3)?;
    if manifest.project_version < 3 && !set.entries.is_empty() {
        return Err("This project contains preparation exclusions but its project version does not support them.".into());
    }
    Ok(ActiveProject {
        name: manifest.name.clone(),
        root_path: path_to_string(&actual_root),
        manifest_path: path_to_string(manifest_path),
        project_version: manifest.project_version,
        prepare_exclusions_digest: set.digest(),
        tokenizer_version: Some(manifest.tokenizer_version.clone()),
        current_tokenizer_version: Some(
            corpuswright_core::text::tokenisation::TOKENIZER_VERSION.to_string(),
        ),
        source_roots,
        language,
        description: manifest.notes.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use corpuswright_core::project::sources::{ProjectSource, load_project_source_manifest};
    use std::fs;
    use std::path::Path;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn project_records_its_original_tokenisation_version() {
        let root = unique_temp_dir("tokenisation-version");
        let opened = create_project(&root);
        assert_eq!(
            opened.tokenizer_version.as_deref(),
            Some(corpuswright_core::text::tokenisation::TOKENIZER_VERSION)
        );
        let path = manifest_path_for_root(&root);
        let mut previous: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        previous
            .as_object_mut()
            .unwrap()
            .remove("tokenizer_version");
        fs::write(&path, serde_json::to_vec(&previous).unwrap()).unwrap();
        let manifest = read_manifest(&path).unwrap();
        let opened = active_project_from_manifest(&manifest, &path).unwrap();
        assert_eq!(opened.tokenizer_version.as_deref(), Some("1"));
        assert_eq!(
            opened.current_tokenizer_version.as_deref(),
            Some(corpuswright_core::text::tokenisation::TOKENIZER_VERSION)
        );
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&path).unwrap()).unwrap(),
            previous
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn repeated_decisions_preserve_corruption_and_reject_stale_saves() {
        let dir = unique_temp_dir("decision-integrity");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("decisions.json");
        let empty = empty_repeated_artifact_decisions_json();
        assert_eq!(read_repeated_artifact_decisions(&path).unwrap(), empty);
        let another = r#"{"version":1,"decisions":{}}"#;
        replace_repeated_artifact_decisions(&path, &empty, another).unwrap();
        assert!(replace_repeated_artifact_decisions(&path, &empty, &empty).is_err());
        assert_eq!(read_repeated_artifact_decisions(&path).unwrap(), another);
        fs::write(&path, b"{damaged").unwrap();
        assert!(read_repeated_artifact_decisions(&path).is_err());
        assert!(replace_repeated_artifact_decisions(&path, another, &empty).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{damaged");
        let directory = dir.join("not-file");
        fs::create_dir(&directory).unwrap();
        assert!(read_repeated_artifact_decisions(&directory).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "corpuswright-project-{label}-{}-{nanos}",
            std::process::id()
        ))
    }

    fn cleanup(path: &Path) {
        let _ = fs::remove_dir_all(path);
    }

    fn path_to_string(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn project_name_from_root(root: &Path) -> String {
        root.file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.trim().is_empty())
            .unwrap_or("CorpusWright Project")
            .to_string()
    }

    fn create_request(root: &Path) -> CreateCorpusProjectRequest {
        CreateCorpusProjectRequest {
            root_path: path_to_string(root),
            name: project_name_from_root(root),
            language: ProjectLanguage::En,
            description: None,
        }
    }

    fn create_project(root: &Path) -> ActiveProject {
        create_corpus_project_command(create_request(root)).unwrap()
    }

    #[test]
    fn removal_suspends_decisions_instead_of_recovering_by_checksum() {
        use corpuswright_core::preparation::exclusions::{
            PreparationExclusionSet, load_exclusions, resolve_exclusions,
        };
        use corpuswright_core::preparation::inspection::PreparationLineRange;
        use corpuswright_core::project::sources::{
            add_project_source_paths, stable_project_source_id,
        };
        let root = unique_temp_dir("suspended-texts");
        create_project(&root);
        let a = root.join("a.txt");
        let b = root.join("b.txt");
        let pdf = root.join("image.pdf");
        let original = "NOTICE\nBody";
        fs::write(&a, original).unwrap();
        fs::write(&b, original).unwrap();
        fs::write(
            &pdf,
            corpuswright_test_support::image_only_pdf_bytes().unwrap(),
        )
        .unwrap();
        add_project_source_paths(&root, vec![a.clone(), b.clone(), pdf.clone()]).unwrap();
        let initial = load_project_source_manifest(&root).unwrap();
        let mut set = PreparationExclusionSet::default();
        set.replace(
            stable_project_source_id(&root, &a),
            original,
            vec![PreparationLineRange { start: 0, end: 0 }],
        )
        .unwrap();
        save_project_exclusion_set(&root, &set).unwrap();
        let inventory = ProjectSourceInventoryState::new();
        let suspended = suspension::Suspended::default();
        let remove = |s: &ProjectSource| s.path != b;
        for changed in [false, true] {
            let result = suspended
                .0
                .update(&root, "session".into(), &inventory, Some(&remove))
                .unwrap();
            assert_eq!(result.removed_count, 2);
            assert!(result.digest.is_none());
            assert!(load_exclusions(&root, true).unwrap().entries.is_empty());
            assert_eq!(
                load_project_source_manifest(&root).unwrap().sources.len(),
                1
            );
            if changed {
                fs::write(&a, "New text").unwrap();
            }
            suspended
                .0
                .update(&root, "session".into(), &inventory, None)
                .unwrap();
            let restored = load_project_source_manifest(&root).unwrap();
            assert_eq!(restored.sources.len(), 3);
            assert!(initial.sources.iter().all(|s| restored.sources.contains(s)));
            let saved = load_exclusions(&root, true).unwrap();
            assert_eq!(saved, set);
            let ids = restored.sources.iter().map(|s| s.id.clone()).collect();
            let records = load_project_source_records(path_to_string(&root))
                .unwrap()
                .files;
            let resolved = resolve_exclusions(&root, &records, &ids, &saved, |r| {
                fs::read_to_string(&r.source_path).map_err(|e| e.to_string())
            })
            .unwrap();
            assert_eq!(resolved.report.texts_not_applied, usize::from(changed));
            assert!(
                resolved
                    .report
                    .applied
                    .iter()
                    .all(|entry| entry.source_path == a)
            );
        }
        suspended.clear();
        assert!(
            suspended
                .0
                .update(&root, "session".into(), &inventory, None)
                .is_err()
        );
        cleanup(&root);
    }

    #[test]
    fn preparation_settings_round_trip_without_changing_project_version() {
        use corpuswright_core::preparation::cleaning::CleaningConfig;
        use corpuswright_core::preparation::exclusions::{
            PreparationExclusionSet, save_exclusions,
        };

        for version in [1, 2, 3] {
            let root = unique_temp_dir("preparation-settings");
            create_project(&root);
            let manifest_path = manifest_path_for_root(&root);
            let mut manifest = read_manifest(&manifest_path).unwrap();
            manifest.project_version = version;
            write_manifest(&manifest_path, &manifest).unwrap();
            if version == 3 {
                save_exclusions(&root, &PreparationExclusionSet::default()).unwrap();
            }
            let before = fs::read(&manifest_path).unwrap();
            let root_path = path_to_string(&root);
            let settings_path = root.join(PROJECT_DIR).join("prepare-settings.json");
            assert!(
                settings::read_prepare_settings_command(root_path.clone())
                    .unwrap()
                    .is_none()
            );
            assert!(!settings_path.exists());

            let mut config = CleaningConfig {
                lowercase: true,
                remove_patterns: vec!["notice".into()],
                prepare_exclusions_digest: Some("separately persisted".into()),
                ..CleaningConfig::default()
            };
            settings::save_prepare_settings_command(root_path.clone(), config.clone()).unwrap();
            config.prepare_exclusions_digest = None;
            assert_eq!(
                settings::read_prepare_settings_command(root_path.clone()).unwrap(),
                Some(config.clone())
            );
            let opened = open_corpus_project_command(root_path.clone()).unwrap();
            assert_eq!(opened.project_version, version);
            assert_eq!(fs::read(&manifest_path).unwrap(), before);
            let json: serde_json::Value =
                serde_json::from_slice(&fs::read(&settings_path).unwrap()).unwrap();
            assert_eq!(json["version"], 1);
            assert!(
                json["cleaning_config"]
                    .get("prepare_exclusions_digest")
                    .is_none()
            );

            config.lowercase = false;
            settings::save_prepare_settings_command(root_path.clone(), config.clone()).unwrap();
            assert_eq!(
                settings::read_prepare_settings_command(root_path).unwrap(),
                Some(config)
            );
            cleanup(&root);
        }
    }

    #[test]
    fn damaged_and_newer_preparation_settings_cannot_be_opened_or_replaced() {
        use corpuswright_core::preparation::cleaning::CleaningConfig;

        let root = unique_temp_dir("invalid-preparation-settings");
        create_project(&root);
        let root_path = path_to_string(&root);
        let path = root.join(PROJECT_DIR).join("prepare-settings.json");
        for (contents, message) in [
            (r#"{damaged"#, "damaged"),
            (r#"{"version":1,"cleaning_config":null}"#, "damaged"),
            (
                r#"{"version":2}"#,
                "Unsupported preparation settings version: 2",
            ),
        ] {
            fs::write(&path, contents).unwrap();
            assert!(
                open_corpus_project_command(root_path.clone())
                    .unwrap_err()
                    .contains(message)
            );
            assert!(
                settings::read_prepare_settings_command(root_path.clone())
                    .unwrap_err()
                    .contains(message)
            );
            assert!(
                settings::save_prepare_settings_command(
                    root_path.clone(),
                    CleaningConfig::default()
                )
                .unwrap_err()
                .contains(message)
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), contents);
        }
        cleanup(&root);
    }

    #[test]
    fn project_versions_remain_unchanged_until_first_exclusion() {
        use corpuswright_core::preparation::exclusions::{
            PreparationExclusionSet, exclusions_path, project_context::exclusions_file_lock,
        };
        use corpuswright_core::preparation::inspection::PreparationLineRange;
        use corpuswright_core::project::sources::stable_project_source_id;
        for version in [1, 2] {
            let root = unique_temp_dir("preparation-exclusion-version");
            create_project(&root);
            let manifest_path = manifest_path_for_root(&root);
            let mut manifest = read_manifest(&manifest_path).unwrap();
            manifest.project_version = version;
            write_manifest(&manifest_path, &manifest).unwrap();
            let before = fs::read(&manifest_path).unwrap();
            let opened = open_corpus_project_command(path_to_string(&root)).unwrap();
            assert_eq!(opened.project_version, version);
            assert!(opened.prepare_exclusions_digest.is_none());
            {
                let _guard = exclusions_file_lock().unwrap();
                assert_eq!(
                    save_project_exclusion_set(&root, &PreparationExclusionSet::default()).unwrap(),
                    version
                );
            }
            assert_eq!(fs::read(&manifest_path).unwrap(), before);
            assert!(!exclusions_path(&root).exists());
            let mut set = PreparationExclusionSet::default();
            set.replace(
                stable_project_source_id(&root, root.join("source.txt")),
                "notice\nbody",
                vec![PreparationLineRange { start: 0, end: 0 }],
            )
            .unwrap();
            {
                let _guard = exclusions_file_lock().unwrap();
                assert_eq!(save_project_exclusion_set(&root, &set).unwrap(), 3);
            }
            let opened = open_corpus_project_command(path_to_string(&root)).unwrap();
            assert_eq!(opened.project_version, 3);
            assert_eq!(opened.prepare_exclusions_digest, set.digest());
            {
                let _guard = exclusions_file_lock().unwrap();
                save_project_exclusion_set(&root, &PreparationExclusionSet::default()).unwrap();
            }
            let opened = open_corpus_project_command(path_to_string(&root)).unwrap();
            assert_eq!(opened.project_version, 3);
            assert!(opened.prepare_exclusions_digest.is_none());
            fs::write(exclusions_path(&root), b"{damaged").unwrap();
            assert!(
                open_corpus_project_command(path_to_string(&root))
                    .unwrap_err()
                    .contains("damaged")
            );
            cleanup(&root);
        }
    }

    #[test]
    fn interrupted_first_exclusion_recovers_exact_project_manifest() {
        let root = unique_temp_dir("interrupted-preparation-upgrade");
        create_project(&root);
        let manifest_path = manifest_path_for_root(&root);
        let original = fs::read(&manifest_path).unwrap();
        // A crash after replacing project.json but before publishing the sidecar.
        fs::write(
            root.join(PROJECT_DIR).join(PREPARATION_UPGRADE_FILE),
            &original,
        )
        .unwrap();
        let mut manifest = read_manifest_unlocked(&manifest_path).unwrap();
        manifest.project_version = 3;
        write_manifest(&manifest_path, &manifest).unwrap();
        assert_eq!(
            open_corpus_project_command(path_to_string(&root))
                .unwrap()
                .project_version,
            2
        );
        assert_eq!(fs::read(&manifest_path).unwrap(), original);
        assert!(
            !root
                .join(PROJECT_DIR)
                .join(PREPARATION_UPGRADE_FILE)
                .exists()
        );
        cleanup(&root);
    }

    #[test]
    fn create_project_persists_name_language_description() {
        let root = unique_temp_dir("create");
        let result = create_corpus_project_command(CreateCorpusProjectRequest {
            root_path: path_to_string(&root),
            name: "  Field Interviews  ".to_string(),
            language: ProjectLanguage::Pt,
            description: Some("  Oral history corpus  ".to_string()),
        });

        assert!(result.is_ok());
        let project = result.unwrap();
        let manifest_path = manifest_path_for_root(&root);
        let manifest: CorpusProjectManifest =
            serde_json::from_str(&fs::read_to_string(&manifest_path).unwrap()).unwrap();

        assert_eq!(manifest.project_version, PROJECT_VERSION);
        assert_eq!(manifest.name, "Field Interviews");
        assert_eq!(manifest.language, Some(ProjectLanguage::Pt));
        assert_eq!(manifest.notes.as_deref(), Some("Oral history corpus"));
        assert_eq!(project.name, "Field Interviews");
        assert_eq!(project.language, ProjectLanguage::Pt);
        assert_eq!(project.description.as_deref(), Some("Oral history corpus"));
        assert!(manifest.source_roots.is_empty());
        assert!(root.join(PROJECT_DIR).join("cache").is_dir());
        assert!(root.join("sources").is_dir());
        assert!(root.join("processed").is_dir());
        assert!(root.join("exports").is_dir());

        cleanup(&root);
    }

    #[test]
    fn create_project_rejects_missing_or_unsupported_language() {
        let root = unique_temp_dir("invalid-create");
        let error = create_corpus_project_command(CreateCorpusProjectRequest {
            root_path: path_to_string(&root),
            name: "   ".to_string(),
            language: ProjectLanguage::En,
            description: None,
        })
        .unwrap_err();
        assert!(error.contains("Project name is required"));

        let missing_language = serde_json::json!({
            "rootPath": path_to_string(&root),
            "name": "Corpus",
            "description": null
        });
        assert!(serde_json::from_value::<CreateCorpusProjectRequest>(missing_language).is_err());

        let unsupported_language = serde_json::json!({
            "rootPath": path_to_string(&root),
            "name": "Corpus",
            "language": "de",
            "description": null
        });
        assert!(
            serde_json::from_value::<CreateCorpusProjectRequest>(unsupported_language).is_err()
        );

        cleanup(&root);
    }

    #[test]
    fn project_missing_language_requires_upgrade_before_activation() {
        let root = unique_temp_dir("legacy");
        fs::create_dir_all(&root).unwrap();
        let manifest_path = manifest_path_for_root(&root);
        let legacy_notes = "Collected before project language metadata existed.";
        let legacy_manifest = serde_json::json!({
            "project_version": 1,
            "name": "Legacy Corpus",
            "root_path": path_to_string(&root),
            "created_at": "2025-01-01T00:00:00Z",
            "updated_at": "2025-01-01T00:00:00Z",
            "source_roots": [],
            "notes": legacy_notes
        });
        if let Some(parent) = manifest_path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(
            &manifest_path,
            serde_json::to_string_pretty(&legacy_manifest).unwrap(),
        )
        .unwrap();

        let error = open_corpus_project_command(path_to_string(&root)).unwrap_err();

        assert_eq!(error, PROJECT_LANGUAGE_UPGRADE_REQUIRED);

        cleanup(&root);
    }

    #[test]
    fn project_language_upgrade_persists_language() {
        let root = unique_temp_dir("upgrade-language");
        fs::create_dir_all(&root).unwrap();
        let manifest_path = manifest_path_for_root(&root);
        let legacy_manifest = serde_json::json!({
            "project_version": 1,
            "name": "Legacy Corpus",
            "root_path": path_to_string(&root),
            "created_at": "2025-01-01T00:00:00Z",
            "updated_at": "2025-01-01T00:00:00Z",
            "source_roots": [],
            "notes": "Collected before project language metadata existed."
        });
        if let Some(parent) = manifest_path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(
            &manifest_path,
            serde_json::to_string_pretty(&legacy_manifest).unwrap(),
        )
        .unwrap();

        let opened =
            upgrade_project_language_command(path_to_string(&root), ProjectLanguage::Fr).unwrap();
        let persisted = read_manifest(&manifest_path).unwrap();

        assert_eq!(opened.language, ProjectLanguage::Fr);
        assert_eq!(persisted.language, Some(ProjectLanguage::Fr));
        assert_eq!(
            project_language_for_root(&root).unwrap(),
            ProjectLanguage::Fr
        );

        cleanup(&root);
    }

    #[test]
    fn active_project_language_is_required() {
        let root = unique_temp_dir("active-language-required");
        fs::create_dir_all(&root).unwrap();
        let manifest_path = manifest_path_for_root(&root);
        let manifest = new_manifest(&root, Vec::new(), "Missing".to_string(), None, None);
        write_manifest(&manifest_path, &manifest).unwrap();

        let error = active_project_from_manifest(&manifest, &manifest_path).unwrap_err();

        assert_eq!(error, PROJECT_LANGUAGE_UPGRADE_REQUIRED);

        cleanup(&root);
    }

    #[test]
    fn future_manifest_version_returns_user_facing_error() {
        let root = unique_temp_dir("future");
        fs::create_dir_all(&root).unwrap();
        let manifest_path = manifest_path_for_root(&root);
        let manifest = serde_json::json!({
            "project_version": MAX_SUPPORTED_PROJECT_VERSION + 1,
            "name": "Future Corpus",
            "root_path": path_to_string(&root),
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
            "source_roots": [],
            "language": "es",
            "notes": null
        });
        if let Some(parent) = manifest_path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(
            &manifest_path,
            serde_json::to_string_pretty(&manifest).unwrap(),
        )
        .unwrap();

        let error = open_corpus_project_command(path_to_string(&root)).unwrap_err();
        assert!(error.contains("Unsupported CorpusWright project version"));
        assert!(error.contains("This build supports project versions"));

        cleanup(&root);
    }

    #[test]
    fn opening_existing_project_reads_manifest() {
        let root = unique_temp_dir("open");
        create_project(&root);

        let opened = open_corpus_project_command(path_to_string(&root)).unwrap();

        assert_eq!(opened.name, root.file_name().unwrap().to_str().unwrap());
        assert_eq!(opened.project_version, PROJECT_VERSION);
        assert_eq!(
            PathBuf::from(opened.manifest_path)
                .file_name()
                .and_then(|name| name.to_str()),
            Some(MANIFEST_FILE)
        );

        cleanup(&root);
    }

    #[test]
    fn missing_manifest_returns_error() {
        let root = unique_temp_dir("missing");
        fs::create_dir_all(&root).unwrap();

        let error = open_corpus_project_command(path_to_string(&root)).unwrap_err();

        assert!(error.contains("does not contain a CorpusWright project"));

        cleanup(&root);
    }

    #[test]
    fn initialise_folder_as_project_persists_name_language_description() {
        let root = unique_temp_dir("folder");
        fs::create_dir_all(&root).unwrap();
        let source_file = root.join("essay.txt");
        fs::write(&source_file, "sample").unwrap();

        let project = initialise_folder_as_corpus_project_command(CreateCorpusProjectRequest {
            root_path: path_to_string(&root),
            name: "  Folder Interviews  ".to_string(),
            language: ProjectLanguage::Fr,
            description: Some("  Folder notes  ".to_string()),
        })
        .unwrap();
        let manifest_path = manifest_path_for_root(&root);
        let manifest: CorpusProjectManifest =
            serde_json::from_str(&fs::read_to_string(&manifest_path).unwrap()).unwrap();

        assert!(source_file.exists());
        assert_eq!(manifest.name, "Folder Interviews");
        assert_eq!(manifest.language, Some(ProjectLanguage::Fr));
        assert_eq!(manifest.notes.as_deref(), Some("Folder notes"));
        assert_eq!(project.name, "Folder Interviews");
        assert_eq!(project.language, ProjectLanguage::Fr);
        assert_eq!(project.description.as_deref(), Some("Folder notes"));
        assert_eq!(
            manifest.source_roots,
            vec![canonical_or_original(root.clone())]
        );
        assert_eq!(
            project.source_roots,
            vec![path_to_string(&canonical_or_original(root.clone()))]
        );
        assert!(root.join(PROJECT_DIR).join("cache").is_dir());
        assert!(root.join(PROJECT_DIR).join("processed").is_dir());
        assert!(root.join(PROJECT_DIR).join("exports").is_dir());

        cleanup(&root);
    }

    #[test]
    fn initialise_folder_as_project_rejects_missing_or_unsupported_language() {
        let root = unique_temp_dir("invalid-folder");
        fs::create_dir_all(&root).unwrap();

        let error = initialise_folder_as_corpus_project_command(CreateCorpusProjectRequest {
            root_path: path_to_string(&root),
            name: "   ".to_string(),
            language: ProjectLanguage::En,
            description: None,
        })
        .unwrap_err();
        assert!(error.contains("Project name is required"));

        let missing_language = serde_json::json!({
            "rootPath": path_to_string(&root),
            "name": "Corpus",
            "description": null
        });
        assert!(serde_json::from_value::<CreateCorpusProjectRequest>(missing_language).is_err());

        let unsupported_language = serde_json::json!({
            "rootPath": path_to_string(&root),
            "name": "Corpus",
            "language": "de",
            "description": null
        });
        assert!(
            serde_json::from_value::<CreateCorpusProjectRequest>(unsupported_language).is_err()
        );

        cleanup(&root);
    }

    #[test]
    fn opening_existing_project_from_folder_does_not_overwrite_metadata() {
        let root = unique_temp_dir("existing-folder");
        fs::create_dir_all(&root).unwrap();
        let root = canonical_or_original(root);
        let source_root = root.join("kept-sources");
        let manifest_path = manifest_path_for_root(&root);
        let manifest = new_manifest(
            &root,
            vec![source_root.clone()],
            "Original Corpus".to_string(),
            Some(ProjectLanguage::Pt),
            Some("Do not replace".to_string()),
        );
        write_manifest(&manifest_path, &manifest).unwrap();
        let before = fs::read_to_string(&manifest_path).unwrap();

        let opened = initialise_folder_as_corpus_project_command(CreateCorpusProjectRequest {
            root_path: path_to_string(&root),
            name: "Replacement Corpus".to_string(),
            language: ProjectLanguage::Fr,
            description: Some("Replacement notes".to_string()),
        })
        .unwrap();

        let after = fs::read_to_string(&manifest_path).unwrap();
        assert_eq!(after, before);
        assert_eq!(opened.name, "Original Corpus");
        assert_eq!(opened.language, ProjectLanguage::Pt);
        assert_eq!(opened.description.as_deref(), Some("Do not replace"));
        assert_eq!(opened.source_roots, vec![path_to_string(&source_root)]);

        cleanup(&root);
    }

    #[test]
    fn reviewing_source_files_does_not_persist_sources() {
        let root = unique_temp_dir("review-files");
        create_project(&root);
        let source_file = root.join("essay.txt");
        fs::write(&source_file, "sample").unwrap();

        let review = review_project_source_files_import_command(
            path_to_string(&root),
            vec![path_to_string(&source_file)],
        )
        .unwrap();
        let manifest = load_project_source_manifest(&root).unwrap();

        assert_eq!(review.candidates.len(), 1);
        assert_eq!(review.duplicate_count, 0);
        assert!(manifest.sources.is_empty());

        cleanup(&root);
    }

    #[test]
    fn folder_import_review_reports_ignored_unsupported_files() {
        let root = unique_temp_dir("review-folder");
        create_project(&root);
        let folder = root.join("incoming");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("essay.txt"), "sample").unwrap();
        fs::write(folder.join("image.png"), "not a source").unwrap();

        let review = review_project_source_folder_import_command(
            path_to_string(&root),
            path_to_string(&folder),
        )
        .unwrap();

        assert_eq!(review.candidates.len(), 1);
        assert_eq!(review.ignored_count, 1);

        cleanup(&root);
    }

    #[test]
    fn confirming_source_file_import_persists_sources() {
        let root = unique_temp_dir("confirm-files");
        create_project(&root);
        let source_file = root.join("essay.txt");
        fs::write(&source_file, "sample").unwrap();

        let update = confirm_project_source_files_import_command(
            path_to_string(&root),
            vec![path_to_string(&source_file)],
            Vec::new(),
        )
        .unwrap();
        let manifest = load_project_source_manifest(&root).unwrap();

        assert_eq!(update.added_count, 1);
        assert_eq!(manifest.sources.len(), 1);

        cleanup(&root);
    }

    #[test]
    fn native_text_paths_bypass_pdf_handling() {
        assert!(!paths_require_pdf_handling(&[
            PathBuf::from("review.txt"),
            PathBuf::from("notes.html"),
            PathBuf::from("article.docx"),
        ]));
        assert!(paths_require_pdf_handling(&[
            PathBuf::from("review.txt"),
            PathBuf::from("scan.pdf"),
        ]));
    }
}
