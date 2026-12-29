use super::*;
use crate::sources::pdf::{PDFIUM_LOCK, ocr::init_pdfium};
use crate::support::cancellation::{CancellationToken, Cancelled};
use pdfium_render::prelude::*;
use regex::Regex;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;
use unicode_properties::{GeneralCategory, UnicodeGeneralCategory};

const GRID: usize = 60;
const CELLS: usize = 400;
const GAP: usize = 4;
const SIDE: usize = 60;
type Bounds = [f64; 4];

/// Read a file's bytes once, retaining its digest with the measured answer.
/// An unchanged digest and rule version reuse the previous answer, including a manual move.
pub fn recognise_pdf(
    path: &Path,
    previous: Option<&FileRecognition>,
    cancel: &CancellationToken,
    progress: impl FnMut(usize, usize),
) -> Result<FileRecognition, Cancelled> {
    cancel.check()?;
    match std::fs::read(path) {
        Ok(bytes) => recognise_pdf_bytes(&bytes, previous, cancel, progress),
        Err(_) => Ok(FileRecognition {
            rule_version: RECOGNITION_RULE_VERSION,
            digest: String::new(),
            measured: PdfRecognition::empty(RecognitionReason::CannotRead),
            moved_to: previous.and_then(|old| old.moved_to),
        }),
    }
}

/// Use the same digest and input bytes for recognition and extraction.
pub fn recognise_pdf_bytes(
    bytes: &[u8],
    previous: Option<&FileRecognition>,
    cancel: &CancellationToken,
    mut progress: impl FnMut(usize, usize),
) -> Result<FileRecognition, Cancelled> {
    cancel.check()?;
    let digest = format!("{:x}", Sha256::digest(bytes));
    if let Some(old) = previous
        && old.rule_version == RECOGNITION_RULE_VERSION
        && old.digest == digest
        && old.measured.reason != Some(RecognitionReason::MissingPdfium)
    {
        return Ok(old.clone());
    }
    let measured = measure_pdf(bytes, cancel, &mut progress)?;
    Ok(FileRecognition {
        rule_version: RECOGNITION_RULE_VERSION,
        digest,
        measured,
        moved_to: previous.and_then(|old| old.moved_to),
    })
}

fn measure_pdf(
    bytes: &[u8],
    cancel: &CancellationToken,
    progress: &mut impl FnMut(usize, usize),
) -> Result<PdfRecognition, Cancelled> {
    let Ok(pdfium) = init_pdfium() else {
        return Ok(PdfRecognition::empty(RecognitionReason::MissingPdfium));
    };
    // All PDFium calls including closing the document occur under the existing rendering lock.
    // Release it between pages to allow other tasks to use the renderer.
    let document = {
        let _guard = PDFIUM_LOCK.lock().unwrap();
        match pdfium.load_pdf_from_byte_slice(bytes, None) {
            Ok(document) => document,
            Err(PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError)) => {
                return Ok(PdfRecognition::empty(RecognitionReason::Password));
            }
            Err(_) => return Ok(PdfRecognition::empty(RecognitionReason::CannotOpen)),
        }
    };
    let count = {
        let _guard = PDFIUM_LOCK.lock().unwrap();
        document.pages().len() as usize
    };
    let samples = sample_indices(count);
    let mut work = || -> Result<Vec<PageRecognition>, Cancelled> {
        let mut pages = Vec::with_capacity(count);
        for index in 0..count {
            cancel.check()?;
            let measured = {
                let _guard = PDFIUM_LOCK.lock().unwrap();
                if let Ok(page) = document.pages().get(index as i32) {
                    let crop = crop(&page);
                    let (cover, hidden) = drawing(&page, crop);
                    if let Ok(text) = page.text() {
                        let chars = text.chars();
                        let n = chars.iter().filter(|ch| ch.unicode_value() > 32).count();
                        let mut result = PageRecognition::new(n, rounded(cover), rounded(hidden));
                        if samples.contains(&index) && result.origin == PageOrigin::Digital {
                            result.detail = Some(detail(&page, &text, crop));
                        }
                        result
                    } else {
                        PageRecognition::new(0, rounded(cover), rounded(hidden))
                    }
                } else {
                    PageRecognition::closed()
                }
            };
            pages.push(measured);
            progress(index + 1, count);
        }
        cancel.check()?;
        Ok(pages)
    };
    let outcome = work();
    {
        let _guard = PDFIUM_LOCK.lock().unwrap();
        drop(document);
    }
    Ok(PdfRecognition::from_pages(outcome?))
}

fn rounded(value: f64) -> f64 {
    (value * 1000.0).round_ties_even() / 1000.0
}

fn rect(rect: PdfRect) -> Bounds {
    [
        rect.left().value.into(),
        rect.bottom().value.into(),
        rect.right().value.into(),
        rect.top().value.into(),
    ]
}

fn crop(page: &PdfPage<'_>) -> Bounds {
    if let Ok(boundary) = page.boundaries().bounding() {
        let b = rect(boundary.bounds);
        if b[2] > b[0] && b[3] > b[1] {
            return b;
        }
    }
    [
        0.0,
        0.0,
        f64::from(page.width().value).max(1.0),
        f64::from(page.height().value).max(1.0),
    ]
}

fn normalise(b: Bounds, crop: Bounds) -> Bounds {
    let width = crop[2] - crop[0];
    let height = crop[3] - crop[1];
    [
        (b[0] - crop[0]) / width,
        (b[1] - crop[1]) / height,
        (b[2] - crop[0]) / width,
        (b[3] - crop[1]) / height,
    ]
}

fn transform(bounds: Bounds, matrices: &[PdfMatrix]) -> Bounds {
    let [l, b, r, t] = bounds;
    let mut points = [(l, b), (r, b), (l, t), (r, t)];
    for m in matrices.iter().rev() {
        for (x, y) in &mut points {
            (*x, *y) = (
                f64::from(m.a()) * *x + f64::from(m.c()) * *y + f64::from(m.e()),
                f64::from(m.b()) * *x + f64::from(m.d()) * *y + f64::from(m.f()),
            );
        }
    }
    [
        points.iter().map(|p| p.0).fold(f64::INFINITY, f64::min),
        points.iter().map(|p| p.1).fold(f64::INFINITY, f64::min),
        points.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max),
        points.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max),
    ]
}

struct Drawing {
    covered: [[bool; GRID]; GRID],
    text: Vec<(f64, bool)>,
    crop: Bounds,
}

impl Drawing {
    fn object(&mut self, object: &PdfPageObject<'_>, matrices: &mut Vec<PdfMatrix>) {
        if matrices.len() < 4
            && let Some(form) = object.as_x_object_form_object()
            && let Ok(matrix) = form.matrix()
        {
            matrices.push(matrix);
            for inner in form.iter() {
                self.object(&inner, matrices);
            }
            matrices.pop();
            return;
        }
        let image = object.as_image_object().is_some();
        let text = object.as_text_object();
        if !image && text.is_none() {
            return;
        }
        let Ok(bounds) = object.bounds() else { return };
        let [l, b, r, t] = normalise(transform(rect(bounds.to_rect()), matrices), self.crop);
        if image {
            let [l, b, r, t] = [l, b, r, t].map(|v| v.clamp(0.0, 1.0));
            let grid = |v: f64| (v * GRID as f64).round_ties_even() as usize;
            for row in &mut self.covered[grid(b)..grid(t)] {
                row[grid(l)..grid(r)].fill(true);
            }
            if (r - l) * (t - b) > 0.90 {
                for (_, hidden) in &mut self.text {
                    *hidden = true;
                }
            }
        } else if let Some(text) = text {
            let size = ((r - l) * (self.crop[2] - self.crop[0])).max(0.0)
                * ((t - b) * (self.crop[3] - self.crop[1])).max(0.0);
            self.text.push((
                size.max(1e-6),
                text.render_mode() == PdfPageTextRenderMode::Invisible,
            ));
        }
    }
}

fn drawing(page: &PdfPage<'_>, crop: Bounds) -> (f64, f64) {
    let mut drawing = Drawing {
        covered: [[false; GRID]; GRID],
        text: Vec::new(),
        crop,
    };
    let mut matrices = Vec::new();
    for object in page.objects().iter() {
        drawing.object(&object, &mut matrices);
    }
    let image_cover =
        drawing.covered.iter().flatten().filter(|&&v| v).count() as f64 / (GRID * GRID) as f64;
    let total: f64 = drawing.text.iter().map(|&(size, _)| size).sum();
    let hidden: f64 = drawing
        .text
        .iter()
        .filter(|&&(_, hidden)| hidden)
        .map(|&(size, _)| size)
        .sum();
    (image_cover, if total > 0.0 { hidden / total } else { 0.0 })
}

static JOIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[-\u{ad}\x02\u{fffe}]\s*\n\s*|[\x02\u{ad}\u{fffe}]\s*").unwrap());
static ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\S*(?:https?:|www\.|@|\.(?:com|org|net|br|pt|fr|edu)\b|/)\S*").unwrap()
});
static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\W\d_]+").unwrap());

fn letter_count(text: &str) -> usize {
    let normalised: String = text.nfc().filter(|&ch| ch != '\r').collect();
    let joined = JOIN.replace_all(&normalised, "");
    let cleaned = ADDRESS.replace_all(&joined, " ");
    WORD.find_iter(&cleaned)
        .take(20_000)
        .map(|word| word.as_str().to_lowercase().chars().count())
        .sum()
}

fn detail(page: &PdfPage<'_>, text: &PdfPageText<'_>, crop: Bounds) -> PageDetail {
    let turn = match page.rotation().unwrap_or(PdfPageRenderRotation::None) {
        PdfPageRenderRotation::None => 0,
        PdfPageRenderRotation::Degrees90 => 1,
        PdfPageRenderRotation::Degrees180 => 2,
        PdfPageRenderRotation::Degrees270 => 3,
    };
    let mut copied = String::new();
    let mut boxes = Vec::new();
    let mut unmapped = 0;
    let mut characters = 0;
    for ch in text.chars().iter() {
        let value = ch
            .unicode_char()
            .filter(|&c| c != '\0')
            .unwrap_or('\u{fffd}');
        copied.push(value);
        if ch.is_generated().unwrap_or(false) || value.is_whitespace() {
            continue;
        }
        characters += 1;
        if value == '\u{fffd}'
            || matches!(
                value.general_category(),
                GeneralCategory::PrivateUse
                    | GeneralCategory::Unassigned
                    | GeneralCategory::Control
            ) && value != '\x02'
                && value != '\u{ad}'
        {
            unmapped += 1;
        }
        if let Ok(bounds) = ch.tight_bounds() {
            let mut b = normalise(rect(bounds), crop);
            for _ in 0..turn {
                b = [b[1], 1.0 - b[2], b[3], 1.0 - b[0]];
            }
            if b[0] >= 0.0 && b[2] <= 1.0 && b[1] >= 0.0 && b[3] <= 1.0 && b[2] > b[0] {
                boxes.push(b);
            }
        }
    }
    let (lines, band_share) = bands(&boxes);
    PageDetail {
        characters,
        letters: letter_count(&copied),
        unmapped_share: if characters == 0 {
            0.0
        } else {
            unmapped as f64 / characters as f64
        },
        width: f64::from(page.width().value),
        height: f64::from(page.height().value),
        lines,
        band_share,
    }
}

/// Empty bands in enough consecutive lines, allowing one crossing line.
fn bands(boxes: &[Bounds]) -> (usize, f64) {
    if boxes.len() < 40 {
        return (0, 0.0);
    }
    let step = (median(boxes.iter().map(|b| b[3] - b[1]).collect()) * 3.2).max(0.004);
    let mut rows = vec![[false; CELLS]; (1.0 / step) as usize + 1];
    for &[l, b, r, t] in boxes {
        let index = ((1.0 - (b + t) / 2.0) / step) as usize;
        rows[index][(l * CELLS as f64) as usize..((r * CELLS as f64) as usize + 1).min(CELLS)]
            .fill(true);
    }
    let mut cumulative = Vec::new();
    for row in &mut rows {
        if !row.iter().any(|&v| v) {
            continue;
        }
        for i in 1..CELLS - 1 {
            if row[i - 1] && row[i + 1] {
                row[i] = true
            }
        }
        let mut sum = [0usize; CELLS + 1];
        for (i, &v) in row.iter().enumerate() {
            sum[i + 1] = sum[i] + usize::from(v)
        }
        cumulative.push(sum);
    }
    let n = cumulative.len();
    if n < 8 {
        return (n, 0.0);
    }
    let mut best = 0;
    for x in 48..352 {
        let empty_both = |row: &[usize; CELLS + 1]| {
            let empty = row[x + GAP] == row[x];
            let both = empty
                && row[x] - row[x.saturating_sub(SIDE)] >= 36
                && row[(x + GAP + SIDE).min(CELLS)] - row[x + GAP] >= 36;
            (empty, both)
        };
        if cumulative.iter().filter(|r| empty_both(r).1).count() < 5 {
            continue;
        }
        let (mut inside, mut length, mut good, mut missed) = (0, 0, 0, 0);
        for (empty, both) in cumulative.iter().map(empty_both).chain([(false, false); 2]) {
            if empty {
                length += 1;
                good += usize::from(both);
                missed = 0
            } else {
                missed += 1;
                if missed > 1 {
                    if good >= 5 && good * 5 >= length * 2 {
                        inside += good
                    }
                    length = 0;
                    good = 0;
                }
            }
        }
        best = best.max(inside);
    }
    (n, best as f64 / n as f64)
}
