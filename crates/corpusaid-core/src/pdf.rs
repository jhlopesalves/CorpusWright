use lopdf::Document;
use std::sync::{Mutex, LazyLock};
use crate::clean::PdfEmbeddedTextStrategy;

pub static PDFIUM_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

#[derive(Clone, Debug)]
pub struct CharInfo {
    pub c: String,
    pub bottom: f32,
    pub left: f32,
    pub top: f32,
    pub right: f32,
}

pub struct ExtractedPdf {
    pub text: String,
    pub warnings: Vec<String>,
    pub page_count: usize,
}

#[derive(Debug)]
pub enum PdfExtractionError {
    InvalidFormat(String),
}

impl std::fmt::Display for PdfExtractionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PdfExtractionError::InvalidFormat(msg) => write!(f, "Invalid PDF: {}", msg),
        }
    }
}

pub fn reconstruct_visual_single_column(mut char_infos: Vec<CharInfo>) -> String {
    if char_infos.is_empty() {
        return String::new();
    }
    
    // Group into lines by Y midpoint. Sort by midpoint descending first.
    char_infos.sort_by(|a, b| {
        let mid_a = (a.top + a.bottom) / 2.0;
        let mid_b = (b.top + b.bottom) / 2.0;
        mid_b.partial_cmp(&mid_a).unwrap_or(std::cmp::Ordering::Equal)
    });
    
    let mut lines: Vec<Vec<CharInfo>> = Vec::new();
    for char_info in char_infos {
        let mid = (char_info.top + char_info.bottom) / 2.0;
        let mut placed = false;
        for line in &mut lines {
            if let Some(first) = line.first() {
                let line_mid = (first.top + first.bottom) / 2.0;
                let line_h = first.top - first.bottom;
                let tolerance = (line_h * 0.4).max(4.0);
                if (mid - line_mid).abs() <= tolerance {
                    line.push(char_info.clone());
                    placed = true;
                    break;
                }
            }
        }
        if !placed {
            lines.push(vec![char_info]);
        }
    }
    
    // Sort lines by Y average coordinate descending (top to bottom)
    lines.sort_by(|line_a, line_b| {
        let avg_y_a = line_a.iter().map(|c| (c.top + c.bottom) / 2.0).sum::<f32>() / line_a.len() as f32;
        let avg_y_b = line_b.iter().map(|c| (c.top + c.bottom) / 2.0).sum::<f32>() / line_b.len() as f32;
        avg_y_b.partial_cmp(&avg_y_a).unwrap_or(std::cmp::Ordering::Equal)
    });
    
    let mut page_text = String::new();
    for mut line in lines {
        // Sort characters left to right
        line.sort_by(|a, b| a.left.partial_cmp(&b.left).unwrap_or(std::cmp::Ordering::Equal));
        let mut line_str = String::new();
        for (i, char_info) in line.iter().enumerate() {
            if i > 0 {
                let prev = &line[i - 1];
                let gap = char_info.left - prev.right;
                let char_w = char_info.right - char_info.left;
                
                // Programmatic spacing reconstruction
                if gap > char_w * 0.5 && prev.c != " " && char_info.c != " " {
                    line_str.push(' ');
                }
            }
            line_str.push_str(&char_info.c);
        }
        let trimmed = line_str.trim();
        if !trimmed.is_empty() {
            if !page_text.is_empty() {
                page_text.push('\n');
            }
            page_text.push_str(trimmed);
        }
    }
    page_text
}

pub fn extract_pdf(
    bytes: &[u8],
    max_chars: Option<usize>,
    strategy: PdfEmbeddedTextStrategy,
    use_ocr: bool,
) -> Result<ExtractedPdf, PdfExtractionError> {
    // 1. Initial formats & encrypted check using lopdf
    let doc = match Document::load_mem(bytes) {
        Ok(doc) => doc,
        Err(e) => {
            return Err(PdfExtractionError::InvalidFormat(format!(
                "Failed to load PDF: {}",
                e
            )));
        }
    };

    let mut warnings = Vec::new();

    if doc.is_encrypted() {
        warnings.push("PDF is encrypted or password protected. Text extraction may fail or produce garbage.".to_string());
    }

    // Load in PDFium
    let pdfium = match crate::pdf_ocr::init_pdfium() {
        Ok(p) => p,
        Err(e) => {
            return Err(PdfExtractionError::InvalidFormat(format!(
                "Failed to initialize PDFium: {}",
                e
            )));
        }
    };

    let document = {
        let _lock = PDFIUM_LOCK.lock().unwrap();
        match pdfium.load_pdf_from_byte_slice(bytes, None) {
            Ok(d) => d,
            Err(e) => {
                return Err(PdfExtractionError::InvalidFormat(format!(
                    "Failed to load PDF with PDFium: {:?}",
                    e
                )));
            }
        }
    };

    let page_count = {
        let _lock = PDFIUM_LOCK.lock().unwrap();
        document.pages().len() as usize
    };

    warnings.push("PDF reading order is not guaranteed. Formatting may be lost.".to_string());

    let mut all_text = String::new();
    let mut has_any_text = false;

    let mut total_flat_chars = 0;
    let mut total_visual_chars = 0;

    // Warn on two-column strategy (since it is stubbed as unsupported)
    if strategy == PdfEmbeddedTextStrategy::PdfiumVisualColumnsExperimental {
        warnings.push("Experimental two-column PDF extraction is currently unsupported/stubbed; falling back to visual single-column extraction.".to_string());
    }

    for page_index in 0..page_count {
        if let Some(limit) = max_chars {
            if all_text.chars().count() >= limit {
                break;
            }
        }

        // Lock strictly to read page and extract characters once
        let (flat_text_page, char_infos) = {
            let _lock = PDFIUM_LOCK.lock().unwrap();
            let page = match document.pages().get(page_index as i32) {
                Ok(p) => p,
                Err(_) => continue,
            };
            let text_page = match page.text() {
                Ok(t) => t,
                Err(_) => continue,
            };
            
            let flat_text = text_page.all();
            
            let mut infos = Vec::new();
            let mut last_valid_coords = None;
            for c in text_page.chars().iter() {
                let txt = match c.unicode_string() {
                    Some(s) => s,
                    None => continue,
                };
                if txt == "\n" || txt == "\r" || txt.as_bytes().first().map_or(false, |&b| b < 32) {
                    continue;
                }
                let bounds = c.loose_bounds();
                let (bottom, left, top, right) = match bounds {
                    Ok(b) => {
                        let bottom = b.bottom().value;
                        let left = b.left().value;
                        let top = b.top().value;
                        let right = b.right().value;
                        if (right - left).abs() > 0.001 || (top - bottom).abs() > 0.001 {
                            last_valid_coords = Some((bottom, left, top, right));
                            (bottom, left, top, right)
                        } else if txt == " " {
                            if let Some((b, _, t, r)) = last_valid_coords {
                                (b, r, t, r + 0.1)
                            } else {
                                continue;
                            }
                        } else {
                            continue;
                        }
                    }
                    Err(_) => {
                        if txt == " " {
                            if let Some((b, _, t, r)) = last_valid_coords {
                                (b, r, t, r + 0.1)
                            } else {
                                continue;
                            }
                        } else {
                            continue;
                        }
                    }
                };
                infos.push(CharInfo {
                    c: txt,
                    bottom,
                    left,
                    top,
                    right,
                });
            }
            (flat_text, infos)
        }; // Lock is released here!

        let visual_text_page = reconstruct_visual_single_column(char_infos);

        let flat_len = flat_text_page.chars().filter(|c| !c.is_whitespace()).count();
        let visual_len = visual_text_page.chars().filter(|c| !c.is_whitespace()).count();
        total_flat_chars += flat_len;
        total_visual_chars += visual_len;

        let page_text = match strategy {
            PdfEmbeddedTextStrategy::PdfiumFlat => flat_text_page,
            PdfEmbeddedTextStrategy::PdfiumVisualSingleColumn |
            PdfEmbeddedTextStrategy::PdfiumVisualColumnsExperimental => visual_text_page,
        };

        let trimmed = page_text.trim();
        if !trimmed.is_empty() {
            has_any_text = true;
            if !all_text.is_empty() {
                all_text.push('\n');
                all_text.push('\n');
            }
            all_text.push_str(trimmed);
        }
    }

    // Diagnostics / warning for visual vs flat drop
    if total_flat_chars > 0 {
        let ratio = (total_visual_chars as f64) / (total_flat_chars as f64);
        if ratio < 0.7 {
            warnings.push("Layout-aware PDF extraction returned substantially less text than flat extraction; some nested or positioned text may have been skipped.".to_string());
        }
    }

    let (quality, _) = crate::pdf_quality::evaluate(&all_text);
    let is_poor_quality = quality == crate::pdf_quality::ExtractionQuality::Poor || quality == crate::pdf_quality::ExtractionQuality::Suspicious;

    if !has_any_text {
        warnings.push("PDF produced no extractable text. It may be a scanned image-only document.".to_string());
    } else if is_poor_quality {
        warnings.push("PDF embedded-text extraction appears low quality. The output contains unusually many symbols or non-word fragments.".to_string());
    }

    if use_ocr && (!has_any_text || is_poor_quality) {
        // Cap OCR fallback length for large previews to prevent UI freezing.
        // Export passes None, so it remains uncapped.
        let ocr_max_chars = max_chars.map(|limit| {
            if limit > 2000 { 1000 } else { limit }
        });

        match crate::pdf_ocr::extract_text_via_ocr(bytes, ocr_max_chars) {
            Ok(ocr_text) => {
                all_text = ocr_text;
                warnings.push("Used experimental OCR to extract text from scanned pages.".to_string());
            }
            Err(e) => {
                warnings.push(format!("Experimental OCR failed: {}", e));
            }
        }
    }

    Ok(ExtractedPdf {
        text: all_text,
        warnings,
        page_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{Document, Object, Stream, StringFormat, dictionary};
    use lopdf::content::{Content, Operation};

    #[test]
    fn test_reconstruct_visual_single_column_preserves_line_order() {
        let chars = vec![
            // First line: "Top line"
            CharInfo { c: "T".to_string(), bottom: 500.0, left: 10.0, top: 510.0, right: 15.0 },
            CharInfo { c: "o".to_string(), bottom: 500.0, left: 15.0, top: 510.0, right: 20.0 },
            CharInfo { c: "p".to_string(), bottom: 500.0, left: 20.0, top: 510.0, right: 25.0 },
            CharInfo { c: " ".to_string(), bottom: 500.0, left: 25.0, top: 510.0, right: 26.0 },
            CharInfo { c: "l".to_string(), bottom: 500.0, left: 26.0, top: 510.0, right: 30.0 },
            CharInfo { c: "i".to_string(), bottom: 500.0, left: 30.0, top: 510.0, right: 35.0 },
            CharInfo { c: "n".to_string(), bottom: 500.0, left: 35.0, top: 510.0, right: 40.0 },
            CharInfo { c: "e".to_string(), bottom: 500.0, left: 40.0, top: 510.0, right: 45.0 },
            // Second line: "Bottom"
            CharInfo { c: "B".to_string(), bottom: 480.0, left: 10.0, top: 490.0, right: 15.0 },
            CharInfo { c: "o".to_string(), bottom: 480.0, left: 15.0, top: 490.0, right: 20.0 },
            CharInfo { c: "t".to_string(), bottom: 480.0, left: 20.0, top: 490.0, right: 25.0 },
            CharInfo { c: "t".to_string(), bottom: 480.0, left: 25.0, top: 490.0, right: 30.0 },
            CharInfo { c: "o".to_string(), bottom: 480.0, left: 30.0, top: 490.0, right: 35.0 },
            CharInfo { c: "m".to_string(), bottom: 480.0, left: 35.0, top: 490.0, right: 40.0 },
        ];
        
        let result = reconstruct_visual_single_column(chars);
        assert_eq!(result, "Top line\nBottom");
    }

    #[test]
    fn test_reconstruct_visual_single_column_missing_space_reconstruction() {
        let chars = vec![
            // "Word1" and "Word2" with a gap of 10.0 (char width is 5.0)
            CharInfo { c: "W".to_string(), bottom: 100.0, left: 10.0, top: 110.0, right: 15.0 },
            CharInfo { c: "o".to_string(), bottom: 100.0, left: 15.0, top: 110.0, right: 20.0 },
            CharInfo { c: "r".to_string(), bottom: 100.0, left: 20.0, top: 110.0, right: 25.0 },
            CharInfo { c: "d".to_string(), bottom: 100.0, left: 25.0, top: 110.0, right: 30.0 },
            CharInfo { c: "1".to_string(), bottom: 100.0, left: 30.0, top: 110.0, right: 35.0 },
            
            CharInfo { c: "W".to_string(), bottom: 100.0, left: 45.0, top: 110.0, right: 50.0 },
            CharInfo { c: "o".to_string(), bottom: 100.0, left: 50.0, top: 110.0, right: 55.0 },
            CharInfo { c: "r".to_string(), bottom: 100.0, left: 55.0, top: 110.0, right: 60.0 },
            CharInfo { c: "d".to_string(), bottom: 100.0, left: 60.0, top: 110.0, right: 65.0 },
            CharInfo { c: "2".to_string(), bottom: 100.0, left: 65.0, top: 110.0, right: 70.0 },
        ];
        let result = reconstruct_visual_single_column(chars);
        assert_eq!(result, "Word1 Word2");
    }

    #[test]
    fn test_reconstruct_visual_single_column_right_aligned_toc() {
        // TOC typically has text on the left, DOT leaders in the middle, and numbers on the right.
        // Single column strategy MUST keep them on the same line.
        let chars = vec![
            CharInfo { c: "1".to_string(), bottom: 100.0, left: 10.0, top: 110.0, right: 15.0 },
            CharInfo { c: " ".to_string(), bottom: 100.0, left: 15.0, top: 110.0, right: 16.0 },
            CharInfo { c: "I".to_string(), bottom: 100.0, left: 16.0, top: 110.0, right: 20.0 },
            CharInfo { c: "n".to_string(), bottom: 100.0, left: 20.0, top: 110.0, right: 25.0 },
            CharInfo { c: "t".to_string(), bottom: 100.0, left: 25.0, top: 110.0, right: 30.0 },
            CharInfo { c: "r".to_string(), bottom: 100.0, left: 30.0, top: 110.0, right: 35.0 },
            CharInfo { c: "o".to_string(), bottom: 100.0, left: 35.0, top: 110.0, right: 40.0 },
            // Gap representing middle DOT leaders, then the page number far to the right
            CharInfo { c: "1".to_string(), bottom: 100.0, left: 300.0, top: 110.0, right: 305.0 },
        ];
        let result = reconstruct_visual_single_column(chars);
        // It should reconstruct it on one line as "1 Intro 1"
        assert_eq!(result, "1 Intro 1");
    }

    #[test]
    fn test_two_column_strategy_is_not_default() {
        assert_eq!(PdfEmbeddedTextStrategy::default(), PdfEmbeddedTextStrategy::PdfiumFlat);
    }

    #[test]
    fn test_extract_empty_pdf() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary!(
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()]
        ));
        
        let pages = dictionary!(
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1
        );
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        
        let catalog_id = doc.add_object(dictionary!(
            "Type" => "Catalog",
            "Pages" => pages_id
        ));
        doc.trailer.set("Root", catalog_id);
        
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        
        let result = extract_pdf(&bytes, None, PdfEmbeddedTextStrategy::PdfiumFlat, false).unwrap();
        assert_eq!(result.text, "");
        assert_eq!(result.page_count, 1);
        assert!(result.warnings.iter().any(|w| w.contains("no extractable text")));
    }

    #[test]
    fn test_extract_invalid_pdf() {
        let invalid = b"This is not a PDF file.";
        let result = extract_pdf(invalid, None, PdfEmbeddedTextStrategy::PdfiumFlat, false);
        assert!(matches!(result, Err(PdfExtractionError::InvalidFormat(_))));
    }

    #[test]
    fn test_extract_valid_pdf() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        
        let font_id = doc.add_object(dictionary!(
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica"
        ));
        
        let resources_id = doc.add_object(dictionary!(
            "Font" => dictionary!(
                "F1" => font_id
            )
        ));
        
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 12.into()]),
                Operation::new("Td", vec![100.into(), 100.into()]),
                Operation::new("Tj", vec![Object::String(b"Hello World".to_vec(), StringFormat::Literal)]),
                Operation::new("ET", vec![]),
            ],
        };
        
        let content_id = doc.add_object(Stream::new(dictionary!(), content.encode().unwrap()));
        
        let page_id = doc.add_object(dictionary!(
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
            "Resources" => resources_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()]
        ));
        
        let pages = dictionary!(
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1
        );
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        
        let catalog_id = doc.add_object(dictionary!(
            "Type" => "Catalog",
            "Pages" => pages_id
        ));
        
        doc.trailer.set("Root", catalog_id);
        
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        
        let result = extract_pdf(&bytes, None, PdfEmbeddedTextStrategy::PdfiumFlat, false).unwrap();
        assert_eq!(result.text.trim(), "Hello World");
        assert_eq!(result.page_count, 1);
        assert!(result.warnings.iter().any(|w| w.contains("PDF reading order is not guaranteed")));
    }
}
