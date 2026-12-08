// SPDX-License-Identifier: Apache-2.0
//! Ending the members of a session whose process group has no leader, by the marker the launcher gave the session.
//!
//! A group is the wrong handle once its leader has ended, because the start time that identifies it is the leader's. So
//! the launcher puts `KONDUCTOR_SESSION_MARKER=<token>` in the environment of each launch, records the token with the
//! group, and a sweep of a run whose owner is dead looks for the processes that still carry it. This is the member step
//! of [`workflow_core::runner::sweep_abandoned`]. A live stop never calls it.
//!
//! **What it finds.** A process of the same user, not a zombie, not this process or one of its ancestors, whose
//! environment holds exactly the entry `KONDUCTOR_SESSION_MARKER=<token>`, and that is still in the recorded process
//! group. The token is 32 random hex digits. It is a membership check, not a secret: the session can print it, and a
//! process of the same user that has it could signal its own processes anyway. What it does not find: a process that
//! built a new environment (`env -i`), one whose environment cannot be read (it set itself non-dumpable, or its
//! environment is longer than 256 KiB; these are counted and reported, never signalled), and one owned by root. A
//! process that changes its own environment in place does not change `/proc/<pid>/environ`, so it is still found. A
//! marked process in another group (a tmux server, a build daemon, a language server that the session started) is found
//! too, and is listed as a leftover instead of ended: see **Leftovers**.
//!
//! **How it ends them.** It scans, sends the terminate signal, waits the grace period while it scans again (a child that
//! a target started is a target too), then kills what is left, waits, and scans once more. If the first scan finds
//! nothing it scans a second time after one poll, because a process in `execve` has an empty environment for a moment.
//! At most 4096 processes are signalled. Before each signal the process is held and read again, and it is signalled only
//! if its start time and its marker are what the scan saw.
//!
//! **Signals.** This crate forbids unsafe code. Where the kernel has `pidfd_open` (5.3) and `pidfd_send_signal` (5.1),
//! the process is held through a pidfd that `rustix` wraps safely, and signalled through it, so a pid that is reused
//! after the re-read cannot receive the signal. One process is held at a time, so a large sweep never runs out of open
//! files. If the descriptors do run out (`EMFILE`, `ENFILE`) the target is skipped and reported, and the next scan finds
//! it again. Where the kernel has no `pidfd_open` (`ENOSYS`) or does not take its flags (`EINVAL`), the process is
//! signalled with the system `kill` program, by pid. The few milliseconds between the re-read and the program starting
//! are then a window in which a pid that died and was reissued would be signalled. That needs the kernel to wrap
//! `pid_max` that fast, and the group step has the same window. Any other failure of `pidfd_open` (`EPERM`, a filter
//! that denies the call) does not fall back to the pid, which would give up what the pidfd is for: the target is
//! skipped and reported, as it is when the descriptors run out.
//!
//! **Where.** Linux, where `/proc/self/stat` is readable at run time. Elsewhere the step says it is not covered.
//!
//! **Cost and blocking.** A scan reads `/proc/<pid>/stat` and, for each process of this user, `/proc/<pid>/environ` (up
//! to 256 KiB). On a machine with about 700 processes one scan took about 70 ms in a debug build. While it waits for a
//! target to end, the sweep scans every 20 ms poll, so a grace period of 10 seconds is about 100 scans. At least two
//! scans run even when nothing carries the marker. A sweep that finds a stubborn member waits the grace period and then
//! up to 2 seconds more, about 12 seconds, and a stubborn group before it adds as much again, about 24 seconds. The canvas
//! settles an abandoned run while it holds the lock that every start and every other settle takes, so it gives the grace
//! period of a settle (2 seconds, `SETTLE_GRACE_MS`), and one read of a run with a stubborn member holds them for about 4
//! seconds, about 8 when the group is stubborn too. A run is swept once, because its record is dropped with it, except
//! when its state cannot be written, and then each read of it sweeps again at the cost of about two scans.
//!
//! **Leftovers.** The marker is in the environment of everything the session started and that kept it, so it also marks
//! a daemon that the session started and that other terminals use (a tmux server, an ssh control master, a build
//! daemon), and whatever starts from a service manager that a command such as `systemctl --user import-environment`
//! gave the marker to. A person may have opened terminals in them by hand, so the sweep does not end them on its own.
//! It ends a marked process only while it is still in the recorded process group, which is the case of a group whose
//! leader has ended. A marked process in another group (it called `setsid`, or it is a daemon) is a leftover: the
//! result lists it with its number, command name and start time, `swept_lines` prints those and how to end them, and it
//! is signalled only when the launcher was told to (`--end-leftovers` of `flow run` and `flow view`). The list is shown
//! once: the sweep that makes it also drops the record of the run, so a later run cannot find those processes again, and
//! the lines say so and give `kill` for them. The flag acts only in the sweep that a start makes, on a run that no
//! earlier read has settled: the canvas settles a run when it lists the runs, which it does as soon as the page opens,
//! and that settle does not carry the flag. Whether a process is in the group is read again just before each signal,
//! after the hold, so a process that left the group since the
//! scan is not signalled. The sweeping process and its ancestors are never targets, so a tmux server that is an
//! ancestor of the command that sweeps survives, and so does a leftover that is one of its children.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use workflow_core::ports::{is_marker, EndedMember, LeftMember, MemberEnd, MARKER_VAR};
use workflow_core::runner::{SweepResult, SweptGroup};
use workflow_core::time::format_timestamp;

/// The most processes that are signalled in one sweep. The rest are counted and reported.
pub const MAX_SIGNALLED: usize = 4096;

/// The most bytes of an environment that are read. A longer one is reported as unreadable, not cut, because a cut could
/// hide a marker that sits after it.
pub const MAX_ENVIRON_BYTES: usize = 256 * 1024;

/// The most ancestors of this process that are followed.
const MAX_ANCESTORS: usize = 64;

/// A signal the sweep sends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Term,
    Kill,
}

impl Signal {
    fn name(self) -> &'static str {
        match self {
            Signal::Term => "TERM",
            Signal::Kill => "KILL",
        }
    }
}

/// The waits of a sweep. A test gives its own, and a fake table counts them instead of sleeping.
#[derive(Debug, Clone, Copy)]
pub struct Waits {
    /// How long a target gets after the terminate signal before the kill.
    pub grace: Duration,
    /// How long it gets after the kill before it is reported as still running.
    pub after_kill: Duration,
    /// How long between two looks.
    pub poll: Duration,
}

/// What the table knows of one process.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcInfo {
    pub uid: u32,
    /// The state letter of `/proc/<pid>/stat`: `Z` is a zombie, `X` and `x` are dead.
    pub state: char,
    pub ppid: u32,
    /// The process group the process is in.
    pub pgrp: u32,
    /// What identifies this process among those that had the same pid: the boot and the start time.
    pub start: String,
    /// The time the process started, in milliseconds since the Unix epoch, when the table can say.
    pub started_ms: Option<u64>,
    /// The command name, as the system reports it.
    pub name: String,
}

/// The environment of a process.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Environ {
    /// The bytes: entries separated by NUL.
    Entries(Vec<u8>),
    /// It exists and its environment cannot be read, or is longer than [`MAX_ENVIRON_BYTES`].
    Unreadable,
    /// There is no such process any more.
    Gone,
}

/// What holding a process gave.
#[derive(Debug)]
pub enum Hold<H> {
    /// There is no such process any more.
    Gone,
    /// The process, pinned.
    Held(H),
    /// It could not be held now, for a reason that passes (too many open files). The process is not signalled, and the
    /// next scan finds it again. The text says why.
    Busy(String),
}

/// The processes of a machine, as the member step needs them. The real table reads `/proc`. A test gives its own, which
/// also owns the clock, so no test of the step waits for real time.
pub trait ProcessTable {
    /// A handle that pins one process, so that a signal sent through it reaches that process and no other.
    type Held;

    /// `Ok` when this table can be searched. The text says why not.
    fn covered(&self) -> Result<(), String>;
    fn own_pid(&self) -> u32;
    /// The user the sweep runs as: the effective user id of this process.
    fn own_uid(&self) -> u32;
    fn pids(&mut self) -> Vec<u32>;
    /// `None` when the process is gone.
    fn info(&mut self, pid: u32) -> Option<ProcInfo>;
    fn environ(&mut self, pid: u32) -> Environ;
    /// Pins the process that has `pid` now.
    fn hold(&mut self, pid: u32) -> Hold<Self::Held>;
    /// Sends `signal` to the held process, and to no other. A process that is gone is not an error.
    fn send(&mut self, held: &Self::Held, signal: Signal) -> Result<(), String>;
    /// The time since the table was made.
    fn now(&mut self) -> Duration;
    fn pause(&mut self, how_long: Duration);
}

/// A process that carries the marker, as one scan saw it.
#[derive(Debug, Clone)]
struct Target {
    pid: u32,
    start: String,
    name: String,
}

type Key = (u32, String);

impl Target {
    fn key(&self) -> Key {
        (self.pid, self.start.clone())
    }
}

struct Scan {
    /// The processes that carry the marker and may be signalled.
    targets: Vec<Target>,
    /// The processes that carry the marker, are not in the recorded group and may not be signalled.
    left: Vec<LeftMember>,
    unreadable: usize,
}

/// What a scan looks for and who it is.
struct Search {
    entry: Vec<u8>,
    uid: u32,
    excluded: BTreeSet<u32>,
    /// The recorded process group of the session.
    pgid: u32,
    /// Whether a process that carries the marker and is not in that group may be signalled too.
    end_leftovers: bool,
}

impl Search {
    fn carries(&self, environment: &[u8]) -> bool {
        environment
            .split(|byte| *byte == 0)
            .any(|entry| entry == self.entry)
    }

    /// Whether a process that carries the marker may be signalled: it is in the recorded group, or the caller asked
    /// for the others too. A daemon that the session started and that left the group (a tmux server, an ssh control
    /// master, a build daemon) may be shared with terminals that the person opened by hand.
    fn may_signal(&self, pgrp: u32) -> bool {
        self.end_leftovers || pgrp == self.pgid
    }
}

fn scan<T: ProcessTable>(table: &mut T, search: &Search) -> Scan {
    let mut found = Scan {
        targets: Vec::new(),
        left: Vec::new(),
        unreadable: 0,
    };
    for pid in table.pids() {
        if search.excluded.contains(&pid) {
            continue;
        }
        let Some(info) = table.info(pid) else {
            continue;
        };
        // Another user's environment is never opened, and a process that is not running holds nothing.
        if info.uid != search.uid || is_gone(info.state) {
            continue;
        }
        match table.environ(pid) {
            Environ::Gone => {}
            Environ::Unreadable => found.unreadable += 1,
            Environ::Entries(bytes) => {
                if search.carries(&bytes) {
                    if search.may_signal(info.pgrp) {
                        found.targets.push(Target {
                            pid,
                            start: info.start,
                            name: info.name,
                        });
                    } else {
                        found.left.push(LeftMember {
                            pid,
                            name: info.name,
                            started_ms: info.started_ms,
                        });
                    }
                }
            }
        }
    }
    found
}

/// A zombie or a dead process cannot run and cannot be signalled to any effect, so it counts as gone.
fn is_gone(state: char) -> bool {
    matches!(state, 'Z' | 'X' | 'x')
}

/// This process and its ancestors, which are never targets.
fn this_process_and_its_ancestors<T: ProcessTable>(table: &mut T) -> BTreeSet<u32> {
    let mut found = BTreeSet::new();
    let mut pid = table.own_pid();
    for _ in 0..MAX_ANCESTORS {
        if pid == 0 || !found.insert(pid) {
            break;
        }
        match table.info(pid) {
            Some(info) => pid = info.ppid,
            None => break,
        }
    }
    found
}

/// What a sweep has sent so far.
#[derive(Default)]
struct Sent {
    /// Every process that was signalled, with its name.
    names: BTreeMap<Key, String>,
    termed: BTreeSet<Key>,
    killed: BTreeSet<Key>,
    /// The first error a send reported.
    error: Option<String>,
}

/// Sends `signal` to the targets that were not sent it yet, one at a time. Each is held first, then read again, and
/// signalled only if it is the process the scan saw and it still carries the marker. The hold comes first: a pid that is
/// reused after the read would be held as the new process, and the read would not have seen it. Only one process is held
/// at a time, so a pass over thousands of targets never runs out of open files.
fn signal_verified<T: ProcessTable>(
    table: &mut T,
    search: &Search,
    targets: &[Target],
    signal: Signal,
    sent: &mut Sent,
) {
    for target in targets {
        let key = target.key();
        let already = match signal {
            Signal::Term => sent.termed.contains(&key),
            Signal::Kill => sent.killed.contains(&key),
        };
        if already || (!sent.names.contains_key(&key) && sent.names.len() >= MAX_SIGNALLED) {
            continue;
        }
        let handle = match table.hold(target.pid) {
            Hold::Gone => continue,
            Hold::Busy(why) => {
                sent.error.get_or_insert(why);
                continue;
            }
            Hold::Held(handle) => handle,
        };
        // The read after the hold is what proves that the held process is the one the scan saw.
        let Some(info) = table.info(target.pid) else {
            continue;
        };
        if info.start != target.start || info.uid != search.uid || is_gone(info.state) {
            continue;
        }
        // A process that left the group since the scan is a leftover now, and is not signalled.
        if !search.may_signal(info.pgrp) {
            continue;
        }
        match table.environ(target.pid) {
            Environ::Entries(bytes) if search.carries(&bytes) => {}
            _ => continue,
        }
        match signal {
            Signal::Term => sent.termed.insert(key.clone()),
            Signal::Kill => sent.killed.insert(key.clone()),
        };
        sent.names.insert(key, target.name.clone());
        if let Err(why) = table.send(&handle, signal) {
            sent.error.get_or_insert(why);
        }
    }
}

/// Ends the processes that carry `marker`. See the module doc.
pub fn end_members_with<T: ProcessTable>(
    table: &mut T,
    marker: &str,
    pgid: u32,
    end_leftovers: bool,
    waits: Waits,
) -> MemberEnd {
    if let Err(reason) = table.covered() {
        return MemberEnd::NotCovered(reason);
    }
    if !is_marker(marker) {
        return MemberEnd::Failed("the recorded marker is not valid".to_string());
    }
    let uid = table.own_uid();
    let search = Search {
        entry: format!("{MARKER_VAR}={marker}").into_bytes(),
        uid,
        excluded: this_process_and_its_ancestors(table),
        pgid,
        end_leftovers,
    };

    let mut found = scan(table, &search);
    if found.targets.is_empty() && found.left.is_empty() {
        table.pause(waits.poll);
        found = scan(table, &search);
    }
    if found.targets.is_empty() {
        return MemberEnd::Ended {
            ended: Vec::new(),
            left: found.left,
            unreadable: found.unreadable,
        };
    }

    let mut sent = Sent::default();
    signal_verified(table, &search, &found.targets, Signal::Term, &mut sent);
    let begun = table.now();
    loop {
        table.pause(waits.poll);
        found = scan(table, &search);
        if found.targets.is_empty() || table.now().saturating_sub(begun) >= waits.grace {
            break;
        }
        // A child that a target started meanwhile gets its own terminate signal.
        signal_verified(table, &search, &found.targets, Signal::Term, &mut sent);
    }
    if !found.targets.is_empty() {
        signal_verified(table, &search, &found.targets, Signal::Kill, &mut sent);
        let begun = table.now();
        loop {
            table.pause(waits.poll);
            found = scan(table, &search);
            if found.targets.is_empty() || table.now().saturating_sub(begun) >= waits.after_kill {
                break;
            }
            signal_verified(table, &search, &found.targets, Signal::Kill, &mut sent);
        }
    }

    if found.targets.is_empty() {
        let ended = sent
            .names
            .into_iter()
            .map(|((pid, _), name)| EndedMember { pid, name })
            .collect();
        return MemberEnd::Ended {
            ended,
            left: found.left,
            unreadable: found.unreadable,
        };
    }
    let mut why = format!(
        "{} process(es) that carry the session marker are still running after the kill signal",
        found.targets.len()
    );
    if sent.names.len() >= MAX_SIGNALLED {
        why.push_str(&format!(" (only {MAX_SIGNALLED} were signalled)"));
    }
    if let Some(error) = sent.error {
        why.push_str(&format!(": {error}"));
    }
    MemberEnd::Failed(why)
}

/// A new marker, from the random source. A test uses it to give a process the marker the launcher would.
pub fn new_marker() -> std::io::Result<String> {
    crate::marker::random_bytes().map(crate::marker::marker_from)
}

/// The arguments of the `kill` call that sends `signal` to `pid`, or `None` when `pid` is below 2. 0 and 1 are never a
/// member: `kill -- 0` is this process's own group, and 1 is `init`. The pid comes after `--`, so it cannot read as an
/// option.
pub fn kill_args(signal: Signal, pid: u32) -> Option<Vec<String>> {
    if pid < 2 || i32::try_from(pid).is_err() {
        return None;
    }
    Some(vec![
        format!("-{}", signal.name()),
        "--".to_string(),
        pid.to_string(),
    ])
}

/// Whether a failed `pidfd_open` means that the kernel has no such call or does not take its flags, which is the only
/// case where a process is signalled by its number. `EPERM` and the other failures are not: a filter that denies the call
/// is no reason to give up the protection of a pidfd.
#[cfg(all(unix, target_os = "linux"))]
fn pidfd_is_unsupported(error: rustix::io::Errno) -> bool {
    matches!(error, rustix::io::Errno::NOSYS | rustix::io::Errno::INVAL)
}

/// The most processes that are named one by one in the lines about processes that were left running.
const MAX_LEFT_NAMED: usize = 50;

/// The lines about the processes that carry the marker, left the recorded group and were not ended: a header, one line
/// for each process with its number, its command name and its start time, and how to end them.
fn left_lines(id: &str, pgid: u32, left: &[LeftMember]) -> Vec<String> {
    let mut lines = vec![format!(
        "note: Run {id} left {} process(es) that carry the session marker but are not in process group {pgid}, so they \
         were not ended. A daemon that a session started, such as a tmux server or a build daemon, can be shared with \
         terminals that were opened by hand:",
        left.len()
    )];
    for member in left.iter().take(MAX_LEFT_NAMED) {
        let started = member
            .started_ms
            .map_or_else(|| "unknown".to_string(), format_timestamp);
        lines.push(format!(
            "  {} {} (started {started})",
            member.pid, member.name
        ));
    }
    if let Some(more) = left.len().checked_sub(MAX_LEFT_NAMED).filter(|n| *n > 0) {
        lines.push(format!("  and {more} more"));
    }
    let pids: Vec<String> = left
        .iter()
        .take(MAX_LEFT_NAMED)
        .map(|member| member.pid.to_string())
        .collect();
    lines.push(format!(
        "This list is shown once, because the record of the run is dropped with this sweep. A number can be reused, so \
         check each with `ps -p <pid>` first. To end them, run `kill {}`.",
        pids.join(" ")
    ));
    lines
}

/// Who reads the lines that [`swept_lines`] makes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Audience {
    /// A person at a terminal. A note says what was ended, and a warning is for something the person can act on.
    Terminal,
    /// A program reading the standard error of a run under `--json`. Notes are left out, as they are for `Ended`, and
    /// the count of processes that could not be read is always there, and so is the list of processes that were left
    /// running.
    Json,
    /// A server's log. Everything is written, including the count of processes that could not be read.
    Log,
}

/// The lines that say what a sweep of an abandoned run did to its session. A note says what was ended and a warning says
/// that something may still run. Every variant of both results is named, so a new one breaks the build and is not
/// silently left out. `deadline` says whether to name the time limit that the record holds.
///
/// The count of processes that could not be read is common (about a hundred on an ordinary machine: processes that made
/// themselves non-dumpable). A person is told only when the group could not be proven gone (`Differs`, or an unknown
/// group), because only then a member may be hiding among them. The count is always in the lines for `Json` and `Log`.
pub fn swept_lines(swept: &SweptGroup, audience: Audience, deadline: bool) -> Vec<String> {
    let (id, pgid) = (&swept.run_id, swept.group.pgid);
    let notes = audience != Audience::Json;
    let when = match (deadline, swept.group.deadline_ms) {
        (true, Some(ms)) => format!(" (its time limit ends at {})", format_timestamp(ms)),
        _ => String::new(),
    };
    let mut lines = Vec::new();
    match &swept.result {
        SweepResult::Ended => {
            if notes {
                lines.push(format!(
                    "note: Run {id} left a session running in process group {pgid}{when}. It was ended."
                ));
            }
        }
        SweepResult::Failed(why) => {
            // Where the processes of a group that lost its leader cannot be searched for, the reason is said here.
            let platform = match &swept.members {
                Some(MemberEnd::NotCovered(reason)) => format!(" ({reason})"),
                _ => String::new(),
            };
            lines.push(format!(
                "warning: Run {id} left a session running in process group {pgid}{when}, and it could not be ended: {why}{platform}"
            ));
        }
        SweepResult::Gone | SweepResult::Differs => {}
    }
    match &swept.members {
        Some(MemberEnd::Ended {
            ended,
            left,
            unreadable,
        }) => {
            if !ended.is_empty() && notes {
                let named: Vec<String> = ended
                    .iter()
                    .take(5)
                    .map(|member| format!("{} {}", member.name, member.pid))
                    .collect();
                let more = match ended.len().saturating_sub(5) {
                    0 => String::new(),
                    n => format!(", and {n} more"),
                };
                lines.push(format!(
                    "note: Run {id} left {} process(es) that still carried the session marker (process group {pgid}): {}{more}. They were ended.",
                    ended.len(),
                    named.join(", ")
                ));
            }
            // A process that left the group is not ended unless the caller asked for it, so it is always named, whoever
            // reads the lines: it is still running, and the person decides.
            if !left.is_empty() {
                lines.extend(left_lines(id, pgid, left));
            }
            let not_proven_gone = matches!(
                swept.result,
                SweepResult::Differs | SweepResult::Failed(_)
            );
            if *unreadable > 0 && (not_proven_gone || audience != Audience::Terminal) {
                lines.push(format!(
                    "warning: Run {id}: {unreadable} process(es) of yours could not be read, so they were not checked for the session marker."
                ));
            }
        }
        Some(MemberEnd::Failed(why)) => lines.push(format!(
            "warning: Run {id} left process(es) that carry the session marker (process group {pgid}), and they could not be ended: {why}"
        )),
        Some(MemberEnd::NotCovered(_)) | None => {}
    }
    lines
}

#[cfg(unix)]
pub use real::{parse_pgrp, parse_stat, Held, ProcTable};

#[cfg(unix)]
mod real {
    #[cfg(target_os = "linux")]
    use super::pidfd_is_unsupported;
    use super::{kill_args, Environ, Hold, ProcInfo, ProcessTable, Signal, MAX_ENVIRON_BYTES};
    use std::fs::File;
    use std::io::Read;
    use std::os::unix::fs::MetadataExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    /// A process that is held: by a pidfd where the kernel has one, else by its number.
    pub enum Held {
        #[cfg(target_os = "linux")]
        Fd(std::os::fd::OwnedFd),
        Pid(u32),
    }

    impl Held {
        /// Whether the process is pinned by a pidfd, and not only named by its number.
        pub fn is_pidfd(&self) -> bool {
            match self {
                #[cfg(target_os = "linux")]
                Held::Fd(_) => true,
                Held::Pid(_) => false,
            }
        }
    }

    /// The fields of a `/proc/<pid>/stat` line that the sweep uses: the state letter, the parent, the start time in
    /// ticks and the command name. The name is in parentheses and can hold spaces and parentheses, so the fields are
    /// counted from the last `)`. The bytes are read lossily, because a name that is not text must not hide a process.
    pub fn parse_stat(stat: &[u8]) -> Option<(char, u32, u64, String)> {
        let stat = String::from_utf8_lossy(stat);
        let open = stat.find('(')?;
        let close = stat.rfind(')')?;
        let name = printable(&stat[open + 1..close]);
        let fields: Vec<&str> = stat[close + 1..].split_whitespace().collect();
        let state = fields.first()?.chars().next()?;
        let ppid = fields.get(1)?.parse().ok()?;
        let ticks = fields.get(19)?.parse().ok()?;
        Some((state, ppid, ticks, name))
    }

    /// The process group of a `/proc/<pid>/stat` line, the field after the parent.
    pub fn parse_pgrp(stat: &[u8]) -> Option<u32> {
        let stat = String::from_utf8_lossy(stat);
        let close = stat.rfind(')')?;
        stat[close + 1..].split_whitespace().nth(2)?.parse().ok()
    }

    /// The unit of the start times in `/proc/<pid>/stat` (`USER_HZ`), which is 100 a second on Linux.
    const TICKS_PER_SECOND: u64 = 100;

    /// The table of this machine, read from `/proc`.
    pub struct ProcTable {
        begun: Instant,
        boot: Option<String>,
        /// The boot time in milliseconds since the Unix epoch (`btime` of `/proc/stat`), to date a start in ticks.
        boot_time_ms: Option<u64>,
    }

    impl Default for ProcTable {
        fn default() -> ProcTable {
            ProcTable::new()
        }
    }

    impl ProcTable {
        pub fn new() -> ProcTable {
            ProcTable {
                begun: Instant::now(),
                boot: std::fs::read_to_string("/proc/sys/kernel/random/boot_id")
                    .ok()
                    .map(|text| text.trim().to_string()),
                boot_time_ms: std::fs::read_to_string("/proc/stat").ok().and_then(|text| {
                    let line = text.lines().find_map(|line| line.strip_prefix("btime "))?;
                    line.trim().parse::<u64>().ok()?.checked_mul(1000)
                }),
            }
        }
    }

    impl ProcessTable for ProcTable {
        type Held = Held;

        fn covered(&self) -> Result<(), String> {
            if cfg!(target_os = "linux")
                && self.boot.is_some()
                && std::fs::metadata("/proc/self/stat").is_ok()
            {
                Ok(())
            } else {
                Err("this platform has no /proc, so the members of a group that lost its leader cannot be found"
                    .to_string())
            }
        }

        fn own_pid(&self) -> u32 {
            std::process::id()
        }

        fn own_uid(&self) -> u32 {
            // The owner of `/proc/<own pid>` would be root for a process that made itself non-dumpable.
            #[cfg(target_os = "linux")]
            return rustix::process::geteuid().as_raw();
            #[cfg(not(target_os = "linux"))]
            return std::fs::metadata("/proc/self").map_or(u32::MAX, |meta| meta.uid());
        }

        fn pids(&mut self) -> Vec<u32> {
            let Ok(entries) = std::fs::read_dir("/proc") else {
                return Vec::new();
            };
            let mut pids: Vec<u32> = entries
                .flatten()
                .filter_map(|entry| entry.file_name().to_str()?.parse().ok())
                .collect();
            pids.sort_unstable();
            pids
        }

        fn info(&mut self, pid: u32) -> Option<ProcInfo> {
            let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
            let uid = std::fs::metadata(format!("/proc/{pid}")).ok()?.uid();
            let (state, ppid, ticks, name) = parse_stat(&stat)?;
            let pgrp = parse_pgrp(&stat)?;
            Some(ProcInfo {
                uid,
                state,
                ppid,
                pgrp,
                start: format!("linux:{}:{ticks}", self.boot.as_deref()?),
                started_ms: self
                    .boot_time_ms
                    .map(|boot| boot + ticks * 1000 / TICKS_PER_SECOND),
                name,
            })
        }

        fn environ(&mut self, pid: u32) -> Environ {
            let file = match File::open(format!("/proc/{pid}/environ")) {
                Ok(file) => file,
                Err(error) => return read_failed(&error),
            };
            let mut bytes = Vec::new();
            let limit = MAX_ENVIRON_BYTES as u64 + 1;
            match file.take(limit).read_to_end(&mut bytes) {
                Ok(_) if bytes.len() > MAX_ENVIRON_BYTES => Environ::Unreadable,
                Ok(_) => Environ::Entries(bytes),
                Err(error) => read_failed(&error),
            }
        }

        #[cfg(target_os = "linux")]
        fn hold(&mut self, pid: u32) -> Hold<Held> {
            use rustix::io::Errno;
            use rustix::process::{pidfd_open, Pid, PidfdFlags};
            if pid < 2 {
                return Hold::Gone;
            }
            let Some(number) = i32::try_from(pid).ok().and_then(Pid::from_raw) else {
                return Hold::Gone;
            };
            match pidfd_open(number, PidfdFlags::empty()) {
                Ok(fd) => Hold::Held(Held::Fd(fd)),
                Err(Errno::SRCH) => Hold::Gone,
                // A kernel without the call, or that does not take its flags: the process is signalled by its number.
                Err(error) if pidfd_is_unsupported(error) => Hold::Held(Held::Pid(pid)),
                // Out of descriptors is a passing condition, and a denied call (`EPERM`, a filter) is not a reason to
                // drop what the pidfd is for. The process is not signalled by its number instead: it is skipped and
                // reported, and the next scan finds it again.
                Err(error) => Hold::Busy(format!("pidfd_open: {error}")),
            }
        }

        #[cfg(not(target_os = "linux"))]
        fn hold(&mut self, pid: u32) -> Hold<Held> {
            Hold::Held(Held::Pid(pid))
        }

        fn send(&mut self, held: &Held, signal: Signal) -> Result<(), String> {
            match held {
                #[cfg(target_os = "linux")]
                Held::Fd(fd) => {
                    use rustix::io::Errno;
                    let sent = rustix::process::pidfd_send_signal(
                        fd,
                        match signal {
                            Signal::Term => rustix::process::Signal::TERM,
                            Signal::Kill => rustix::process::Signal::KILL,
                        },
                    );
                    match sent {
                        Ok(()) | Err(Errno::SRCH) => Ok(()),
                        Err(why) => Err(format!("pidfd_send_signal: {why}")),
                    }
                }
                Held::Pid(pid) => {
                    let Some(args) = kill_args(signal, *pid) else {
                        return Err("a process number below 2 was refused".to_string());
                    };
                    let status = Command::new(crate::launcher::kill_program())
                        .args(args)
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                    // `kill` reports a process that is gone as a failure, so a status alone is not an error: the last
                    // scan says what is left.
                    status
                        .map(|_| ())
                        .map_err(|why| format!("the `kill` program could not be run: {why}"))
                }
            }
        }

        fn now(&mut self) -> Duration {
            self.begun.elapsed()
        }

        fn pause(&mut self, how_long: Duration) {
            std::thread::sleep(how_long);
        }
    }

    /// A read that failed: no such process, or one that this process may not read.
    fn read_failed(error: &std::io::Error) -> Environ {
        match error.kind() {
            std::io::ErrorKind::NotFound => Environ::Gone,
            // ESRCH: the process ended while it was read.
            _ if error.raw_os_error() == Some(3) => Environ::Gone,
            _ => Environ::Unreadable,
        }
    }

    /// The name cut to printable ASCII, so a process cannot put control characters in a line that is printed.
    fn printable(name: &str) -> String {
        name.chars()
            .take(15)
            .map(|c| {
                if c.is_ascii_graphic() || c == ' ' {
                    c
                } else {
                    '?'
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::rc::Rc;

    const MARKER: &str = "0123456789abcdef0123456789abcdef";
    const OTHER: &str = "fedcba9876543210fedcba9876543210";
    const WAITS: Waits = Waits {
        grace: Duration::from_millis(100),
        after_kill: Duration::from_millis(200),
        poll: Duration::from_millis(10),
    };
    /// The user of the fake sweeper.
    const ME: u32 = 1000;
    /// The recorded process group of the fake session.
    const GROUP: u32 = 500;

    fn entry(marker: &str) -> Vec<u8> {
        format!("{MARKER_VAR}={marker}").into_bytes()
    }

    fn environment(entries: &[Vec<u8>]) -> Vec<u8> {
        let mut bytes = Vec::new();
        for one in entries {
            bytes.extend_from_slice(one);
            bytes.push(0);
        }
        bytes
    }

    /// How a fake process answers a signal.
    #[derive(Clone, Copy, PartialEq)]
    enum Reaction {
        Dies,
        Ignores,
        /// Becomes a zombie, which counts as gone.
        Zombie,
        /// Ends only after this many pauses, as a process that takes a while to die does.
        DiesAfterPauses(usize),
    }

    #[derive(Clone)]
    struct Proc {
        info: ProcInfo,
        /// `None` is an environment that cannot be read.
        environ: Option<Vec<u8>>,
        term: Reaction,
        kill: Reaction,
        /// A process that appears when this one is signalled with `TERM`.
        spawns_on_term: Option<(u32, Box<Proc>)>,
        /// A process that takes the place of this one each time it ends.
        respawns: bool,
        /// The first reads of the environment come back empty, as during `execve`.
        empty_reads: usize,
        /// What the second read of `info` says, when it differs from the first.
        changes_start: Option<String>,
        /// The process group the second read of `info` says, when it differs from the first: a process that left it.
        changes_pgrp: Option<u32>,
        /// What the second read of the environment says, when it differs from the first.
        changes_environ: Option<Vec<u8>>,
    }

    fn proc(uid: u32, marker: Option<&str>) -> Proc {
        Proc {
            info: ProcInfo {
                uid,
                state: 'S',
                ppid: 1,
                name: "sleep".to_string(),
                pgrp: GROUP,
                start: "t1".to_string(),
                started_ms: Some(1_000),
            },
            environ: Some(environment(
                &marker.map(entry).into_iter().collect::<Vec<_>>(),
            )),
            term: Reaction::Dies,
            kill: Reaction::Dies,
            spawns_on_term: None,
            respawns: false,
            empty_reads: 0,
            changes_start: None,
            changes_pgrp: None,
            changes_environ: None,
        }
    }

    fn carrier() -> Proc {
        proc(ME, Some(MARKER))
    }

    struct Fake {
        procs: BTreeMap<u32, Proc>,
        own: u32,
        clock: Duration,
        signals: Vec<(u32, Signal)>,
        environ_reads: Vec<u32>,
        info_reads: BTreeMap<u32, usize>,
        environ_reads_by_pid: BTreeMap<u32, usize>,
        next_pid: u32,
        covered: Result<(), String>,
        send_error: Option<String>,
        /// A process that takes the place of the one at this pid just before it is held, as a reused pid does.
        swap_on_hold: BTreeMap<u32, Proc>,
        /// A process that takes the place of the one at this pid after it was held, just before the signal is sent.
        swap_on_send: BTreeMap<u32, Proc>,
        /// Processes that end after this many more pauses.
        dying: BTreeMap<u32, usize>,
        /// Pids that cannot be held now (out of descriptors).
        busy: BTreeSet<u32>,
        /// How many processes are held now, and the most that were held at once.
        open: Rc<Cell<usize>>,
        most_open: Rc<Cell<usize>>,
        /// Signals that did not reach their process because the pid belongs to another by then.
        missed: Vec<(u32, Signal)>,
    }

    impl Fake {
        fn new(procs: Vec<(u32, Proc)>) -> Fake {
            let mut table = Fake {
                procs: procs.into_iter().collect(),
                own: 100,
                clock: Duration::ZERO,
                signals: Vec::new(),
                environ_reads: Vec::new(),
                info_reads: BTreeMap::new(),
                environ_reads_by_pid: BTreeMap::new(),
                next_pid: 50_000,
                covered: Ok(()),
                send_error: None,
                swap_on_hold: BTreeMap::new(),
                swap_on_send: BTreeMap::new(),
                dying: BTreeMap::new(),
                busy: BTreeSet::new(),
                open: Rc::new(Cell::new(0)),
                most_open: Rc::new(Cell::new(0)),
                missed: Vec::new(),
            };
            // The sweeper itself, owned by the sweeping user and carrying nothing.
            table.procs.entry(100).or_insert_with(|| proc(ME, None));
            table
        }

        fn signalled(&self, signal: Signal) -> Vec<u32> {
            self.signals
                .iter()
                .filter(|(_, sent)| *sent == signal)
                .map(|(pid, _)| *pid)
                .collect()
        }

        fn react(&mut self, pid: u32, signal: Signal) {
            let Some(process) = self.procs.get(&pid).cloned() else {
                return;
            };
            let reaction = match signal {
                Signal::Term => process.term,
                Signal::Kill => process.kill,
            };
            if signal == Signal::Term {
                if let Some((child, child_proc)) = process.spawns_on_term.clone() {
                    self.procs.insert(child, *child_proc);
                }
            }
            match reaction {
                Reaction::Ignores => {}
                Reaction::Zombie => {
                    if let Some(entry) = self.procs.get_mut(&pid) {
                        entry.info.state = 'Z';
                    }
                }
                Reaction::DiesAfterPauses(pauses) => {
                    self.dying.insert(pid, pauses);
                }
                Reaction::Dies => {
                    self.procs.remove(&pid);
                    if process.respawns {
                        let pid = self.next_pid;
                        self.next_pid += 1;
                        self.procs.insert(pid, process);
                    }
                }
            }
        }
    }

    /// A held fake process: the pid and the start time it had when it was held.
    struct FakeHeld {
        pid: u32,
        start: String,
        open: Rc<Cell<usize>>,
    }

    impl Drop for FakeHeld {
        fn drop(&mut self) {
            self.open.set(self.open.get() - 1);
        }
    }

    impl ProcessTable for Fake {
        type Held = FakeHeld;

        fn covered(&self) -> Result<(), String> {
            self.covered.clone()
        }
        fn own_uid(&self) -> u32 {
            ME
        }
        fn own_pid(&self) -> u32 {
            self.own
        }
        fn pids(&mut self) -> Vec<u32> {
            self.procs.keys().copied().collect()
        }
        fn info(&mut self, pid: u32) -> Option<ProcInfo> {
            let reads = self.info_reads.entry(pid).or_insert(0);
            *reads += 1;
            let first = *reads == 1;
            let process = self.procs.get(&pid)?;
            let mut info = process.info.clone();
            if let (false, Some(start)) = (first, &process.changes_start) {
                info.start = start.clone();
            }
            if let (false, Some(pgrp)) = (first, process.changes_pgrp) {
                info.pgrp = pgrp;
            }
            Some(info)
        }
        fn environ(&mut self, pid: u32) -> Environ {
            self.environ_reads.push(pid);
            let reads = self.environ_reads_by_pid.entry(pid).or_insert(0);
            *reads += 1;
            let reads = *reads;
            let Some(process) = self.procs.get(&pid) else {
                return Environ::Gone;
            };
            if reads <= process.empty_reads {
                return Environ::Entries(Vec::new());
            }
            if let (true, Some(changed)) =
                (reads > process.empty_reads + 1, &process.changes_environ)
            {
                return Environ::Entries(changed.clone());
            }
            match &process.environ {
                Some(bytes) => Environ::Entries(bytes.clone()),
                None => Environ::Unreadable,
            }
        }
        fn hold(&mut self, pid: u32) -> Hold<FakeHeld> {
            if self.busy.contains(&pid) {
                return Hold::Busy("too many open files".to_string());
            }
            if let Some(reused) = self.swap_on_hold.remove(&pid) {
                self.procs.insert(pid, reused);
            }
            let Some(process) = self.procs.get(&pid) else {
                return Hold::Gone;
            };
            self.open.set(self.open.get() + 1);
            self.most_open
                .set(self.most_open.get().max(self.open.get()));
            Hold::Held(FakeHeld {
                pid,
                start: process.info.start.clone(),
                open: Rc::clone(&self.open),
            })
        }
        fn send(&mut self, held: &FakeHeld, signal: Signal) -> Result<(), String> {
            if let Some(reused) = self.swap_on_send.remove(&held.pid) {
                self.procs.insert(held.pid, reused);
            }
            // A held process is the one that had the pid when it was held. If another has it now, the signal is gone.
            let still_it = self
                .procs
                .get(&held.pid)
                .is_some_and(|process| process.info.start == held.start);
            if still_it {
                self.signals.push((held.pid, signal));
                self.react(held.pid, signal);
            } else {
                self.missed.push((held.pid, signal));
            }
            self.send_error.clone().map_or(Ok(()), Err)
        }
        fn now(&mut self) -> Duration {
            self.clock
        }
        fn pause(&mut self, how_long: Duration) {
            self.clock += how_long;
            for left in self.dying.values_mut() {
                *left = left.saturating_sub(1);
            }
            let gone: Vec<u32> = self
                .dying
                .iter()
                .filter(|(_, left)| **left == 0)
                .map(|(pid, _)| *pid)
                .collect();
            for pid in gone {
                self.dying.remove(&pid);
                self.procs.remove(&pid);
            }
        }
    }

    fn run(table: &mut Fake) -> MemberEnd {
        end_members_with(table, MARKER, GROUP, false, WAITS)
    }

    /// A process that carries the marker and is in a group of its own: a daemon the session started and that left.
    fn daemon() -> Proc {
        let mut away = carrier();
        away.info.pgrp = 900;
        away.info.name = "tmux: server".to_string();
        away.info.started_ms = Some(1_796_400_000_000);
        away
    }

    #[test]
    fn a_carrier_outside_the_group_is_listed_and_not_signalled() {
        let mut table = Fake::new(vec![(200, daemon()), (201, carrier())]);
        let result = run(&mut table);
        assert_eq!(
            result,
            MemberEnd::Ended {
                ended: vec![EndedMember {
                    pid: 201,
                    name: "sleep".to_string()
                }],
                left: vec![LeftMember {
                    pid: 200,
                    name: "tmux: server".to_string(),
                    started_ms: Some(1_796_400_000_000),
                }],
                unreadable: 0
            }
        );
        assert!(table.signals.iter().all(|(pid, _)| *pid != 200));
        assert!(table.procs.contains_key(&200));
    }

    #[test]
    fn a_carrier_outside_the_group_is_ended_when_the_caller_asks() {
        let mut table = Fake::new(vec![(200, daemon()), (201, carrier())]);
        let result = end_members_with(&mut table, MARKER, GROUP, true, WAITS);
        assert_eq!(ended_pids(&result), [200, 201]);
        let MemberEnd::Ended { left, .. } = &result else {
            panic!("{result:?}")
        };
        assert!(left.is_empty(), "{left:?}");
        assert!(!table.procs.contains_key(&200));
    }

    #[test]
    fn a_carrier_inside_the_group_is_ended_whether_or_not_the_caller_asks() {
        for end_leftovers in [false, true] {
            let mut table = Fake::new(vec![(201, carrier())]);
            let result = end_members_with(&mut table, MARKER, GROUP, end_leftovers, WAITS);
            assert_eq!(ended_pids(&result), [201], "{end_leftovers}");
        }
    }

    #[test]
    fn a_carrier_that_leaves_the_group_after_the_scan_is_not_signalled() {
        let mut leaves = carrier();
        leaves.changes_pgrp = Some(900);
        let mut table = Fake::new(vec![(200, leaves)]);
        let result = run(&mut table);
        assert!(table.signals.is_empty(), "{:?}", table.signals);
        assert!(table.procs.contains_key(&200));
        assert!(matches!(result, MemberEnd::Ended { .. }), "{result:?}");
        // With the flag it is signalled, in whatever group it is.
        let mut leaves = carrier();
        leaves.changes_pgrp = Some(900);
        let mut table = Fake::new(vec![(200, leaves)]);
        let result = end_members_with(&mut table, MARKER, GROUP, true, WAITS);
        assert_eq!(ended_pids(&result), [200]);
    }

    #[test]
    fn a_carrier_outside_the_group_that_cannot_be_read_is_counted_and_not_listed() {
        let mut hidden = daemon();
        hidden.environ = None;
        let mut table = Fake::new(vec![(200, hidden)]);
        assert_eq!(
            run(&mut table),
            MemberEnd::Ended {
                ended: Vec::new(),
                left: Vec::new(),
                unreadable: 1
            }
        );
    }

    #[test]
    fn the_lines_name_a_process_that_was_left_running_and_say_how_to_end_it() {
        let left = vec![
            LeftMember {
                pid: 4242,
                name: "tmux: server".to_string(),
                started_ms: Some(1_796_400_000_000),
            },
            LeftMember {
                pid: 4300,
                name: "sleep".to_string(),
                started_ms: None,
            },
        ];
        let members = Some(MemberEnd::Ended {
            ended: Vec::new(),
            left,
            unreadable: 0,
        });
        for audience in [Audience::Terminal, Audience::Json, Audience::Log] {
            let lines = swept_lines(&swept(SweepResult::Gone, members.clone()), audience, true);
            assert_eq!(lines.len(), 4, "{audience:?}: {lines:?}");
            assert!(
                lines[0].starts_with(
                    "note: Run r1 left 2 process(es) that carry the session marker but are not in process group 99"
                ) && lines[0].contains("were not ended"),
                "{}",
                lines[0]
            );
            assert_eq!(
                lines[1],
                format!(
                    "  4242 tmux: server (started {})",
                    format_timestamp(1_796_400_000_000)
                )
            );
            assert_eq!(lines[2], "  4300 sleep (started unknown)");
            assert!(
                lines[3].contains("kill 4242 4300")
                    && lines[3].contains("shown once")
                    && lines[3].contains("`ps -p <pid>`")
                    && !lines[3].contains("--end-leftovers"),
                "{}",
                lines[3]
            );
        }
    }

    #[test]
    fn many_left_processes_are_named_up_to_a_cap() {
        let left: Vec<LeftMember> = (0..60)
            .map(|n| LeftMember {
                pid: 5000 + n,
                name: "daemon".to_string(),
                started_ms: None,
            })
            .collect();
        let members = Some(MemberEnd::Ended {
            ended: Vec::new(),
            left,
            unreadable: 0,
        });
        let lines = swept_lines(&swept(SweepResult::Gone, members), Audience::Terminal, true);
        // The header, fifty processes, the count of the rest and the line that says how to end them.
        assert_eq!(lines.len(), 53, "{lines:?}");
        assert_eq!(lines[51], "  and 10 more");
        assert!(lines[52].contains("kill 5000 5001"), "{}", lines[52]);
        assert!(!lines[52].contains("5050"), "{}", lines[52]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn only_a_kernel_without_pidfd_open_falls_back_to_signalling_by_number() {
        use rustix::io::Errno;
        assert!(pidfd_is_unsupported(Errno::NOSYS));
        assert!(pidfd_is_unsupported(Errno::INVAL));
        // A denied call, a missing process and a lack of descriptors are not "not supported".
        for error in [
            Errno::PERM,
            Errno::ACCESS,
            Errno::SRCH,
            Errno::MFILE,
            Errno::NFILE,
        ] {
            assert!(!pidfd_is_unsupported(error), "{error}");
        }
    }

    fn ended_pids(result: &MemberEnd) -> Vec<u32> {
        match result {
            MemberEnd::Ended { ended, .. } => ended.iter().map(|member| member.pid).collect(),
            other => panic!("not Ended: {other:?}"),
        }
    }

    #[test]
    fn only_an_exact_entry_is_a_target() {
        let mut other_name = proc(ME, None);
        other_name.environ = Some(environment(&[
            format!("X{MARKER_VAR}={MARKER}").into_bytes()
        ]));
        let mut longer = proc(ME, None);
        longer.environ = Some(environment(&[
            format!("{MARKER_VAR}={MARKER}x").into_bytes()
        ]));
        let mut inside = proc(ME, None);
        inside.environ = Some(environment(&[
            format!("OTHER={MARKER_VAR}={MARKER}").into_bytes()
        ]));
        let mut table = Fake::new(vec![
            (200, proc(ME, None)),
            (201, proc(ME, Some(OTHER))),
            (202, other_name),
            (203, longer),
            (204, inside),
            (205, carrier()),
        ]);
        let result = run(&mut table);
        assert_eq!(ended_pids(&result), [205]);
        assert_eq!(table.signals, [(205, Signal::Term)]);
    }

    #[test]
    fn the_entry_is_found_among_others() {
        let mut member = proc(ME, None);
        member.environ = Some(environment(&[
            b"PATH=/bin".to_vec(),
            entry(MARKER),
            b"HOME=/x".to_vec(),
        ]));
        let mut table = Fake::new(vec![(200, member)]);
        assert_eq!(ended_pids(&run(&mut table)), [200]);
    }

    #[test]
    fn term_first_then_kill_only_for_what_is_left() {
        let mut stubborn = carrier();
        stubborn.term = Reaction::Ignores;
        let mut table = Fake::new(vec![(200, carrier()), (201, stubborn)]);
        let result = run(&mut table);
        assert_eq!(ended_pids(&result), [200, 201]);
        assert_eq!(table.signalled(Signal::Term), [200, 201]);
        assert_eq!(table.signalled(Signal::Kill), [201]);
        // The kill came after the grace, not before it.
        assert!(table.clock >= WAITS.grace);
    }

    #[test]
    fn a_child_started_during_the_grace_is_ended_too() {
        let mut parent = carrier();
        parent.term = Reaction::Ignores;
        parent.spawns_on_term = Some((300, Box::new(carrier())));
        let mut table = Fake::new(vec![(200, parent)]);
        let result = run(&mut table);
        assert_eq!(ended_pids(&result), [200, 300]);
        assert!(table.signalled(Signal::Term).contains(&300));
        assert_eq!(table.signalled(Signal::Kill), [200]);
    }

    #[test]
    fn an_unreadable_process_is_counted_and_never_signalled() {
        let mut hidden = carrier();
        hidden.environ = None;
        let mut table = Fake::new(vec![(200, hidden), (201, carrier())]);
        let result = run(&mut table);
        assert_eq!(
            result,
            MemberEnd::Ended {
                ended: vec![EndedMember {
                    pid: 201,
                    name: "sleep".to_string()
                }],
                left: Vec::new(),
                unreadable: 1
            }
        );
        assert!(!table.signals.iter().any(|(pid, _)| *pid == 200));

        // With nothing readable that carries the marker, the unreadable one is still reported.
        let mut hidden = carrier();
        hidden.environ = None;
        let mut table = Fake::new(vec![(200, hidden)]);
        assert_eq!(
            run(&mut table),
            MemberEnd::Ended {
                ended: Vec::new(),
                left: Vec::new(),
                unreadable: 1
            }
        );
        assert!(table.signals.is_empty());
    }

    #[test]
    fn only_this_users_processes_are_read() {
        let mut table = Fake::new(vec![
            (200, proc(ME + 1, Some(MARKER))),
            (201, proc(0, Some(MARKER))),
        ]);
        let result = run(&mut table);
        assert_eq!(ended_pids(&result), Vec::<u32>::new());
        assert!(!table.environ_reads.contains(&200));
        assert!(!table.environ_reads.contains(&201));
        assert!(table.signals.is_empty());
    }

    #[test]
    fn the_sweeper_and_its_ancestors_are_not_targets() {
        let mut parent = carrier();
        parent.info.ppid = 10;
        let mut grandparent = carrier();
        grandparent.info.ppid = 1;
        let mut sweeper = carrier();
        sweeper.info.ppid = 50;
        let mut table = Fake::new(vec![
            (100, sweeper),
            (50, parent),
            (10, grandparent),
            (200, carrier()),
        ]);
        let result = run(&mut table);
        assert_eq!(ended_pids(&result), [200]);
        assert_eq!(table.signals, [(200, Signal::Term)]);
    }

    #[test]
    fn a_zombie_is_not_a_target_and_counts_as_gone() {
        let mut zombie = carrier();
        zombie.info.state = 'Z';
        let mut dead = carrier();
        dead.info.state = 'X';
        let mut table = Fake::new(vec![(200, zombie), (201, dead)]);
        assert_eq!(ended_pids(&run(&mut table)), Vec::<u32>::new());
        assert!(table.signals.is_empty());

        // A target that becomes a zombie when it is signalled is gone, so no kill follows.
        let mut turns = carrier();
        turns.term = Reaction::Zombie;
        let mut table = Fake::new(vec![(202, turns)]);
        let result = run(&mut table);
        assert_eq!(ended_pids(&result), [202]);
        assert!(table.signalled(Signal::Kill).is_empty());
    }

    #[test]
    fn a_process_that_changed_after_the_scan_is_not_signalled() {
        // The pid now belongs to a process that started later.
        let mut reused = carrier();
        reused.changes_start = Some("t2".to_string());
        reused.changes_environ = Some(environment(&[b"PATH=/bin".to_vec()]));
        // The process dropped the marker between the scan and the signal.
        let mut dropped = carrier();
        dropped.changes_environ = Some(environment(&[b"PATH=/bin".to_vec()]));
        let mut table = Fake::new(vec![(200, reused), (201, dropped)]);
        let result = run(&mut table);
        assert_eq!(ended_pids(&result), Vec::<u32>::new());
        assert!(table.signals.is_empty(), "{:?}", table.signals);
    }

    #[test]
    fn a_start_time_that_changed_is_not_signalled_as_the_old_process() {
        // The environment is the same, so only the start time says that this is not the process the scan saw. It is a
        // process of its own from then on, and it is signalled as that one: once for each signal, never twice as two.
        let mut reused = carrier();
        reused.term = Reaction::Ignores;
        reused.changes_start = Some("t2".to_string());
        let mut table = Fake::new(vec![(200, reused)]);
        let _ = run(&mut table);
        assert_eq!(
            table.signals,
            [(200, Signal::Term), (200, Signal::Kill)],
            "{:?}",
            table.signals
        );
    }

    #[test]
    fn a_target_that_survives_kill_is_reported() {
        let mut stuck = carrier();
        stuck.term = Reaction::Ignores;
        stuck.kill = Reaction::Ignores;
        let mut table = Fake::new(vec![(200, stuck), (201, carrier())]);
        let result = run(&mut table);
        let MemberEnd::Failed(why) = result else {
            panic!("{result:?}")
        };
        assert!(why.starts_with("1 process(es)"), "{why}");
        assert_eq!(table.signalled(Signal::Kill), [200]);
        // The wait after the kill is bounded.
        assert!(table.clock <= WAITS.grace + WAITS.after_kill + WAITS.poll * 8);
    }

    #[test]
    fn a_target_that_dies_a_while_after_kill_is_ended_within_the_wait_after_kill() {
        // It ignores `TERM` and dies on the second pause after `KILL`. The wait after `KILL` is two polls, so it is
        // ended. With no wait after `KILL` it would be reported as still running.
        let mut slow = carrier();
        slow.term = Reaction::Ignores;
        slow.kill = Reaction::DiesAfterPauses(2);
        let mut table = Fake::new(vec![(200, slow)]);
        let waits = Waits {
            grace: Duration::from_millis(100),
            after_kill: Duration::from_millis(20),
            poll: Duration::from_millis(10),
        };
        let result = end_members_with(&mut table, MARKER, GROUP, false, waits);
        assert_eq!(ended_pids(&result), [200], "{result:?}");
    }

    #[test]
    fn a_send_error_is_named_when_something_survives() {
        let mut stuck = carrier();
        stuck.term = Reaction::Ignores;
        stuck.kill = Reaction::Ignores;
        let mut table = Fake::new(vec![(200, stuck)]);
        table.send_error = Some("no permission".to_string());
        let MemberEnd::Failed(why) = run(&mut table) else {
            panic!("not Failed")
        };
        assert!(why.ends_with(": no permission"), "{why}");
    }

    #[test]
    fn no_more_than_4096_are_signalled_and_the_rest_are_reported() {
        let procs = (0..4100).map(|n| (1000 + n, carrier())).collect();
        let mut table = Fake::new(procs);
        let result = run(&mut table);
        let MemberEnd::Failed(why) = result else {
            panic!("{result:?}")
        };
        assert!(why.starts_with("4 process(es)"), "{why}");
        assert!(why.contains("only 4096 were signalled"), "{why}");
        assert_eq!(table.signalled(Signal::Term).len(), MAX_SIGNALLED);
    }

    #[test]
    fn a_respawning_member_is_reported_and_the_sweep_ends() {
        let mut respawner = carrier();
        respawner.respawns = true;
        let mut table = Fake::new(vec![(200, respawner)]);
        let result = run(&mut table);
        assert!(matches!(result, MemberEnd::Failed(_)), "{result:?}");
        // It ended in fake time: the grace and the wait after the kill, and no more than a few looks over.
        assert!(table.clock <= WAITS.grace + WAITS.after_kill + WAITS.poll * 8);
    }

    #[test]
    fn a_second_scan_runs_when_the_first_finds_nothing() {
        // The environment reads empty once, as in the moment of `execve`.
        let mut late = carrier();
        late.empty_reads = 1;
        let mut table = Fake::new(vec![(200, late)]);
        let result = run(&mut table);
        assert_eq!(ended_pids(&result), [200]);
    }

    #[test]
    fn a_platform_without_proc_is_not_covered_and_says_so() {
        let mut table = Fake::new(vec![(200, carrier())]);
        table.covered = Err("no /proc".to_string());
        assert_eq!(
            run(&mut table),
            MemberEnd::NotCovered("no /proc".to_string())
        );
        assert!(table.environ_reads.is_empty());
        assert!(table.signals.is_empty());
    }

    #[test]
    fn a_marker_that_is_not_valid_reads_nothing() {
        let mut table = Fake::new(vec![(200, carrier())]);
        let result = end_members_with(&mut table, "not a marker", GROUP, false, WAITS);
        assert_eq!(
            result,
            MemberEnd::Failed("the recorded marker is not valid".to_string())
        );
        assert!(table.environ_reads.is_empty());
    }

    #[test]
    fn the_kill_program_fallback_puts_the_pid_after_dashes_and_refuses_small_pids() {
        assert_eq!(
            kill_args(Signal::Term, 200),
            Some(vec![
                "-TERM".to_string(),
                "--".to_string(),
                "200".to_string()
            ])
        );
        assert_eq!(kill_args(Signal::Kill, 2).unwrap()[0], "-KILL".to_string());
        for refused in [0, 1, u32::MAX] {
            assert_eq!(kill_args(Signal::Term, refused), None, "{refused}");
        }
    }

    /// A process with no marker and the given start time, as a pid that was reused would hold.
    fn reused_by(start: &str) -> Proc {
        let mut other = proc(ME, None);
        other.info.start = start.to_string();
        other
    }

    #[test]
    fn a_pid_reused_before_the_hold_is_never_signalled() {
        // The hold comes first, so it pins the new process and the read after it shows another start time. A sweep that
        // read first and held after would pin the new process and signal it.
        let mut table = Fake::new(vec![(200, carrier())]);
        table.swap_on_hold.insert(200, reused_by("t2"));
        let result = run(&mut table);
        assert_eq!(ended_pids(&result), Vec::<u32>::new());
        assert!(table.signals.is_empty(), "{:?}", table.signals);
        assert!(table.missed.is_empty());
    }

    #[test]
    fn a_pid_reused_after_the_hold_is_not_reached_by_the_signal() {
        // The signal goes to the process that was held. The one that has the pid now does not get it.
        let mut table = Fake::new(vec![(200, carrier())]);
        table.swap_on_send.insert(200, reused_by("t2"));
        let _ = run(&mut table);
        assert!(table.signals.is_empty(), "{:?}", table.signals);
        assert_eq!(table.missed.first(), Some(&(200, Signal::Term)));
    }

    #[test]
    fn only_one_process_is_held_at_a_time() {
        let procs = (0..60).map(|n| (1000 + n, carrier())).collect();
        let mut table = Fake::new(procs);
        let result = run(&mut table);
        assert_eq!(ended_pids(&result).len(), 60);
        assert_eq!(table.most_open.get(), 1);
        assert_eq!(table.open.get(), 0);
    }

    #[test]
    fn a_target_that_cannot_be_held_is_skipped_and_reported_and_never_signalled_by_number() {
        let mut table = Fake::new(vec![(200, carrier()), (201, carrier())]);
        table.busy.insert(201);
        let result = run(&mut table);
        let MemberEnd::Failed(why) = result else {
            panic!("{result:?}")
        };
        assert!(why.starts_with("1 process(es)"), "{why}");
        assert!(why.ends_with(": too many open files"), "{why}");
        assert!(table.signals.iter().all(|(pid, _)| *pid == 200));
        assert!(table.missed.is_empty());
    }

    #[test]
    fn a_stat_line_is_read_from_the_last_parenthesis() {
        let line = b"42 (a b) (c)) S 7 42 42 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 987654 1000 10 18446744073709551615";
        assert_eq!(
            parse_stat(line),
            Some(('S', 7, 987654, "a b) (c)".to_string()))
        );
        // A name that is not text does not hide the process.
        assert_eq!(
            parse_stat(b"5 (\xff\xfe) R 1 5 5 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 321 0 0 0")
                .map(|(state, ppid, ticks, _)| (state, ppid, ticks)),
            Some(('R', 1, 321))
        );
        assert_eq!(parse_stat(b"42 (x) S 1"), None);
        assert_eq!(parse_stat(b"no parenthesis"), None);
    }

    fn swept(result: SweepResult, members: Option<MemberEnd>) -> SweptGroup {
        SweptGroup {
            run_id: "r1".to_string(),
            group: workflow_core::ports::ProcessGroup {
                pgid: 99,
                started: "x".to_string(),
                deadline_ms: None,
                marker: Some(MARKER.to_string()),
            },
            result,
            members,
        }
    }

    fn members_ended(names: &[(&str, u32)], unreadable: usize) -> MemberEnd {
        MemberEnd::Ended {
            ended: names
                .iter()
                .map(|(name, pid)| EndedMember {
                    pid: *pid,
                    name: (*name).to_string(),
                })
                .collect(),
            left: Vec::new(),
            unreadable,
        }
    }

    #[test]
    fn the_lines_say_what_was_done_to_the_members_of_a_leaderless_session() {
        let note = "note: Run r1 left 2 process(es) that still carried the session marker (process group 99): sleep 41, sh 42. They were ended.";
        let ended = members_ended(&[("sleep", 41), ("sh", 42)], 0);

        // The members are named in a note, and the note is not shown for `Json`, as the note for a group is not.
        let lines = swept_lines(
            &swept(SweepResult::Gone, Some(ended.clone())),
            Audience::Terminal,
            true,
        );
        assert_eq!(lines, [note]);
        assert!(swept_lines(
            &swept(SweepResult::Gone, Some(ended.clone())),
            Audience::Json,
            true
        )
        .is_empty());
        assert_eq!(
            swept_lines(
                &swept(SweepResult::Gone, Some(ended.clone())),
                Audience::Log,
                true
            ),
            [note]
        );

        // A group that still has a process that carries no marker keeps its warning, and the note comes after it.
        let leaderless = SweepResult::Failed("its leader has ended".to_string());
        let lines = swept_lines(
            &swept(leaderless, Some(ended.clone())),
            Audience::Terminal,
            true,
        );
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert!(lines[0].starts_with("warning: Run r1 left a session running in process group 99, and it could not be ended: its leader has ended"));
        assert_eq!(lines[1], note);

        // Members that were ended after a group that was ended too are named as well.
        let lines = swept_lines(
            &swept(SweepResult::Ended, Some(ended)),
            Audience::Terminal,
            true,
        );
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert!(lines[0].starts_with("note: Run r1 left a session running in process group 99."));

        // More than five are cut, with their number.
        let many: Vec<(&str, u32)> = (1..=7).map(|n| ("sleep", n)).collect();
        let lines = swept_lines(
            &swept(SweepResult::Gone, Some(members_ended(&many, 0))),
            Audience::Terminal,
            true,
        );
        assert!(
            lines[0].contains("sleep 5, and 2 more. They were ended."),
            "{lines:?}"
        );

        // The time limit is named only when asked for and only when the record has one.
        let mut with_limit = swept(SweepResult::Ended, None);
        with_limit.group.deadline_ms = Some(1_793_881_800_000);
        assert_eq!(
            swept_lines(&with_limit, Audience::Terminal, true),
            ["note: Run r1 left a session running in process group 99 (its time limit ends at 2026-11-05T12:30:00Z). It was ended."]
        );
        assert!(!swept_lines(&with_limit, Audience::Terminal, false)[0].contains("time limit"));
    }

    #[test]
    fn the_warnings_are_shown_to_a_program_and_the_log_too() {
        // Where the platform cannot search, the reason is added to the warning of the group.
        let leaderless = SweepResult::Failed("its leader has ended".to_string());
        let lines = swept_lines(
            &swept(
                leaderless,
                Some(MemberEnd::NotCovered("no /proc".to_string())),
            ),
            Audience::Json,
            true,
        );
        assert_eq!(
            lines,
            ["warning: Run r1 left a session running in process group 99, and it could not be ended: its leader has ended (no /proc)"]
        );
        // Members that could not be ended.
        let lines = swept_lines(
            &swept(
                SweepResult::Gone,
                Some(MemberEnd::Failed("2 still running".to_string())),
            ),
            Audience::Json,
            true,
        );
        assert_eq!(
            lines,
            ["warning: Run r1 left process(es) that carry the session marker (process group 99), and they could not be ended: 2 still running"]
        );
        // Nothing to say.
        assert!(swept_lines(&swept(SweepResult::Gone, None), Audience::Terminal, true).is_empty());
        assert!(
            swept_lines(&swept(SweepResult::Differs, None), Audience::Terminal, true).is_empty()
        );
        assert!(swept_lines(&swept(SweepResult::Ended, None), Audience::Json, true).is_empty());
    }

    #[test]
    fn processes_that_could_not_be_read_are_told_to_a_person_only_when_the_group_is_not_proven_gone(
    ) {
        let unreadable = "warning: Run r1: 3 process(es) of yours could not be read, so they were not checked for the session marker.";
        let members = || Some(members_ended(&[], 3));
        // A group that is gone, or that was ended: nothing a person can act on, so the terminal is quiet.
        for result in [SweepResult::Gone, SweepResult::Ended] {
            let lines = swept_lines(&swept(result, members()), Audience::Terminal, true);
            assert!(
                !lines.iter().any(|line| line.contains("could not be read")),
                "{lines:?}"
            );
        }
        // A group that another process now has, or that could not be told: a member may hide among them.
        for result in [SweepResult::Differs, SweepResult::Failed("x".to_string())] {
            let lines = swept_lines(&swept(result, members()), Audience::Terminal, true);
            assert_eq!(lines.last().map(String::as_str), Some(unreadable));
        }
        // The count is always in what a program and the log get.
        for audience in [Audience::Json, Audience::Log] {
            let lines = swept_lines(&swept(SweepResult::Gone, members()), audience, true);
            assert_eq!(lines, [unreadable], "{audience:?}");
        }
    }
}
