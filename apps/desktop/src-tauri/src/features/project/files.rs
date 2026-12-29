//! Batch intake acts on the persistent file decisions. A completed extraction
//! is published only after it is available in the source cache.

use super::{
    ProjectSourceInventoryState, project_language_for_root, project_version_for_root,
    validated_project_root,
};
use crate::features::{
    pdf::{
        service::{
            extraction_reason_codes_for_warnings, materialize_pdf_record, pdf_profile_label,
        },
        state::PdfIntakeState,
    },
    sources::{persist_project_source_text_cache_with_methods, project_source_text_cache_path},
};
use corpuswright_core::{
    corpus::{DocumentRecord, load_files, scan_directory},
    preparation::cleaning::{CleaningConfig, PdfOcrQuality},
    project::{
        batch::{
            FileBatchSource, FileExtractionSummary, FileRegistration, accept_file_batch,
            complete_file_extraction, file_batch_sources, plan_file_extraction, register_files,
            set_files_aside,
        },
        sources::{ProjectSourcePdfProfile, load_project_source_manifest},
    },
    sources::{
        cache::{CacheEntry, ExtractionCache},
        pdf::{PdfExtractionOptions, tesseract::Tesseract},
    },
};
use std::path::{Path, PathBuf};
use tauri::{Emitter, Window};

#[tauri::command(async)]
pub(crate) fn get_project_files_command(root_path: String) -> Result<Vec<FileBatchSource>, String> {
    file_batch_sources(&validated_project_root(&root_path)?)
}

#[tauri::command(async)]
pub(crate) fn register_project_files_command(
    root_path: String,
    paths: Vec<String>,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<FileRegistration, String> {
    let root = validated_project_root(&root_path)?;
    let mut files = Vec::new();
    let mut ignored = 0;
    for path in paths.into_iter().map(PathBuf::from) {
        if path.is_dir() {
            let report = scan_directory(&path).map_err(|e| format!("{e:?}"))?;
            ignored += report.files_ignored;
            files.extend(report.files.into_iter().map(|r| r.source_path));
        } else {
            files.push(path)
        }
    }
    let mut result = register_files(&root, files)?;
    result.ignored_count += ignored;
    inventory.replace(&root, load_project_source_manifest(&root)?);
    Ok(result)
}

#[tauri::command(async)]
pub(crate) fn accept_project_file_batch_command(
    root_path: String,
    ids: Vec<String>,
    profile: ProjectSourcePdfProfile,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<(), String> {
    let root = validated_project_root(&root_path)?;
    accept_file_batch(&root, &ids, profile)?;
    inventory.replace(&root, load_project_source_manifest(&root)?);
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn set_project_files_aside_command(
    root_path: String,
    ids: Vec<String>,
    aside: bool,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
) -> Result<(), String> {
    let root = validated_project_root(&root_path)?;
    set_files_aside(&root, &ids, aside, project_version_for_root(&root)? >= 3)?;
    inventory.replace(&root, load_project_source_manifest(&root)?);
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn project_file_extraction_count_command(root_path: String) -> Result<usize, String> {
    Ok(plan_file_extraction(&validated_project_root(&root_path)?)?.len())
}

fn publish_pdf(
    root: &Path,
    id: &str,
    record: &DocumentRecord,
    profile: ProjectSourcePdfProfile,
    config: &CleaningConfig,
    materialized: crate::features::pdf::service::MaterializedPdf,
) -> Result<(), String> {
    let path = project_source_text_cache_path(root, id);
    let previous = match std::fs::read(&path) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    persist_project_source_text_cache_with_methods(
        root,
        record,
        PdfExtractionOptions::raw_from_record_and_cleaning_config(record, config),
        &materialized.entry,
        &materialized.ocr_metadata,
        &materialized.page_methods,
        &materialized.source_sha256,
    )?;
    if let Err(error) = complete_file_extraction(
        root,
        id,
        Some(profile),
        extraction_reason_codes_for_warnings(&materialized.entry.warnings),
    ) {
        if let Some(bytes) = previous {
            corpuswright_core::preparation::exclusions::atomic_write(&path, &bytes)?;
        } else {
            std::fs::remove_file(path).map_err(|e| e.to_string())?;
        }
        return Err(error);
    }
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn extract_project_file_batches_command(
    window: Window,
    root_path: String,
    cleaning_config: CleaningConfig,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
    intake: tauri::State<'_, PdfIntakeState>,
) -> Result<FileExtractionSummary, String> {
    let root = validated_project_root(&root_path)?;
    let plan = plan_file_extraction(&root)?;
    let _job = intake.start_extraction()?;
    intake.cancel.run(|cancel| {
        let cache = ExtractionCache::new();
        let mut engine = None;
        let mut result = FileExtractionSummary {
            extracted: 0,
            failures: Vec::new(),
        };
        for (index, item) in plan.iter().enumerate() {
            cancel.check().map_err(|e| e.to_string())?;
            let work = (|| -> Result<(), String> {
                let mut record = load_files(vec![item.source.path.clone()])
                    .map_err(|e| format!("{e:?}"))?
                    .files
                    .into_iter()
                    .next()
                    .ok_or_else(|| "File could not be opened.".to_owned())?;
                if let Some(profile) = item.profile {
                    record.pdf_profile = Some(profile);
                    record.extraction_route = Some(profile.extraction_route());
                    record.ocr_quality = Some(PdfOcrQuality::Balanced);
                    if matches!(
                        profile,
                        ProjectSourcePdfProfile::ForceOcr | ProjectSourcePdfProfile::ByPageOrigin
                    ) && engine.is_none()
                    {
                        engine = Some(
                            Tesseract::bundled(project_language_for_root(&root)?)
                                .map_err(|e| e.to_string())?,
                        )
                    }
                    let extracted = materialize_pdf_record(
                        Some(&window),
                        &record,
                        index,
                        plan.len(),
                        pdf_profile_label(profile),
                        &cleaning_config,
                        &cache,
                        cancel,
                        engine.as_ref(),
                        Some(&root),
                    )?;
                    cancel.check().map_err(|e| e.to_string())?;
                    publish_pdf(
                        &root,
                        &item.source.id,
                        &record,
                        profile,
                        &cleaning_config,
                        extracted,
                    )?;
                } else {
                    let entry: CacheEntry = cache
                        .get_or_extract(&record, None, &cleaning_config)
                        .map_err(|e| e.to_string())?;
                    cancel.check().map_err(|e| e.to_string())?;
                    complete_file_extraction(
                        &root,
                        &item.source.id,
                        None,
                        extraction_reason_codes_for_warnings(&entry.warnings),
                    )?;
                }
                Ok(())
            })();
            if cancel.is_cancelled() {
                inventory.replace(&root, load_project_source_manifest(&root)?);
                return Err("Extraction cancelled.".to_owned());
            }
            match work {
                Ok(()) => result.extracted += 1,
                Err(error) => result
                    .failures
                    .push(format!("{}: {error}", item.source.file_name)),
            }
            inventory.replace(&root, load_project_source_manifest(&root)?);
            let _=window.emit("file-batch-progress",serde_json::json!({"completed":index+1,"total":plan.len(),"file_name":item.source.file_name,"extracted":result.extracted,"failed":result.failures.len()}));
        }
        Ok(result)
    })
}
