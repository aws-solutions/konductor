// SPDX-License-Identifier: Apache-2.0
//! Run state on disk: `<project root>/.konductor/runs/<run-id>/state.json`, git-ignored through
//! `.konductor/.gitignore`.
//!
//! Each state write also appends the stage changes it makes to `events.jsonl` in the same folder (see
//! [`crate::run_events`]), after the state is in place. The state is the truth: a failed append is reported on standard
//! error and does not fail the write.
//!
//! Nothing is read or written through a link: `.konductor`, `runs`, a run folder, `state.json` and `.gitignore` must
//! each be what they say, or the store refuses. A state document is replaced as one step: it is written to a new file
//! in the same folder and renamed over the old one.

use std::collections::hash_map::RandomState;
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::hash::{BuildHasher, Hasher};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use workflow_core::events::Event;
use workflow_core::ports::{Clock, PortError, RunStore};
use workflow_core::run::Run;
use workflow_core::time::is_run_id;

use crate::clock::SystemClock;
use crate::run_events::{append_missing, read_log, EventSink, NoEvents, EVENTS_FILE};

/// The folder under the project root that holds the runs.
pub const RUNS_DIR: &str = ".konductor/runs";
/// The file in each run folder that holds its state.
pub const STATE_FILE: &str = "state.json";
/// The line in `.konductor/.gitignore` that keeps the runs out of git.
pub const RUNS_IGNORE_PATTERN: &str = "runs/";

/// A state document bigger than this is not read.
const MAX_STATE_BYTES: u64 = 16 * 1024 * 1024;
/// A `.konductor/.gitignore` bigger than this is not read or changed.
const MAX_GITIGNORE_BYTES: u64 = 1024 * 1024;
/// How many ids [`FileRunStore::reserve`] tries before it gives up.
const RESERVE_ATTEMPTS: usize = 16;
/// How many temp names [`write_replacing`] tries before it gives up.
const TEMP_ATTEMPTS: usize = 16;
const SUFFIX_CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";

/// The run folders of one project.
#[derive(Debug, Clone)]
pub struct FileRunStore {
    runs: PathBuf,
    sink: Arc<dyn EventSink>,
    /// The runs whose failed append this store has already told, so a run that fails at every write tells it once.
    warned: BTreeSet<String>,
}

impl FileRunStore {
    /// Gets `<project_root>/.konductor/runs/` ready: makes sure `.konductor/.gitignore` ignores `runs/` (see
    /// [`ensure_runs_ignored`]) and then makes the folder, so the runs are never there without the ignore line.
    pub fn open(project_root: &Path) -> Result<FileRunStore, PortError> {
        ensure_runs_ignored(project_root)?;
        let runs = project_root.join(RUNS_DIR);
        make_dir(&runs)?;
        Ok(FileRunStore::at(runs))
    }

    /// The store of a project that already has `.konductor/runs/`, or `None` if it has none. Nothing is made, so a
    /// reader does not leave a folder behind in a project that never ran anything.
    pub fn existing(project_root: &Path) -> Result<Option<FileRunStore>, PortError> {
        let runs = project_root.join(RUNS_DIR);
        match fs::symlink_metadata(&runs) {
            Ok(meta) if meta.is_dir() => Ok(Some(FileRunStore::at(runs))),
            Ok(_) => Err(PortError(format!(
                "{} is not a folder (a link is not followed)",
                runs.display()
            ))),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(io_error("could not read", &runs, e)),
        }
    }

    fn at(runs: PathBuf) -> FileRunStore {
        FileRunStore {
            runs,
            sink: Arc::new(NoEvents),
            warned: BTreeSet::new(),
        }
    }

    /// The store with `sink` told about each event it appends and asked for its number.
    pub fn with_sink(mut self, sink: Arc<dyn EventSink>) -> FileRunStore {
        self.sink = sink;
        self
    }

    /// Appends the events that the state of a run has and its log lacks. A write of the state does this itself. This is
    /// for a reader that finds the log behind the state, such as one left by a crash between the two writes. It is safe
    /// to call twice, and a log that is ahead of the state is left as it is.
    ///
    /// Only the holder of the workspace lock may call it. That lock is what keeps another process from appending to the
    /// same run at the same time, and this method does not check it.
    pub fn reconcile_events(&self, run_id: &str) -> Result<(), PortError> {
        let Some(text) = self.read_state(run_id)? else {
            return Ok(());
        };
        let Some(run) = Run::from_text(&text) else {
            return Ok(());
        };
        let dir = self.run_dir(run_id)?;
        append_missing(&dir, run_id, &run, &*self.sink, SystemClock.now_ms())
    }

    /// The events in the log of a run, in file order. A line that is not an event is skipped, and so is one whose
    /// number does not rise. A run with no log has none, and a link, a pipe or a file over 1 MiB is an error.
    pub fn read_events(&self, run_id: &str) -> Result<Vec<Event>, PortError> {
        let path = self.run_dir(run_id)?.join(EVENTS_FILE);
        Ok(read_log(&path, false)?.events)
    }

    /// `<project root>/.konductor/runs`.
    pub fn runs_dir(&self) -> &Path {
        &self.runs
    }

    fn run_dir(&self, run_id: &str) -> Result<PathBuf, PortError> {
        if !is_run_id(run_id) {
            return Err(PortError(format!("`{run_id}` is not a run id")));
        }
        let dir = self.runs.join(run_id);
        match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() => Ok(dir),
            Ok(_) => Err(PortError(format!("{} is not a folder", dir.display()))),
            Err(e) => Err(io_error("could not read", &dir, e)),
        }
    }
}

impl RunStore for FileRunStore {
    fn reserve(&mut self, prefix: &str) -> Result<String, PortError> {
        for _ in 0..RESERVE_ATTEMPTS {
            let run_id = format!("{prefix}-{}", random_suffix());
            match create_private_dir(&self.runs.join(&run_id)) {
                Ok(()) => return Ok(run_id),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(io_error("could not make a folder in", &self.runs, e)),
            }
        }
        Err(PortError(format!(
            "could not find a free run id in {}",
            self.runs.display()
        )))
    }

    fn discard(&mut self, run_id: &str) -> Result<(), PortError> {
        let dir = self.run_dir(run_id)?;
        // `remove_dir` removes only an empty folder, so a run with a state is never lost here.
        fs::remove_dir(&dir).map_err(|e| io_error("could not remove", &dir, e))
    }

    fn write_state(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        let dir = self.run_dir(run_id)?;
        write_replacing_with(
            &dir.join(STATE_FILE),
            text.as_bytes(),
            Some(PRIVATE_FILE),
            temp_path,
        )?;
        remove_stale_temps(&dir);
        if let Some(run) = Run::from_text(text) {
            if let Err(error) =
                append_missing(&dir, run_id, &run, &*self.sink, SystemClock.now_ms())
            {
                if self.warned.insert(run_id.to_string()) {
                    let _ = writeln!(std::io::stderr(), "{}", events_warning(run_id, &error));
                }
            }
        }
        Ok(())
    }

    fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError> {
        let path = self.run_dir(run_id)?.join(STATE_FILE);
        read_regular(&path, MAX_STATE_BYTES)
    }

    fn list(&self) -> Result<Vec<String>, PortError> {
        let entries =
            fs::read_dir(&self.runs).map_err(|e| io_error("could not read", &self.runs, e))?;
        let mut ids = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|e| io_error("could not read", &self.runs, e))?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
            if is_dir && is_run_id(&name) {
                ids.push(name);
            }
        }
        ids.sort();
        Ok(ids)
    }
}

/// The line that tells a failed append. It names the run and the log file, and no folder.
fn events_warning(run_id: &str, error: &PortError) -> String {
    format!(
        "warning: The events of run {run_id} were not recorded: {}",
        error.0
    )
}

/// Removes the temp files that state writes in `dir` left behind, such as one from a writer that crashed before its
/// rename. Only the holder of the workspace lock writes run state, and its own temp file is gone once the rename is
/// done, so none of these is in use. A file that cannot be removed is left for the next write.
fn remove_stale_temps(dir: &Path) {
    let prefix = format!(".{STATE_FILE}.tmp-");
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let is_temp = entry
            .file_name()
            .to_str()
            .is_some_and(|name| name.starts_with(&prefix));
        if is_temp && entry.file_type().is_ok_and(|t| t.is_file()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Makes sure `<project_root>/.konductor/.gitignore` has the line `runs/`. A missing file is made with that line. A
/// file without it gets it added at the end, and every other line stays as it was. A file that has it is left alone.
/// `.konductor` is made if it is missing.
pub fn ensure_runs_ignored(project_root: &Path) -> Result<(), PortError> {
    let konductor = project_root.join(".konductor");
    make_dir(&konductor)?;
    let path = konductor.join(".gitignore");
    let mut text = read_regular(&path, MAX_GITIGNORE_BYTES)?.unwrap_or_default();
    if text.lines().any(|line| line.trim() == RUNS_IGNORE_PATTERN) {
        return Ok(());
    }
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(RUNS_IGNORE_PATTERN);
    text.push('\n');
    write_replacing(&path, text.as_bytes())
}

/// Makes a folder, or accepts one that is there and is a real folder, not a link.
fn make_dir(dir: &Path) -> Result<(), PortError> {
    match fs::create_dir(dir) {
        Ok(()) => return Ok(()),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
        Err(e) => return Err(io_error("could not make", dir, e)),
    }
    match fs::symlink_metadata(dir) {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(PortError(format!(
            "{} is not a folder (a link is not followed)",
            dir.display()
        ))),
        Err(e) => Err(io_error("could not read", dir, e)),
    }
}

/// The text of a regular file, `None` if there is none, and an error for a link, another kind of file, a file over
/// `max` bytes or one that is not UTF-8.
pub(crate) fn read_regular(path: &Path, max: u64) -> Result<Option<String>, PortError> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => {
            return Err(PortError(format!(
                "{} is not a regular file (a link is not followed)",
                path.display()
            )))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io_error("could not read", path, e)),
    }
    let file = match open_no_follow(path) {
        Ok(file) => file,
        // Removed since it was looked at.
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io_error("could not open", path, e)),
    };
    let mut bytes = Vec::new();
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| io_error("could not read", path, e))?;
    if bytes.len() as u64 > max {
        return Err(PortError(format!("{} is over {max} bytes", path.display())));
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| PortError(format!("{} is not UTF-8", path.display())))
}

/// Replaces `path` with `bytes` as one step: a new file in the same folder, flushed to disk, then renamed over it.
/// A link at `path` is refused, because the rename would replace the link, not what it points to, and the caller
/// asked for the file.
///
/// The folder is not synced after the rename, so if the machine goes down the file may hold what it held before, or
/// be missing if it is new. Each caller can live with that: a run state that is behind reads `running` and the next
/// run to take the lock ends it, a run folder with no state is skipped, and the next [`FileRunStore::open`] adds a
/// lost `.gitignore` line again.
pub(crate) fn write_replacing(path: &Path, bytes: &[u8]) -> Result<(), PortError> {
    write_replacing_with(path, bytes, None, temp_path)
}

/// The mode of a run state file: the owner reads and writes it, and nobody else. A state holds the goal of a run.
pub(crate) const PRIVATE_FILE: u32 = 0o600;
/// The mode of a run folder: only the owner enters it.
#[cfg(unix)]
const PRIVATE_DIR: u32 = 0o700;

/// Makes a run folder that only its owner can enter. The mode applies on Unix only.
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(PRIVATE_DIR).create(dir)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir(dir)
    }
}

/// [`write_replacing`] with the temp names that `temp_name` gives, so a test can choose them. A `mode` is the mode
/// of the new file on Unix (the process mask can only take bits away from it), and `None` leaves it to the default.
fn write_replacing_with(
    path: &Path,
    bytes: &[u8],
    mode: Option<u32>,
    mut temp_name: impl FnMut(&Path) -> PathBuf,
) -> Result<(), PortError> {
    if fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_file()) {
        return Err(PortError(format!(
            "{} is not a regular file (a link is not followed)",
            path.display()
        )));
    }
    for _ in 0..TEMP_ATTEMPTS {
        let temp = temp_name(path);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if let Some(mode) = mode {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(mode);
        }
        #[cfg(not(unix))]
        let _ = mode;
        let mut file = match options.open(&temp) {
            Ok(file) => file,
            // Left by a writer that died, or in use by one with the same PID in another PID namespace. It is left
            // alone, and another name is tried.
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(io_error("could not write", path, e)),
        };
        let written = (|| {
            file.write_all(bytes)?;
            file.sync_all()?;
            fs::rename(&temp, path)
        })();
        return written.map_err(|e| {
            let _ = fs::remove_file(&temp);
            io_error("could not write", path, e)
        });
    }
    Err(PortError(format!(
        "could not find a free temporary name next to {}",
        path.display()
    )))
}

/// A name next to `path` for a new file: the file name, this process's PID and five random characters. The PID alone
/// is not enough: a writer that died can leave its file behind for a later process with the same PID.
pub(crate) fn temp_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
    path.with_file_name(format!(
        ".{name}.tmp-{}-{}",
        std::process::id(),
        random_suffix()
    ))
}

/// Opens a file for reading without following a link at its last component.
pub(crate) fn open_no_follow(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    options.open(path)
}

pub(crate) fn io_error(what: &str, path: &Path, error: std::io::Error) -> PortError {
    PortError(format!("{what} {}: {error}", path.display()))
}

/// Five characters from `[a-z0-9]`. They need not be secret, only unlikely to repeat: a run id or a temp name that is
/// taken is tried again. The seed of the standard library's hasher differs in each process and each call.
fn random_suffix() -> String {
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u32(std::process::id());
    let mut value = hasher.finish();
    (0..5)
        .map(|_| {
            let c = SUFFIX_CHARS[(value % SUFFIX_CHARS.len() as u64) as usize];
            value /= SUFFIX_CHARS.len() as u64;
            c as char
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_leftover_temp_file_with_this_pid_does_not_block_a_write() {
        let dir =
            std::env::temp_dir().join(format!("workflow-run-store-temp-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(STATE_FILE);
        // A writer with this PID died and left its temp file. The next name is free.
        let leftover = dir.join(format!(".{STATE_FILE}.tmp-{}-0", std::process::id()));
        fs::write(&leftover, b"theirs").unwrap();
        let mut names = vec![
            leftover.clone(),
            dir.join(format!(".{STATE_FILE}.tmp-{}-1", std::process::id())),
        ];
        names.reverse();
        write_replacing_with(&path, b"mine", None, |_| names.pop().unwrap()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "mine");
        assert_eq!(fs::read_to_string(&leftover).unwrap(), "theirs");
        assert!(names.is_empty());
        // The real names are random, so the leftover never blocks one either.
        write_replacing(&path, b"again").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "again");
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A run folder is made for its owner alone, and so is its state. The `.gitignore` is not private: it is a file of
    /// the project.
    #[cfg(unix)]
    #[test]
    fn a_run_folder_and_its_state_are_private_to_the_owner() {
        use std::os::unix::fs::PermissionsExt;
        let mode_of = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        let project =
            std::env::temp_dir().join(format!("workflow-run-store-mode-{}", std::process::id()));
        fs::create_dir_all(&project).unwrap();
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        let dir = store.runs_dir().join(&run_id);
        assert_eq!(mode_of(&dir), 0o700);
        store.write_state(&run_id, "{}").unwrap();
        assert_eq!(mode_of(&dir.join(STATE_FILE)), 0o600);
        // A state that was written wider than that is narrowed by the next write.
        fs::set_permissions(dir.join(STATE_FILE), fs::Permissions::from_mode(0o644)).unwrap();
        store.write_state(&run_id, "{}").unwrap();
        assert_eq!(mode_of(&dir.join(STATE_FILE)), 0o600);
        let gitignore = mode_of(&project.join(".konductor/.gitignore"));
        assert_eq!(gitignore & 0o004, 0o004, "{gitignore:o}");
        fs::remove_dir_all(&project).unwrap();
    }

    #[test]
    fn a_state_write_removes_temp_files_that_earlier_writes_left() {
        let project =
            std::env::temp_dir().join(format!("workflow-run-store-stale-{}", std::process::id()));
        fs::create_dir_all(&project).unwrap();
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        let dir = store.runs_dir().join(&run_id);
        let stale = dir.join(format!(".{STATE_FILE}.tmp-4242-abcde"));
        fs::write(&stale, b"half").unwrap();
        let other = dir.join("notes.txt");
        fs::write(&other, b"kept").unwrap();
        store.write_state(&run_id, "{}").unwrap();
        assert_eq!(store.read_state(&run_id).unwrap().as_deref(), Some("{}"));
        assert!(!stale.exists());
        assert_eq!(fs::read_to_string(&other).unwrap(), "kept");
        // The .gitignore folder is not a run folder, and its writes take no lock, so it is never swept.
        let gitignore_temp = project.join(".konductor/..gitignore.tmp-4242-abcde");
        fs::write(&gitignore_temp, b"theirs").unwrap();
        store.write_state(&run_id, "{}").unwrap();
        assert!(gitignore_temp.exists());
        fs::remove_dir_all(&project).unwrap();
    }

    #[test]
    fn a_write_with_no_free_temp_name_gives_up() {
        let dir =
            std::env::temp_dir().join(format!("workflow-run-store-full-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let taken = dir.join("taken");
        fs::write(&taken, b"x").unwrap();
        let error = write_replacing_with(&dir.join(STATE_FILE), b"mine", None, |_| taken.clone())
            .unwrap_err();
        assert!(
            error.0.contains("could not find a free temporary name"),
            "{}",
            error.0
        );
        assert!(!dir.join(STATE_FILE).exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
