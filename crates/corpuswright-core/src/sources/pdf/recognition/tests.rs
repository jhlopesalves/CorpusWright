use super::*;
use crate::support::cancellation::CancellationToken;
use corpuswright_test_support::{accent_ocr_pdf_bytes, born_digital_pdf_bytes};

fn digital() -> PageRecognition {
    let mut page = PageRecognition::new(2500, 0.0, 0.0);
    page.detail = Some(PageDetail {
        characters: 2500,
        letters: 2000,
        unmapped_share: 0.0,
        width: 595.0,
        height: 842.0,
        lines: 30,
        band_share: 0.01,
    });
    page
}

#[test]
fn distributed_sample_is_first_last_middle_left_quarter() {
    assert_eq!(sample_indices(0), Vec::<usize>::new());
    assert_eq!(sample_indices(1), [0]);
    assert_eq!(sample_indices(4), [0, 3, 1, 2]);
    assert_eq!(sample_indices(9), [0, 8, 4, 2]);
}

#[test]
fn kinds_distinguish_scan_layers_and_content_not_quality() {
    let scan = PageRecognition::new(0, 1.0, 0.0);
    let hidden = PageRecognition::new(800, 1.0, 1.0);
    let partial = PageRecognition::new(800, 0.12, 0.91);
    let visible = PageRecognition::new(2000, 0.9, 0.0);
    assert_eq!(visible.origin, PageOrigin::Digital);
    assert_eq!(partial.origin, PageOrigin::Scanned);
    assert_eq!(
        PdfRecognition::from_pages(vec![scan.clone()]).kind,
        PdfKind::ScanNone
    );
    assert_eq!(
        PdfRecognition::from_pages(vec![hidden.clone()]).kind,
        PdfKind::ScanText
    );
    assert_eq!(
        PdfRecognition::from_pages(vec![digital(), scan.clone(), digital(), scan.clone()]).kind,
        PdfKind::Mixed
    );
    let ordinary = PdfRecognition::from_pages(vec![digital(), scan.clone(), digital()]);
    assert_eq!(ordinary.kind, PdfKind::Digital1);
    assert_eq!(ordinary.odd_page, Some(1));
    assert_eq!(
        PdfRecognition::from_pages(vec![scan, digital(), digital()]).kind,
        PdfKind::Mixed
    );
    let mut two = digital();
    two.detail.as_mut().unwrap().band_share = 0.18;
    assert_eq!(
        PdfRecognition::from_pages(vec![two.clone()]).kind,
        PdfKind::Digital2
    );
    two.detail.as_mut().unwrap().unmapped_share = 0.10;
    assert_eq!(PdfRecognition::from_pages(vec![two]).kind, PdfKind::Damaged);
    assert_eq!(
        PdfRecognition::from_pages(vec![PageRecognition::new(0, 0.0, 0.0)]).kind,
        PdfKind::NotCertain
    );
    assert_eq!(PdfRecognition::from_pages(vec![]).kind, PdfKind::Unreadable);
    assert_eq!(
        PdfRecognition::from_pages(vec![PageRecognition::closed()]).kind,
        PdfKind::Unreadable
    );
}

#[test]
fn synthetic_pdf_recognition_and_digest_reuse() {
    if !crate::sources::pdf::ocr::pdfium_available() {
        eprintln!("skipping PDFium-dependent recognition test: library unavailable");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("invented.pdf");
    let lines =
        vec!["A synthetic line contains enough ordinary words for the rules to measure."; 40];
    std::fs::write(&file, born_digital_pdf_bytes(&lines).unwrap()).unwrap();
    let token = CancellationToken::new();
    let mut recognised = recognise_pdf(&file, None, &token, |_, _| {}).unwrap();
    assert_eq!(recognised.measured.kind, PdfKind::Digital1);
    recognised.moved_to = Some(PdfKind::NotCertain);
    assert_eq!(
        recognise_pdf(&file, Some(&recognised), &token, |_, _| panic!(
            "unchanged file measured again"
        ))
        .unwrap(),
        recognised
    );
    std::fs::write(&file, accent_ocr_pdf_bytes("pt").unwrap()).unwrap();
    let next = recognise_pdf(&file, Some(&recognised), &token, |_, _| {}).unwrap();
    assert_ne!(next.digest, recognised.digest);
    assert_eq!(next.measured.kind, PdfKind::ScanNone);
    assert_eq!(next.moved_to, Some(PdfKind::NotCertain));
    token.cancel();
    assert!(recognise_pdf(&file, Some(&next), &token, |_, _| {}).is_err());
}

#[test]
fn invented_pdf_pages_measure_all_kinds_and_password() {
    use corpuswright_test_support::{RecognitionFixturePage as P, recognition_pdf_bytes};
    use lopdf::{Document, EncryptionState, EncryptionVersion, Object, Permissions};
    if !crate::sources::pdf::ocr::pdfium_available() {
        eprintln!("skipping PDFium-dependent recognition test: library unavailable");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("invented.pdf");
    let token = CancellationToken::new();
    let measure = |bytes: Vec<u8>| {
        std::fs::write(&path, bytes).unwrap();
        recognise_pdf(&path, None, &token, |_, _| {})
            .unwrap()
            .measured
    };
    for (pages, kind) in [
        (vec![P::OneColumn], PdfKind::Digital1),
        (vec![P::TwoColumns], PdfKind::Digital2),
        (vec![P::Scan], PdfKind::ScanNone),
        (vec![P::ScanWithText], PdfKind::ScanText),
        (vec![P::Damaged], PdfKind::Damaged),
        (vec![P::Empty], PdfKind::NotCertain),
        (vec![P::OneColumn, P::Scan], PdfKind::Digital1),
        (
            vec![P::OneColumn, P::Scan, P::OneColumn, P::Scan],
            PdfKind::Mixed,
        ),
        (vec![P::Scan, P::OneColumn, P::OneColumn], PdfKind::Mixed),
        (vec![P::OneColumn, P::Scan, P::OneColumn], PdfKind::Digital1),
        (vec![], PdfKind::Unreadable),
    ] {
        let result = measure(recognition_pdf_bytes(&pages).unwrap());
        assert_eq!(result.kind, kind, "{result:?}");
    }
    let mut doc = Document::load_mem(&recognition_pdf_bytes(&[P::OneColumn]).unwrap()).unwrap();
    let page = *doc.get_pages().values().next().unwrap();
    doc.get_dictionary_mut(page).unwrap().set(
        "MediaBox",
        vec![0.into(), 0.into(), 20000.into(), 30000.into()],
    );
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let result = measure(bytes);
    assert_ne!(result.kind, PdfKind::Unreadable);
    assert_eq!(result.pages.len(), 1);
    let mut doc = Document::load_mem(&recognition_pdf_bytes(&[P::OneColumn]).unwrap()).unwrap();
    doc.trailer.set(
        "ID",
        vec![
            Object::string_literal("invented-document"),
            Object::string_literal("invented-document"),
        ],
    );
    let state = EncryptionState::try_from(EncryptionVersion::V2 {
        document: &doc,
        owner_password: "fixture-owner",
        user_password: "fixture-user",
        key_length: 128,
        permissions: Permissions::all(),
    })
    .unwrap();
    doc.encrypt(&state).unwrap();
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let result = measure(bytes);
    assert_eq!(result.kind, PdfKind::Unreadable);
    assert_eq!(result.reason, Some(RecognitionReason::Password));
}
