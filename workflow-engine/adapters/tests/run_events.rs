// SPDX-License-Identifier: Apache-2.0
//! The events log of a run folder: what a state write appends, how a cut log is healed, how events are numbered.

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex, MutexGuard};

use common::TempDir;
use workflow_adapters::process::current_owner;
use workflow_adapters::run_events::test_hooks::append_lock_is_held;
use workflow_adapters::run_events::{EVENTS_FILE, MAX_EVENTS_FILE_BYTES};
use workflow_adapters::{
    EventSink, FileRunLock, FileRunStore, SimulatedClock, SystemClock, SystemLauncher,
};
use workflow_core::check_text;
use workflow_core::events::{from_line, to_line, Event, EventBody};
use workflow_core::ports::{Clock, Owner, RunLock, RunStore};
use workflow_core::result::Reason;
use workflow_core::run::{whole_second, Run, RunStatus, StageState, StageStatus};
use workflow_core::runner::{prepare, start};
use workflow_core::time::parse_timestamp;

/// Tests that take the workspace lock or start a process run one at a time. A child process holds a copy of every open
/// file of this test binary from its fork to its exec, and so for that moment any lock another test thread has just
/// given back still looks held. The tests here take it too, so each one runs alone.
fn one_at_a_time() -> MutexGuard<'static, ()> {
    static SERIAL: Mutex<()> = Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

const FINISHED_AT: &str = "2026-11-05T12:00:49Z";

fn run_of(run_id: &str, stages: &[(&str, StageStatus)], status: RunStatus) -> Run {
    let finished = !status.is_live();
    Run {
        run_id: run_id.to_string(),
        workflow: "hello-plan".to_string(),
        harness: "fake".to_string(),
        goal: "g".to_string(),
        status,
        started_at: parse_timestamp("2026-11-05T12:00:00Z").unwrap(),
        finished_at: finished.then(|| parse_timestamp(FINISHED_AT).unwrap()),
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

struct Fixture {
    project: TempDir,
    run_id: String,
}

impl Fixture {
    fn new(label: &str) -> Fixture {
        let project = TempDir::new(label);
        let mut store = FileRunStore::open(project.path()).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        Fixture { project, run_id }
    }

    fn store(&self) -> FileRunStore {
        FileRunStore::existing(self.project.path())
            .unwrap()
            .unwrap()
    }

    fn dir(&self) -> PathBuf {
        self.project
            .path()
            .join(".konductor/runs")
            .join(&self.run_id)
    }

    fn log_path(&self) -> PathBuf {
        self.dir().join(EVENTS_FILE)
    }

    fn state(&self, stages: &[(&str, StageStatus)], status: RunStatus) -> String {
        run_of(&self.run_id, stages, status).to_text()
    }

    fn lines(&self) -> Vec<String> {
        fs::read_to_string(self.log_path())
            .unwrap()
            .lines()
            .map(str::to_string)
            .collect()
    }

    fn events(&self) -> Vec<Event> {
        self.store().read_events(&self.run_id).unwrap()
    }
}

fn stage(name: &str, status: StageStatus) -> EventBody {
    EventBody::StageState {
        stage: name.to_string(),
        status,
        iteration: None,
        wait_ends_at: None,
    }
}

fn bodies(events: &[Event]) -> Vec<EventBody> {
    events.iter().map(|e| e.body.clone()).collect()
}

fn seqs(events: &[Event]) -> Vec<u64> {
    events.iter().map(|e| e.seq).collect()
}

use StageStatus::{Blocked, Passed, Pending, Running};

#[test]
fn a_state_write_appends_one_line_for_each_transition() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-lines");
    let mut store = f.store();
    let before = SystemClock.now_ms();
    // A state with no stage change yet has no event, and the file is not made.
    store
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Pending), ("implement", Pending)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    assert!(!f.log_path().exists());

    store
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Running), ("implement", Pending)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    assert_eq!(f.lines().len(), 1);

    // Two stage changes in one write are two lines.
    store
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Running)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    assert_eq!(f.lines().len(), 3);
    // The same state again adds nothing.
    store
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Running)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    assert_eq!(f.lines().len(), 3);

    let blocked = Blocked(Reason::ResultMissing);
    store
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", blocked)],
                RunStatus::Halted,
            ),
        )
        .unwrap();
    let events = f.events();
    assert_eq!(seqs(&events), [1, 2, 3, 4, 5]);
    assert_eq!(
        bodies(&events),
        [
            stage("plan", Running),
            stage("plan", Passed),
            stage("implement", Running),
            stage("implement", blocked),
            EventBody::RunFinished {
                status: RunStatus::Halted,
                exit_code: 1
            },
        ]
    );
    // A stage event has the time of the write in whole seconds. The end of the run has the time of the state.
    let after = SystemClock.now_ms();
    for event in &events[..4] {
        assert!(
            (whole_second(before)..=after).contains(&event.at_ms) && event.at_ms % 1000 == 0,
            "{} not in {before}..={after}",
            event.at_ms
        );
    }
    assert_eq!(events[4].at_ms, parse_timestamp(FINISHED_AT).unwrap());
    for (line, event) in f.lines().iter().zip(&events) {
        assert_eq!(&to_line(event), line);
    }
}

#[cfg(unix)]
#[test]
fn the_events_file_has_mode_0600() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = Fixture::new("events-mode");
    f.store()
        .write_state(
            &f.run_id,
            &f.state(&[("plan", Running)], RunStatus::Running),
        )
        .unwrap();
    let mode = fs::metadata(f.log_path()).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "{mode:o}");
}

#[cfg(unix)]
#[test]
fn a_link_or_a_pipe_in_place_of_the_events_file_is_refused_and_the_run_goes_on() {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::symlink;
    let _serial = one_at_a_time();

    // A link is not followed: what it points at stays as it was.
    let f = Fixture::new("events-link");
    let target = f.dir().join("elsewhere.txt");
    fs::write(&target, "mine").unwrap();
    symlink(&target, f.log_path()).unwrap();
    let text = f.state(&[("plan", Running)], RunStatus::Running);
    f.store().write_state(&f.run_id, &text).unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "mine");
    assert!(fs::symlink_metadata(f.log_path()).unwrap().is_symlink());
    assert_eq!(f.store().read_state(&f.run_id).unwrap().unwrap(), text);
    assert!(f.store().read_events(&f.run_id).is_err());

    // A pipe is not opened for a wait that never ends.
    let f = Fixture::new("events-pipe");
    let path = CString::new(f.log_path().as_os_str().as_bytes()).unwrap();
    // SAFETY: `path` is a valid NUL-terminated string that outlives the call.
    assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
    let text = f.state(&[("plan", Running)], RunStatus::Running);
    // A store that waited on the pipe would never return, so the work runs on a thread that is given up on.
    let (mut store, run_id, written) = (f.store(), f.run_id.clone(), text.clone());
    let read_failed = within_ten_seconds(move || {
        store.write_state(&run_id, &written).unwrap();
        store.read_events(&run_id).is_err()
    });
    assert!(read_failed);
    assert_eq!(f.store().read_state(&f.run_id).unwrap().unwrap(), text);
}

/// Runs `work` on a thread and gives its answer, or fails the test if it has not returned in ten seconds.
fn within_ten_seconds<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = sender.send(work());
    });
    receiver
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("the store waited on the events file instead of refusing it")
}

/// A sink that records its calls, and whether the append lock of the run and the lock on the events file were held for
/// each.
#[derive(Debug, Default)]
struct Recorder {
    calls: Mutex<Vec<String>>,
    outside_the_lock: Mutex<Vec<String>>,
    /// The events file whose lock is checked, when there is one.
    file: Option<PathBuf>,
}

impl Recorder {
    fn watching(file: PathBuf) -> Recorder {
        Recorder {
            file: Some(file),
            ..Recorder::default()
        }
    }

    fn note(&self, run_id: &str, call: String) {
        // A second open file of the log cannot take a lock that the writer holds.
        let file_locked = self.file.as_ref().is_none_or(|path| {
            let other = fs::File::open(path).unwrap();
            matches!(other.try_lock(), Err(fs::TryLockError::WouldBlock))
        });
        if !append_lock_is_held(run_id) || !file_locked {
            self.outside_the_lock.lock().unwrap().push(call.clone());
        }
        self.calls.lock().unwrap().push(call);
    }
}

impl EventSink for Recorder {
    fn reserve(&self, run_id: &str, file_last: u64) -> u64 {
        self.note(run_id, format!("reserve after {file_last}"));
        file_last + 1
    }
    fn published(&self, run_id: &str, seq: u64, stage_running: Option<usize>) {
        self.note(run_id, format!("published {seq} running {stage_running:?}"));
    }
    fn finished(&self, run_id: &str, at_ms: u64) {
        self.note(run_id, format!("finished at {at_ms}"));
    }
}

#[test]
fn seq_goes_up_by_one_from_one_and_goes_on_with_a_new_store() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-seq");
    f.store()
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Pending)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    assert_eq!(seqs(&f.events()), [1, 2]);
    // A store made later over the same folder goes on from the file.
    f.store()
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Running)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    f.store()
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Passed)],
                RunStatus::Passed,
            ),
        )
        .unwrap();
    let raw: Vec<u64> = f
        .lines()
        .iter()
        .map(|line| from_line(line).unwrap().seq)
        .collect();
    assert_eq!(raw, [1, 2, 3, 4, 5]);
}

#[test]
fn the_append_lock_is_held_while_a_number_is_chosen_and_published() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-two");
    let recorder = Arc::new(Recorder::watching(f.log_path()));
    let mut runner = f.store().with_sink(recorder.clone());
    let mut reader = f.store().with_sink(recorder.clone());
    runner
        .write_state(
            &f.run_id,
            &f.state(&[("plan", Running)], RunStatus::Running),
        )
        .unwrap();
    // The reader's store did not see that write, and still numbers from the file.
    reader
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Running)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    runner
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Passed)],
                RunStatus::Passed,
            ),
        )
        .unwrap();
    assert_eq!(seqs(&f.events()), [1, 2, 3, 4, 5]);

    // Every call of every event came with the lock held, in the order reserve, published, finished.
    assert_eq!(
        *recorder.outside_the_lock.lock().unwrap(),
        Vec::<String>::new()
    );
    let finished_at = parse_timestamp(FINISHED_AT).unwrap();
    assert_eq!(
        *recorder.calls.lock().unwrap(),
        [
            "reserve after 0".to_string(),
            "published 1 running Some(0)".to_string(),
            "reserve after 1".to_string(),
            "published 2 running None".to_string(),
            "reserve after 2".to_string(),
            "published 3 running Some(1)".to_string(),
            "reserve after 3".to_string(),
            "published 4 running None".to_string(),
            "reserve after 4".to_string(),
            "published 5 running None".to_string(),
            format!("finished at {finished_at}"),
        ]
    );
}

#[test]
fn a_failed_append_tells_the_sink_nothing() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-failed-sink");
    fs::create_dir(f.log_path()).unwrap();
    let recorder = Arc::new(Recorder::default());
    let mut store = f.store().with_sink(recorder.clone());
    store
        .write_state(
            &f.run_id,
            &f.state(&[("plan", Running)], RunStatus::Running),
        )
        .unwrap();
    assert_eq!(*recorder.calls.lock().unwrap(), Vec::<String>::new());
}

#[test]
fn a_torn_last_line_is_skipped_and_the_next_event_starts_a_new_line() {
    use std::io::Write;
    let _serial = one_at_a_time();
    let f = Fixture::new("events-torn");
    let mut store = f.store();
    store
        .write_state(
            &f.run_id,
            &f.state(&[("plan", Running)], RunStatus::Running),
        )
        .unwrap();
    // A writer died in the middle of the next line.
    fs::OpenOptions::new()
        .append(true)
        .open(f.log_path())
        .unwrap()
        .write_all(br#"{"at":"2026-11-05T12:00:0"#)
        .unwrap();
    assert_eq!(seqs(&f.events()), [1]);

    store
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Pending)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    let events = f.events();
    assert_eq!(seqs(&events), [1, 2]);
    assert_eq!(events[1].body, stage("plan", Passed));
    // The cut piece is its own line, and the new event is whole.
    let lines = f.lines();
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[1], r#"{"at":"2026-11-05T12:00:0"#);
}

#[test]
fn a_line_with_a_seq_that_does_not_rise_is_skipped() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-rise");
    let line = |seq: u64, name: &str| {
        to_line(&Event {
            seq,
            at_ms: parse_timestamp("2026-11-05T12:00:05Z").unwrap(),
            body: stage(name, Running),
        })
    };
    let text: String = [
        line(1, "a"),
        line(2, "b"),
        line(2, "dup"),
        line(1, "back"),
        line(3, "c"),
    ]
    .iter()
    .map(|l| format!("{l}\n"))
    .collect();
    fs::write(f.log_path(), text).unwrap();
    let events = f.events();
    assert_eq!(seqs(&events), [1, 2, 3]);
    assert_eq!(
        bodies(&events),
        [
            stage("a", Running),
            stage("b", Running),
            stage("c", Running)
        ]
    );
}

#[test]
fn a_failed_append_does_not_fail_the_state_write_and_a_later_read_heals_it() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-heal");
    let mut store = f.store();
    // A folder where the log belongs makes every append fail.
    fs::create_dir(f.log_path()).unwrap();
    let text = f.state(
        &[("plan", Passed), ("implement", Running)],
        RunStatus::Running,
    );
    store.write_state(&f.run_id, &text).unwrap();
    assert_eq!(store.read_state(&f.run_id).unwrap().unwrap(), text);

    fs::remove_dir(f.log_path()).unwrap();
    store.reconcile_events(&f.run_id).unwrap();
    assert_eq!(
        bodies(&f.events()),
        [
            stage("plan", Running),
            stage("plan", Passed),
            stage("implement", Running)
        ]
    );
}

#[test]
fn the_state_is_written_before_its_events_so_a_failed_state_write_leaves_no_event() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-order");
    // A folder where the state belongs makes the state write fail.
    fs::create_dir(f.dir().join("state.json")).unwrap();
    let result = f.store().write_state(
        &f.run_id,
        &f.state(&[("plan", Running)], RunStatus::Running),
    );
    assert!(result.is_err());
    assert!(!f.log_path().exists());
}

#[test]
fn a_file_over_one_mebibyte_is_an_error_to_read_and_is_not_appended_to() {
    let _serial = one_at_a_time();
    let junk = |len: u64| {
        let mut bytes = vec![b'x'; usize::try_from(len).unwrap() - 1];
        bytes.push(b'\n');
        bytes
    };
    let text = |f: &Fixture| f.state(&[("plan", Running)], RunStatus::Running);

    // Over the cap: the reader refuses, and the writer does not touch it.
    let f = Fixture::new("events-big");
    fs::write(f.log_path(), junk(MAX_EVENTS_FILE_BYTES + 1)).unwrap();
    assert!(f.store().read_events(&f.run_id).is_err());
    f.store().write_state(&f.run_id, &text(&f)).unwrap();
    assert_eq!(
        fs::metadata(f.log_path()).unwrap().len(),
        MAX_EVENTS_FILE_BYTES + 1
    );

    // At the cap: the reader accepts, and the writer stops.
    let f = Fixture::new("events-full");
    fs::write(f.log_path(), junk(MAX_EVENTS_FILE_BYTES)).unwrap();
    assert_eq!(
        f.store().read_events(&f.run_id).unwrap(),
        Vec::<Event>::new()
    );
    f.store().write_state(&f.run_id, &text(&f)).unwrap();
    assert_eq!(
        fs::metadata(f.log_path()).unwrap().len(),
        MAX_EVENTS_FILE_BYTES
    );
}

fn hello_plan() -> workflow_core::runner::Prepared {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/hello-plan.yml");
    let text = fs::read_to_string(path).expect("read hello-plan.yml");
    let project = TempDir::new("events-unused");
    let source = workflow_adapters::FileSource::under(project.path());
    let workflow = check_text("hello-plan", &text, &source, None)
        .workflow
        .expect("valid");
    prepare(workflow, None, &BTreeMap::new()).expect("prepared")
}

/// The PID of a process that has ended and been reaped.
fn dead_pid() -> u32 {
    let mut child = std::process::Command::new("true")
        .spawn()
        .expect("spawn true");
    let pid = child.id();
    child.wait().expect("wait");
    pid
}

#[test]
fn the_start_of_a_run_ends_an_abandoned_run_with_blocked_and_run_finished_once() {
    let _serial = one_at_a_time();
    let project = TempDir::new("events-abandoned");
    let mut store = FileRunStore::open(project.path()).unwrap();
    let dead = Owner {
        pid: dead_pid(),
        started: "gone".to_string(),
    };
    let old_id = store.reserve("20261105-1200").unwrap();
    let mut old = run_of(
        &old_id,
        &[("plan", Running), ("implement", Pending)],
        RunStatus::Running,
    );
    old.owner = dead;
    store.write_state(&old_id, &old.to_text()).unwrap();
    assert_eq!(
        bodies(&store.read_events(&old_id).unwrap()),
        [stage("plan", Running)]
    );

    // The dead owner's lock was given back by the kernel, so the next run takes it and ends the old one.
    let mut lock = FileRunLock::new(project.path());
    let clock = Rc::new(SimulatedClock::default());
    start(
        &hello_plan(),
        "fake",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut SystemLauncher::new(),
    )
    .expect("start");
    lock.release();

    let ended = [
        stage("plan", Running),
        stage("plan", Blocked(Reason::SessionFailed)),
        EventBody::RunFinished {
            status: RunStatus::Halted,
            exit_code: 1,
        },
    ];
    let events = store.read_events(&old_id).unwrap();
    assert_eq!(seqs(&events), [1, 2, 3]);
    assert_eq!(bodies(&events), ended);

    // Healing the run afterwards finds nothing to add.
    store.reconcile_events(&old_id).unwrap();
    assert_eq!(bodies(&store.read_events(&old_id).unwrap()), ended);
}

#[test]
fn reconcile_twice_adds_nothing() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-twice");
    // A state written with no log, as a crash between the two writes leaves it.
    fs::write(
        f.dir().join("state.json"),
        f.state(
            &[("plan", Passed), ("implement", Blocked(Reason::Timeout))],
            RunStatus::Halted,
        ),
    )
    .unwrap();
    let store = f.store();
    store.reconcile_events(&f.run_id).unwrap();
    let first = fs::read(f.log_path()).unwrap();
    assert_eq!(f.lines().len(), 5);
    store.reconcile_events(&f.run_id).unwrap();
    assert_eq!(fs::read(f.log_path()).unwrap(), first);
    // A log that is ahead of the state gets nothing either, and loses nothing.
    fs::write(
        f.dir().join("state.json"),
        f.state(
            &[("plan", Running), ("implement", Pending)],
            RunStatus::Running,
        ),
    )
    .unwrap();
    store.reconcile_events(&f.run_id).unwrap();
    assert_eq!(fs::read(f.log_path()).unwrap(), first);
}

#[test]
fn two_threads_completing_one_log_never_overlap_and_never_give_one_number_twice() {
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use std::sync::Barrier;

    /// Counts how many events are between their number and their line at once.
    #[derive(Debug, Default)]
    struct Overlap {
        inside: AtomicUsize,
        most: AtomicUsize,
    }
    impl EventSink for Overlap {
        fn reserve(&self, _run_id: &str, file_last: u64) -> u64 {
            let now = self.inside.fetch_add(1, SeqCst) + 1;
            self.most.fetch_max(now, SeqCst);
            // Gives the other thread its chance to enter, if nothing keeps it out.
            std::thread::yield_now();
            file_last + 1
        }
        fn published(&self, _run_id: &str, _seq: u64, _stage_running: Option<usize>) {
            self.inside.fetch_sub(1, SeqCst);
        }
        fn finished(&self, _run_id: &str, _at_ms: u64) {}
    }

    let _serial = one_at_a_time();
    let project = TempDir::new("events-race");
    let mut maker = FileRunStore::open(project.path()).unwrap();
    let ids: Vec<String> = (0..60)
        .map(|_| {
            let id = maker.reserve("20261105-1200").unwrap();
            // The state is final, and no log exists: both threads find the same three events missing.
            let state = run_of(
                &id,
                &[("plan", Passed), ("implement", Running)],
                RunStatus::Running,
            );
            let path = project
                .path()
                .join(".konductor/runs")
                .join(&id)
                .join("state.json");
            fs::write(path, state.to_text()).unwrap();
            id
        })
        .collect();
    let sink = Arc::new(Overlap::default());
    // Each round starts both threads together on a run of its own.
    let barrier = Arc::new(Barrier::new(2));
    let writers: Vec<_> = (0..2)
        .map(|_| {
            let (ids, sink, barrier) = (ids.clone(), sink.clone(), barrier.clone());
            let root = project.path().to_path_buf();
            std::thread::spawn(move || {
                let store = FileRunStore::existing(&root)
                    .unwrap()
                    .unwrap()
                    .with_sink(sink);
                for id in &ids {
                    barrier.wait();
                    store.reconcile_events(id).unwrap();
                }
            })
        })
        .collect();
    for writer in writers {
        writer.join().unwrap();
    }
    assert_eq!(sink.most.load(SeqCst), 1);
    let store = FileRunStore::existing(project.path()).unwrap().unwrap();
    for id in &ids {
        let events = store.read_events(id).unwrap();
        assert_eq!(seqs(&events), [1, 2, 3], "{id}");
        let lines = fs::read_to_string(
            project
                .path()
                .join(".konductor/runs")
                .join(id)
                .join(EVENTS_FILE),
        )
        .unwrap();
        assert_eq!(lines.lines().count(), 3, "{id}");
    }
}

#[cfg(unix)]
#[test]
fn an_events_file_with_a_wider_mode_is_narrowed_by_the_next_append() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = Fixture::new("events-narrow");
    let mut store = f.store();
    store
        .write_state(
            &f.run_id,
            &f.state(&[("plan", Running)], RunStatus::Running),
        )
        .unwrap();
    fs::set_permissions(f.log_path(), fs::Permissions::from_mode(0o644)).unwrap();
    store
        .write_state(&f.run_id, &f.state(&[("plan", Passed)], RunStatus::Running))
        .unwrap();
    let mode = fs::metadata(f.log_path()).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "{mode:o}");
}

fn running_line(seq: u64) -> String {
    to_line(&Event {
        seq,
        at_ms: parse_timestamp("2026-11-05T12:00:05Z").unwrap(),
        body: stage("plan", Running),
    })
}

#[test]
fn a_whole_event_line_that_lacks_its_newline_is_skipped_by_a_reader_and_kept_by_a_writer() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-no-newline");
    let line = running_line(1);
    fs::write(f.log_path(), &line).unwrap();
    // A reader may be looking at a line that is still being written.
    assert_eq!(f.events(), Vec::<Event>::new());

    // A writer is about to end it with a newline, so it counts: the next number follows it and nothing is repeated.
    f.store()
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Pending)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    let lines = f.lines();
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert_eq!(lines[0], line);
    let events = f.events();
    assert_eq!(seqs(&events), [1, 2]);
    assert_eq!(
        bodies(&events),
        [stage("plan", Running), stage("plan", Passed)]
    );
}

#[test]
fn a_huge_seq_in_the_file_is_skipped_and_the_last_number_stops_the_writer_without_a_panic() {
    let _serial = one_at_a_time();
    let text = |f: &Fixture| f.state(&[("plan", Running)], RunStatus::Running);

    // A number no browser can hold is not an event, so numbering starts from what is left.
    let f = Fixture::new("events-huge");
    let huge = running_line(1).replace(r#""seq":1,"#, r#""seq":18446744073709551615,"#);
    fs::write(f.log_path(), format!("{huge}\n")).unwrap();
    assert_eq!(f.events(), Vec::<Event>::new());
    f.store().write_state(&f.run_id, &text(&f)).unwrap();
    assert_eq!(seqs(&f.events()), [1]);

    // The highest number there is leaves none for the next event: the write goes on and the file is left alone.
    let f = Fixture::new("events-top");
    let top = format!("{}\n", running_line(workflow_core::events::MAX_SEQ));
    fs::write(f.log_path(), &top).unwrap();
    f.store()
        .write_state(&f.run_id, &f.state(&[("plan", Passed)], RunStatus::Running))
        .unwrap();
    assert_eq!(fs::read_to_string(f.log_path()).unwrap(), top);
}

#[test]
fn a_sink_that_answers_below_the_file_is_raised_above_it() {
    #[derive(Debug)]
    struct Low;
    impl EventSink for Low {
        fn reserve(&self, _run_id: &str, _file_last: u64) -> u64 {
            0
        }
        fn published(&self, _run_id: &str, _seq: u64, _stage_running: Option<usize>) {}
        fn finished(&self, _run_id: &str, _at_ms: u64) {}
    }
    let _serial = one_at_a_time();
    let f = Fixture::new("events-low");
    f.store()
        .with_sink(Arc::new(Low))
        .write_state(
            &f.run_id,
            &f.state(
                &[("plan", Passed), ("implement", Pending)],
                RunStatus::Running,
            ),
        )
        .unwrap();
    assert_eq!(seqs(&f.events()), [1, 2]);
}

/// A file of `len` bytes that holds no event: one line of junk.
fn junk_file(len: u64) -> Vec<u8> {
    let mut bytes = vec![b'x'; usize::try_from(len).unwrap() - 1];
    bytes.push(b'\n');
    bytes
}

#[test]
fn a_line_that_fills_the_file_exactly_is_written_and_one_byte_more_is_refused() {
    let _serial = one_at_a_time();
    let first = running_line(1).len() as u64 + 1;
    let state = |f: &Fixture| f.state(&[("plan", Running)], RunStatus::Running);

    let f = Fixture::new("events-exact");
    fs::write(f.log_path(), junk_file(MAX_EVENTS_FILE_BYTES - first)).unwrap();
    f.store().write_state(&f.run_id, &state(&f)).unwrap();
    assert_eq!(
        fs::metadata(f.log_path()).unwrap().len(),
        MAX_EVENTS_FILE_BYTES
    );
    assert_eq!(seqs(&f.events()), [1]);

    let f = Fixture::new("events-one-over");
    let len = MAX_EVENTS_FILE_BYTES - first + 1;
    fs::write(f.log_path(), junk_file(len)).unwrap();
    f.store().write_state(&f.run_id, &state(&f)).unwrap();
    assert_eq!(fs::metadata(f.log_path()).unwrap().len(), len);
}

#[test]
fn a_failed_append_prints_a_warning_line_on_standard_error() {
    const PROJECT: &str = "EVENTS_TEST_PROJECT";
    const RUN: &str = "EVENTS_TEST_RUN";
    if let (Ok(project), Ok(run_id)) = (std::env::var(PROJECT), std::env::var(RUN)) {
        // The child process: one state write whose append fails.
        let mut store = FileRunStore::existing(Path::new(&project))
            .unwrap()
            .unwrap();
        // Two writes that each fail to append tell it once.
        for status in [Running, Passed] {
            let text = run_of(&run_id, &[("plan", status)], RunStatus::Running).to_text();
            store.write_state(&run_id, &text).unwrap();
        }
        return;
    }
    let _serial = one_at_a_time();
    let f = Fixture::new("events-warning");
    fs::create_dir(f.log_path()).unwrap();
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "a_failed_append_prints_a_warning_line_on_standard_error",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(PROJECT, f.project.path())
        .env(RUN, &f.run_id)
        .output()
        .unwrap();
    assert!(output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    let expected = format!(
        "warning: The events of run {} were not recorded: events.jsonl is not a regular file",
        f.run_id
    );
    let warnings: Vec<&str> = stderr
        .lines()
        .filter(|l| l.starts_with("warning:"))
        .collect();
    assert_eq!(warnings, [expected.as_str()], "{stderr}");
    // The line names the file and not its folder, and standard output is left alone.
    assert!(!stderr.contains(f.project.path().to_str().unwrap()));
    assert!(!String::from_utf8_lossy(&output.stdout).contains("warning:"));
}

const GATE_WORKFLOW: &str = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: plan\n    agent: k-architect\n  - name: approve\n    human_review: Look.\n";

#[test]
fn a_gate_that_never_waited_is_logged_with_no_running_event() {
    let _serial = one_at_a_time();
    let f = Fixture::new("events-gate");
    fs::write(f.dir().join("workflow.yml"), GATE_WORKFLOW).unwrap();
    let mut store = f.store();
    store
        .write_state(
            &f.run_id,
            &f.state(&[("plan", Passed), ("approve", Passed)], RunStatus::Passed),
        )
        .unwrap();
    assert_eq!(
        bodies(&f.events()),
        vec![
            stage("plan", Running),
            stage("plan", Passed),
            stage("approve", Passed),
            EventBody::RunFinished {
                status: RunStatus::Passed,
                exit_code: 0
            },
        ]
    );
}
