//! Platform filesystem boundary for `corpuswright-core`.
//!
//! Every file that the core reads or writes goes through this module, which delegates to `std::fs`
//! and to staged `tempfile` writes for atomic replacement.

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

use native as backend;

pub fn read(path: &Path) -> io::Result<Vec<u8>> {
    backend::read(path)
}

/// Give the contents of a file part by part, so that a large one is never in memory as a whole.
pub fn read_parts(path: &Path, take: impl FnMut(&[u8])) -> io::Result<()> {
    backend::read_parts(path, take)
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
