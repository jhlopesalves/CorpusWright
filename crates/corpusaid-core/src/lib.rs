//! Rust core for the CorpusAid 2 desktop spike.
//!
//! This crate is intentionally UI-agnostic and Tauri-ready. It currently scans
//! only `.txt`, `.html`, `.htm`, and `.docx` files. HTML preview/export reads the file as
//! raw text for now; there is no PDF, OCR, Tika, GUI, or NLP support in
//! this crate.
//!
//! Scanning records metadata without reading full file contents. Preview reads
//! bounded text for selected files. Export writes processed UTF-8 `.txt` files
//! plus `manifest.json`, `config.json`, `warnings.json`, and `README.txt`.

pub mod clean;
pub mod docx;
pub mod export;
pub mod html;
pub mod manifest;
pub mod pdf;
pub mod pdf_ocr;
pub mod pdf_quality;
pub mod preview;
pub mod repeated_artifacts;
pub mod scan;
pub mod search;
pub mod word_count;

pub use clean::{CleaningConfig, ReplacementRule, clean_text};
pub use export::{
    ExportError, ExportOptions, ExportReport, ExportWarning, ExportWarningKind, ExportedFileRecord,
    export_corpus,
};
pub use manifest::{ExportManifest, ManifestFileRecord};
pub use preview::{
    CombinedPreview, FilePreview, PreviewError, PreviewOptions, PreviewWarning, PreviewWarningKind,
    preview_file, preview_files, preview_processed_files,
};
pub use repeated_artifacts::{
    ArtifactRiskLabel, CancellationFlag, CandidateContentClass, PositionSummary,
    RepeatedArtifactCandidate, RepeatedArtifactExample, RepeatedArtifactKind,
    RepeatedArtifactScanConfig, classify_content, no_cancellation, scan_repeated_artifacts,
    scan_repeated_artifacts_with_cancel,
};
pub use scan::{
    CorpusSummary, DocumentRecord, DocumentType, DocumentTypeCounts, ScanError, ScanReport,
    scan_directory,
};
