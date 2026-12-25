#![cfg(feature = "native-extraction")]

use corpuswright_core::preparation::cleaning::PdfOcrQuality;
use corpuswright_core::sources::pdf::{ocr, tesseract::Tesseract};
use corpuswright_core::text::language::ProjectLanguage;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

#[test]
fn packaged_ocr_recognises_portuguese_and_french_accents() {
    // CI supplies the exact staged release executable; developers can run the
    // same test against a locally staged installation.
    let Some(binary) = std::env::var_os("CORPUSWRIGHT_OCR_TEST_BINARY") else {
        assert!(
            std::env::var_os("CI").is_none(),
            "CI must stage OCR for the accent test"
        );
        return;
    };
    let resources = PathBuf::from(
        std::env::var_os("CORPUSWRIGHT_OCR_DIR").expect("staged OCR resource directory"),
    );
    ocr::set_ocr_resource_dir(resources.clone()).expect("configure PDFium");
    let cases = [
        (
            ProjectLanguage::Pt,
            corpuswright_test_support::accent_ocr_pdf_bytes("pt").unwrap(),
            "A ação não é fácil. O português tem acentuação. A manhã começou com emoção. O coração está tranquilo.",
        ),
        (
            ProjectLanguage::Fr,
            corpuswright_test_support::accent_ocr_pdf_bytes("fr").unwrap(),
            "L'été à Paris est agréable. Le français a des accents. La forêt s'étend jusqu'à la rivière. Élise préfère écrire en français.",
        ),
    ];
    for (language, pdf, expected) in cases {
        let engine = Tesseract::new(
            &PathBuf::from(&binary),
            &resources.join("tessdata"),
            language,
        )
        .expect("load verified OCR");
        let page = engine
            .recognise_pdf_page(&pdf, 0, PdfOcrQuality::Balanced, &AtomicBool::new(false))
            .expect("recognise synthetic scanned page");
        assert_eq!(
            page.recognition
                .text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
            expected,
        );
        assert!(
            page.recognition
                .words
                .iter()
                .any(|word| word.text.contains('ç')),
            "accented words must retain their confidence records"
        );
        assert!(
            page.recognition
                .words
                .iter()
                .all(|word| word.confidence_millionths <= 100_000_000)
        );
        assert_eq!(page.recognition.identity, *engine.identity());
        // Legacy settings still deserialize, but cannot change a new raster
        // or its recognition, including word confidence.
        for legacy in [PdfOcrQuality::Fast, PdfOcrQuality::HighQuality] {
            let recognised = engine
                .recognise_pdf_page(&pdf, 0, legacy, &AtomicBool::new(false))
                .expect("recognise with legacy quality value");
            assert_eq!(recognised.recognition, page.recognition);
            assert_eq!(recognised.render_warning, page.render_warning);
        }
    }
}
