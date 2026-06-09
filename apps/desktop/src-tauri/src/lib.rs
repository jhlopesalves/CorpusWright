use corpusaid_core::clean::CleaningConfig;
use corpusaid_core::export::{export_corpus, ExportError, ExportOptions, ExportReport};
use corpusaid_core::preview::{
    preview_files, preview_processed_files, CombinedPreview, PreviewOptions,
};
use corpusaid_core::search::{search_corpus, SearchResult};
use corpusaid_core::scan::{load_files, scan_directory, DocumentRecord, DocumentType, ScanReport};
use corpusaid_core::repeated_artifacts::{
    RepeatedArtifactScanConfig, RepeatedArtifactScanReport, scan_repeated_artifacts_report_with_cancel,
    CancellationFlag,
};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{Emitter, Window};

#[derive(Clone, Serialize)]
struct ExportProgress {
    current: usize,
    total: usize,
    current_file: String,
}

#[tauri::command(async)]
fn scan_directory_command(path: String) -> Result<ScanReport, String> {
    scan_directory(&path).map_err(|e| format!("{:?}", e))
}

#[tauri::command(async)]
fn load_files_command(paths: Vec<String>) -> Result<ScanReport, String> {
    let path_bufs = paths.into_iter().map(PathBuf::from).collect();
    load_files(path_bufs).map_err(|e| format!("{:?}", e))
}

#[tauri::command(async)]
fn search_corpus_command(
    records: Vec<DocumentRecord>,
    query: String,
    is_processed: bool,
    cleaning_config: CleaningConfig,
    max_chars_per_file: usize,
) -> Result<SearchResult, String> {
    search_corpus(&records, &query, is_processed, &cleaning_config, max_chars_per_file)
}

#[tauri::command(async)]
fn preview_files_command(
    records: Vec<DocumentRecord>,
    max_chars_per_file: usize,
    include_paths: bool,
    max_files: Option<usize>,
) -> Result<CombinedPreview, String> {
    let options = PreviewOptions {
        max_chars_per_file,
        include_paths,
        max_files,
    };
    preview_files(&records, &options).map_err(|e| format!("{:?}", e))
}

#[tauri::command(async)]
fn preview_processed_files_command(
    records: Vec<DocumentRecord>,
    max_chars_per_file: usize,
    include_paths: bool,
    max_files: Option<usize>,
    cleaning_config: CleaningConfig,
) -> Result<CombinedPreview, String> {
    let options = PreviewOptions {
        max_chars_per_file,
        include_paths,
        max_files,
    };
    preview_processed_files(&records, &options, &cleaning_config).map_err(|e| format!("{:?}", e))
}

#[tauri::command(async)]
fn export_corpus_command(
    window: Window,
    records: Vec<DocumentRecord>,
    output_dir: String,
    cleaning_config: CleaningConfig,
) -> Result<ExportReport, String> {
    let total = records.len();
    let options = ExportOptions {
        app_name: "CorpusAid 2 Spike".to_string(),
        app_version: None,
        overwrite: false,
    };

    // Emit progress events during export
    let progress_callback = move |current: usize, file_name: &str| {
        let _ = window.emit(
            "export-progress",
            ExportProgress {
                current,
                total,
                current_file: file_name.to_string(),
            },
        );
    };

    export_corpus(
        &records,
        output_dir,
        &cleaning_config,
        &options,
        Some(&progress_callback),
    )
    .map_err(|e| match e {
        ExportError::UnsafeOutputDirectory { .. } => {
            "Choose an output folder outside the currently loaded corpus directory.".to_string()
        }
        ExportError::ExistingOutputDirectory { .. } => {
            "The selected output directory already exists. Please choose an empty folder or enable overwrite.".to_string()
        }
        ExportError::OutputPathIsNotDirectory { .. } => {
            "The selected output path is not a valid directory.".to_string()
        }
        ExportError::Io { message, .. } => {
            format!("File system error during save: {}", message)
        }
        ExportError::Json { message, .. } => {
            format!("Error generating manifest: {}", message)
        }
    })
}

#[tauri::command(async)]
fn compute_word_count_command(records: Vec<DocumentRecord>) -> Result<u64, String> {
    // NOTE: This command currently does not have access to the active CleaningConfig.
    // It defaults to PdfEmbeddedTextStrategy::PdfiumFlat as a fallback.
    // TODO: Pass the active CleaningConfig/extraction strategy from the frontend to this command later.
    let total_words: u64 = records
        .iter()
        .map(|record| {
            if record.document_type == DocumentType::Docx {
                if let Ok(bytes) = std::fs::read(&record.source_path) {
                    if let Ok(extracted) = corpusaid_core::docx::extract_docx(&bytes, &CleaningConfig::default()) {
                        return extracted.text.split_whitespace().count() as u64;
                    }
                }
            } else if record.document_type == DocumentType::Pdf {
                if let Ok(bytes) = std::fs::read(&record.source_path) {
                    if let Ok(extracted) = corpusaid_core::pdf::extract_pdf(
                        &bytes,
                        None,
                        corpusaid_core::clean::PdfEmbeddedTextStrategy::PdfiumFlat,
                        false,
                        false,
                        false,
                        false,
                        false,
                        false,
                    ) {
                        return extracted.text.split_whitespace().count() as u64;
                    }
                }
            } else {
                if let Ok(bytes) = std::fs::read(&record.source_path) {
                    let content = String::from_utf8_lossy(&bytes);
                    return content.split_whitespace().count() as u64;
                }
            }
            0
        })
        .sum();
    Ok(total_words)
}

#[tauri::command(async)]
fn scan_repeated_artifacts_command(
    records: Vec<DocumentRecord>,
    config: RepeatedArtifactScanConfig,
    cleaning_config: CleaningConfig,
    state: tauri::State<'_, ScanState>,
) -> Result<RepeatedArtifactScanReport, String> {
    // Reset cancellation flag for this scan
    state.cancel.store(false, Ordering::Relaxed);
    scan_repeated_artifacts_report_with_cancel(&records, &config, &cleaning_config, &state.cancel)
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn cancel_repeated_artifacts_command(
    state: tauri::State<'_, ScanState>,
) -> Result<(), String> {
    state.cancel.store(true, Ordering::Relaxed);
    Ok(())
}

/// Managed Tauri state for scan cancellation.
struct ScanState {
    cancel: CancellationFlag,
}

#[tauri::command(async)]
fn save_text_file_command(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(ScanState {
            cancel: Arc::new(AtomicBool::new(false)),
        })
        .invoke_handler(tauri::generate_handler![
            scan_directory_command,
            load_files_command,
            search_corpus_command,
            preview_files_command,
            preview_processed_files_command,
            export_corpus_command,
            compute_word_count_command,
            scan_repeated_artifacts_command,
            cancel_repeated_artifacts_command,
            save_text_file_command
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
