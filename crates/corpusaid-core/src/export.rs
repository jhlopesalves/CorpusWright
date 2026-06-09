use crate::clean::{CleaningConfig, PdfEmbeddedTextStrategy, clean_text};
use crate::manifest::{ExportManifest, ManifestFileRecord};
use crate::scan::{DocumentRecord, DocumentType};
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

pub use crate::manifest::ManifestFileRecord as ExportedFileRecord;

/// Configuration options for exporting a corpus.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportOptions {
    pub app_name: String,
    pub app_version: Option<String>,
    pub overwrite: bool,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            app_name: "CorpusAid".to_string(),
            app_version: None,
            overwrite: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExportWarningKind {
    InvalidUtf8,
    ExtractionWarning,
    ExtractionError,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportWarning {
    pub source_path: Option<PathBuf>,
    pub output_path: Option<PathBuf>,
    pub kind: ExportWarningKind,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportReport {
    pub output_dir: PathBuf,
    pub texts_dir: PathBuf,
    pub manifest_path: PathBuf,
    pub warnings_path: PathBuf,
    pub config_path: PathBuf,
    pub readme_path: PathBuf,
    pub files_exported: usize,
    pub warnings_count: usize,
    pub exported_files: Vec<ExportedFileRecord>,
    pub warnings: Vec<ExportWarning>,
    pub manifest: ExportManifest,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum ExportError {
    ExistingOutputDirectory { path: PathBuf },
    OutputPathIsNotDirectory { path: PathBuf },
    UnsafeOutputDirectory { path: PathBuf, message: String },
    Io { path: PathBuf, message: String },
    Json { path: PathBuf, message: String },
}

/// Safely exports the corpus to the specified output directory.
///
/// This applies cleaning rules and writes the processed texts as well as
/// a manifest, configuration log, and warnings log.
pub fn export_corpus(
    records: &[DocumentRecord],
    output_dir: impl AsRef<Path>,
    cleaning_config: &CleaningConfig,
    options: &ExportOptions,
    progress_callback: Option<&(dyn Fn(usize, &str) + Sync)>,
) -> Result<ExportReport, ExportError> {
    let output_dir = output_dir.as_ref();
    validate_output_path(records, output_dir)?;

    if output_dir.exists() {
        if !output_dir.is_dir() {
            return Err(ExportError::OutputPathIsNotDirectory {
                path: output_dir.to_path_buf(),
            });
        }

        if !options.overwrite {
            return Err(ExportError::ExistingOutputDirectory {
                path: output_dir.to_path_buf(),
            });
        }

        fs::remove_dir_all(output_dir).map_err(|error| ExportError::Io {
            path: output_dir.to_path_buf(),
            message: error.to_string(),
        })?;
    }

    let texts_dir = output_dir.join("texts");
    fs::create_dir_all(&texts_dir).map_err(|error| ExportError::Io {
        path: texts_dir.clone(),
        message: error.to_string(),
    })?;

    let mut output_names = HashSet::new();
    let mut filenames = Vec::with_capacity(records.len());
    for (index, record) in records.iter().enumerate() {
        filenames.push(unique_output_filename(record, index + 1, &mut output_names));
    }

    use rayon::prelude::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    let processed_count = AtomicUsize::new(0);

    let results: Result<Vec<(ManifestFileRecord, Vec<ExportWarning>)>, ExportError> = records
        .par_iter()
        .zip(filenames.par_iter())
        .map(|(record, filename)| {
            let source_bytes = fs::read(&record.source_path).map_err(|error| ExportError::Io {
                path: record.source_path.clone(),
                message: error.to_string(),
            })?;
            let source_hash_sha256 = sha256_hex(&source_bytes);
            let invalid_utf8 = std::str::from_utf8(&source_bytes).is_err();
            let raw_text = String::from_utf8_lossy(&source_bytes).into_owned();

            let mut file_warnings = Vec::new();
            let mut warnings = Vec::new();
            let mut page_count = None;

            let extraction_method = match record.document_type {
                DocumentType::Text => Some("plain_text".to_string()),
                DocumentType::Html => Some("html2text".to_string()),
                DocumentType::Docx => Some("docx_zip_wordprocessingml".to_string()),
                DocumentType::Pdf => match cleaning_config.pdf_embedded_text_strategy {
                    PdfEmbeddedTextStrategy::PdfiumFlat => Some("pdfium_flat".to_string()),
                    PdfEmbeddedTextStrategy::PdfiumVisualSingleColumn => {
                        Some("pdfium_visual_single_column".to_string())
                    }
                    PdfEmbeddedTextStrategy::PdfiumVisualColumnsExperimental => {
                        Some("pdfium_visual_columns_experimental".to_string())
                    }
                },
            };

            let original_text = if record.document_type == DocumentType::Docx {
                match crate::docx::extract_docx(&source_bytes, cleaning_config) {
                    Ok(extracted) => {
                        for w in extracted.warnings {
                            file_warnings.push(w.clone());
                            warnings.push(ExportWarning {
                                source_path: Some(record.source_path.clone()),
                                output_path: Some(PathBuf::from("texts").join(filename)),
                                kind: ExportWarningKind::ExtractionWarning,
                                message: w,
                            });
                        }
                        extracted.text
                    }
                    Err(e) => {
                        let msg = format!("DOCX Extraction Failed: {}", e);
                        file_warnings.push(msg.clone());
                        warnings.push(ExportWarning {
                            source_path: Some(record.source_path.clone()),
                            output_path: Some(PathBuf::from("texts").join(filename)),
                            kind: ExportWarningKind::ExtractionError,
                            message: msg,
                        });
                        String::new()
                    }
                }
            } else if record.document_type == DocumentType::Pdf {
                match crate::pdf::extract_pdf(
                    &source_bytes,
                    None,
                    cleaning_config.pdf_embedded_text_strategy,
                    cleaning_config.remove_repeated_pdf_headers_footers,
                    cleaning_config.remove_pdf_page_labels,
                    cleaning_config.remove_pdf_symbol_heavy_artifacts,
                    cleaning_config.remove_pdf_code_like_blocks,
                    cleaning_config.remove_pdf_formula_like_lines,
                    true,
                ) {
                    Ok(extracted) => {
                        for w in extracted.warnings {
                            file_warnings.push(w.clone());
                            warnings.push(ExportWarning {
                                source_path: Some(record.source_path.clone()),
                                output_path: Some(PathBuf::from("texts").join(filename)),
                                kind: ExportWarningKind::ExtractionWarning,
                                message: w,
                            });
                        }
                        page_count = Some(extracted.page_count);
                        extracted.text
                    }
                    Err(e) => {
                        let msg = format!("PDF Extraction Failed: {}", e);
                        file_warnings.push(msg.clone());
                        warnings.push(ExportWarning {
                            source_path: Some(record.source_path.clone()),
                            output_path: Some(PathBuf::from("texts").join(filename)),
                            kind: ExportWarningKind::ExtractionError,
                            message: msg,
                        });
                        String::new()
                    }
                }
            } else {
                raw_text
            };

            let processed_text = if cleaning_config.extract_html {
                clean_text(&crate::html::extract_html(&original_text), cleaning_config)
            } else {
                clean_text(&original_text, cleaning_config)
            };
            let processed_bytes = processed_text.as_bytes();
            let processed_hash_sha256 = sha256_hex(processed_bytes);

            if invalid_utf8
                && record.document_type != DocumentType::Docx
                && record.document_type != DocumentType::Pdf
            {
                let message = "Invalid UTF-8 was replaced with the Unicode replacement character."
                    .to_string();
                file_warnings.push(message.clone());
                warnings.push(ExportWarning {
                    source_path: Some(record.source_path.clone()),
                    output_path: Some(PathBuf::from("texts").join(filename)),
                    kind: ExportWarningKind::InvalidUtf8,
                    message,
                });
            }

            let output_path = texts_dir.join(filename);
            fs::write(&output_path, processed_bytes).map_err(|error| ExportError::Io {
                path: output_path.clone(),
                message: error.to_string(),
            })?;

            let manifest_record = ManifestFileRecord {
                source_path: record.source_path.clone(),
                relative_path: record.relative_path.clone(),
                document_type: record.document_type.clone(),
                output_path: PathBuf::from("texts").join(filename),
                source_size_bytes: record.size_bytes,
                original_char_count: original_text.chars().count(),
                processed_char_count: processed_text.chars().count(),
                source_hash_sha256,
                processed_hash_sha256,
                warnings: file_warnings,
                extraction_method,
                page_count,
            };

            // Emit progress if callback is provided
            let current_count = processed_count.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(cb) = &progress_callback {
                let display_name = record
                    .relative_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("unknown");
                cb(current_count, display_name);
            }

            Ok((manifest_record, warnings))
        })
        .collect();

    let results = results?;
    let mut exported_files = Vec::with_capacity(records.len());
    let mut warnings = Vec::new();
    for (manifest_record, mut file_warnings) in results {
        exported_files.push(manifest_record);
        warnings.append(&mut file_warnings);
    }

    let manifest = ExportManifest {
        app_name: options.app_name.clone(),
        app_version: options.app_version.clone(),
        export_timestamp: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        files_exported: exported_files.len(),
        warnings_count: warnings.len(),
        cleaning_config: cleaning_config.clone(),
        files: exported_files.clone(),
    };

    let manifest_path = output_dir.join("manifest.json");
    write_json(&manifest_path, &manifest)?;

    let warnings_path = output_dir.join("warnings.json");
    write_json(&warnings_path, &warnings)?;

    let config_path = output_dir.join("config.json");
    write_json(&config_path, cleaning_config)?;

    let readme_path = output_dir.join("README.txt");
    fs::write(&readme_path, readme_text(&options.app_name)).map_err(|error| ExportError::Io {
        path: readme_path.clone(),
        message: error.to_string(),
    })?;

    Ok(ExportReport {
        output_dir: output_dir.to_path_buf(),
        texts_dir,
        manifest_path,
        warnings_path,
        config_path,
        readme_path,
        files_exported: manifest.files_exported,
        warnings_count: manifest.warnings_count,
        exported_files,
        warnings,
        manifest,
    })
}

fn validate_output_path(records: &[DocumentRecord], output_dir: &Path) -> Result<(), ExportError> {
    let output_path = normalized_absolute_path(output_dir)?;

    for source_root in infer_source_roots(records) {
        let source_root = normalized_absolute_path(&source_root)?;
        if output_path == source_root {
            return Err(ExportError::UnsafeOutputDirectory {
                path: output_dir.to_path_buf(),
                message: "Output directory must not be the same as the source root.".to_string(),
            });
        }

        if output_path.starts_with(&source_root) {
            return Err(ExportError::UnsafeOutputDirectory {
                path: output_dir.to_path_buf(),
                message: "Output directory must not be inside a source root.".to_string(),
            });
        }

        if source_root.starts_with(&output_path) {
            return Err(ExportError::UnsafeOutputDirectory {
                path: output_dir.to_path_buf(),
                message: "Output directory must not contain a source root.".to_string(),
            });
        }
    }

    Ok(())
}

fn normalized_absolute_path(path: &Path) -> Result<PathBuf, ExportError> {
    if path.exists() {
        return path.canonicalize().map_err(|error| ExportError::Io {
            path: path.to_path_buf(),
            message: error.to_string(),
        });
    }

    let mut parent = path.parent().unwrap_or_else(|| Path::new("."));
    if parent.as_os_str().is_empty() {
        parent = Path::new(".");
    }

    let file_name = path
        .file_name()
        .ok_or_else(|| ExportError::UnsafeOutputDirectory {
            path: path.to_path_buf(),
            message: "Output directory must have a final path component.".to_string(),
        })?;
    let parent = parent.canonicalize().map_err(|error| ExportError::Io {
        path: parent.to_path_buf(),
        message: error.to_string(),
    })?;

    Ok(parent.join(file_name))
}

fn infer_source_roots(records: &[DocumentRecord]) -> Vec<PathBuf> {
    let mut roots = Vec::new();

    for record in records {
        let Some(mut root) = record.source_path.parent().map(Path::to_path_buf) else {
            continue;
        };

        for component in record
            .relative_path
            .parent()
            .into_iter()
            .flat_map(Path::components)
        {
            if matches!(component, Component::Normal(_)) {
                root.pop();
            }
        }

        if !roots.contains(&root) {
            roots.push(root);
        }
    }

    roots
}

fn unique_output_filename(
    record: &DocumentRecord,
    one_based_index: usize,
    output_names: &mut HashSet<String>,
) -> String {
    let stem = record
        .relative_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(sanitize_stem)
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| "document".to_string());
    let hash = short_record_hash(record);
    let mut filename = format!("{one_based_index:04}_{stem}_{hash}.txt");
    let mut collision_index = 2usize;

    while output_names.contains(&filename) {
        filename = format!("{one_based_index:04}_{stem}_{hash}_{collision_index}.txt");
        collision_index += 1;
    }

    output_names.insert(filename.clone());
    filename
}

fn sanitize_stem(stem: &str) -> String {
    let mut sanitized = String::new();
    let mut previous_was_separator = false;

    for character in stem.chars() {
        let replacement = if character.is_ascii_alphanumeric() {
            Some(character.to_ascii_lowercase())
        } else if character == '-' || character == '_' {
            Some(character)
        } else if character.is_whitespace() || character == '.' {
            Some('_')
        } else {
            Some('_')
        };

        if let Some(character) = replacement {
            if character == '_' {
                if previous_was_separator {
                    continue;
                }
                previous_was_separator = true;
            } else {
                previous_was_separator = false;
            }

            sanitized.push(character);
        }

        if sanitized.len() >= 64 {
            break;
        }
    }

    sanitized.trim_matches('_').to_string()
}

fn short_record_hash(record: &DocumentRecord) -> String {
    let input = format!(
        "{}\n{}",
        record.source_path.display(),
        record.relative_path.display()
    );
    sha256_hex(input.as_bytes()).chars().take(12).collect()
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), ExportError> {
    let json = serde_json::to_string_pretty(value).map_err(|error| ExportError::Json {
        path: path.to_path_buf(),
        message: error.to_string(),
    })?;
    fs::write(path, format!("{json}\n")).map_err(|error| ExportError::Io {
        path: path.to_path_buf(),
        message: error.to_string(),
    })
}

fn readme_text(app_name: &str) -> String {
    format!(
        "{app_name} processed corpus export\n\n\
         This directory contains processed UTF-8 .txt files under texts/.\n\
         manifest.json records source paths, output paths, hashes, character counts, and warnings.\n\
         config.json records the cleaning configuration used for this export.\n\
         warnings.json records export warnings and is present even when empty.\n\
         Source files were not modified.\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clean::{CleaningConfig, ReplacementRule};
    use crate::scan::scan_directory;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn exports_one_file() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        fs::write(source.path().join("a.txt"), "Hello").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let export = export_corpus(
            &report.files,
            output_parent.path().join("export"),
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        assert_eq!(export.files_exported, 1);
        assert_eq!(
            fs::read_to_string(
                export
                    .texts_dir
                    .join(&export.exported_files[0].output_path.file_name().unwrap())
            )
            .unwrap(),
            "Hello"
        );
    }

    #[test]
    fn exports_multiple_files() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        fs::write(source.path().join("a.txt"), "A").unwrap();
        fs::write(source.path().join("b.html"), "B").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let export = export_corpus(
            &report.files,
            output_parent.path().join("export"),
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        assert_eq!(export.files_exported, 2);
        assert_eq!(fs::read_dir(&export.texts_dir).unwrap().count(), 2);
    }

    #[test]
    fn duplicate_basenames_do_not_collide() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        fs::create_dir(source.path().join("one")).unwrap();
        fs::create_dir(source.path().join("two")).unwrap();
        fs::write(source.path().join("one").join("same.txt"), "one").unwrap();
        fs::write(source.path().join("two").join("same.txt"), "two").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let export = export_corpus(
            &report.files,
            output_parent.path().join("export"),
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        let names: HashSet<_> = export
            .exported_files
            .iter()
            .map(|file| file.output_path.file_name().unwrap().to_owned())
            .collect();
        assert_eq!(names.len(), 2);
    }

    #[test]
    fn writes_only_txt_files_under_texts() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        fs::write(source.path().join("a.html"), "<h1>A</h1>").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let export = export_corpus(
            &report.files,
            output_parent.path().join("export"),
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        for entry in fs::read_dir(export.texts_dir).unwrap() {
            let path = entry.unwrap().path();
            assert_eq!(path.extension().unwrap(), "txt");
        }
    }

    #[test]
    fn writes_manifest_warnings_config_and_readme() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        fs::write(source.path().join("a.txt"), "A").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let export = export_corpus(
            &report.files,
            output_parent.path().join("export"),
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        assert!(export.manifest_path.exists());
        assert!(export.warnings_path.exists());
        assert!(export.config_path.exists());
        assert!(export.readme_path.exists());
    }

    #[test]
    fn manifest_contains_source_and_processed_hashes() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        fs::write(source.path().join("a.txt"), "A").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let export = export_corpus(
            &report.files,
            output_parent.path().join("export"),
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        let manifest: ExportManifest =
            serde_json::from_str(&fs::read_to_string(export.manifest_path).unwrap()).unwrap();
        assert_eq!(manifest.files.len(), 1);
        assert_eq!(manifest.files[0].source_hash_sha256.len(), 64);
        assert_eq!(manifest.files[0].processed_hash_sha256.len(), 64);
    }

    #[test]
    fn refuses_existing_output_directory_unless_overwrite_is_true() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        let output = output_parent.path().join("export");
        fs::create_dir(&output).unwrap();
        fs::write(source.path().join("a.txt"), "A").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let result = export_corpus(
            &report.files,
            &output,
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        );
        assert!(matches!(
            result,
            Err(ExportError::ExistingOutputDirectory { .. })
        ));

        let options = ExportOptions {
            overwrite: true,
            ..ExportOptions::default()
        };
        assert!(
            export_corpus(
                &report.files,
                &output,
                &CleaningConfig::default(),
                &options,
                None
            )
            .is_ok()
        );
    }

    #[test]
    fn source_files_are_unchanged_after_export() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        let source_path = source.path().join("a.txt");
        fs::write(&source_path, "Original").unwrap();
        let before = fs::read(&source_path).unwrap();
        let report = scan_directory(source.path()).unwrap();
        let config = CleaningConfig {
            lowercase: true,
            ..CleaningConfig::default()
        };

        export_corpus(
            &report.files,
            output_parent.path().join("export"),
            &config,
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        assert_eq!(fs::read(&source_path).unwrap(), before);
    }

    #[test]
    fn refuses_output_inside_source_root() {
        let source = tempdir().unwrap();
        fs::write(source.path().join("a.txt"), "A").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let result = export_corpus(
            &report.files,
            source.path().join("export"),
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        );

        assert!(matches!(
            result,
            Err(ExportError::UnsafeOutputDirectory { .. })
        ));
    }

    #[test]
    fn applies_cleaning_during_export() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        fs::write(source.path().join("a.txt"), "HELLO old").unwrap();
        let report = scan_directory(source.path()).unwrap();
        let config = CleaningConfig {
            lowercase: true,
            replace_patterns: vec![ReplacementRule {
                pattern: "old".to_string(),
                replacement: "new".to_string(),
            }],
            ..CleaningConfig::default()
        };

        let export = export_corpus(
            &report.files,
            output_parent.path().join("export"),
            &config,
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        let output_file = export
            .texts_dir
            .join(export.exported_files[0].output_path.file_name().unwrap());
        assert_eq!(fs::read_to_string(output_file).unwrap(), "hello new");
    }

    #[test]
    fn warnings_json_is_written_even_when_empty() {
        let source = tempdir().unwrap();
        let output_parent = tempdir().unwrap();
        fs::write(source.path().join("a.txt"), "A").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let export = export_corpus(
            &report.files,
            output_parent.path().join("export"),
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        assert_eq!(fs::read_to_string(export.warnings_path).unwrap(), "[]\n");
    }

    #[test]
    fn public_export_structs_serialize_to_json() {
        let options = ExportOptions::default();
        let json = serde_json::to_string(&options).unwrap();
        assert!(json.contains("app_name"));
    }

    #[test]
    fn exports_to_bare_relative_output_directory() {
        let source = tempdir().unwrap();
        fs::write(source.path().join("a.txt"), "A").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let output_dir_name = "test_bare_relative_output_dir_12345";
        let output_path = std::path::PathBuf::from(output_dir_name);
        if output_path.exists() {
            fs::remove_dir_all(&output_path).unwrap();
        }

        let export = export_corpus(
            &report.files,
            &output_path,
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        assert_eq!(export.files_exported, 1);
        assert!(export.manifest_path.exists());
        fs::remove_dir_all(&output_path).unwrap();
    }

    #[test]
    fn exports_to_dot_slash_relative_output_directory() {
        let source = tempdir().unwrap();
        fs::write(source.path().join("a.txt"), "A").unwrap();
        let report = scan_directory(source.path()).unwrap();

        let output_dir_name = "./test_dot_slash_relative_output_dir_12345";
        let output_path = std::path::PathBuf::from(output_dir_name);
        if output_path.exists() {
            fs::remove_dir_all(&output_path).unwrap();
        }

        let export = export_corpus(
            &report.files,
            &output_path,
            &CleaningConfig::default(),
            &ExportOptions::default(),
            None,
        )
        .unwrap();

        assert_eq!(export.files_exported, 1);
        assert!(export.manifest_path.exists());
        fs::remove_dir_all(&output_path).unwrap();
    }
}
