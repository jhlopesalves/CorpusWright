//! Project manifest, source inventory caching, and source import orchestration.

use super::{ActiveProject, CreateCorpusProjectRequest};
use crate::corpus::{ScanReport, load_files, scan_directory};
use crate::preparation::cleaning::PdfOcrQuality;
use crate::preparation::exclusions::{PreparationExclusionSet, load_exclusions, save_exclusions};
use crate::project::settings;
use crate::project::sources::{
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
use crate::support::fs::{self, FileTime};
use crate::support::now_rfc3339;
use crate::text::language::ProjectLanguage;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

pub const PROJECT_DIR: &str = ".corpuswright";
pub const MANIFEST_FILE: &str = "project.json";
pub const REPEATED_ARTIFACTS_FILE: &str = "repeated-artifacts.json";
pub const PROJECT_VERSION: u32 = 2;
pub const MAX_SUPPORTED_PROJECT_VERSION: u32 = 3;
pub const PREPARATION_UPGRADE_FILE: &str = "prepare-exclusions.upgrade.json";
pub const MIN_SUPPORTED_PROJECT_VERSION: u32 = 1;
pub const PROJECT_LANGUAGE_UPGRADE_REQUIRED: &str = "Project language upgrade required.";

struct CachedProjectSourceInventory {
    root: PathBuf,
    modified: Option<FileTime>,
    file_size: u64,
    manifest: ProjectSourceManifest,
}

/// Process-local cache of the persisted project source manifest.
pub struct ProjectSourceInventoryState {
    inner: RwLock<Option<CachedProjectSourceInventory>>,
}

impl Default for ProjectSourceInventoryState {
    fn default() -> Self {
        Self::new()
    }
}

impl ProjectSourceInventoryState {
    pub fn new() -> Self {
        Self {
            inner: RwLock::new(None),
        }
    }

    pub fn with_manifest<T>(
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

    pub fn replace(&self, root: &Path, manifest: ProjectSourceManifest) {
        let metadata = fs::metadata(&source_manifest_path(root)).ok();
        *self.inner.write().unwrap_or_else(|e| e.into_inner()) =
            Some(CachedProjectSourceInventory {
                root: root.to_path_buf(),
                modified: metadata.and_then(|value| value.modified),
                file_size: metadata.map_or(0, |value| value.len),
                manifest,
            });
    }

    pub fn source_by_id(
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

    pub fn summary(&self, root: &Path) -> Result<ProjectSourceSummary, String> {
        self.with_manifest(root, |manifest| {
            query_project_source_manifest(manifest, &ProjectSourceQuery::default())
                .inventory_summary
        })
    }

    pub fn matching_paths(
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
                    source.in_corpus()
                        && source.kind != ProjectSourceKind::Unknown
                        && source.status != ProjectSourceStatus::Failed
                        && !excluded_ids.contains(&source.id)
                        && project_source_matches_query(source, &query)
                })
                .map(|source| source.path.clone())
                .collect()
        })
    }

    pub fn selection_viewport(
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
pub struct CorpusProjectManifest {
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
pub struct ProjectSourcePdfHandlingOverrideRequest {
    pub path: String,
    pub pdf_profile: ProjectSourcePdfProfile,
    pub ocr_quality: PdfOcrQuality,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSourceFastImportResult {
    pub imported: bool,
    pub requires_pdf_handling: bool,
    pub added_count: usize,
    pub duplicate_count: usize,
    pub ignored_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSourceImportResult {
    pub added_count: usize,
    pub duplicate_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSourceRemovalResult {
    pub removed_count: usize,
    pub digest: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSourceImportProgress {
    pub current: usize,
    pub total: usize,
    pub status: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSourceSelectionActionSummary {
    pub total_selected: usize,
    pub all_selected_are_pdfs: bool,
    pub usable_pdf_count: usize,
    pub extractable_pdf_count: usize,
    pub reextractable_pdf_count: usize,
    pub failed_pdf_count: usize,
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
        if !source.in_corpus() {
            continue;
        }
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

pub fn create_corpus_project(request: CreateCorpusProjectRequest) -> Result<ActiveProject, String> {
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

pub fn open_corpus_project(path: &str) -> Result<ActiveProject, String> {
    let selected = normalise_selected_path(path)?;
    let manifest_path = selected_manifest_path(&selected);
    let manifest = read_manifest(&manifest_path)?;
    active_project_from_manifest(&manifest, &manifest_path)
}

pub fn initialise_folder_as_corpus_project(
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

pub fn upgrade_project_language(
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

pub fn query_project_sources(
    inventory: &ProjectSourceInventoryState,
    root_path: &str,
    query: ProjectSourceQuery,
) -> Result<ProjectSourcePage, String> {
    let root = validated_project_root(root_path)?;
    inventory.with_manifest(&root, |manifest| {
        query_project_source_manifest(manifest, &query)
    })
}

pub fn query_project_source_selection_action_summary(
    inventory: &ProjectSourceInventoryState,
    root_path: &str,
    selection: &ProjectSourceSelectionDescriptor,
) -> Result<ProjectSourceSelectionActionSummary, String> {
    let root = validated_project_root(root_path)?;
    inventory.with_manifest(&root, |manifest| {
        selection_action_summary(manifest, selection)
    })
}

pub fn resolve_project_source_selection_pdf_paths(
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

pub fn fast_import_project_source_files(
    inventory: &ProjectSourceInventoryState,
    root_path: &str,
    paths: Vec<String>,
    mut on_progress: impl FnMut(ProjectSourceImportProgress),
) -> Result<ProjectSourceFastImportResult, String> {
    let root = validated_project_root(root_path)?;
    let paths = paths.into_iter().map(PathBuf::from).collect::<Vec<_>>();
    if paths_require_pdf_handling(&paths) {
        let result = super::batch::register_files(&root, paths)?;
        inventory.replace(&root, load_project_source_manifest(&root)?);
        return Ok(ProjectSourceFastImportResult {
            imported: true,
            requires_pdf_handling: true,
            added_count: result.added_count,
            duplicate_count: result.duplicate_count,
            ignored_count: result.ignored_count,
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

pub fn paths_require_pdf_handling(paths: &[PathBuf]) -> bool {
    paths
        .iter()
        .any(|path| kind_for_path(path) == ProjectSourceKind::Pdf)
}

pub fn fast_import_project_source_folder(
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
        let files = report
            .files
            .into_iter()
            .map(|record| record.source_path)
            .collect();
        let result = super::batch::register_files(&root, files)?;
        inventory.replace(&root, load_project_source_manifest(&root)?);
        return Ok(ProjectSourceFastImportResult {
            imported: true,
            requires_pdf_handling: true,
            added_count: result.added_count,
            duplicate_count: result.duplicate_count,
            ignored_count: report.files_ignored + result.ignored_count,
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

pub fn review_project_source_files_import(
    root_path: &str,
    paths: Vec<String>,
) -> Result<ProjectSourceImportReview, String> {
    let root = validated_project_root(root_path)?;
    let paths = paths.into_iter().map(PathBuf::from).collect();
    review_project_source_paths(root, paths, 0)
}

pub fn review_project_source_folder_import(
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

pub fn confirm_project_source_files_import(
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

pub fn confirm_project_source_folder_import(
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

pub fn load_project_source_records(root_path: &str) -> Result<ScanReport, String> {
    let root = validated_project_root(root_path)?;
    let manifest = load_project_source_manifest(&root)?;
    let route_by_path = manifest
        .sources
        .iter()
        .map(|source| (canonical_or_original(source.path.clone()), source))
        .collect::<HashMap<_, _>>();
    let paths = manifest
        .sources
        .iter()
        .filter(|source| source.in_corpus())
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

pub fn load_project_source_inventory(
    root_path: &str,
) -> Result<(PathBuf, ProjectSourceManifest), String> {
    let root = validated_project_root(root_path)?;
    let manifest = load_project_source_manifest(&root)?;
    Ok((root, manifest))
}

pub fn update_project_source_pdf_profiles_for_root(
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
pub fn update_project_source_pdf_handling_for_root(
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
pub fn read_repeated_artifact_decisions(path: &Path) -> Result<String, String> {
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

pub fn load_repeated_artifact_decisions(root_path: &str) -> Result<String, String> {
    let root = validated_project_root(root_path)?;
    let path = root.join(PROJECT_DIR).join(REPEATED_ARTIFACTS_FILE);
    read_repeated_artifact_decisions(&path)
}

pub fn replace_repeated_artifact_decisions(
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

pub fn save_repeated_artifact_decisions(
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

pub fn scan_source_folder(folder_path: &str) -> Result<ScanReport, String> {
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

pub fn manifest_path_for_root(root: &Path) -> PathBuf {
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

pub fn validated_project_root(root_path: &str) -> Result<PathBuf, String> {
    let selected = normalise_selected_path(root_path)?;
    let manifest_path = manifest_path_for_root(&selected);
    let manifest = read_manifest(&manifest_path)?;
    Ok(project_root_from_manifest_path(&manifest_path)
        .map(canonical_or_original)
        .unwrap_or(manifest.root_path))
}

pub fn processed_output_dir_for_root(root: &Path) -> Result<PathBuf, String> {
    let manifest = read_manifest(&manifest_path_for_root(root))?;
    if manifest.source_roots.is_empty() {
        Ok(root.join("processed"))
    } else {
        Ok(root.join(PROJECT_DIR).join("processed"))
    }
}

pub fn project_language_for_root(root: &Path) -> Result<ProjectLanguage, String> {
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

pub fn canonical_or_original(path: PathBuf) -> PathBuf {
    fs::canonicalize_or_original(path)
}

pub fn empty_repeated_artifact_decisions_json() -> String {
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

pub fn new_manifest(
    root: &Path,
    source_roots: Vec<PathBuf>,
    name: String,
    language: Option<ProjectLanguage>,
    notes: Option<String>,
) -> CorpusProjectManifest {
    let now = now_rfc3339();
    CorpusProjectManifest {
        project_version: PROJECT_VERSION,
        tokenizer_version: crate::text::tokenisation::TOKENIZER_VERSION.to_string(),
        name,
        root_path: root.to_path_buf(),
        created_at: now.clone(),
        updated_at: now,
        source_roots,
        language,
        notes,
    }
}

pub fn write_manifest(
    manifest_path: &Path,
    manifest: &CorpusProjectManifest,
) -> Result<(), String> {
    if let Some(parent) = manifest_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create project metadata folder: {error}"))?;
    }
    let json = serde_json::to_string_pretty(manifest)
        .map_err(|error| format!("Could not serialise project manifest: {error}"))?;
    fs::atomic_write(manifest_path, json.as_bytes())
        .map_err(|error| format!("Could not write project manifest: {error}"))
}

pub fn read_manifest(manifest_path: &Path) -> Result<CorpusProjectManifest, String> {
    if let Some(root) = project_root_from_manifest_path(manifest_path)
        && fs::exists(&root.join(PROJECT_DIR).join(PREPARATION_UPGRADE_FILE))
    {
        let _guard = crate::preparation::exclusions::project_context::exclusions_file_lock()?;
        recover_preparation_upgrade(&root)?;
    }
    read_manifest_unlocked(manifest_path)
}

pub fn read_manifest_unlocked(manifest_path: &Path) -> Result<CorpusProjectManifest, String> {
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

pub fn project_version_for_root(root: &Path) -> Result<u32, String> {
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
pub fn save_project_exclusion_set(
    root: &Path,
    set: &PreparationExclusionSet,
) -> Result<u32, String> {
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

pub fn active_project_from_manifest(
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
        current_tokenizer_version: Some(crate::text::tokenisation::TOKENIZER_VERSION.to_string()),
        source_roots,
        language,
        description: manifest.notes.clone(),
    })
}
