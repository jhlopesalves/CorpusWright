//! A project as one `.zip` file, to be kept and to be carried to another computer.
//!
//! The file has one folder with the texts and the same readable JSON files as the folder of a
//! project. The paths in them are relative to the project and have the separator `/`, so that the
//! file unpacks into a project on any system.
//!
//! A file that is opened can come from anywhere, and it may also be the folder of a desktop project
//! that somebody compressed by hand. Nothing in it is believed: every name is checked before a text
//! is read, only the records and the texts of the project are read, and what they take is limited.

use super::manifest::{
    MANIFEST_FILE, PREPARATION_UPGRADE_FILE, PROJECT_DIR, REPEATED_ARTIFACTS_FILE,
    manifest_path_for_root, read_manifest,
};
use super::settings::SETTINGS_FILE;
use super::sources::{
    ProjectSource, ProjectSourceKind, ProjectSourceManifest, ProjectSourceStatus,
    SOURCE_MANIFEST_FILE, id_inside_project, is_windows_path, load_project_source_manifest,
};
use crate::export::archive::ExportArchive;
use crate::preparation::exclusions::{EXCLUSIONS_FILE, PreparationExclusionSet};
use crate::support::fs;
use crate::support::steps::Pace;
use serde::de::DeserializeOwned;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;
use zip::ZipArchive;
use zip::result::ZipError;

/// The folder of the texts in a project that was opened from a file.
const TEXTS_DIR: &str = "sources";
/// The records of the decisions, which go into the file as they are.
const DECISIONS: [&str; 3] = [SETTINGS_FILE, EXCLUSIONS_FILE, REPEATED_ARTIFACTS_FILE];

/// The folder of a desktop project may hold exports and extracted texts, which are not read.
const MOST_ENTRIES: u64 = 50_000;
const MOST_DIRECTORY_BYTES: u64 = 32 * 1024 * 1024;
const MOST_RECORD_BYTES: u64 = 32 * 1024 * 1024;

const NOT_A_ZIP: &str = "The file is damaged, or it is not a .zip file.";

/// How much text a project may have to be opened from a file.
#[derive(Debug, Clone, Copy)]
pub struct ProjectFileLimits {
    pub texts: usize,
    pub bytes: u64,
}

/// A project that was read from a file and is not anywhere yet.
#[derive(Debug, Default)]
pub struct ProjectFromFile {
    files: Vec<(PathBuf, Vec<u8>)>,
    /// The PDF files of the project, which are left out where they cannot be opened.
    pub pdf_files: Vec<String>,
}

/// Write the project of a folder into one file. `folder` is the name of the folder inside, and
/// `time` is the local time as `YYYYMMDD_HHMMSS`.
pub async fn write_project_file(
    root: &Path,
    folder: &str,
    time: &str,
    mut report: impl FnMut(usize, usize),
    pace: &impl Pace,
) -> Result<Vec<u8>, String> {
    let mut manifest = read_manifest(&manifest_path_for_root(root))?;
    manifest
        .source_roots
        .retain(|path| *path == manifest.root_path);
    for path in &mut manifest.source_roots {
        *path = PathBuf::from(".");
    }
    manifest.root_path = PathBuf::from(".");

    let mut inventory = load_project_source_manifest(root)?;
    // The desktop keeps the record of a file that it could not open.
    inventory
        .sources
        .retain(|source| source.status != ProjectSourceStatus::Failed || fs::is_file(&source.path));
    let mut texts = Vec::with_capacity(inventory.sources.len());
    for source in &mut inventory.sources {
        let relative = source
            .path
            .strip_prefix(root)
            .map_err(|_| format!("{} is outside the folder of the project.", source.file_name))?;
        let name = relative
            .iter()
            .map(|part| part.to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        texts.push(std::mem::replace(&mut source.path, PathBuf::from(name)));
    }

    // The decisions are taken together, before the texts, which do not change.
    let metadata = root.join(PROJECT_DIR);
    let mut records = vec![
        (MANIFEST_FILE, to_json(&manifest)?),
        (SOURCE_MANIFEST_FILE, to_json(&inventory)?),
    ];
    for name in DECISIONS {
        match fs::read(&metadata.join(name)) {
            Ok(bytes) => records.push((name, bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Could not read {name}: {error}")),
        }
    }

    let mut archive = ExportArchive::dated(folder, time);
    for (name, bytes) in records {
        archive.add(&Path::new(PROJECT_DIR).join(name), &bytes)?;
    }
    let total = texts.len();
    for (done, (path, source)) in texts.iter().zip(&inventory.sources).enumerate() {
        report(done, total);
        pace.pause().await;
        let bytes = fs::read(path)
            .map_err(|error| format!("Could not read {}: {error}", source.path.display()))?;
        archive.add(&source.path, &bytes)?;
    }
    report(total, total);
    archive.finish()
}

/// Read a project from a file. Nothing is written: [`ProjectFromFile::write`] does it when all of
/// the project has been read.
pub async fn read_project_file(
    mut file: impl Read + Seek,
    limits: ProjectFileLimits,
    mut report: impl FnMut(usize, usize),
    pace: &impl Pace,
) -> Result<ProjectFromFile, String> {
    check_directory(&mut file)?;
    let mut archive = Archive::open(file)?;

    // The records come first. They say which of the other files are texts.
    let manifest: serde_json::Value = archive.record(MANIFEST_FILE)?.ok_or(NOT_A_ZIP)?;
    let mut inventory: ProjectSourceManifest =
        archive.record(SOURCE_MANIFEST_FILE)?.unwrap_or_default();
    let mut decisions = Vec::new();
    for name in [
        SETTINGS_FILE,
        REPEATED_ARTIFACTS_FILE,
        PREPARATION_UPGRADE_FILE,
    ] {
        if let Some(bytes) = archive.record_bytes(name)? {
            decisions.push((name, bytes));
        }
    }
    let exclusions: Option<PreparationExclusionSet> = archive.record(EXCLUSIONS_FILE)?;

    let mut project = ProjectFromFile::default();
    let mut left_out = HashSet::new();
    let texts = locate_texts(&archive.entries, former_root(&manifest), &inventory.sources);
    let mut found = Vec::with_capacity(inventory.sources.len());
    let mut missing = Vec::new();
    for (source, text) in std::mem::take(&mut inventory.sources)
        .into_iter()
        .zip(texts)
    {
        if source.kind == ProjectSourceKind::Pdf {
            project.pdf_files.push(text.unwrap_or(source.file_name));
            left_out.insert(source.id);
        } else if source.kind == ProjectSourceKind::Unknown {
            left_out.insert(source.id);
        } else if let Some(text) = text {
            found.push((source, text));
        } else if source.status == ProjectSourceStatus::Failed {
            left_out.insert(source.id);
        } else {
            missing.push(source.file_name);
        }
    }
    if let Some(first) = missing.first() {
        return Err(match missing.len() {
            1 => format!("A text of the project is not in the file: {first}."),
            count => {
                format!("{count} texts of the project are not in the file. The first is {first}.")
            }
        });
    }
    if found.is_empty() && !project.pdf_files.is_empty() {
        return Err(
            "The project has only PDF files. PDF files are supported in the desktop application."
                .into(),
        );
    }
    let declared = found
        .iter()
        .map(|(_, text)| archive.entries[text].size)
        .fold(0u64, u64::saturating_add);
    if found.len() > limits.texts || declared > limits.bytes {
        return Err(format!(
            "The project exceeds the limit of {} or {}: {}, {}.",
            megabytes(limits.bytes),
            files(limits.texts),
            files(found.len()),
            megabytes(declared)
        ));
    }

    // Every text goes into the folder of the texts, with the folders that it had.
    let inside = found
        .iter()
        .all(|(_, text)| text.starts_with(&format!("{TEXTS_DIR}/")));
    let total = found.len();
    let mut new_ids = HashMap::with_capacity(total);
    for (done, (mut source, text)) in found.into_iter().enumerate() {
        report(done, total);
        pace.pause().await;
        let bytes = archive.read(&text)?;
        let path = PathBuf::from(if inside {
            text
        } else {
            format!("{TEXTS_DIR}/{text}")
        });
        let id = id_inside_project(&path);
        let previous_id = std::mem::replace(&mut source.id, id.clone());
        if new_ids.insert(previous_id.clone(), id).is_some() {
            return Err(format!(
                "{PROJECT_DIR}/{SOURCE_MANIFEST_FILE} is damaged: {} is there twice.",
                source.file_name
            ));
        }
        if let Some(decision) = source.file_intake.as_mut()
            && let Some(entry) = decision.suspended_exclusion.as_mut()
        {
            if !decision.set_aside || entry.source_id != previous_id {
                return Err(format!(
                    "{PROJECT_DIR}/{SOURCE_MANIFEST_FILE} is damaged: {}.",
                    source.file_name
                ));
            }
            let mut checked = PreparationExclusionSet {
                entries: vec![entry.clone()],
                ..Default::default()
            };
            checked.canonicalise()?;
            entry.source_id.clone_from(&source.id);
        }
        source.path = path.clone();
        inventory.sources.push(source);
        project.files.push((path, bytes));
    }
    report(total, total);

    let record = |name: &str| Path::new(PROJECT_DIR).join(name);
    let mut manifest = manifest;
    if let Some(manifest) = manifest.as_object_mut() {
        manifest.insert("root_path".into(), ".".into());
        manifest.insert("source_roots".into(), serde_json::json!([]));
    }
    project
        .files
        .push((record(MANIFEST_FILE), to_json(&manifest)?));
    project
        .files
        .push((record(SOURCE_MANIFEST_FILE), to_json(&inventory)?));
    if let Some(mut exclusions) = exclusions {
        exclusions
            .entries
            .retain(|entry| !left_out.contains(&entry.source_id));
        for entry in &mut exclusions.entries {
            if let Some(id) = new_ids.get(&entry.source_id) {
                entry.source_id.clone_from(id);
            }
        }
        project
            .files
            .push((record(EXCLUSIONS_FILE), to_json(&exclusions)?));
    }
    for (name, bytes) in decisions {
        project.files.push((record(name), bytes));
    }
    Ok(project)
}

impl ProjectFromFile {
    /// Write the project into a folder that has none.
    pub fn write(self, root: &Path) -> Result<(), String> {
        if fs::exists(&root.join(PROJECT_DIR)) {
            return Err("This folder already contains a CorpusWright project.".into());
        }
        for (path, bytes) in self.files {
            let path = root.join(path);
            if let Some(folder) = path.parent() {
                fs::create_dir_all(folder)
                    .map_err(|error| format!("Could not create {}: {error}", folder.display()))?;
            }
            fs::write(&path, &bytes)
                .map_err(|error| format!("Could not write {}: {error}", path.display()))?;
        }
        Ok(())
    }
}

fn to_json(value: &impl serde::Serialize) -> Result<Vec<u8>, String> {
    serde_json::to_vec_pretty(value)
        .map_err(|error| format!("Could not serialise the project: {error}"))
}

fn megabytes(bytes: u64) -> String {
    let tenths = bytes.div_ceil(100_000);
    match tenths % 10 {
        0 => format!("{} MB", tenths / 10),
        rest => format!("{}.{rest} MB", tenths / 10),
    }
}

fn files(count: usize) -> String {
    let digits = count.to_string();
    let grouped = digits
        .bytes()
        .enumerate()
        .flat_map(|(at, digit)| {
            let comma = at > 0 && (digits.len() - at).is_multiple_of(3);
            comma.then_some(',').into_iter().chain([char::from(digit)])
        })
        .collect::<String>();
    format!("{grouped} {}", if count == 1 { "file" } else { "files" })
}

/// Look at the end of the file, where a `.zip` file says how much it has, before anything that it
/// says is read.
fn check_directory(file: &mut (impl Read + Seek)) -> Result<(), String> {
    /// The length of the last record, and the longest comment after it.
    const RECORD: usize = 22;
    const TAIL: u64 = 22 + 65_535;
    let refused = |_| NOT_A_ZIP.to_string();
    let length = file.seek(SeekFrom::End(0)).map_err(refused)?;
    file.seek(SeekFrom::Start(length.saturating_sub(TAIL)))
        .map_err(refused)?;
    let mut tail = Vec::new();
    (&mut *file)
        .take(TAIL)
        .read_to_end(&mut tail)
        .map_err(refused)?;
    file.seek(SeekFrom::Start(0)).map_err(refused)?;
    // The record and its comment reach the end. A Word file in a file that was cut has one too, and
    // does not reach it.
    let at = (0..=tail.len().saturating_sub(RECORD))
        .rev()
        .find(|&at| {
            tail[at..].starts_with(b"PK\x05\x06")
                && tail.len() - at >= RECORD
                && tail.len() - at - RECORD
                    == usize::from(u16::from_le_bytes([tail[at + 20], tail[at + 21]]))
        })
        .ok_or(NOT_A_ZIP)?;
    let entries = u16::from_le_bytes([tail[at + 10], tail[at + 11]]);
    let bytes = u32::from_le_bytes([tail[at + 12], tail[at + 13], tail[at + 14], tail[at + 15]]);
    if u64::from(entries) > MOST_ENTRIES || u64::from(bytes) > MOST_DIRECTORY_BYTES {
        return Err(too_many_entries());
    }
    Ok(())
}

fn too_many_entries() -> String {
    format!(
        "The .zip file exceeds the limit of {}.",
        files(MOST_ENTRIES as usize)
    )
}

struct Entry {
    index: usize,
    size: u64,
    link: bool,
}

/// A `.zip` file with one project, whose entries are named from the folder of the project.
struct Archive<R> {
    zip: ZipArchive<R>,
    entries: BTreeMap<String, Entry>,
    /// Names that two entries have.
    doubled: HashSet<String>,
}

impl<R: Read + Seek> Archive<R> {
    fn open(file: R) -> Result<Self, String> {
        let zip = ZipArchive::new(file).map_err(|_| NOT_A_ZIP.to_string())?;
        if zip.len() as u64 > MOST_ENTRIES {
            return Err(too_many_entries());
        }
        let mut names = Vec::with_capacity(zip.len());
        for index in 0..zip.len() {
            let entry = zip
                .by_index_data(index)
                .map_err(|_| NOT_A_ZIP.to_string())?;
            let name = safe_name(&decoded_name(entry.name_raw()))?;
            if !entry.is_dir() {
                names.push((
                    name,
                    Entry {
                        index,
                        size: entry.size(),
                        link: entry.is_symlink(),
                    },
                ));
            }
        }
        let manifest = format!("{PROJECT_DIR}/{MANIFEST_FILE}");
        let mut folders = names.iter().filter_map(|(name, _)| {
            let folder = name.strip_suffix(&manifest)?;
            (folder.is_empty() || folder.ends_with('/')).then(|| folder.to_string())
        });
        let folder = folders
            .next()
            .ok_or("The file does not contain a CorpusWright project.")?;
        if folders.next().is_some() {
            return Err("The file contains more than one project.".into());
        }
        let mut entries = BTreeMap::new();
        let mut doubled = HashSet::new();
        for (name, entry) in names {
            if let Some(name) = name.strip_prefix(&folder)
                && entries.insert(name.to_string(), entry).is_some()
            {
                doubled.insert(name.to_string());
            }
        }
        Ok(Self {
            zip,
            entries,
            doubled,
        })
    }

    fn record_bytes(&mut self, name: &str) -> Result<Option<Vec<u8>>, String> {
        let name = format!("{PROJECT_DIR}/{name}");
        match self.entries.get(&name) {
            None => Ok(None),
            Some(entry) if entry.size > MOST_RECORD_BYTES => Err(format!(
                "{name} exceeds the limit of {}.",
                megabytes(MOST_RECORD_BYTES)
            )),
            Some(_) => self.read(&name).map(Some),
        }
    }

    fn record<T: DeserializeOwned>(&mut self, name: &str) -> Result<Option<T>, String> {
        self.record_bytes(name)?
            .map(|bytes| {
                serde_json::from_slice(&bytes)
                    .map_err(|error| format!("{PROJECT_DIR}/{name} is damaged: {error}"))
            })
            .transpose()
    }

    /// The contents of one entry, and never more of them than it declares.
    fn read(&mut self, name: &str) -> Result<Vec<u8>, String> {
        let entry = &self.entries[name];
        if self.doubled.contains(name) {
            return Err(format!("The file contains {name} twice."));
        }
        if entry.link {
            return Err(format!("{name} is a link to another file."));
        }
        let size = entry.size;
        let damaged = |_| format!("{name} is damaged in the file.");
        let contents = self
            .zip
            .by_index(entry.index)
            .map_err(|error| match error {
                ZipError::UnsupportedArchive(ZipError::PASSWORD_REQUIRED) => {
                    "The file is protected by a password.".to_string()
                }
                ZipError::CompressionMethodNotSupported(_) | ZipError::UnsupportedArchive(_) => {
                    format!("{name} has a form of compression that is not supported.")
                }
                _ => damaged(()),
            })?;
        let mut bytes = Vec::new();
        contents
            .take(size + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| damaged(()))?;
        if bytes.len() as u64 != size {
            return Err(damaged(()));
        }
        Ok(bytes)
    }
}

/// The letters of code page 850 from 0x80, in which Windows writes names of Western Europe and
/// Brazil that have no mark of UTF-8.
const CODE_PAGE_850: &str = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u{ad}±‗¾¶§÷¸°¨·¹³²■\u{a0}";

fn decoded_name(raw: &[u8]) -> String {
    match std::str::from_utf8(raw) {
        Ok(name) => name.to_string(),
        Err(_) => {
            let high = CODE_PAGE_850.chars().collect::<Vec<_>>();
            raw.iter()
                .map(|&byte| match byte {
                    0..=0x7f => char::from(byte),
                    _ => high[usize::from(byte) - 0x80],
                })
                .collect()
        }
    }
}

/// The name with `/` between its parts. No name may lead out of the file.
fn safe_name(name: &str) -> Result<String, String> {
    let unix = name.replace('\\', "/");
    let mut parts = Vec::new();
    for part in unix.split('/') {
        match part {
            "" | "." => {}
            ".." => return Err(outside(name)),
            part => parts.push(part),
        }
    }
    if unix.starts_with('/') || is_windows_path(name) || name.contains('\0') {
        return Err(outside(name));
    }
    Ok(parts.join("/"))
}

fn outside(name: &str) -> String {
    let shown: String = name
        .chars()
        .filter(|letter| !letter.is_control())
        .take(120)
        .collect();
    format!("The file contains a path outside the project: {shown}")
}

/// A path as a record has it, from Windows or from another system.
struct RecordedPath {
    path: String,
    windows: bool,
}

impl RecordedPath {
    fn new(path: &str) -> Self {
        // Canonical paths of Windows have a mark at the beginning.
        let (path, network) = match path.strip_prefix(r"\\?\UNC\") {
            Some(rest) => (rest, true),
            None => (path.strip_prefix(r"\\?\").unwrap_or(path), false),
        };
        let windows = network || is_windows_path(path);
        let path = if windows {
            let share = if network { "//" } else { "" };
            format!("{share}{}", path.replace('\\', "/"))
        } else {
            path.to_string()
        };
        Self { path, windows }
    }

    fn is_absolute(&self) -> bool {
        self.windows || self.path.starts_with('/')
    }

    /// The part of this path below a folder.
    fn below(&self, folder: &Self) -> Option<&str> {
        let base = folder.path.trim_end_matches('/');
        let (start, rest) = self.path.split_at_checked(base.len())?;
        let same = start == base
            || (self.windows && folder.windows && start.to_lowercase() == base.to_lowercase());
        (same && !base.is_empty())
            .then(|| rest.strip_prefix('/'))
            .flatten()
    }
}

fn former_root(manifest: &serde_json::Value) -> Option<RecordedPath> {
    manifest
        .get("root_path")
        .and_then(serde_json::Value::as_str)
        .map(RecordedPath::new)
        .filter(RecordedPath::is_absolute)
}

/// The entry of each text, or none.
///
/// The records of a desktop project have the paths of the computer where it was made. The part
/// below the project is what counts. A project that was moved has another root than the one in its
/// record. When no text is below that one, the root is the folder below which most texts are in the
/// file.
fn locate_texts(
    entries: &BTreeMap<String, Entry>,
    root: Option<RecordedPath>,
    sources: &[ProjectSource],
) -> Vec<Option<String>> {
    // A file system may write an accent as a letter of its own.
    let composed: HashMap<String, &String> = entries
        .keys()
        .map(|name| (name.nfc().collect(), name))
        .collect();
    let entry = |relative: &str| -> Option<String> {
        let relative = safe_name(relative).ok()?;
        if entries.contains_key(&relative) {
            return Some(relative);
        }
        composed
            .get(&relative.nfc().collect::<String>())
            .map(|name| name.to_string())
    };
    let paths = sources
        .iter()
        .map(|source| RecordedPath::new(&source.path.to_string_lossy()))
        .collect::<Vec<_>>();
    let located = |root: Option<&RecordedPath>| {
        paths
            .iter()
            .map(|path| {
                if !path.is_absolute() {
                    return entry(&path.path);
                }
                path.below(root?).and_then(entry)
            })
            .collect::<Vec<_>>()
    };
    let by_record = located(root.as_ref());
    if by_record.is_empty() || by_record.iter().any(Option::is_some) {
        return by_record;
    }

    let mut folders = HashMap::<&str, usize>::new();
    for path in paths.iter().filter(|path| path.is_absolute()) {
        for (at, _) in path.path.match_indices('/').filter(|(at, _)| *at > 0) {
            if entry(&path.path[at + 1..]).is_some() {
                *folders.entry(&path.path[..at]).or_default() += 1;
            }
        }
    }
    let moved = folders
        .into_iter()
        .max_by_key(|&(folder, count)| (count, std::cmp::Reverse((folder.len(), folder))))
        .map(|(folder, _)| RecordedPath {
            path: folder.to_string(),
            windows: paths.iter().any(|path| path.windows),
        });
    located(moved.as_ref())
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use crate::CleaningConfig;
    use crate::preparation::inspection::{PreparationExclusions, PreparationLineRange};
    use crate::project::CreateCorpusProjectRequest;
    use crate::project::exclusions::{
        PreparationDecisionChange, bind_project_preparation, read_prepare_exclusions,
        update_prepare_exclusions,
    };
    use crate::project::manifest::{
        create_corpus_project, load_project_source_records, open_corpus_project,
    };
    use crate::project::sources::add_project_source_paths;
    use crate::sources::cache::ExtractionCache;
    use crate::support::steps::{AtOnce, complete};
    use std::io::{Cursor, Write};
    use zip::ZipWriter;
    use zip::write::SimpleFileOptions;

    const LIMITS: ProjectFileLimits = ProjectFileLimits {
        texts: 20,
        bytes: 1_000_000,
    };
    const TEXTS: [(&str, &str); 3] = [
        ("notícias/ação.txt", "Aviso\nAna: um texto\nfim"),
        ("letters/a.txt", "Notice\nAnn: one text\nend"),
        ("letters/b.txt", "Notice\nBob: another text\nend"),
    ];

    /// A project in the folder of its texts, which is where the desktop proposes it, with an
    /// excluded line and a changed rule.
    fn desktop_project(root: &Path) -> String {
        for (name, text) in TEXTS {
            std::fs::create_dir_all(root.join(name).parent().unwrap()).unwrap();
            std::fs::write(root.join(name), text).unwrap();
        }
        let path = root.to_string_lossy().into_owned();
        create_corpus_project(CreateCorpusProjectRequest {
            root_path: path.clone(),
            name: "Línguas".into(),
            language: crate::ProjectLanguage::Pt,
            description: None,
        })
        .unwrap();
        add_project_source_paths(root, TEXTS.map(|(name, _)| root.join(name)).to_vec()).unwrap();
        super::super::settings::save_prepare_settings(
            &path,
            CleaningConfig {
                lowercase: true,
                ..CleaningConfig::default()
            },
        )
        .unwrap();
        update_prepare_exclusions(
            &path,
            PreparationDecisionChange::Lines(vec![PreparationExclusions {
                source_path: root.join(TEXTS[0].0),
                ranges: vec![PreparationLineRange { start: 0, end: 0 }],
            }]),
            &CleaningConfig::default(),
            &ExtractionCache::new(),
            |root, records, cache| bind_project_preparation(root, records, cache, None),
            || {},
        )
        .unwrap();
        path
    }

    /// The texts by their path in the project, and the text with the excluded line.
    fn state_of(root: &Path) -> (BTreeMap<String, String>, String) {
        let path = root.to_string_lossy();
        assert_eq!(open_corpus_project(&path).unwrap().name, "Línguas");
        let name = |path: &Path| {
            path.strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/")
        };
        let texts = load_project_source_records(&path)
            .unwrap()
            .files
            .iter()
            .map(|record| {
                (
                    name(&record.source_path),
                    std::fs::read_to_string(&record.source_path).unwrap(),
                )
            })
            .collect();
        let settings = super::super::settings::load_prepare_settings(root)
            .unwrap()
            .unwrap();
        assert!(settings.lowercase);
        let report = read_prepare_exclusions(
            &path,
            &settings,
            &ExtractionCache::new(),
            |root, records, cache| bind_project_preparation(root, records, cache, None),
        )
        .unwrap();
        assert_eq!((report.applied.len(), report.texts_not_applied), (1, 0));
        (texts, name(&report.applied[0].source_path))
    }

    /// A folder of the disk as a file, as a person would compress it.
    fn compressed(root: &Path, folder: &str) -> Vec<(String, Vec<u8>)> {
        let mut found = Vec::new();
        let mut folders = vec![root.to_path_buf()];
        while let Some(next) = folders.pop() {
            for entry in std::fs::read_dir(next).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else {
                    let name = path.strip_prefix(root).unwrap().to_string_lossy();
                    found.push((
                        format!("{folder}{}", name.replace('\\', "/")),
                        std::fs::read(&path).unwrap(),
                    ));
                }
            }
        }
        found
    }

    fn zip_of(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            zip.start_file(name.as_str(), SimpleFileOptions::default())
                .unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn read(bytes: Vec<u8>, limits: ProjectFileLimits) -> Result<ProjectFromFile, String> {
        complete(read_project_file(
            Cursor::new(bytes),
            limits,
            |_, _| {},
            &AtOnce,
        ))
    }

    fn unpack(bytes: Vec<u8>, folder: &Path) {
        ZipArchive::new(Cursor::new(bytes))
            .unwrap()
            .extract(folder)
            .unwrap();
    }

    fn refusal(entries: &[(String, Vec<u8>)]) -> String {
        read(zip_of(entries), LIMITS).unwrap_err()
    }

    #[test]
    fn a_project_goes_into_a_file_and_unpacks_into_the_same_project() {
        let disk = tempfile::tempdir().unwrap();
        let base = disk.path().canonicalize().unwrap();
        let home = base.join("home");
        desktop_project(&home);
        let before = state_of(&home);
        let bytes = complete(write_project_file(
            &home,
            "Línguas",
            "20261228_140506",
            |_, _| {},
            &AtOnce,
        ))
        .unwrap();
        let mut archive = ZipArchive::new(Cursor::new(bytes.clone())).unwrap();
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).unwrap();
            assert!(entry.name().unwrap().starts_with("Línguas/"));
            let mut text = String::new();
            entry.read_to_string(&mut text).unwrap();
            assert!(
                !text.contains(home.to_str().unwrap()),
                "{}",
                entry.name().unwrap()
            );
        }

        // Unpacked anywhere, it is a project of the desktop.
        unpack(bytes.clone(), &base.join("school"));
        assert_eq!(state_of(&base.join("school/Línguas")), before);

        // Opened from the file, its texts are in the folder of the texts.
        let opened = base.join("opened");
        read(bytes, LIMITS).unwrap().write(&opened).unwrap();
        let (texts, excluded) = state_of(&opened);
        assert_eq!(excluded, format!("sources/{}", before.1));
        assert_eq!(
            texts,
            before
                .0
                .iter()
                .map(|(name, text)| (format!("sources/{name}"), text.clone()))
                .collect()
        );

        // The way back changes no path any more.
        let again = complete(write_project_file(&opened, "x", "", |_, _| {}, &AtOnce)).unwrap();
        let third = base.join("third");
        read(again, LIMITS).unwrap().write(&third).unwrap();
        assert_eq!(state_of(&third), (texts, excluded));
        assert!(
            read(zip_of(&compressed(&third, "")), LIMITS)
                .unwrap()
                .write(&third)
                .is_err()
        );
    }

    #[test]
    fn set_aside_files_and_their_suspended_exclusions_survive_project_files() {
        use crate::preparation::exclusions::load_exclusions;
        use crate::project::batch::{file_batch_sources, set_files_aside};
        use crate::project::manifest::project_version_for_root;

        let disk = tempfile::tempdir().unwrap();
        let home = disk.path().join("home");
        let path = desktop_project(&home);
        let saved = load_exclusions(&home, true).unwrap();
        assert_eq!(saved.entries.len(), 1);
        let suspended_id = saved.entries[0].source_id.clone();
        let files = file_batch_sources(&home).unwrap();
        let ids = files
            .iter()
            .map(|f| f.source.id.clone())
            .collect::<Vec<_>>();
        set_files_aside(&home, &ids, true, true).unwrap();
        assert!(load_project_source_records(&path).unwrap().files.is_empty());
        assert!(load_exclusions(&home, true).unwrap().entries.is_empty());

        let bytes = complete(write_project_file(&home, "Files", "", |_, _| {}, &AtOnce)).unwrap();
        let opened = disk.path().join("opened");
        read(bytes, LIMITS).unwrap().write(&opened).unwrap();
        let files = file_batch_sources(&opened).unwrap();
        assert_eq!(files.len(), 3);
        assert!(files.iter().all(|f| !f.source.in_corpus()));
        let with_exclusion = files
            .iter()
            .find_map(|f| {
                let entry = f
                    .source
                    .file_intake
                    .as_ref()?
                    .suspended_exclusion
                    .as_ref()?;
                Some((&f.source, entry))
            })
            .unwrap();
        assert_ne!(with_exclusion.0.id, suspended_id);
        assert_eq!(with_exclusion.1.source_id, with_exclusion.0.id);
        assert_eq!(
            with_exclusion.1.extraction_sha256,
            saved.entries[0].extraction_sha256
        );
        assert_eq!(with_exclusion.1.ranges, saved.entries[0].ranges);

        let ids = files
            .iter()
            .map(|f| f.source.id.clone())
            .collect::<Vec<_>>();
        let required = project_version_for_root(&opened).unwrap() >= 3;
        set_files_aside(&opened, &ids, false, required).unwrap();
        let restored = load_exclusions(&opened, required).unwrap();
        assert_eq!(restored.entries.len(), 1);
        assert_eq!(restored.entries[0].source_id, with_exclusion.0.id);
        assert_eq!(restored.entries[0].ranges, saved.entries[0].ranges);
        assert_eq!(
            load_project_source_records(opened.to_str().unwrap())
                .unwrap()
                .files
                .len(),
            3
        );
        assert!(
            file_batch_sources(&opened)
                .unwrap()
                .iter()
                .all(|f| f.source.in_corpus())
        );
    }

    #[test]
    fn a_folder_compressed_by_hand_opens_with_the_paths_of_any_computer() {
        let disk = tempfile::tempdir().unwrap();
        let base = disk.path().canonicalize().unwrap();
        let home = base.join("home");
        let path = desktop_project(&home);
        let before = state_of(&home);
        std::fs::create_dir_all(home.join("exports")).unwrap();
        std::fs::write(home.join("exports/other.txt"), "not a text of the project").unwrap();
        let entries = compressed(&home, "Corpus/");
        let changed = |records: &dyn Fn(String) -> String, names: &dyn Fn(&str) -> String| {
            entries
                .iter()
                .map(|(name, bytes)| {
                    let bytes = if name.ends_with(".json") {
                        records(String::from_utf8(bytes.clone()).unwrap()).into_bytes()
                    } else {
                        bytes.clone()
                    };
                    (names(name), bytes)
                })
                .collect::<Vec<_>>()
        };
        let same = |text: String| text;
        let as_it_is = |name: &str| name.to_string();
        let windows = |root: &'static str| {
            let path = path.clone();
            move |text: String| {
                let mut value: serde_json::Value = serde_json::from_str(&text).unwrap();
                let turn = |value: &mut serde_json::Value| {
                    let former = value.as_str().unwrap();
                    if let Some(rest) = former.strip_prefix(&path) {
                        *value = format!("{root}{}", rest.replace('/', "\\")).into();
                    }
                };
                if let Some(root) = value.get_mut("root_path") {
                    turn(root);
                }
                if let Some(sources) = value.get_mut("sources") {
                    for source in sources.as_array_mut().unwrap() {
                        turn(&mut source["path"]);
                    }
                }
                value.to_string()
            }
        };
        let renamed = |text: String| {
            // The folder was moved after the project was made: its own record has the first place.
            if text.contains("\"root_path\"") {
                text.replace(&path, "/an/earlier/place")
            } else {
                text
            }
        };
        for (case, entries) in [
            ("as it is", changed(&same, &as_it_is)),
            (
                "without a folder",
                changed(&same, &|name| name["Corpus/".len()..].into()),
            ),
            (
                "Windows separators",
                changed(&same, &|name| name.replace('/', "\\")),
            ),
            (
                "decomposed accents",
                changed(&same, &|name| name.nfd().collect()),
            ),
            (
                "drive",
                changed(&windows(r"C:\Users\Ana\Corpus"), &as_it_is),
            ),
            (
                "canonical",
                changed(&windows(r"\\?\C:\Users\Ana\Corpus"), &as_it_is),
            ),
            (
                "share",
                changed(&windows(r"\\?\UNC\server\class\Corpus"), &as_it_is),
            ),
            ("moved", changed(&renamed, &as_it_is)),
        ] {
            let opened = base.join(case);
            read(zip_of(&entries), LIMITS)
                .unwrap_or_else(|error| panic!("{case}: {error}"))
                .write(&opened)
                .unwrap();
            let (texts, excluded) = state_of(&opened);
            assert_eq!(texts.len(), 3, "{case}");
            for (name, text) in &before.0 {
                let name = if case == "decomposed accents" {
                    name.nfd().collect()
                } else {
                    name.clone()
                };
                assert_eq!(&texts[&format!("sources/{name}")], text, "{case}");
            }
            assert!(
                excluded.ends_with(".txt") && excluded.contains("not"),
                "{case}"
            );
        }
        assert_eq!(
            decoded_name(b"not\xa1cias/a\x87\xc6o.txt"),
            "notícias/ação.txt"
        );
        assert_eq!(CODE_PAGE_850.chars().count(), 128);
    }

    #[test]
    fn a_file_that_is_damaged_or_hostile_is_refused_with_its_reason() {
        let disk = tempfile::tempdir().unwrap();
        let home = disk.path().canonicalize().unwrap().join("home");
        desktop_project(&home);
        let good = compressed(&home, "Corpus/");
        let with = |name: &str, bytes: &[u8]| {
            let mut entries = good.clone();
            entries.push((name.to_string(), bytes.to_vec()));
            entries
        };
        let without = |part: &str| {
            good.iter()
                .filter(|(name, _)| !name.contains(part))
                .cloned()
                .collect::<Vec<_>>()
        };
        let replaced = |part: &str, bytes: &[u8]| {
            good.iter()
                .map(|(name, former)| {
                    let new = if name.contains(part) { bytes } else { former };
                    (name.clone(), new.to_vec())
                })
                .collect::<Vec<_>>()
        };
        for name in [
            "../a.txt",
            "Corpus/../../a.txt",
            "/etc/a.txt",
            r"..\a.txt",
            r"C:\a.txt",
            "c:/a.txt",
        ] {
            assert_eq!(
                refusal(&with(name, b"x")),
                format!("The file contains a path outside the project: {name}")
            );
        }
        // Names that only look like a drive are names.
        assert!(read(zip_of(&with("1: a.txt", b"x")), LIMITS).is_ok());
        assert!(read(zip_of(&with("a: b/c.txt", b"x")), LIMITS).is_ok());

        assert_eq!(
            refusal(&without("project.json")),
            "The file does not contain a CorpusWright project."
        );
        assert_eq!(
            refusal(&with("Other/.corpuswright/project.json", b"{}")),
            "The file contains more than one project."
        );
        assert_eq!(
            refusal(&without("b.txt")),
            "A text of the project is not in the file: b.txt."
        );
        assert_eq!(
            refusal(&without(".txt")),
            "3 texts of the project are not in the file. The first is a.txt."
        );
        assert!(
            refusal(&replaced(
                "sources.json",
                b"{\"version\": 1, \"sources\": [{}]}"
            ))
            .starts_with(".corpuswright/sources.json is damaged: ")
        );
        assert!(
            refusal(&replaced("project.json", b"{"))
                .starts_with(".corpuswright/project.json is damaged: ")
        );

        // A record that names a file elsewhere finds nothing there.
        let hostile = String::from_utf8(
            good.iter()
                .find(|(name, _)| name.ends_with("sources.json"))
                .unwrap()
                .1
                .clone(),
        )
        .unwrap()
        .replace(home.to_str().unwrap(), "../../projects/another");
        assert!(refusal(&replaced("sources.json", hostile.as_bytes())).contains("not in the file"));

        let bytes = zip_of(&good);
        let refused = |bytes: Vec<u8>, limits| read(bytes, limits).unwrap_err();
        assert_eq!(
            refused(b"a text and no .zip file".to_vec(), LIMITS),
            NOT_A_ZIP
        );
        assert_eq!(refused(Vec::new(), LIMITS), NOT_A_ZIP);
        assert_eq!(
            refused(bytes[..bytes.len() / 2].to_vec(), LIMITS),
            NOT_A_ZIP
        );
        assert_eq!(
            refused(
                bytes.clone(),
                ProjectFileLimits {
                    texts: 2,
                    bytes: 1_000_000
                }
            ),
            "The project exceeds the limit of 1 MB or 2 files: 3 files, 0.1 MB."
        );
        assert_eq!(
            refused(
                bytes.clone(),
                ProjectFileLimits {
                    texts: 5_000,
                    bytes: 40
                }
            ),
            "The project exceeds the limit of 0.1 MB or 5,000 files: 3 files, 0.1 MB."
        );

        // One changed byte in a text, and a size that is not true.
        let central = |bytes: &[u8], name: &str| {
            bytes
                .windows(name.len())
                .rposition(|part| part == name.as_bytes())
                .unwrap()
                - 46
        };
        let local = |bytes: &[u8], name: &str| {
            bytes
                .windows(name.len())
                .position(|part| part == name.as_bytes())
                .unwrap()
                + name.len()
        };
        let mut changed = bytes.clone();
        let at = local(&bytes, "Corpus/letters/b.txt");
        changed[at + 3] ^= 0x55;
        assert_eq!(
            refused(changed, LIMITS),
            "letters/b.txt is damaged in the file."
        );
        for size in [3u32, 900_000] {
            let mut changed = bytes.clone();
            let at = central(&bytes, "Corpus/letters/b.txt") + 24;
            changed[at..at + 4].copy_from_slice(&size.to_le_bytes());
            assert_eq!(
                refused(changed, LIMITS),
                "letters/b.txt is damaged in the file."
            );
        }
        let mut changed = bytes.clone();
        let at = bytes.len() - 22 + 10;
        changed[at..at + 2].copy_from_slice(&65_535u16.to_le_bytes());
        assert_eq!(
            refused(changed, LIMITS),
            "The .zip file exceeds the limit of 50,000 files."
        );
        let mut locked = bytes.clone();
        locked[central(&bytes, "Corpus/letters/b.txt") + 8] |= 1;
        assert_eq!(
            refused(locked, LIMITS),
            "The file is protected by a password."
        );

        // A link instead of a text, and one text twice under two spellings.
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in &good {
            if name.ends_with("b.txt") {
                zip.add_symlink(name.as_str(), "/etc/passwd", SimpleFileOptions::default())
                    .unwrap();
            } else {
                zip.start_file(name.as_str(), SimpleFileOptions::default())
                    .unwrap();
                zip.write_all(bytes).unwrap();
            }
        }
        assert_eq!(
            refused(zip.finish().unwrap().into_inner(), LIMITS),
            "letters/b.txt is a link to another file."
        );
        assert_eq!(
            refusal(&with(r"Corpus\letters\b.txt", b"another")),
            "The file contains letters/b.txt twice."
        );
    }

    #[test]
    fn pdf_files_are_named_and_the_rest_opens() {
        let disk = tempfile::tempdir().unwrap();
        let base = disk.path().canonicalize().unwrap();
        let home = base.join("home");
        desktop_project(&home);
        std::fs::write(home.join("letters/c.pdf"), "%PDF-1.4").unwrap();
        add_project_source_paths(&home, vec![home.join("letters/c.pdf")]).unwrap();
        let project = read(zip_of(&compressed(&home, "Corpus/")), LIMITS).unwrap();
        assert_eq!(project.pdf_files, ["letters/c.pdf"]);
        let opened = base.join("opened");
        project.write(&opened).unwrap();
        assert_eq!(state_of(&opened).0.len(), 3);
    }

    #[test]
    fn a_text_outside_the_project_does_not_go_into_the_file() {
        let disk = tempfile::tempdir().unwrap();
        let base = disk.path().canonicalize().unwrap();
        let home = base.join("home");
        desktop_project(&home);
        std::fs::write(base.join("a.txt"), "elsewhere").unwrap();
        add_project_source_paths(&home, vec![base.join("a.txt")]).unwrap();
        let written = complete(write_project_file(&home, "x", "", |_, _| {}, &AtOnce));
        assert_eq!(
            written.unwrap_err(),
            "a.txt is outside the folder of the project."
        );
        assert_eq!(
            refusal(&compressed(&home, "Corpus/")),
            "A text of the project is not in the file: a.txt."
        );
    }
}
