use super::{Cell, ResultFile};

/// RFC 4180 records, with the same unrounded values as the workbook.
pub fn csv(file: &ResultFile) -> Result<Vec<u8>, String> {
    file.validate()?;
    let mut writer = csv::WriterBuilder::new()
        .terminator(csv::Terminator::CRLF)
        .from_writer(Vec::new());
    writer
        .write_record(&file.columns)
        .map_err(|e| e.to_string())?;
    for row in &file.rows {
        writer
            .write_record(row.iter().map(Cell::text))
            .map_err(|e| e.to_string())?;
    }
    writer.into_inner().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_preserves_values_and_quotes() {
        let file: ResultFile = serde_json::from_str(r#"{
            "name":"test","caption":"","columns":["word","count","value","missing"],
            "rows":[["1-2",8,0.1234567890123456,null],["=a",0,1,"true"],["ação, l'œuf \"oui\"\nnext",2,0,false]],
            "record":[["Corpus","British English"]]
        }"#).unwrap();
        let bytes = csv(&file).unwrap();
        assert!(!bytes.starts_with(&[0xef, 0xbb, 0xbf]));
        let mut reader = csv::Reader::from_reader(bytes.as_slice());
        for (i, row) in reader.records().enumerate() {
            assert_eq!(
                row.unwrap().iter().collect::<Vec<_>>(),
                file.rows[i].iter().map(Cell::text).collect::<Vec<_>>()
            );
        }
        assert_eq!(file.record_text(), "Corpus: British English\n");
    }
}
