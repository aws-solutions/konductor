// SPDX-License-Identifier: Apache-2.0
//! The stop marker as the run store and the fake harness see it. A session is held open on a named pipe that nothing
//! writes to, so no test depends on how long anything takes.

#![cfg(unix)]

mod common;

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::TempDir;
use workflow_adapters::fake_harness::Entry;
use workflow_adapters::stop::{StopCheck, StopMarker, STOP_FILE};
use workflow_adapters::{FakeHarness, FileRunStore, Script, SimulatedClock};
use workflow_core::events::{ConsoleTap, ConsoleTaps};
use workflow_core::ports::{Clock, Harness, RunStore, Session, SessionEnd};

/// The date and time part of a run id, which a store gives a random ending.
const PREFIX: &str = "20261105-1200";
const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";

fn session(stage: &str, time_limit_ms: u64) -> Session<'_> {
    Session {
        stage,
        agent: "k-a",
        prompt: "p",
        time_limit_ms,
        typed_input: false,
    }
}

fn fifo(dir: &TempDir) -> PathBuf {
    let path = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&path)
        .status()
        .unwrap()
        .success());
    path
}

fn held_on(path: &Path) -> FakeHarness {
    let mut script = Script::default();
    script.stages.insert(
        "plan".to_string(),
        Entry {
            wait_for: Some(path.to_path_buf()),
            ..Entry::new(SUCCESS)
        },
    );
    FakeHarness::new(script, Rc::new(SimulatedClock::default()))
}

#[test]
fn the_store_sees_the_marker_of_its_own_run_folder_and_no_other() {
    let dir = TempDir::new("stop-store");
    let mut store = FileRunStore::open(dir.path()).unwrap();
    let first = store.reserve(PREFIX).unwrap();
    let second = store.reserve(PREFIX).unwrap();
    assert!(!store.stop_requested(&first));
    StopMarker::request(dir.path(), &first).unwrap();
    assert!(store.stop_requested(&first));
    assert!(!store.stop_requested(&second));
    assert!(!store.stop_requested("not-a-run-id"));
    assert!(!store.stop_requested("20261105-1200-zzzzz"));
}

#[test]
fn the_store_does_not_count_a_marker_that_is_a_folder_or_a_link() {
    let dir = TempDir::new("stop-store-kinds");
    let mut store = FileRunStore::open(dir.path()).unwrap();
    let run_id = store.reserve(PREFIX).unwrap();
    let run_dir = dir.path().join(".konductor/runs").join(&run_id);
    std::fs::create_dir(run_dir.join(STOP_FILE)).unwrap();
    assert!(!store.stop_requested(&run_id));
    std::fs::remove_dir(run_dir.join(STOP_FILE)).unwrap();
    let target = dir.path().join("target");
    std::fs::write(&target, b"").unwrap();
    std::os::unix::fs::symlink(&target, run_dir.join(STOP_FILE)).unwrap();
    assert!(!store.stop_requested(&run_id));
}

#[test]
fn a_session_does_not_start_when_a_stop_was_requested() {
    let mut script = Script::default();
    script
        .stages
        .insert("plan".to_string(), Entry::new(SUCCESS));
    let clock = Rc::new(SimulatedClock::default());
    // The entry has no `console` key, so a session that ran would print two lines of its own to this tap.
    let lines: Arc<Mutex<Vec<String>>> = Arc::default();
    let taps = {
        let lines = Arc::clone(&lines);
        ConsoleTaps::new(Arc::new(move |stage: &str| {
            let (stage, lines) = (stage.to_string(), Arc::clone(&lines));
            ConsoleTap::new(Arc::new(move |line: &str| {
                lines.lock().unwrap().push(format!("{stage}: {line}"));
            }))
        }))
    };
    let mut harness = FakeHarness::new(script, Rc::clone(&clock))
        .with_console(Some(taps))
        .with_stop_check(StopCheck::new(|| true));
    let before = clock.now_ms();
    let outcome = harness.run_session(&session("plan", 60_000));
    assert_eq!(outcome.end, SessionEnd::Stopped);
    assert_eq!(outcome.final_message, "");
    // Nothing of the session ran, so its time did not pass and it printed no line.
    assert_eq!(clock.now_ms(), before);
    assert_eq!(*lines.lock().unwrap(), Vec::<String>::new());
}

#[test]
fn a_session_with_no_stop_request_runs_as_it_did() {
    let mut script = Script::default();
    script
        .stages
        .insert("plan".to_string(), Entry::new(SUCCESS));
    let mut harness = FakeHarness::new(script, Rc::new(SimulatedClock::default()))
        .with_stop_check(StopCheck::new(|| false));
    let outcome = harness.run_session(&session("plan", 60_000));
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(outcome.final_message, SUCCESS);
}

#[test]
fn a_session_held_on_a_pipe_is_stopped_when_the_request_comes() {
    let dir = TempDir::new("stop-fake-held");
    let hold = fifo(&dir);
    let looks = Arc::new(AtomicUsize::new(0));
    let check = {
        let looks = Arc::clone(&looks);
        // The first look, before the session, says no. A later one says yes.
        StopCheck::new(move || looks.fetch_add(1, Ordering::SeqCst) >= 3)
    };
    let mut harness = held_on(&hold)
        .with_stop_check(check)
        .with_stop_poll(Duration::from_millis(5));
    let outcome = harness.run_session(&session("plan", 60_000));
    assert_eq!(outcome.end, SessionEnd::Stopped);
    assert!(looks.load(Ordering::SeqCst) >= 4);
    // The wait left its one reader on the pipe, which a later write finds: the open of the write end is bounded by a
    // deadline, and the write is made without a wait, so a pipe with no reader, or a write that blocks, fails the test.
    // A short pause first, so that a harness that wrote to the pipe to free its reader has let it go. The pause can
    // only hide a bug, never fail a correct run.
    std::thread::sleep(Duration::from_millis(200));
    let mut writer = common::leaderless::open_fifo_writer(&hold, Duration::from_secs(10));
    writer.write_all(b"go\n").expect("the write returns");
}

#[test]
fn a_session_held_on_a_pipe_still_ends_when_the_pipe_is_written_and_no_stop_came() {
    let dir = TempDir::new("stop-fake-released");
    let hold = fifo(&dir);
    let looks = Arc::new(AtomicUsize::new(0));
    let check = {
        let looks = Arc::clone(&looks);
        StopCheck::new(move || {
            looks.fetch_add(1, Ordering::SeqCst);
            false
        })
    };
    let mut harness = held_on(&hold)
        .with_stop_check(check)
        .with_stop_poll(Duration::from_millis(5));
    let writer = {
        let (looks, hold) = (Arc::clone(&looks), hold.clone());
        std::thread::spawn(move || {
            // Let several looks pass, then release the session.
            for _ in 0..500 {
                if looks.load(Ordering::SeqCst) >= 4 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            let _ = std::fs::write(hold, b"go\n");
        })
    };
    let outcome = harness.run_session(&session("plan", 60_000));
    writer.join().unwrap();
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(outcome.final_message, SUCCESS);
}

#[test]
fn a_held_session_with_a_stop_check_and_no_request_still_ends_at_its_time_limit() {
    let dir = TempDir::new("stop-fake-limit");
    let hold = fifo(&dir);
    let mut harness = held_on(&hold)
        .with_stop_check(StopCheck::new(|| false))
        .with_stop_poll(Duration::from_millis(5));
    let outcome = harness.run_session(&session("plan", 50));
    assert_eq!(outcome.end, SessionEnd::TimedOut);
}
