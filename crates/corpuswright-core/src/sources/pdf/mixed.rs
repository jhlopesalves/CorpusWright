//! The mixed method is determined only by physical page origin. Text quality
//! never decides whether an embedded page is replaced.

use super::{
    PDFIUM_LOCK, PdfPageExtractionMethod, PdfPageRangePage, extract_embedded_page_text, ocr,
    recognition::PageOrigin,
    tesseract::{OcrRecognition, Tesseract},
};
use crate::preparation::cleaning::{PdfEmbeddedTextStrategy, PdfOcrQuality};
use std::sync::atomic::{AtomicBool, Ordering};

pub struct OriginPageReading {
    pub page: PdfPageRangePage,
    pub ocr: Option<OcrRecognition>,
}

/// The caller supplies the measured page origins for these exact PDF bytes.
/// A single open PDFium document supplies stored text; OCR uses the original
/// Balanced path and the project's chosen language model.
pub fn read_pages_by_origin(
    bytes: &[u8],
    origins: &[PageOrigin],
    start: usize,
    count: usize,
    engine: &Tesseract,
    cancel: &AtomicBool,
    mut completed: impl FnMut(&PdfPageRangePage),
) -> anyhow::Result<Vec<OriginPageReading>> {
    let pdfium = ocr::init_pdfium()?;
    let document = {
        let _guard = PDFIUM_LOCK.lock().unwrap();
        pdfium.load_pdf_from_byte_slice(bytes, None)?
    };
    let outcome = (|| {
        let count_pages = {
            let _guard = PDFIUM_LOCK.lock().unwrap();
            document.pages().len() as usize
        };
        anyhow::ensure!(
            count_pages == origins.len(),
            "PDF page origins no longer match the file"
        );
        anyhow::ensure!(start <= count_pages, "Page range starts outside the PDF");
        let mut pages = Vec::new();
        for (index, &origin) in origins
            .iter()
            .enumerate()
            .take(start.saturating_add(count).min(count_pages))
            .skip(start)
        {
            anyhow::ensure!(!cancel.load(Ordering::Relaxed), "PDF extraction cancelled");
            let mut page = PdfPageRangePage {
                page_index: index,
                page_number: index + 1,
                text: String::new(),
                char_count: 0,
                method: match origin {
                    PageOrigin::Scanned => PdfPageExtractionMethod::Ocr,
                    PageOrigin::Closed => PdfPageExtractionMethod::Unavailable,
                    _ => PdfPageExtractionMethod::Embedded,
                },
                warnings: Vec::new(),
                render_clamped: false,
                error: None,
            };
            let mut ocr = None;
            match origin {
                PageOrigin::Scanned => {
                    match engine.recognise_pdf_page(bytes, index, PdfOcrQuality::Balanced, cancel) {
                        Ok(reading) => {
                            page.text = reading.recognition.text.trim().to_owned();
                            page.render_clamped = reading.render_warning.is_some();
                            page.warnings.extend(reading.render_warning);
                            if page.text.is_empty() {
                                page.warnings
                                    .push(format!("OCR produced no text for page {}.", index + 1));
                            }
                            ocr = Some(reading.recognition);
                        }
                        Err(error) => page.error = Some(error.to_string()),
                    }
                }
                PageOrigin::Digital | PageOrigin::Empty => {
                    let _guard = PDFIUM_LOCK.lock().unwrap();
                    match document.pages().get(index.try_into()?) {
                        Ok(pdf_page) => match extract_embedded_page_text(
                            &pdf_page,
                            PdfEmbeddedTextStrategy::PdfiumFlat,
                        ) {
                            Ok((text, warnings)) => {
                                page.text = text;
                                page.warnings = warnings;
                            }
                            Err(error) => page.error = Some(error),
                        },
                        Err(error) => page.error = Some(error.to_string()),
                    }
                }
                PageOrigin::Closed => page.error = Some("Page could not be opened.".to_owned()),
            }
            anyhow::ensure!(!cancel.load(Ordering::Relaxed), "PDF extraction cancelled");
            page.char_count = page.text.chars().count();
            completed(&page);
            pages.push(OriginPageReading { page, ocr });
        }
        Ok(pages)
    })();
    {
        let _guard = PDFIUM_LOCK.lock().unwrap();
        drop(document);
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sources::pdf::recognition::recognise_pdf;
    use crate::{CancellationToken, ProjectLanguage};
    use corpuswright_test_support::{RecognitionFixturePage as P, recognition_pdf_bytes};

    #[test]
    fn mixed_keeps_stored_digital_text_and_ignores_hidden_scan_text() {
        let Some(binary) = std::env::var_os("CORPUSWRIGHT_OCR_TEST_BINARY") else {
            assert!(std::env::var_os("CI").is_none(), "CI must stage OCR");
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mixed.pdf");
        let bytes =
            recognition_pdf_bytes(&[P::OneColumn, P::ScanWithText, P::OneColumn, P::Scan]).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let root = std::path::PathBuf::from(std::env::var_os("CORPUSWRIGHT_OCR_DIR").unwrap());
        ocr::set_ocr_resource_dir(root.clone()).unwrap();
        let engine = Tesseract::new(
            std::path::Path::new(&binary),
            &root.join("tessdata"),
            ProjectLanguage::En,
        )
        .unwrap();
        let token = CancellationToken::new();
        let measurement = recognise_pdf(&path, None, &token, |_, _| {}).unwrap();
        let origins = measurement
            .measured
            .pages
            .iter()
            .map(|p| p.origin)
            .collect::<Vec<_>>();
        let pages = read_pages_by_origin(&bytes, &origins, 0, 4, &engine, &token, |_| {}).unwrap();
        assert_eq!(
            pages.iter().map(|p| &p.page.method).collect::<Vec<_>>(),
            vec![
                &PdfPageExtractionMethod::Embedded,
                &PdfPageExtractionMethod::Ocr,
                &PdfPageExtractionMethod::Embedded,
                &PdfPageExtractionMethod::Ocr
            ]
        );
        assert!(pages[0].page.text.contains("invented line"));
        assert!(pages[1].page.text.trim().is_empty());
        assert!(pages[2].page.text.contains("invented line"));
        assert!(pages[3].page.text.trim().is_empty());
        assert!(pages[1].ocr.is_some());
        assert!(pages[0].ocr.is_none());
    }
}
