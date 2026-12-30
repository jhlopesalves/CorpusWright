//! Thin Tauri wrappers over `corpuswright_core::project::manifest`.
pub(crate) mod exclusions;
pub(crate) mod files;
pub(crate) mod intake;
pub(crate) mod recognition;
pub(crate) mod settings;
pub(crate) mod suspension;
pub(crate) mod trial;
pub(crate) mod trial_worker;

use corpuswright_core::corpus::ScanReport;
use corpuswright_core::preparation::cleaning::PdfOcrQuality;
pub(crate) use corpuswright_core::project::manifest::{
    ProjectSourceFastImportResult, ProjectSourceImportResult, ProjectSourceInventoryState,
    ProjectSourcePdfHandlingOverrideRequest, ProjectSourceRemovalResult,
    ProjectSourceSelectionActionSummary, processed_output_dir_for_root, project_language_for_root,
    project_version_for_root, validated_project_root,
};
use corpuswright_core::project::manifest::{
    confirm_project_source_files_import, confirm_project_source_folder_import,
    create_corpus_project, fast_import_project_source_files, fast_import_project_source_folder,
    initialise_folder_as_corpus_project, load_repeated_artifact_decisions, open_corpus_project,
    query_project_source_selection_action_summary, query_project_sources,
    resolve_project_source_selection_pdf_paths, review_project_source_files_import,
    review_project_source_folder_import, save_repeated_artifact_decisions,
    update_project_source_pdf_handling_for_root, update_project_source_pdf_profiles_for_root,
    upgrade_project_language,
};
use corpuswright_core::project::sources::{
    ProjectSourceImportReview, ProjectSourceKind, ProjectSourceManifest, ProjectSourcePage,
    ProjectSourcePdfProfile, ProjectSourceQuery, ProjectSourceSelectionDescriptor,
    ProjectSourceStatus,
};
use corpuswright_core::{ActiveProject, CreateCorpusProjectRequest, ProjectLanguage};
use std::path::PathBuf;
use tauri::{Emitter, Window};

#[tauri::command(async)]
pub(crate) fn create_corpus_project_command(
    request: CreateCorpusProjectRequest,
) -> Result<ActiveProject, String> {
    create_corpus_project(request)
}

#[tauri::command(async)]
pub(crate) fn open_corpus_project_command(path: String) -> Result<ActiveProject, String> {
    open_corpus_project(&path)
}

#[tauri::command(async)]
pub(crate) fn initialise_folder_as_corpus_project_command(
    request: CreateCorpusProjectRequest,
) -> Result<ActiveProject, String> {
    initialise_folder_as_corpus_project(request)
}

#[tauri::command(async)]
pub(crate) fn upgrade_project_language_command(
    path: String,
    language: ProjectLanguage,
) -> Result<ActiveProject, String> {
    upgrade_project_language(&path, language)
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

#[tauri::command(async)]
pub(crate) fn query_project_source_selection_action_summary_command(
    root_path: String,
    selection: ProjectSourceSelectionDescriptor,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<ProjectSourceSelectionActionSummary, String> {
    query_project_source_selection_action_summary(&inventory, &root_path, &selection)
}

#[tauri::command(async)]
pub(crate) fn resolve_project_source_selection_pdf_paths_command(
    root_path: String,
    selection: ProjectSourceSelectionDescriptor,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<Vec<String>, String> {
    resolve_project_source_selection_pdf_paths(&inventory, &root_path, &selection)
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

#[tauri::command(async)]
pub(crate) fn review_project_source_files_import_command(
    root_path: String,
    paths: Vec<String>,
) -> Result<ProjectSourceImportReview, String> {
    review_project_source_files_import(&root_path, paths)
}

#[tauri::command(async)]
pub(crate) fn review_project_source_folder_import_command(
    root_path: String,
    folder_path: String,
) -> Result<ProjectSourceImportReview, String> {
    review_project_source_folder_import(&root_path, &folder_path)
}

#[tauri::command(async)]
pub(crate) fn confirm_project_source_files_import_command(
    root_path: String,
    paths: Vec<String>,
    pdf_handling_overrides: Vec<ProjectSourcePdfHandlingOverrideRequest>,
) -> Result<ProjectSourceImportResult, String> {
    confirm_project_source_files_import(&root_path, paths, pdf_handling_overrides)
}

#[tauri::command(async)]
pub(crate) fn confirm_project_source_folder_import_command(
    root_path: String,
    folder_path: String,
    pdf_handling_overrides: Vec<ProjectSourcePdfHandlingOverrideRequest>,
) -> Result<ProjectSourceImportResult, String> {
    confirm_project_source_folder_import(&root_path, &folder_path, pdf_handling_overrides)
}

pub(crate) fn load_project_source_records(root_path: String) -> Result<ScanReport, String> {
    corpuswright_core::project::manifest::load_project_source_records(&root_path)
}

pub(crate) fn load_project_source_inventory(
    root_path: String,
) -> Result<(PathBuf, ProjectSourceManifest), String> {
    corpuswright_core::project::manifest::load_project_source_inventory(&root_path)
}

pub(crate) fn update_project_source_pdf_profiles_command(
    root_path: String,
    paths: Vec<String>,
    profile: ProjectSourcePdfProfile,
    ocr_quality: PdfOcrQuality,
) -> Result<(), String> {
    update_project_source_pdf_profiles_for_root(&root_path, paths, profile, ocr_quality)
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

#[tauri::command(async)]
pub(crate) fn load_repeated_artifact_decisions_command(
    root_path: String,
) -> Result<String, String> {
    load_repeated_artifact_decisions(&root_path)
}

#[tauri::command(async)]
pub(crate) fn save_repeated_artifact_decisions_command(
    root_path: String,
    content: String,
    expected_content: String,
) -> Result<(), String> {
    save_repeated_artifact_decisions(&root_path, &content, &expected_content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use corpuswright_core::project::manifest::{
        CorpusProjectManifest, MANIFEST_FILE, MAX_SUPPORTED_PROJECT_VERSION,
        PREPARATION_UPGRADE_FILE, PROJECT_DIR, PROJECT_LANGUAGE_UPGRADE_REQUIRED, PROJECT_VERSION,
        active_project_from_manifest, canonical_or_original,
        empty_repeated_artifact_decisions_json, manifest_path_for_root, new_manifest,
        paths_require_pdf_handling, read_manifest, read_manifest_unlocked,
        read_repeated_artifact_decisions, replace_repeated_artifact_decisions,
        save_project_exclusion_set, write_manifest,
    };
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
