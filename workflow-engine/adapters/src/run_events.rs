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

use std::collections::{BTreeMap, VecDeque};
use std::fmt::Debug;
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use workflow_core::events::{
    console_text, from_line, gate_names, loop_spans, missing_with_loops, to_line, ConsoleTap,
    ConsoleTaps, Event, EventBody, LoopSpan, Progress, CONSOLE_KEEP_MS, MAX_CONSOLE_LINES, MAX_SEQ,
};
use workflow_core::ports::{Clock, PortError};
use workflow_core::run::{whole_second, Run};

#[cfg(unix)]
use crate::run_store::PRIVATE_FILE;
use crate::run_store::{read_regular, WORKFLOW_FILE};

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

/// Hooks for tests. The integration tests in `tests/` need them public, so they are public items, hidden from the
/// documentation. Nothing outside a test calls them.
#[doc(hidden)]
pub mod test_hooks {
    use std::sync::atomic::Ordering;
    use std::sync::TryLockError;

    use super::{append_lock, PublishHook, RunEvents};

    /// Sets, or with `None` clears, the hook that runs between the append of a stored event and its publish. A test
    /// uses it to stop a store at that point.
    pub fn set_publish_hook(hub: &RunEvents, hook: Option<PublishHook>) {
        *hub.publish_hook
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = hook;
    }

    /// How many times the ring of a run was copied for a reader, by `snapshot` or `snapshot_after`. A test reads it to
    /// see that a poll that waits copies nothing.
    pub fn ring_copies(hub: &RunEvents) -> u64 {
        hub.ring_copies.load(Ordering::SeqCst)
    }

    /// Whether some thread holds the append lock of a run. A test uses it to show that a sink is called under the lock.
    pub fn append_lock_is_held(run_id: &str) -> bool {
        let lock = append_lock(run_id);
        let held = matches!(lock.try_lock(), Err(TryLockError::WouldBlock));
        held
    }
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
    let to = Progress::from_run(run).with_gates(run_gate_names(dir));
    let loops = run_loop_spans(dir);
    // A first look that makes no file, so a run with nothing to add leaves no empty log.
    let seen = read_log(&path, true)?;
    if missing_with_loops(&Progress::replay(&seen.events), &to, &loops).is_empty() {
        return Ok(());
    }
    // The look is taken again under the file lock, in case another process wrote since.
    let mut file = open_locked(&path)?;
    let log = read_open(&file, true)?;
    let mut progress = Progress::replay(&log.events);
    let bodies = missing_with_loops(&progress, &to, &loops);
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
            EventBody::StageState { .. }
            | EventBody::LoopRepeat { .. }
            | EventBody::Console { .. } => whole_second(now_ms),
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

/// What the kept workflow copy says that the log of a run needs: its loops and the names of its gates.
type KeptFacts = (Vec<LoopSpan>, std::collections::BTreeSet<String>);

/// The facts of the workflow kept in the run folder `dir`, so the events of a stage in a loop body carry its pass and a
/// gate gets no `running` event. A copy that cannot be read gives none, and the log then gets no pass, no repeat event
/// and a `running` event for a gate. The copy does not change once a run starts, so its facts are read once per run
/// folder and kept for the next state writes.
fn kept_facts(dir: &Path) -> KeptFacts {
    static KEPT: Mutex<BTreeMap<std::path::PathBuf, KeptFacts>> = Mutex::new(BTreeMap::new());
    let mut kept = KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(facts) = kept.get(dir) {
        return facts.clone();
    }
    let facts = match read_regular(
        &dir.join(WORKFLOW_FILE),
        workflow_core::limits::MAX_FILE_BYTES as u64,
    ) {
        Ok(Some(text)) => (loop_spans(&text), gate_names(&text)),
        // A copy that is not there is looked for again at the next write.
        _ => return Default::default(),
    };
    // A process that serves many runs keeps the facts of a few.
    if kept.len() >= MAX_KEPT_RUNS * 4 {
        kept.clear();
    }
    kept.insert(dir.to_path_buf(), facts.clone());
    facts
}

/// The loops of the workflow kept in the run folder `dir`.
pub(crate) fn run_loop_spans(dir: &Path) -> Vec<LoopSpan> {
    kept_facts(dir).0
}

/// The names of the gates of the workflow kept in the run folder `dir`.
pub(crate) fn run_gate_names(dir: &Path) -> std::collections::BTreeSet<String> {
    kept_facts(dir).1
}

/// How many runs may hold console lines at once.
pub const MAX_KEPT_RUNS: usize = 4;

/// What the hub knows of one run.
#[derive(Debug, Default)]
struct RunLines {
    /// The highest number given out for the run, a stored event or a line.
    high_water: u64,
    /// The highest number handed to the store and not yet told back. A line takes its number above it, so a stored
    /// event that is being appended and a line never share one.
    reserved: u64,
    /// The index of the stage that runs, by the last stored event.
    running: Option<usize>,
    /// The lines kept so far for each stage, by stage index.
    kept: BTreeMap<usize, u64>,
    ring: VecDeque<Event>,
    /// The hub's clock when it saw the run end.
    ended_at: Option<u64>,
}

/// The console lines of the runs a server started, in memory, and the numbering that they share with the stored events.
///
/// It is the [`EventSink`] of the run store, so a number is never given twice to a stored event and a line. It keeps
/// the last [`MAX_CONSOLE_LINES`] lines of a run, for [`CONSOLE_KEEP_MS`] after it saw the run end by its own clock,
/// and the lines of at most [`MAX_KEPT_RUNS`] runs. After the lines are gone it still knows the highest number it gave
/// out for the run. One lock guards it, and it is held for a few operations on memory, never across a file write and
/// never while a line is being cleaned. A run that is never told it finished keeps its lines until the hub goes, so
/// whoever settles a run whose owner is gone must end it through the store.
pub struct RunEvents {
    runs: Mutex<BTreeMap<String, RunLines>>,
    clock: Arc<dyn Clock + Send + Sync>,
    /// Called when the store says an event is in the file, before the hub takes note of it. A test sets it to stop the
    /// store at the point between the append and the publish.
    publish_hook: Mutex<Option<PublishHook>>,
    /// How many times the ring of a run was copied for a reader. A test reads it to see that a poll that waits copies
    /// nothing.
    ring_copies: AtomicU64,
}

/// What [`test_hooks::set_publish_hook`] takes.
pub type PublishHook = Arc<dyn Fn() + Send + Sync>;

/// What a reader sees of one run: the highest number given out, the highest number handed to the store, and the lines
/// still kept, in order.
///
/// `high_water` is not a safe cursor while a reservation is outstanding. A line takes its number above `reserved`, so
/// `high_water` can pass a stored event that is not in the file yet, and a reader that asks for what follows it skips
/// that event. A reader takes its cursor from the last event it gave, and gives nothing above `reserved` until the
/// file holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsoleSnapshot {
    pub high_water: u64,
    /// The highest number handed to the store. It is a stored event that is in the file or being appended. A reader
    /// that does not find it in the file holds back every line above it.
    pub reserved: u64,
    pub lines: Vec<Event>,
}

impl Debug for RunEvents {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RunEvents")
    }
}

impl RunEvents {
    /// A hub that reads time from `clock`.
    pub fn new(clock: Arc<dyn Clock + Send + Sync>) -> Arc<RunEvents> {
        Arc::new(RunEvents {
            runs: Mutex::new(BTreeMap::new()),
            clock,
            publish_hook: Mutex::new(None),
            ring_copies: AtomicU64::new(0),
        })
    }

    /// What a harness takes to give the lines of the sessions of one run to the hub. A session of a stage the run does
    /// not have gives no line.
    pub fn taps(self: &Arc<Self>, run_id: &str, stages: Vec<String>) -> ConsoleTaps {
        let hub = Arc::clone(self);
        let run_id = run_id.to_string();
        ConsoleTaps::new(Arc::new(move |stage: &str| {
            let Some(index) = stages.iter().position(|name| name == stage) else {
                return ConsoleTap::new(Arc::new(|_: &str| {}));
            };
            let (hub, run_id, stage) = (Arc::clone(&hub), run_id.clone(), stage.to_string());
            ConsoleTap::new(Arc::new(move |text: &str| {
                hub.line(&run_id, index, &stage, text);
            }))
        }))
    }

    /// The highest number given out for the run and the lines still kept.
    pub fn snapshot(&self, run_id: &str) -> ConsoleSnapshot {
        self.snapshot_after(run_id, 0)
    }

    /// [`RunEvents::snapshot`] for a reader that has everything up to `after`: when the run's highest number is not above
    /// `after`, the lines are left out, there is no sweep and the ring is not copied.
    pub fn snapshot_after(&self, run_id: &str, after: u64) -> ConsoleSnapshot {
        let now = self.clock.now_ms();
        let mut runs = self.locked();
        if let Some(run) = runs.get(run_id) {
            if after > 0 && run.high_water <= after {
                return ConsoleSnapshot {
                    high_water: run.high_water,
                    reserved: run.reserved,
                    lines: Vec::new(),
                };
            }
        }
        runs.values_mut().for_each(|run| expire(run, now));
        self.ring_copies.fetch_add(1, Ordering::SeqCst);
        runs.get(run_id).map_or(
            ConsoleSnapshot {
                high_water: 0,
                reserved: 0,
                lines: Vec::new(),
            },
            |run| ConsoleSnapshot {
                high_water: run.high_water,
                reserved: run.reserved,
                lines: run.ring.iter().cloned().collect(),
            },
        )
    }

    /// The highest number given out for the run: one integer under the lock, no sweep and no copy of the lines. A
    /// waiting poll asks it on every tick, so it must stay this cheap. Lines the sweep would drop still count here,
    /// which is harmless: the number only says that something changed.
    pub fn high_water(&self, run_id: &str) -> u64 {
        self.locked().get(run_id).map_or(0, |run| run.high_water)
    }

    fn locked(&self) -> MutexGuard<'_, BTreeMap<String, RunLines>> {
        self.runs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Takes a line of the session of stage `index`. It is kept only while that stage is the one that runs. The line is
    /// cleaned before the lock is taken, because a long line takes a while and the store waits on the same lock.
    fn line(&self, run_id: &str, index: usize, stage: &str, raw: &str) {
        let Some(text) = console_text(raw) else {
            return;
        };
        let now = self.clock.now_ms();
        let mut runs = self.locked();
        let Some(run) = runs.get_mut(run_id) else {
            return;
        };
        expire(run, now);
        if run.running != Some(index) {
            return;
        }
        let n = run.kept.entry(index).or_insert(0);
        *n += 1;
        let n = *n;
        let seq = run.high_water.max(run.reserved).saturating_add(1);
        run.high_water = seq;
        if run.ring.len() == MAX_CONSOLE_LINES {
            run.ring.pop_front();
        }
        run.ring.push_back(Event {
            seq,
            at_ms: whole_second(now),
            body: EventBody::Console {
                stage: stage.to_string(),
                n,
                text,
            },
        });
        drop_oldest_beyond_the_limit(&mut runs);
    }
}

/// Drops the lines of a run that ended [`CONSOLE_KEEP_MS`] ago by the clock of the hub.
fn expire(run: &mut RunLines, now: u64) {
    if run
        .ended_at
        .is_some_and(|ended| now.saturating_sub(ended) >= CONSOLE_KEEP_MS)
    {
        run.ring = VecDeque::new();
    }
}

/// Keeps the lines of at most [`MAX_KEPT_RUNS`] runs: the oldest finished one goes first, and the run that is active
/// never does.
fn drop_oldest_beyond_the_limit(runs: &mut BTreeMap<String, RunLines>) {
    while runs.values().filter(|run| !run.ring.is_empty()).count() > MAX_KEPT_RUNS {
        let oldest = runs
            .values_mut()
            .filter(|run| !run.ring.is_empty())
            .filter_map(|run| run.ended_at.map(|ended| (ended, run)))
            .min_by_key(|(ended, _)| *ended);
        match oldest {
            Some((_, run)) => run.ring = VecDeque::new(),
            None => break,
        }
    }
}

impl EventSink for RunEvents {
    fn reserve(&self, run_id: &str, file_last: u64) -> u64 {
        let mut runs = self.locked();
        let run = runs.entry(run_id.to_string()).or_default();
        let next = file_last
            .max(run.high_water)
            .max(run.reserved)
            .saturating_add(1);
        run.reserved = next;
        next
    }

    fn published(&self, run_id: &str, seq: u64, stage_running: Option<usize>) {
        let hook = self
            .publish_hook
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(hook) = hook {
            hook();
        }
        let mut runs = self.locked();
        let run = runs.entry(run_id.to_string()).or_default();
        run.high_water = run.high_water.max(seq);
        run.running = stage_running;
    }

    fn finished(&self, run_id: &str, _at_ms: u64) {
        let now = self.clock.now_ms();
        let mut runs = self.locked();
        runs.values_mut().for_each(|run| expire(run, now));
        let run = runs.entry(run_id.to_string()).or_default();
        run.running = None;
        run.ended_at = Some(now);
        drop_oldest_beyond_the_limit(&mut runs);
    }
}
