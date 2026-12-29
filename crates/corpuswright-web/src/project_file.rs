//! A project file on the computer of the visitor, read a part at a time.
//!
//! The file can be larger than the texts of its project, and it is never whole in memory.

use std::io::{self, Read, Seek, SeekFrom};
use wasm_bindgen::prelude::*;

const BLOCK: u32 = 256 * 1024;

#[wasm_bindgen]
extern "C" {
    /// The bytes of a file, as the worker of the page gives them.
    pub type FileBytes;

    #[wasm_bindgen(method, getter)]
    fn size(this: &FileBytes) -> f64;

    #[wasm_bindgen(method, catch)]
    fn read(this: &FileBytes, from: f64, length: u32) -> Result<Vec<u8>, JsValue>;
}

pub(crate) struct FileReader {
    file: FileBytes,
    size: u64,
    at: u64,
    block: Vec<u8>,
    block_at: u64,
}

impl FileReader {
    pub(crate) fn new(file: FileBytes) -> Self {
        let size = file.size() as u64;
        Self {
            file,
            size,
            at: 0,
            block: Vec::new(),
            block_at: 0,
        }
    }
}

impl Read for FileReader {
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        if self.at >= self.size || into.is_empty() {
            return Ok(0);
        }
        let inside = |at: u64, from: u64, length: usize| at >= from && at - from < length as u64;
        if !inside(self.at, self.block_at, self.block.len()) {
            self.block_at = self.at - self.at % u64::from(BLOCK);
            let length = u64::from(BLOCK).min(self.size - self.block_at) as u32;
            self.block = self
                .file
                .read(self.block_at as f64, length)
                .ok()
                .filter(|block| block.len() == length as usize)
                .ok_or_else(|| io::Error::other("The browser could not read the file."))?;
        }
        let rest = &self.block[(self.at - self.block_at) as usize..];
        let length = rest.len().min(into.len());
        into[..length].copy_from_slice(&rest[..length]);
        self.at += length as u64;
        Ok(length)
    }
}

impl Seek for FileReader {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let at = match to {
            SeekFrom::Start(at) => Some(at),
            SeekFrom::End(by) => self.size.checked_add_signed(by),
            SeekFrom::Current(by) => self.at.checked_add_signed(by),
        };
        self.at = at.ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.at)
    }
}
