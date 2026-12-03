// SPDX-License-Identifier: Apache-2.0
//! `events.jsonl`: the log of a run's stage changes and its end, next to `state.json` in the run folder.
//!
//! The log is display data. The runner and every decision read the state and never the log. The run store appends to it
//! after it writes the state, and the next state write of the run completes a log that a crash cut short, so nothing is
//! lost for good. [`FileRunStore::reconcile_events`] does the same for a reader that finds the log behind the state. A
//! log that is ahead of the state is never corrected.
//!
//! The file is made with mode 0600, and an existing one is narrowed to it as `state.json` is. An error names the file
//! and not its folder, and gives no raw system text, so a warning that carries it shows no path.
//!
//! [`FileRunStore::reconcile_events`]: crate::run_store::FileRunStore::reconcile_events

use std::collections::BTreeMap;
use std::fmt::Debug;
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, TryLockError};

use workflow_core::events::{from_line, missing, to_line, Event, EventBody, Progress, MAX_SEQ};
use workflow_core::ports::PortError;
use workflow_core::run::{whole_second, Run};

#[cfg(unix)]
use crate::run_store::PRIVATE_FILE;

/// The file in each run folder that holds its events.
pub const EVENTS_FILE: &str = "events.jsonl";
/// The writer stops at this size and the reader refuses a file over it. A run has at most 2 x 40 + 1 events of about
/// 150 bytes, so a log of a real run stays far below it.
pub const MAX_EVENTS_FILE_BYTES: u64 = 1024 * 1024;

/// Whoever hands out event numbers beyond the file, such as the in-memory hub of a canvas server. The run store calls
/// it with the append lock held, so the calls for two events are never interleaved.
pub trait EventSink: Debug + Send + Sync {
    /// The number of the next event of the run. `file_last` is the highest number in the file. The answer should be
    /// above it, and above every number the sink has published. The store raises a lower answer to `file_last + 1`.
    fn reserve(&self, run_id: &str, file_last: u64) -> u64;
    /// The event `seq` is in the file. `stage_running` is the index of the stage that runs after it, if one does.
    fn published(&self, run_id: &str, seq: u64, stage_running: Option<usize>);
    /// The run ended: the event that says so is in the file, with the time `at_ms`.
    fn finished(&self, run_id: &str, at_ms: u64);
}

/// The sink of a store that has none: numbers follow the file and nothing else is told.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoEvents;

impl EventSink for NoEvents {
    fn reserve(&self, _run_id: &str, file_last: u64) -> u64 {
        file_last.saturating_add(1)
    }
    fn published(&self, _run_id: &str, _seq: u64, _stage_running: Option<usize>) {}
    fn finished(&self, _run_id: &str, _at_ms: u64) {}
}

/// The lock under which a number of a run is allocated and its line appended. It is one for each run id, kept in a map
/// for the whole process, so two store values over one folder, such as the runner's and a reader's, never give one
/// number twice or interleave two lines.
///
/// It does not reach another process. Two things do: the workspace lock that every writer of run state is meant to
/// hold, which nothing here checks, and an exclusive lock on the events file itself, taken for the read and the append,
/// which its own test checks.
fn append_lock(run_id: &str) -> Arc<Mutex<()>> {
    static LOCKS: Mutex<BTreeMap<String, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());
    let mut locks = LOCKS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    // A lock that nobody holds or waits for is dropped, so the map does not grow with the runs of a long-lived server.
    locks.retain(|id, lock| id == run_id || Arc::strong_count(lock) > 1);
    Arc::clone(locks.entry(run_id.to_string()).or_default())
}

/// Whether some thread holds the append lock of a run. A test uses it to show that a sink is called under the lock.
#[doc(hidden)]
pub fn append_lock_is_held(run_id: &str) -> bool {
    let lock = append_lock(run_id);
    let held = matches!(lock.try_lock(), Err(TryLockError::WouldBlock));
    held
}

/// What a log file holds.
#[derive(Debug, Default)]
pub(crate) struct Log {
    /// The lines that are events and whose number is above the one before it, in file order.
    pub events: Vec<Event>,
    /// The file is not empty and does not end in a newline: its last line was cut.
    pub torn: bool,
    /// The size of the file.
    pub len: u64,
}

/// Reads the lines of a log. A line that is not an event, or whose number does not rise, is skipped. The piece after
/// the last newline is a line still being written, or one that was cut: it counts only for a writer, who is about to
/// end it with a newline and so makes it a line.
fn parse_log(bytes: &[u8], count_unfinished: bool) -> Log {
    let mut pieces: Vec<&[u8]> = bytes.split(|&b| b == b'\n').collect();
    let unfinished = pieces.pop().unwrap_or_default();
    if count_unfinished {
        pieces.push(unfinished);
    }
    let mut events: Vec<Event> = Vec::new();
    for piece in pieces {
        let Some(event) = std::str::from_utf8(piece).ok().and_then(from_line) else {
            continue;
        };
        if events.last().is_none_or(|last| event.seq > last.seq) {
            events.push(event);
        }
    }
    Log {
        events,
        torn: !unfinished.is_empty(),
        len: bytes.len() as u64,
    }
}

/// An error about the log file. It names the file and says why in a few words, with no folder and no raw system text.
fn log_error(what: &str, error: &std::io::Error) -> PortError {
    #[cfg(unix)]
    if error.raw_os_error() == Some(libc::ELOOP) {
        return PortError(format!("could not {what} {EVENTS_FILE}: it is a link"));
    }
    PortError(format!("could not {what} {EVENTS_FILE}: {}", error.kind()))
}

/// Opens the log without following a link or waiting on a pipe. `writer` makes it if it is missing, with the mode of a
/// state file, and opens it to read and to append.
fn open_raw(path: &Path, writer: bool) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    if writer {
        options.append(true).create(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        if writer {
            options.mode(PRIVATE_FILE);
        }
    }
    options.open(path)
}

/// Checks that an open log is a regular file, which a pipe or a device is not.
fn ensure_regular(file: &File) -> Result<(), PortError> {
    if file.metadata().is_ok_and(|meta| meta.is_file()) {
        return Ok(());
    }
    Err(PortError(format!("{EVENTS_FILE} is not a regular file")))
}

/// The lines in an open log, with the errors of [`read_log`].
fn read_open(file: &File, count_unfinished: bool) -> Result<Log, PortError> {
    ensure_regular(file)?;
    let mut bytes = Vec::new();
    file.take(MAX_EVENTS_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| log_error("read", &e))?;
    if bytes.len() as u64 > MAX_EVENTS_FILE_BYTES {
        return Err(PortError(format!(
            "{EVENTS_FILE} is over {MAX_EVENTS_FILE_BYTES} bytes"
        )));
    }
    Ok(parse_log(&bytes, count_unfinished))
}

/// The log at `path`, empty if there is none, and an error for a link, another kind of file or a file over
/// [`MAX_EVENTS_FILE_BYTES`].
pub(crate) fn read_log(path: &Path, count_unfinished: bool) -> Result<Log, PortError> {
    match open_raw(path, false) {
        Ok(file) => read_open(&file, count_unfinished),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Log::default()),
        Err(e) => Err(log_error("open", &e)),
    }
}

/// Opens the log for a writer and takes an exclusive lock on it, which ends when the file is closed. The lock keeps
/// another process from numbering and appending at the same time. The file is narrowed to the mode of a state file.
fn open_locked(path: &Path) -> Result<File, PortError> {
    let file = open_raw(path, true).map_err(|e| log_error("open", &e))?;
    ensure_regular(&file)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(PRIVATE_FILE))
            .map_err(|e| log_error("narrow", &e))?;
    }
    file.lock().map_err(|e| log_error("lock", &e))?;
    Ok(file)
}

/// Appends the events that `run` has and the log of its folder `dir` lacks. It gives each event a number from `sink`,
/// writes it as one line, and tells the sink once the line is in the file. `now_ms` is the time of a stage event, cut
/// to the whole second the file keeps, so the sink and a reader of the file see the same time. The end of the run has
/// the time the state gives it.
///
/// Nothing is written when nothing is missing, so the file is not made for a run with no stage change yet. A line that
/// would take the file over [`MAX_EVENTS_FILE_BYTES`] is not written, and neither is one with a number above
/// [`MAX_SEQ`].
pub(crate) fn append_missing(
    dir: &Path,
    run_id: &str,
    run: &Run,
    sink: &dyn EventSink,
    now_ms: u64,
) -> Result<(), PortError> {
    let path = dir.join(EVENTS_FILE);
    let lock = append_lock(run_id);
    let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let to = Progress::from_run(run);
    // A first look that makes no file, so a run with nothing to add leaves no empty log.
    let seen = read_log(&path, true)?;
    if missing(&Progress::replay(&seen.events), &to).is_empty() {
        return Ok(());
    }
    // The look is taken again under the file lock, in case another process wrote since.
    let mut file = open_locked(&path)?;
    let log = read_open(&file, true)?;
    let mut progress = Progress::replay(&log.events);
    let bodies = missing(&progress, &to);
    let mut size = log.len;
    let mut last = log.events.last().map_or(0, |event| event.seq);
    // A cut last line gets its newline first, so the next event is not glued to it.
    let mut prefix = if log.torn { "\n" } else { "" };
    for body in bodies {
        let seq = match last.checked_add(1) {
            Some(floor) if floor <= MAX_SEQ => sink.reserve(run_id, last).max(floor),
            _ => u64::MAX,
        };
        if seq > MAX_SEQ {
            return Err(PortError(format!(
                "{EVENTS_FILE} has no number left for another event"
            )));
        }
        let at_ms = match body {
            EventBody::RunFinished { .. } => run.finished_at.unwrap_or(whole_second(now_ms)),
            EventBody::StageState { .. } | EventBody::Console { .. } => whole_second(now_ms),
        };
        let event = Event { seq, at_ms, body };
        let text = format!("{prefix}{}\n", to_line(&event));
        if size + text.len() as u64 > MAX_EVENTS_FILE_BYTES {
            return Err(PortError(format!(
                "{EVENTS_FILE} is full ({MAX_EVENTS_FILE_BYTES} bytes)"
            )));
        }
        file.write_all(text.as_bytes())
            .map_err(|e| log_error("write", &e))?;
        size += text.len() as u64;
        prefix = "";
        last = seq;
        progress.apply(&event.body);
        let running = progress
            .running_stage()
            .and_then(|name| run.stages.iter().position(|stage| stage.name == name));
        sink.published(run_id, seq, running);
        if matches!(event.body, EventBody::RunFinished { .. }) {
            sink.finished(run_id, at_ms);
        }
    }
    Ok(())
}
