//! Compatibility contract for the existing PDF intake dialogue. Classification itself is owned
//! by the page-origin rules; the legacy quality labels are only projections for old callers.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PdfAuditQuality {
    Good,
    Suspicious,
    Poor,
    Empty,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PdfAuditSuggestedProfile {
    Standard,
    LayoutHeavy,
    OcrRescue,
    ForceOcr,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[ts(export)]
pub struct PdfAuditResult {
    pub path: String,
    pub file_name: String,
    pub page_count: Option<usize>,
    pub sampled_page_count: usize,
    pub embedded_text_detected: bool,
    pub embedded_text_chars: usize,
    pub quality: PdfAuditQuality,
    pub pdfium_available: bool,
    pub ocr_model_resources_available: bool,
    pub ocr_full_usability_checked: bool,
    pub degraded_fallback_used: bool,
    pub suggested_profile: PdfAuditSuggestedProfile,
    pub warnings: Vec<String>,
}

#[cfg(feature = "native-extraction")]
fn profile_for_kind(
    kind: super::recognition::PdfKind,
    embedded_text_detected: bool,
) -> (PdfAuditQuality, PdfAuditSuggestedProfile) {
    use super::recognition::PdfKind;
    match kind {
        PdfKind::Digital1 | PdfKind::Digital2 | PdfKind::ScanText => {
            (PdfAuditQuality::Good, PdfAuditSuggestedProfile::Standard)
        }
        PdfKind::ScanNone => (PdfAuditQuality::Empty, PdfAuditSuggestedProfile::ForceOcr),
        PdfKind::Damaged => (PdfAuditQuality::Poor, PdfAuditSuggestedProfile::ForceOcr),
        PdfKind::Mixed => (
            PdfAuditQuality::Suspicious,
            PdfAuditSuggestedProfile::ForceOcr,
        ),
        PdfKind::NotCertain if !embedded_text_detected => {
            (PdfAuditQuality::Empty, PdfAuditSuggestedProfile::ForceOcr)
        }
        PdfKind::NotCertain | PdfKind::Unreadable => {
            (PdfAuditQuality::Unknown, PdfAuditSuggestedProfile::Standard)
        }
    }
}

#[cfg(feature = "native-extraction")]
pub fn audit_pdf_files(paths: Vec<PathBuf>) -> Vec<PdfAuditResult> {
    use super::recognition::{PdfKind, RecognitionReason, recognise_pdf};
    use crate::support::cancellation::CancellationToken;

    let cancellation = CancellationToken::new();
    let resources = super::ocr::ocr_model_resources_available();
    paths.iter().map(|path| {
        let recognised = recognise_pdf(path, None, &cancellation, |_, _| {}).expect("local audit is not cancelled").measured;
        let embedded_text_chars = recognised.pages.iter().map(|p| p.characters).sum();
        let embedded_text_detected = embedded_text_chars > 0;
        let (quality, suggested_profile) = profile_for_kind(recognised.kind, embedded_text_detected);
        let mut warnings = Vec::new();
        if recognised.kind == PdfKind::Unreadable {
            let warning = match recognised.reason {
                Some(RecognitionReason::Password) => "Protected by a password",
                Some(RecognitionReason::CannotRead) => "Could not read PDF for audit",
                Some(RecognitionReason::MissingPdfium) => "Could not parse PDF for audit: PDFium is unavailable",
                _ => "Could not parse PDF for audit",
            };
            warnings.push(warning.to_owned());
        } else if !resources {
            warnings.push("OCR model files are unavailable; OCR profiles may not run until the OCR resources are installed.".to_owned());
        }
        PdfAuditResult {
            path: path.display().to_string(),
            file_name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(),
            page_count: (!recognised.pages.is_empty()).then_some(recognised.pages.len()),
            sampled_page_count: recognised.pages.iter().filter(|p|p.detail.is_some()).count(),
            embedded_text_detected,
            embedded_text_chars,
            quality,
            pdfium_available: recognised.reason != Some(RecognitionReason::MissingPdfium),
            ocr_model_resources_available: resources,
            ocr_full_usability_checked: false,
            degraded_fallback_used: false,
            suggested_profile,
            warnings,
        }
    }).collect()
}

#[cfg(not(feature = "native-extraction"))]
fn failed_result(
    path: String,
    file_name: String,
    pdfium_available: bool,
    ocr_model_resources_available: bool,
    warning: String,
) -> PdfAuditResult {
    PdfAuditResult {
        path,
        file_name,
        page_count: None,
        sampled_page_count: 0,
        embedded_text_detected: false,
        embedded_text_chars: 0,
        quality: PdfAuditQuality::Unknown,
        pdfium_available,
        ocr_model_resources_available,
        ocr_full_usability_checked: false,
        degraded_fallback_used: false,
        suggested_profile: PdfAuditSuggestedProfile::Standard,
        warnings: vec![warning],
    }
}

#[cfg(not(feature = "native-extraction"))]
pub fn audit_pdf_files(paths: Vec<PathBuf>) -> Vec<PdfAuditResult> {
    paths
        .into_iter()
        .map(|path| {
            let file_name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            failed_result(
                path.to_string_lossy().into_owned(),
                file_name,
                false,
                false,
                "PDF audit is unavailable in this build.".into(),
            )
        })
        .collect()
}

#[cfg(all(test, feature = "native-extraction"))]
mod tests {
    use super::*;
    use corpuswright_test_support::born_digital_pdf_bytes;

    #[test]
    fn suggested_profile_uses_page_origin_evidence() {
        use super::super::recognition::PdfKind::*;
        use PdfAuditQuality::*;
        use PdfAuditSuggestedProfile::{ForceOcr, Standard};
        for (kind, embedded, expected_quality, expected_profile) in [
            (Digital1, true, Good, Standard),
            (Digital2, true, Good, Standard),
            (ScanText, true, Good, Standard),
            (ScanNone, false, Empty, ForceOcr),
            (Damaged, true, Poor, ForceOcr),
            (Mixed, true, Suspicious, ForceOcr),
            (NotCertain, false, Empty, ForceOcr),
            (NotCertain, true, Unknown, Standard),
            (Unreadable, false, Unknown, Standard),
        ] {
            assert_eq!(
                profile_for_kind(kind, embedded),
                (expected_quality, expected_profile)
            );
        }
    }

    #[test]
    fn invalid_pdf_returns_unknown_without_ocr_advice() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("invalid.pdf");
        std::fs::write(&path, b"This is not a PDF.").unwrap();
        let results = audit_pdf_files(vec![path]);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].quality, PdfAuditQuality::Unknown);
        assert_eq!(results[0].page_count, None);
        assert_eq!(
            results[0].suggested_profile,
            PdfAuditSuggestedProfile::Standard
        );
        assert!(
            results[0]
                .warnings
                .iter()
                .any(|w| w.contains("Could not parse PDF for audit"))
        );
    }

    #[test]
    fn born_digital_pdf_reports_embedded_text_when_pdfium_available() {
        if !crate::sources::pdf::ocr::pdfium_available() {
            eprintln!("skipping PDFium-dependent audit test: library unavailable");
            return;
        }
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("digital.pdf");
        std::fs::write(
            &path,
            born_digital_pdf_bytes(&[
                "This synthetic PDF contains ordinary embedded text for audit.",
                "The diagnostic should see this as selectable text.",
            ])
            .unwrap(),
        )
        .unwrap();
        let results = audit_pdf_files(vec![path]);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].page_count, Some(1));
        assert!(results[0].embedded_text_detected);
        assert!(!results[0].degraded_fallback_used);
        assert_ne!(results[0].quality, PdfAuditQuality::Empty);
    }
}
