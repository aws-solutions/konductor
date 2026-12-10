// SPDX-License-Identifier: Apache-2.0
//! The stop marker: an empty file `stop` in a run folder that asks the owner of the run to end it.
//!
//! Making the marker is the only write in a run folder by a process that does not hold the workspace lock. It is made
//! with `O_EXCL` and mode 0600, so a second request finds it there and changes nothing. The owner only looks at it with
//! `symlink_metadata` and never opens it, and never removes it, so a link or a folder named `stop` is no marker.

use std::fs::{self, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use workflow_core::ports::PortError;
use workflow_core::time::is_run_id;

use crate::run_lock::{FileRunLock, Peek};
use crate::run_store::RUNS_DIR;

/// The file in a run folder that asks for a stop.
pub const STOP_FILE: &str = "stop";
/// How often an owner looks for the marker while it waits on a process.
pub const STOP_POLL: Duration = Duration::from_millis(250);

/// A look for the marker, given to a launcher or a harness: `look` is `true` once a stop was requested.
#[derive(Clone)]
pub struct StopCheck(Arc<dyn Fn() -> bool + Send + Sync>);

impl StopCheck {
    pub fn new(look: impl Fn() -> bool + Send + Sync + 'static) -> StopCheck {
        StopCheck(Arc::new(look))
    }

    pub fn look(&self) -> bool {
        (self.0)()
    }
}

impl std::fmt::Debug for StopCheck {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("StopCheck")
    }
}

/// Who holds the workspace lock, as far as a stop of one run is concerned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Holder {
    /// Nobody: the run's owner is gone.
    Free,
    /// The record of the lock names this run.
    ThisRun,
    /// The lock is held and its record cannot be read, or another start is taking it at this moment.
    Unknown,
    /// The record names another run, or a `flow verify`.
    Other,
}

impl Holder {
    /// What the lock says about `run_id`, from what [`FileRunLock::peek`] found.
    pub fn of(peek: &Peek, run_id: &str) -> Holder {
        match peek {
            Peek::Free => Holder::Free,
            Peek::Held(None) => Holder::Unknown,
            Peek::Held(Some(record)) if record.run_id == run_id => Holder::ThisRun,
            Peek::Held(Some(_)) => Holder::Other,
        }
    }

    /// Whether a marker for the run can be acted on. A held lock with an unknown record counts: someone lives, and a
    /// marker for a run that is gone is harmless.
    pub fn owner_lives(self) -> bool {
        matches!(self, Holder::ThisRun | Holder::Unknown)
    }
}

/// Who holds the lock of the project at `project_root`, for a stop of `run_id`. Nothing is taken or written.
pub fn holder(project_root: &Path, run_id: &str) -> Result<Holder, PortError> {
    Ok(Holder::of(&FileRunLock::peek(project_root)?, run_id))
}

/// The marker of one run.
#[derive(Debug, Clone)]
pub struct StopMarker {
    path: PathBuf,
}

impl StopMarker {
    /// The marker of the run folder `run_dir`. Nothing is read or made.
    pub fn in_run_dir(run_dir: &Path) -> StopMarker {
        StopMarker {
            path: run_dir.join(STOP_FILE),
        }
    }

    /// The marker of a run of the project at `project_root`. Nothing is read or made.
    pub fn of_run(project_root: &Path, run_id: &str) -> StopMarker {
        StopMarker::in_run_dir(&project_root.join(RUNS_DIR).join(run_id))
    }

    /// Asks for a stop of the run: makes the marker in its folder, which must be a folder and not a link. A marker that
    /// is already there is left as it is, so the request is the same the second time.
    pub fn request(project_root: &Path, run_id: &str) -> Result<(), PortError> {
        if !is_run_id(run_id) {
            return Err(PortError(format!("`{run_id}` is not a run id")));
        }
        let dir = project_root.join(RUNS_DIR).join(run_id);
        // Every message names a path from the project root, so a caller can pass it on without an absolute path.
        let named_dir = format!("{RUNS_DIR}/{run_id}");
        let named_file = format!("{named_dir}/{STOP_FILE}");
        match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err(PortError(format!("{named_dir} is not a folder"))),
            Err(e) => return Err(PortError(format!("could not read {named_dir}: {e}"))),
        }
        let path = dir.join(STOP_FILE);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&path) {
            Ok(_) => Ok(()),
            // Something is there. A regular file is the marker of an earlier request, and the request is the same the
            // second time. A link, a folder or a pipe is no marker, so the owner would never see it: that is an error,
            // and it names the path from the project root.
            Err(e) if e.kind() == ErrorKind::AlreadyExists => match fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_file() => Ok(()),
                _ => Err(PortError(format!("{named_file} is not a regular file"))),
            },
            Err(e) => Err(PortError(format!("could not make {named_file}: {e}"))),
        }
    }

    /// Whether the marker is there as a regular file. It is not opened, and a link or a folder does not count.
    pub fn is_requested(&self) -> bool {
        fs::symlink_metadata(&self.path).is_ok_and(|meta| meta.is_file())
    }

    /// A look for the marker that a launcher or a harness can hold.
    pub fn check(&self) -> StopCheck {
        let marker = self.clone();
        StopCheck::new(move || marker.is_requested())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_scratch::Scratch;

    const RUN: &str = "20261105-1200-abcde";

    fn project_with_run() -> (Scratch, PathBuf) {
        let root = Scratch::new("stop-marker");
        let dir = root.join(RUNS_DIR).join(RUN);
        fs::create_dir_all(&dir).expect("run folder");
        (root, dir)
    }

    #[test]
    fn a_request_makes_an_empty_private_file() {
        let (root, dir) = project_with_run();
        StopMarker::request(&root, RUN).expect("request");
        let meta = fs::symlink_metadata(dir.join(STOP_FILE)).expect("marker");
        assert!(meta.is_file());
        assert_eq!(meta.len(), 0);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(meta.permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn a_second_request_changes_nothing() {
        let (root, dir) = project_with_run();
        StopMarker::request(&root, RUN).expect("first");
        let before = fs::metadata(dir.join(STOP_FILE))
            .expect("marker")
            .modified();
        // Longer than the grain of a file time, so a second request that touched the file would show.
        std::thread::sleep(std::time::Duration::from_millis(50));
        StopMarker::request(&root, RUN).expect("second");
        let after = fs::metadata(dir.join(STOP_FILE))
            .expect("marker")
            .modified();
        assert_eq!(before.ok(), after.ok());
    }

    #[test]
    fn a_request_for_a_missing_or_bad_run_is_refused() {
        let (root, _dir) = project_with_run();
        // A run folder that is not there: the message names it from the project root.
        let missing = StopMarker::request(&root, "20261105-1200-zzzzz").expect_err("missing");
        assert!(
            missing
                .0
                .starts_with(&format!("could not read {RUNS_DIR}/20261105-1200-zzzzz: ")),
            "{}",
            missing.0
        );
        assert!(
            !missing.0.contains(&*root.to_string_lossy()),
            "{}",
            missing.0
        );
        // A folder that the name would reach through `..` is there, so only the check of the name refuses it.
        fs::create_dir_all(root.join(".konductor/escape")).expect("folder");
        assert!(StopMarker::request(&root, "../escape").is_err());
        assert!(!root.join(".konductor/escape").join(STOP_FILE).exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_request_does_not_go_through_a_linked_run_folder() {
        let (root, _dir) = project_with_run();
        let elsewhere = root.join("elsewhere");
        fs::create_dir_all(&elsewhere).expect("folder");
        let linked = "20261105-1200-linkd";
        std::os::unix::fs::symlink(&elsewhere, root.join(RUNS_DIR).join(linked)).expect("link");
        let error = StopMarker::request(&root, linked).expect_err("a linked folder");
        assert_eq!(error.0, format!("{RUNS_DIR}/{linked} is not a folder"));
        assert!(!error.0.contains(&*root.to_string_lossy()), "{}", error.0);
        assert!(!elsewhere.join(STOP_FILE).exists());
    }

    /// A run folder that cannot be written: the message names the marker from the project root.
    #[cfg(unix)]
    #[test]
    fn a_request_that_cannot_make_the_marker_names_it_from_the_project_root() {
        use std::os::unix::fs::PermissionsExt;
        let (root, dir) = project_with_run();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o500)).expect("read only");
        let result = StopMarker::request(&root, RUN);
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).expect("restore");
        // A user that can write anywhere (root) makes the marker, and there is nothing to read.
        let Err(error) = result else { return };
        assert!(
            error
                .0
                .starts_with(&format!("could not make {RUNS_DIR}/{RUN}/{STOP_FILE}: ")),
            "{}",
            error.0
        );
        assert!(!error.0.contains(&*root.to_string_lossy()), "{}", error.0);
    }

    #[test]
    fn the_holder_of_the_lock_is_alive_only_for_this_run_or_unknown() {
        use workflow_core::ports::{LockRecord, Owner};
        let owner = || Owner {
            pid: 7,
            started: "2026-01-01T00:00:00Z".to_string(),
        };
        let record = |run_id: &str| LockRecord {
            owner: owner(),
            run_id: run_id.to_string(),
        };
        let cases = [
            (Peek::Free, Holder::Free, false),
            (Peek::Held(Some(record(RUN))), Holder::ThisRun, true),
            (Peek::Held(None), Holder::Unknown, true),
            (
                Peek::Held(Some(record("20261105-1200-zzzzz"))),
                Holder::Other,
                false,
            ),
            (
                Peek::Held(Some(LockRecord::verify(owner()))),
                Holder::Other,
                false,
            ),
        ];
        for (peek, holder, lives) in cases {
            assert_eq!(Holder::of(&peek, RUN), holder, "{peek:?}");
            assert_eq!(holder.owner_lives(), lives, "{peek:?}");
        }
    }

    #[test]
    fn a_project_with_no_runs_folder_has_no_holder() {
        let root = Scratch::new("stop-holder");
        assert_eq!(holder(&root, RUN).expect("peek"), Holder::Free);
    }

    #[test]
    fn only_a_regular_file_is_a_marker() {
        let (_root, dir) = project_with_run();
        let marker = StopMarker::in_run_dir(&dir);
        assert!(!marker.is_requested());
        fs::create_dir(dir.join(STOP_FILE)).expect("folder");
        assert!(!marker.is_requested());
        fs::remove_dir(dir.join(STOP_FILE)).expect("remove");
        #[cfg(unix)]
        {
            let target = dir.join("target");
            fs::write(&target, b"").expect("target");
            std::os::unix::fs::symlink(&target, dir.join(STOP_FILE)).expect("link");
            assert!(!marker.is_requested());
            fs::remove_file(dir.join(STOP_FILE)).expect("remove");
        }
        fs::write(dir.join(STOP_FILE), b"").expect("marker");
        assert!(marker.is_requested());
        assert!(marker.check().look());
    }

    /// A pipe named `stop` is no marker, and it is never opened: a read of a pipe with no writer waits for one for ever,
    /// so the look is made on a thread, and a look that opened the pipe fails the test at the deadline.
    #[cfg(unix)]
    #[test]
    fn a_pipe_named_stop_is_no_marker_and_is_never_opened() {
        let (_root, dir) = project_with_run();
        let made = std::process::Command::new("mkfifo")
            .arg(dir.join(STOP_FILE))
            .status()
            .expect("mkfifo");
        assert!(made.success());
        let (done, answered) = std::sync::mpsc::channel();
        let looked = StopMarker::in_run_dir(&dir);
        std::thread::spawn(move || {
            let _ = done.send((looked.is_requested(), looked.check().look()));
        });
        let answer = answered
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("the look returned: it did not open the pipe");
        assert_eq!(answer, (false, false));
    }

    /// A request over a link, a folder or a pipe named `stop` is an error that names the path from the project root,
    /// and what was there is left as it was. Only a regular file is the marker of an earlier request.
    #[cfg(unix)]
    #[test]
    fn a_request_over_something_that_is_not_a_regular_file_is_an_error() {
        let (root, dir) = project_with_run();
        let path = dir.join(STOP_FILE);
        let expected = format!("{RUNS_DIR}/{RUN}/{STOP_FILE} is not a regular file");
        let refused = |what: &str| {
            let error = StopMarker::request(&root, RUN).expect_err(what);
            assert_eq!(error.0, expected, "{what}");
            assert!(!error.0.contains(&*root.to_string_lossy()), "{what}");
        };

        fs::create_dir(&path).expect("folder");
        refused("a folder");
        assert!(fs::symlink_metadata(&path).expect("kept").is_dir());
        fs::remove_dir(&path).expect("remove");

        // A link that leads nowhere: a request that followed it would make the file where it points.
        let beyond = root.join("beyond");
        std::os::unix::fs::symlink(&beyond, &path).expect("link");
        refused("a dangling link");
        assert!(!beyond.exists());
        fs::remove_file(&path).expect("remove");

        let target = root.join("target");
        fs::write(&target, b"kept").expect("target");
        std::os::unix::fs::symlink(&target, &path).expect("link");
        refused("a link to a file");
        assert_eq!(fs::read(&target).expect("target"), b"kept");
        fs::remove_file(&path).expect("remove");

        let made = std::process::Command::new("mkfifo")
            .arg(&path)
            .status()
            .expect("mkfifo");
        assert!(made.success());
        refused("a pipe");
        fs::remove_file(&path).expect("remove");

        // A regular file, with whatever it holds, is the answer of an earlier request.
        fs::write(&path, b"x").expect("file");
        StopMarker::request(&root, RUN).expect("a file is a marker");
        assert_eq!(fs::read(&path).expect("kept"), b"x");
    }
}
