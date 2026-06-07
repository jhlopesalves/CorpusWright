use quick_xml::events::Event;
use quick_xml::Reader;
use crate::clean::TableExtractionStrategy;
use std::io::{Cursor, Read};
use zip::ZipArchive;

#[derive(Debug)]
pub enum DocxError {
    InvalidZip,
    MissingDocumentXml,
    XmlParseError(String),
}

impl std::fmt::Display for DocxError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DocxError::InvalidZip => write!(f, "Invalid or corrupted DOCX (ZIP) archive"),
            DocxError::MissingDocumentXml => write!(f, "DOCX archive is missing word/document.xml"),
            DocxError::XmlParseError(e) => write!(f, "Failed to parse DOCX XML: {}", e),
        }
    }
}

impl std::error::Error for DocxError {}

/// Result of DOCX extraction.
#[derive(Debug)]
pub struct ExtractedDocx {
    pub text: String,
    pub warnings: Vec<String>,
}

/// Extracts text from a DOCX file byte slice.
pub fn extract_docx(bytes: &[u8], strategy: &TableExtractionStrategy) -> Result<ExtractedDocx, DocxError> {
    let cursor = Cursor::new(bytes);
    let mut archive = ZipArchive::new(cursor).map_err(|_| DocxError::InvalidZip)?;

    let mut xml_bytes = Vec::new();
    {
        let mut document_file = archive
            .by_name("word/document.xml")
            .map_err(|_| DocxError::MissingDocumentXml)?;
        document_file
            .read_to_end(&mut xml_bytes)
            .map_err(|_| DocxError::MissingDocumentXml)?; // Treating read errors similarly
    }

    let xml_str = std::str::from_utf8(&xml_bytes)
        .map_err(|e| DocxError::XmlParseError(format!("Invalid UTF-8 in document.xml: {}", e)))?;

    let mut reader = Reader::from_str(xml_str);
    reader.config_mut().trim_text(false); // Do not aggressively trim
    reader.config_mut().expand_empty_elements = true; // So we see `<w:tab/>` as Start and End, wait, if we don't, we can just match Empty

    let mut text = String::new();
    let mut warnings = Vec::new();
    let mut in_text = false;

    // Track state to know if we are inside elements we want to warn about or extract
    let mut in_unsupported = false;
    let mut table_depth: usize = 0;

    // We can loop over events
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => match e.name().as_ref() {
                b"w:tbl" => table_depth += 1,
                b"w:t" => in_text = true,
                b"w:hdr" | b"w:ftr" | b"w:footnote" | b"w:endnote" | b"w:commentRangeStart"
                | b"w:ins" | b"w:del" | b"w:drawing" => {
                    in_unsupported = true;
                    warnings.push(format!(
                        "Unsupported element encountered: <{}>",
                        String::from_utf8_lossy(e.name().as_ref())
                    ));
                }
                b"w:p" => {}
                b"w:tr" => {
                    if *strategy == TableExtractionStrategy::TabSeparated {
                        if !text.is_empty() && !text.ends_with('\n') {
                            text.push('\n');
                        }
                    }
                }
                b"w:br" => text.push('\n'),
                b"w:tab" => text.push('\t'),
                _ => (),
            },
            Ok(Event::Empty(ref e)) => match e.name().as_ref() {
                b"w:br" => text.push('\n'),
                b"w:tab" => text.push('\t'),
                _ => (),
            },
            Ok(Event::Text(e)) => {
                let ignoring_table = table_depth > 0 && *strategy == TableExtractionStrategy::Ignore;
                if in_text && !in_unsupported && !ignoring_table {
                    let unescaped = e
                        .unescape()
                        .map_err(|err| DocxError::XmlParseError(err.to_string()))?;
                    text.push_str(&unescaped);
                }
            }
            Ok(Event::End(ref e)) => match e.name().as_ref() {
                b"w:t" => in_text = false,
                b"w:hdr" | b"w:ftr" | b"w:footnote" | b"w:endnote" | b"w:commentRangeStart"
                | b"w:ins" | b"w:del" | b"w:drawing" => {
                    in_unsupported = false;
                }
                b"w:tc" => {
                    if *strategy == TableExtractionStrategy::TabSeparated {
                        text.push('\t');
                    } else if *strategy == TableExtractionStrategy::FlattenParagraphs {
                        if !text.ends_with("\n\n") {
                            if text.ends_with('\n') {
                                text.push('\n');
                            } else {
                                text.push_str("\n\n");
                            }
                        }
                    }
                }
                b"w:p" => {
                    // Paragraph end
                    if !text.ends_with("\n\n") {
                        if text.ends_with('\n') {
                            text.push('\n');
                        } else {
                            text.push_str("\n\n");
                        }
                    }
                }
                b"w:tr" => {
                    if *strategy == TableExtractionStrategy::TabSeparated {
                        text.push('\n');
                    }
                }
                b"w:tbl" => {
                    if table_depth > 0 {
                        table_depth -= 1;
                    }
                }
                _ => (),
            },
            Ok(Event::Eof) => break,
            Err(e) => return Err(DocxError::XmlParseError(e.to_string())),
            _ => (),
        }
    }

    // Clean up multiple trailing newlines and tabs
    let mut cleaned = if *strategy == TableExtractionStrategy::TabSeparated {
        text.replace("\n\n\t", "\t").replace("\t\n", "\n")
    } else {
        text.clone()
    };
    
    cleaned = cleaned
        .lines()
        .map(|line| line.trim_end_matches('\t')) // removes trailing tabs on rows
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string();

    while cleaned.contains("\n\n\n") {
        cleaned = cleaned.replace("\n\n\n", "\n\n");
    }

    // Remove duplicates in warnings
    warnings.sort();
    warnings.dedup();

    Ok(ExtractedDocx {
        text: cleaned,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::FileOptions;
    use zip::ZipWriter;

    fn create_mock_docx(document_xml: &str) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut bytes));
            let options: FileOptions<'_, ()> = FileOptions::default();
            zip.start_file("word/document.xml", options).unwrap();
            zip.write_all(document_xml.as_bytes()).unwrap();
            zip.finish().unwrap();
        }
        bytes
    }

    #[test]
    fn test_extract_paragraph_and_runs() {
        let xml = r#"
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                <w:body>
                    <w:p>
                        <w:r><w:t>Hello </w:t></w:r>
                        <w:r><w:t>world</w:t></w:r>
                    </w:p>
                    <w:p>
                        <w:r><w:t>Second paragraph</w:t></w:r>
                    </w:p>
                </w:body>
            </w:document>
        "#;
        let bytes = create_mock_docx(xml);
        let extracted = extract_docx(&bytes, &TableExtractionStrategy::TabSeparated).unwrap();
        assert_eq!(extracted.text, "Hello world\n\nSecond paragraph");
        assert!(extracted.warnings.is_empty());
    }

    #[test]
    fn test_extract_table() {
        let xml = r#"
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                <w:body>
                    <w:tbl>
                        <w:tr>
                            <w:tc><w:p><w:r><w:t>Header 1</w:t></w:r></w:p></w:tc>
                            <w:tc><w:p><w:r><w:t>Header 2</w:t></w:r></w:p></w:tc>
                        </w:tr>
                        <w:tr>
                            <w:tc><w:p><w:r><w:t>Cell 1</w:t></w:r></w:p></w:tc>
                            <w:tc><w:p><w:r><w:t>Cell 2</w:t></w:r></w:p></w:tc>
                        </w:tr>
                    </w:tbl>
                </w:body>
            </w:document>
        "#;
        let bytes = create_mock_docx(xml);
        let extracted_tab = extract_docx(&bytes, &TableExtractionStrategy::TabSeparated).unwrap();
        assert_eq!(extracted_tab.text, "Header 1\tHeader 2\nCell 1\tCell 2");

        let extracted_flat = extract_docx(&bytes, &TableExtractionStrategy::FlattenParagraphs).unwrap();
        assert_eq!(extracted_flat.text, "Header 1\n\nHeader 2\n\nCell 1\n\nCell 2");

        let extracted_ignore = extract_docx(&bytes, &TableExtractionStrategy::Ignore).unwrap();
        assert_eq!(extracted_ignore.text, "");
    }

    #[test]
    fn test_xml_entities() {
        let xml = r#"
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                <w:body>
                    <w:p>
                        <w:r><w:t>Tom &amp; Jerry &lt;classic&gt;</w:t></w:r>
                    </w:p>
                </w:body>
            </w:document>
        "#;
        let bytes = create_mock_docx(xml);
        let extracted = extract_docx(&bytes, &TableExtractionStrategy::TabSeparated).unwrap();
        assert_eq!(extracted.text, "Tom & Jerry <classic>");
    }

    #[test]
    fn test_br_and_tab() {
        let xml = r#"
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                <w:body>
                    <w:p>
                        <w:r>
                            <w:t>Line 1</w:t>
                            <w:br/>
                            <w:tab/>
                            <w:t>Line 2</w:t>
                        </w:r>
                    </w:p>
                </w:body>
            </w:document>
        "#;
        let bytes = create_mock_docx(xml);
        let extracted = extract_docx(&bytes, &TableExtractionStrategy::TabSeparated).unwrap();
        assert_eq!(extracted.text, "Line 1\n\tLine 2");
    }

    #[test]
    fn test_invalid_zip() {
        let bytes = b"This is not a zip file";
        let err = extract_docx(bytes, &TableExtractionStrategy::TabSeparated).unwrap_err();
        assert!(matches!(err, DocxError::InvalidZip));
    }

    #[test]
    fn test_missing_document_xml() {
        let mut bytes = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut bytes));
            let options: FileOptions<'_, ()> = FileOptions::default();
            zip.start_file("word/other.xml", options).unwrap();
            zip.write_all(b"<xml></xml>").unwrap();
            zip.finish().unwrap();
        }
        let err = extract_docx(&bytes, &TableExtractionStrategy::TabSeparated).unwrap_err();
        assert!(matches!(err, DocxError::MissingDocumentXml));
    }

    #[test]
    fn test_unsupported_warnings() {
        let xml = r#"
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                <w:body>
                    <w:p>
                        <w:r><w:t>Normal text</w:t></w:r>
                        <w:drawing/>
                        <w:footnote/>
                    </w:p>
                </w:body>
            </w:document>
        "#;
        let bytes = create_mock_docx(xml);
        let extracted = extract_docx(&bytes, &TableExtractionStrategy::TabSeparated).unwrap();
        assert_eq!(extracted.text, "Normal text");
        assert_eq!(extracted.warnings.len(), 2);
        assert!(extracted.warnings.contains(&"Unsupported element encountered: <w:drawing>".to_string()));
        assert!(extracted.warnings.contains(&"Unsupported element encountered: <w:footnote>".to_string()));
    }
}
