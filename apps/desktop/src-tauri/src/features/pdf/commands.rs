use crate::features::concordance::state::{
    ConcordanceCollocationCache, ConcordanceIndexContextState,
};
use crate::features::corpus::state::{CorpusLoadResult, CorpusState};
use crate::features::project;
use crate::features::sources::{
    persist_project_source_text_cache_with_methods, read_project_source_page_methods,
};
use corpuswright_core::corpus::{DocumentType, load_files};
use corpuswright_core::preparation::cleaning::{CleaningConfig, PdfOcrQuality, PdfTextSource};
use corpuswright_core::project::sources::{
    ProjectSourceExtractionResult, ProjectSourceKind, ProjectSourcePdfProfile,
    update_project_source_extraction_results,
};
use corpuswright_core::sources::cache::ExtractionCache;
use corpuswright_core::sources::pdf::audit::{PdfAuditResult, audit_pdf_files};
use corpuswright_core::sources::pdf::tesseract::Tesseract;
use corpuswright_core::sources::pdf::{
    PdfExtractionOptions, PdfPageRangeResult, extract_pdf_page_range,
};
use std::collections::HashMap;
use std::path::PathBuf;
use tauri::{Emitter, Window};

use super::service::{
    apply_cleaning_to_page_range, canonical_or_original, extraction_reason_codes_for_warnings,
    materialize_pdf_record, pdf_intake_cancelled_message, project_pdf_extraction_failure_reason,
    project_pdf_preparation_batch_label, project_pdf_preparation_plan,
    record_with_preparation_profile, selected_record_by_path,
};
use super::state::{PdfIntakeState, PdfPageRangeCache, PdfPageRangeCacheKey};

#[tauri::command(async)]
pub(crate) fn audit_pdf_files_command(paths: Vec<String>) -> Result<Vec<PdfAuditResult>, String> {
    let path_bufs = paths.into_iter().map(PathBuf::from).collect();
    Ok(audit_pdf_files(path_bufs))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn load_pdf_intake_files_command(
    window: Window,
    paths: Vec<String>,
    cleaning_config: CleaningConfig,
    profile: String,
    corpus_state: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    intake_state: tauri::State<'_, PdfIntakeState>,
) -> Result<CorpusLoadResult, String> {
    if paths.is_empty() {
        return Err("Choose at least one PDF.".to_string());
    }

    let _job = intake_state.start_extraction()?;
    intake_state.cancel.run(|cancellation| {
        cache.clear();
        page_cache.clear();
        collocation_cache.clear();
        index_context.clear();
        corpus_state.clear();

        let path_bufs = paths.into_iter().map(PathBuf::from).collect();
        let report = load_files(path_bufs).map_err(|e| format!("{:?}", e))?;
        if report
            .files
            .iter()
            .any(|record| record.document_type != DocumentType::Pdf)
        {
            cache.clear();
            return Err("PDF intake accepts PDF files only.".to_string());
        }

        let total_files = report.files.len();
        for (file_index, record) in report.files.iter().enumerate() {
            if cancellation.is_cancelled() {
                cache.clear();
                page_cache.clear();
                return Err(pdf_intake_cancelled_message());
            }

            if let Err(error) = materialize_pdf_record(
                Some(&window),
                record,
                file_index,
                total_files,
                &profile,
                &cleaning_config,
                &cache,
                cancellation,
                None,
                None,
            ) {
                cache.clear();
                page_cache.clear();
                return Err(error);
            }
        }

        let version = corpus_state.load(None, report.files.clone());
        Ok(CorpusLoadResult {
            report,
            corpus_version: version,
        })
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn prepare_project_pdf_sources_command(
    window: Window,
    root_path: String,
    paths: Vec<String>,
    cleaning_config: CleaningConfig,
    profile_override: Option<ProjectSourcePdfProfile>,
    ocr_quality: PdfOcrQuality,
    corpus_state: tauri::State<'_, CorpusState>,
    intake_state: tauri::State<'_, PdfIntakeState>,
) -> Result<CorpusLoadResult, String> {
    if paths.is_empty() {
        return Err("Choose at least one project PDF source.".to_string());
    }

    let _job = intake_state.start_extraction()?;
    intake_state.cancel.run(|cancellation| {
        // The running extraction owns its cache. Readers and analysis retain
        // their current project until a completed source is published.
        let cache = ExtractionCache::new();

        if let Some(profile) = profile_override {
            project::update_project_source_pdf_profiles_command(
                root_path.clone(),
                paths.clone(),
                profile,
                ocr_quality,
            )?;
        }

        let selected_paths = paths.iter().map(PathBuf::from).collect::<Vec<_>>();
        let (project_root, project_sources) = project::load_project_source_inventory(root_path)?;
        let project_language = project::project_language_for_root(&project_root)?;
        let mut engine = None;
        let project_sources_by_path = project_sources
            .sources
            .iter()
            .map(|source| (canonical_or_original(&source.path), source))
            .collect::<HashMap<_, _>>();

        let mut report =
            load_files(selected_paths.clone()).map_err(|error| format!("{error:?}"))?;
        for record in &mut report.files {
            let key = canonical_or_original(&record.source_path);
            let project_source = project_sources_by_path.get(&key).ok_or_else(|| {
                format!(
                    "Selected PDF source is not in the project inventory: {}",
                    record.source_path.display()
                )
            })?;
            if project_source.kind != ProjectSourceKind::Pdf {
                return Err(format!(
                    "Selected source is not a PDF: {}",
                    record.source_path.display()
                ));
            }
            record.extraction_route = Some(project_source.extraction_route);
            record.pdf_profile = project_source.pdf_profile;
            record.ocr_quality = project_source.ocr_quality;
        }

        let plan = project_pdf_preparation_plan(&report.files, &selected_paths, profile_override)?;
        let records_by_path = selected_record_by_path(&report.files);
        let mut ordered_records = Vec::with_capacity(plan.len());
        let total_files = plan.len();
        let batch_label = project_pdf_preparation_batch_label(&plan);
        if total_files == 0 {
            return Err(format!(
                "No selected PDFs could be prepared with {batch_label}."
            ));
        }

        for (file_index, item) in plan.iter().enumerate() {
            if cancellation.is_cancelled() {
                return Err(pdf_intake_cancelled_message());
            }

            let record = records_by_path
                .get(&canonical_or_original(&item.path))
                .ok_or_else(|| {
                    format!(
                        "Selected PDF source is not processable: {}",
                        item.path.display()
                    )
                })?;

            let prepared_record = record_with_preparation_profile(record, item);
            let pdf_options = PdfExtractionOptions::raw_from_record_and_cleaning_config(
                &prepared_record,
                &cleaning_config,
            );
            let preparation = (|| {
                if matches!(
                    pdf_options.text_source,
                    PdfTextSource::ForceOcr | PdfTextSource::ByPageOrigin
                ) && engine.is_none()
                {
                    engine = Some(
                        Tesseract::bundled(project_language).map_err(|error| error.to_string())?,
                    );
                }
                materialize_pdf_record(
                    Some(&window),
                    &prepared_record,
                    file_index,
                    total_files,
                    &item.profile_label,
                    &cleaning_config,
                    &cache,
                    cancellation,
                    engine.as_ref(),
                    Some(&project_root),
                )
            })();
            let materialized = match preparation {
                Ok(entry) => entry,
                Err(error) => {
                    if cancellation.is_cancelled() {
                        return Err(pdf_intake_cancelled_message());
                    }
                    let reason_code = project_pdf_extraction_failure_reason(&error, cancellation);
                    update_project_source_extraction_results(
                        &project_root,
                        vec![ProjectSourceExtractionResult {
                            path: prepared_record.source_path.clone(),
                            failed: true,
                            warning_count: 1,
                            reason_codes: vec![reason_code.to_string()],
                        }],
                    )?;
                    notify_pdf_source_ready(
                        &window,
                        &project_root,
                        &prepared_record.source_path,
                        true,
                        1,
                    );
                    return Err(error);
                }
            };
            // Cancellation during the final extraction step must not replace a
            // previously completed text with an incomplete one.
            if cancellation.is_cancelled() {
                return Err(pdf_intake_cancelled_message());
            }
            let entry = materialized.entry;
            persist_project_source_text_cache_with_methods(
                &project_root,
                &prepared_record,
                pdf_options,
                &entry,
                &materialized.ocr_metadata,
                &materialized.page_methods,
                &materialized.source_sha256,
            )?;
            update_project_source_extraction_results(
                &project_root,
                vec![ProjectSourceExtractionResult {
                    path: prepared_record.source_path.clone(),
                    failed: false,
                    warning_count: entry.warnings.len(),
                    reason_codes: extraction_reason_codes_for_warnings(&entry.warnings),
                }],
            )?;
            notify_pdf_source_ready(
                &window,
                &project_root,
                &prepared_record.source_path,
                false,
                entry.warnings.len(),
            );
            ordered_records.push(prepared_record);
        }

        report.files = ordered_records;
        // The frontend reloads the full project after each committed source.
        // Never replace the active corpus here with a subset of selected PDFs.
        let version = corpus_state
            .inner
            .read()
            .map_err(|_| "Could not read the active corpus.".to_string())?
            .version
            .into_ipc();
        Ok(CorpusLoadResult {
            report,
            corpus_version: version,
        })
    })
}

fn notify_pdf_source_ready(
    window: &Window,
    root: &std::path::Path,
    source: &std::path::Path,
    failed: bool,
    warnings: usize,
) {
    let _ = window.emit(
        "pdf-intake-source-ready",
        serde_json::json!({
            "rootPath": root,
            "sourcePath": source,
            "failed": failed,
            "warnings": warnings,
        }),
    );
}

#[tauri::command(async)]
pub(crate) fn cancel_pdf_intake_materialization_command(
    intake_state: tauri::State<'_, PdfIntakeState>,
) -> Result<(), String> {
    intake_state.cancel.cancel();
    Ok(())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn extract_pdf_page_range_command(
    index: usize,
    corpus_version: u64,
    corpus: tauri::State<'_, CorpusState>,
    cleaning_config: CleaningConfig,
    start_page_index: usize,
    page_count: usize,
    pdf_text_source: PdfTextSource,
    ocr_quality: PdfOcrQuality,
    max_chars_per_page: Option<usize>,
    cache: tauri::State<'_, ExtractionCache>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
) -> Result<PdfPageRangeResult, String> {
    if page_count == 0 {
        return Err("Page count must be greater than zero.".to_string());
    }

    let (records, project_root) = corpus.records_and_root_for_indices(&[index], corpus_version)?;
    let record = records
        .first()
        .ok_or_else(|| "Selected file is no longer available.".to_string())?;
    if record.document_type != corpuswright_core::DocumentType::Pdf {
        return Err("Full OCR preview is available for PDF files only.".to_string());
    }

    let mut extraction_config = cleaning_config;
    extraction_config.pdf_text_source = pdf_text_source;
    extraction_config.pdf_ocr_quality = ocr_quality;

    if extraction_config.prepare_exclusions_digest.is_some() {
        // A page fragment cannot establish the checksum of an original extraction.
        // When decisions exist, project the canonical processed document by page
        // only when that full extraction and its page boundaries are available.
        use corpuswright_core::sources::cache::{DocumentTextMode, document_text_for_record};
        use corpuswright_core::sources::pdf::{PdfPageExtractionMethod, PdfPageRangePage};
        let mut selected = record.clone();
        selected.extraction_route = None;
        selected.pdf_profile = None;
        selected.ocr_quality = None;
        let scoped = cache.for_preparation(&extraction_config)?;
        let document = document_text_for_record(
            &selected,
            &extraction_config,
            DocumentTextMode::Processed,
            Some(&scoped),
        )?;
        let pages = document.page_texts.ok_or_else(|| "The processed text has no reliable page boundaries. Use the processed-text preview.".to_string())?;
        let total = pages.len();
        let start = start_page_index.min(total);
        let end = start.saturating_add(page_count).min(total);
        let method = match pdf_text_source {
            PdfTextSource::EmbeddedText => PdfPageExtractionMethod::Embedded,
            PdfTextSource::Ocr => PdfPageExtractionMethod::Ocr,
            PdfTextSource::ForceOcr => PdfPageExtractionMethod::ForceOcr,
            PdfTextSource::ByPageOrigin => PdfPageExtractionMethod::Unavailable,
        };
        let origins = if pdf_text_source == PdfTextSource::ByPageOrigin {
            project_root
                .as_ref()
                .and_then(|root| read_project_source_page_methods(root, record, &extraction_config))
        } else {
            None
        };
        let pages = pages
            .into_iter()
            .enumerate()
            .skip(start)
            .take(end - start)
            .map(|(index, mut text)| {
                let mut warnings = Vec::new();
                if let Some(limit) = max_chars_per_page
                    && text.chars().count() > limit
                {
                    text = text.chars().take(limit).collect();
                    warnings.push(format!(
                        "Page {} text was truncated to {limit} characters after cleaning.",
                        index + 1
                    ));
                }
                PdfPageRangePage {
                    page_index: index,
                    page_number: index + 1,
                    char_count: text.chars().count(),
                    text,
                    method: origins
                        .as_ref()
                        .and_then(|methods| methods.get(index))
                        .cloned()
                        .unwrap_or_else(|| method.clone()),
                    warnings,
                    render_clamped: false,
                    error: None,
                }
            })
            .collect();
        return Ok(PdfPageRangeResult {
            page_count: total,
            start_page_index: start,
            end_page_index: end,
            pages,
            warnings: document.warnings,
        });
    }

    let engine = if pdf_text_source != PdfTextSource::EmbeddedText {
        let root = project_root
            .as_ref()
            .ok_or_else(|| "Project language upgrade required.".to_string())?;
        let language = project::project_language_for_root(root)?;
        Some(Tesseract::bundled(language).map_err(|error| error.to_string())?)
    } else {
        None
    };
    let bytes = std::fs::read(&record.source_path)
        .map_err(|error| format!("Failed to read PDF: {error}"))?;
    let digest = corpuswright_core::support::hash::sha256_hex(&bytes);
    let mut key = PdfPageRangeCacheKey {
        source_path: record.source_path.clone(),
        source_sha256: digest.clone(),
        start_page_index,
        page_count,
        max_chars_per_page,
        text_source: pdf_text_source,
        ocr_quality,
        cleaning_config_json: serde_json::to_string(&extraction_config)
            .unwrap_or_else(|_| format!("{extraction_config:?}")),
        ocr_model_identity: None,
    };

    if let Some(engine) = &engine {
        key.ocr_model_identity =
            Some(serde_json::to_string(engine.identity()).map_err(|error| error.to_string())?);
    }
    if let Some(result) = page_cache.get(&key) {
        return Ok(result);
    }

    let options = PdfExtractionOptions::from_cleaning_config(&extraction_config);
    let mut result = if pdf_text_source == PdfTextSource::ByPageOrigin {
        use corpuswright_core::sources::pdf::{
            mixed::read_pages_by_origin, recognition::recognise_pdf_bytes,
        };
        let token = corpuswright_core::CancellationToken::new();
        let previous = project_root
            .as_ref()
            .map(|root| {
                corpuswright_core::project::recognition::load_source_recognition(
                    root,
                    &corpuswright_core::project::sources::stable_project_source_id(
                        root,
                        &record.source_path,
                    ),
                )
            })
            .transpose()?
            .flatten();
        let recognition = recognise_pdf_bytes(&bytes, previous.as_ref(), &token, |_, _| {})
            .map_err(|e| e.to_string())?;
        let origins = recognition
            .measured
            .pages
            .iter()
            .map(|p| p.origin)
            .collect::<Vec<_>>();
        let pages = read_pages_by_origin(
            &bytes,
            &origins,
            start_page_index,
            page_count,
            engine
                .as_ref()
                .ok_or_else(|| "OCR unavailable.".to_owned())?,
            &token,
            |_| {},
        )
        .map_err(|e| e.to_string())?;
        let end = pages
            .last()
            .map_or(start_page_index, |p| p.page.page_index + 1);
        PdfPageRangeResult {
            page_count: origins.len(),
            start_page_index,
            end_page_index: end,
            pages: pages.into_iter().map(|p| p.page).collect(),
            warnings: Vec::new(),
        }
    } else if let Some(engine) = &engine {
        use corpuswright_core::sources::pdf::{
            PdfPageExtractionMethod, PdfPageRangePage, pdf_page_count,
        };
        let total = pdf_page_count(&bytes).map_err(|error| error.to_string())?;
        if start_page_index > total {
            return Err(format!(
                "Page range starts at index {start_page_index}, but the PDF has {total} pages."
            ));
        }
        let end = start_page_index.saturating_add(page_count).min(total);
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let method = if pdf_text_source == PdfTextSource::ForceOcr {
            PdfPageExtractionMethod::ForceOcr
        } else {
            PdfPageExtractionMethod::Ocr
        };
        let mut pages = Vec::with_capacity(end - start_page_index);
        for index in start_page_index..end {
            let mut page = PdfPageRangePage {
                page_index: index,
                page_number: index + 1,
                text: String::new(),
                char_count: 0,
                method: method.clone(),
                warnings: Vec::new(),
                render_clamped: false,
                error: None,
            };
            match engine.recognise_pdf_page(&bytes, index, ocr_quality, &cancel) {
                Ok(recognised) => {
                    page.text = recognised.recognition.text.trim().to_owned();
                    page.char_count = page.text.chars().count();
                    page.render_clamped = recognised.render_warning.is_some();
                    page.warnings.extend(recognised.render_warning);
                }
                Err(error) => page.error = Some(error.to_string()),
            }
            pages.push(page);
        }
        PdfPageRangeResult {
            page_count: total,
            start_page_index,
            end_page_index: end,
            pages,
            warnings: Vec::new(),
        }
    } else {
        extract_pdf_page_range(
            &bytes,
            start_page_index,
            page_count,
            options,
            max_chars_per_page,
        )
        .map_err(|error| format!("PDF page extraction failed: {error}"))?
    };

    apply_cleaning_to_page_range(&mut result, &extraction_config, max_chars_per_page);
    corpuswright_core::sources::cache::verify_source(&record.source_path, &digest)?;
    page_cache.insert(key, result.clone());
    Ok(result)
}
