// SPDX-License-Identifier: Apache-2.0
//! Console lines: the tap a session gives its lines to, the fake harness that prints them, and the hub that keeps them.

mod common;

use std::collections::BTreeMap;
use std::ffi::CString;
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::TempDir;
use workflow_adapters::fake_harness::Entry;
use workflow_adapters::run_events::{ConsoleSnapshot, RunEvents};
use workflow_adapters::{
    EventSink, FakeHarness, FileRunStore, Script, SimulatedClock, SystemLauncher,
};
use workflow_core::events::{ConsoleTap, ConsoleTaps, Event, EventBody};
use workflow_core::ports::{
    Clock, Harness, Launch, Owner, ProcessLauncher, RunStore, Session, SessionEnd,
};
use workflow_core::result::Reason;
use workflow_core::run::{Run, RunStatus, StageState, StageStatus};
use workflow_core::time::parse_timestamp;

fn make_fifo(path: &Path) {
    let c_path = CString::new(path.as_os_str().as_bytes()).unwrap();
    // SAFETY: `c_path` is a valid NUL-terminated string that outlives the call.
    assert_eq!(unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) }, 0);
}

type Lines = Arc<Mutex<Vec<String>>>;

/// A tap that keeps the lines it is given.
fn recording_tap() -> (ConsoleTap, Lines) {
    let lines: Lines = Arc::default();
    let sink = Arc::clone(&lines);
    let tap = ConsoleTap::new(Arc::new(move |line: &str| {
        sink.lock().unwrap().push(line.to_string());
    }));
    (tap, lines)
}

/// Taps that keep `stage: line` for every session of every stage.
fn recording_taps() -> (ConsoleTaps, Lines) {
    let lines: Lines = Arc::default();
    let sink = Arc::clone(&lines);
    let taps = ConsoleTaps::new(Arc::new(move |stage: &str| {
        let (stage, sink) = (stage.to_string(), Arc::clone(&sink));
        ConsoleTap::new(Arc::new(move |line: &str| {
            sink.lock().unwrap().push(format!("{stage}: {line}"));
        }))
    }));
    (taps, lines)
}

fn session(stage: &str) -> Session<'_> {
    Session {
        stage,
        agent: "agent",
        prompt: "prompt",
        time_limit_ms: 60_000,
        typed_input: false,
    }
}

// --- the fake harness ----------------------------------------------------------------------------------------------

#[test]
fn a_stage_with_no_console_key_prints_the_two_lines_of_the_stub_after_its_wait() {
    let dir = TempDir::new("console-fake-wait");
    let fifo = dir.path().join("hold");
    make_fifo(&fifo);
    let (taps, lines) = recording_taps();
    let mut script = Script::default();
    script.stages.insert(
        "plan".to_string(),
        Entry {
            wait_for: Some(fifo.clone()),
            ..Entry::new("done")
        },
    );
    let session_thread = std::thread::spawn(move || {
        let mut harness =
            FakeHarness::new(script, Rc::new(SimulatedClock::default())).with_console(Some(taps));
        harness.run_session(&session("plan"))
    });
    // Opening the pipe for writing returns once the harness has it open for reading, which it does after the point
    // where a harness that printed first would already have printed.
    let writer = fs::OpenOptions::new().write(true).open(&fifo).unwrap();
    assert_eq!(*lines.lock().unwrap(), Vec::<String>::new());
    drop(writer);
    let outcome = session_thread.join().unwrap();
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(
        *lines.lock().unwrap(),
        [
            "plan: Working on the plan stage.",
            "plan: Writing the result of the plan stage."
        ]
    );
}

#[test]
fn an_empty_console_prints_nothing_and_given_lines_print_in_order() {
    let (taps, lines) = recording_taps();
    let mut script = Script::default();
    script.stages.insert(
        "quiet".to_string(),
        Entry {
            console: Some(Vec::new()),
            ..Entry::new("done")
        },
    );
    script.stages.insert(
        "loud".to_string(),
        Entry {
            console: Some(vec![
                "one".to_string(),
                "two".to_string(),
                "three".to_string(),
            ]),
            ..Entry::new("done")
        },
    );
    let mut harness =
        FakeHarness::new(script, Rc::new(SimulatedClock::default())).with_console(Some(taps));
    harness.run_session(&session("quiet"));
    assert_eq!(*lines.lock().unwrap(), Vec::<String>::new());
    harness.run_session(&session("loud"));
    assert_eq!(
        *lines.lock().unwrap(),
        ["loud: one", "loud: two", "loud: three"]
    );
    // The same script from its text.
    let parsed = Script::parse(
        r#"{"stages":{"a":{"reply":"r","console":["x","y"]},"b":{"reply":"r","console":[]}}}"#,
    )
    .unwrap();
    assert_eq!(
        parsed.stages["a"].console.as_deref(),
        Some(&["x".to_string(), "y".to_string()][..])
    );
    assert_eq!(parsed.stages["b"].console, Some(Vec::new()));
}

#[test]
fn a_fake_session_closes_its_tap_when_it_ends() {
    let made: Arc<Mutex<Vec<(String, ConsoleTap)>>> = Arc::default();
    let sink = Arc::clone(&made);
    let taps = ConsoleTaps::new(Arc::new(move |stage: &str| {
        let tap = ConsoleTap::new(Arc::new(|_: &str| {}));
        sink.lock().unwrap().push((stage.to_string(), tap.clone()));
        tap
    }));
    let mut script = Script::default();
    script.stages.insert("plan".to_string(), Entry::new("done"));
    let mut harness =
        FakeHarness::new(script, Rc::new(SimulatedClock::default())).with_console(Some(taps));
    harness.run_session(&session("plan"));
    let made = made.lock().unwrap();
    assert_eq!(made.len(), 1);
    assert_eq!(made[0].0, "plan");
    assert!(made[0].1.is_closed());
}

#[test]
fn a_script_whose_console_is_not_a_list_of_strings_is_refused() {
    for console in [r#""text""#, "3", r#"{"a":"b"}"#, r#"["a", 1]"#, "[[]]"] {
        let text = format!(r#"{{"stages":{{"plan":{{"reply":"r","console":{console}}}}}}}"#);
        let error = Script::parse(&text).unwrap_err();
        assert!(error.contains("console"), "{console}: {error}");
    }
}

// --- the launcher and its tap --------------------------------------------------------------------------------------

fn launch_of<'a>(program: &'a str, args: &'a [String]) -> Launch<'a> {
    Launch {
        program,
        args,
        cwd: "/tmp",
        time_limit_ms: 60_000,
        keep_output_bytes: 1024,
        keep_head_bytes: 0,
        merge_errors: false,
        input: None,
    }
}

/// Runs `script` with `sh -c` under a tap and gives what the launcher says. The launcher waits at most 300 ms for
/// the streams of a program that has ended.
fn run_script(script: &str, args: &[&str], tap: &ConsoleTap) -> workflow_core::ports::Launched {
    let mut all = vec!["-c".to_string(), script.to_string(), "sh".to_string()];
    all.extend(args.iter().map(|a| a.to_string()));
    SystemLauncher::with_grace_ms(300).launch_tapped(&launch_of("sh", &all), tap, &mut |_| Ok(()))
}

#[test]
fn a_session_line_reaches_the_tap_while_the_program_still_runs() {
    let dir = TempDir::new("console-live");
    let fifo = dir.path().join("hold");
    make_fifo(&fifo);
    let (sender, receiver) = mpsc::channel::<String>();
    let sender = Mutex::new(sender);
    let tap = ConsoleTap::new(Arc::new(move |line: &str| {
        let _ = sender.lock().unwrap().send(line.to_string());
    }));
    let path = fifo.to_string_lossy().into_owned();
    let program = std::thread::spawn(move || {
        run_script(
            r#"echo first; read x < "$1"; echo second"#,
            &[path.as_str()],
            &tap,
        )
    });
    // The program is blocked on the pipe after its first line, so that line can only have come while it ran.
    assert_eq!(
        receiver.recv_timeout(Duration::from_secs(30)).unwrap(),
        "first"
    );
    assert!(!program.is_finished());
    drop(fs::OpenOptions::new().write(true).open(&fifo).unwrap());
    let launched = program.join().unwrap();
    assert_eq!(
        receiver.recv_timeout(Duration::from_secs(30)).unwrap(),
        "second"
    );
    assert_eq!(launched.end, workflow_core::ports::LaunchEnd::Exited(0));
}

#[test]
fn a_partial_last_line_is_given_at_the_end() {
    let (tap, lines) = recording_tap();
    run_script(r"printf 'a\r\nb\n\nc'", &[], &tap);
    assert_eq!(*lines.lock().unwrap(), ["a", "b", "", "c"]);
}

#[test]
fn a_line_of_ten_mebibytes_with_no_newline_is_one_cut_line_and_memory_stays_bounded() {
    let (tap, lines) = recording_tap();
    run_script(
        "head -c 10485760 /dev/zero | tr '\\000' x; printf '\\nnext\\n'",
        &[],
        &tap,
    );
    let lines = lines.lock().unwrap();
    assert_eq!(lines.len(), 2, "{}", lines.len());
    assert_eq!(lines[0].len(), 64 * 1024);
    assert_eq!(lines[1], "next");
}

#[test]
fn the_tap_is_closed_when_the_launch_returns() {
    let (tap, lines) = recording_tap();
    run_script("echo first", &[], &tap);
    // A line given by a reader that outlives the launch reaches the closed tap and stops there. What stops a reader
    // from running on is not tested, because nothing tells a test when such a reader has finished.
    assert!(tap.is_closed());
    tap.line("late");
    assert_eq!(*lines.lock().unwrap(), ["first"]);
}

#[test]
fn only_standard_output_is_given_to_the_tap() {
    let (tap, lines) = recording_tap();
    run_script("echo out; echo err >&2", &[], &tap);
    assert_eq!(*lines.lock().unwrap(), ["out"]);
}

/// A launcher that has only the required method.
struct Plain;

impl ProcessLauncher for Plain {
    fn launch(
        &mut self,
        _launch: &Launch,
        _started: &mut dyn FnMut(&workflow_core::ports::ProcessGroup) -> Result<(), String>,
    ) -> workflow_core::ports::Launched {
        workflow_core::ports::Launched {
            end: workflow_core::ports::LaunchEnd::Exited(0),
            output: "plain".to_string(),
            head: String::new(),
            errors: String::new(),
            output_cut: false,
            errors_cut: false,
        }
    }

    fn group_state(
        &mut self,
        _group: &workflow_core::ports::ProcessGroup,
    ) -> workflow_core::ports::GroupState {
        workflow_core::ports::GroupState::Gone
    }

    fn end_group(&mut self, _group: &workflow_core::ports::ProcessGroup) -> Result<(), String> {
        Ok(())
    }
}

#[test]
fn a_launcher_that_cannot_tap_gives_no_line_and_still_closes_the_tap() {
    let (tap, lines) = recording_tap();
    let args = Vec::new();
    let launched = Plain.launch_tapped(&launch_of("p", &args), &tap, &mut |_| Ok(()));
    assert_eq!(launched.output, "plain");
    assert!(tap.is_closed());
    assert_eq!(*lines.lock().unwrap(), Vec::<String>::new());
}

// --- the hub -------------------------------------------------------------------------------------------------------

#[derive(Debug, Default)]
struct ManualClock(AtomicU64);

impl ManualClock {
    fn set(&self, ms: u64) {
        self.0.store(ms, Ordering::SeqCst);
    }
}

impl Clock for ManualClock {
    fn now_ms(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }

    fn pause(&self, _ms: u64) {
        unreachable!("no gate waits in this test");
    }
}

const RUN: &str = "20261105-1200-aaaaa";

fn stage_names() -> Vec<String> {
    vec!["plan".to_string(), "implement".to_string()]
}

fn new_hub() -> (Arc<RunEvents>, Arc<ManualClock>) {
    let clock = Arc::new(ManualClock::default());
    clock.set(1_000_000);
    (RunEvents::new(clock.clone()), clock)
}

/// What the store does for a stored event: asks for a number, and says it is in the file.
fn store_event(hub: &RunEvents, run: &str, file_last: u64, running: Option<usize>) -> u64 {
    let seq = hub.reserve(run, file_last);
    hub.published(run, seq, running);
    seq
}

fn seqs(snapshot: &ConsoleSnapshot) -> Vec<u64> {
    snapshot.lines.iter().map(|e| e.seq).collect()
}

fn texts(snapshot: &ConsoleSnapshot) -> Vec<String> {
    snapshot
        .lines
        .iter()
        .map(|e| match &e.body {
            EventBody::Console { text, .. } => text.clone(),
            other => panic!("{other:?}"),
        })
        .collect()
}

#[test]
fn console_lines_take_their_numbers_from_the_counter_of_the_stored_events() {
    let (hub, _) = new_hub();
    let taps = hub.taps(RUN, stage_names());
    assert_eq!(store_event(&hub, RUN, 0, Some(0)), 1);
    let tap = taps.tap("plan");
    tap.line("one");
    tap.line("two");
    let snapshot = hub.snapshot(RUN);
    assert_eq!(seqs(&snapshot), [2, 3]);
    assert_eq!(snapshot.high_water, 3);
    // The next stored event numbers above the lines, though the file still ends at 1.
    assert_eq!(store_event(&hub, RUN, 1, Some(0)), 4);
    tap.line("three");
    assert_eq!(seqs(&hub.snapshot(RUN)), [2, 3, 5]);
}

#[test]
fn the_hub_keeps_a_cleaned_line_and_drops_a_blank_one_without_a_gap_in_n() {
    let (hub, _) = new_hub();
    let taps = hub.taps(RUN, stage_names());
    store_event(&hub, RUN, 0, Some(0));
    let tap = taps.tap("plan");
    tap.line("key ghp_abcdefghijklmnopqrstuvwxyz0123456789 end");
    tap.line(&"word ".repeat(1800));
    tap.line("   ");
    tap.line("\u{1b}[0m");
    tap.line("last");
    let lines = hub.snapshot(RUN).lines;
    let bodies: Vec<(u64, String)> = lines
        .iter()
        .map(|event| match &event.body {
            EventBody::Console { n, text, .. } => (*n, text.clone()),
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(bodies.len(), 3);
    assert_eq!(bodies[0], (1, "key (not shown) end".to_string()));
    assert_eq!((bodies[1].0, bodies[1].1.len()), (2, 8192));
    assert_eq!(bodies[2], (3, "last".to_string()));
    // The numbers are the lines' own, with none spent on a blank line.
    assert_eq!(seqs(&hub.snapshot(RUN)), [2, 3, 4]);
}

#[test]
fn a_number_taken_for_a_stored_event_is_not_given_to_a_line_before_it_is_in_the_file() {
    let (hub, _) = new_hub();
    let taps = hub.taps(RUN, stage_names());
    store_event(&hub, RUN, 0, Some(0));
    // The store has chosen number 2 and has not yet told the hub that the line is written.
    let reserved = hub.reserve(RUN, 1);
    taps.tap("plan").line("while it is written");
    hub.published(RUN, reserved, Some(0));
    assert_eq!(reserved, 2);
    assert_eq!(seqs(&hub.snapshot(RUN)), [3]);
}

#[test]
fn the_ring_keeps_the_last_thousand_lines_and_skips_their_numbers() {
    let (hub, _) = new_hub();
    let taps = hub.taps(RUN, stage_names());
    store_event(&hub, RUN, 0, Some(0));
    let tap = taps.tap("plan");
    for n in 0..1200 {
        tap.line(&format!("line {n}"));
    }
    let snapshot = hub.snapshot(RUN);
    assert_eq!(snapshot.lines.len(), 1000);
    // Number 1 is the stored event and 2 to 1201 are the lines, of which the first 200 are gone.
    assert_eq!(seqs(&snapshot).first(), Some(&202));
    assert_eq!(seqs(&snapshot).last(), Some(&1201));
    assert_eq!(snapshot.high_water, 1201);
    assert_eq!(
        texts(&snapshot).first().map(String::as_str),
        Some("line 200")
    );
    // `n` goes on counting what was kept, not what is still there.
    let first = &snapshot.lines[0];
    assert!(
        matches!(&first.body, EventBody::Console { n: 201, .. }),
        "{first:?}"
    );
}

#[test]
fn lines_are_kept_at_59_seconds_and_gone_at_60_after_run_finished() {
    let (hub, clock) = new_hub();
    let taps = hub.taps(RUN, stage_names());
    store_event(&hub, RUN, 0, Some(0));
    taps.tap("plan").line("last words");
    // The state says the run ended in the far future, as a simulated clock can. That does not matter to the hub.
    clock.set(2_000_000);
    store_event(&hub, RUN, 2, None);
    hub.finished(RUN, 4_000_000_000_000);
    clock.set(2_000_000 + 60_000 - 1);
    assert_eq!(texts(&hub.snapshot(RUN)), ["last words"]);
    clock.set(2_000_000 + 60_000);
    let gone = hub.snapshot(RUN);
    assert_eq!(gone.lines, Vec::<Event>::new());
    // The number stays, so a follower can tell that its lines are gone and not that it is ahead of the run.
    assert_eq!(gone.high_water, 3);
}

#[test]
fn a_line_gets_the_stage_that_runs_and_n_counts_from_one_in_each_stage() {
    let (hub, _) = new_hub();
    let taps = hub.taps(RUN, stage_names());
    store_event(&hub, RUN, 0, Some(0));
    let plan = taps.tap("plan");
    plan.line("a");
    plan.line("b");
    store_event(&hub, RUN, 3, None);
    store_event(&hub, RUN, 4, Some(1));
    let implement = taps.tap("implement");
    implement.line("c");
    let bodies: Vec<EventBody> = hub
        .snapshot(RUN)
        .lines
        .into_iter()
        .map(|e| e.body)
        .collect();
    let line = |stage: &str, n: u64, text: &str| EventBody::Console {
        stage: stage.to_string(),
        n,
        text: text.to_string(),
    };
    assert_eq!(
        bodies,
        [
            line("plan", 1, "a"),
            line("plan", 2, "b"),
            line("implement", 1, "c")
        ]
    );
}

#[test]
fn a_line_with_no_running_stage_is_dropped() {
    let (hub, _) = new_hub();
    let taps = hub.taps(RUN, stage_names());
    let plan = taps.tap("plan");
    // The run is not known yet.
    plan.line("too early");
    store_event(&hub, RUN, 0, Some(0));
    store_event(&hub, RUN, 1, None);
    // The stage has passed and the next has not begun.
    plan.line("between stages");
    store_event(&hub, RUN, 2, Some(1));
    store_event(&hub, RUN, 3, None);
    hub.finished(RUN, 0);
    taps.tap("implement").line("after the end");
    assert_eq!(hub.snapshot(RUN).lines, Vec::<Event>::new());
}

#[test]
fn a_line_from_a_closed_tap_or_another_stage_is_dropped() {
    let (hub, _) = new_hub();
    let taps = hub.taps(RUN, stage_names());
    store_event(&hub, RUN, 0, Some(0));
    taps.tap("implement").line("another stage");
    taps.tap("no such stage").line("not a stage of the run");
    let closed = taps.tap("plan");
    closed.close();
    closed.line("a process that outlived its session");
    assert_eq!(hub.snapshot(RUN).lines, Vec::<Event>::new());
    taps.tap("plan").line("kept");
    assert_eq!(texts(&hub.snapshot(RUN)), ["kept"]);
}

#[test]
fn at_most_four_runs_are_kept_and_the_active_one_is_never_dropped() {
    let (hub, clock) = new_hub();
    let run_id = |n: u32| format!("20261105-1200-run{n:02}");
    // Run 0 is active from the start. Runs 1 to 4 begin, print and end one after another.
    for n in 0..5 {
        clock.set(1_000_000 + u64::from(n) * 1000);
        let id = run_id(n);
        let taps = hub.taps(&id, stage_names());
        store_event(&hub, &id, 0, Some(0));
        taps.tap("plan").line("hello");
        if n > 0 {
            store_event(&hub, &id, 2, None);
            hub.finished(&id, 0);
        }
    }
    let kept: Vec<u32> = (0..5)
        .filter(|n| !hub.snapshot(&run_id(*n)).lines.is_empty())
        .collect();
    // The oldest finished run, run 1, lost its lines. The active run 0 did not.
    assert_eq!(kept, [0, 2, 3, 4]);
    assert_eq!(hub.snapshot(&run_id(1)).high_water, 3);
}

// --- the file ------------------------------------------------------------------------------------------------------

fn run_of(run_id: &str, stages: &[(&str, StageStatus)], status: RunStatus) -> Run {
    Run {
        run_id: run_id.to_string(),
        workflow: "hello-plan".to_string(),
        harness: "fake".to_string(),
        goal: "g".to_string(),
        status,
        started_at: parse_timestamp("2026-11-05T12:00:00Z").unwrap(),
        finished_at: (status != RunStatus::Running)
            .then(|| parse_timestamp("2026-11-05T12:00:49Z").unwrap()),
        exit_code: match status {
            RunStatus::Running | RunStatus::Waiting => None,
            RunStatus::Passed => Some(0),
            RunStatus::Halted => Some(1),
        },
        stages: stages
            .iter()
            .map(|(name, status)| StageState {
                name: name.to_string(),
                status: *status,
                reported_outputs: Vec::new(),
                detail: None,
                iteration: 1,
                passes: Vec::new(),
                wait_ends_at: None,
            })
            .collect(),
        checks: BTreeMap::new(),
        owner: Owner {
            pid: 1,
            started: "s".to_string(),
        },
        session_group: None,
        scope: None,
        workflow_hash: None,
        output_hashes: Default::default(),
        resumed_from: None,
    }
}

struct Stored {
    project: TempDir,
    run_id: String,
}

impl Stored {
    fn new(label: &str) -> Stored {
        let project = TempDir::new(label);
        let run_id = FileRunStore::open(project.path())
            .unwrap()
            .reserve("20261105-1200")
            .unwrap();
        Stored { project, run_id }
    }

    fn store(&self, hub: &Arc<RunEvents>) -> FileRunStore {
        FileRunStore::existing(self.project.path())
            .unwrap()
            .unwrap()
            .with_sink(hub.clone())
    }

    fn log(&self) -> PathBuf {
        self.project
            .path()
            .join(".konductor/runs")
            .join(&self.run_id)
            .join("events.jsonl")
    }

    fn lines(&self) -> Vec<String> {
        fs::read_to_string(self.log())
            .unwrap()
            .lines()
            .map(str::to_string)
            .collect()
    }
}

#[test]
fn a_halt_event_after_the_hub_gave_out_lines_numbers_above_them() {
    use StageStatus::{Blocked, Pending, Running};
    let (hub, _) = new_hub();
    let stored = Stored::new("console-halt");
    let taps = hub.taps(&stored.run_id, stage_names());
    let mut store = stored.store(&hub);
    let state =
        |stages: &[(&str, StageStatus)], status| run_of(&stored.run_id, stages, status).to_text();
    store
        .write_state(
            &stored.run_id,
            &state(
                &[("plan", Running), ("implement", Pending)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    let tap = taps.tap("plan");
    tap.line("one");
    tap.line("two");
    // A store with no memory of the hub, such as another instance that ends the run, still numbers from the hub.
    let mut halting = stored.store(&hub);
    halting
        .write_state(
            &stored.run_id,
            &state(
                &[
                    ("plan", Blocked(Reason::SessionFailed)),
                    ("implement", Pending),
                ],
                RunStatus::Halted,
            ),
        )
        .unwrap();
    let numbers: Vec<u64> = store
        .read_events(&stored.run_id)
        .unwrap()
        .iter()
        .map(|e| e.seq)
        .collect();
    assert_eq!(numbers, [1, 4, 5]);
}

/// Nothing in the hub can write a file, and the stored events are made from the state alone, so this pins that the file
/// holds the stored events and their numbers when lines have been given out between them. That a console event is
/// refused when a log is read is pinned by the core test of the stored line.
#[test]
fn console_lines_never_reach_the_file() {
    use StageStatus::{Passed, Pending, Running};
    let (hub, _) = new_hub();
    let stored = Stored::new("console-file");
    let taps = hub.taps(&stored.run_id, stage_names());
    let mut store = stored.store(&hub);
    let state =
        |stages: &[(&str, StageStatus)], status| run_of(&stored.run_id, stages, status).to_text();
    store
        .write_state(
            &stored.run_id,
            &state(
                &[("plan", Running), ("implement", Pending)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    let tap = taps.tap("plan");
    tap.line("a secret-looking line that is only for the screen");
    tap.line("another");
    store
        .write_state(
            &stored.run_id,
            &state(
                &[("plan", Passed), ("implement", Running)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    let kept = hub.snapshot(&stored.run_id);
    assert_eq!(texts(&kept).len(), 2);
    let file = fs::read_to_string(stored.log()).unwrap();
    assert!(!file.contains("console"), "{file}");
    assert!(!file.contains("screen"), "{file}");
    // Only stored events are in the file, and their numbers skip the lines.
    assert_eq!(stored.lines().len(), 3);
    let numbers: Vec<u64> = store
        .read_events(&stored.run_id)
        .unwrap()
        .iter()
        .map(|e| e.seq)
        .collect();
    assert_eq!(numbers, [1, 4, 5]);
}
