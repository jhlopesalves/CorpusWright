use super::{Cell, ResultFile, archive::archive, xml::escape};
use std::fmt::Write;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#;
const ROOT: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;
const STYLES: &str = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#;

fn run(xml: &mut String, value: &str, bold: bool, italic: bool, grey: bool, size: usize) {
    xml.push_str("<w:r><w:rPr>");
    if bold {
        xml.push_str("<w:b/>");
    }
    if italic {
        xml.push_str("<w:i/>");
    }
    if grey {
        xml.push_str(r#"<w:color w:val="666666"/>"#);
    }
    write!(xml, r#"<w:sz w:val="{size}"/></w:rPr>"#).unwrap();
    for (i, line) in value.split('\n').enumerate() {
        if i > 0 {
            xml.push_str("<w:br/>");
        }
        write!(xml, r#"<w:t xml:space="preserve">{}</w:t>"#, escape(line)).unwrap();
    }
    xml.push_str("</w:r>");
}

fn paragraph_start(xml: &mut String, align: &str, small: bool) {
    write!(
        xml,
        r#"<w:p><w:pPr><w:jc w:val="{align}"/>{}</w:pPr>"#,
        if small {
            r#"<w:spacing w:after="35" w:line="240" w:lineRule="auto"/>"#
        } else {
            r#"<w:spacing w:after="80"/>"#
        }
    )
    .unwrap();
}
fn paragraph(xml: &mut String, value: &str, bold: bool, align: &str, small: bool) {
    paragraph_start(xml, align, small);
    run(xml, value, bold, false, false, if small { 18 } else { 22 });
    xml.push_str("</w:p>");
}

/// The core marks speaker labels with noncharacters. They are consumed here, not written to OOXML.
fn labelled_runs(xml: &mut String, text: &str, bold: bool, size: usize, labels: bool) {
    if !labels {
        run(xml, text, bold, false, false, size);
        return;
    }
    let mut grey = text
        .find(['\u{fdd0}', '\u{fdd1}'])
        .is_some_and(|i| text[i..].starts_with('\u{fdd1}'));
    let mut start = 0;
    for (i, c) in text.char_indices() {
        if matches!(c, '\u{fdd0}' | '\u{fdd1}') {
            if i > start {
                run(xml, &text[start..i], bold && !grey, false, grey, size);
            }
            grey = c == '\u{fdd0}';
            start = i + c.len_utf8();
        }
    }
    if start < text.len() {
        run(xml, &text[start..], bold && !grey, false, grey, size);
    }
}

// Latin advance widths in thousandths of an em, metrically compatible with Times New Roman.
// Unknown glyphs use an em, so a substituted font does not force different sizes down the table.
const REGULAR: [usize; 95] = [
    250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500,
    500, 500, 500, 500, 500, 500, 500, 278, 278, 564, 564, 564, 444, 921, 722, 667, 667, 722, 611,
    556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722,
    722, 611, 333, 278, 333, 469, 500, 333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500,
    278, 778, 500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541,
];
const BOLD: [usize; 95] = [
    250, 333, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278, 500, 500, 500,
    500, 500, 500, 500, 500, 500, 500, 333, 333, 570, 570, 570, 500, 930, 722, 667, 722, 722, 667,
    611, 778, 778, 389, 500, 778, 667, 944, 722, 778, 611, 778, 722, 556, 667, 722, 722, 1000, 722,
    722, 667, 333, 278, 333, 581, 500, 333, 500, 556, 444, 556, 444, 333, 500, 556, 278, 333, 556,
    278, 833, 556, 500, 556, 556, 444, 389, 333, 556, 500, 722, 500, 500, 444, 394, 220, 394, 520,
];

fn advance(text: &str, bold: bool) -> usize {
    let latin = if bold { &BOLD } else { &REGULAR };
    text.nfd()
        .map(|c| match c {
            '\u{fdd0}' | '\u{fdd1}' => 0,
            _ if is_combining_mark(c) => 0,
            ' '..='~' => latin[c as usize - 32],
            '‘' | '’' | '‚' => 333,
            '“' | '”' | '„' => 500,
            '‐' | '‑' => 333,
            '–' => 500,
            '—' => 1000,
            'æ' | 'œ' => 722,
            'Æ' | 'Œ' => 889,
            _ if c.is_whitespace() => 250,
            _ => 1000,
        })
        .sum()
}

/// Largest common half-point size under the cell width, allowing for the cell margins.
fn line_size(cells: &[Cell], widths: &[usize], blank: bool) -> usize {
    cells
        .iter()
        .zip(widths)
        .enumerate()
        .map(|(i, (cell, width))| {
            let text = if i == 2 && blank {
                "________".into()
            } else {
                cell.text()
            };
            let units = advance(&text, i == 2);
            (width.saturating_sub(216) * 1000 / (units.max(1) * 10)).clamp(2, 22)
        })
        .min()
        .unwrap_or(22)
}

// Word cells contain presentation strings, including grouped counts, percentages
// and intervals. Text columns keep their alignment even if their contents are digits.
fn is_numeric(text: &str) -> bool {
    let text = text.trim().trim_start_matches(['<', '>', '≤', '≥']).trim();
    let number = |part: &str| {
        part.trim()
            .trim_end_matches('%')
            .replace(',', "")
            .replace('−', "-")
            .parse::<f64>()
            .is_ok()
    };
    text.is_empty()
        || text
            .split_once(" to ")
            .map_or_else(|| number(text), |(low, high)| number(low) && number(high))
}

fn numeric_columns(file: &ResultFile) -> Vec<bool> {
    file.columns
        .iter()
        .enumerate()
        .map(|(i, name)| {
            i != 0
                && !matches!(
                    name.as_str(),
                    "Text" | "Subcorpus" | "Part of speech" | "More frequent in"
                )
                && file.rows.iter().all(|row| is_numeric(&row[i].text()))
        })
        .collect()
}

/// Measure displayed values rather than dividing the paper into equal columns.
/// Headings may wrap between words; data determine the preferred width.
fn preferred_widths(file: &ResultFile, available: usize, size: usize) -> Vec<usize> {
    let n = file.columns.len();
    if n == 1 {
        return vec![available];
    }
    let preferred: Vec<usize> = file
        .columns
        .iter()
        .enumerate()
        .map(|(i, label)| {
            let header = label
                .split_whitespace()
                .map(|word| advance(word, true))
                .max()
                .unwrap_or(0);
            let body = file
                .rows
                .iter()
                .map(|row| advance(&row[i].text(), false))
                .max()
                .unwrap_or(0);
            // Leave room for small variations in the font's rendered advances
            // and Word's cell padding; a digit must not wrap onto another line.
            let needed = (header.max(body) * size * 112).div_ceil(10000) + 276;
            // Position columns only need room for a count and a short label.
            if i == 0 {
                needed.min(available * 45 / 100)
            } else {
                needed
            }
        })
        .collect();
    preferred
}

fn table_widths(file: &ResultFile, available: usize) -> (Vec<usize>, usize) {
    let n = file.columns.len();
    let maximum = if n > 12 { 18 } else { 22 };
    let minimum = (available / n).min(480);
    let mut size = maximum;
    let mut preferred;
    loop {
        preferred = preferred_widths(file, available, size);
        for width in &mut preferred {
            *width = (*width).max(minimum);
        }
        if preferred.iter().sum::<usize>() <= available || size == 16 {
            break;
        }
        size -= 1;
    }
    let total: usize = preferred.iter().sum();
    if total > available {
        let spare = available - minimum * n;
        let wanted = total - minimum * n;
        let mut used = 0;
        for width in &mut preferred {
            *width = minimum + (*width - minimum) * spare / wanted;
            used += *width;
        }
        preferred[0] += available - used;
    }
    // If the content needs less than a page, the first column still occupies
    // at most 45% of the table. Give the extra room to the remaining columns.
    let rest: usize = preferred[1..].iter().sum();
    let required_rest = (preferred[0] * 55).div_ceil(45);
    if rest < required_rest && preferred[0] + required_rest <= available {
        let extra = required_rest - rest;
        for (i, width) in preferred[1..].iter_mut().enumerate() {
            *width += extra / (n - 1) + usize::from(i < extra % (n - 1));
        }
    }
    (preferred, size)
}

fn row(
    xml: &mut String,
    cells: &[Cell],
    layout: (&[usize], usize, &[bool]),
    head: bool,
    lines: bool,
    blank: bool,
    labels: bool,
) {
    let (widths, size, numeric) = layout;
    xml.push_str("<w:tr><w:trPr><w:cantSplit/>");
    if head {
        xml.push_str("<w:tblHeader/>");
    }
    xml.push_str("</w:trPr>");
    for (i, (cell, width)) in cells.iter().zip(widths).enumerate() {
        write!(xml, r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>"#).unwrap();
        if head {
            xml.push_str(
                r#"<w:tcBorders><w:bottom w:val="single" w:sz="4" w:color="auto"/></w:tcBorders>"#,
            );
        }
        if lines || (!head && numeric[i]) {
            xml.push_str("<w:noWrap/>");
        }
        xml.push_str(r#"<w:vAlign w:val="center"/></w:tcPr>"#);
        let align = if lines {
            ["right", "right", "center", "left"][i]
        } else if numeric[i] {
            "right"
        } else {
            "left"
        };
        let text = if lines && i == 2 && blank {
            "________".into()
        } else {
            cell.text()
        };
        paragraph_start(xml, align, !lines);
        if text.is_empty() {
            let end = xml.len() - "</w:pPr>".len();
            xml.truncate(end);
            write!(
                xml,
                r#"<w:rPr><w:sz w:val="{size}"/><w:szCs w:val="{size}"/></w:rPr></w:pPr>"#
            )
            .unwrap();
        }
        labelled_runs(xml, &text, head || (lines && i == 2), size, lines && labels);
        xml.push_str("</w:p>");
        xml.push_str("</w:tc>");
    }
    xml.push_str("</w:tr>");
}

pub fn docx(file: &ResultFile) -> Result<Vec<u8>, String> {
    file.validate()?;
    let mut xml = String::from(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#,
    );
    let query = file
        .record
        .iter()
        .find(|(key, _)| key == "Query")
        .map(|(_, value)| value.as_str());
    let span = query.filter(|q| !q.is_empty()).and_then(|query| {
        let prefix = if file.concordance {
            ""
        } else {
            [
                "Table 1. Collocates of ",
                "Table 1. Dispersion of ",
                "Table 1. Frequency of ",
                "Table 1. Neighbouring words of ",
                "Table 1. Forms of ",
                "Table 1. Statistics of ",
            ]
            .into_iter()
            .find(|prefix| file.caption.starts_with(prefix))?
        };
        file.caption
            .strip_prefix(prefix)?
            .strip_prefix(query)
            .map(|rest| (prefix, query, rest))
    });
    if let Some((prefix, query, rest)) = span {
        paragraph_start(&mut xml, "left", false);
        run(&mut xml, prefix, true, false, false, 22);
        run(&mut xml, query, true, true, false, 22);
        run(&mut xml, rest, true, false, false, 22);
        xml.push_str("</w:p>");
    } else if file.concordance {
        paragraph_start(&mut xml, "left", false);
        run(&mut xml, &file.caption, true, true, false, 22);
        xml.push_str("</w:p>");
    } else {
        paragraph(&mut xml, &file.caption, true, "left", false);
    }
    let positions = file.record.iter().any(|(key, _)| key == "Position");
    let landscape = file.concordance || file.columns.len() > 6 || positions;
    let available = if landscape { 14160 } else { 9360 };
    let (widths, regular_size) = if file.concordance {
        (vec![550, 6105, 1400, 6105], 22)
    } else {
        table_widths(file, available)
    };
    let width: usize = widths.iter().sum();
    let numeric = numeric_columns(file);
    write!(
        xml,
        r#"<w:tbl><w:tblPr><w:tblW w:w="{width}" w:type="dxa"/>"#
    )
    .unwrap();
    if !file.concordance {
        xml.push_str(r#"<w:tblBorders><w:top w:val="single" w:sz="8" w:color="auto"/><w:bottom w:val="single" w:sz="8" w:color="auto"/></w:tblBorders>"#);
    }
    xml.push_str(r#"<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>"#);
    for width in &widths {
        write!(xml, r#"<w:gridCol w:w="{width}"/>"#).unwrap();
    }
    xml.push_str("</w:tblGrid>");
    if !file.concordance {
        row(
            &mut xml,
            &file
                .columns
                .iter()
                .cloned()
                .map(Cell::Text)
                .collect::<Vec<_>>(),
            (&widths, regular_size, &numeric),
            true,
            false,
            false,
            false,
        );
    }
    let size = if file.concordance {
        file.rows
            .iter()
            .map(|cells| line_size(cells, &widths, file.blank_node))
            .min()
            .unwrap_or(22)
    } else {
        regular_size
    };
    for cells in &file.rows {
        row(
            &mut xml,
            cells,
            (&widths, size, &numeric),
            false,
            file.concordance,
            file.blank_node,
            file.speaker_labels,
        );
    }
    xml.push_str("</w:tbl>");
    if file.concordance && file.columns.len() > 4 {
        paragraph(&mut xml, "Sources", true, "left", true);
        for cells in &file.rows {
            let source = cells
                .iter()
                .skip(4)
                .map(Cell::text)
                .filter(|s| !s.is_empty())
                .reduce(|mut left, right| {
                    if !left.ends_with('.') {
                        left.push('.');
                    }
                    left.push(' ');
                    left.push_str(&right);
                    left
                })
                .unwrap_or_default();
            paragraph(
                &mut xml,
                &format!("{}. {source}", cells[0].text()),
                false,
                "left",
                true,
            );
        }
    }
    let address = file
        .record
        .iter()
        .find(|(key, _)| key == "Address of this result")
        .map(|(_, address)| address.as_str())
        .filter(|address| address.starts_with("https://") || address.starts_with("http://"));
    if !file.note.is_empty() {
        paragraph_start(&mut xml, "left", true);
        run(&mut xml, "Note. ", false, true, false, 18);
        run(&mut xml, &file.note, false, false, false, 18);
        if address.is_some() {
            run(&mut xml, " ", false, false, false, 18);
            xml.push_str(r#"<w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId2"><w:r><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/><w:sz w:val="18"/></w:rPr><w:t>This result in the Playground</w:t></w:r></w:hyperlink>"#);
        }
        xml.push_str("</w:p>");
    }
    if landscape {
        xml.push_str(r#"<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1340" w:right="1339" w:bottom="1340" w:left="1339" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>"#);
    } else {
        xml.push_str(r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1273" w:right="1273" w:bottom="1273" w:left="1273" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>"#);
    }
    xml.push_str("</w:body></w:document>");
    let rels = if let Some(address) = address {
        RELS.replace("</Relationships>", &format!(r#"<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="{}" TargetMode="External"/></Relationships>"#, escape(address)))
    } else {
        RELS.to_owned()
    };
    archive(&[
        ("[Content_Types].xml", TYPES.as_bytes()),
        ("_rels/.rels", ROOT.as_bytes()),
        ("word/document.xml", xml.as_bytes()),
        ("word/styles.xml", STYLES.as_bytes()),
        ("word/_rels/document.xml.rels", rels.as_bytes()),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read};

    #[test]
    fn empty_cells_use_the_table_letter_size_and_query_captions_are_italic() {
        let mut file: ResultFile = serde_json::from_str(r#"{"name":"test","caption":"Table 1. Frequency of sort of, kind of over time in Test","columns":["Phrase","Occurrences","Interval"],"rows":[["sort of","21",null]],"record":[["Query","sort of, kind of"]]}"#).unwrap();
        let (widths, size) = table_widths(&file, 9360);
        let mut xml = String::new();
        row(
            &mut xml,
            &file.rows[0],
            (&widths, size, &[false, true, true]),
            false,
            false,
            false,
            false,
        );
        assert!(xml.contains(&format!(
            r#"<w:rPr><w:sz w:val="{size}"/><w:szCs w:val="{size}"/></w:rPr></w:pPr>"#
        )));
        for title in [
            "Frequency",
            "Dispersion",
            "Neighbouring words",
            "Forms",
            "Statistics",
        ] {
            file.caption = format!("Table 1. {title} of sort of, kind of in Test");
            let bytes = docx(&file).unwrap();
            let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
            let mut document = String::new();
            std::io::Read::read_to_string(
                &mut archive.by_name("word/document.xml").unwrap(),
                &mut document,
            )
            .unwrap();
            assert!(document.contains(r#"<w:i/><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">sort of, kind of</w:t>"#));
        }
    }

    #[test]
    fn font_size_uses_the_widest_line_in_half_points() {
        let cells = vec![
            Cell::Text("1".into()),
            Cell::Text("m".repeat(37)),
            Cell::Text("ação".into()),
            Cell::Text("a".into()),
        ];
        let widths = [550, 6105, 1400, 6105];
        let size = line_size(&cells, &widths, false);
        assert_eq!(size, 20);
        let units = advance(&cells[1].text(), false);
        assert!(units * size * 10 <= (widths[1] - 216) * 1000);
        assert!(units * (size + 1) * 10 > (widths[1] - 216) * 1000);
        assert_eq!(advance("ação", false), advance("acao", false));
    }

    #[test]
    fn content_widths_and_alignment() {
        let file: ResultFile = serde_json::from_str(r#"{"name":"test","caption":"Table 1. Dispersion of sort of in British English","columns":["Text","Subcorpus","Occurrences","95% interval"],"rows":[["The Man Who Was Thursday","Fiction","5,722","1.25 to 4.00"],["Kipps","Fiction","< 0.001",""]],"record":[["Query","sort of"]]}"#).unwrap();
        let (widths, _) = table_widths(&file, 9360);
        let total: usize = widths.iter().sum();
        assert!(total <= 9360);
        assert!(widths[0] > widths[2]);
        assert!(widths[0] * 100 <= total * 45 + 100);
        assert_eq!(numeric_columns(&file), vec![false, false, true, true]);
        let mut xml = String::new();
        zip::ZipArchive::new(Cursor::new(docx(&file).unwrap()))
            .unwrap()
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut xml)
            .unwrap();
        assert!(xml.contains(
            r#"<w:b/><w:i/><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">sort of</w:t>"#
        ));
        assert!(xml.contains(r#"<w:jc w:val="right"/>"#));
    }

    #[test]
    fn position_columns_use_landscape_even_for_a_short_window() {
        let file: ResultFile = serde_json::from_str(r#"{"name":"test","caption":"Table 1. Collocates of of in British English","columns":["Collocate","Co-occurrences","G²","L1"],"rows":[["example","7","19.1","5"]],"record":[["Query","of"],["Position","Counts at each position"]]}"#).unwrap();
        let mut xml = String::new();
        zip::ZipArchive::new(Cursor::new(docx(&file).unwrap()))
            .unwrap()
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut xml)
            .unwrap();
        assert!(xml.contains(r#"w:orient="landscape""#));
        assert!(xml.contains(
            r#"<w:b/><w:i/><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">of</w:t>"#
        ));
        let (widths, _) = table_widths(&file, 14160);
        assert!(widths[3] < widths[0]);
    }

    #[test]
    fn concordance_has_numbered_rows_and_separate_sources() {
        let mut file: ResultFile = serde_json::from_str(r#"{"name":"test","caption":"ação & l'œuf","columns":["Line","Left","Node","Right","Text","Licence"],"rows":[[1,"a < b","=a","\uFDD0Speaker 2\uFDD1 c > d","Text.","CC BY 4.0"],[2,"longer context with many words repeated again and again in this particular sentence","=a","short","Other","CC0"]],"record":[["Date","2026-12-29"],["Address of this result","https://example.test/?a=1&b=2"]],"note":"CorpusWright, 29 December 2026.","speakerLabels":true,"concordance":true,"blankNode":true}"#).unwrap();
        let bytes = docx(&file).unwrap();
        assert_eq!(bytes, docx(&file).unwrap());
        let mut xml = String::new();
        zip::ZipArchive::new(Cursor::new(bytes))
            .unwrap()
            .by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut xml)
            .unwrap();
        for expected in [
            "ação &amp; l&apos;œuf",
            "a &lt; b",
            "c &gt; d",
            "________",
            "1. Text. CC BY 4.0",
            "This result in the Playground",
            "CorpusWright, 29 December 2026.",
            r#"w:orient="landscape""#,
            r#"w:color w:val="666666""#,
            "<w:i/>",
        ] {
            assert!(xml.contains(expected), "{expected}");
        }
        assert!(!xml.contains("=a"));
        assert!(!xml.contains("Text.."));
        assert!(!xml.contains("https://example.test/"));
        let table = xml
            .split("<w:tbl>")
            .nth(1)
            .unwrap()
            .split("</w:tbl>")
            .next()
            .unwrap();
        let sizes: std::collections::HashSet<_> = table
            .split("<w:sz w:val=\"")
            .skip(1)
            .map(|s| s.split('"').next().unwrap())
            .collect();
        assert_eq!(sizes.len(), 1);
        let mut relationships = String::new();
        zip::ZipArchive::new(Cursor::new(docx(&file).unwrap()))
            .unwrap()
            .by_name("word/_rels/document.xml.rels")
            .unwrap()
            .read_to_string(&mut relationships)
            .unwrap();
        assert!(relationships.contains("https://example.test/?a=1&amp;b=2"));
        assert!(!xml.contains('\u{fdd0}'));
        assert!(!xml.contains("Date:"));
        file.blank_node = false;
        assert_ne!(
            docx(&file).unwrap(),
            docx(&ResultFile {
                blank_node: true,
                ..file
            })
            .unwrap()
        );
    }
}
