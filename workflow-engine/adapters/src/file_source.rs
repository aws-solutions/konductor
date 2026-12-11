// SPDX-License-Identifier: Apache-2.0
//! The file source: reads workflow bytes from a folder and applies the file rules of the spec.
//!
//! A file is read only if it is a regular file with the exact expected name, reached through real directories only,
//! and within the size limit. A link, a directory, a pipe or a missing file all read as not there, and nothing is
//! read through them.
//!
//! Each step below the base is looked at without following a link, so a link in the folder, in a directory above the
//! file or at the file itself is refused. The open then adds `O_NOFOLLOW` on Unix, which covers the last component
//! only. A directory above the file that is swapped for a link between the look and the open is caught by comparing the
//! device and inode of the opened file with the one that was looked at, not by the open.

use std::fs::{self, File, Metadata, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};

use workflow_core::limits::MAX_FILE_BYTES;
use workflow_core::rules::{is_name, path_problem};
use workflow_core::WorkflowSource;

use crate::repo_config::MAX_ENTRIES;

/// Why a file that is there is treated as not there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    /// The file or a directory above it is a link.
    Link,
    /// The file is a directory, a pipe or another kind that is not a regular file.
    NotRegular,
    /// The file is over the size limit.
    TooLarge,
    /// The file is not UTF-8.
    NotUtf8,
    /// The file could not be opened or read, for example for lack of permission.
    Unreadable,
}

impl Skip {
    /// A phrase for a message, such as "is a link".
    pub fn reason(self) -> &'static str {
        match self {
            Skip::Link => "is a link",
            Skip::NotRegular => "is not a regular file",
            Skip::TooLarge => "is over 256 KiB",
            Skip::NotUtf8 => "is not UTF-8",
            Skip::Unreadable => "could not be read",
        }
    }
}

/// Why a workflow file could not be written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WriteError {
    /// An exclusive write found the file there.
    Exists,
    /// Anything else. The text is for a log, never for a client, because it can hold a path.
    Other(String),
}

impl WriteError {
    fn io(error: std::io::Error) -> WriteError {
        WriteError::Other(error.to_string())
    }
}

/// One folder of workflows, such as `<repo>/.konductor/workflows`.
#[derive(Debug, Clone)]
pub struct FileSource {
    // The directory the folder lies under. It is trusted, and not checked for links: the user chose it.
    base: PathBuf,
    // The directories from `base` to the folder.
    folder: Vec<&'static str>,
    // A source with no folder behind it: it reads nothing and writes nothing.
    empty: bool,
}

impl FileSource {
    /// The folder `<base>/.konductor/workflows`. `base` is the project root for the project folder and the user's home
    /// for the user folder.
    pub fn under(base: &Path) -> FileSource {
        FileSource {
            base: base.to_path_buf(),
            folder: vec![".konductor", "workflows"],
            empty: false,
        }
    }

    /// A source with no folder behind it. It has no workflow and no prompt file, and a write is refused. A workflow
    /// that is built into the binary is checked against it, so a `prompt_file` it names is not found.
    pub fn empty() -> FileSource {
        FileSource {
            base: PathBuf::new(),
            folder: Vec::new(),
            empty: true,
        }
    }

    /// Whether the workflow folder can be listed. A folder that is not there can, because it has nothing to hide. Where
    /// it cannot, an unreadable result for a name says nothing about the name, and where it can, the name is taken.
    pub fn can_list_folder(&self) -> bool {
        if self.empty {
            return true;
        }
        let mut folder = self.base.clone();
        folder.extend(&self.folder);
        match fs::read_dir(&folder) {
            Ok(_) => true,
            Err(error) => error.kind() == std::io::ErrorKind::NotFound,
        }
    }

    /// The names of the `<name>.yml` entries of the folder, in no order. A name here is only a candidate: whether the
    /// engine may read its file is what [`FileSource::try_workflow_bytes`] says. A folder that cannot be listed has none,
    /// and only the first [`MAX_ENTRIES`] entries of a folder are looked at, as the config scan does.
    pub fn workflow_names(&self) -> Vec<String> {
        if self.empty {
            return Vec::new();
        }
        let mut folder = self.base.clone();
        folder.extend(&self.folder);
        let Ok(entries) = fs::read_dir(&folder) else {
            return Vec::new();
        };
        entries
            .take(MAX_ENTRIES)
            .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
            .filter_map(|file| file.strip_suffix(".yml").map(str::to_string))
            .filter(|name| is_name(name))
            .collect()
    }

    /// Where the file of workflow `name` would be, for showing to a person. Nothing is read.
    pub fn workflow_path(&self, name: &str) -> PathBuf {
        let mut path = self.base.clone();
        path.extend(&self.folder);
        path.join(format!("{name}.yml"))
    }

    /// The bytes of workflow `name`. `Ok(None)` if nothing of that name is there, and `Err` if something is there
    /// that the file rules do not allow the engine to read.
    pub fn try_workflow_bytes(&self, name: &str) -> Result<Option<Vec<u8>>, Skip> {
        if !is_name(name) {
            return Ok(None);
        }
        self.read_below(&[&format!("{name}.yml")])
    }

    /// Writes the bytes of workflow `name` as one step: a new file in the same folder, flushed, then moved into place,
    /// and the folder is synced so that the name survives a crash. A folder that cannot be synced is logged and does
    /// not fail the save, since the file is already in place. With `exclusive` the file must not exist, and an
    /// existing one, even one made a moment ago, is [`WriteError::Exists`]. Without it the file is replaced, whatever
    /// its mode: the rename needs only a folder that can be written. The bytes are written as they are given. The
    /// folder is made if it is missing, and a link or a file in the way of it is refused.
    pub fn write_workflow(
        &self,
        name: &str,
        bytes: &[u8],
        exclusive: bool,
    ) -> Result<(), WriteError> {
        self.write_workflow_linking(
            name,
            bytes,
            exclusive,
            &|from, to| fs::hard_link(from, to),
            &sync_dir,
        )
    }

    /// [`Self::write_workflow`] with the hard link made by `link` and the folders synced by `sync`, so that a test can
    /// stand in for a file system that has no hard links or cannot sync a folder.
    fn write_workflow_linking(
        &self,
        name: &str,
        bytes: &[u8],
        exclusive: bool,
        link: &dyn Fn(&Path, &Path) -> std::io::Result<()>,
        sync: &dyn Fn(&Path) -> std::io::Result<()>,
    ) -> Result<(), WriteError> {
        if !is_name(name) {
            return Err(WriteError::Other("not a workflow name".to_string()));
        }
        if self.empty {
            return Err(WriteError::Other("this source has no folder".to_string()));
        }
        let mut folder = self.base.clone();
        // The folders that this write makes: the entry of each is in its parent, which is synced too.
        let mut parents_to_sync: Vec<PathBuf> = Vec::new();
        for step in &self.folder {
            let parent = folder.clone();
            folder.push(step);
            match fs::create_dir(&folder) {
                Ok(()) => parents_to_sync.push(parent),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let meta = fs::symlink_metadata(&folder).map_err(WriteError::io)?;
                    if !meta.is_dir() {
                        return Err(WriteError::Other(
                            "a folder is a link or a file".to_string(),
                        ));
                    }
                }
                Err(e) => return Err(WriteError::io(e)),
            }
        }
        let path = folder.join(format!("{name}.yml"));
        if fs::symlink_metadata(&path).is_ok_and(|m| !m.is_file()) {
            // To an exclusive writer a link or a folder at the name is the name being taken, like a file.
            return Err(if exclusive {
                WriteError::Exists
            } else {
                WriteError::Other("the file is a link or not a regular file".to_string())
            });
        }
        // A replaced file keeps the permissions it had, and its temporary file has them from the first byte. A new file
        // gets the default of the process, which is what an editor would give it.
        let old_mode = fs::metadata(&path).ok().map(|m| m.permissions());
        let mut written = None;
        for _ in 0..16 {
            let temp = crate::run_store::temp_path(&path);
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            if let Some(mode) = &old_mode {
                use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
                options.mode(mode.mode() & 0o777);
            }
            match options.open(&temp) {
                Ok(file) => {
                    written = Some((file, temp));
                    break;
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(WriteError::io(e)),
            }
        }
        let (mut file, temp) =
            written.ok_or_else(|| WriteError::Other("no free temporary name".to_string()))?;
        let done = (|| {
            use std::io::Write;
            file.write_all(bytes)?;
            if let Some(mode) = old_mode {
                file.set_permissions(mode)?;
            }
            file.sync_all()?;
            // A hard link fails when the name exists, so a file made after the caller looked is not replaced. A file
            // system that cannot link fails some other way, and then the file is made in place and exclusively.
            if exclusive {
                match link(&temp, &path) {
                    Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => {
                        write_new_in_place(&path, bytes)
                    }
                    other => other,
                }
            } else {
                fs::rename(&temp, &path)
            }
        })();
        let _ = if exclusive || done.is_err() {
            fs::remove_file(&temp)
        } else {
            Ok(())
        };
        if done.is_ok() {
            // The name is in the folder but not yet on disk: a crash now could lose it after the save answered 200. The
            // file is in place whatever this does, so a folder that cannot be synced is logged and not reported.
            for dir in std::iter::once(&folder).chain(parents_to_sync.iter()) {
                if let Err(e) = sync(dir) {
                    use std::io::Write;
                    let _ = writeln!(
                        std::io::stderr(),
                        "konductor flow view: a folder could not be synced after a save: {:?}",
                        e.kind()
                    );
                }
            }
        }
        match done {
            Ok(()) => Ok(()),
            Err(e) if exclusive && e.kind() == std::io::ErrorKind::AlreadyExists => {
                Err(WriteError::Exists)
            }
            Err(e) => Err(WriteError::io(e)),
        }
    }

    fn read_below(&self, components: &[&str]) -> Result<Option<Vec<u8>>, Skip> {
        if self.empty {
            return Ok(None);
        }
        let mut path = self.base.clone();
        let steps: Vec<&str> = self
            .folder
            .iter()
            .copied()
            .chain(components.iter().copied())
            .collect();
        let mut meta: Option<Metadata> = None;
        for (n, name) in steps.iter().enumerate() {
            let Some(next) = entry_named(&path, name)? else {
                return Ok(None);
            };
            path = next;
            // `symlink_metadata` does not follow a link, so a link is neither a file nor a directory here.
            let found = fs::symlink_metadata(&path).map_err(|_| Skip::Unreadable)?;
            let kind = found.file_type();
            if kind.is_symlink() {
                return Err(Skip::Link);
            }
            let last = n + 1 == steps.len();
            if (last && !kind.is_file()) || (!last && !kind.is_dir()) {
                return Err(Skip::NotRegular);
            }
            meta = Some(found);
        }
        match meta {
            Some(meta) => read_regular_file(&path, &meta).map(Some),
            None => Ok(None),
        }
    }
}

impl WorkflowSource for FileSource {
    fn workflow_bytes(&self, name: &str) -> Option<Vec<u8>> {
        self.try_workflow_bytes(name).ok().flatten()
    }

    fn prompt_file_bytes(&self, path: &str) -> Option<Vec<u8>> {
        if path_problem(path).is_some() {
            return None;
        }
        let components: Vec<&str> = path.split('/').collect();
        self.read_below(&components).ok().flatten()
    }
}

/// Writes the entries of a folder to disk, so that a file made or renamed in it survives a crash. Only Unix can open a
/// folder to do it.
fn sync_dir(folder: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        File::open(folder)?.sync_all()
    }
    #[cfg(not(unix))]
    {
        let _ = folder;
        Ok(())
    }
}

/// Makes `path` with `bytes` when nothing is there, and fails with `AlreadyExists` when something is, a link included.
/// Unlike a link from a finished temporary file, a reader can see the file before all its bytes are written, and a
/// failed write removes it again.
fn write_new_in_place(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    if written.is_err() {
        let _ = fs::remove_file(path);
    }
    written
}

/// The entry of `dir` whose name is exactly `name`. Listing the directory, instead of opening the name, keeps a file
/// system that ignores case from answering for `Plan.md` with `plan.md`. A directory that is not there is a miss, and
/// one that cannot be listed is `Unreadable`, so the caller can report it.
fn entry_named(dir: &Path, name: &str) -> Result<Option<PathBuf>, Skip> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(Skip::Unreadable),
    };
    for entry in entries {
        let entry = entry.map_err(|_| Skip::Unreadable)?;
        if entry.file_name() == name {
            return Ok(Some(entry.path()));
        }
    }
    Ok(None)
}

/// Opens the file and checks that it is still the regular file that was looked at, then reads at most the size limit.
fn read_regular_file(path: &Path, looked_at: &Metadata) -> Result<Vec<u8>, Skip> {
    if looked_at.len() > MAX_FILE_BYTES as u64 {
        return Err(Skip::TooLarge);
    }
    let file = open_without_following(path).map_err(|_| Skip::Unreadable)?;
    let opened = file.metadata().map_err(|_| Skip::Unreadable)?;
    if !opened.is_file() || !same_file(looked_at, &opened) {
        return Err(Skip::Unreadable);
    }
    let mut bytes = Vec::new();
    // One byte more than the limit shows that the file grew after it was measured.
    file.take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Skip::Unreadable)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(Skip::TooLarge);
    }
    Ok(bytes)
}

/// On Unix the open neither follows a link nor waits for a writer, so a name swapped for a link or a pipe after it was
/// looked at fails or returns at once.
#[cfg(unix)]
pub(crate) fn open_without_following(path: &Path) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
        .open(path)
}

#[cfg(not(unix))]
pub(crate) fn open_without_following(path: &Path) -> std::io::Result<File> {
    OpenOptions::new().read(true).open(path)
}

/// Whether two sets of metadata describe one file. This closes the gap between looking at a name and opening it, in
/// which a regular file could be swapped for a link.
#[cfg(unix)]
pub(crate) fn same_file(a: &Metadata, b: &Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

// Only Unix has a file identity to compare, so the guarantees about links and swaps hold on Unix only. Elsewhere the
// engine still refuses a link it sees, but it cannot detect a swap in between.
#[cfg(not(unix))]
pub(crate) fn same_file(_: &Metadata, _: &Metadata) -> bool {
    true
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    use crate::test_scratch::Scratch;

    fn scratch(label: &str) -> Scratch {
        Scratch::new(&format!("workflow-same-file-{label}"))
    }

    /// A save writes the folder to disk after the rename and after the link: a folder that cannot be opened fails the
    /// save instead of reporting a file that a crash could lose.
    /// A save replaces a file whatever its mode, because the rename needs only the folder, and it keeps the mode. A
    /// folder that cannot be written fails the save instead. A user who can write anyway (root) skips the second part.
    #[cfg(unix)]
    #[test]
    fn a_save_replaces_a_read_only_file_and_fails_in_a_folder_that_cannot_be_written() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("readonly");
        let source = FileSource::under(&dir);
        source.write_workflow("a", b"first", true).unwrap();
        let file = dir.join(".konductor/workflows/a.yml");
        fs::set_permissions(&file, fs::Permissions::from_mode(0o444)).unwrap();
        source.write_workflow("a", b"second", false).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"second");
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o444
        );

        let folder = dir.join(".konductor/workflows");
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o555)).unwrap();
        let writable_anyway = fs::File::create(folder.join("probe")).is_ok();
        if !writable_anyway {
            assert!(source.write_workflow("a", b"third", false).is_err());
            assert_eq!(fs::read(&file).unwrap(), b"second");
        }
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)).unwrap();
    }

    /// The file is in place when the folder is synced, so a folder that cannot be synced is logged and the save still
    /// succeeds.
    #[test]
    fn a_failed_folder_sync_does_not_fail_a_save() {
        let dir = scratch("failsync");
        let source = FileSource::under(&dir);
        let link = |from: &Path, to: &Path| fs::hard_link(from, to);
        let fail = |_: &Path| Err(std::io::Error::other("cannot sync"));
        source
            .write_workflow_linking("a", b"one", true, &link, &fail)
            .unwrap();
        source
            .write_workflow_linking("a", b"two", false, &link, &fail)
            .unwrap();
        assert_eq!(
            fs::read(dir.join(".konductor/workflows/a.yml")).unwrap(),
            b"two"
        );
    }

    /// A save syncs the folder it wrote into, and a first save also syncs the folder that holds each folder it made,
    /// since the entry of the new folder is in that one.
    #[test]
    fn a_save_syncs_its_folder_and_the_parents_of_the_folders_it_made() {
        let dir = scratch("syncparents");
        let source = FileSource::under(&dir);
        let link = |from: &Path, to: &Path| fs::hard_link(from, to);
        let synced = std::cell::RefCell::new(Vec::new());
        let record = |folder: &Path| {
            synced.borrow_mut().push(folder.to_path_buf());
            Ok(())
        };
        source
            .write_workflow_linking("a", b"one", true, &link, &record)
            .unwrap();
        let mut first = synced.borrow().clone();
        first.sort();
        let mut expected = vec![
            dir.to_path_buf(),
            dir.join(".konductor"),
            dir.join(".konductor/workflows"),
        ];
        expected.sort();
        assert_eq!(first, expected);
        synced.borrow_mut().clear();
        source
            .write_workflow_linking("a", b"two", false, &link, &record)
            .unwrap();
        assert_eq!(*synced.borrow(), vec![dir.join(".konductor/workflows")]);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_is_synced_after_a_write_and_a_missing_one_is_an_error() {
        let dir = scratch("syncdir");
        assert!(sync_dir(&dir).is_ok());
        assert!(sync_dir(&dir.join("not-there")).is_err());
        let source = FileSource::under(&dir);
        assert!(source.write_workflow("a", b"x", true).is_ok());
        assert!(source.write_workflow("a", b"y", false).is_ok());
    }

    #[test]
    fn an_exclusive_write_falls_back_when_the_file_system_cannot_link() {
        let dir = scratch("nolink");
        let source = FileSource::under(&dir);
        let no_link =
            |_: &Path, _: &Path| Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied));
        let path = dir.join(".konductor/workflows/plan.yml");
        source
            .write_workflow_linking("plan", b"fresh", true, &no_link, &sync_dir)
            .expect("written in place");
        assert_eq!(fs::read(&path).expect("read"), b"fresh");
        // The file is there now, so a second exclusive write is refused and leaves it as it was.
        assert_eq!(
            source.write_workflow_linking("plan", b"again", true, &no_link, &sync_dir),
            Err(WriteError::Exists)
        );
        assert_eq!(fs::read(&path).expect("read"), b"fresh");
        // No temporary file is left behind.
        let left: Vec<_> = fs::read_dir(path.parent().expect("folder"))
            .expect("list")
            .map(|e| e.expect("entry").file_name())
            .collect();
        assert_eq!(left.len(), 1, "{left:?}");
    }

    #[test]
    fn an_exclusive_write_does_not_replace_a_name_that_appears_after_the_look() {
        let dir = scratch("late-name");
        let source = FileSource::under(&dir);
        let path = dir.join(".konductor/workflows/plan.yml");
        // The name is free when the write begins, and another process makes it just before the link.
        let late = |from: &Path, to: &Path| {
            fs::write(to, b"theirs")?;
            fs::hard_link(from, to)
        };
        assert_eq!(
            source.write_workflow_linking("plan", b"mine", true, &late, &sync_dir),
            Err(WriteError::Exists)
        );
        assert_eq!(fs::read(&path).expect("read"), b"theirs");
        let left: Vec<_> = fs::read_dir(path.parent().expect("folder"))
            .expect("list")
            .map(|e| e.expect("entry").file_name())
            .collect();
        assert_eq!(left.len(), 1, "no temporary file is left: {left:?}");
        fs::remove_dir_all(dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn an_exclusive_write_over_a_link_or_folder_is_exists_not_other() {
        let dir = scratch("occupied");
        let source = FileSource::under(&dir);
        let folder = dir.join(".konductor/workflows");
        fs::create_dir_all(&folder).expect("folder");
        fs::write(dir.join("outside.yml"), b"outside").expect("outside");
        std::os::unix::fs::symlink(dir.join("outside.yml"), folder.join("linked.yml"))
            .expect("link");
        fs::create_dir(folder.join("dir.yml")).expect("dir");
        for name in ["linked", "dir"] {
            assert_eq!(
                source.write_workflow(name, b"mine", true),
                Err(WriteError::Exists),
                "{name}"
            );
            // A writer that may replace still refuses them, and says so as a failure.
            assert!(
                matches!(
                    source.write_workflow(name, b"mine", false),
                    Err(WriteError::Other(_))
                ),
                "{name}"
            );
        }
        assert_eq!(fs::read(dir.join("outside.yml")).expect("read"), b"outside");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn same_file_compares_device_and_inode() {
        let dir = scratch("inode");
        let (a, b) = (dir.join("a"), dir.join("b"));
        fs::write(&a, "x").expect("a");
        fs::write(&b, "x").expect("b");
        let (meta_a, meta_b) = (
            fs::metadata(&a).expect("meta a"),
            fs::metadata(&b).expect("meta b"),
        );
        assert!(same_file(&meta_a, &fs::metadata(&a).expect("again")));
        assert!(
            !same_file(&meta_a, &meta_b),
            "two files with equal content are not one file"
        );
    }

    #[test]
    fn an_empty_source_has_nothing_and_refuses_a_write() {
        let source = FileSource::empty();
        assert_eq!(source.try_workflow_bytes("plan"), Ok(None));
        assert_eq!(source.workflow_bytes("plan"), None);
        assert_eq!(source.prompt_file_bytes("plan.md"), None);
        assert!(matches!(
            source.write_workflow("plan", b"x", true),
            Err(WriteError::Other(_))
        ));
    }
}
