// SPDX-License-Identifier: Apache-2.0
//! Run folders, events and stop helpers shared by the run tests.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use workflow_adapters::canvas::CanvasServer;
use workflow_adapters::run_events::RunEvents;
use workflow_adapters::FileRunStore;
use workflow_core::json::Json;
use workflow_core::ports::{Owner, RunStore};
use workflow_core::run::{Run, RunStatus, StageState, StageStatus};
use workflow_core::time::parse_timestamp;

use crate::common::TempDir;
use crate::helpers::*;

pub(crate) fn dead_run(project: &Path) -> String {
    let mut store = FileRunStore::open(project).unwrap();
    let run_id = store.reserve("20261024-0412").unwrap();
    let run = Run {
        run_id: run_id.clone(),
        workflow: "hello".to_string(),
        harness: "fake".to_string(),
        goal: "Say hello".to_string(),
        status: RunStatus::Running,
        started_at: 1_700_000_000_000,
        finished_at: None,
        exit_code: None,
        stages: ["write", "review"]
            .iter()
            .enumerate()
            .map(|(n, name)| StageState {
                name: name.to_string(),
                status: if n == 0 {
                    StageStatus::Running
                } else {
                    StageStatus::Pending
                },
                reported_outputs: Vec::new(),
                detail: None,
                iteration: 1,
                passes: Vec::new(),
                wait_ends_at: None,
            })
            .collect(),
        checks: BTreeMap::new(),
        owner: Owner {
            pid: 4_000_000,
            started: "2026-01-01T00:00:00Z".to_string(),
        },
        session_group: None,
        scope: None,
        workflow_hash: None,
        output_hashes: Default::default(),
        resumed_from: None,
    };
    store.write_state(&run_id, &run.to_text()).unwrap();
    run_id
}

// ---------------------------------------------------------------------------------------------------------------
// listRuns

/// Writes the state of a run of `workflow` that started at `started` (a UTC time), with the id `id`, whose owner is
/// gone, so a run that says `running` reads as halted.
pub(crate) fn write_run(
    project: &Path,
    id: &str,
    workflow: &str,
    goal: &str,
    started: &str,
    status: RunStatus,
) {
    write_run_on(project, id, workflow, goal, started, status, "fake");
}

/// [`write_run`] for a run that `flow run` recorded as made on the harness `harness`.
pub(crate) fn write_run_on(
    project: &Path,
    id: &str,
    workflow: &str,
    goal: &str,
    started: &str,
    status: RunStatus,
    harness: &str,
) {
    let mut store = FileRunStore::open(project).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let finished = !status.is_live();
    let run = Run {
        run_id: id.to_string(),
        workflow: workflow.to_string(),
        harness: harness.to_string(),
        goal: goal.to_string(),
        status,
        started_at: parse_timestamp(started).unwrap(),
        finished_at: finished.then(|| parse_timestamp(started).unwrap()),
        exit_code: finished.then_some(0),
        stages: vec![StageState {
            name: "write".to_string(),
            status: if finished {
                StageStatus::Passed
            } else {
                StageStatus::Running
            },
            reported_outputs: Vec::new(),
            detail: None,
            iteration: 1,
            passes: Vec::new(),
            wait_ends_at: None,
        }],
        checks: BTreeMap::new(),
        owner: Owner {
            pid: 4_000_000,
            started: "2026-01-01T00:00:00Z".to_string(),
        },
        session_group: None,
        scope: None,
        workflow_hash: None,
        output_hashes: Default::default(),
        resumed_from: None,
    };
    store.write_state(id, &run.to_text()).unwrap();
}

// ---------------------------------------------------------------------------------------------------------------
// getRunEvents

pub(crate) fn get_at(port: u16, token: &str, path: &str) -> Reply {
    let head = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\r\n"
    );
    raw(port, head.as_bytes())
}

pub(crate) fn events_in(reply: &Reply) -> Vec<Json> {
    reply
        .json()
        .get("events")
        .and_then(Json::as_array)
        .expect("events")
        .to_vec()
}

pub(crate) fn seq_of(event: &Json) -> u64 {
    event.get("seq").and_then(Json::as_u64).expect("seq")
}

pub(crate) fn kind_of(event: &Json) -> String {
    let kind = event.get("type").and_then(Json::as_str).expect("type");
    match (kind, event.get("status").and_then(Json::as_str)) {
        ("stage_state", Some(status)) => format!(
            "{} {status}",
            event.get("stage").and_then(Json::as_str).unwrap_or("")
        ),
        ("console", _) => format!(
            "console {} {}",
            event.get("stage").and_then(Json::as_str).unwrap_or(""),
            event.get("n").and_then(Json::as_u64).unwrap_or(0)
        ),
        (kind, Some(status)) => format!("{kind} {status}"),
        (kind, None) => kind.to_string(),
    }
}

pub(crate) fn next_of(reply: &Reply) -> u64 {
    reply
        .json()
        .get("next")
        .and_then(Json::as_u64)
        .expect("next")
}

pub(crate) fn finished_of(reply: &Reply) -> bool {
    reply.json().get("finished") == Some(&Json::Bool(true))
}

pub(crate) fn events_path(run_id: &str, query: &str) -> String {
    format!("/api/runs/{run_id}/events{query}")
}

/// Waits for `count` polls to be waiting. The count comes from the server and nothing sleeps: the loop gives up the
/// processor between looks and ends at a deadline.
pub(crate) fn await_waiting(f: &Fixture, count: usize) {
    let server = f.server.as_ref().expect("a server");
    let until = Instant::now() + Duration::from_secs(20);
    while server.waiting_polls() != count {
        assert!(
            Instant::now() < until,
            "{} polls wait, not {count}",
            server.waiting_polls()
        );
        std::thread::yield_now();
    }
}

/// Writes to the pipe that a run waits on. The open does not block: a run that never reached the pipe, as when a poll or
/// a start is broken, is a red test after a few seconds and not a hang.
pub(crate) fn release_pipe(fifo: &Path) {
    use std::os::unix::fs::OpenOptionsExt;
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        match fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(fifo)
        {
            Ok(mut pipe) => return pipe.write_all(b"go").unwrap(),
            Err(error) if error.raw_os_error() == Some(libc::ENXIO) => {
                assert!(Instant::now() < until, "nothing reads the pipe");
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(error) => panic!("{error}"),
        }
    }
}

/// A run held on its first stage by a pipe. The fake harness has printed nothing and passed nothing until the pipe is
/// written to, whatever the speed of the machine.
pub(crate) struct Held {
    pub(crate) f: Fixture,
    pub(crate) fifo: PathBuf,
    pub(crate) run_id: String,
    pub(crate) _dir: TempDir,
}

/// A test that fails while the run is on its pipe must not leave it there: the pipe is written to when the test ends,
/// without waiting for a reader, so the run ends and the server stops in its own time and not at the grace period.
impl Drop for Held {
    fn drop(&mut self) {
        use std::os::unix::fs::OpenOptionsExt;
        if let Ok(mut pipe) = fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(&self.fifo)
        {
            let _ = pipe.write_all(b"go");
        }
    }
}

impl Held {
    pub(crate) fn release(&self) {
        release_pipe(&self.fifo);
    }

    pub(crate) fn token(&self) -> String {
        self.f.token.clone().unwrap()
    }

    pub(crate) fn poll(&self, query: &str) -> Reply {
        call(&self.f, "GET", &events_path(&self.run_id, query), None)
    }
}

pub(crate) fn held() -> Held {
    held_after(|_| {})
}

/// [`held`] with `setup` run on the fixture before the run starts.
pub(crate) fn held_after(setup: impl FnOnce(&Fixture)) -> Held {
    let dir = TempDir::new("canvas-events-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    // The owner check is a minute away, so only a stored event or a line wakes a poll: a poll that is not woken by one
    // answers a minute late and the test fails. The tests of a dead owner use the short check.
    let f = signed_in_checking(Some(fifo.clone()), Duration::from_secs(60));
    trust(&f);
    setup(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(first.status, 202);
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let held = Held {
        f,
        fifo,
        run_id,
        _dir: dir,
    };
    // The first event is written just after the state, so the first call waits for it and gives it.
    let first = held.poll("?wait=5");
    assert_eq!(events_in(&first).len(), 1, "{}", first.body);
    held
}

/// Reads the events of a run to the end, in calls that wait up to 5 seconds, and checks what each answer says on the
/// way: the numbers rise by one, and `finished` is true only in the answer that holds `run_finished`. A run that has
/// not ended in 20 calls is a failed test and not a loop with no end.
pub(crate) fn follow(port: u16, token: &str, run_id: &str) -> Vec<Json> {
    let mut all: Vec<Json> = Vec::new();
    let mut after = 0;
    for _call in 0..MOST_FOLLOW_CALLS {
        let reply = get_at(
            port,
            token,
            &events_path(run_id, &format!("?after={after}&wait=5")),
        );
        assert_eq!(reply.status, 200, "{}", reply.body);
        let events = events_in(&reply);
        let ends = events
            .iter()
            .any(|e| kind_of(e).starts_with("run_finished"));
        assert_eq!(finished_of(&reply), ends, "{}", reply.body);
        for event in events {
            if let Some(last) = all.last() {
                assert!(seq_of(&event) > seq_of(last), "{}", reply.body);
            }
            all.push(event);
        }
        after = next_of(&reply);
        if finished_of(&reply) {
            return all;
        }
    }
    panic!(
        "the run did not end in {MOST_FOLLOW_CALLS} calls: {} events",
        all.len()
    );
}

/// The most calls that [`follow`] makes. A run of the tests has about ten events.
const MOST_FOLLOW_CALLS: usize = 20;

/// Makes a run folder with the state of a run that `write` and `review` have these statuses in. The owner is a process
/// that does not exist. `logged` writes the state through a store, which logs its events, and not, writes the file alone.
pub(crate) fn put_run(
    project: &Path,
    stages: [StageStatus; 2],
    status: RunStatus,
    logged: bool,
) -> String {
    put_run_with(project, stages, status, logged, None)
}

/// [`put_run`] with the hub of a server as the sink of the store that writes the state, which a run of that server has.
pub(crate) fn put_run_with(
    project: &Path,
    stages: [StageStatus; 2],
    status: RunStatus,
    logged: bool,
    hub: Option<Arc<RunEvents>>,
) -> String {
    let mut store = FileRunStore::open(project).unwrap();
    if let Some(hub) = hub {
        store = store.with_sink(hub);
    }
    let run_id = store.reserve("20261024-0412").unwrap();
    let finished = !status.is_live();
    let run = Run {
        run_id: run_id.clone(),
        workflow: "hello".to_string(),
        harness: "fake".to_string(),
        goal: "Say hello".to_string(),
        status,
        started_at: 1_700_000_000_000,
        finished_at: finished.then_some(1_700_000_050_000),
        exit_code: finished.then_some(u8::from(status == RunStatus::Halted)),
        stages: ["write", "review"]
            .iter()
            .zip(stages)
            .map(|(name, status)| StageState {
                name: name.to_string(),
                status,
                reported_outputs: Vec::new(),
                detail: None,
                iteration: 1,
                passes: Vec::new(),
                wait_ends_at: None,
            })
            .collect(),
        checks: BTreeMap::new(),
        owner: Owner {
            pid: 4_000_000,
            started: "2026-01-01T00:00:00Z".to_string(),
        },
        session_group: None,
        scope: None,
        workflow_hash: None,
        output_hashes: Default::default(),
        resumed_from: None,
    };
    if logged {
        store.write_state(&run_id, &run.to_text()).unwrap();
    } else {
        let path = project
            .join(".konductor/runs")
            .join(&run_id)
            .join("state.json");
        fs::write(path, run.to_text()).unwrap();
    }
    run_id
}

pub(crate) fn events_file(project: &Path, run_id: &str) -> PathBuf {
    project
        .join(".konductor/runs")
        .join(run_id)
        .join("events.jsonl")
}

/// The state of a run as it is now, with the statuses of its two stages and its own status changed, written through a
/// store that logs it, or as a file alone.
pub(crate) fn rewrite_run(
    project: &Path,
    run_id: &str,
    stages: [StageStatus; 2],
    status: RunStatus,
    hub: Option<Arc<RunEvents>>,
    logged: bool,
) {
    let mut store = FileRunStore::existing(project).unwrap().unwrap();
    if let Some(hub) = hub {
        store = store.with_sink(hub);
    }
    let mut run = Run::from_text(&store.read_state(run_id).unwrap().unwrap()).unwrap();
    for (state, status) in run.stages.iter_mut().zip(stages) {
        state.status = status;
    }
    run.status = status;
    if status != RunStatus::Running {
        run.finished_at = Some(1_700_000_050_000);
        run.exit_code = Some(u8::from(status == RunStatus::Halted));
    }
    if logged {
        store.write_state(run_id, &run.to_text()).unwrap();
    } else {
        let path = project
            .join(".konductor/runs")
            .join(run_id)
            .join("state.json");
        fs::write(path, run.to_text()).unwrap();
    }
}

/// Stops the server and starts another on the same project, as a restart of `flow view` does. The old token is gone.
pub(crate) fn restart(f: &mut Fixture) {
    f.server.take().unwrap().stop(Duration::from_secs(5));
    let mut config = config_of(
        f.project.path(),
        f.project.path(),
        Placement::Project,
        f._page.path(),
        f.entry.clone(),
        f.clock.clone(),
        OWNER_CHECK,
    );
    config.home = Some(f.home.path().to_path_buf());
    let server = CanvasServer::start(config).expect("the server starts again");
    f.port = server.port();
    f.server = Some(server);
    f.token = None;
    sign_in(f);
}

pub(crate) fn kinds_of(reply: &Reply) -> Vec<String> {
    events_in(reply).iter().map(kind_of).collect()
}

/// Opens the gate of a start when it is dropped, so a test that fails with a start at its gate does not wait for the
/// start while the server is stopped. Declare it after the fixture: it is dropped first.
pub(crate) struct OpenOnDrop(pub(crate) mpsc::Sender<()>);

impl Drop for OpenOnDrop {
    fn drop(&mut self) {
        let _ = self.0.send(());
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Stopping the server with a run that is live

/// The run state of `run_id`.
pub(crate) fn run_state(project: &Path, run_id: &str) -> Run {
    let store = FileRunStore::existing(project)
        .unwrap()
        .expect("a runs folder");
    Run::from_text(&store.read_state(run_id).unwrap().expect("a state")).expect("a run")
}

pub(crate) fn running_run(project: &Path) -> String {
    put_run(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        false,
    )
}

/// A run that reads `running`, with a program of another owner that holds the lock and names the run in its record.
pub(crate) fn foreign_run(f: &Fixture) -> (String, OtherOwner) {
    let run_id = running_run(f.project.path());
    let owner = OtherOwner::start(f.project.path(), &run_id);
    (run_id, owner)
}
