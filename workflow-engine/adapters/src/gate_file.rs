// SPDX-License-Identifier: Apache-2.0
//! The files that a gate writes: the answers of a `human_input` stage and the note of a review.
//!
//! A person may wait minutes at a gate, so a link, or another folder in place of one, may appear between the check that
//! comes before the question and the write that follows the answer. On Unix the write has no such gap: the folders are
//! opened one at a time from the project root down, each with `O_NOFOLLOW` and `O_DIRECTORY`, and the new file is made
//! and renamed within the descriptor of the last one, so a folder that is swapped later is a different name for a
//! folder that the write does not use. The check and the write both go through the same open. The project root itself may be
//! a link: the user chose it.
//!
//! The text goes to a new file next to the target, which is then renamed over it. A rename replaces the name that is
//! there and follows nothing, so a link at the final path is replaced and never written through.
//!
//! shortcut: elsewhere than Unix the folders are looked at by path and the file is made and renamed by path, so a folder
//! swapped in that instant is not caught, and the start check makes a file in the folder and takes it away again, to
//! learn that the folder can be written. Use the handle calls of that system if a gate must close the gap there.

use std::path::Path;

use workflow_core::rules::path_problem;

/// Checks that a gate may write the file at `path` under `root`, and says why not if it may not.
pub(crate) fn check(root: &Path, path: &str) -> Result<(), String> {
    imp::check(root, path)
}

/// Writes `text` to the file at `path` under `root`, over the file that is there.
pub(crate) fn write(root: &Path, path: &str, text: &str) -> Result<(), String> {
    imp::write(root, path, text)
}

fn problem(path: &str) -> Result<Vec<&str>, String> {
    if path_problem(path).is_some() {
        return Err("it is not a path inside the project".to_string());
    }
    Ok(path.split('/').collect())
}

#[cfg(unix)]
mod imp {
    use std::fs::File;
    use std::io::Write;
    use std::os::fd::{AsFd, OwnedFd};
    use std::path::Path;
    use std::sync::atomic::{AtomicU64, Ordering};

    use rustix::fs::{
        accessat, fchmod, open, openat, renameat, statat, unlinkat, Access, AtFlags, FileType,
        Mode, OFlags,
    };
    use rustix::io::Errno;

    use super::problem;

    /// A folder, and the name of the file in it that a gate may write.
    pub(super) struct Target {
        folder: OwnedFd,
        name: String,
        /// The permission bits of the file that is there, which its replacement keeps.
        mode: Option<u32>,
    }

    /// Opens the folder that holds the file at `path`, one step at a time without following a link, and looks at the file.
    pub(super) fn target(root: &Path, path: &str) -> Result<Target, String> {
        let parts = problem(path)?;
        let (name, folders) = parts.split_last().ok_or("it is not a path")?;
        let mut folder = open(
            root,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(|_| "the project folder could not be opened".to_string())?;
        for (index, part) in folders.iter().enumerate() {
            let so_far = folders[..=index].join("/");
            let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
            folder = match openat(&folder, *part, flags, Mode::empty()) {
                Ok(next) => next,
                Err(_) => return Err(why_not_a_folder(&folder, part, &so_far)),
            };
        }
        let mode = match statat(&folder, *name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => match FileType::from_raw_mode(stat.st_mode) {
                FileType::Symlink => return Err(format!("there is a link at {path}")),
                FileType::RegularFile => Some(stat.st_mode & 0o7777),
                _ => return Err("it is not a regular file".to_string()),
            },
            Err(Errno::NOENT) => None,
            Err(_) => return Err(format!("{path} could not be read")),
        };
        // A file that is not there is made in this folder, which must take it.
        accessat(
            &folder,
            ".",
            Access::WRITE_OK | Access::EXEC_OK,
            AtFlags::empty(),
        )
        .map_err(|_| "its folder cannot be written".to_string())?;
        Ok(Target {
            folder,
            name: (*name).to_string(),
            mode,
        })
    }

    /// Why `part` could not be opened as a folder of `folder`.
    fn why_not_a_folder(folder: &OwnedFd, part: &str, so_far: &str) -> String {
        match statat(folder, part, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) if FileType::from_raw_mode(stat.st_mode) == FileType::Symlink => {
                format!("there is a link at {so_far}")
            }
            Ok(_) => format!("{so_far} is not a folder"),
            Err(Errno::NOENT) => format!("the folder {so_far} is not there"),
            Err(_) => format!("{so_far} could not be read"),
        }
    }

    pub(super) fn check(root: &Path, path: &str) -> Result<(), String> {
        target(root, path).map(|_| ())
    }

    pub(super) fn write(root: &Path, path: &str, text: &str) -> Result<(), String> {
        write_in(&target(root, path)?, text)
    }

    /// Writes within the folder that was opened. The folder is a descriptor, so what the name of it leads to later does
    /// not matter.
    pub(super) fn write_in(target: &Target, text: &str) -> Result<(), String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let temp = format!(
            ".konductor-gate-{}-{}.tmp",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        );
        // `EXCL` fails on a name that is there, a link included, and `NOFOLLOW` follows none.
        let fd = openat(
            &target.folder,
            temp.as_str(),
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::from_raw_mode(0o666),
        )
        .map_err(|error| format!("it could not be made ({error})"))?;
        let mut file = File::from(fd);
        let written = file
            .write_all(text.as_bytes())
            .and_then(|()| file.sync_all())
            .map_err(|error| format!("it could not be written ({})", error.kind()))
            .and_then(|()| match target.mode {
                // The file that is replaced keeps its mode.
                Some(mode) => fchmod(file.as_fd(), Mode::from_raw_mode(mode))
                    .map_err(|error| format!("it could not be written ({error})")),
                None => Ok(()),
            })
            .and_then(|()| {
                renameat(
                    &target.folder,
                    temp.as_str(),
                    &target.folder,
                    target.name.as_str(),
                )
                .map_err(|error| format!("it could not be replaced ({error})"))
            });
        if written.is_err() {
            let _ = unlinkat(&target.folder, temp.as_str(), AtFlags::empty());
        }
        written
    }
}

/// The same checks and write by path, for a system that has no folder handles here. It is built on every system so that a
/// test can run it, and used where there is no Unix.
#[cfg(any(not(unix), test))]
mod portable {
    use std::fs;
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::problem;

    /// The place of the file, and its folder, or why a gate may not write it.
    fn place(root: &Path, path: &str) -> Result<PathBuf, String> {
        let parts = problem(path)?;
        let mut current = root.to_path_buf();
        for (index, part) in parts.iter().enumerate() {
            let last = index + 1 == parts.len();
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
        }
        Ok(current)
    }

    /// A name for a new file in `folder` that no text of a person is in.
    fn temp_beside(folder: &Path) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        folder.join(format!(
            ".konductor-gate-{}-{}.tmp",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ))
    }

    /// Makes a new file in `folder` and returns it with its name. `Err` when the folder takes none.
    fn make_in(folder: &Path) -> Result<(fs::File, PathBuf), String> {
        let temp = temp_beside(folder);
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map(|file| (file, temp))
            .map_err(|error| format!("it could not be made ({})", error.kind()))
    }

    pub(super) fn check(root: &Path, path: &str) -> Result<(), String> {
        let target = place(root, path)?;
        let folder = target.parent().ok_or("it has no folder")?;
        // A file is made in the folder and taken away again, because a folder's mode says little on this system.
        let (file, temp) =
            make_in(folder).map_err(|_| "its folder cannot be written".to_string())?;
        drop(file);
        let _ = fs::remove_file(temp);
        Ok(())
    }

    pub(super) fn write(root: &Path, path: &str, text: &str) -> Result<(), String> {
        let target = place(root, path)?;
        let folder = target.parent().ok_or("it has no folder")?;
        let (mut file, temp) = make_in(folder)?;
        let written = file
            .write_all(text.as_bytes())
            .and_then(|()| file.sync_all())
            .map_err(|error| format!("it could not be written ({})", error.kind()))
            .and_then(|()| {
                fs::rename(&temp, &target)
                    .map_err(|error| format!("it could not be replaced ({})", error.kind()))
            });
        if written.is_err() {
            let _ = fs::remove_file(&temp);
        }
        written
    }
}

#[cfg(not(unix))]
use portable as imp;

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    struct Scratch(PathBuf);

    impl Drop for Scratch {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).ok();
        }
    }

    fn scratch(label: &str) -> Scratch {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "gate-file-unit-{label}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    #[test]
    fn a_folder_swapped_for_a_link_after_it_was_opened_is_not_written_through() {
        let project = scratch("swap");
        let elsewhere = scratch("swap-target");
        fs::create_dir(project.0.join("docs")).unwrap();
        // The folder is opened, as the check before the write opens it.
        let opened = imp::target(&project.0, "docs/A.md").unwrap();
        // At the last moment the folder is moved aside and a link to another place takes its name.
        fs::rename(project.0.join("docs"), project.0.join("docs.moved")).unwrap();
        symlink(&elsewhere.0, project.0.join("docs")).unwrap();
        imp::write_in(&opened, "text\n").unwrap();
        // The file went where the folder was opened, and nothing went through the link.
        assert_eq!(
            fs::read_to_string(project.0.join("docs.moved/A.md")).unwrap(),
            "text\n"
        );
        assert_eq!(fs::read_dir(&elsewhere.0).unwrap().count(), 0);
        // A write that starts after the swap is refused at the link.
        assert!(write(&project.0, "docs/A.md", "x")
            .unwrap_err()
            .contains("link"));
        assert_eq!(fs::read_dir(&elsewhere.0).unwrap().count(), 0);
    }

    #[test]
    fn a_link_at_the_final_path_is_never_written_through() {
        let project = scratch("final");
        let elsewhere = scratch("final-target");
        fs::write(elsewhere.0.join("target.md"), "untouched").unwrap();
        symlink(elsewhere.0.join("target.md"), project.0.join("A.md")).unwrap();
        assert!(check(&project.0, "A.md").unwrap_err().contains("link"));
        assert!(write(&project.0, "A.md", "x").is_err());
        assert_eq!(
            fs::read_to_string(elsewhere.0.join("target.md")).unwrap(),
            "untouched"
        );
        // A link that appears at the name after the check is replaced by the rename and not followed.
        let opened = imp::target(&project.0, "B.md").unwrap();
        symlink(elsewhere.0.join("target.md"), project.0.join("B.md")).unwrap();
        imp::write_in(&opened, "new\n").unwrap();
        assert_eq!(
            fs::read_to_string(elsewhere.0.join("target.md")).unwrap(),
            "untouched"
        );
        assert_eq!(fs::read_to_string(project.0.join("B.md")).unwrap(), "new\n");
        assert!(!fs::symlink_metadata(project.0.join("B.md"))
            .unwrap()
            .file_type()
            .is_symlink());
    }

    #[test]
    fn the_file_that_is_replaced_keeps_its_mode_and_no_other_file_is_left() {
        use std::os::unix::fs::PermissionsExt;
        let project = scratch("mode");
        fs::write(project.0.join("A.md"), "old").unwrap();
        fs::set_permissions(project.0.join("A.md"), fs::Permissions::from_mode(0o640)).unwrap();
        write(&project.0, "A.md", "new\n").unwrap();
        write(&project.0, "A.md", "").unwrap();
        let mode = fs::metadata(project.0.join("A.md"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o640);
        assert_eq!(fs::read_to_string(project.0.join("A.md")).unwrap(), "");
        let names: Vec<_> = fs::read_dir(&project.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["A.md"]);
    }

    #[test]
    fn a_folder_that_is_missing_a_file_or_a_link_is_named_in_the_reason() {
        let project = scratch("reasons");
        let elsewhere = scratch("reasons-target");
        fs::write(project.0.join("file"), "x").unwrap();
        symlink(&elsewhere.0, project.0.join("link")).unwrap();
        assert!(check(&project.0, "missing/A.md")
            .unwrap_err()
            .contains("not there"));
        assert!(check(&project.0, "file/A.md")
            .unwrap_err()
            .contains("not a folder"));
        assert!(check(&project.0, "link/A.md")
            .unwrap_err()
            .contains("link at link"));
        fs::create_dir(project.0.join("dir")).unwrap();
        assert!(check(&project.0, "dir")
            .unwrap_err()
            .contains("regular file"));
        assert!(check(&project.0, "../A.md").is_err());
    }

    #[test]
    fn the_portable_check_and_write_refuse_a_link_and_a_folder_that_takes_no_file() {
        use std::os::unix::fs::PermissionsExt;
        let project = scratch("portable");
        let elsewhere = scratch("portable-target");
        fs::write(elsewhere.0.join("target.md"), "untouched").unwrap();
        symlink(elsewhere.0.join("target.md"), project.0.join("A.md")).unwrap();
        symlink(&elsewhere.0, project.0.join("docs")).unwrap();
        assert!(portable::check(&project.0, "A.md")
            .unwrap_err()
            .contains("link"));
        assert!(portable::write(&project.0, "docs/B.md", "x")
            .unwrap_err()
            .contains("link"));
        assert!(portable::check(&project.0, "missing/A.md").is_err());
        // A new file is written, and the check leaves nothing in the folder.
        portable::check(&project.0, "C.md").unwrap();
        portable::write(&project.0, "C.md", "text\n").unwrap();
        assert_eq!(
            fs::read_to_string(project.0.join("C.md")).unwrap(),
            "text\n"
        );
        let mut names: Vec<_> = fs::read_dir(&project.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, ["A.md", "C.md", "docs"]);
        assert_eq!(fs::read_dir(&elsewhere.0).unwrap().count(), 1);
        // A folder that takes no new file is refused by the check.
        let locked = project.0.join("locked");
        fs::create_dir(&locked).unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
        let checked = portable::check(&project.0, "locked/D.md");
        let can_write_anyway = fs::write(locked.join("probe"), "x").is_ok();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(checked.is_err(), !can_write_anyway);
    }
}
