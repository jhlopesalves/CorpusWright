use corpusaid_core::clean::CleaningConfig;
use corpusaid_core::export::{export_corpus, ExportError, ExportOptions, ExportReport};
use corpusaid_core::preview::{preview_files, preview_processed_files, CombinedPreview, PreviewOptions};
use corpusaid_core::scan::{load_files, scan_directory, DocumentRecord, ScanReport};
use std::path::PathBuf;

#[tauri::command]
fn scan_directory_command(path: String) -> Result<ScanReport, String> {
    scan_directory(&path).map_err(|e| format!("{:?}", e))
}

#[tauri::command]
fn load_files_command(paths: Vec<String>) -> Result<ScanReport, String> {
    let path_bufs = paths.into_iter().map(PathBuf::from).collect();
    load_files(path_bufs).map_err(|e| format!("{:?}", e))
}

#[tauri::command]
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

#[tauri::command]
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

#[tauri::command]
fn export_corpus_command(
    records: Vec<DocumentRecord>,
    output_dir: String,
    cleaning_config: CleaningConfig,
) -> Result<ExportReport, String> {
    let options = ExportOptions {
        app_name: "CorpusAid 2 Spike".to_string(),
        app_version: None,
        overwrite: false,
    };
    export_corpus(&records, output_dir, &cleaning_config, &options).map_err(|e| match e {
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
fn compute_word_count_command(
    records: Vec<DocumentRecord>,
) -> Result<u64, String> {
    let mut total_words: u64 = 0;
    for record in records {
        if let Ok(content) = std::fs::read_to_string(&record.source_path) {
            total_words += content.split_whitespace().count() as u64;
        }
    }
    Ok(total_words)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            scan_directory_command,
            load_files_command,
            preview_files_command,
            preview_processed_files_command,
            export_corpus_command,
            compute_word_count_command
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
