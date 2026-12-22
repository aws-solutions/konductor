// SPDX-License-Identifier: Apache-2.0
//! The files of the project, as the evidence of a stage looks at them.
//!
//! A path is relative to the project root and follows the path rules. Each step is looked at without following a link,
//! so a link at any step makes the file unusable, and `docs -> /etc` cannot turn `docs/passwd` into an output. The
//! project root itself may be a link: the user chose it. A pipe is never opened, because the look already says it is
//! not a regular file. A hash is read through an open that neither follows a link nor waits for a writer, and the opened
//! file must be the one that was looked at.

use std::fs::{self, File, Metadata};
use std::io::Read;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

use workflow_core::ports::{Probe, ProjectFiles};
use workflow_core::rules::path_problem;
use workflow_core::trust::sha256_hex;

use crate::file_source::{open_without_following, same_file};

/// The files under the project root.
#[derive(Debug, Clone)]
pub struct ProjectDir {
    root: PathBuf,
}

impl ProjectDir {
    pub fn new(root: impl Into<PathBuf>) -> ProjectDir {
        ProjectDir { root: root.into() }
    }
}

impl ProjectFiles for ProjectDir {
    fn probe(&mut self, path: &str, max_hash_bytes: u64) -> Probe {
        if path_problem(path).is_some() {
            return Probe::Unusable("is not a path inside the project".to_string());
        }
        let parts: Vec<&str> = path.split('/').collect();
        let mut current = self.root.clone();
        let mut found: Option<Metadata> = None;
        for (index, part) in parts.iter().enumerate() {
            current.push(part);
            let meta = match fs::symlink_metadata(&current) {
                Ok(meta) => meta,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Probe::Absent,
                Err(_) => return Probe::Unusable("could not be read".to_string()),
            };
            let kind = meta.file_type();
            let so_far = parts[..=index].join("/");
            if kind.is_symlink() {
                return Probe::Unusable(format!("a link at {so_far}"));
            }
            if index + 1 < parts.len() {
                if !kind.is_dir() {
                    return Probe::Unusable(format!("{so_far} is not a folder"));
                }
            } else if !kind.is_file() {
                return Probe::Unusable("is not a regular file".to_string());
            }
            found = Some(meta);
        }
        let Some(meta) = found else {
            return Probe::Absent;
        };
        let size = meta.len();
        let modified_ns = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_nanos());
        // A file that cannot be opened for the hash is not there, as far as a stage is concerned. A file that changed
        // under the open, or grew past its size, is there and has no hash.
        let hash = if max_hash_bytes > 0 && size <= max_hash_bytes {
            match hash_of(&current, &meta) {
                Ok(hash) => hash,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Probe::Absent,
                Err(_) => return Probe::Unusable("could not be read".to_string()),
            }
        } else {
            None
        };
        Probe::File {
            size,
            modified_ns,
            hash,
        }
    }

    fn check_gate_file(&mut self, path: &str) -> Result<(), String> {
        self.gate_file(path).map(|_| ())
    }

    fn write_gate_file(&mut self, path: &str, text: &str) -> Result<(), String> {
        use std::io::Write;
        let target = self.gate_file(path)?;
        let mut options = fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        // The last step is opened without following a link, so a link that appeared since the look is refused.
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW);
        }
        let mut file = options
            .open(&target)
            .map_err(|error| format!("it could not be opened ({})", error.kind()))?;
        file.write_all(text.as_bytes())
            .and_then(|()| file.flush())
            .map_err(|error| format!("it could not be written ({})", error.kind()))
    }
}

impl ProjectDir {
    /// The place of the file that a gate may write at `path`, or why it may not. Each step is looked at without following
    /// a link, the folder that holds the file must be there and be writable, and the file, if it is there, must be a
    /// regular file. A folder that is not there is not made.
    fn gate_file(&self, path: &str) -> Result<PathBuf, String> {
        if path_problem(path).is_some() {
            return Err("it is not a path inside the project".to_string());
        }
        let parts: Vec<&str> = path.split('/').collect();
        let mut current = self.root.clone();
        for (index, part) in parts.iter().enumerate() {
            let last = index + 1 == parts.len();
            let parent = current.clone();
            current.push(part);
            let so_far = parts[..=index].join("/");
            match fs::symlink_metadata(&current) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    return Err(format!("there is a link at {so_far}"));
                }
                Ok(meta) if last && !meta.is_file() => {
                    return Err("it is not a regular file".to_string());
                }
                Ok(meta) if !last && !meta.is_dir() => {
                    return Err(format!("{so_far} is not a folder"));
                }
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    if !last {
                        return Err(format!("the folder {so_far} is not there"));
                    }
                }
                Err(_) => return Err(format!("{so_far} could not be read")),
            }
            if last && !can_write_in(&parent) {
                return Err("its folder cannot be written".to_string());
            }
        }
        Ok(current)
    }
}

/// Whether `folder` may be written, as its mode says.
///
/// shortcut: this crate forbids unsafe code, so the system is not asked whether this process may write there. A folder
/// that no one may write is refused here, and one that only another user may write fails at the write, which blocks the
/// stage the same way. Ask the system if a gate must refuse the second kind before it starts.
fn can_write_in(folder: &std::path::Path) -> bool {
    fs::metadata(folder).is_ok_and(|meta| !meta.permissions().readonly())
}

/// The SHA-256 of the file. It is `Err` when the file cannot be opened, and `Ok(None)` when it opens but is not the
/// regular file that was looked at, or has grown past its size.
fn hash_of(path: &std::path::Path, looked_at: &Metadata) -> std::io::Result<Option<String>> {
    let file: File = open_without_following(path)?;
    let Ok(opened) = file.metadata() else {
        return Ok(None);
    };
    if !opened.is_file() || !same_file(looked_at, &opened) {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    // One byte more than the size shows that the file grew after it was measured.
    if file
        .take(looked_at.len() + 1)
        .read_to_end(&mut bytes)
        .is_err()
        || bytes.len() as u64 > looked_at.len()
    {
        return Ok(None);
    }
    Ok(Some(sha256_hex(&bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A folder under the temp dir that is removed when it goes out of scope, so a failing assertion leaves nothing.
    struct Scratch(PathBuf);

    impl std::ops::Deref for Scratch {
        type Target = PathBuf;

        fn deref(&self) -> &PathBuf {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).ok();
        }
    }

    fn scratch(label: &str) -> Scratch {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "project-files-unit-{label}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    #[test]
    fn a_file_is_hashed_when_it_is_the_one_that_was_looked_at() {
        let dir = scratch("same");
        let path = dir.join("a.txt");
        fs::write(&path, "hello").unwrap();
        let meta = fs::symlink_metadata(&path).unwrap();
        assert_eq!(hash_of(&path, &meta).unwrap(), Some(sha256_hex(b"hello")));
    }

    #[test]
    fn a_file_that_is_not_the_one_that_was_looked_at_is_not_hashed() {
        // The look was at `a.txt`, and by the time of the open the name leads to another file of the same size.
        let dir = scratch("swapped");
        fs::write(dir.join("a.txt"), "aaaa").unwrap();
        fs::write(dir.join("b.txt"), "bbbb").unwrap();
        let looked_at = fs::symlink_metadata(dir.join("a.txt")).unwrap();
        assert_eq!(hash_of(&dir.join("b.txt"), &looked_at).unwrap(), None);
    }

    #[test]
    fn a_file_that_grew_after_it_was_measured_is_not_hashed() {
        let dir = scratch("grown");
        let path = dir.join("c.txt");
        fs::write(&path, "short").unwrap();
        let measured = fs::symlink_metadata(&path).unwrap();
        fs::write(&path, "much longer content").unwrap();
        assert_eq!(hash_of(&path, &measured).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_be_opened_for_its_hash_is_unusable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("unreadable");
        let path = dir.join("locked.txt");
        fs::write(&path, "secret").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
        // The owner of a file can read it whatever its mode when the process is root, so there is nothing to check.
        if File::open(&path).is_ok() {
            return;
        }
        let mut files = ProjectDir::new(dir.0.clone());
        assert!(matches!(
            files.probe("locked.txt", 1024),
            Probe::Unusable(_)
        ));
        // With no hash asked for, the look at the file is all there is, and the file is there.
        assert!(matches!(files.probe("locked.txt", 0), Probe::File { .. }));
    }
}
