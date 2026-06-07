use corpusaid_core::{
    clean_text, export_corpus, preview_processed_files, scan_directory, CleaningConfig,
    ExportOptions, PreviewOptions,
};
use std::fs;
use std::path::Path;
use tempfile::TempDir;

#[test]
fn test_end_to_end_corpus_pipeline() {
    // 1. Setup paths
    let manifest_dir = env!("CARGO_MANIFEST_DIR");
    let fixtures_dir = Path::new(manifest_dir).join("tests").join("fixtures");

    // 2. Scan the directory
    let scan_report = scan_directory(&fixtures_dir).expect("Failed to scan directory");

    assert_eq!(scan_report.summary.files_supported, 21);
    assert_eq!(scan_report.files.len(), 21);

    // 3. Setup aggressive cleaning config for the dirty text
    let mut config = CleaningConfig::default();
    config.lowercase = true;
    config.remove_standalone_page_numbers = true;
    config.remove_page_indicators = true;
    config.collapse_blank_lines = true;
    config.normalize_irregular_line_breaks = true;

    // 4. Preview files
    let preview_options = PreviewOptions {
        max_files: Some(30),
        max_chars_per_file: 1000,
        include_paths: true,
    };
    let preview_result = preview_processed_files(&scan_report.files, &preview_options, &config)
        .expect("Failed to preview files");

    assert_eq!(preview_result.files.len(), 21);
    assert!(preview_result
        .files
        .iter()
        .any(|p| p.relative_path.to_string_lossy().contains("clean.txt")));
    assert!(preview_result
        .files
        .iter()
        .any(|p| p.relative_path.to_string_lossy().contains("dirty.txt")));

    // Ensure the dirty preview shows the text has been cleaned (e.g. no PAGE artifacts)
    for file in &preview_result.files {
        if file.relative_path.to_string_lossy().contains("dirty.txt") {
            let processed_lower = file.text.to_lowercase();
            assert!(
                !processed_lower.contains("page "),
                "Preview should not contain page indicators"
            );
        }
    }

    // 5. Export Corpus
    let temp_dir = TempDir::new().expect("Failed to create temp dir");
    let export_options = ExportOptions { 
        app_name: String::from("TestApp"),
        app_version: Some(String::from("1.0.0")),
        overwrite: true,
    };

    let export_report = export_corpus(
        &scan_report.files,
        temp_dir.path(),
        &config,
        &export_options,
        None,
    )
    .expect("Failed to export corpus");

    assert_eq!(export_report.files_exported, 21);

    // 6. Verify exported structure and content
    let texts_dir = temp_dir.path().join("texts");
    assert!(texts_dir.exists());
    
    // We don't know the exact filenames because export_corpus prepends indexing, e.g. "0001_clean_hash.txt"
    // So we just check there are 2 files in texts_dir
    let exported_files_count = fs::read_dir(&texts_dir).unwrap().count();
    assert_eq!(exported_files_count, 21);
    
    assert!(temp_dir.path().join("manifest.json").exists());
    assert!(temp_dir.path().join("config.json").exists());
    assert!(temp_dir.path().join("warnings.json").exists());
    assert!(temp_dir.path().join("README.txt").exists());
}

#[test]
fn test_clean_text_direct_api() {
    let mut config = CleaningConfig::default();
    config.lowercase = true;
    
    let original = "HELLO WORLD\nThis is normal.\n";
    let cleaned = clean_text(original, &config);
    
    assert_eq!(cleaned, "hello world\nthis is normal.\n");
}
