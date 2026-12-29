//! Resolves source and processed text for desktop features and persists extracted project text.
//!
//! Analysis, preview, and processing share this boundary so cache identity and PDF extraction
//! options remain consistent across their separate command lifecycles.

use corpuswright_core::analysis::{ConcordanceDocument, resolve_analysis_input};
use corpuswright_core::corpus::{DocumentRecord, DocumentType};
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::project::sources::stable_project_source_id;
use corpuswright_core::sources::cache::{
    CacheEntry, DocumentText, DocumentTextMode, ExtractionCache, document_text_for_record,
    document_text_from_cache_entry, verify_source,
};
use corpuswright_core::sources::pdf::PdfExtractionOptions;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub(crate) const PROJECT_SOURCE_TEXT_CACHE_VERSION: u32 = 2;
pub(crate) const PROJECT_SOURCE_TEXT_CACHE_DIR: &str = "source-text";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PersistedProjectSourceText {
    version: u32,
    source_id: String,
    source_sha256: String,
    pdf_options: PdfExtractionOptions,
    entry: CacheEntry,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    ocr_metadata: Vec<crate::features::pdf::service::MaterializedPageOcr>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    page_methods: Vec<corpuswright_core::sources::pdf::PdfPageExtractionMethod>,
}

pub(crate) fn project_source_text_cache_matches_record(
    persisted: &PersistedProjectSourceText,
    project_root: &Path,
    record: &DocumentRecord,
    cleaning_config: &CleaningConfig,
) -> bool {
    let source_id = project_source_id_for_record(project_root, record);
    let expected_options =
        PdfExtractionOptions::raw_from_record_and_cleaning_config(record, cleaning_config);

    persisted.version == PROJECT_SOURCE_TEXT_CACHE_VERSION
        && persisted.source_id == source_id
        && verify_source(&record.source_path, &persisted.source_sha256).is_ok()
        && persisted.pdf_options.text_source == expected_options.text_source
        && persisted.pdf_options.strategy == expected_options.strategy
        && persisted.pdf_options.ocr_quality == expected_options.ocr_quality
}

pub(crate) fn read_project_source_text_cache(
    project_root: &Path,
    record: &DocumentRecord,
    cleaning_config: &CleaningConfig,
) -> Option<CacheEntry> {
    let source_id = project_source_id_for_record(project_root, record);
    let cache_path = project_source_text_cache_path(project_root, &source_id);
    let json = std::fs::read_to_string(cache_path).ok()?;
    let persisted = serde_json::from_str::<PersistedProjectSourceText>(&json).ok()?;
    if project_source_text_cache_matches_record(&persisted, project_root, record, cleaning_config) {
        Some(persisted.entry)
    } else {
        None
    }
}

pub(crate) fn read_project_source_page_methods(
    root: &Path,
    record: &DocumentRecord,
    config: &CleaningConfig,
) -> Option<Vec<corpuswright_core::sources::pdf::PdfPageExtractionMethod>> {
    let id = project_source_id_for_record(root, record);
    let persisted: PersistedProjectSourceText =
        serde_json::from_slice(&std::fs::read(project_source_text_cache_path(root, &id)).ok()?)
            .ok()?;
    if project_source_text_cache_matches_record(&persisted, root, record, config) {
        Some(persisted.page_methods)
    } else {
        None
    }
}

pub(crate) fn analysis_document_text(
    record: &DocumentRecord,
    project_root: Option<&Path>,
    cleaning_config: &CleaningConfig,
    mode: DocumentTextMode,
    cache: &ExtractionCache,
) -> Result<String, String> {
    if record.document_type == DocumentType::Pdf {
        let pdf_options =
            PdfExtractionOptions::raw_from_record_and_cleaning_config(record, cleaning_config);
        if let Some(entry) = project_root
            .and_then(|root| read_project_source_text_cache(root, record, cleaning_config))
            .or_else(|| cache.try_get(record, Some(pdf_options), cleaning_config))
        {
            return document_text_from_cache_entry(
                record,
                cleaning_config,
                mode,
                entry,
                Some(cache),
            )
            .map(DocumentText::into_analysis_text);
        }
    }

    document_text_for_record(record, cleaning_config, mode, Some(cache))
        .map(DocumentText::into_analysis_text)
}

pub(crate) fn resolve_analysis_input_for_record(
    record: &DocumentRecord,
    project_root: Option<&Path>,
    cleaning_config: &CleaningConfig,
    cache: &ExtractionCache,
) -> corpuswright_core::analysis::AnalysisInputResolution {
    resolve_analysis_input(
        record,
        cleaning_config,
        |record, cleaning_config| {
            analysis_document_text(
                record,
                project_root,
                cleaning_config,
                DocumentTextMode::Processed,
                cache,
            )
        },
        |record, cleaning_config| {
            analysis_document_text(
                record,
                project_root,
                cleaning_config,
                DocumentTextMode::Original,
                cache,
            )
        },
    )
}

pub(crate) fn concordance_document_from_record(
    record: &DocumentRecord,
    document_index: usize,
    project_root: Option<&Path>,
    cleaning_config: &CleaningConfig,
    cache: &ExtractionCache,
) -> Option<ConcordanceDocument> {
    let resolution =
        resolve_analysis_input_for_record(record, project_root, cleaning_config, cache);
    corpuswright_core::analysis::commands::concordance_document(record, document_index, resolution)
}

/// Bind all registered project sources to the exclusion resolver, including the
/// persisted PDF original-text route used by analysis after raw-cache eviction.
pub(crate) fn bind_preparation_project(
    root: &Path,
    records: &[DocumentRecord],
    cache: &ExtractionCache,
) -> Result<(), String> {
    use corpuswright_core::preparation::exclusions::project_context::ProjectPreparation;
    use corpuswright_core::project::sources::{ProjectSourceKind, load_project_source_manifest};
    let inventory = load_project_source_manifest(root)?;
    let ids = inventory
        .sources
        .iter()
        .filter(|source| source.kind != ProjectSourceKind::Unknown)
        .map(|source| source.id.clone())
        .collect();
    let reader_root = root.to_path_buf();
    let project = ProjectPreparation::new(
        root.to_path_buf(),
        crate::features::project::project_version_for_root(root)? >= 3,
        records.to_vec(),
        ids,
        Some(std::sync::Arc::new(move |record, config| {
            if record.document_type == DocumentType::Pdf {
                read_project_source_text_cache(&reader_root, record, config)
            } else {
                None
            }
        })),
    )?;
    cache.bind_preparation_project(project);
    Ok(())
}

pub(crate) fn project_source_text_cache_dir(project_root: &Path) -> PathBuf {
    project_root
        .join(".corpuswright")
        .join("cache")
        .join(PROJECT_SOURCE_TEXT_CACHE_DIR)
}

pub(crate) fn project_annotation_cache_dir(project_root: &Path) -> PathBuf {
    project_root
        .join(".corpuswright")
        .join("cache")
        .join("annotation")
}

pub(crate) fn project_source_text_cache_path(project_root: &Path, source_id: &str) -> PathBuf {
    project_source_text_cache_dir(project_root).join(format!("{source_id}.json"))
}

pub(crate) fn project_source_id_for_record(project_root: &Path, record: &DocumentRecord) -> String {
    stable_project_source_id(project_root, &record.source_path)
}

#[cfg(test)]
pub(crate) fn persist_project_source_text_cache(
    project_root: &Path,
    record: &DocumentRecord,
    pdf_options: PdfExtractionOptions,
    entry: &CacheEntry,
    ocr_metadata: &[crate::features::pdf::service::MaterializedPageOcr],
    source_sha256: &str,
) -> Result<(), String> {
    persist_project_source_text_cache_with_methods(
        project_root,
        record,
        pdf_options,
        entry,
        ocr_metadata,
        &[],
        source_sha256,
    )
}

pub(crate) fn persist_project_source_text_cache_with_methods(
    project_root: &Path,
    record: &DocumentRecord,
    pdf_options: PdfExtractionOptions,
    entry: &CacheEntry,
    ocr_metadata: &[crate::features::pdf::service::MaterializedPageOcr],
    page_methods: &[corpuswright_core::sources::pdf::PdfPageExtractionMethod],
    source_sha256: &str,
) -> Result<(), String> {
    verify_source(&record.source_path, source_sha256)?;
    let source_id = project_source_id_for_record(project_root, record);
    let cache_path = project_source_text_cache_path(project_root, &source_id);
    if let Some(parent) = cache_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create project source text cache: {error}"))?;
    }

    let persisted = PersistedProjectSourceText {
        version: PROJECT_SOURCE_TEXT_CACHE_VERSION,
        source_id,
        source_sha256: source_sha256.to_owned(),
        pdf_options,
        entry: entry.clone(),
        ocr_metadata: ocr_metadata.to_vec(),
        page_methods: page_methods.to_vec(),
    };
    let json = serde_json::to_string_pretty(&persisted)
        .map_err(|error| format!("Could not serialise extracted source text: {error}"))?;
    corpuswright_core::preparation::exclusions::atomic_write(&cache_path, json.as_bytes())
}

/// Version 1 does not bind the cached text to the source bytes. Re-read the file
/// with its recorded route and accept an upgrade only when its previous answer
/// (including page methods and OCR evidence) is reproduced.
#[derive(Deserialize)]
struct LegacyProjectSourceText {
    version: u32,
    source_id: String,
    pdf_options: PdfExtractionOptions,
    entry: CacheEntry,
    #[serde(default)]
    ocr_metadata: Vec<crate::features::pdf::service::MaterializedPageOcr>,
    #[serde(default)]
    page_methods: Vec<corpuswright_core::sources::pdf::PdfPageExtractionMethod>,
}

fn verify_legacy_source_text(
    root: &Path,
    record: &DocumentRecord,
    source_id: &str,
    json: &str,
) -> Result<PersistedProjectSourceText, String> {
    use crate::features::pdf::service::materialize_pdf_record;
    use corpuswright_core::CancellationToken;
    use corpuswright_core::preparation::cleaning::PdfTextSource;
    use corpuswright_core::sources::pdf::tesseract::Tesseract;

    let legacy: LegacyProjectSourceText = serde_json::from_str(json).map_err(|e| e.to_string())?;
    if legacy.version != 1 || legacy.source_id != source_id {
        return Err("Invalid legacy source text cache.".into());
    }
    let config = CleaningConfig::default();
    let options = PdfExtractionOptions::raw_from_record_and_cleaning_config(record, &config);
    if legacy.pdf_options != options {
        return Err("Legacy source text refers to another extraction method.".into());
    }
    let engine = if matches!(
        options.text_source,
        PdfTextSource::ForceOcr | PdfTextSource::ByPageOrigin
    ) {
        Some(
            Tesseract::bundled(crate::features::project::project_language_for_root(root)?)
                .map_err(|e| e.to_string())?,
        )
    } else {
        None
    };
    // Rechecking must not populate the active cache with an unaccepted result.
    let scratch = ExtractionCache::new();
    let read = materialize_pdf_record(
        None,
        record,
        0,
        1,
        "Recorded method",
        &config,
        &scratch,
        &CancellationToken::new(),
        engine.as_ref(),
        Some(root),
    )?;
    if read.entry != legacy.entry
        || read.page_methods != legacy.page_methods
        || read.ocr_metadata != legacy.ocr_metadata
    {
        return Err("The previous PDF extraction could not be reproduced.".into());
    }
    persist_project_source_text_cache_with_methods(
        root,
        record,
        options,
        &read.entry,
        &read.ocr_metadata,
        &read.page_methods,
        &read.source_sha256,
    )?;
    Ok(PersistedProjectSourceText {
        version: PROJECT_SOURCE_TEXT_CACHE_VERSION,
        source_id: source_id.to_owned(),
        source_sha256: read.source_sha256,
        pdf_options: options,
        entry: read.entry,
        ocr_metadata: read.ocr_metadata,
        page_methods: read.page_methods,
    })
}

pub(crate) fn hydrate_project_source_text_cache(
    project_root: &Path,
    records: &[DocumentRecord],
    cache: &ExtractionCache,
) {
    for record in records {
        if record.document_type != DocumentType::Pdf {
            continue;
        }

        let source_id = project_source_id_for_record(project_root, record);
        let cache_path = project_source_text_cache_path(project_root, &source_id);
        let Ok(json) = std::fs::read_to_string(&cache_path) else {
            continue;
        };
        let persisted = match serde_json::from_str::<PersistedProjectSourceText>(&json) {
            Ok(record) => record,
            Err(_) => match verify_legacy_source_text(project_root, record, &source_id, &json) {
                Ok(record) => record,
                Err(error) => {
                    eprintln!(
                        "Ignoring invalid project source text cache: {}: {error}",
                        cache_path.display()
                    );
                    continue;
                }
            },
        };
        if persisted.version != PROJECT_SOURCE_TEXT_CACHE_VERSION
            || persisted.source_id != source_id
            || verify_source(&record.source_path, &persisted.source_sha256).is_err()
        {
            continue;
        }

        let _ = cache.insert_extracted_for_source(
            record,
            Some(persisted.pdf_options),
            &CleaningConfig::default(),
            &persisted.source_sha256,
            persisted.entry,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use corpuswright_core::project::sources::{
        ProjectSourceExtractionRoute, ProjectSourcePdfProfile,
    };
    use corpuswright_core::sources::cache::source_digest;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "corpuswright-desktop-{label}-{}-{nanos}",
            std::process::id()
        ))
    }

    fn project_pdf_record(project_root: &Path, name: &str) -> DocumentRecord {
        let path = project_root.join(name);
        fs::write(&path, b"%PDF-1.4").unwrap();
        DocumentRecord {
            source_path: path.clone(),
            relative_path: PathBuf::from(name),
            document_type: DocumentType::Pdf,
            size_bytes: 123,
            extraction_route: Some(ProjectSourceExtractionRoute::EmbeddedText),
            pdf_profile: Some(ProjectSourcePdfProfile::Standard),
            ocr_quality: None,
        }
    }

    #[test]
    fn legacy_pdf_cache_is_upgraded_only_after_exact_reextraction() {
        let root = unique_temp_dir("legacy-pdf-cache");
        fs::create_dir_all(&root).unwrap();
        let mut record = project_pdf_record(&root, "paper.pdf");
        let bytes = corpuswright_test_support::born_digital_pdf_bytes(&["NOTICE", "body"]).unwrap();
        fs::write(&record.source_path, &bytes).unwrap();
        record.size_bytes = bytes.len() as u64;
        let config = CleaningConfig::default();
        let options = PdfExtractionOptions::raw_from_record_and_cleaning_config(&record, &config);
        let expected = ExtractionCache::new()
            .get_or_extract(&record, Some(options), &config)
            .unwrap();
        assert!(expected.extracted_text.contains("body"));
        let id = project_source_id_for_record(&root, &record);
        let path = project_source_text_cache_path(&root, &id);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut legacy = serde_json::json!({
            "version": 1, "source_id": id, "size_bytes": record.size_bytes,
            "modified_time_secs": null, "pdf_options": options, "entry": expected
        });
        legacy["entry"]["extracted_text"] = serde_json::json!("Other reading");
        let invalid = serde_json::to_vec(&legacy).unwrap();
        fs::write(&path, &invalid).unwrap();
        let cache = ExtractionCache::new();
        hydrate_project_source_text_cache(&root, std::slice::from_ref(&record), &cache);
        assert_eq!(fs::read(&path).unwrap(), invalid);
        assert!(cache.try_get(&record, Some(options), &config).is_none());
        legacy["entry"] = serde_json::to_value(&expected).unwrap();
        fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();
        hydrate_project_source_text_cache(&root, std::slice::from_ref(&record), &cache);
        assert_eq!(
            read_project_source_text_cache(&root, &record, &config),
            Some(expected)
        );
        let persisted: PersistedProjectSourceText =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(persisted.version, PROJECT_SOURCE_TEXT_CACHE_VERSION);
        assert_eq!(
            persisted.source_sha256,
            source_digest(&record.source_path).unwrap()
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn project_source_text_cache_hydrates_extracted_pdf_text() {
        let root = unique_temp_dir("source-text-cache");
        fs::create_dir_all(&root).unwrap();
        let record = project_pdf_record(&root, "paper.pdf");
        let options = PdfExtractionOptions::raw_from_record_and_cleaning_config(
            &record,
            &CleaningConfig::default(),
        );
        let entry = CacheEntry {
            extracted_text: "Synthetic extracted text".to_string(),
            warnings: Vec::new(),
            page_count: Some(1),
            page_texts: Some(vec!["Synthetic extracted text".to_string()]),
        };

        persist_project_source_text_cache(
            &root,
            &record,
            options,
            &entry,
            &[],
            &source_digest(&record.source_path).unwrap(),
        )
        .unwrap();

        let cache = ExtractionCache::new();
        hydrate_project_source_text_cache(&root, std::slice::from_ref(&record), &cache);
        let hydrated = cache
            .try_get(&record, Some(options), &CleaningConfig::default())
            .unwrap();

        assert_eq!(hydrated.extracted_text, "Synthetic extracted text");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn source_text_cache_rejects_a_replaced_pdf_and_preserves_its_saved_text() {
        let root = unique_temp_dir("changed-pdf-source");
        fs::create_dir_all(&root).unwrap();
        let record = project_pdf_record(&root, "paper.pdf");
        let config = CleaningConfig::default();
        let options = PdfExtractionOptions::raw_from_record_and_cleaning_config(&record, &config);
        let entry = CacheEntry {
            extracted_text: "old text".into(),
            warnings: vec![],
            page_count: Some(1),
            page_texts: None,
        };
        let digest = source_digest(&record.source_path).unwrap();
        persist_project_source_text_cache(&root, &record, options, &entry, &[], &digest).unwrap();
        let path =
            project_source_text_cache_path(&root, &project_source_id_for_record(&root, &record));
        let saved = fs::read(&path).unwrap();
        let date = fs::metadata(&record.source_path)
            .unwrap()
            .modified()
            .unwrap();
        fs::write(&record.source_path, b"%PDF-1.7").unwrap();
        fs::File::options()
            .write(true)
            .open(&record.source_path)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(date))
            .unwrap();
        assert!(read_project_source_text_cache(&root, &record, &config).is_none());
        assert!(
            persist_project_source_text_cache(&root, &record, options, &entry, &[], &digest)
                .is_err()
        );
        assert_eq!(fs::read(&path).unwrap(), saved);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn source_text_keeps_legacy_content_and_new_ocr_metadata() {
        use crate::features::pdf::service::MaterializedPageOcr;
        use corpuswright_core::sources::pdf::tesseract::{OcrModelIdentity, OcrWordConfidence};

        let root = unique_temp_dir("ocr-provenance");
        fs::create_dir_all(&root).unwrap();
        let mut record = project_pdf_record(&root, "scan.pdf");
        record.pdf_profile = Some(ProjectSourcePdfProfile::ForceOcr);
        record.extraction_route = Some(ProjectSourceExtractionRoute::ForceOcr);
        record.ocr_quality =
            Some(corpuswright_core::preparation::cleaning::PdfOcrQuality::HighQuality);
        let config = CleaningConfig::default();
        let options = PdfExtractionOptions::raw_from_record_and_cleaning_config(&record, &config);
        let original = CacheEntry {
            extracted_text: "portugues".into(),
            warnings: vec![],
            page_count: Some(1),
            page_texts: Some(vec!["portugues".into()]),
        };
        persist_project_source_text_cache(
            &root,
            &record,
            options,
            &original,
            &[],
            &source_digest(&record.source_path).unwrap(),
        )
        .unwrap();
        let id = project_source_id_for_record(&root, &record);
        let path = project_source_text_cache_path(&root, &id);
        let before = fs::read(&path).unwrap();
        // Reading an identified entry without OCR metadata does not re-extract or rewrite it.
        assert_eq!(
            read_project_source_text_cache(&root, &record, &config),
            Some(original)
        );
        assert_eq!(fs::read(&path).unwrap(), before);

        let new_text = CacheEntry {
            extracted_text: "português".into(),
            warnings: vec![],
            page_count: Some(1),
            page_texts: Some(vec!["português".into()]),
        };
        let provenance = vec![MaterializedPageOcr {
            page_index: 0,
            render_quality: Some(corpuswright_core::preparation::cleaning::PdfOcrQuality::Balanced),
            identity: OcrModelIdentity {
                engine: "tesseract".into(),
                engine_version: "5.5.6".into(),
                model: "por".into(),
                model_sha256: "a".repeat(64),
            },
            words: vec![OcrWordConfidence {
                text: "português".into(),
                block: 1,
                paragraph: 1,
                line: 1,
                word: 1,
                confidence_millionths: 99_123_456,
            }],
        }];
        persist_project_source_text_cache(
            &root,
            &record,
            options,
            &new_text,
            &provenance,
            &source_digest(&record.source_path).unwrap(),
        )
        .unwrap();
        let stored: PersistedProjectSourceText =
            serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(stored.ocr_metadata, provenance);
        assert_eq!(stored.entry, new_text);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn prepare_and_analyse_share_processed_input_and_token_stream() {
        let root = unique_temp_dir("analysis-processed-text");
        fs::create_dir_all(&root).unwrap();
        let source_path = root.join("source.txt");
        fs::write(&source_path, "keep REMOVE").unwrap();
        let record = DocumentRecord {
            source_path: source_path.clone(),
            relative_path: PathBuf::from("source.txt"),
            document_type: DocumentType::Text,
            size_bytes: fs::metadata(&source_path).unwrap().len(),
            extraction_route: Some(ProjectSourceExtractionRoute::PlainText),
            pdf_profile: None,
            ocr_quality: None,
        };
        let cleaning_config = CleaningConfig {
            remove_patterns: vec!["REMOVE".to_string()],
            ..CleaningConfig::default()
        };

        let cache = ExtractionCache::new();
        let prepared = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Processed,
            Some(&cache),
        )
        .unwrap()
        .text;
        let resolution =
            resolve_analysis_input_for_record(&record, Some(&root), &cleaning_config, &cache);

        assert_eq!(
            resolution.provenance,
            corpuswright_core::analysis::AnalysisInputProvenance::Processed
        );
        assert_eq!(prepared, "keep ");
        assert_eq!(resolution.text.as_deref(), Some(prepared.as_str()));
        let config = corpuswright_core::text::tokenisation::TokenizationConfig::default();
        let prepare_tokens = corpuswright_core::text::tokenisation::tokenize(&prepared, 0, &config);
        let analysis_text = resolution.text.as_deref().unwrap();
        let analysis_tokens =
            corpuswright_core::text::tokenisation::tokenize(analysis_text, 0, &config);
        assert_eq!(prepare_tokens, analysis_tokens);
        let _ = fs::remove_dir_all(root);
    }
    #[test]
    fn concordance_loader_uses_the_shared_exclusion_pipeline_for_all_formats() {
        use corpuswright_core::corpus::scan_directory;
        use corpuswright_core::preparation::exclusions::project_context::ProjectPreparation;
        use corpuswright_core::preparation::exclusions::{
            PreparationExclusionSet, save_exclusions,
        };
        use corpuswright_core::preparation::inspection::PreparationLineRange;
        let root = unique_temp_dir("all-format-exclusions");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.txt"), "NOTICE\nbody").unwrap();
        fs::write(
            root.join("a.html"),
            "<html>\n<p>NOTICE</p>\n<p>body</p>\n</html>",
        )
        .unwrap();
        fs::write(
            root.join("a.docx"),
            corpuswright_test_support::comprehensive_docx_bytes().unwrap(),
        )
        .unwrap();
        fs::write(
            root.join("a.pdf"),
            corpuswright_test_support::born_digital_pdf_bytes(&["NOTICE", "body"]).unwrap(),
        )
        .unwrap();
        let records = scan_directory(&root).unwrap().files;
        let cache = ExtractionCache::new();
        let mut config = CleaningConfig {
            extract_html: true,
            ..Default::default()
        };
        let pdf = records
            .iter()
            .find(|record| record.document_type == DocumentType::Pdf)
            .unwrap();
        let entry = CacheEntry {
            extracted_text: "NOTICE\nbody".into(),
            warnings: vec![],
            page_count: Some(1),
            page_texts: Some(vec!["NOTICE\nbody".into()]),
        };
        let pdf_options = PdfExtractionOptions::raw_from_record_and_cleaning_config(pdf, &config);
        persist_project_source_text_cache(
            &root,
            pdf,
            pdf_options,
            &entry,
            &[],
            &source_digest(&pdf.source_path).unwrap(),
        )
        .unwrap();
        cache
            .insert_extracted_for_source(
                pdf,
                Some(pdf_options),
                &config,
                &source_digest(&pdf.source_path).unwrap(),
                entry,
            )
            .unwrap();
        let mut set = PreparationExclusionSet::default();
        for record in &records {
            let original =
                document_text_for_record(record, &config, DocumentTextMode::Original, Some(&cache))
                    .unwrap()
                    .text;
            let needle = if record.document_type == DocumentType::Docx {
                "Synthetic header"
            } else {
                "NOTICE"
            };
            let line = original
                .lines()
                .position(|line| line.contains(needle))
                .unwrap();
            set.replace(
                stable_project_source_id(&root, &record.source_path),
                &original,
                vec![PreparationLineRange {
                    start: line,
                    end: line,
                }],
            )
            .unwrap();
        }
        config.prepare_exclusions_digest = set.digest();
        save_exclusions(&root, &set).unwrap();
        let ids = records
            .iter()
            .map(|record| stable_project_source_id(&root, &record.source_path))
            .collect();
        let reader_root = root.clone();
        cache.bind_preparation_project(
            ProjectPreparation::new(
                root.clone(),
                true,
                records.clone(),
                ids,
                Some(std::sync::Arc::new(move |record, config| {
                    read_project_source_text_cache(&reader_root, record, config)
                })),
            )
            .unwrap(),
        );
        let scoped = cache.for_preparation(&config).unwrap();
        for (index, record) in records.iter().enumerate() {
            let text = document_text_for_record(
                record,
                &config,
                DocumentTextMode::Processed,
                Some(&scoped),
            )
            .unwrap()
            .text;
            let resolution =
                resolve_analysis_input_for_record(record, Some(&root), &config, &scoped);
            assert_eq!(resolution.text.as_deref(), Some(text.as_str()));
            let concordance =
                concordance_document_from_record(record, index, Some(&root), &config, &scoped)
                    .unwrap();
            assert_eq!(concordance.text, text);
            assert!(
                !text.contains(if record.document_type == DocumentType::Docx {
                    "Synthetic header"
                } else {
                    "NOTICE"
                })
            );
        }

        config.lowercase = true;
        config.remove_patterns = vec!["od".into(), "synthetic".into()];
        assert_prepare_matches_build(&records, &root, &config, &scoped);
        let _ = fs::remove_dir_all(root);
    }

    fn assert_prepare_matches_build(
        records: &[DocumentRecord],
        root: &Path,
        config: &CleaningConfig,
        cache: &ExtractionCache,
    ) {
        use corpuswright_core::analysis::{
            AnalysisBuildOptions, build_analysis_corpus, cleaning_config_signature,
        };
        use corpuswright_core::preparation::inspection::preparation_text_summaries;
        use std::sync::atomic::AtomicBool;

        let summaries = preparation_text_summaries(records, config, &[], Some(cache)).unwrap();
        assert_eq!(summaries.len(), 4);
        for summary in summaries {
            let record = records
                .iter()
                .find(|r| r.source_path == summary.source_path)
                .unwrap();
            let analysis = build_analysis_corpus(
                std::slice::from_ref(record),
                AnalysisBuildOptions {
                    built_at: "2026-12-23T12:00:00Z".into(),
                    build_signature: "prepare-agreement".into(),
                    processing_config_signature: cleaning_config_signature(config),
                    overview_context: Default::default(),
                    udpipe_model_dir: None,
                    force_compute_hashes: false,
                    language_overrides: Default::default(),
                    tokenization: Default::default(),
                    annotation_cache_root: None,
                },
                &AtomicBool::new(false),
                |record| {
                    Ok(resolve_analysis_input_for_record(
                        record,
                        Some(root),
                        config,
                        cache,
                    ))
                },
                |_| {},
            )
            .unwrap();
            assert_eq!(
                analysis.overview().totals.tokens,
                summary.after as u64,
                "{:?}",
                record.source_path
            );
        }
    }
}
