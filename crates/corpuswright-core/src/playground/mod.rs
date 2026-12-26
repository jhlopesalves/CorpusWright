//! Reads the published corpus package without relying on a host filesystem.
use crate::corpus::{DocumentRecord, DocumentType};
use crate::support::hash::sha256_hex;
use crate::text::speaker_labels::mark_ranges;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::io::{Cursor, Read};
use std::path::PathBuf;
use zip::ZipArchive;

const MAX_ENTRIES: usize = 100_000;
const MAX_UNCOMPRESSED_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TextCredit {
    pub file: String,
    pub subcorpus: String,
    pub title: String,
    pub author: String,
    pub date: String,
    pub source: String,
    pub licence: String,
    pub link: String,
    pub credit: String,
    pub processing: String,
}

/// A speaker label declared by the package: the beginning of a line that is shown and not counted.
#[derive(Debug, Deserialize)]
struct DeclaredLabel {
    file: String,
    /// From 1.
    line: usize,
    label: String,
}

pub struct PackagedText {
    pub record: DocumentRecord,
    /// The text, with the labels that the package declares between marks.
    pub text: String,
    pub credit: TextCredit,
}

pub struct CorpusPackage {
    pub metadata: Value,
    pub texts: Vec<PackagedText>,
    pub sha256: String,
}

impl CorpusPackage {
    pub fn read(bytes: &[u8]) -> Result<Self, String> {
        let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
        if archive.len() > MAX_ENTRIES {
            return Err("Corpus package contains too many entries.".into());
        }
        let mut total = 0u64;
        let mut paths = HashSet::new();
        let mut contents = BTreeMap::new();
        for i in 0..archive.len() {
            let file = archive.by_index(i).map_err(|e| e.to_string())?;
            let name = file.name().map_err(|e| e.to_string())?.into_owned();
            if file.enclosed_name().is_none()
                || name.contains('\\')
                || name
                    .split('/')
                    .any(|p| p.is_empty() || p == "." || p == "..")
                || !paths.insert(name.clone())
            {
                return Err("Unsafe or repeated corpus package path.".into());
            }
            if file.is_dir() {
                return Err("Unexpected directory in corpus package.".into());
            }
            total = total
                .checked_add(file.size())
                .ok_or("Corpus package size overflow.")?;
            if total > MAX_UNCOMPRESSED_BYTES {
                return Err("Corpus package exceeds its extraction limit.".into());
            }
            if name.starts_with("texts/")
                || matches!(name.as_str(), "corpus.json" | "texts.csv" | "labels.csv")
            {
                let expected = file.size();
                let mut data = Vec::new();
                file.take(expected + 1)
                    .read_to_end(&mut data)
                    .map_err(|e| e.to_string())?;
                if data.len() as u64 != expected {
                    return Err("Corpus package entry size mismatch.".into());
                }
                contents.insert(name, data);
            }
        }
        if !paths.contains("NOTICE.txt") {
            return Err("Missing corpus licence notice.".into());
        }
        let metadata: Value = serde_json::from_slice(
            &contents
                .remove("corpus.json")
                .ok_or("Missing corpus.json.")?,
        )
        .map_err(|e| e.to_string())?;
        if metadata["format"].as_u64() != Some(1) || metadata["status"].as_str() != Some("ready") {
            return Err("Unsupported corpus package.".into());
        }
        let credits = contents.remove("texts.csv").ok_or("Missing texts.csv.")?;
        let mut labels = read_labels(contents.remove("labels.csv").unwrap_or_default())?;
        let mut texts = Vec::new();
        let mut reader = csv::Reader::from_reader(credits.as_slice());
        for row in reader.deserialize::<TextCredit>() {
            let credit = row.map_err(|e| e.to_string())?;
            if credit.credit.trim().is_empty()
                || credit.licence.trim().is_empty()
                || !credit.file.starts_with("texts/")
            {
                return Err("Missing text attribution or invalid text path.".into());
            }
            let data = contents
                .remove(&credit.file)
                .ok_or("A listed corpus text is missing.")?;
            let size_bytes = data.len() as u64;
            let mut text = String::from_utf8(data).map_err(|e| e.to_string())?;
            if let Some(declared) = labels.remove(&credit.file) {
                text = mark_declared(&text, &declared)?;
            }
            let path = PathBuf::from(&credit.file);
            texts.push(PackagedText {
                record: DocumentRecord {
                    source_path: path.clone(),
                    relative_path: path,
                    document_type: DocumentType::Text,
                    size_bytes,
                    extraction_route: None,
                    pdf_profile: None,
                    ocr_quality: None,
                },
                text,
                credit,
            });
        }
        if !labels.is_empty() {
            return Err("A speaker label names a text that is not in the package.".into());
        }
        if !contents.is_empty()
            || texts.is_empty()
            || metadata["texts"].as_u64() != Some(texts.len() as u64)
        {
            return Err("Corpus package text inventory mismatch.".into());
        }
        texts.sort_by(|a, b| a.credit.file.cmp(&b.credit.file));
        Ok(Self {
            metadata,
            texts,
            sha256: sha256_hex(bytes),
        })
    }
}

fn read_labels(csv: Vec<u8>) -> Result<BTreeMap<String, Vec<DeclaredLabel>>, String> {
    let mut labels = BTreeMap::<String, Vec<DeclaredLabel>>::new();
    for row in csv::Reader::from_reader(csv.as_slice()).deserialize::<DeclaredLabel>() {
        let label = row.map_err(|e| e.to_string())?;
        labels.entry(label.file.clone()).or_default().push(label);
    }
    Ok(labels)
}

/// Every declared label has to begin the line that it names.
fn mark_declared(text: &str, declared: &[DeclaredLabel]) -> Result<String, String> {
    let mut starts = Vec::new();
    let mut start = 0;
    for line in text.split('\n') {
        starts.push((start, line));
        start += line.len() + 1;
    }
    let mut ranges = Vec::with_capacity(declared.len());
    for label in declared {
        let found = label
            .line
            .checked_sub(1)
            .and_then(|index| starts.get(index))
            .filter(|(_, line)| !label.label.is_empty() && line.starts_with(&label.label));
        let Some((start, _)) = found else {
            return Err("A speaker label does not match its text.".into());
        };
        ranges.push((*start, start + label.label.len()));
    }
    ranges.sort_unstable();
    if ranges.windows(2).any(|pair| pair[1].0 < pair[0].1) {
        return Err("A line of the corpus package has two speaker labels.".into());
    }
    Ok(mark_ranges(text, &ranges))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::ZipWriter;
    use zip::write::FileOptions;

    fn fixture(csv: &str, extras: &[(&str, &str)]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut zip = ZipWriter::new(Cursor::new(&mut bytes));
        let opts: FileOptions<'_, '_, ()> = FileOptions::default();
        for (path, contents) in [
            (
                "corpus.json",
                r#"{"format":1,"id":"fixture","status":"ready","language":"en","texts":1}"#,
            ),
            ("NOTICE.txt", "Invented texts."),
            ("texts.csv", csv),
            ("texts/letters/one.txt", "A café in the town."),
        ]
        .into_iter()
        .chain(extras.iter().copied())
        {
            zip.start_file(path, opts).unwrap();
            zip.write_all(contents.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        bytes
    }

    const HEADER: &str =
        "file,subcorpus,title,author,date,source,licence,words,link,credit,processing\n";
    const ROW: &str = "texts/letters/one.txt,Letters,One,,,,CC0,5,,Invented,\n";

    #[test]
    fn package_identity_uses_relative_paths_and_credits() {
        let bytes = fixture(&format!("{HEADER}{ROW}"), &[]);
        let package = CorpusPackage::read(&bytes).unwrap();
        assert_eq!(package.sha256, sha256_hex(&bytes));
        assert_eq!(package.texts.len(), 1);
        assert_eq!(
            package.texts[0].record.source_path,
            PathBuf::from("texts/letters/one.txt")
        );
        assert_eq!(package.texts[0].credit.title, "One");
        assert_eq!(package.texts[0].text, "A café in the town.");
    }

    #[test]
    fn declared_labels_are_marked_and_have_to_match_their_line() {
        let read = |labels: &str| {
            CorpusPackage::read(&fixture(
                &format!("{HEADER}{ROW}"),
                &[("labels.csv", &format!("file,line,label\n{labels}"))],
            ))
            .map(|package| package.texts[0].text.clone())
        };
        assert_eq!(
            read("texts/letters/one.txt,1,A café\n").unwrap(),
            "\u{FDD0}A café\u{FDD1} in the town."
        );
        for wrong in [
            "texts/letters/one.txt,2,A\n",
            "texts/letters/one.txt,1,B\n",
            "texts/letters/one.txt,0,A\n",
            "texts/letters/one.txt,1,A\ntexts/letters/one.txt,1,A\n",
            "texts/letters/two.txt,1,A\n",
        ] {
            assert!(read(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn package_refuses_unlisted_text_and_missing_credit() {
        assert!(
            CorpusPackage::read(&fixture(
                &format!("{HEADER}{ROW}"),
                &[("texts/hidden.txt", "Held")]
            ))
            .is_err()
        );
        assert!(
            CorpusPackage::read(&fixture(
                &format!("{HEADER}{}", ROW.replace("Invented", "")),
                &[]
            ))
            .is_err()
        );
    }
}
