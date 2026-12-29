//! PDF origins and file kinds from page geometry and character measurements.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub const RECOGNITION_RULE_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PdfKind {
    Digital1,
    Digital2,
    ScanNone,
    ScanText,
    Mixed,
    Damaged,
    NotCertain,
    Unreadable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PageOrigin {
    Scanned,
    Digital,
    Empty,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum RecognitionReason {
    Password,
    CannotRead,
    CannotOpen,
    NoPages,
    NoContent,
    TooFewLetters,
    UnmappedCharacters,
    InsufficientLines,
    AmbiguousColumns,
    WidePages,
    MissingPdfium,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PageRecognition {
    pub characters: usize,
    pub image_cover: f64,
    pub hidden_text: f64,
    pub origin: PageOrigin,
    pub detail: Option<PageDetail>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PageDetail {
    pub characters: usize,
    pub letters: usize,
    pub unmapped_share: f64,
    pub width: f64,
    pub height: f64,
    pub lines: usize,
    pub band_share: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PdfRecognition {
    pub kind: PdfKind,
    pub reason: Option<RecognitionReason>,
    pub pages: Vec<PageRecognition>,
    pub scanned_pages: usize,
    pub digital_pages: usize,
    pub scanned_with_text: usize,
    pub sampled_letters: usize,
    pub unmapped_share: f64,
    pub column_pages: usize,
    pub pages_with_lines: usize,
    pub odd_page: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileRecognition {
    pub rule_version: u32,
    pub digest: String,
    pub measured: PdfRecognition,
    pub moved_to: Option<PdfKind>,
}

#[cfg(feature = "native-extraction")]
mod native;
#[cfg(feature = "native-extraction")]
pub use native::{recognise_pdf, recognise_pdf_bytes};

#[cfg(feature = "native-extraction")]
impl PageRecognition {
    fn new(characters: usize, image_cover: f64, hidden_text: f64) -> Self {
        Self {
            characters,
            image_cover,
            hidden_text,
            origin: origin(characters, image_cover, hidden_text),
            detail: None,
        }
    }

    fn closed() -> Self {
        Self {
            origin: PageOrigin::Closed,
            ..Self::new(0, 0.0, 0.0)
        }
    }
}

#[cfg(feature = "native-extraction")]
fn origin(characters: usize, cover: f64, hidden: f64) -> PageOrigin {
    if cover >= 0.70 {
        return if (characters as f64) * (1.0 - hidden) < 150.0 {
            PageOrigin::Scanned
        } else {
            PageOrigin::Digital
        };
    }
    if cover >= 0.10 && hidden >= 0.90 && characters >= 50 {
        PageOrigin::Scanned
    } else if characters >= 50 {
        PageOrigin::Digital
    } else {
        PageOrigin::Empty
    }
}

#[cfg(feature = "native-extraction")]
fn sample_indices(count: usize) -> Vec<usize> {
    if count == 0 {
        return Vec::new();
    }
    let mut order = vec![0];
    if count > 1 {
        order.push(count - 1);
    }
    while order.len() < count.min(4) {
        let mut sorted = order.clone();
        sorted.sort_unstable();
        let (a, b) = sorted
            .windows(2)
            .map(|w| (w[0], w[1]))
            .max_by_key(|&(a, b)| (b - a, std::cmp::Reverse(a)))
            .unwrap();
        order.push(a + (b - a) / 2);
    }
    order
}

#[cfg(feature = "native-extraction")]
impl PdfRecognition {
    fn empty(reason: RecognitionReason) -> Self {
        Self {
            kind: PdfKind::Unreadable,
            reason: Some(reason),
            pages: Vec::new(),
            scanned_pages: 0,
            digital_pages: 0,
            scanned_with_text: 0,
            sampled_letters: 0,
            unmapped_share: 0.0,
            column_pages: 0,
            pages_with_lines: 0,
            odd_page: None,
        }
    }

    fn from_pages(pages: Vec<PageRecognition>) -> Self {
        if pages.is_empty() {
            return Self::empty(RecognitionReason::NoPages);
        }
        let scans: Vec<_> = pages
            .iter()
            .enumerate()
            .filter(|(_, p)| p.origin == PageOrigin::Scanned)
            .map(|(i, _)| i)
            .collect();
        let digital: Vec<_> = pages
            .iter()
            .enumerate()
            .filter(|(_, p)| p.origin == PageOrigin::Digital)
            .map(|(i, _)| i)
            .collect();
        let details: Vec<_> = pages
            .iter()
            .filter_map(|p| p.detail.as_ref())
            .filter(|p| p.characters >= 50)
            .collect();
        let characters: usize = details.iter().map(|p| p.characters).sum();
        let letters = details.iter().map(|p| p.letters).sum();
        let unmapped_share = if characters == 0 {
            0.0
        } else {
            details
                .iter()
                .map(|p| p.unmapped_share * p.characters as f64)
                .sum::<f64>()
                / characters as f64
        };
        let pages_with_lines = details.iter().filter(|p| p.lines >= 8).count();
        let column_pages = details
            .iter()
            .filter(|p| p.lines >= 8 && p.band_share >= 0.18)
            .count();
        let median_characters = median(details.iter().map(|p| p.characters as f64).collect());
        let wide = details.iter().filter(|p| p.width > p.height).count();
        let detail_count = details.len();
        let mut result = Self {
            kind: PdfKind::NotCertain,
            reason: None,
            scanned_pages: scans.len(),
            digital_pages: digital.len(),
            scanned_with_text: scans
                .iter()
                .filter(|&&i| pages[i].characters as f64 * pages[i].hidden_text >= 50.0)
                .count(),
            sampled_letters: letters,
            unmapped_share,
            column_pages,
            pages_with_lines,
            odd_page: None,
            pages,
        };
        if scans.is_empty() && digital.is_empty() {
            if result.pages.iter().all(|p| p.origin == PageOrigin::Closed) {
                result.kind = PdfKind::Unreadable;
                result.reason = Some(RecognitionReason::CannotOpen);
            } else {
                result.reason = Some(RecognitionReason::NoContent);
            }
            return result;
        }
        if !scans.is_empty() && !digital.is_empty() {
            let fewer = if scans.len() <= digital.len() {
                &scans
            } else {
                &digital
            };
            if fewer.len() > 1 || fewer == &[0] {
                result.kind = PdfKind::Mixed;
                return result;
            }
            result.odd_page = Some(fewer[0]);
        }
        if scans.len() > digital.len() {
            result.kind = if result.scanned_with_text * 2 >= scans.len() {
                PdfKind::ScanText
            } else {
                PdfKind::ScanNone
            };
        } else if detail_count == 0 {
            result.reason = Some(RecognitionReason::NoContent);
        } else if unmapped_share >= 0.10 {
            result.kind = PdfKind::Damaged;
            result.reason = Some(RecognitionReason::UnmappedCharacters);
        } else if wide * 2 > detail_count && median_characters < 2000.0 {
            result.reason = Some(RecognitionReason::WidePages);
        } else if letters < 1500 {
            result.reason = Some(RecognitionReason::TooFewLetters);
        } else if pages_with_lines == 0 {
            result.reason = Some(RecognitionReason::InsufficientLines);
        } else {
            let two = column_pages as f64 / pages_with_lines as f64;
            if two >= 0.50 {
                result.kind = PdfKind::Digital2;
            } else if two <= 0.35 {
                result.kind = PdfKind::Digital1;
            } else {
                result.reason = Some(RecognitionReason::AmbiguousColumns);
            }
        }
        result
    }
}

#[cfg(feature = "native-extraction")]
fn median(mut values: Vec<f64>) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(f64::total_cmp);
    let mid = values.len() / 2;
    if values.len().is_multiple_of(2) {
        (values[mid - 1] + values[mid]) / 2.0
    } else {
        values[mid]
    }
}

#[cfg(all(test, feature = "native-extraction"))]
mod tests;
