use std::io::{Cursor, Write};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

pub(super) fn archive(parts: &[(&str, &[u8])]) -> Result<Vec<u8>, String> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .last_modified_time(zip::DateTime::default());
    for (name, data) in parts {
        writer
            .start_file(*name, options)
            .map_err(|e| e.to_string())?;
        writer.write_all(data).map_err(|e| e.to_string())?;
    }
    writer
        .finish()
        .map(|cursor| cursor.into_inner())
        .map_err(|e| e.to_string())
}

pub fn csv_archive(file: &super::ResultFile) -> Result<Vec<u8>, String> {
    let csv = super::csv(file)?;
    let record = file.record_text();
    archive(&[
        (&format!("{}.csv", file.name), &csv),
        (&format!("{}-record.txt", file.name), record.as_bytes()),
    ])
}
