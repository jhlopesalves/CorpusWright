use corpusaid_core::clean::CleaningConfig;
use corpusaid_core::export::{export_corpus, ExportOptions, ExportReport};
use corpusaid_core::preview::{preview_files, preview_processed_files, CombinedPreview, PreviewOptions};
use corpusaid_core::scan::{scan_directory, DocumentRecord, ScanReport};

#[tauri::command]
fn scan_directory_command(path: String) -> Result<ScanReport, String> {
    scan_directory(&path).map_err(|e| format!("{:?}", e))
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
    export_corpus(&records, output_dir, &cleaning_config, &options).map_err(|e| format!("{:?}", e))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            scan_directory_command,
            preview_files_command,
            preview_processed_files_command,
            export_corpus_command
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
