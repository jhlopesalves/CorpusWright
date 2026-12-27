//! Native extraction and annotation entry points, unavailable in portable builds.
use crate::string;
use corpuswright_core::annotation::ModelManager;
use corpuswright_core::sources::cache::{
    DocumentTextMode, ExtractionCache, document_text_for_record,
};
use corpuswright_core::sources::pdf::{PdfExtractionOptions, tesseract::Tesseract};
use corpuswright_core::text::tokenisation::{TokenizationConfig, tokenize};
use corpuswright_core::{
    CleaningConfig, DocumentRecord, DocumentType, PdfOcrQuality, ProjectLanguage,
};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

pub struct Native {
    models: ModelManager,
    cache: ExtractionCache,
}

impl Native {
    pub fn new() -> Self {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../apps/desktop/src-tauri/resources/udpipe");
        Self {
            models: ModelManager::new(root),
            cache: ExtractionCache::new(),
        }
    }

    pub fn handle(&mut self, input: &Value) -> Result<Value, String> {
        match string(input, "op")? {
            "tag" => {
                let language = string(input, "language")?;
                self.models
                    .load_model(language)
                    .map_err(|e| e.to_string())?;
                let config = TokenizationConfig::default();
                let tokens = tokenize(string(input, "text")?, 0, &config);
                let surfaces = tokens.iter().map(|token| token.surface).collect::<Vec<_>>();
                let annotations = self
                    .models
                    .tag_and_align(language, &surfaces)
                    .map_err(|e| e.to_string())?;
                Ok(
                    json!({"tokens":tokens.iter().map(|token| json!({"surface":token.surface,"counts":token.counts_as_word(),"start":token.byte_start,"end":token.byte_end})).collect::<Vec<_>>(),"annotations":annotations}),
                )
            }
            "tag_readings" => {
                let language = string(input, "language")?;
                self.models
                    .load_model(language)
                    .map_err(|error| error.to_string())?;
                let tokens = tokenize(string(input, "text")?, 0, &TokenizationConfig::default());
                let surfaces = tokens.iter().map(|token| token.surface).collect::<Vec<_>>();
                let (whole, split) = self
                    .models
                    .competing_readings(language, &surfaces)
                    .map_err(|error| error.to_string())?;
                let current = self
                    .models
                    .tag_and_align(language, &surfaces)
                    .map_err(|error| error.to_string())?;
                Ok(
                    json!({"tokens":tokens.iter().map(|token|json!({"surface":token.surface,"start":token.byte_start,"end":token.byte_end})).collect::<Vec<_>>(),"whole":whole,"split":split,"current":current}),
                )
            }
            "ocr" => {
                let path = PathBuf::from(string(input, "path")?);
                let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
                let language: ProjectLanguage =
                    serde_json::from_value(input["language"].clone()).map_err(|e| e.to_string())?;
                let engine = Tesseract::new(
                    Path::new(string(input, "binary")?),
                    Path::new(string(input, "models")?),
                    language,
                )
                .map_err(|e| e.to_string())?;
                let result = engine
                    .recognise_pdf_page(&bytes, 0, PdfOcrQuality::Balanced, &AtomicBool::new(false))
                    .map_err(|e| e.to_string())?;
                Ok(json!({"recognition":result.recognition,"render_warning":result.render_warning}))
            }
            "artifacts" => {
                let directory = Path::new(string(input, "path")?);
                let scan =
                    corpuswright_core::scan_directory(directory).map_err(|e| format!("{e:?}"))?;
                let c: CleaningConfig =
                    serde_json::from_value(input["cleaning"].clone()).map_err(|e| e.to_string())?;
                let config = corpuswright_core::RepeatedArtifactScanConfig {
                    max_examples_per_candidate: 1000,
                    ..Default::default()
                };
                let found = corpuswright_core::scan_repeated_artifacts(&scan.files, &config, &c)?;
                Ok(json!(found))
            }
            "clean" => {
                let c: CleaningConfig =
                    serde_json::from_value(input["cleaning"].clone()).map_err(|e| e.to_string())?;
                Ok(json!(corpuswright_core::clean_text(
                    string(input, "text")?,
                    &c
                )))
            }
            "extract" | "extract_processed" => {
                let path = PathBuf::from(string(input, "path")?);
                let document_type = match path.extension().and_then(|e| e.to_str()) {
                    Some("pdf") => DocumentType::Pdf,
                    Some("docx") => DocumentType::Docx,
                    Some("html") => DocumentType::Html,
                    _ => DocumentType::Text,
                };
                let config: CleaningConfig =
                    serde_json::from_value(input["cleaning"].clone()).map_err(|e| e.to_string())?;
                let record = DocumentRecord {
                    relative_path: PathBuf::from(path.file_name().ok_or("File name missing")?),
                    size_bytes: std::fs::metadata(&path).map_err(|e| e.to_string())?.len(),
                    source_path: path,
                    document_type,
                    extraction_route: None,
                    pdf_profile: None,
                    ocr_quality: None,
                };
                if input["op"] == "extract_processed" {
                    let result = document_text_for_record(
                        &record,
                        &config,
                        DocumentTextMode::Processed,
                        Some(&self.cache),
                    )?;
                    return Ok(
                        json!({"text":result.text,"warnings":result.warnings,"pages":result.page_texts}),
                    );
                }
                let entry = self.cache.get_or_extract(
                    &record,
                    Some(PdfExtractionOptions::from_cleaning_config(&config)),
                    &config,
                )?;
                Ok(
                    json!({"text":entry.extracted_text,"warnings":entry.warnings,"pages":entry.page_texts}),
                )
            }
            other => Err(format!("Unsupported native operation: {other}")),
        }
    }
}
