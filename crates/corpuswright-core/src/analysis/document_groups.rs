//! Groups the documents of a corpus by the folder that sets them apart.
//!
//! Folders that every document shares say nothing about the differences between documents, so
//! each document is grouped by the first folder below them.

use super::build::AnalysisCorpus;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use ts_rs::TS;

/// Documents that lie under the same folder, once the folders shared by all are dropped.
///
/// Folders are read from `source_path`, which is the real path of the file: a document reached
/// through a linked folder counts where that folder really is.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DocumentGroup {
    /// Name of the folder. Absent for documents that lie directly in the shared folder.
    pub name: Option<String>,
    /// Path of the folder, as `source_path` writes it. It tells apart folders of the same name
    /// and is absent when the name is.
    pub path: Option<String>,
    /// Analysis document IDs, in ascending order.
    pub document_ids: Vec<usize>,
    #[ts(type = "number")]
    pub token_count: u64,
}

/// Returns the document groups with the most tokens first, or none when there are fewer than two.
///
/// Every document belongs to exactly one group. Groups of equal size follow the order of their
/// paths, with the unnamed group last.
pub fn query_document_groups(corpus: &AnalysisCorpus) -> Vec<DocumentGroup> {
    let locations = corpus
        .documents
        .iter()
        .map(|document| FolderPath::of_file(&document.summary.source_path))
        .collect::<Vec<_>>();
    let shared = shared_folder_count(&locations);

    let mut groups = HashMap::<Option<&str>, DocumentGroup>::new();
    for (document, location) in corpus.documents.iter().zip(&locations) {
        let folder = location.folders.get(shared);
        let group = groups
            .entry(folder.map(|folder| folder.path))
            .or_insert_with(|| DocumentGroup {
                name: folder.map(|folder| folder.name.to_string()),
                path: folder.map(|folder| folder.path.to_string()),
                document_ids: Vec::new(),
                token_count: 0,
            });
        group.document_ids.push(document.summary.id);
        group.token_count += document.summary.token_count;
    }
    if groups.len() < 2 {
        return Vec::new();
    }
    let mut groups = groups.into_values().collect::<Vec<_>>();
    groups.sort_unstable_by(|left, right| {
        right
            .token_count
            .cmp(&left.token_count)
            .then_with(|| left.path.is_none().cmp(&right.path.is_none()))
            .then_with(|| left.path.cmp(&right.path))
    });
    groups
}

/// The folders that lead to a file, below the root, drive or network share that holds them.
struct FolderPath<'path> {
    /// Compared as a whole and never used as a name, because it is not a folder.
    anchor: &'path str,
    folders: Vec<Folder<'path>>,
}

struct Folder<'path> {
    name: &'path str,
    /// The path from its start to the end of this folder's name.
    path: &'path str,
}

impl<'path> FolderPath<'path> {
    fn of_file(path: &'path str) -> Self {
        // A Unix folder name may contain a backslash, so only other paths are split on it.
        let is_unix = path.starts_with('/');
        let is_separator = |character: char| character == '/' || (!is_unix && character == '\\');
        let anchor_end = if is_unix {
            1
        } else {
            windows_anchor_length(path)
        };

        let mut folders = Vec::new();
        let mut start = anchor_end;
        for (offset, separator) in path[anchor_end..].match_indices(is_separator) {
            let end = anchor_end + offset;
            if start < end {
                folders.push(Folder {
                    name: &path[start..end],
                    path: &path[..end],
                });
            }
            start = end + separator.len();
        }
        Self {
            anchor: &path[..anchor_end],
            folders,
        }
    }
}

/// Returns the length of the drive or network share that starts a Windows path, with the `\\?\`
/// prefix that canonical paths carry. A relative path has none.
fn windows_anchor_length(path: &str) -> usize {
    let (prefix_length, components) = if path.starts_with(r"\\?\UNC\") {
        (r"\\?\UNC\".len(), 2)
    } else if path.starts_with(r"\\?\") {
        (r"\\?\".len(), 1)
    } else if path.starts_with(r"\\") {
        (r"\\".len(), 2)
    } else if path.get(1..2) == Some(":") {
        (0, 1)
    } else {
        (0, 0)
    };
    path[prefix_length..]
        .split_inclusive(['\\', '/'])
        .take(components)
        .fold(prefix_length, |length, component| length + component.len())
}

/// Counts the leading folders that all the paths have in common; paths on different roots, drives
/// or shares have none.
fn shared_folder_count(paths: &[FolderPath<'_>]) -> usize {
    let Some((first, rest)) = paths.split_first() else {
        return 0;
    };
    rest.iter().fold(first.folders.len(), |shared, path| {
        if path.anchor != first.anchor {
            return 0;
        }
        first.folders[..shared]
            .iter()
            .zip(&path.folders)
            .take_while(|(left, right)| left.name == right.name)
            .count()
    })
}

#[cfg(test)]
#[path = "document_groups_tests.rs"]
mod tests;
