//! Page readings for the preparation trial. The image is returned separately
//! from the reading so callers may keep it in a bounded memory cache.

use super::{PDFIUM_LOCK, PdfPageExtractionMethod, ocr, tesseract::Tesseract};
use crate::preparation::cleaning::PdfOcrQuality;
use image::ImageFormat;
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    io::Cursor,
    sync::atomic::AtomicBool,
};
use ts_rs::TS;
use unicode_normalization::UnicodeNormalization;
use unicode_properties::{GeneralCategory, UnicodeGeneralCategory};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TrialBounds {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TrialWord {
    pub text: String,
    pub bounds: Option<TrialBounds>,
    pub marked: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TrialReading {
    pub method: PdfPageExtractionMethod,
    pub text: String,
    pub words: Vec<TrialWord>,
    pub mean_confidence: Option<f64>,
    pub marked_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TrialPage {
    pub page_index: usize,
    pub image_width: u32,
    pub image_height: u32,
    pub embedded: Option<TrialReading>,
    pub ocr: Option<TrialReading>,
    pub ocr_error: Option<String>,
}

pub struct TrialPageImage {
    pub page: TrialPage,
    pub png: Vec<u8>,
}

/// Same lexical normalisation used for the controlled comparison: case and
/// separators are ignored, but accents and unmapped characters are retained.
fn normal(word: &str) -> String {
    word.to_lowercase()
        .nfc()
        .filter(|&c| {
            c.is_alphanumeric()
                || unicode_normalization::char::is_combining_mark(c)
                || c == '\u{fffd}'
                || matches!(
                    c.general_category(),
                    GeneralCategory::PrivateUse | GeneralCategory::Unassigned
                )
        })
        .collect()
}

fn intersection_share(a: TrialBounds, b: TrialBounds) -> f64 {
    let width = (a.right.min(b.right) - a.left.max(b.left)).max(0.0);
    let height = (a.bottom.min(b.bottom) - a.top.max(b.top)).max(0.0);
    let area =
        ((a.right - a.left) * (a.bottom - a.top)).min((b.right - b.left) * (b.bottom - b.top));
    if area > 0.0 {
        width * height / area
    } else {
        0.0
    }
}

/// Mark stored words that were not recognised at their original position.
/// Each OCR word can witness at most one stored word.
fn mark_differences(embedded: &mut TrialReading, ocr: &TrialReading) {
    let mut by_word: HashMap<String, Vec<(usize, TrialBounds)>> = HashMap::new();
    for (index, word) in ocr.words.iter().enumerate() {
        let normal = normal(&word.text);
        if let Some(bounds) = word.bounds
            && !normal.is_empty()
        {
            by_word.entry(normal).or_default().push((index, bounds));
        }
    }
    let mut candidates = Vec::new();
    for (i, word) in embedded.words.iter().enumerate() {
        let Some(bounds) = word.bounds else { continue };
        if let Some(matches) = by_word.get(&normal(&word.text)) {
            for &(j, ocr_bounds) in matches {
                let share = intersection_share(bounds, ocr_bounds);
                if share >= 0.5 {
                    candidates.push((share, i, j))
                }
            }
        }
    }
    candidates.sort_by(|(s, i, j), (t, k, l)| t.total_cmp(s).then(i.cmp(k)).then(j.cmp(l)));
    let (mut stored, mut recognised) = (HashSet::new(), HashSet::new());
    for (_, i, j) in candidates {
        if !stored.contains(&i) && !recognised.contains(&j) {
            stored.insert(i);
            recognised.insert(j);
        }
    }
    for (i, word) in embedded.words.iter_mut().enumerate() {
        word.marked = !normal(&word.text).is_empty() && !stored.contains(&i);
    }
    embedded.marked_count = embedded.words.iter().filter(|w| w.marked).count();
}

fn stored_reading(page: &PdfPage<'_>) -> anyhow::Result<TrialReading> {
    let crop = page.boundaries().bounding()?.bounds;
    let (x, y) = (f64::from(crop.left().value), f64::from(crop.bottom().value));
    let (w, h) = (
        f64::from(crop.width().value),
        f64::from(crop.height().value),
    );
    let turn = match page.rotation()? {
        PdfPageRenderRotation::None => 0,
        PdfPageRenderRotation::Degrees90 => 1,
        PdfPageRenderRotation::Degrees180 => 2,
        PdfPageRenderRotation::Degrees270 => 3,
    };
    let text = page.text()?;
    let mut current = String::new();
    let mut bounds: Option<TrialBounds> = None;
    let mut words = Vec::new();
    let flush =
        |current: &mut String, bounds: &mut Option<TrialBounds>, words: &mut Vec<TrialWord>| {
            if !current.is_empty() {
                words.push(TrialWord {
                    text: std::mem::take(current),
                    bounds: bounds.take(),
                    marked: false,
                });
            }
        };
    for ch in text.chars().iter() {
        let c = ch.unicode_char().unwrap_or('\u{fffd}');
        if c.is_whitespace() {
            flush(&mut current, &mut bounds, &mut words);
            continue;
        }
        current.push(c);
        if let Ok(rect) = ch.tight_bounds() {
            let mut b = [
                (f64::from(rect.left().value) - x) / w,
                (f64::from(rect.bottom().value) - y) / h,
                (f64::from(rect.right().value) - x) / w,
                (f64::from(rect.top().value) - y) / h,
            ];
            for _ in 0..turn {
                b = [b[1], 1.0 - b[2], b[3], 1.0 - b[0]]
            }
            let b = TrialBounds {
                left: b[0],
                top: 1.0 - b[3],
                right: b[2],
                bottom: 1.0 - b[1],
            };
            if [b.left, b.top, b.right, b.bottom]
                .iter()
                .all(|v| v.is_finite())
                && b.right > b.left
                && b.bottom > b.top
            {
                bounds = Some(match bounds {
                    None => b,
                    Some(a) => TrialBounds {
                        left: a.left.min(b.left),
                        top: a.top.min(b.top),
                        right: a.right.max(b.right),
                        bottom: a.bottom.max(b.bottom),
                    },
                });
            }
        }
    }
    flush(&mut current, &mut bounds, &mut words);
    Ok(TrialReading {
        method: PdfPageExtractionMethod::Embedded,
        text: text.all(),
        words,
        mean_confidence: None,
        marked_count: 0,
    })
}

/// Metadata shared across the renderer process boundary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrialRenderedMetadata {
    pub page_index: usize,
    pub image_width: u32,
    pub image_height: u32,
    pub embedded: Option<TrialReading>,
    pub raster_width: u32,
    pub raster_height: u32,
    pub dpi: u32,
}

pub struct TrialRendered {
    pub metadata: TrialRenderedMetadata,
    pub png: Vec<u8>,
    pub pixels: Vec<u8>,
}

/// Draw the page without starting any OCR child process. The desktop can kill
/// this isolated renderer without interrupting other page readings.
pub fn render_trial_page(
    bytes: &[u8],
    page_index: usize,
    target_width: u32,
    need_ocr: bool,
) -> anyhow::Result<TrialRendered> {
    let pdfium = ocr::init_pdfium()?;
    let _guard = PDFIUM_LOCK.lock().unwrap();
    let document = pdfium.load_pdf_from_byte_slice(bytes, None)?;
    let page = document.pages().get(page_index.try_into()?)?;
    let width = f64::from(page.width().value).max(1.0);
    let height = f64::from(page.height().value).max(1.0);
    let scale = (f64::from(target_width.clamp(240, 1600)) / width).min(2400.0 / height);
    let (w, h) = (
        (width * scale).round().max(1.0) as i32,
        (height * scale).round().max(1.0) as i32,
    );
    let config = PdfRenderConfig::new()
        .set_target_size(w, h)
        .set_clear_color(PdfColor::WHITE);
    let bitmap = page.render_with_config(&config)?.as_image()?;
    let (image_width, image_height) = (bitmap.width(), bitmap.height());
    let mut png = Cursor::new(Vec::new());
    bitmap.write_to(&mut png, ImageFormat::Png)?;
    let embedded = stored_reading(&page).ok();
    let (raster_width, raster_height, dpi, pixels) = if need_ocr {
        let (config, _) =
            ocr::render_config_for_page(&page, PdfOcrQuality::Balanced, page_index + 1);
        let image = page.render_with_config(&config)?.as_image()?.into_luma8();
        let (w, h) = image.dimensions();
        (
            w,
            h,
            super::tesseract::raster_dpi(h, height),
            image.into_raw(),
        )
    } else {
        (0, 0, 0, Vec::new())
    };
    Ok(TrialRendered {
        metadata: TrialRenderedMetadata {
            page_index,
            image_width,
            image_height,
            embedded,
            raster_width,
            raster_height,
            dpi,
        },
        png: png.into_inner(),
        pixels,
    })
}

/// OCR the same Balanced raster used by the extraction path. The main
/// application's cancellation token owns the independent Tesseract process.
pub fn complete_trial_reading(
    rendered: TrialRendered,
    engine: Option<&Tesseract>,
    cancel: &AtomicBool,
) -> TrialPageImage {
    let TrialRendered {
        metadata,
        png,
        pixels,
    } = rendered;
    let TrialRenderedMetadata {
        page_index,
        image_width,
        image_height,
        mut embedded,
        raster_width,
        raster_height,
        dpi,
    } = metadata;
    let ocr_result = engine
        .ok_or_else(|| anyhow::anyhow!("OCR unavailable."))
        .and_then(|engine| {
            engine.recognise_raster(&pixels, raster_width, raster_height, dpi, cancel)
        });
    let (ocr, ocr_error) = match ocr_result {
        Ok(recognition) => {
            let width = f64::from(raster_width);
            let height = f64::from(raster_height);
            let words: Vec<_> = recognition
                .words
                .iter()
                .zip(&recognition.positions)
                .map(|(word, p)| TrialWord {
                    text: word.text.clone(),
                    bounds: Some(TrialBounds {
                        left: f64::from(p.left) / width,
                        top: f64::from(p.top) / height,
                        right: f64::from(p.left.saturating_add(p.width)) / width,
                        bottom: f64::from(p.top.saturating_add(p.height)) / height,
                    }),
                    marked: word.is_uncertain(),
                })
                .collect();
            let mean = if words.is_empty() {
                0.0
            } else {
                recognition
                    .words
                    .iter()
                    .map(|w| f64::from(w.confidence_millionths) / 1e6)
                    .sum::<f64>()
                    / words.len() as f64
            };
            let marked_count = words.iter().filter(|w| w.marked).count();
            (
                Some(TrialReading {
                    method: PdfPageExtractionMethod::Ocr,
                    text: recognition.text.trim().to_owned(),
                    words,
                    mean_confidence: Some(mean),
                    marked_count,
                }),
                None,
            )
        }
        Err(error) => (None, Some(error.to_string())),
    };
    if let (Some(embedded), Some(ocr)) = (&mut embedded, &ocr) {
        mark_differences(embedded, ocr)
    }
    TrialPageImage {
        page: TrialPage {
            page_index,
            image_width,
            image_height,
            embedded,
            ocr,
            ocr_error,
        },
        png,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, left: f64) -> TrialWord {
        TrialWord {
            text: text.to_owned(),
            bounds: Some(TrialBounds {
                left,
                top: 0.1,
                right: left + 0.1,
                bottom: 0.15,
            }),
            marked: false,
        }
    }

    #[test]
    fn positional_matching_is_one_to_one_and_accent_sensitive() {
        let mut stored = TrialReading {
            method: PdfPageExtractionMethod::Embedded,
            text: "Olá olá olá acção".to_owned(),
            words: vec![
                word("Olá", 0.1),
                word("olá", 0.1),
                word("olá", 0.4),
                word("acção", 0.7),
            ],
            mean_confidence: None,
            marked_count: 0,
        };
        let ocr = TrialReading {
            method: PdfPageExtractionMethod::Ocr,
            text: "olá accao".to_owned(),
            words: vec![word("olá", 0.1), word("accao", 0.7)],
            mean_confidence: Some(90.0),
            marked_count: 0,
        };
        mark_differences(&mut stored, &ocr);
        assert_eq!(stored.marked_count, 3);
        assert!(!stored.words[0].marked);
        assert!(stored.words[1..].iter().all(|w| w.marked));
    }
}
