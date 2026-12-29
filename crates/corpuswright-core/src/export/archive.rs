//! An export or a project as one `.zip` file, for a place that has no folders to write in.

use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{DateTime, ZipWriter};

/// A `.zip` file in memory, with everything in one folder.
pub struct ExportArchive {
    zip: ZipWriter<Cursor<Vec<u8>>>,
    folder: String,
    options: SimpleFileOptions,
}

impl ExportArchive {
    /// `folder` ends with the time of the export, as `_YYYYMMDD_HHMMSS`, and its files have it too.
    pub fn new(folder: &str) -> Self {
        Self::dated(folder, folder)
    }

    /// The same with a folder of any name, and the time beside it as `YYYYMMDD_HHMMSS`.
    pub fn dated(folder: &str, time: &str) -> Self {
        let options = match time_of(time) {
            Some(time) => SimpleFileOptions::default().last_modified_time(time),
            None => SimpleFileOptions::default(),
        };
        Self {
            zip: ZipWriter::new(Cursor::new(Vec::new())),
            folder: folder.to_string(),
            options,
        }
    }

    pub fn add(&mut self, path: &Path, contents: &[u8]) -> Result<(), String> {
        // The names inside a `.zip` file have the same separator everywhere.
        let mut name = self.folder.clone();
        for part in path {
            name.push('/');
            name.push_str(&part.to_string_lossy());
        }
        self.zip
            .start_file(name, self.options)
            .map_err(|error| error.to_string())?;
        self.zip
            .write_all(contents)
            .map_err(|error| error.to_string())
    }

    pub fn finish(self) -> Result<Vec<u8>, String> {
        self.zip
            .finish()
            .map(Cursor::into_inner)
            .map_err(|error| error.to_string())
    }
}

fn time_of(folder: &str) -> Option<DateTime> {
    let mut parts = folder.rsplitn(3, '_');
    let (time, date) = (parts.next()?, parts.next()?);
    if time.len() != 6 || date.len() != 8 {
        return None;
    }
    let number = |text: &str, from: usize, to: usize| text.get(from..to)?.parse::<u16>().ok();
    let small = |text: &str, from: usize| number(text, from, from + 2)?.try_into().ok();
    DateTime::from_date_and_time(
        number(date, 0, 4)?,
        small(date, 4)?,
        small(date, 6)?,
        small(time, 0)?,
        small(time, 2)?,
        small(time, 4)?,
    )
    .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn keeps_names_contents_and_the_time_of_the_export() {
        let mut archive = ExportArchive::new("Café_corpuswright_processed_20261228_113005");
        archive
            .add(&Path::new("texts").join("ação.txt"), "Olá".as_bytes())
            .unwrap();
        archive.add(Path::new("README.txt"), b"").unwrap();
        let bytes = archive.finish().unwrap();

        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert_eq!(zip.len(), 2);
        let mut text = zip
            .by_name("Café_corpuswright_processed_20261228_113005/texts/ação.txt")
            .unwrap();
        let time = text.last_modified().unwrap();
        assert_eq!((time.year(), time.month(), time.day()), (2026, 12, 28));
        assert_eq!((time.hour(), time.minute(), time.second()), (11, 30, 4));
        let mut contents = String::new();
        text.read_to_string(&mut contents).unwrap();
        assert_eq!(contents, "Olá");
    }

    #[test]
    fn a_folder_without_a_time_is_no_fault() {
        assert!(time_of("corpus").is_none());
        assert!(time_of("corpus_20261399_996161").is_none());
    }
}
