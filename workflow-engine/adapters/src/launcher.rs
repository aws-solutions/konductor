// SPDX-License-Identifier: Apache-2.0
//! The process launcher: starts a program as the leader of its own process group, reads its standard output, waits with
//! a deadline and ends the whole group (spec: "Limits", D24).
//!
//! **Signals.** This crate forbids unsafe code and has no signal crate, so a group is signalled by running the system
//! `kill` program with a negative number (`kill -TERM -- -<pgid>`), by its absolute path so that a changed `PATH`
//! cannot replace it. A number below 2 is refused, because `-0` and `-1` mean the caller's own group and every process.
//!
//! **Interrupts.** A launcher given an interrupt flag ([`SystemLauncher::with_interrupt`]) looks at it while it waits.
//! When the flag is set it ends the session's group like a deadline does (terminate, grace period, kill) and reports
//! [`LaunchEnd::Interrupted`]. A launch that begins after the flag was set starts nothing. The flag is set by the
//! caller, which owns the signal handling, so this crate needs no signal crate.
//!
//! **Stops.** A launcher given a stop check ([`SystemLauncher::with_stop_check`]) looks at it while it waits, at once
//! and then at most every [`crate::stop::STOP_POLL`]. When a stop was requested it ends the session's group the same way
//! and reports [`LaunchEnd::Stopped`]. A launch that begins after a stop was requested starts nothing. A turn of the wait
//! takes the first of these that holds: the program exited, an interrupt, a stop, the deadline ([`loop_step`]).
//!
//! **Deadlines.** The wait uses `std::time::Instant`, which does not move when the wall clock is set, and the runner's
//! `Clock` stays for the timestamps in the run state.
//!
//! **A deadline that outlives the owner.** A limit that only the owner loop counts ends with the owner. So the program
//! is started under the system `timeout` program (`timeout -k <grace> <limit> <program> <args>`; `gtimeout` where GNU
//! coreutils has that name, as on macOS). It is looked up on `PATH`, in absolute folders only. `timeout` goes on
//! counting after a SIGKILL of the owner, so the deadline holds without the owner only when `timeout` or `gtimeout` is on
//! `PATH`, and only for the whole group when it is GNU. Without `--foreground` it signals its whole process group at the limit.
//! `--foreground` is not used because it signals only the program and leaves what the program started.
//!
//! What `-k` does after the grace period depends on the program ([`TimeoutFlavor`], read once from `--version`). With
//! GNU `timeout` the kill reaches the whole group, so nothing the session started outlives the limit. With uutils
//! `timeout` (the default on Ubuntu 26.04) the terminate signal reaches the whole group, but the kill reaches only the
//! program. A process the session started that ignores the terminate signal can then outlive the limit when the owner
//! is dead, and its group has no leader, so the next run finds it by its marker (see "Markers" below). While the owner
//! lives, its loop ends the whole group itself (terminate, grace period, kill), so the difference matters only after
//! the owner was killed.
//!
//! `timeout` is the group leader. The launcher starts it as the leader of a new group (`process_group(0)`), and
//! `timeout` makes itself a group leader, which for a process that already is one changes nothing. So the recorded
//! group number is the process number of `timeout`, the sweep compares the start time of that process, and a signal to
//! the group reaches `timeout` and the program.
//!
//! **A group without a leader.** The group step of the sweep can match a group only while its leader is alive with the
//! recorded start time. A group loses its leader when the owner is dead and a member outlives the leader: the program
//! exits by itself while it has a background child (any background process the agent started, not only one that ignores
//! the terminate signal), `timeout` exits with it, and the child is left in the group. The group cannot be matched
//! then, so the sweep finds the members another way.
//!
//! **Markers.** Where `/proc` can be read (Linux), each launch gets a random token, 32 lower-case hex digits, in its
//! environment as `KONDUCTOR_SESSION_MARKER`, and the group record keeps it. A launch that cannot get random bytes
//! there is not started. After a hard kill, the next run (or a reader that settles the run, such as the canvas) ends
//! the processes of the same user that still carry the token and are still in the recorded group, through
//! [`crate::members`]: the terminate signal, the grace period, the kill. It does this after the group step, so it finds
//! the members of a group whose leader ended. A process that carries the token but left the group (a daemon, a tmux
//! server, a build daemon) is not ended: the run lists it, with its number, command name and start time, and says how
//! to end it, because a person may have terminals in it. [`SystemLauncher::with_end_leftovers`] (`--end-leftovers` of
//! `flow run` and `flow view`) ends those too. A live stop never looks for members. The token is a membership check,
//! not a secret, and a process that only holds it gains nothing it did not have. What the search cannot find: a
//! process that built a new environment (`env -i`), one whose environment it cannot read (it is counted and named in a
//! warning, and never signalled), and, where there is no `/proc` (macOS), any member of a group that lost its leader.
//! With GNU `timeout` and a live owner the whole group is ended, so the leaderless case needs the owner dead.
//!
//! The owner loop keeps its own deadline as a second line. Under `timeout` it comes after the limit, the grace period
//! and [`AFTER_KILL`], because a terminate signal that reaches `timeout` before its own limit makes `timeout` 8.22 kill
//! at the limit without the grace period, and two parties signalling at the same moment would race. If neither
//! program is found the program runs directly, the owner loop enforces the limit at the limit, and the limit lasts only
//! while the owner does ([`SystemLauncher::guards_limit`], [`NO_TIMEOUT_WARNING`]).
//!
//! **Status 124 and 137.** `timeout` exits 124 for a program it stopped at the limit, and the kill after the grace
//! period gives 137 (it kills its own group). Under `timeout`, the launcher reads one of the two as
//! [`LaunchEnd::TimedOut`] only when its own monotonic clock has reached the limit since it started `timeout`, which
//! only runs its count after that. A program that exits with 124 or 137 earlier is a program that exited, as it is
//! without `timeout`.
//!
//! **Which process a group number means.** A group is recorded with the start time of its leader. A later process can
//! get the same number, so the sweep signals a group only when its leader has the recorded start time. On Linux the
//! start time is read from `/proc/<pid>/stat` (field 22, in clock ticks since boot) and the boot id, so a reboot cannot
//! make two starts look equal. Where there is no `/proc`, which is macOS, it is read with `ps -o lstart=` under
//! `LC_ALL=C`, to the second. The text is for this module only. The leader is also checked to lead its own group.
//!
//! **Console lines.** A launch with a console tap ([`ProcessLauncher::launch_tapped`]) gives each line of the program's
//! standard output to the tap as the program writes it, through a splitter that holds at most 64 KiB of an unfinished
//! line. The tap is closed when the launch returns, so a reader that is still running, or a process that left the
//! group, gives no line to the session that follows. Standard error is never given to the tap.
//!
//! **No inherited files.** Rust opens every file with close-on-exec, so a session does not inherit the run lock or any
//! other file this process holds. The session gets no standard input unless its launch asks for a pipe, which a
//! thread of its own writes ([`ThreadedInput`]). Its standard error is read on its own thread, and
//! the last [`MAX_SESSION_STDERR_BYTES`] of it go back to the caller, for the terminal and the stage's output file.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::clock::MonotonicClock;
use crate::marker;
use crate::members::{self, ProcessTable, Waits};
use crate::stop::{StopCheck, STOP_POLL};
use workflow_core::checks::CheckPorts;
use workflow_core::events::ConsoleTap;
use workflow_core::input::{LinePipe, PipeClosed, UserLines};
use workflow_core::limits::{
    CHECK_TIME_LIMIT_MS, KILL_GRACE_MS, MAX_CHECK_RUN_MS, MAX_SESSION_STDERR_BYTES,
};
use workflow_core::ports::{
    GroupState, Launch, LaunchEnd, Launched, MemberEnd, ProcessGroup, ProcessLauncher, MARKER_VAR,
};
use workflow_core::runner::keep_tail;

/// How often the wait looks at the program and its group.
const POLL: Duration = Duration::from_millis(20);
/// How long after a kill the group gets to disappear before the end is reported as failed.
pub(crate) const AFTER_KILL: Duration = Duration::from_secs(2);
/// A limit that is longer than a year is a year, so the number handed to `timeout` and the clock sum stay in range.
pub(crate) const LONGEST_LIMIT: Duration = Duration::from_secs(365 * 24 * 3600);
/// The programs that stop another after a limit, in the order they are tried.
const TIMEOUT_PROGRAMS: [&str; 2] = ["timeout", "gtimeout"];
/// What to tell the user when no such program is found.
pub const NO_TIMEOUT_WARNING: &str = "Neither `timeout` nor `gtimeout` was found on PATH, so the time limit of a \
session or a check lasts only while this command runs. If this command is killed, the session or check runs on until \
the next run ends it. GNU \
coreutils provides `timeout` (on macOS, `brew install coreutils` provides `gtimeout`).";

/// Which `timeout` the launcher found. Both end the program at the limit and send the terminate signal to the whole
/// group. They differ in the kill: GNU `timeout` ends the whole group, and others (uutils, the default on Ubuntu
/// 26.04) end only the program, so a process it started that ignores the terminate signal can outlive the limit when
/// the owner is gone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimeoutFlavor {
    /// `timeout --version` names GNU coreutils: the kill reaches the whole group.
    Gnu,
    /// Anything else: the kill is taken to reach only the program.
    Other,
}

/// How long `timeout --version` may take before the flavor is taken as [`TimeoutFlavor::Other`].
const VERSION_WAIT: Duration = Duration::from_secs(2);

/// Starts programs in their own process group and ends groups.
#[derive(Debug, Clone)]
pub struct SystemLauncher {
    grace: Duration,
    interrupt: Option<Arc<AtomicBool>>,
    /// The folders `timeout` is looked up in, as a `PATH` list. `None` is the `PATH` of this process at each launch.
    search: Option<OsString>,
    /// The `PATH` value that a session's `PATH` is made from. `None` is the `PATH` of this process at each launch.
    session_search: Option<OsString>,
    /// Where the `kill` program is looked for, instead of its usual places. `None` is the usual places.
    kill_search: Option<Vec<PathBuf>>,
    /// What the line printed when a stop begins says about a second signal.
    second_signal: &'static str,
    /// Where a launch's marker comes from. Production always uses the random source; only a test builds a launcher
    /// with another one (`with_marker_source`).
    marker_source: fn() -> std::io::Result<[u8; 16]>,
    /// Whether a launch gets a marker, instead of what `/proc` says. Production never sets it, so it is `None`; only a
    /// test sets it (`with_marker_applies`).
    covered: Option<bool>,
    /// Whether the sweep of an abandoned run also ends a process that carries the marker but left the recorded group.
    end_leftovers: bool,
    /// The look for a stop request, if the owner has one.
    stop: Option<StopCheck>,
    /// The least time between two looks for a stop request.
    stop_poll: Duration,
}

/// What a second signal does when the owner only sets the flag, as `flow run` does.
const SECOND_SIGNAL_IGNORED: &str = "Another signal is ignored until it has ended.";

impl Default for SystemLauncher {
    fn default() -> SystemLauncher {
        SystemLauncher::new()
    }
}

impl SystemLauncher {
    /// A launcher that waits [`KILL_GRACE_MS`] between the terminate signal and the kill.
    pub fn new() -> SystemLauncher {
        SystemLauncher::with_grace_ms(KILL_GRACE_MS)
    }

    /// A launcher with another grace period. A test uses a short one, so it does not wait ten seconds.
    pub fn with_grace_ms(ms: u64) -> SystemLauncher {
        SystemLauncher {
            grace: Duration::from_millis(ms),
            interrupt: None,
            search: None,
            session_search: None,
            kill_search: None,
            second_signal: SECOND_SIGNAL_IGNORED,
            marker_source: marker::random_bytes,
            covered: None,
            end_leftovers: false,
            stop: None,
            stop_poll: STOP_POLL,
        }
    }

    /// A launcher that ends its session and starts no other once `check` says a stop was requested.
    pub fn with_stop_check(mut self, check: StopCheck) -> SystemLauncher {
        self.stop = Some(check);
        self
    }

    /// Looks for a stop request at most every `poll`. A test uses a short one.
    pub fn with_stop_poll(mut self, poll: Duration) -> SystemLauncher {
        self.stop_poll = poll;
        self
    }

    fn stop_look(&self) -> bool {
        self.stop.as_ref().is_some_and(StopCheck::look)
    }

    /// The waits of a sweep for the members of a group: this launcher's grace period, then the wait after the kill.
    fn waits(&self) -> Waits {
        Waits {
            grace: self.grace,
            after_kill: AFTER_KILL,
            poll: POLL,
        }
    }

    /// Takes the bytes of each launch's marker from `source`, so a test can make it fail.
    #[cfg(test)]
    fn with_marker_source(mut self, source: fn() -> std::io::Result<[u8; 16]>) -> SystemLauncher {
        self.marker_source = source;
        self
    }

    /// Says whether a launch gets a marker, instead of asking `/proc`.
    #[cfg(test)]
    fn with_marker_applies(mut self, covered: bool) -> SystemLauncher {
        self.covered = Some(covered);
        self
    }

    /// Whether a launch gets a marker: `/proc` can be read, so a process that carries it can be recognised later.
    fn marker_applies(&self) -> bool {
        self.covered.unwrap_or_else(proc_is_readable)
    }

    /// Makes the sweep of an abandoned run end the processes that carry the marker and left the recorded group too. By
    /// default they are listed and left running.
    pub fn with_end_leftovers(mut self, end: bool) -> SystemLauncher {
        self.end_leftovers = end;
        self
    }

    /// Says in the line printed when a stop begins what a second signal does, for an owner whose handler ends the
    /// process on it.
    pub fn with_second_signal_note(mut self, note: &'static str) -> SystemLauncher {
        self.second_signal = note;
        self
    }

    /// Looks for the `kill` program only at `paths`. A test uses it to start with no `kill`, as on an image that has
    /// none, without changing the machine.
    pub fn with_kill_search(mut self, paths: Vec<PathBuf>) -> SystemLauncher {
        self.kill_search = Some(paths);
        self
    }

    /// Looks for `timeout` and `gtimeout` in the folders of `path` (a `PATH` list of absolute folders) instead of in
    /// `PATH`. A test uses it to start with no such program, without changing the environment of the whole process.
    pub fn with_timeout_search(mut self, path: impl Into<OsString>) -> SystemLauncher {
        self.search = Some(path.into());
        self
    }

    /// Makes a session's `PATH` from `path` (a `PATH` list) instead of from the `PATH` of this process. A test uses it
    /// to give a session a relative folder without changing the environment of the whole process.
    pub fn with_session_path(mut self, path: impl Into<OsString>) -> SystemLauncher {
        self.session_search = Some(path.into());
        self
    }

    /// The `PATH` list that a session's `PATH` is made from, before its relative folders are dropped.
    pub(crate) fn session_search(&self) -> Option<OsString> {
        self.session_search
            .clone()
            .or_else(|| std::env::var_os("PATH"))
    }

    /// Whether a session's time limit is held by a program other than this one, so that it lasts if this process is
    /// killed. False when no `timeout` or `gtimeout` is found: the limit then lasts only as long as the owner.
    pub fn guards_limit(&self) -> bool {
        self.timeout_program().is_some()
    }

    /// The flavor of the `timeout` this launcher would use, or `None` when it finds none. It is read once for each
    /// program path and kept for the life of the process.
    pub fn timeout_flavor(&self) -> Option<TimeoutFlavor> {
        self.timeout_program().map(|path| flavor_of(&path))
    }

    pub(crate) fn timeout_program(&self) -> Option<PathBuf> {
        find_timeout(self.search.as_deref())
    }

    /// A launcher that ends its session and starts no other once `flag` is set. The caller sets it from a signal
    /// handler, so the owner can end the session group before it exits.
    pub fn with_interrupt(mut self, flag: Arc<AtomicBool>) -> SystemLauncher {
        self.interrupt = Some(flag);
        self
    }

    /// The grace period between the terminate signal and the kill.
    pub(crate) fn grace(&self) -> Duration {
        self.grace
    }

    /// Whether the interrupt flag is set.
    pub(crate) fn interrupted(&self) -> bool {
        self.interrupt
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::SeqCst))
    }

    /// The interrupt flag this launcher looks at, for a caller that waits on its own and has to look at it too.
    pub(crate) fn interrupt_flag(&self) -> Option<Arc<AtomicBool>> {
        self.interrupt.clone()
    }

    /// The stop check this launcher looks at, for a caller that waits on its own and has to look at it too.
    pub(crate) fn stop_check(&self) -> Option<StopCheck> {
        self.stop.clone()
    }

    /// The identity of a process: the group it leads and its start time, or `None` if there is no such process.
    pub fn identify(pid: u32) -> Option<ProcessGroup> {
        let found = proc_identity(pid).or_else(|| ps_identity(pid))?;
        (found.pgid == pid).then_some(ProcessGroup {
            pgid: pid,
            started: found.started,
            deadline_ms: None,
            marker: None,
        })
    }
}

struct Identity {
    pgid: u32,
    started: String,
}

/// The bytes read from a program's standard output, the last `keep` of them.
pub(crate) struct Tail {
    bytes: Vec<u8>,
    /// Every byte pushed, kept or not.
    seen: usize,
    keep: usize,
    /// The first `keep_head` bytes of the stream, held apart from the tail so that a long output still has its start.
    head: Vec<u8>,
    keep_head: usize,
}

impl Tail {
    fn push(&mut self, chunk: &[u8]) {
        // The head fills once from the start and never grows past `keep_head`, so its memory is bounded by it.
        let room = self.keep_head.saturating_sub(self.head.len());
        self.head.extend_from_slice(&chunk[..room.min(chunk.len())]);
        self.seen += chunk.len();
        self.bytes.extend_from_slice(chunk);
        // Cut only when the buffer holds twice what is kept, so each byte is moved a few times at most.
        if self.bytes.len() > self.keep.saturating_mul(2) {
            let cut = self.bytes.len() - self.keep;
            self.bytes.drain(..cut);
        }
    }

    pub(crate) fn text(&self, keep: usize) -> String {
        self.kept(keep).0
    }

    /// [`Tail::text`], and whether any byte of the stream is not in it.
    pub(crate) fn kept(&self, keep: usize) -> (String, bool) {
        let text = String::from_utf8_lossy(&self.bytes);
        let kept = keep_tail(&text, keep);
        let cut = self.seen > self.bytes.len() || kept.len() < text.len();
        (kept.to_string(), cut)
    }

    /// The head as text. A character that the cut at `keep_head` splits is dropped whole, not turned into U+FFFD, so the
    /// head only ever holds characters that the program wrote. A byte that is not UTF-8 in the middle is still replaced.
    fn head_text(&self) -> String {
        match std::str::from_utf8(&self.head) {
            Ok(text) => text.to_string(),
            Err(error) if error.error_len().is_none() => {
                String::from_utf8_lossy(&self.head[..error.valid_up_to()]).into_owned()
            }
            Err(_) => String::from_utf8_lossy(&self.head).into_owned(),
        }
    }
}

/// The most bytes of one unfinished line that [`LineSplitter`] holds.
const MAX_PENDING_LINE_BYTES: usize = 64 * 1024;

/// Cuts a byte stream into lines. It holds at most [`MAX_PENDING_LINE_BYTES`] of an unfinished line: past that it gives
/// the line cut there and drops the rest of it up to the next newline, so a program that never writes one cannot make
/// it grow.
#[derive(Default)]
struct LineSplitter {
    pending: Vec<u8>,
    /// The rest of a line that was given cut is being dropped.
    skipping: bool,
}

impl LineSplitter {
    fn push(&mut self, bytes: &[u8], give: &mut dyn FnMut(&str)) {
        for piece in bytes.split_inclusive(|&b| b == b'\n') {
            let (body, ends) = match piece.strip_suffix(b"\n") {
                Some(body) => (body, true),
                None => (piece, false),
            };
            if !self.skipping {
                let room = MAX_PENDING_LINE_BYTES - self.pending.len();
                self.pending
                    .extend_from_slice(&body[..room.min(body.len())]);
                if body.len() > room {
                    self.give(give);
                    self.skipping = true;
                }
            }
            if ends {
                if !self.skipping {
                    self.give(give);
                }
                self.skipping = false;
            }
        }
    }

    /// Gives what is left, a last line that no newline ended.
    fn finish(&mut self, give: &mut dyn FnMut(&str)) {
        if !self.skipping && !self.pending.is_empty() {
            self.give(give);
        }
        self.skipping = false;
    }

    fn give(&mut self, give: &mut dyn FnMut(&str)) {
        let line = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        give(line.strip_suffix('\r').unwrap_or(&line));
    }
}

/// Reads `stream` on its own thread from the start, keeping its last `keep` bytes and its first `keep_head` bytes, so a chatty program never blocks on
/// a full pipe. The receiver gets a message when the stream ends. `None` if the thread could not start.
pub(crate) fn read_tail(
    mut stream: impl Read + Send + 'static,
    name: &str,
    keep: usize,
    keep_head: usize,
    tap: Option<ConsoleTap>,
) -> Option<(Arc<Mutex<Tail>>, Receiver<()>)> {
    let tail = Arc::new(Mutex::new(Tail {
        bytes: Vec::new(),
        seen: 0,
        keep,
        head: Vec::new(),
        keep_head,
    }));
    let (done, finished) = mpsc::channel();
    let reader = Arc::clone(&tail);
    thread::Builder::new()
        .name(name.to_string())
        .spawn(move || {
            let mut chunk = [0u8; 16 * 1024];
            let mut lines = LineSplitter::default();
            while let Ok(n) = stream.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                reader
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(&chunk[..n]);
                if let Some(tap) = &tap {
                    lines.push(&chunk[..n], &mut |line| tap.line(line));
                }
            }
            if let Some(tap) = &tap {
                lines.finish(&mut |line| tap.line(line));
            }
            let _ = done.send(());
        })
        .ok()?;
    Some((tail, finished))
}

/// How long a write of one line waits to hear that it reached the session's input.
const INPUT_WRITE_WAIT: Duration = Duration::from_secs(2);

/// A session's standard input, written on a thread of its own, so a session that stops reading never blocks the caller.
/// Each line waits up to [`INPUT_WRITE_WAIT`] for the thread to say whether it was written, and a line not written by
/// then counts as not arrived. The thread skips a line whose caller stopped waiting, so of the lines reported as not
/// arrived only one it had already begun can still arrive. The input ends when the [`UserLines`] that holds it is closed
/// or dropped.
struct ThreadedInput(mpsc::Sender<(String, mpsc::Sender<bool>, Arc<AtomicBool>)>);

impl LinePipe for ThreadedInput {
    fn write_line(&mut self, line: &str) -> Result<(), PipeClosed> {
        let (done, written) = mpsc::channel();
        let given_up = Arc::new(AtomicBool::new(false));
        self.0
            .send((format!("{line}\n"), done, Arc::clone(&given_up)))
            .map_err(|_| PipeClosed)?;
        // shortcut: the line the thread is writing when the wait ends can still reach a session that starts reading
        // later, though it was reported as not sent. Ending the session on a timeout would close that.
        match written.recv_timeout(INPUT_WRITE_WAIT) {
            Ok(true) => Ok(()),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                given_up.store(true, Ordering::SeqCst);
                Err(PipeClosed)
            }
            _ => Err(PipeClosed),
        }
    }
}

fn input_writer(mut stdin: impl Write + Send + 'static) -> Option<ThreadedInput> {
    let (send, lines) = mpsc::channel::<(String, mpsc::Sender<bool>, Arc<AtomicBool>)>();
    thread::Builder::new()
        .name("session-input".to_string())
        .spawn(move || {
            for (line, done, given_up) in lines {
                if given_up.load(Ordering::SeqCst) {
                    continue;
                }
                let ok = stdin
                    .write_all(line.as_bytes())
                    .and_then(|()| stdin.flush())
                    .is_ok();
                let _ = done.send(ok);
                if !ok {
                    break;
                }
            }
        })
        .ok()?;
    Some(ThreadedInput(send))
}

impl SystemLauncher {
    /// Runs a launch. Each line the program writes to its standard output goes to `tap` as it is written.
    fn launch_with(
        &mut self,
        launch: &Launch,
        tap: Option<&ConsoleTap>,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        let ended = |end: LaunchEnd| Launched {
            end,
            output: String::new(),
            head: String::new(),
            errors: String::new(),
            output_cut: false,
            errors_cut: false,
        };
        let not_started = |why: String| ended(LaunchEnd::NotStarted(why));
        // An interrupt that came before this session starts keeps it from starting.
        if self.interrupted() {
            return ended(LaunchEnd::Interrupted);
        }
        if self.stop_look() {
            return ended(LaunchEnd::Stopped);
        }
        // Without `kill` a group cannot be ended. The fallback of ending only the process this one started would leave
        // the program running with no limit when it runs under `timeout`, so nothing is started.
        let kill_found = match &self.kill_search {
            Some(paths) => paths.iter().any(|path| path.is_file()),
            None => kill_available(),
        };
        if !kill_found {
            return not_started(
                "the `kill` program was not found (/bin/kill or /usr/bin/kill), so a session's process group could not \
                 be ended. Install it (the procps or util-linux package), then run the workflow again"
                    .to_string(),
            );
        }
        // Where `/proc` can be read, each launch carries a marker that the group record keeps, and a launch that cannot
        // get one is not started. Where it cannot be read, the launch starts as it always did, with no marker.
        let marker = if self.marker_applies() {
            match (self.marker_source)() {
                Ok(bytes) => Some(marker::marker_from(bytes)),
                Err(why) => {
                    return not_started(format!(
                        "no marker could be made for it ({why}), so the processes it starts could not be found again \
                         after the owner is killed"
                    ))
                }
            }
        } else {
            None
        };
        let limit = Duration::from_millis(launch.time_limit_ms)
            .clamp(Duration::from_millis(1), LONGEST_LIMIT);
        // Under `timeout` the program is not the process this one starts, so a program that is missing would only show
        // as the status of `timeout`. It is looked for first, so it is reported as not started, as it is without.
        let guard = self.timeout_program();
        if guard.is_some() {
            if let Some(why) = program_problem(launch.program, Path::new(launch.cwd)) {
                return not_started(why);
            }
        }
        let mut command = match &guard {
            Some(timeout) => {
                let mut command = Command::new(timeout);
                command
                    .args(["-k", &seconds_arg(self.grace.max(Duration::from_millis(1)))])
                    .arg(seconds_arg(limit))
                    .arg(launch.program);
                command
            }
            None => Command::new(launch.program),
        };
        command
            .args(launch.args)
            .current_dir(Path::new(launch.cwd))
            // The program starts in the project, so a relative folder of `PATH` would let a file of the project stand
            // in for the interpreter that a script of the program looks up by name.
            .env(
                "PATH",
                absolute_path_entries(&self.session_search().unwrap_or_default()),
            )
            .stdin(if launch.input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            });
        // One pipe for both streams keeps what the program wrote in the order it wrote it, which two pipes read by two
        // threads cannot promise.
        let mut merged = None;
        if launch.merge_errors {
            let pipe = std::io::pipe()
                .and_then(|(reader, writer)| Ok((reader, writer.try_clone()?, writer)));
            match pipe {
                Ok((reader, for_output, for_errors)) => {
                    command.stdout(for_output).stderr(for_errors);
                    merged = Some(reader);
                }
                Err(error) => return not_started(format!("its output could not be read: {error}")),
            }
        } else {
            command.stdout(Stdio::piped()).stderr(Stdio::piped());
        }
        if let Some(marker) = &marker {
            command.env(MARKER_VAR, marker);
        }
        make_group_leader(&mut command);
        // The limit counts from here. `timeout` starts its own count after this, so when it ends the program at the
        // limit this clock has reached it too.
        let begun = Instant::now();
        let wall_deadline = unix_ms(SystemTime::now()).saturating_add(duration_ms(limit));
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => return not_started(format!("{}: {error}", launch.program)),
        };
        let pgid = child.id();
        // The command holds the write ends of a merged pipe, and the reader sees the end of the stream only when
        // every write end is closed.
        drop(command);
        // The writer is handed over before any output is read, so the caller has it by the time a first reply comes.
        if let Some(input) = launch.input {
            match child.stdin.take().and_then(input_writer) {
                Some(pipe) => (input.0)(UserLines::new(Box::new(pipe))),
                None => {
                    self.stop_group(pgid, Some(&mut child));
                    return not_started("its standard input could not be opened".to_string());
                }
            }
        }

        // The streams are read from the start, so a chatty program never blocks on a full pipe while the group is
        // being recorded.
        let output_stream: Option<Box<dyn Read + Send>> = match merged {
            Some(reader) => Some(Box::new(reader)),
            None => child
                .stdout
                .take()
                .map(|stream| Box::new(stream) as Box<dyn Read + Send>),
        };
        let out = output_stream.and_then(|stream| {
            read_tail(
                stream,
                "session-output",
                launch.keep_output_bytes,
                launch.keep_head_bytes,
                tap.cloned(),
            )
        });
        // A merged stream has no separate error stream: `Some(None)` is that, and `None` is a stream that failed.
        let err = if launch.merge_errors {
            Some(None)
        } else {
            child.stderr.take().and_then(|stream| {
                read_tail(stream, "session-errors", MAX_SESSION_STDERR_BYTES, 0, None).map(Some)
            })
        };
        let (Some((tail, finished)), Some(error_side)) = (out, err) else {
            self.stop_group(pgid, Some(&mut child));
            return not_started("its output could not be read".to_string());
        };
        let (error_tail, errors_finished) = match error_side {
            Some((tail, finished)) => (Some(tail), Some(finished)),
            None => (None, None),
        };

        // The group is recorded right after the spawn. If the record cannot be made while the program still runs, it
        // is stopped and never counted as started.
        match SystemLauncher::identify(pgid) {
            Some(mut group) => {
                group.deadline_ms = Some(wall_deadline);
                group.marker = marker;
                if let Err(why) = started(&group) {
                    self.stop_group(pgid, Some(&mut child));
                    return not_started(format!(
                        "its process group could not be recorded, so it was stopped: {why}"
                    ));
                }
            }
            None => {
                if matches!(child.try_wait(), Ok(None)) {
                    self.stop_group(pgid, Some(&mut child));
                    return not_started(
                        "its start time could not be read, so its process group could not be recorded".to_string(),
                    );
                }
            }
        }

        // Under `timeout` this loop is the second line: a terminate signal that reaches `timeout` before its own limit
        // makes some versions kill at the limit without the grace period, so the loop waits until `timeout` has had
        // its limit, its grace period and a moment more before it ends the group itself.
        let deadline = match guard {
            Some(_) => begun + limit + self.grace + AFTER_KILL,
            None => begun + limit,
        };
        // Whether the program ended by itself or at the limit under `timeout`, as against being ended by this loop.
        let mut ended_by_itself = false;
        let mut look = StopLook::new(self.stop_poll);
        let end = loop {
            let exited = match child.try_wait() {
                Ok(exited) => exited,
                Err(error) => {
                    self.stop_group(pgid, Some(&mut child));
                    return not_started(format!("waiting for it failed: {error}"));
                }
            };
            let interrupted = exited.is_none() && self.interrupted();
            let stop = exited.is_none() && !interrupted && look.due() && self.stop_look();
            match loop_step(exited, interrupted, stop, Instant::now() >= deadline) {
                LoopStep::Exited(status) => {
                    ended_by_itself = true;
                    let code = exit_status(&status);
                    // 124 and 137 are what `timeout` gives for a program it stopped. They count only after the limit,
                    // so a program that exits with one of them earlier is a program that exited.
                    let stopped =
                        guard.is_some() && matches!(code, 124 | 137) && begun.elapsed() >= limit;
                    break if stopped {
                        LaunchEnd::TimedOut
                    } else {
                        LaunchEnd::Exited(code)
                    };
                }
                LoopStep::Interrupted => {
                    // A user who waits up to the grace period for the session to end sees why. A second signal is
                    // ignored from here on: the handlers only set the flag, which is already set, so Ctrl-C again does
                    // not cut the grace period short, and only SIGKILL ends this process at once.
                    let _ = writeln!(
                        std::io::stderr(),
                        "konductor flow: stopping the session, which can take up to {} seconds. {}",
                        self.grace.as_secs().max(1),
                        self.second_signal
                    );
                    self.stop_group(pgid, Some(&mut child));
                    break LaunchEnd::Interrupted;
                }
                LoopStep::Stopped => {
                    let _ = writeln!(
                        std::io::stderr(),
                        "konductor flow: a stop was requested, so the session is being ended, which can take up to {} \
                         seconds.",
                        (self.grace + AFTER_KILL).as_secs().max(1)
                    );
                    self.stop_group(pgid, Some(&mut child));
                    break LaunchEnd::Stopped;
                }
                LoopStep::TimedOut => {
                    self.stop_group(pgid, Some(&mut child));
                    break LaunchEnd::TimedOut;
                }
                LoopStep::Wait => {
                    thread::sleep(POLL.min(deadline.saturating_duration_since(Instant::now())))
                }
            }
        };
        if ended_by_itself && group_exists(pgid) {
            // The program ended and left processes behind. They hold its output open, so they end with their group.
            // This also covers `timeout`, which ends once the program does, even if a child of it ignored the signal.
            self.stop_group(pgid, None);
        }
        // A stream ends when every holder of its pipe has ended. A holder that left the group keeps it open, so the
        // wait is bounded, by one grace period for both, and what was read so far is kept.
        let until = Instant::now() + self.grace;
        for finished in [Some(&finished), errors_finished.as_ref()]
            .into_iter()
            .flatten()
        {
            let _ = finished.recv_timeout(until.saturating_duration_since(Instant::now()));
        }
        let kept = |tail: &Mutex<Tail>, keep: usize| {
            tail.lock()
                .unwrap_or_else(PoisonError::into_inner)
                .kept(keep)
        };
        let head = tail
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .head_text();
        let (output, output_cut) = kept(&tail, launch.keep_output_bytes);
        let (errors, errors_cut) = error_tail.map_or_else(Default::default, |tail| {
            kept(&tail, MAX_SESSION_STDERR_BYTES)
        });
        Launched {
            end,
            output,
            head,
            errors,
            output_cut,
            errors_cut,
        }
    }
}

impl ProcessLauncher for SystemLauncher {
    fn launch(
        &mut self,
        launch: &Launch,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        self.launch_with(launch, None, started)
    }

    fn launch_tapped(
        &mut self,
        launch: &Launch,
        tap: &ConsoleTap,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        let launched = self.launch_with(launch, Some(tap), started);
        // The reader of the output can outlive the launch, by one grace period at most, and a process that left the
        // group can go on writing. Neither gives a line to whatever session comes next.
        tap.close();
        launched
    }

    fn group_state(&mut self, group: &ProcessGroup) -> GroupState {
        if !usable_group(group.pgid) {
            return GroupState::Unknown(format!("{} is not a process group number", group.pgid));
        }
        if !kill_available() {
            return GroupState::Unknown("the `kill` program was not found".to_string());
        }
        // A record that names this process's own group would end the run that is reading it.
        if own_group() == Some(group.pgid) {
            return GroupState::Unknown("it is the process group of this command".to_string());
        }
        if !group_exists(group.pgid) {
            return GroupState::Gone;
        }
        match proc_identity(group.pgid).or_else(|| ps_identity(group.pgid)) {
            // The group exists but its leader does not, so its start time cannot be compared. Signalling it would be a
            // guess about which process the number now means.
            None => GroupState::Unknown(
                "its leader has ended and its start time cannot be checked".to_string(),
            ),
            Some(found) if found.pgid != group.pgid || found.started != group.started => {
                GroupState::Differs
            }
            Some(_) => GroupState::Matches,
        }
    }

    fn end_group(&mut self, group: &ProcessGroup) -> Result<(), String> {
        if !usable_group(group.pgid) {
            return Err(format!("{} is not a process group number", group.pgid));
        }
        if !kill_available() {
            return Err("the `kill` program was not found".to_string());
        }
        if own_group() == Some(group.pgid) {
            return Err("it is the process group of this command".to_string());
        }
        self.stop_group(group.pgid, None);
        if group_exists(group.pgid) {
            Err(format!(
                "process group {} is still running after the kill signal",
                group.pgid
            ))
        } else {
            Ok(())
        }
    }

    #[cfg(unix)]
    fn end_members(&mut self, marker: &str, pgid: u32) -> MemberEnd {
        members::end_members_with(
            &mut members::ProcTable::new(),
            marker,
            pgid,
            self.end_leftovers,
            self.waits(),
        )
    }

    #[cfg(not(unix))]
    fn end_members(&mut self, _marker: &str, _pgid: u32) -> MemberEnd {
        MemberEnd::NotCovered("this platform has no /proc".to_string())
    }
}

/// Whether `/proc` can be searched on this machine, so that a launch gets a marker.
#[cfg(unix)]
fn proc_is_readable() -> bool {
    members::ProcTable::new().covered().is_ok()
}

#[cfg(not(unix))]
fn proc_is_readable() -> bool {
    false
}

/// What one turn of the wait loop does.
#[derive(Debug, PartialEq, Eq)]
enum LoopStep<S> {
    Exited(S),
    Interrupted,
    Stopped,
    TimedOut,
    Wait,
}

/// The first of these that holds, in this order: the program exited, an interrupt, a stop, the deadline. A program that
/// exited is never reported as stopped, and an interrupt is reported before a stop that came with it. The stop is looked
/// at no more often than every `STOP_POLL`, so a marker that lands within one poll before the deadline can lose to it:
/// that is by design, the order here is only the order of what the loop has seen.
fn loop_step<S>(
    exited: Option<S>,
    interrupted: bool,
    stop: bool,
    deadline_passed: bool,
) -> LoopStep<S> {
    match exited {
        Some(status) => LoopStep::Exited(status),
        None if interrupted => LoopStep::Interrupted,
        None if stop => LoopStep::Stopped,
        None if deadline_passed => LoopStep::TimedOut,
        None => LoopStep::Wait,
    }
}

/// Tells when the stop check is next to be looked at: at once, and then once `poll` has passed since the last look.
struct StopLook {
    poll: Duration,
    last: Option<Instant>,
}

impl StopLook {
    fn new(poll: Duration) -> StopLook {
        StopLook { poll, last: None }
    }

    fn due(&mut self) -> bool {
        let now = Instant::now();
        let due = self
            .last
            .is_none_or(|last| now.saturating_duration_since(last) >= self.poll);
        if due {
            self.last = Some(now);
        }
        due
    }
}

impl SystemLauncher {
    /// Sends the terminate signal to the group, waits the grace period for it to empty, then kills what is left. When
    /// `child` is the group's leader and this process started it, it is reaped as it ends: a leader that is a zombie
    /// still counts as a member of its group.
    pub(crate) fn stop_group(&self, pgid: u32, mut child: Option<&mut std::process::Child>) {
        let mut reap = |wait: bool| {
            if let Some(child) = child.as_deref_mut() {
                if wait {
                    let _ = child.wait();
                } else {
                    let _ = child.try_wait();
                }
            }
        };
        if !kill_available() {
            // Without the program only the leader can be ended, and only the one this process started.
            if let Some(child) = child {
                let _ = child.kill();
                let _ = child.wait();
            }
            return;
        }
        signal_group(pgid, "TERM");
        let until = Instant::now() + self.grace;
        loop {
            reap(false);
            if !group_exists(pgid) {
                reap(true);
                return;
            }
            if Instant::now() >= until {
                break;
            }
            thread::sleep(POLL.min(until.saturating_duration_since(Instant::now())));
        }
        signal_group(pgid, "KILL");
        let until = Instant::now() + AFTER_KILL;
        while Instant::now() < until {
            reap(false);
            if !group_exists(pgid) {
                break;
            }
            thread::sleep(POLL);
        }
        reap(false);
    }
}

/// `1.500s`: the form of a duration `timeout` reads. The part after the point keeps a limit below one second.
pub(crate) fn seconds_arg(duration: Duration) -> String {
    format!("{}.{:03}s", duration.as_secs(), duration.subsec_millis())
}

pub(crate) fn duration_ms(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

pub(crate) fn unix_ms(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).map_or(0, duration_ms)
}

/// Reads the flavor of the `timeout` at `path` from its `--version` text. The call is bounded: a program that does
/// not answer in [`VERSION_WAIT`] is killed and counts as [`TimeoutFlavor::Other`].
fn flavor_of(path: &Path) -> TimeoutFlavor {
    static KNOWN: OnceLock<Mutex<HashMap<PathBuf, TimeoutFlavor>>> = OnceLock::new();
    let known = KNOWN.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(found) = known
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(path)
    {
        return *found;
    }
    let flavor = read_flavor(path);
    known
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(path.to_path_buf(), flavor);
    flavor
}

fn read_flavor(path: &Path) -> TimeoutFlavor {
    let Ok(mut child) = Command::new(path)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return TimeoutFlavor::Other;
    };
    let Some(mut out) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return TimeoutFlavor::Other;
    };
    // The text is read on its own thread so that a program that never answers cannot block this one.
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut text = String::new();
        let mut bytes = Vec::new();
        let _ = out.by_ref().take(4096).read_to_end(&mut bytes);
        text.push_str(&String::from_utf8_lossy(&bytes));
        let _ = sender.send(text);
    });
    let text = receiver.recv_timeout(VERSION_WAIT).unwrap_or_default();
    let _ = child.kill();
    let _ = child.wait();
    if text.contains("GNU coreutils") {
        TimeoutFlavor::Gnu
    } else {
        TimeoutFlavor::Other
    }
}

/// The first of `names` that is an executable file in an absolute folder of `search`, or of `PATH` when `search` is
/// `None`. A relative folder, including the empty entry that means the current folder, is skipped, so a file in the
/// project cannot stand in for the program. It serves `timeout` and the Kiro CLI program alike.
pub fn find_program(names: &[&str], search: Option<&OsStr>) -> Option<PathBuf> {
    let from_env = std::env::var_os("PATH");
    let list = search.or(from_env.as_deref())?;
    let folders: Vec<PathBuf> = std::env::split_paths(list)
        .filter(|folder| folder.is_absolute())
        .collect();
    names.iter().find_map(|name| {
        folders
            .iter()
            .map(|folder| folder.join(name))
            .find(|path| is_executable(path))
    })
}

/// What `search`, a `PATH` value, holds in absolute folders, in its order, as a `PATH` value for a child process. A
/// relative folder, including the empty entry that means the current folder, is dropped: the child starts in the
/// project, so such an entry would let a file of the project stand in for a program that an interpreter line such as
/// `#!/usr/bin/env node` looks up by name. [`find_program`] skips the same entries when it finds the program itself.
/// With no absolute folder left, the value names one folder that does not exist, so the child finds nothing by name
/// where an empty `PATH` could mean the current folder.
pub fn absolute_path_entries(search: &OsStr) -> OsString {
    let kept: Vec<PathBuf> = std::env::split_paths(search)
        .filter(|folder| folder.is_absolute())
        .collect();
    if kept.is_empty() {
        return OsString::from(NO_FOLDER);
    }
    std::env::join_paths(kept).unwrap_or_else(|_| OsString::from(NO_FOLDER))
}

/// The one folder of a `PATH` that has no absolute folder to give: it is absolute and holds nothing.
const NO_FOLDER: &str = "/nonexistent";

/// The absolute path of the program a bare `name` stands for, looked up in the absolute folders of `PATH` only. A
/// relative folder is skipped, so a file of the project cannot stand in for a program such as `make`.
pub fn find_check_program(name: &str) -> Option<String> {
    find_program(&[name], None).map(|path| path.to_string_lossy().into_owned())
}

/// What a `run` check needs, around `launcher`: the program lookup, the real clock for the total time, and the guard that
/// runs before each program starts. The caller builds `launcher` apart from the one its harness holds, because the
/// harness keeps a mutable borrow of that one for the whole run.
pub fn check_ports<'a>(
    launcher: &'a mut SystemLauncher,
    unchanged: &'a dyn Fn() -> Result<(), String>,
    root: &'a str,
) -> CheckPorts<'a> {
    CheckPorts {
        launcher,
        find_program: &find_check_program,
        unchanged,
        clock: Box::new(MonotonicClock::start()),
        root,
        limit_ms: CHECK_TIME_LIMIT_MS,
        total_ms: MAX_CHECK_RUN_MS,
    }
}

fn find_timeout(search: Option<&OsStr>) -> Option<PathBuf> {
    find_program(&TIMEOUT_PROGRAMS, search)
}

/// Why `program` cannot be run from `cwd`, or `None` if it can. A name with a slash is a path from `cwd`; any other is
/// looked up on `PATH`, as the system does when it starts a program.
pub(crate) fn program_problem(program: &str, cwd: &Path) -> Option<String> {
    let found = if program.contains('/') {
        let path = cwd.join(program);
        if !path.exists() {
            return Some(format!("{program}: not found"));
        }
        is_executable(&path)
    } else {
        let list = std::env::var_os("PATH")?;
        let mut candidates =
            std::env::split_paths(&list).map(|folder| cwd.join(folder).join(program));
        candidates.any(|path| is_executable(&path))
    };
    (!found).then(|| format!("{program}: not found or not executable"))
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

#[cfg(unix)]
pub(crate) fn make_group_leader(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(unix))]
pub(crate) fn make_group_leader(_command: &mut Command) {}

#[cfg(unix)]
pub(crate) fn exit_status(status: &std::process::ExitStatus) -> i32 {
    use std::os::unix::process::ExitStatusExt;
    status
        .code()
        .or_else(|| status.signal().map(|signal| 128 + signal))
        .unwrap_or(1)
}

#[cfg(not(unix))]
pub(crate) fn exit_status(status: &std::process::ExitStatus) -> i32 {
    status.code().unwrap_or(1)
}

/// The process group of this process.
fn own_group() -> Option<u32> {
    let pid = std::process::id();
    proc_identity(pid)
        .or_else(|| ps_identity(pid))
        .map(|found| found.pgid)
}

/// A group number that may be signalled. 0 and 1 are never a session's group, and `kill -- -1` reaches every process
/// the user may signal.
fn usable_group(pgid: u32) -> bool {
    pgid > 1 && i32::try_from(pgid).is_ok()
}

/// The system `kill` program, by absolute path.
pub(crate) fn kill_program() -> &'static str {
    ["/bin/kill", "/usr/bin/kill"]
        .into_iter()
        .find(|path| Path::new(path).is_file())
        .unwrap_or("/bin/kill")
}

fn kill_available() -> bool {
    Path::new(kill_program()).is_file()
}

/// Sends `signal` (a name such as `TERM`, or `0` to only test) to every process of group `pgid`. True if the signal
/// reached at least one.
fn signal_group(pgid: u32, signal: &str) -> bool {
    if !usable_group(pgid) {
        return false;
    }
    let mut command = Command::new(kill_program());
    command
        .arg(format!("-{signal}"))
        .args(["--", &format!("-{pgid}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

fn group_exists(pgid: u32) -> bool {
    signal_group(pgid, "0")
}

/// Linux: the group and start time of `pid` from `/proc`.
fn proc_identity(pid: u32) -> Option<Identity> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?;
    let (pgid, ticks) = parse_proc_stat(&stat)?;
    Some(Identity {
        pgid,
        started: format!("linux:{}:{ticks}", boot.trim()),
    })
}

/// The process group (field 5) and the start time (field 22) of a `/proc/<pid>/stat` line. The command name in field 2
/// is in parentheses and can hold spaces and parentheses, so the fields are counted from the last `)`.
fn parse_proc_stat(stat: &str) -> Option<(u32, u64)> {
    let after = &stat[stat.rfind(')')? + 1..];
    let fields: Vec<&str> = after.split_whitespace().collect();
    Some((fields.get(2)?.parse().ok()?, fields.get(19)?.parse().ok()?))
}

/// Where there is no `/proc`: the group and start time of `pid` from `ps`. The start time has a one second resolution.
fn ps_identity(pid: u32) -> Option<Identity> {
    let program = ["/bin/ps", "/usr/bin/ps"]
        .into_iter()
        .find(|path| Path::new(path).is_file())?;
    let output = Command::new(program)
        .args(["-o", "pgid=", "-o", "lstart=", "-p", &pid.to_string()])
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut words = text.split_whitespace();
    let pgid = words.next()?.parse().ok()?;
    let started: Vec<&str> = words.collect();
    if started.is_empty() {
        return None;
    }
    Some(Identity {
        pgid,
        started: format!("ps:{}", started.join(" ")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_child_path_keeps_the_absolute_folders_in_order_and_drops_the_rest() {
        let search = std::env::join_paths(["bin", "/usr/bin", "", ".", "/bin", "../x"]).unwrap();
        assert_eq!(
            absolute_path_entries(&search),
            OsString::from("/usr/bin:/bin")
        );
        for none in ["", "bin", ".", "bin:."] {
            assert_eq!(
                absolute_path_entries(OsStr::new(none)),
                OsString::from(NO_FOLDER),
                "{none:?}"
            );
        }
    }

    #[test]
    fn the_stat_line_is_read_from_the_last_parenthesis() {
        let line = "42 (a b) c) S 1 42 42 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 987654 1000 10 18446744073709551615";
        assert_eq!(parse_proc_stat(line), Some((42, 987654)));
        assert_eq!(parse_proc_stat("42 (x) S 1"), None);
        assert_eq!(parse_proc_stat("no parenthesis"), None);
    }

    #[test]
    fn group_numbers_that_reach_everything_are_refused() {
        for pgid in [0, 1, u32::MAX] {
            assert!(!usable_group(pgid), "{pgid}");
            assert!(!signal_group(pgid, "TERM"), "{pgid}");
        }
        assert!(usable_group(2));
    }

    #[test]
    fn the_group_of_this_process_is_never_ended() {
        let Some(own) = own_group() else { return };
        let group = ProcessGroup {
            pgid: own,
            started: "any".to_string(),
            deadline_ms: None,
            marker: None,
        };
        let mut launcher = SystemLauncher::with_grace_ms(10);
        assert!(matches!(
            launcher.group_state(&group),
            GroupState::Unknown(_)
        ));
    }

    #[test]
    fn a_line_to_an_input_whose_reader_is_gone_reports_that_it_did_not_arrive() {
        // A closed pipe of its own would race other tests: a child they start holds the read end until it execs.
        #[derive(Clone, Default)]
        struct Input(Arc<Mutex<Vec<u8>>>, Arc<AtomicBool>);
        impl Write for Input {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                if self.1.load(Ordering::SeqCst) {
                    return Err(std::io::ErrorKind::BrokenPipe.into());
                }
                self.0.lock().unwrap().extend_from_slice(bytes);
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let stdin = Input::default();
        let mut input = input_writer(stdin.clone()).unwrap();
        assert_eq!(input.write_line("first"), Ok(()));
        assert_eq!(*stdin.0.lock().unwrap(), b"first\n");
        stdin.1.store(true, Ordering::SeqCst);
        assert_eq!(input.write_line("second"), Err(PipeClosed));
        assert_eq!(input.write_line("third"), Err(PipeClosed));
    }

    #[test]
    fn a_line_to_an_input_that_is_never_read_reports_that_it_did_not_arrive() {
        struct NeverRead(mpsc::Receiver<()>);
        impl Write for NeverRead {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                let _ = self.0.recv();
                Err(std::io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let (_keep_stalled, stalled) = mpsc::channel();
        let mut input = input_writer(NeverRead(stalled)).unwrap();
        let began = std::time::Instant::now();
        assert_eq!(input.write_line("first"), Err(PipeClosed));
        assert!(began.elapsed() >= INPUT_WRITE_WAIT);
    }

    #[test]
    fn after_a_timeout_a_line_queued_behind_the_stalled_one_never_reaches_the_session() {
        // A reader that takes nothing until `resume` says so, then keeps what it gets, and says when it is dropped.
        struct Stalled {
            resume: mpsc::Receiver<()>,
            got: Arc<Mutex<Vec<u8>>>,
            dropped: mpsc::Sender<()>,
        }
        impl Write for Stalled {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                let _ = self.resume.recv();
                self.got.lock().unwrap().extend_from_slice(bytes);
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        impl Drop for Stalled {
            fn drop(&mut self) {
                let _ = self.dropped.send(());
            }
        }
        let (resume, resumed) = mpsc::channel();
        let (dropped, gone) = mpsc::channel();
        let got = Arc::new(Mutex::new(Vec::new()));
        let mut input = input_writer(Stalled {
            resume: resumed,
            got: Arc::clone(&got),
            dropped,
        })
        .unwrap();
        assert_eq!(input.write_line("first"), Err(PipeClosed));
        assert_eq!(input.write_line("second"), Err(PipeClosed));
        drop(resume);
        drop(input);
        gone.recv_timeout(Duration::from_secs(10))
            .expect("the input thread ended");
        assert_eq!(*got.lock().unwrap(), b"first\n");
    }

    #[test]
    fn a_line_sent_after_a_timed_out_line_arrived_late_still_reaches_the_session() {
        struct Late {
            resume: mpsc::Receiver<()>,
            got: Arc<Mutex<Vec<u8>>>,
            wrote: mpsc::Sender<()>,
        }
        impl Write for Late {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                let _ = self.resume.recv();
                self.got.lock().unwrap().extend_from_slice(bytes);
                let _ = self.wrote.send(());
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let (resume, resumed) = mpsc::channel();
        let (wrote, written) = mpsc::channel();
        let got = Arc::new(Mutex::new(Vec::new()));
        let mut input = input_writer(Late {
            resume: resumed,
            got: Arc::clone(&got),
            wrote,
        })
        .unwrap();
        assert_eq!(input.write_line("prompt"), Err(PipeClosed));
        drop(resume);
        written
            .recv_timeout(Duration::from_secs(10))
            .expect("the late line was written");
        assert_eq!(input.write_line("turn"), Ok(()));
        assert_eq!(*got.lock().unwrap(), b"prompt\nturn\n");
    }

    #[test]
    fn the_tail_keeps_the_last_bytes_whatever_the_chunking() {
        let mut tail = Tail {
            bytes: Vec::new(),
            seen: 0,
            keep: 10,
            head: Vec::new(),
            keep_head: 0,
        };
        for chunk in (0u8..100).collect::<Vec<_>>().chunks(7) {
            tail.push(chunk);
        }
        assert!(tail.bytes.len() <= 20);
        assert_eq!(
            &tail.bytes[tail.bytes.len() - 10..],
            &(90u8..100).collect::<Vec<_>>()[..]
        );
    }

    #[test]
    fn the_tail_says_it_dropped_bytes_even_when_what_is_left_is_exactly_its_keep() {
        // 21 bytes in one push fill past twice the keep, so the buffer is cut back to exactly 10.
        let tail = fed(&[b'a'; 21], 10, 0, 21);
        assert_eq!(tail.bytes.len(), 10);
        assert_eq!(tail.kept(10), ("a".repeat(10), true));
        assert_eq!(
            fed(b"short", 10, 0, 5).kept(10),
            ("short".to_string(), false)
        );
        assert_eq!(fed(&[b'b'; 15], 10, 0, 15).kept(10), ("b".repeat(10), true));
    }

    /// A reader of `keep` tail bytes and `keep_head` head bytes that was fed `text` in chunks of `chunk` bytes.
    fn fed(text: &[u8], keep: usize, keep_head: usize, chunk: usize) -> Tail {
        let mut tail = Tail {
            bytes: Vec::new(),
            seen: 0,
            keep,
            head: Vec::new(),
            keep_head,
        };
        for piece in text.chunks(chunk) {
            tail.push(piece);
        }
        tail
    }

    #[test]
    fn the_head_holds_the_first_bytes_when_the_output_is_longer_and_the_tail_fills_too() {
        let text: Vec<u8> = (b'a'..=b'z').cycle().take(1000).collect();
        for chunk in [1, 7, 64, 1000] {
            let tail = fed(&text, 10, 12, chunk);
            assert_eq!(tail.head_text().as_bytes(), &text[..12], "chunk {chunk}");
            assert_eq!(tail.text(10).as_bytes(), &text[990..], "chunk {chunk}");
            // The head never grows past what was asked for.
            assert_eq!(tail.head.len(), 12);
        }
    }

    /// The limit of a pending line, written out so that a changed constant fails the tests.
    const LIMIT: usize = 64 * 1024;

    fn split(chunks: &[&[u8]]) -> Vec<String> {
        let mut splitter = LineSplitter::default();
        let mut lines = Vec::new();
        for chunk in chunks {
            splitter.push(chunk, &mut |line| lines.push(line.to_string()));
            assert!(splitter.pending.len() <= LIMIT);
        }
        splitter.finish(&mut |line| lines.push(line.to_string()));
        lines
    }

    #[test]
    fn lines_are_cut_wherever_the_chunks_end() {
        assert_eq!(split(&[b"a\nb\r\nc"]), ["a", "b", "c"]);
        assert_eq!(split(&[b"a", b"b\n", b"\n", b"c", b"d"]), ["ab", "", "cd"]);
        assert_eq!(split(&[b"x\n"]), ["x"]);
        assert_eq!(split(&[]), Vec::<String>::new());
    }

    #[test]
    fn a_line_with_no_newline_is_given_cut_and_the_rest_of_it_is_dropped_with_bounded_memory() {
        let chunk = vec![b'x'; 16 * 1024];
        let mut chunks: Vec<&[u8]> = vec![&chunk; 640];
        // Ten mebibytes of one line, then a newline and a short line.
        chunks.push(b"\nnext");
        let lines = split(&chunks);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].len(), LIMIT);
        assert_eq!(lines[1], "next");
        // A line of exactly the limit is whole, and one byte more is cut.
        let exact = vec![b'y'; LIMIT];
        assert_eq!(split(&[&exact, b"\n"])[0].len(), LIMIT);
        let over = vec![b'y'; LIMIT + 1];
        let lines = split(&[&over, b"\n", b"z\n"]);
        assert_eq!((lines[0].len(), lines[1].as_str()), (LIMIT, "z"));
    }

    #[test]
    fn the_head_is_empty_when_none_is_asked_for() {
        let tail = fed(b"some output", 100, 0, 3);
        assert_eq!(tail.head_text(), "");
        assert!(tail.head.is_empty());
        assert_eq!(tail.text(100), "some output");
    }

    #[test]
    fn the_head_and_the_tail_agree_when_the_output_is_shorter_than_both() {
        let tail = fed(b"short", 100, 50, 2);
        assert_eq!(tail.head_text(), "short");
        assert_eq!(tail.text(100), "short");
    }

    #[test]
    fn a_character_cut_at_the_head_boundary_is_left_out_whole_and_nothing_panics() {
        // `é` is two bytes, so a head of 3 bytes ends in the middle of the second `é`.
        let text = "aéé".as_bytes();
        assert_eq!(text.len(), 5);
        let tail = fed(text, 100, 3, 1);
        assert_eq!(tail.head_text(), "aé");
        // A cut that falls on a boundary keeps every character.
        assert_eq!(fed(text, 100, 5, 2).head_text(), "aéé");
        // A byte that is not UTF-8 in the middle is replaced, as it is in the tail.
        assert_eq!(fed(b"a\xffb", 100, 3, 3).head_text(), "a\u{fffd}b");
        // A cut inside a character with nothing before it gives an empty head.
        assert_eq!(fed("é".as_bytes(), 100, 1, 1).head_text(), "");
    }

    #[test]
    fn the_wait_after_the_kill_is_the_production_one() {
        let waits = SystemLauncher::with_grace_ms(1234).waits();
        assert_eq!(waits.grace, Duration::from_millis(1234));
        assert_eq!(waits.after_kill, AFTER_KILL);
        assert_eq!(waits.poll, POLL);
        assert_eq!(AFTER_KILL, Duration::from_secs(2));
    }

    fn no_random_bytes() -> std::io::Result<[u8; 16]> {
        Err(std::io::Error::other("no random source"))
    }

    /// Runs `true` on `launcher` and gives how it ended and the group it recorded, if it recorded one.
    fn launch_true(launcher: &mut SystemLauncher) -> (LaunchEnd, Option<ProcessGroup>) {
        let recorded = std::cell::RefCell::new(None);
        let launched = launcher.launch(
            &Launch {
                program: "true",
                args: &[],
                cwd: "/",
                time_limit_ms: 10_000,
                keep_output_bytes: 100,
                keep_head_bytes: 0,
                merge_errors: false,
                input: None,
            },
            &mut |group| {
                *recorded.borrow_mut() = Some(group.clone());
                Ok(())
            },
        );
        (launched.end, recorded.into_inner())
    }

    #[test]
    fn a_launch_is_refused_where_a_marker_is_wanted_and_none_can_be_made() {
        // Where `/proc` can be read but no random bytes can, the launch is not started: the session would run with no
        // marker, and a sweep after a hard kill could not find what it leaves behind.
        let mut launcher = SystemLauncher::with_grace_ms(10)
            .with_marker_applies(true)
            .with_marker_source(no_random_bytes);
        let (end, recorded) = launch_true(&mut launcher);
        let LaunchEnd::NotStarted(why) = end else {
            panic!("{end:?}")
        };
        assert!(why.contains("no random source"), "{why}");
        assert_eq!(recorded, None);

        // Where `/proc` cannot be read, no marker is asked for at all.
        let mut launcher = SystemLauncher::with_grace_ms(10)
            .with_marker_applies(false)
            .with_marker_source(no_random_bytes);
        let (end, recorded) = launch_true(&mut launcher);
        assert_eq!(end, LaunchEnd::Exited(0));
        assert_eq!(recorded.map(|group| group.marker), Some(None));

        // Where both work, the launch carries one.
        let mut launcher = SystemLauncher::with_grace_ms(10).with_marker_applies(true);
        let (_, recorded) = launch_true(&mut launcher);
        assert!(recorded.and_then(|group| group.marker).is_some());
    }

    #[test]
    fn a_turn_of_the_wait_takes_the_first_of_exit_interrupt_stop_and_deadline() {
        // Every combination of the four, as `(exited, interrupted, stop, deadline)`.
        for bits in 0..16u8 {
            let (exited, interrupted, stop, deadline) =
                (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0);
            let want = if exited {
                LoopStep::Exited(7)
            } else if interrupted {
                LoopStep::Interrupted
            } else if stop {
                LoopStep::Stopped
            } else if deadline {
                LoopStep::TimedOut
            } else {
                LoopStep::Wait
            };
            let got = loop_step(exited.then_some(7), interrupted, stop, deadline);
            assert_eq!(got, want, "{bits:04b}");
        }
    }

    #[test]
    fn the_first_look_is_due_at_once_and_the_next_only_after_the_poll() {
        let mut slow = StopLook::new(Duration::from_secs(3600));
        assert!(slow.due());
        assert!(!slow.due());
        assert!(!slow.due());
        let mut always = StopLook::new(Duration::ZERO);
        assert!(always.due());
        assert!(always.due());
    }
}
