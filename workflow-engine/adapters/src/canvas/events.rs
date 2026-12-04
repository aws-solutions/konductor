// SPDX-License-Identifier: Apache-2.0
//! `getRunEvents`: the events of a run, as a long poll.
//!
//! An answer merges the stored events of the log with the console lines that the hub keeps, in the order of their
//! numbers. A reader takes the hub's snapshot first and reads the file second, and answers only up to the snapshot, so
//! a stored event that is being appended is either above the snapshot or in the file and is never skipped. A console
//! line that follows the number last handed to the store is held back while that number is not in the file.
//!
//! A poll that has nothing to answer waits, in the connection's own thread and with no lock held, and looks again
//! every [`WAIT_TICK`]. At most [`MAX_WAITS_PER_RUN`] polls wait for one run and [`MAX_WAITS_IN_ALL`] in all, so
//! waiting polls never hold more than a few of the connection slots. A poll over a limit is answered at once with no
//! events.

use std::collections::BTreeMap;
use std::io::ErrorKind;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use workflow_core::events::{missing, to_line, Event, EventBody, Progress};
use workflow_core::json::{self, Json};
use workflow_core::ports::{Claim, LockRecord, RunLock};
use workflow_core::run::{Run, RunStatus};

use super::api::{io_error, read_run, settle_locked, ApiError, Reply};
use super::server::values_in;
use super::Shared;
use crate::process::current_owner;
use crate::run_events::EVENTS_FILE;
use crate::run_lock::FileRunLock;
use crate::run_store::FileRunStore;

/// How often a poll that waits looks again.
pub const WAIT_TICK: Duration = Duration::from_millis(100);
/// How often a poll that waits checks that the owner of its run lives.
pub const OWNER_CHECK: Duration = Duration::from_secs(3);
/// How many polls may wait for one run. One tab and a second tab stay live.
pub const MAX_WAITS_PER_RUN: usize = 2;
/// How many polls may wait in all, a bound for the whole server.
pub const MAX_WAITS_IN_ALL: usize = 4;
/// About how much event text one answer holds. The rest comes on the next call.
const MAX_ANSWER_BYTES: usize = 1024 * 1024;
/// The longest `wait`, in seconds.
const MAX_WAIT_SECONDS: u64 = 25;

/// The polls that wait, and the one check of an owner that may be in flight.
#[derive(Default)]
pub(crate) struct Waits {
    /// The waiting polls of each run, and in all.
    counts: Mutex<(BTreeMap<String, usize>, usize)>,
    check: AtomicBool,
}

impl Waits {
    /// Takes a place for a poll of `run_id`, or `None` when a limit is reached. The place is given back when the slot
    /// is dropped, however the poll ends.
    fn take(&self, run_id: &str, per_run: usize, in_all: usize) -> Option<WaitSlot<'_>> {
        let mut counts = self.counts.lock().unwrap_or_else(PoisonError::into_inner);
        let (runs, total) = &mut *counts;
        let mine = runs.entry(run_id.to_string()).or_insert(0);
        if *mine >= per_run || *total >= in_all {
            if *mine == 0 {
                runs.remove(run_id);
            }
            return None;
        }
        *mine += 1;
        *total += 1;
        Some(WaitSlot {
            waits: self,
            run_id: run_id.to_string(),
        })
    }

    /// Whether a poll of `run_id` would get no place now. Only counters are read.
    fn full(&self, run_id: &str, per_run: usize, in_all: usize) -> bool {
        let counts = self.counts.lock().unwrap_or_else(PoisonError::into_inner);
        counts.0.get(run_id).copied().unwrap_or(0) >= per_run || counts.1 >= in_all
    }

    pub(super) fn waiting(&self) -> usize {
        self.counts.lock().unwrap_or_else(PoisonError::into_inner).1
    }
}

struct WaitSlot<'a> {
    waits: &'a Waits,
    run_id: String,
}

impl Drop for WaitSlot<'_> {
    fn drop(&mut self) {
        let mut counts = self
            .waits
            .counts
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let (runs, total) = &mut *counts;
        *total = total.saturating_sub(1);
        if let Some(mine) = runs.get_mut(&self.run_id) {
            *mine = mine.saturating_sub(1);
            if *mine == 0 {
                runs.remove(&self.run_id);
            }
        }
    }
}

/// Frees the flag of the owner check when the check ends.
struct CheckFlag<'a>(&'a AtomicBool);

impl Drop for CheckFlag<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// A whole number from 0 to `most`, given at most once, in digits only: no sign, no leading zero, at most 16 digits. A
/// parameter that is left out is 0.
fn whole(values: &[String], name: &str, most: u64) -> Result<u64, ApiError> {
    let bad = || ApiError::new("bad_request").message(format!("`{name}` is not valid."));
    let [value] = values else {
        return if values.is_empty() { Ok(0) } else { Err(bad()) };
    };
    let plain = !value.is_empty()
        && value.len() <= 16
        && value.bytes().all(|b| b.is_ascii_digit())
        && (value == "0" || !value.starts_with('0'));
    match value.parse::<u64>() {
        Ok(number) if plain && number <= most => Ok(number),
        _ => Err(bad()),
    }
}

/// What the run has to say after `after`, as of one look.
struct Look {
    events: Vec<Event>,
    next: u64,
    finished: bool,
    /// The run is not `running`, so a poll has nothing to wait for.
    ended: bool,
}

impl Look {
    fn answer(&self, run_id: &str) -> Reply {
        let mut body = Json::object();
        body.insert(
            "events",
            Json::Array(self.events.iter().map(|e| event_json(run_id, e)).collect()),
        );
        body.insert("next", Json::Number(self.next));
        body.insert("finished", Json::Bool(self.finished));
        Reply { status: 200, body }
    }
}

/// The served form of an event: the stored line with the run id.
fn event_json(run_id: &str, event: &Event) -> Json {
    let mut json = json::parse(&to_line(event)).unwrap_or_else(|_| Json::object());
    json.insert("run_id", Json::str(run_id));
    json
}

/// One look at the run: the hub first, the file second, and only the events that the hub's snapshot covers.
fn look(
    shared: &Shared,
    store: &FileRunStore,
    run_id: &str,
    run: &Run,
    after: u64,
) -> Result<Look, ApiError> {
    // A reader that has everything the hub gave out gets no copy of the ring.
    let snapshot = shared.events.snapshot_after(run_id, after);
    let stored = store.read_events(run_id).map_err(io_error)?;
    let finished_at = stored
        .iter()
        .find(|e| matches!(e.body, EventBody::RunFinished { .. }))
        .map(|e| e.seq);
    let last = snapshot.high_water.max(stored.last().map_or(0, |e| e.seq));
    let ended = run.status != RunStatus::Running;
    if after > last {
        // A follower that read lines which are gone, or a client that made the number up.
        if !ended {
            return Err(
                ApiError::new("bad_request").message("`after` is past the last event of the run.")
            );
        }
        return Ok(Look {
            events: Vec::new(),
            next: after,
            finished: finished_at.is_some(),
            ended,
        });
    }
    // A hub that has given out nothing for the run knows nothing of it, as after a restart: the file is all there is.
    let cutoff = if snapshot.high_water == 0 {
        u64::MAX
    } else {
        snapshot.high_water
    };
    // The number that the store was handed last is a stored event. When it is not in the file, the event is being
    // appended, and a line took the numbers after it, so what follows it waits until it is there.
    let pending = (snapshot.reserved > 0 && !stored.iter().any(|e| e.seq == snapshot.reserved))
        .then_some(snapshot.reserved);
    let mut merged: Vec<Event> = stored
        .into_iter()
        .filter(|e| e.seq <= cutoff)
        .chain(snapshot.lines)
        .collect();
    merged.sort_by_key(|e| e.seq);
    if let Some(pending) = pending {
        merged.retain(|e| e.seq < pending);
    }
    let mut events = Vec::new();
    let mut size = 0;
    for event in merged.into_iter().filter(|e| e.seq > after) {
        size += event_json(run_id, &event).compact().len();
        if size > MAX_ANSWER_BYTES && !events.is_empty() {
            break;
        }
        events.push(event);
    }
    let next = events.last().map_or(after, |e| e.seq);
    Ok(Look {
        finished: finished_at.is_some_and(|at| next >= at),
        events,
        next,
        ended,
    })
}

/// `starts`, if no start or sweep holds it. A poll never waits for it: it answers with what is there.
fn quiet(shared: &Shared) -> Option<MutexGuard<'_, ()>> {
    match shared.starts.try_lock() {
        Ok(guard) => Some(guard),
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    }
}

/// Completes the log of a run that ended, when it is behind the state, as a crash between the two writes leaves it. A
/// reader appends only while it holds `starts` and has claimed the workspace lock, because any active run holds that
/// lock: a lock that is held is not ours to write under, and the log is served as it is. So it is when `starts` is
/// busy, and when the run folder cannot be written, as `getRun` serves a folder it cannot end. A log that cannot be
/// read is an error.
fn heal(shared: &Shared, store: &FileRunStore, run: &Run) -> Result<(), ApiError> {
    if run.status == RunStatus::Running {
        return Ok(());
    }
    let log = store.read_events(&run.run_id).map_err(io_error)?;
    if missing(&Progress::replay(&log), &Progress::from_run(run)).is_empty() {
        return Ok(());
    }
    let Some(_quiet) = quiet(shared) else {
        return Ok(());
    };
    let mut lock = FileRunLock::new(&shared.config.project_root);
    let record = LockRecord {
        owner: current_owner(),
        run_id: run.run_id.clone(),
    };
    match lock.try_claim(&record).map_err(io_error)? {
        Claim::Held(_) => Ok(()),
        Claim::Acquired => {
            let _ = store.reconcile_events(&run.run_id);
            lock.release();
            Ok(())
        }
    }
}

/// Ends the run if its owner is gone, as a reader does, without waiting for a start or a sweep that holds `starts`: the
/// tick is skipped then. One check at a time runs in the server.
fn check_owner(shared: &Shared, store: &mut FileRunStore, run_id: &str) {
    if shared.waits.check.swap(true, Ordering::SeqCst) {
        return;
    }
    let _flag = CheckFlag(&shared.waits.check);
    let Some(_quiet) = quiet(shared) else {
        return;
    };
    if let Ok(Some(run)) = read_run(store, run_id) {
        if run.status == RunStatus::Running {
            let _ = settle_locked(shared, store, run);
        }
    }
}

/// Whether the client has gone: its socket reads end of stream or an error. The check does not wait, and bytes that a
/// client has already sent for its next request are not read.
fn client_gone(stream: &TcpStream) -> bool {
    if stream.set_nonblocking(true).is_err() {
        return false;
    }
    let mut byte = [0u8; 1];
    let gone = match stream.peek(&mut byte) {
        Ok(read) => read == 0,
        Err(error) => error.kind() != ErrorKind::WouldBlock,
    };
    let _ = stream.set_nonblocking(false);
    gone
}

/// What a poll watches for between two ticks: the size of the log and the highest number the hub gave out.
fn signature(shared: &Shared, store: &FileRunStore, run_id: &str) -> (u64, u64) {
    let length = std::fs::symlink_metadata(store.runs_dir().join(run_id).join(EVENTS_FILE))
        .map_or(0, |meta| meta.len());
    (length, shared.events.high_water(run_id))
}

/// `getRunEvents`.
pub fn get_run_events(
    shared: &Shared,
    stream: &TcpStream,
    run_id: &str,
    query: &str,
) -> Result<Reply, ApiError> {
    let after = whole(&values_in(query, "after"), "after", u64::MAX)?;
    let wait = whole(&values_in(query, "wait"), "wait", MAX_WAIT_SECONDS)?;
    let missing_run = || ApiError::new("not_found").message("There is no run with this id.");
    let Some(mut store) = shared.store().map_err(io_error)? else {
        return Err(missing_run());
    };
    let run = read_run(&store, run_id)
        .map_err(io_error)?
        .ok_or_else(missing_run)?;
    // A poll over a wait limit that has nothing new by the hub's counters is answered from them alone: no lock of
    // `starts`, no read of the log or the lock files and no copy of the ring, so a client that ignores the back-off
    // costs a read of the state and one answer. A run that the hub knows nothing of, as one of another process, goes on.
    let high = shared.events.high_water(run_id);
    if wait > 0
        && run.status == RunStatus::Running
        && high > 0
        && high == after
        && shared.waits.full(
            run_id,
            shared.config.max_waits_per_run,
            shared.config.max_waits_in_all,
        )
    {
        return Ok(Look {
            events: Vec::new(),
            next: after,
            finished: false,
            ended: false,
        }
        .answer(run_id));
    }
    // A start or a sweep that holds `starts` is not waited for: the run is served as the state says it is.
    let mut run = if run.status == RunStatus::Running {
        match quiet(shared) {
            Some(_quiet) => settle_locked(shared, &mut store, run)?.ok_or_else(missing_run)?,
            None => run,
        }
    } else {
        run
    };
    heal(shared, &store, &run)?;
    let mut seen = signature(shared, &store, run_id);
    let mut current = look(shared, &store, run_id, &run, after)?;
    let deadline = Instant::now() + Duration::from_secs(wait);
    let mut slot: Option<WaitSlot<'_>> = None;
    let mut next_owner_check = Instant::now() + shared.config.owner_check;
    loop {
        let answer_now =
            wait == 0 || !current.events.is_empty() || current.finished || current.ended;
        if answer_now {
            return Ok(current.answer(run_id));
        }
        if slot.is_none() {
            slot = shared.waits.take(
                run_id,
                shared.config.max_waits_per_run,
                shared.config.max_waits_in_all,
            );
            if slot.is_none() {
                return Ok(current.answer(run_id));
            }
        }
        std::thread::sleep(shared.config.wait_tick);
        if shared.stopping.load(Ordering::SeqCst)
            || Instant::now() >= deadline
            || client_gone(stream)
        {
            return Ok(current.answer(run_id));
        }
        let mut changed = false;
        if Instant::now() >= next_owner_check {
            next_owner_check = Instant::now() + shared.config.owner_check;
            check_owner(shared, &mut store, run_id);
            changed = true;
        }
        let now = signature(shared, &store, run_id);
        if now != seen {
            seen = now;
            changed = true;
        }
        if changed {
            run = read_run(&store, run_id)
                .map_err(io_error)?
                .ok_or_else(missing_run)?;
            current = look(shared, &store, run_id, &run, after)?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(text: &[&str]) -> Vec<String> {
        text.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_wait_slots_give_two_for_a_run_and_four_in_all() {
        let waits = Waits::default();
        let first = waits.take("a", 2, 4).expect("the first");
        let second = waits.take("a", 2, 4).expect("the second");
        assert!(waits.take("a", 2, 4).is_none(), "a third for the run");
        let b1 = waits.take("b", 2, 4).expect("one for another run");
        let b2 = waits.take("b", 2, 4).expect("two for another run");
        assert_eq!(waits.waiting(), 4);
        assert!(waits.take("c", 2, 4).is_none(), "a fifth in all");
        assert!(waits.take("b", 2, 4).is_none());
        // A dropped slot gives its place back, to the run and to the total.
        drop(first);
        assert_eq!(waits.waiting(), 3);
        let again = waits.take("a", 2, 4).expect("the place came back");
        assert!(waits.take("a", 2, 4).is_none());
        drop((second, b1, b2, again));
        assert_eq!(waits.waiting(), 0);
        assert!(waits.counts.lock().unwrap().0.is_empty());
    }

    #[test]
    fn a_whole_number_has_digits_only_and_no_leading_zero_and_is_given_once() {
        assert_eq!(whole(&[], "after", u64::MAX).unwrap(), 0);
        assert_eq!(whole(&values(&["0"]), "after", u64::MAX).unwrap(), 0);
        assert_eq!(whole(&values(&["25"]), "wait", 25).unwrap(), 25);
        assert_eq!(
            whole(&values(&["9999999999999999"]), "after", u64::MAX).unwrap(),
            9_999_999_999_999_999
        );
        for bad in [
            "",
            "01",
            "-1",
            "+1",
            "1.5",
            "1e3",
            "a",
            " 1",
            "26",
            "99999999999999999",
        ] {
            let max = if bad == "26" { 25 } else { u64::MAX };
            assert!(whole(&values(&[bad]), "wait", max).is_err(), "{bad:?}");
        }
        assert!(whole(&values(&["1", "2"]), "after", u64::MAX).is_err());
        let error = whole(&values(&["x"]), "wait", 25).unwrap_err();
        assert_eq!(error.message, "`wait` is not valid.");
    }
}
