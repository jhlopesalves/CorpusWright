//! Platform filesystem boundary for `corpuswright-core`.
//!
//! Native targets delegate to `std::fs` (and staged `tempfile` writes for
//! atomic replacement). With the feature `memory-files`, WebAssembly targets use
//! an in-memory store keyed by normalised path, so project and preparation logic
//! runs identically in both environments without knowing which backend is active.
//! Without the feature a WebAssembly build has no files, as it needs none.

use std::io;
use std::path::{Path, PathBuf};

/// Modification timestamp independent of `std::time::SystemTime`.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct FileTime {
    pub secs: u64,
    pub nanos: u32,
}

/// Minimal file metadata needed by scanning, caching, and exclusion checks.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct FileMetadata {
    pub len: u64,
    pub modified: Option<FileTime>,
    pub is_file: bool,
    pub is_dir: bool,
}

#[cfg(not(all(target_arch = "wasm32", feature = "memory-files")))]
mod native {
    use super::{FileMetadata, FileTime};
    use std::io::{self, Read, Write};
    use std::path::{Path, PathBuf};
    use std::time::UNIX_EPOCH;

    pub(super) fn read(path: &Path) -> io::Result<Vec<u8>> {
        std::fs::read(path)
    }

    pub(super) fn read_parts(path: &Path, mut take: impl FnMut(&[u8])) -> io::Result<()> {
        let mut file = std::fs::File::open(path)?;
        let mut part = [0_u8; 64 * 1024];
        loop {
            match file.read(&mut part)? {
                0 => return Ok(()),
                len => take(&part[..len]),
            }
        }
    }

    pub(super) fn known_digest(_: &Path) -> Option<String> {
        None
    }

    pub(super) fn known_write(_: &Path) -> Option<FileTime> {
        None
    }

    pub(super) fn is_absent(path: &Path) -> bool {
        matches!(std::fs::symlink_metadata(path), Err(error) if error.kind() == io::ErrorKind::NotFound)
    }

    pub(super) fn read_to_string(path: &Path) -> io::Result<String> {
        std::fs::read_to_string(path)
    }

    pub(super) fn write(path: &Path, contents: &[u8]) -> io::Result<()> {
        std::fs::write(path, contents)
    }

    pub(super) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
        atomic_write_with(path, |file| file.write_all(bytes))
    }

    pub(crate) fn atomic_write_with(
        path: &Path,
        write: impl FnOnce(&mut std::fs::File) -> io::Result<()>,
    ) -> Result<(), String> {
        let parent = path
            .parent()
            .ok_or_else(|| "Preparation metadata has no parent directory.".to_string())?;
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create preparation metadata folder: {error}"))?;
        let mut temp = staged_file(path, parent)
            .map_err(|error| format!("Could not stage preparation metadata: {error}"))?;
        write(temp.as_file_mut())
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|error| format!("Could not write preparation metadata: {error}"))?;
        replace_file(temp, path)
            .map_err(|error| format!("Could not replace preparation metadata: {error}"))
    }

    /// Windows can refuse to replace a file that another reader has open, such as the
    /// interface or an antivirus. Reading takes a moment, so the replacement is tried again.
    fn replace_file(mut temp: tempfile::NamedTempFile, path: &Path) -> io::Result<()> {
        const WINDOWS_SHARING_VIOLATION: i32 = 32;
        for wait in [10, 20, 40, 80, 160] {
            match temp.persist(path) {
                Ok(_) => return Ok(()),
                Err(refused)
                    if cfg!(windows)
                        && (refused.error.kind() == io::ErrorKind::PermissionDenied
                            || refused.error.raw_os_error() == Some(WINDOWS_SHARING_VIOLATION)) =>
                {
                    temp = refused.file;
                    std::thread::sleep(std::time::Duration::from_millis(wait));
                }
                Err(refused) => return Err(refused.error),
            }
        }
        temp.persist(path)
            .map(drop)
            .map_err(|refused| refused.error)
    }

    /// Temporary files are private to their owner. The new file must keep the access of
    /// the one it replaces, or of any other new file, so that shared projects stay shared.
    #[cfg(unix)]
    fn staged_file(path: &Path, parent: &Path) -> io::Result<tempfile::NamedTempFile> {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::Builder::new()
            .permissions(std::fs::Permissions::from_mode(0o666))
            .tempfile_in(parent)?;
        if let Ok(present) = std::fs::metadata(path) {
            temp.as_file().set_permissions(present.permissions())?;
        }
        Ok(temp)
    }

    #[cfg(not(unix))]
    fn staged_file(_path: &Path, parent: &Path) -> io::Result<tempfile::NamedTempFile> {
        tempfile::NamedTempFile::new_in(parent)
    }

    pub(super) fn create_dir_all(path: &Path) -> io::Result<()> {
        std::fs::create_dir_all(path)
    }

    pub(super) fn remove_file(path: &Path) -> io::Result<()> {
        std::fs::remove_file(path)
    }

    pub(super) fn exists(path: &Path) -> bool {
        path.exists()
    }

    pub(super) fn is_file(path: &Path) -> bool {
        path.is_file()
    }

    pub(super) fn is_dir(path: &Path) -> bool {
        path.is_dir()
    }

    pub(super) fn canonicalize_or_original(path: PathBuf) -> PathBuf {
        path.canonicalize().unwrap_or(path)
    }

    pub(super) fn metadata(path: &Path) -> io::Result<FileMetadata> {
        let meta = std::fs::metadata(path)?;
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| FileTime {
                secs: duration.as_secs(),
                nanos: duration.subsec_nanos(),
            });
        Ok(FileMetadata {
            len: meta.len(),
            modified,
            is_file: meta.is_file(),
            is_dir: meta.is_dir(),
        })
    }

    pub(super) fn read_dir(path: &Path) -> io::Result<Vec<PathBuf>> {
        let entries = std::fs::read_dir(path)?;
        let mut paths = Vec::new();
        for entry in entries {
            paths.push(entry?.path());
        }
        Ok(paths)
    }

    pub(super) fn can_open_read(path: &Path) -> io::Result<()> {
        std::fs::File::open(path).map(|_| ())
    }
}

#[cfg(any(all(target_arch = "wasm32", feature = "memory-files"), test))]
pub(crate) mod mem_store {
    use super::{FileMetadata, FileTime};
    use std::cell::OnceCell;
    use std::collections::{BTreeMap, BTreeSet};
    use std::io;
    use std::path::{Path, PathBuf};

    struct MemoryFile {
        bytes: Vec<u8>,
        modified: FileTime,
        /// The SHA-256 of `bytes`, once somebody asked for it. New contents are a new file here.
        digest: OnceCell<String>,
    }

    impl MemoryFile {
        fn new(bytes: Vec<u8>, modified: FileTime) -> Self {
            Self {
                bytes,
                modified,
                digest: OnceCell::new(),
            }
        }
    }

    /// In-memory hierarchical store with dirty-path tracking for persistence.
    pub(crate) struct MemoryFs {
        files: BTreeMap<PathBuf, MemoryFile>,
        dirs: BTreeSet<PathBuf>,
        dirty: BTreeSet<PathBuf>,
        last_time: FileTime,
    }

    impl Default for MemoryFs {
        fn default() -> Self {
            Self::new()
        }
    }

    impl MemoryFs {
        pub(crate) fn new() -> Self {
            let mut dirs = BTreeSet::new();
            dirs.insert(PathBuf::from("/"));
            Self {
                files: BTreeMap::new(),
                dirs,
                dirty: BTreeSet::new(),
                last_time: FileTime::default(),
            }
        }

        pub(crate) fn clear(&mut self) {
            self.files.clear();
            self.dirs.clear();
            self.dirs.insert(PathBuf::from("/"));
            self.dirty.clear();
        }

        fn next_time(&mut self) -> FileTime {
            let now = FileTime {
                secs: crate::support::now_unix_secs(),
                nanos: 0,
            };
            let next = if now > self.last_time {
                now
            } else if self.last_time.nanos < 999_999_999 {
                FileTime {
                    secs: self.last_time.secs,
                    nanos: self.last_time.nanos + 1,
                }
            } else {
                FileTime {
                    secs: self.last_time.secs + 1,
                    nanos: 0,
                }
            };
            self.last_time = next;
            next
        }

        fn ensure_ancestors(&mut self, path: &Path) -> io::Result<()> {
            let mut ancestors = Vec::new();
            let mut current = path.parent();
            while let Some(dir) = current {
                if dir.as_os_str().is_empty() {
                    break;
                }
                ancestors.push(dir.to_path_buf());
                if dir == Path::new("/") {
                    break;
                }
                current = dir.parent();
            }
            for dir in ancestors.into_iter().rev() {
                if self.files.contains_key(&dir) {
                    return Err(io::Error::new(
                        io::ErrorKind::NotADirectory,
                        format!("{} is a file", dir.display()),
                    ));
                }
                self.dirs.insert(dir);
            }
            Ok(())
        }

        pub(crate) fn create_dir_all(&mut self, path: &Path) -> io::Result<()> {
            let norm = normalise_memory_path(path);
            if norm.as_os_str().is_empty() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "directory path is empty",
                ));
            }
            if self.files.contains_key(&norm) {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    format!("{} is a file", norm.display()),
                ));
            }
            self.ensure_ancestors(&norm)?;
            self.dirs.insert(norm);
            Ok(())
        }

        pub(crate) fn seed_file(&mut self, path: &Path, bytes: Vec<u8>) {
            let norm = normalise_memory_path(path);
            if norm.as_os_str().is_empty() || norm == Path::new("/") {
                return;
            }
            let _ = self.ensure_ancestors(&norm);
            let modified = self.next_time();
            self.dirs.remove(&norm);
            self.files.insert(norm, MemoryFile::new(bytes, modified));
        }

        pub(crate) fn put_file(&mut self, path: &Path, bytes: Vec<u8>) {
            let norm = normalise_memory_path(path);
            if norm.as_os_str().is_empty() || norm == Path::new("/") {
                return;
            }
            let _ = self.ensure_ancestors(&norm);
            let modified = self.next_time();
            self.dirs.remove(&norm);
            self.files
                .insert(norm.clone(), MemoryFile::new(bytes, modified));
            self.dirty.insert(norm);
        }

        pub(crate) fn get_file(&self, path: &Path) -> Option<Vec<u8>> {
            let norm = normalise_memory_path(path);
            self.files.get(&norm).map(|file| file.bytes.clone())
        }

        pub(crate) fn digest(&self, path: &Path) -> Option<String> {
            let file = self.files.get(&normalise_memory_path(path))?;
            let digest = file
                .digest
                .get_or_init(|| crate::support::hash::sha256_hex(&file.bytes));
            Some(digest.clone())
        }

        pub(crate) fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
            let norm = normalise_memory_path(path);
            if self.dirs.contains(&norm) {
                return Err(io::Error::new(
                    io::ErrorKind::IsADirectory,
                    format!("{} is a directory", norm.display()),
                ));
            }
            self.files
                .get(&norm)
                .map(|file| file.bytes.clone())
                .ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::NotFound,
                        format!("{} not found", norm.display()),
                    )
                })
        }

        pub(crate) fn read_to_string(&self, path: &Path) -> io::Result<String> {
            let bytes = self.read(path)?;
            String::from_utf8(bytes)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
        }

        pub(crate) fn write(&mut self, path: &Path, contents: &[u8]) -> io::Result<()> {
            let norm = normalise_memory_path(path);
            if self.dirs.contains(&norm) {
                return Err(io::Error::new(
                    io::ErrorKind::IsADirectory,
                    format!("{} is a directory", norm.display()),
                ));
            }
            if let Some(parent) = norm.parent()
                && !parent.as_os_str().is_empty()
                && !self.dirs.contains(parent)
            {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!("parent directory {} not found", parent.display()),
                ));
            }
            let modified = self.next_time();
            self.files
                .insert(norm.clone(), MemoryFile::new(contents.to_vec(), modified));
            self.dirty.insert(norm);
            Ok(())
        }

        pub(crate) fn atomic_write(&mut self, path: &Path, bytes: &[u8]) -> Result<(), String> {
            let norm = normalise_memory_path(path);
            let parent = norm
                .parent()
                .filter(|dir| !dir.as_os_str().is_empty())
                .ok_or_else(|| "Preparation metadata has no parent directory.".to_string())?;
            self.create_dir_all(parent).map_err(|error| {
                format!("Could not create preparation metadata folder: {error}")
            })?;
            self.write(&norm, bytes)
                .map_err(|error| format!("Could not write preparation metadata: {error}"))
        }

        pub(crate) fn remove_file(&mut self, path: &Path) -> io::Result<()> {
            let norm = normalise_memory_path(path);
            if self.dirs.contains(&norm) {
                return Err(io::Error::new(
                    io::ErrorKind::IsADirectory,
                    format!("{} is a directory", norm.display()),
                ));
            }
            if self.files.remove(&norm).is_some() {
                self.dirty.insert(norm);
                Ok(())
            } else {
                Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!("{} not found", norm.display()),
                ))
            }
        }

        pub(crate) fn remove_file_clean(&mut self, path: &Path) {
            let norm = normalise_memory_path(path);
            self.files.remove(&norm);
            self.dirty.remove(&norm);
        }

        pub(crate) fn remove_tree_clean(&mut self, prefix: &Path) {
            let norm = normalise_memory_path(prefix);
            let root = Path::new("/");
            self.files
                .retain(|path, _| path != &norm && !path.starts_with(&norm));
            self.dirs
                .retain(|path| path == root || (path != &norm && !path.starts_with(&norm)));
            self.dirty
                .retain(|path| path != &norm && !path.starts_with(&norm));
        }

        pub(crate) fn exists(&self, path: &Path) -> bool {
            let norm = normalise_memory_path(path);
            self.files.contains_key(&norm) || self.dirs.contains(&norm)
        }

        pub(crate) fn is_file(&self, path: &Path) -> bool {
            let norm = normalise_memory_path(path);
            self.files.contains_key(&norm)
        }

        pub(crate) fn is_dir(&self, path: &Path) -> bool {
            let norm = normalise_memory_path(path);
            self.dirs.contains(&norm)
        }

        pub(crate) fn metadata(&self, path: &Path) -> io::Result<FileMetadata> {
            let norm = normalise_memory_path(path);
            if let Some(file) = self.files.get(&norm) {
                Ok(FileMetadata {
                    len: file.bytes.len() as u64,
                    modified: Some(file.modified),
                    is_file: true,
                    is_dir: false,
                })
            } else if self.dirs.contains(&norm) {
                Ok(FileMetadata {
                    len: 0,
                    modified: None,
                    is_file: false,
                    is_dir: true,
                })
            } else {
                Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!("{} not found", norm.display()),
                ))
            }
        }

        pub(crate) fn read_dir(&self, path: &Path) -> io::Result<Vec<PathBuf>> {
            let norm = normalise_memory_path(path);
            if self.files.contains_key(&norm) {
                return Err(io::Error::new(
                    io::ErrorKind::NotADirectory,
                    format!("{} is a file", norm.display()),
                ));
            }
            if !self.dirs.contains(&norm) {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!("{} not found", norm.display()),
                ));
            }
            let mut children = BTreeSet::new();
            for candidate in self.dirs.iter().chain(self.files.keys()) {
                if candidate != &norm && candidate.parent() == Some(norm.as_path()) {
                    children.insert(candidate.clone());
                }
            }
            Ok(children.into_iter().collect())
        }

        pub(crate) fn list_files(&self, prefix: &Path) -> Vec<PathBuf> {
            let norm = normalise_memory_path(prefix);
            self.files
                .keys()
                .filter(|path| *path == &norm || path.starts_with(&norm))
                .cloned()
                .collect()
        }

        pub(crate) fn take_dirty(&mut self) -> Vec<(PathBuf, bool)> {
            let dirty = std::mem::take(&mut self.dirty);
            dirty
                .into_iter()
                .map(|path| {
                    let exists = self.files.contains_key(&path);
                    (path, exists)
                })
                .collect()
        }

        pub(crate) fn clear_dirty(&mut self) {
            self.dirty.clear();
        }
    }

    pub(crate) fn normalise_memory_path(path: &Path) -> PathBuf {
        let raw = path.to_string_lossy().replace('\\', "/");
        let is_absolute = raw.starts_with('/');
        let mut segments: Vec<&str> = Vec::new();
        for segment in raw.split('/') {
            match segment {
                "" | "." => {}
                ".." => {
                    segments.pop();
                }
                other => segments.push(other),
            }
        }
        if is_absolute {
            if segments.is_empty() {
                PathBuf::from("/")
            } else {
                PathBuf::from(format!("/{}", segments.join("/")))
            }
        } else {
            PathBuf::from(segments.join("/"))
        }
    }
}

#[cfg(all(target_arch = "wasm32", feature = "memory-files"))]
pub mod memory {
    use super::mem_store::{MemoryFs, normalise_memory_path};
    use super::{FileMetadata, FileTime};
    use std::io;
    use std::path::{Path, PathBuf};
    use std::sync::{Mutex, OnceLock};

    fn store() -> &'static Mutex<MemoryFs> {
        static STORE: OnceLock<Mutex<MemoryFs>> = OnceLock::new();
        STORE.get_or_init(|| Mutex::new(MemoryFs::new()))
    }

    fn with_fs<T>(f: impl FnOnce(&mut MemoryFs) -> T) -> T {
        let mut guard = store().lock().unwrap_or_else(|error| error.into_inner());
        f(&mut guard)
    }

    pub fn clear() {
        with_fs(MemoryFs::clear);
    }

    pub fn seed_file(path: &Path, bytes: Vec<u8>) {
        with_fs(|fs| fs.seed_file(path, bytes));
    }

    pub fn put_file(path: &Path, bytes: Vec<u8>) {
        with_fs(|fs| fs.put_file(path, bytes));
    }

    pub fn get_file(path: &Path) -> Option<Vec<u8>> {
        with_fs(|fs| fs.get_file(path))
    }

    pub fn remove_file_clean(path: &Path) {
        with_fs(|fs| fs.remove_file_clean(path));
    }

    pub fn remove_tree_clean(prefix: &Path) {
        with_fs(|fs| fs.remove_tree_clean(prefix));
    }

    pub fn list_files(prefix: &Path) -> Vec<PathBuf> {
        with_fs(|fs| fs.list_files(prefix))
    }

    pub fn take_dirty() -> Vec<(PathBuf, bool)> {
        with_fs(MemoryFs::take_dirty)
    }

    pub fn clear_dirty() {
        with_fs(MemoryFs::clear_dirty);
    }

    pub(super) fn read(path: &Path) -> io::Result<Vec<u8>> {
        with_fs(|fs| fs.read(path))
    }

    pub(super) fn read_parts(path: &Path, mut take: impl FnMut(&[u8])) -> io::Result<()> {
        take(&read(path)?);
        Ok(())
    }

    pub(super) fn known_digest(path: &Path) -> Option<String> {
        with_fs(|fs| fs.digest(path))
    }

    pub(super) fn known_write(path: &Path) -> Option<FileTime> {
        metadata(path).ok()?.modified
    }

    pub(super) fn is_absent(path: &Path) -> bool {
        !exists(path)
    }

    pub(super) fn read_to_string(path: &Path) -> io::Result<String> {
        with_fs(|fs| fs.read_to_string(path))
    }

    pub(super) fn write(path: &Path, contents: &[u8]) -> io::Result<()> {
        with_fs(|fs| fs.write(path, contents))
    }

    pub(super) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
        with_fs(|fs| fs.atomic_write(path, bytes))
    }

    pub(super) fn create_dir_all(path: &Path) -> io::Result<()> {
        with_fs(|fs| fs.create_dir_all(path))
    }

    pub(super) fn remove_file(path: &Path) -> io::Result<()> {
        with_fs(|fs| fs.remove_file(path))
    }

    pub(super) fn exists(path: &Path) -> bool {
        with_fs(|fs| fs.exists(path))
    }

    pub(super) fn is_file(path: &Path) -> bool {
        with_fs(|fs| fs.is_file(path))
    }

    pub(super) fn is_dir(path: &Path) -> bool {
        with_fs(|fs| fs.is_dir(path))
    }

    pub(super) fn canonicalize_or_original(path: PathBuf) -> PathBuf {
        normalise_memory_path(&path)
    }

    pub(super) fn metadata(path: &Path) -> io::Result<FileMetadata> {
        with_fs(|fs| fs.metadata(path))
    }

    pub(super) fn read_dir(path: &Path) -> io::Result<Vec<PathBuf>> {
        with_fs(|fs| fs.read_dir(path))
    }

    pub(super) fn can_open_read(path: &Path) -> io::Result<()> {
        with_fs(|fs| {
            let norm = normalise_memory_path(path);
            if fs.is_file(&norm) || fs.is_dir(&norm) {
                Ok(())
            } else {
                Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!("{} not found", norm.display()),
                ))
            }
        })
    }
}

#[cfg(all(target_arch = "wasm32", feature = "memory-files"))]
use memory as backend;
#[cfg(not(all(target_arch = "wasm32", feature = "memory-files")))]
use native as backend;

pub fn read(path: &Path) -> io::Result<Vec<u8>> {
    backend::read(path)
}

/// Give the contents of a file part by part, so that a large one is never in memory as a whole.
pub fn read_parts(path: &Path, take: impl FnMut(&[u8])) -> io::Result<()> {
    backend::read_parts(path, take)
}

/// The SHA-256 of a file, where nothing but this module can change its contents. In the memory of a
/// browser that is so. On a disk any program can, and the file has to be read again.
pub fn known_digest(path: &Path) -> Option<String> {
    backend::known_digest(path)
}

/// The moment of the last write of a file, on the same condition. No two writes have the same one,
/// so that equal moments mean equal contents without a look at them.
pub fn known_write(path: &Path) -> Option<FileTime> {
    backend::known_write(path)
}

/// Nothing has this name, not even a link to a file that is gone.
pub fn is_absent(path: &Path) -> bool {
    backend::is_absent(path)
}

pub fn read_to_string(path: &Path) -> io::Result<String> {
    backend::read_to_string(path)
}

pub fn write(path: &Path, contents: &[u8]) -> io::Result<()> {
    backend::write(path, contents)
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    backend::atomic_write(path, bytes)
}

#[cfg(all(test, not(target_arch = "wasm32")))]
pub(crate) fn atomic_write_with(
    path: &Path,
    write: impl FnOnce(&mut std::fs::File) -> io::Result<()>,
) -> Result<(), String> {
    native::atomic_write_with(path, write)
}

pub fn create_dir_all(path: &Path) -> io::Result<()> {
    backend::create_dir_all(path)
}

pub fn remove_file(path: &Path) -> io::Result<()> {
    backend::remove_file(path)
}

pub fn exists(path: &Path) -> bool {
    backend::exists(path)
}

pub fn is_file(path: &Path) -> bool {
    backend::is_file(path)
}

pub fn is_dir(path: &Path) -> bool {
    backend::is_dir(path)
}

pub fn canonicalize_or_original(path: PathBuf) -> PathBuf {
    backend::canonicalize_or_original(path)
}

pub fn metadata(path: &Path) -> io::Result<FileMetadata> {
    backend::metadata(path)
}

pub fn read_dir(path: &Path) -> io::Result<Vec<PathBuf>> {
    backend::read_dir(path)
}

pub fn can_open_read(path: &Path) -> io::Result<()> {
    backend::can_open_read(path)
}

#[cfg(test)]
mod tests {
    use super::mem_store::{MemoryFs, normalise_memory_path};
    use std::io::ErrorKind;
    use std::path::{Path, PathBuf};

    #[test]
    fn normalises_paths_across_separators_and_dot_segments() {
        assert_eq!(
            normalise_memory_path(Path::new("/projects/p1/./sources/../sources/news/a.txt")),
            PathBuf::from("/projects/p1/sources/news/a.txt")
        );
        assert_eq!(
            normalise_memory_path(Path::new(r"\\projects\p1\news\a.txt")),
            PathBuf::from("/projects/p1/news/a.txt")
        );
        assert_eq!(
            normalise_memory_path(Path::new("/projects/p1/")),
            PathBuf::from("/projects/p1")
        );
        assert_eq!(normalise_memory_path(Path::new("/")), PathBuf::from("/"));
        assert_eq!(
            normalise_memory_path(Path::new("sub/./file.txt")),
            PathBuf::from("sub/file.txt")
        );
    }

    #[test]
    fn memory_fs_handles_dirs_files_atomic_write_and_read_dir() {
        let mut fs = MemoryFs::new();
        assert!(fs.is_dir(Path::new("/")));
        assert!(!fs.exists(Path::new("/projects/p1")));
        assert_eq!(
            fs.write(Path::new("/projects/p1/a.txt"), b"hi")
                .unwrap_err()
                .kind(),
            ErrorKind::NotFound
        );

        fs.create_dir_all(Path::new("/projects/p1/sources/news"))
            .unwrap();
        fs.write(Path::new("/projects/p1/sources/news/a.txt"), b"first")
            .unwrap();
        fs.atomic_write(
            Path::new("/projects/p1/.corpuswright/project.json"),
            br#"{"name":"Demo"}"#,
        )
        .unwrap();

        assert!(fs.is_dir(Path::new("/projects/p1/sources")));
        assert!(fs.is_file(Path::new("/projects/p1/sources/news/a.txt")));
        assert_eq!(
            fs.read_to_string(Path::new("/projects/p1/sources/news/a.txt"))
                .unwrap(),
            "first"
        );
        assert_eq!(
            fs.read_dir(Path::new("/projects/p1")).unwrap(),
            vec![
                PathBuf::from("/projects/p1/.corpuswright"),
                PathBuf::from("/projects/p1/sources"),
            ]
        );
        assert_eq!(
            fs.metadata(Path::new("/projects/p1/sources/news/a.txt"))
                .unwrap()
                .len,
            5
        );
    }

    #[test]
    fn memory_fs_knows_the_digest_of_the_present_contents() {
        use crate::support::hash::sha256_hex;
        let path = Path::new("/project/sources/a.txt");
        let mut store = MemoryFs::new();
        assert_eq!(store.digest(path), None);
        store.seed_file(path, b"first".to_vec());
        assert_eq!(store.digest(path), Some(sha256_hex(b"first")));
        store.write(path, b"other").unwrap();
        assert_eq!(store.digest(path), Some(sha256_hex(b"other")));
        store.put_file(path, b"third".to_vec());
        assert_eq!(store.digest(path), Some(sha256_hex(b"third")));
        store.remove_file(path).unwrap();
        assert_eq!(store.digest(path), None);
    }

    #[test]
    fn memory_fs_tracks_dirty_separately_from_seed_and_advances_timestamps() {
        let mut fs = MemoryFs::new();
        fs.seed_file(Path::new("/intake/b1/a.txt"), b"one".to_vec());
        assert!(fs.take_dirty().is_empty());

        fs.put_file(Path::new("/projects/p1/sources/a.txt"), b"one".to_vec());
        let t1 = fs
            .metadata(Path::new("/projects/p1/sources/a.txt"))
            .unwrap()
            .modified
            .unwrap();
        fs.write(Path::new("/projects/p1/sources/a.txt"), b"two")
            .unwrap();
        let t2 = fs
            .metadata(Path::new("/projects/p1/sources/a.txt"))
            .unwrap()
            .modified
            .unwrap();
        assert!(t2 > t1);

        assert_eq!(
            fs.take_dirty(),
            vec![(PathBuf::from("/projects/p1/sources/a.txt"), true)]
        );
        assert!(fs.take_dirty().is_empty());

        fs.remove_file(Path::new("/projects/p1/sources/a.txt"))
            .unwrap();
        assert_eq!(
            fs.take_dirty(),
            vec![(PathBuf::from("/projects/p1/sources/a.txt"), false)]
        );

        fs.seed_file(Path::new("/intake/b1/sub/x.txt"), b"x".to_vec());
        fs.seed_file(Path::new("/intake/b1/y.txt"), b"y".to_vec());
        assert_eq!(
            fs.get_file(Path::new("/intake/b1/a.txt")).as_deref(),
            Some(b"one".as_slice())
        );
        fs.remove_file_clean(Path::new("/intake/b1/a.txt"));
        assert!(fs.get_file(Path::new("/intake/b1/a.txt")).is_none());
        assert_eq!(
            fs.list_files(Path::new("/intake/b1")),
            vec![
                PathBuf::from("/intake/b1/sub/x.txt"),
                PathBuf::from("/intake/b1/y.txt"),
            ]
        );
        fs.remove_tree_clean(Path::new("/intake"));
        assert!(!fs.exists(Path::new("/intake/b1/y.txt")));
        assert!(!fs.is_dir(Path::new("/intake")));
        assert!(fs.is_dir(Path::new("/")));
        assert!(fs.take_dirty().is_empty());

        fs.put_file(Path::new("/projects/p1/temp.txt"), b"tmp".to_vec());
        fs.clear_dirty();
        assert!(fs.take_dirty().is_empty());
        fs.clear();
        assert!(!fs.exists(Path::new("/projects/p1/temp.txt")));
        assert!(fs.is_dir(Path::new("/")));
    }
}
