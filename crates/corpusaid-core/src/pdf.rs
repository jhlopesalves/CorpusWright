use lopdf::Document;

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

pub fn extract_pdf(bytes: &[u8], max_chars: Option<usize>) -> Result<ExtractedPdf, PdfExtractionError> {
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

    let mut all_text = String::new();
    
    // get_pages() returns a BTreeMap<u32, ObjectId>
    let pages = doc.get_pages();
    let page_count = pages.len();
    
    warnings.push("PDF reading order is not guaranteed. Formatting may be lost.".to_string());

    let mut has_any_text = false;
    for (page_number, _) in pages.iter() {
        if let Some(limit) = max_chars {
            if all_text.chars().count() >= limit {
                break;
            }
        }
        
        if let Ok(text) = doc.extract_text(&[*page_number]) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                has_any_text = true;
                if !all_text.is_empty() {
                    all_text.push('\n');
                    all_text.push('\n');
                }
                all_text.push_str(trimmed);
            }
        }
    }

    if !has_any_text {
        warnings.push("PDF produced no extractable text. It may be a scanned image-only document. OCR is experimental.".to_string());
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
        
        let result = extract_pdf(&bytes, None).unwrap();
        assert_eq!(result.text, "");
        assert_eq!(result.page_count, 1);
        assert!(result.warnings.iter().any(|w| w.contains("no extractable text")));
    }

    #[test]
    fn test_extract_invalid_pdf() {
        let invalid = b"This is not a PDF file.";
        let result = extract_pdf(invalid, None);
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
        
        let result = extract_pdf(&bytes, None).unwrap();
        assert_eq!(result.text.trim(), "Hello World");
        assert_eq!(result.page_count, 1);
        assert!(result.warnings.iter().any(|w| w.contains("PDF reading order is not guaranteed")));
    }
}
