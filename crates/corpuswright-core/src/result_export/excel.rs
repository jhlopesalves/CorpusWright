use super::{Cell, ResultFile, archive::archive, xml::escape};
use std::fmt::Write;

pub const EXCEL_ROWS: usize = 1_048_576;
const EXCEL_COLUMNS: usize = 16_384;
const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#;
const ROOT: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
const WORKBOOK: &str = r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Record" sheetId="2" r:id="rId2"/></sheets></workbook>"#;
const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;
const STYLES: &str = r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#;

fn column(mut i: usize) -> String {
    let mut letters = Vec::new();
    loop {
        letters.push(b'A' + (i % 26) as u8);
        if i < 26 {
            break;
        }
        i = i / 26 - 1;
    }
    letters.reverse();
    String::from_utf8(letters).expect("ASCII column")
}

fn cell(xml: &mut String, value: &Cell, address: &str, style: usize) {
    let style = if style == 0 {
        String::new()
    } else {
        format!(r#" s="{style}""#)
    };
    match value {
        Cell::Text(text) => write!(
            xml,
            r#"<c r="{address}" t="inlineStr"{style}><is><t xml:space="preserve">{}</t></is></c>"#,
            escape(text)
        )
        .unwrap(),
        Cell::Number(n) => write!(xml, r#"<c r="{address}"{style}><v>{n}</v></c>"#).unwrap(),
        Cell::Boolean(b) => write!(
            xml,
            r#"<c r="{address}" t="b"{style}><v>{}</v></c>"#,
            u8::from(*b)
        )
        .unwrap(),
        Cell::Empty => {}
    }
}

fn sheet(
    rows: impl IntoIterator<Item = Vec<Cell>>,
    widths: &[usize],
    freeze: bool,
    concordance: bool,
) -> String {
    let mut xml = String::from(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">"#,
    );
    if freeze {
        xml.push_str(
            r#"<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>"#,
        );
    }
    xml.push_str("</sheetView></sheetViews><cols>");
    for (i, width) in widths.iter().enumerate() {
        write!(
            xml,
            r#"<col min="{}" max="{}" width="{}" customWidth="1"/>"#,
            i + 1,
            i + 1,
            width
        )
        .unwrap();
    }
    xml.push_str("</cols><sheetData>");
    let mut length = 0;
    for (i, row) in rows.into_iter().enumerate() {
        length = i + 1;
        write!(xml, r#"<row r="{}">"#, i + 1).unwrap();
        for (j, value) in row.iter().enumerate() {
            cell(
                &mut xml,
                value,
                &format!("{}{}", column(j), i + 1),
                if freeze && i == 0 {
                    1
                } else if concordance && j == 1 {
                    2
                } else if concordance && j == 2 {
                    3
                } else {
                    0
                },
            );
        }
        xml.push_str("</row>");
    }
    xml.push_str("</sheetData>");
    if freeze {
        write!(
            xml,
            r#"<autoFilter ref="A1:{}{length}"/>"#,
            column(widths.len() - 1)
        )
        .unwrap();
    }
    xml.push_str("</worksheet>");
    xml
}

pub fn xlsx(file: &ResultFile) -> Result<Vec<u8>, String> {
    file.validate()?;
    if file.rows.len() >= EXCEL_ROWS || file.columns.len() > EXCEL_COLUMNS {
        return Err("The result exceeds Excel's limits. CSV has no worksheet limit.".into());
    }
    let header = file.columns.iter().cloned().map(Cell::Text).collect();
    let mut widths: Vec<usize> = file.columns.iter().map(|h| h.chars().count() + 4).collect();
    for row in &file.rows {
        for (width, cell) in widths.iter_mut().zip(row) {
            let text = cell.text();
            *width = (*width).max(
                text.lines()
                    .map(|line| line.chars().count() + 2)
                    .max()
                    .unwrap_or(0),
            );
        }
    }
    for (j, width) in widths.iter_mut().enumerate() {
        *width = (*width).clamp(
            10,
            if file.concordance && matches!(j, 1 | 3) {
                80
            } else {
                48
            },
        );
    }
    let rows = std::iter::once(header).chain(file.rows.iter().cloned());
    let data = sheet(rows, &widths, true, file.concordance);
    let record = sheet(
        file.record
            .iter()
            .map(|(k, v)| vec![Cell::Text(k.clone()), Cell::Text(v.clone())]),
        &[34, 100],
        false,
        false,
    );
    archive(&[
        ("[Content_Types].xml", TYPES.as_bytes()),
        ("_rels/.rels", ROOT.as_bytes()),
        ("xl/workbook.xml", WORKBOOK.as_bytes()),
        ("xl/_rels/workbook.xml.rels", RELS.as_bytes()),
        ("xl/styles.xml", STYLES.as_bytes()),
        ("xl/worksheets/sheet1.xml", data.as_bytes()),
        ("xl/worksheets/sheet2.xml", record.as_bytes()),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read};

    #[test]
    fn contexts_have_distinct_alignment_and_bounded_widths() {
        let file: ResultFile = serde_json::from_str(r#"{"name":"test","caption":"","columns":["line","left","node","right"],"rows":[[1,"long left context","query","right"]],"record":[],"concordance":true}"#).unwrap();
        let bytes = xlsx(&file).unwrap();
        let mut data = String::new();
        zip::ZipArchive::new(Cursor::new(bytes))
            .unwrap()
            .by_name("xl/worksheets/sheet1.xml")
            .unwrap()
            .read_to_string(&mut data)
            .unwrap();
        assert!(data.contains(r#"<c r="B2" t="inlineStr" s="2">"#));
        assert!(data.contains(r#"<c r="C2" t="inlineStr" s="3">"#));
        assert!(data.contains(r#"<col min="2" max="2" width="19""#));
        assert!(data.contains(r#"<autoFilter ref="A1:D2"/>"#));
    }

    #[test]
    fn numeric_and_text_cells_and_blank_are_distinct() {
        let file: ResultFile = serde_json::from_str(r#"{"name":"test","caption":"","columns":["word","count","empty"],"rows":[["=a",7,null],["1-2",0,0.1234567890123456],["true",1,"l'œuf & < > \"ação\""]],"record":[["Corpus","British English"]]}"#).unwrap();
        let bytes = xlsx(&file).unwrap();
        assert_eq!(bytes, xlsx(&file).unwrap());
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut data = String::new();
        zip.by_name("xl/worksheets/sheet1.xml")
            .unwrap()
            .read_to_string(&mut data)
            .unwrap();
        assert!(data.contains(r#"<c r="A2" t="inlineStr"><is><t xml:space="preserve">=a</t>"#));
        assert!(data.contains(r#"<c r="B2"><v>7</v></c>"#));
        assert!(!data.contains(r#"r="C2""#));
        assert!(data.contains("0.1234567890123456"));
        assert!(data.contains("l&apos;œuf &amp; &lt; &gt; &quot;ação&quot;"));
        assert!(data.contains(r#"state="frozen""#));
        assert!(data.contains(r#"<autoFilter ref="A1:C4"/>"#));
        assert_eq!(column(26), "AA");
        assert_eq!(column(16383), "XFD");
    }
}
