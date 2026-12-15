// SPDX-License-Identifier: Apache-2.0
//! The canvas server on a loopback port, with the fake harness and a temporary project. A test here can start a
//! process (the holder of a lock), so every test runs one at a time.

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use common::{NoFiles, TempDir};
use workflow_adapters::canvas::{
    CanvasConfig, CanvasServer, OpenRoot, QuestionSlot, RunEntry, StartRefusal, StartRequest,
    StartedRun, TrustAnswer, MAX_WAITS_IN_ALL, MAX_WAITS_PER_RUN,
};
use workflow_adapters::fake_harness::Entry;
use workflow_adapters::process::current_owner;
use workflow_adapters::run_events::{test_hooks, RunEvents};
use workflow_adapters::run_lock::{Peek, CLAIM_FILE};
use workflow_adapters::stop::StopMarker;
use workflow_adapters::EventSink;
use workflow_adapters::{
    check_ports, FakeHarness, FileRunLock, FileRunStore, FileSource, FileTrustStore, HarnessChoice,
    Library, Row, Scope, Script, SimulatedClock, Status, SystemClock, SystemLauncher,
};
use workflow_core::checks::Project;
use workflow_core::input::{LinePipe, PipeClosed, StageInputs, TurnEnd, UserLines};
use workflow_core::json::{self, Json};
use workflow_core::model::{Check, CheckKind};
use workflow_core::ports::{
    GroupState, Harness, Launch, LaunchEnd, LockRecord, Owner, ProcessGroup, ProcessLauncher,
    RunLock, RunStore, Session, SessionEnd, SessionOutcome, TrustStore,
};
use workflow_core::run::{CheckState, Run, RunStatus, StageState, StageStatus};
use workflow_core::runner::{execute, start};
use workflow_core::time::parse_timestamp;
use workflow_core::trust::{decide, sha256_hex, Verdict};

/// How often a run of this suite looks for its stop marker.
const STOP_POLL_FOR_TESTS: Duration = Duration::from_millis(10);
const CODE: &str = "test-launch-code";
const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";
const HELLO: &str = "format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Say hello\nstages:\n  - name: write\n    agent: k-developer\n  - name: review\n    agent: k-quality-assurance\n";

/// A test's own library table, leaked so that it lives as long as a session may hold it. The server takes a reference
/// that lasts for the rest of the process, as the built-in table does.
fn leaked(table: Library) -> &'static Library {
    Box::leak(Box::new(table))
}

fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL.lock().unwrap_or_else(|p| p.into_inner())
}

/// The entry of a test: the same checks in the same order as `flow run`, on the fake harness. The trust record is the
/// real file store under a scratch home. A project with no tool configuration needs trust only for its workflow.
/// What a live run does: a session of `write` that waits for the gate (if there is one), and a session of every other
/// stage that sleeps in its own process group.
#[derive(Clone)]
struct Live {
    gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
}

struct LiveHarness {
    gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
    launcher: SystemLauncher,
    cwd: String,
}

impl Harness for LiveHarness {
    fn run_session(&mut self, session: &Session) -> SessionOutcome {
        self.run_session_recorded(session, &mut |_| Ok(()))
    }

    fn run_session_recorded(
        &mut self,
        session: &Session,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> SessionOutcome {
        if let (Some(gate), "write") = (&self.gate, session.stage) {
            let _ = gate.lock().unwrap().recv();
            return SessionOutcome {
                end: SessionEnd::Exited(0),
                final_message: SUCCESS.to_string(),
                errors_tail: String::new(),
                notes: Vec::new(),
                stream: Vec::new(),
                final_cut: false,
                errors_cut: false,
                turn_outputs: Vec::new(),
            };
        }
        let args = vec!["-c".to_string(), "exec sleep 60".to_string()];
        let launched = self.launcher.launch(
            &Launch {
                program: "/bin/sh",
                args: &args,
                cwd: &self.cwd,
                time_limit_ms: 120_000,
                keep_output_bytes: 1024,
                keep_head_bytes: 0,
                merge_errors: false,
                input: None,
            },
            started,
        );
        let end = match launched.end {
            LaunchEnd::Exited(code) => SessionEnd::Exited(code),
            LaunchEnd::TimedOut => SessionEnd::TimedOut,
            LaunchEnd::NotStarted(_) => SessionEnd::NotStarted,
            LaunchEnd::Interrupted => SessionEnd::Interrupted,
            LaunchEnd::Stopped => SessionEnd::Stopped,
        };
        SessionOutcome {
            end,
            final_message: launched.output,
            errors_tail: String::new(),
            notes: Vec::new(),
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: Vec::new(),
        }
    }
}

/// A first stage that takes typed input, as the `claude` harness opens one: it opens `write` in the server's typed input,
/// waits on the entry's pipe, then sends what was queued turn by turn until a turn end finds nothing.
#[derive(Clone)]
struct Typed {
    /// Whether the stage takes input, or is opened as one that takes none.
    accepting: bool,
    /// Each line the stage got, the prompt first.
    lines: Arc<Mutex<Vec<String>>>,
    /// A second pipe the stage waits on after it chose to end, so a test can send to a stage that is ending.
    after_end: Option<PathBuf>,
}

struct Lines(Arc<Mutex<Vec<String>>>);

impl LinePipe for Lines {
    fn write_line(&mut self, line: &str) -> Result<(), PipeClosed> {
        self.0.lock().unwrap().push(line.to_string());
        Ok(())
    }
}

struct TypedHarness {
    typed: Typed,
    inputs: StageInputs,
    hold: Option<PathBuf>,
}

impl Harness for TypedHarness {
    fn run_session(&mut self, session: &Session) -> SessionOutcome {
        if session.stage == "write" {
            let open = self.inputs.open("write", self.typed.accepting);
            open.attach(
                UserLines::new(Box::new(Lines(Arc::clone(&self.typed.lines)))),
                "the prompt",
            );
            open.set_ends_at(4_102_444_800_000);
            if let Some(hold) = &self.hold {
                let _ = fs::read(hold);
            }
            let turns = open.turns();
            while matches!(turns.turn_ended(), TurnEnd::Next(_)) {}
            if let Some(after_end) = &self.typed.after_end {
                let _ = fs::read(after_end);
            }
        }
        SessionOutcome {
            end: SessionEnd::Exited(0),
            final_message: SUCCESS.to_string(),
            errors_tail: String::new(),
            final_cut: false,
            errors_cut: false,
            notes: Vec::new(),
            stream: Vec::new(),
            turn_outputs: Vec::new(),
        }
    }
}

/// The person at the terminal, as a test plays them: given the request, the answer.
type Asker = Arc<dyn Fn(&StartRequest) -> TrustAnswer + Send + Sync>;

struct TestEntry {
    project: PathBuf,
    home: PathBuf,
    /// A named pipe that the first stage waits on, so a test can hold a run open. `None` runs at once.
    hold: Option<PathBuf>,
    /// Runs real sessions (a `sleep` in its own process group) instead of the fake harness.
    live: Option<Live>,
    harness_missing: AtomicBool,
    /// A start waits here for a unit before it does anything, so that a request stays at work as long as a test
    /// wants. `None` does not wait.
    start_gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
    /// Told when a start has reached its gate, which is while the server holds its lock for starts.
    start_entered: Mutex<Option<mpsc::Sender<()>>>,
    /// The lines that the first stage prints. `None` is the two lines of the stub.
    console: Mutex<Option<Vec<String>>>,
    /// The final message of a stage, by stage name, where a test wants other than a success that reports no file.
    replies: Mutex<BTreeMap<String, String>>,
    /// The inputs of each run that the server asked this entry to start, as it was handed them.
    seen: Mutex<Vec<workflow_core::runner::Prepared>>,
    /// A shell command that becomes a `run` check on the first stage, so a test can hold a run inside a check. No
    /// workflow file can declare one yet. `None` adds no check.
    check_script: Mutex<Option<String>>,
    /// How many starts have been called, counted before the gate, so a test can wait until its requests are at work.
    entered: AtomicUsize,
    /// Runs the first stage as one that takes typed input instead of on the fake harness. `None` does not.
    typed: Mutex<Option<Typed>>,
    /// What the question at the terminal answers. `None` is no terminal to ask.
    asker: Mutex<Option<Asker>>,
    /// Set while a test plays a question that is open: a start is then refused as the entry of `flow view` refuses it.
    question_open: Arc<AtomicBool>,
    /// Called once, when the server takes the place for a question and before the entry takes it, so that a test can
    /// send a second start at that point. `None` calls nothing.
    on_reservation: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

/// Lets go of the place for a question when it is dropped.
struct ClearOnDrop(Arc<AtomicBool>);

impl Drop for ClearOnDrop {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl TestEntry {
    fn repo_key(&self) -> String {
        fs::canonicalize(&self.project)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string()
    }
}

impl RunEntry for TestEntry {
    fn ask_to_trust(&self, request: &StartRequest) -> TrustAnswer {
        let asker = self.asker.lock().unwrap().clone();
        asker.map_or(TrustAnswer::Unavailable, |ask| ask(request))
    }

    /// As the entry of `flow view` does: the place for a question is the flag that `start` looks at.
    fn begin_question(&self) -> Option<QuestionSlot> {
        let hook = self.on_reservation.lock().unwrap().take();
        if let Some(hook) = hook {
            hook();
        }
        self.question_open
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| Box::new(ClearOnDrop(self.question_open.clone())) as QuestionSlot)
    }

    fn start(&self, request: &StartRequest) -> Result<StartedRun, StartRefusal> {
        if self.question_open.load(Ordering::SeqCst) {
            return Err(StartRefusal::TrustPending);
        }
        if let Some(entered) = self.start_entered.lock().unwrap().take() {
            let _ = entered.send(());
        }
        self.entered.fetch_add(1, Ordering::SeqCst);
        if let Some(gate) = &self.start_gate {
            let _ = gate.lock().unwrap().recv();
        }
        let hash = request.checked.trust_inputs.hash(&[]);
        let record = FileTrustStore::new(Some(&self.home))
            .recorded(&self.repo_key(), &request.found.reference(request.name));
        // A file of the user's folder and a Library entry need no confirmation where the repository has no tool
        // configuration and the workflow has no `run` check, as `flow run` decides.
        let needs_trust = request.found.scope == Scope::Project
            || request
                .checked
                .workflow
                .as_ref()
                .is_some_and(workflow_core::Workflow::has_run_check);
        if needs_trust && !matches!(decide(&hash, record.as_deref(), None), Verdict::Trusted) {
            return Err(StartRefusal::TrustRequired);
        }
        match FileRunLock::peek(&self.project).map_err(|error| StartRefusal::Storage(error.0))? {
            Peek::Held(record) => {
                return Err(StartRefusal::AlreadyRunning(record.map(|r| r.run_id)))
            }
            Peek::Free => {}
        }
        if self.harness_missing.load(Ordering::SeqCst) {
            return Err(StartRefusal::HarnessUnavailable {
                error: "claude is not installed.".to_string(),
                fix: "Install claude and sign in, then try again.".to_string(),
            });
        }
        let mut prepared = request.prepared.clone();
        // As the entry of `flow view` does: the run keeps the hash of the file and the text that was hashed.
        prepared.keep_workflow(&request.found.text);
        self.seen.lock().unwrap().push(prepared.clone());
        if let Some(script) = self.check_script.lock().unwrap().clone() {
            prepared.workflow.intent.accept.push(Check {
                id: "gate".to_string(),
                kind: CheckKind::Run(vec!["sh".to_string(), "-c".to_string(), script]),
            });
            prepared.workflow.stages[0]
                .done_when
                .push("gate".to_string());
        }
        let mut store = FileRunStore::open(&self.project)
            .map_err(|error| StartRefusal::Storage(error.0))?
            .with_sink(request.events.clone());
        let mut lock = FileRunLock::new(&self.project);
        let mut launcher = SystemLauncher::new();
        let started = start(
            &prepared,
            "fake",
            current_owner(),
            &mut store,
            &mut lock,
            &SystemClock,
            &mut launcher,
        )
        .map_err(|e| match e {
            workflow_core::runner::StartError::AlreadyRunning(r) => {
                StartRefusal::AlreadyRunning(Some(r.run_id))
            }
            workflow_core::runner::StartError::UnreadableLock => StartRefusal::AlreadyRunning(None),
            workflow_core::runner::StartError::Port(error) => StartRefusal::Storage(error.0),
        })?;
        let run_id = started.run.run_id.clone();
        let taps = request
            .events
            .taps(&run_id, vec!["write".to_string(), "review".to_string()]);
        let hold = self.hold.clone();
        let live = self.live.clone();
        let typed = self.typed.lock().unwrap().clone();
        let inputs = request.inputs.for_run(&run_id);
        let console = self.console.lock().unwrap().clone();
        let replies = self.replies.lock().unwrap().clone();
        let cwd = self.project.to_string_lossy().into_owned();
        let cwd_for_checks = cwd.clone();
        let stop = StopMarker::of_run(&self.project, &run_id).check();
        let handle = std::thread::spawn(move || {
            let mut script = Script::default();
            for (n, stage) in ["write", "review"].iter().enumerate() {
                script.stages.insert(
                    stage.to_string(),
                    Entry {
                        wait_for: if n == 0 { hold.clone() } else { None },
                        console: if n == 0 { console.clone() } else { None },
                        ..Entry::new(replies.get(*stage).map_or(SUCCESS, String::as_str))
                    },
                );
            }
            let clock = Rc::new(SimulatedClock::default());
            let mut harness: Box<dyn Harness> = match (typed, live) {
                (Some(typed), _) => Box::new(TypedHarness {
                    typed,
                    inputs,
                    hold,
                }),
                (None, Some(live)) => Box::new(LiveHarness {
                    gate: live.gate,
                    launcher: SystemLauncher::with_grace_ms(500)
                        .with_stop_check(stop.clone())
                        .with_stop_poll(STOP_POLL_FOR_TESTS),
                    cwd,
                }),
                (None, None) => Box::new(
                    FakeHarness::new(script, Rc::clone(&clock))
                        .with_console(Some(taps))
                        .with_stop_check(stop.clone())
                        .with_stop_poll(STOP_POLL_FOR_TESTS),
                ),
            };
            let mut run = started.run;
            let mut check_launcher = SystemLauncher::with_grace_ms(500)
                .with_stop_check(stop)
                .with_stop_poll(STOP_POLL_FOR_TESTS);
            let unchanged = || Ok(());
            let mut files = NoFiles;
            let mut project = Project {
                files: &mut files,
                checks: Some(check_ports(
                    &mut check_launcher,
                    &unchanged,
                    &cwd_for_checks,
                )),
            };
            let _ = execute(
                &mut run,
                &prepared,
                &mut *harness,
                &*clock,
                &mut store,
                &mut project,
                &mut |_, _| {},
            );
            lock.release();
        });
        Ok(StartedRun { run_id, handle })
    }
}

struct Fixture {
    project: TempDir,
    home: TempDir,
    _page: TempDir,
    entry: Arc<TestEntry>,
    clock: Arc<TestClock>,
    server: Option<CanvasServer>,
    port: u16,
    token: Option<String>,
}

fn fixture(hold: Option<PathBuf>) -> Fixture {
    fixture_with(hold, None)
}

fn fixture_with(hold: Option<PathBuf>, live: Option<Live>) -> Fixture {
    build_fixture(hold, live, None)
}

/// How often a poll that waits checks its owner, in a test that does not care.
const OWNER_CHECK: Duration = Duration::from_millis(50);

/// Where the session's root is, and whether a new file has a place to go.
#[derive(Clone, Copy, PartialEq)]
enum Placement {
    /// The root is a file of the project, and new files go to the project.
    Project,
    /// The root is a file of the user's folder, and new files still go to the project.
    UserFile,
    /// The root is a file of the project, and the session has no project folder to write new files in.
    NoProject,
    /// No workflow is open, as for `flow view` with no name. New files go to the project.
    NothingOpen,
}

const NO_PROJECT_FIX: &str = "Start flow view in a project, a folder that has a .konductor folder.";

fn build_fixture(
    hold: Option<PathBuf>,
    live: Option<Live>,
    start_gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
) -> Fixture {
    build_fixture_placed(
        hold,
        live,
        start_gate,
        Placement::Project,
        leaked(Library::none()),
    )
}

fn build_fixture_placed(
    hold: Option<PathBuf>,
    live: Option<Live>,
    start_gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
    placement: Placement,
    library: &'static Library,
) -> Fixture {
    build_fixture_with(hold, live, start_gate, placement, OWNER_CHECK, library)
}

/// A fixture whose polls check their owner every `owner_check`: a test sets it high to see what else wakes a poll.
fn build_fixture_checking(
    hold: Option<PathBuf>,
    live: Option<Live>,
    start_gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
    owner_check: Duration,
) -> Fixture {
    build_fixture_with(
        hold,
        live,
        start_gate,
        Placement::Project,
        owner_check,
        leaked(Library::none()),
    )
}

fn build_fixture_with(
    hold: Option<PathBuf>,
    live: Option<Live>,
    start_gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
    placement: Placement,
    owner_check: Duration,
    library: &'static Library,
) -> Fixture {
    let project = TempDir::new("canvas-project");
    let home = TempDir::new("canvas-home");
    let page = TempDir::new("canvas-page");
    let root_folder = if placement == Placement::UserFile {
        &home
    } else {
        &project
    };
    root_folder.write(".konductor/workflows/hello.yml", HELLO.as_bytes());
    page.write(
        "index.html",
        b"<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; base-uri 'none'; form-action 'none'\">",
    );
    page.write("assets/app.js", b"console.log(1)");
    fs::write(page.path().join("../canvas-outside.txt"), "outside").unwrap();
    let entry = Arc::new(TestEntry {
        project: project.path().to_path_buf(),
        home: home.path().to_path_buf(),
        hold,
        live,
        harness_missing: AtomicBool::new(false),
        start_gate,
        start_entered: Mutex::new(None),
        console: Mutex::new(None),
        replies: Mutex::new(BTreeMap::new()),
        seen: Mutex::new(Vec::new()),
        check_script: Mutex::new(None),
        entered: AtomicUsize::new(0),
        typed: Mutex::new(None),
        asker: Mutex::new(None),
        question_open: Arc::new(AtomicBool::new(false)),
        on_reservation: Mutex::new(None),
    });
    let clock = Arc::new(TestClock::default());
    let mut config = config_of(
        project.path(),
        root_folder.path(),
        placement,
        page.path(),
        entry.clone(),
        clock.clone(),
        owner_check,
    );
    config.library = library;
    config.home = Some(home.path().to_path_buf());
    let server = CanvasServer::start(config).expect("the server starts");
    let port = server.port();
    Fixture {
        project,
        home,
        _page: page,
        entry,
        clock,
        server: Some(server),
        port,
        token: None,
    }
}

/// The wall clock plus a time that a test adds by hand, so a test can say that a minute has passed.
#[derive(Debug, Default)]
struct TestClock {
    added_ms: std::sync::atomic::AtomicU64,
}

impl TestClock {
    fn advance(&self, ms: u64) {
        self.added_ms.fetch_add(ms, Ordering::SeqCst);
    }
}

impl workflow_core::ports::Clock for TestClock {
    fn now_ms(&self) -> u64 {
        workflow_core::ports::Clock::now_ms(&SystemClock) + self.added_ms.load(Ordering::SeqCst)
    }
}

fn config_of(
    project: &Path,
    root_folder: &Path,
    placement: Placement,
    page: &Path,
    entry: Arc<TestEntry>,
    clock: Arc<TestClock>,
    owner_check: Duration,
) -> CanvasConfig {
    CanvasConfig {
        root: (placement != Placement::NothingOpen).then(|| OpenRoot {
            name: "hello".to_string(),
            source: FileSource::under(root_folder),
            scope: if placement == Placement::UserFile {
                Scope::User
            } else {
                Scope::Project
            },
        }),
        new_files: if placement == Placement::NoProject {
            Err(NO_PROJECT_FIX.to_string())
        } else {
            Ok(FileSource::under(project))
        },
        library: leaked(Library::none()),
        project_root: project.to_path_buf(),
        home: None,
        harness: "fake".to_string(),
        konductor_version: "1.2.3-test".to_string(),
        page_dir: page.to_path_buf(),
        port: None,
        launch_code: CODE.to_string(),
        entry,
        clock,
        // A short tick, so that a poll that waits notices an event and an owner that died soon. No test waits on it.
        wait_tick: Duration::from_millis(10),
        owner_check,
        max_waits_per_run: MAX_WAITS_PER_RUN,
        max_waits_in_all: MAX_WAITS_IN_ALL,
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if let Some(server) = self.server.take() {
            server.stop(Duration::from_secs(5));
        }
    }
}

struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

impl Reply {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn json(&self) -> Json {
        json::parse(&self.body).unwrap_or_else(|_| panic!("not JSON: {}", self.body))
    }

    fn code(&self) -> String {
        self.json()
            .get("code")
            .and_then(Json::as_str)
            .unwrap_or("")
            .to_string()
    }
}

/// Sends raw bytes and reads the answer to the end.
fn raw(port: u16, request: &[u8]) -> Reply {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    // A call is answered in a few seconds, and a poll in its `wait` and a few more. A server that does not answer is a
    // red test at that time and not a test that hangs.
    let text = String::from_utf8_lossy(request);
    let wait = text
        .split_once("wait=")
        .map(|(_, rest)| {
            rest.chars()
                .take_while(char::is_ascii_digit)
                .collect::<String>()
        })
        .and_then(|digits| digits.parse::<u64>().ok())
        .unwrap_or(0);
    stream
        .set_read_timeout(Some(Duration::from_secs(5 + wait)))
        .unwrap();
    let _ = stream.write_all(request);
    let mut bytes = Vec::new();
    let _ = stream.read_to_end(&mut bytes);
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(|l| l.split(' ').nth(1))
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let headers = lines
        .filter_map(|l| l.split_once(": "))
        .map(|(n, v)| (n.to_string(), v.to_string()))
        .collect();
    Reply {
        status,
        headers,
        body: body.to_string(),
    }
}

/// A well-formed call: own Host and Origin, a JSON type and the token. `edit` may change a default header.
fn call_with(
    f: &Fixture,
    method: &str,
    path: &str,
    body: Option<&str>,
    edit: &dyn Fn(&str, String) -> Option<String>,
) -> Reply {
    call_at(f.port, f.token.as_deref(), method, path, body, edit)
}

/// [`call_with`] for a server that is not the fixture's own.
fn call_at(
    port: u16,
    token: Option<&str>,
    method: &str,
    path: &str,
    body: Option<&str>,
    edit: &dyn Fn(&str, String) -> Option<String>,
) -> Reply {
    let mut head = format!("{method} {path} HTTP/1.1\r\n");
    let mut add = |name: &str, value: String| {
        if let Some(value) = edit(name, value) {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
    };
    add("Host", format!("127.0.0.1:{port}"));
    if method != "GET" {
        add("Origin", format!("http://127.0.0.1:{port}"));
        add("Content-Type", "application/json".to_string());
    }
    if let Some(token) = token {
        add("Authorization", format!("Bearer {token}"));
    }
    let body = body.unwrap_or("");
    if method != "GET" {
        add("Content-Length", body.len().to_string());
    }
    head.push_str("\r\n");
    head.push_str(body);
    raw(port, head.as_bytes())
}

fn call(f: &Fixture, method: &str, path: &str, body: Option<&str>) -> Reply {
    call_with(f, method, path, body, &|_, v| Some(v))
}

fn signed_in() -> Fixture {
    signed_in_with(None)
}

fn signed_in_with(hold: Option<PathBuf>) -> Fixture {
    signed_in_checking(hold, OWNER_CHECK)
}

/// [`signed_in_with`] whose polls check their owner every `owner_check`.
fn signed_in_checking(hold: Option<PathBuf>, owner_check: Duration) -> Fixture {
    let mut f = build_fixture_checking(hold, None, None, owner_check);
    sign_in(&mut f);
    f
}

fn hash_of(f: &Fixture) -> String {
    let reply = call(f, "GET", "/api/workflow", None);
    reply
        .json()
        .get("hash")
        .and_then(Json::as_str)
        .unwrap()
        .to_string()
}

fn save_body(text: &str, base: Option<&str>) -> String {
    let mut body = Json::object();
    body.insert("text", Json::str(text));
    body.insert("base_hash", base.map_or(Json::Null, Json::str));
    body.compact()
}

/// The request of `POST /api/run` with the token of `f`, as one piece of text.
fn run_request(f: &Fixture) -> String {
    let body = run_body();
    format!(
        "POST /api/run HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {length}\r\n\r\n{body}",
        port = f.port,
        token = f.token.as_deref().unwrap(),
        length = body.len()
    )
}

fn run_body() -> &'static str {
    "{\"params\":{\"goal\":\"Say hello\"}}"
}

/// Records trust for the current bytes of `hello.yml`, as `flow trust` would.
fn trust(f: &Fixture) {
    let source = FileSource::under(f.project.path());
    let text = fs::read_to_string(f.project.path().join(".konductor/workflows/hello.yml")).unwrap();
    let checked = workflow_core::check_text("hello", &text, &source);
    let hash = checked.trust_inputs.hash(&[]);
    FileTrustStore::new(Some(f.home.path()))
        .record(&f.entry.repo_key(), "hello", &hash)
        .unwrap();
}

fn wait_for_status(f: &Fixture, run_id: &str, want: &str) -> Json {
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        let reply = call(f, "GET", &format!("/api/runs/{run_id}"), None);
        let run = reply.json().get("run").cloned().unwrap();
        if run.get("status").and_then(Json::as_str) == Some(want) {
            return run;
        }
        assert!(
            Instant::now() < until,
            "run never became {want}: {}",
            reply.body
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A process that holds the workspace lock, as a run of another `konductor` would.
struct OtherOwner(Child);

impl OtherOwner {
    fn start(project: &Path, run_id: &str) -> OtherOwner {
        let record = LockRecord {
            owner: Owner {
                pid: 1,
                started: "2026-01-01T00:00:00Z".to_string(),
            },
            run_id: run_id.to_string(),
        };
        OtherOwner::start_with_text(project, &record.to_text())
    }

    /// Holds the lock with `text` as the record in the lock file.
    fn start_with_text(project: &Path, text: &str) -> OtherOwner {
        let mut store = FileRunStore::open(project).unwrap();
        let _ = &mut store;
        let lock = FileRunLock::new(project);
        fs::write(lock.path(), text).unwrap();
        // One process holds the lock: the shell opens the file, takes the lock on it and becomes `sleep`.
        let child = Command::new("sh")
            .arg("-c")
            .arg("exec 9<>\"$0\"; flock --exclusive 9 && exec sleep 60")
            .arg(lock.path())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("flock is installed");
        // Wait until the child holds it.
        let until = Instant::now() + Duration::from_secs(10);
        while FileRunLock::peek(project).unwrap() == Peek::Free {
            assert!(Instant::now() < until, "the child never took the lock");
            std::thread::sleep(Duration::from_millis(10));
        }
        OtherOwner(child)
    }
}

impl Drop for OtherOwner {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The page

#[test]
fn the_page_carries_a_policy_header_with_frame_ancestors() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200);
    let policy = reply
        .header("content-security-policy")
        .expect("a CSP header");
    assert!(policy.contains("frame-ancestors 'none'"), "{policy}");
    assert!(policy.contains("default-src 'self'"), "{policy}");
    assert_eq!(reply.header("x-konductor-api"), Some("1"));
    assert_eq!(reply.header("cache-control"), Some("no-store"));
    assert!(reply.header("set-cookie").is_none());
    assert!(reply.header("access-control-allow-origin").is_none());
}

#[test]
fn the_page_serves_its_files_and_nothing_outside_its_folder() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    assert_eq!(call(&f, "GET", "/assets/app.js", None).status, 200);
    for path in [
        "/../canvas-outside.txt",
        "/%2e%2e/canvas-outside.txt",
        "/assets/../../canvas-outside.txt",
        "/assets/missing.js",
    ] {
        assert_eq!(call(&f, "GET", path, None).status, 404, "{path}");
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Guards, in the order of the contract

#[test]
fn a_wrong_host_gets_forbidden_host_before_anything_else() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for host in [
        "evil.example",
        "127.0.0.1",
        "127.0.0.1.evil.example:80",
        "localhost:1",
    ] {
        let reply = call_with(&f, "GET", "/api/workflow", None, &|n, v| {
            if n == "Host" {
                Some(host.to_string())
            } else {
                Some(v)
            }
        });
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (403, "forbidden_host"),
            "{host}"
        );
        // The answer holds nothing about the workflow.
        assert!(!reply.body.contains("hello"));
    }
    // Host comes before the path and the method.
    let reply = call_with(&f, "DELETE", "/nowhere", None, &|n, v| {
        if n == "Host" {
            Some("evil".into())
        } else {
            Some(v)
        }
    });
    assert_eq!(reply.code(), "forbidden_host");
    // A request with no Host at all.
    let reply = raw(f.port, b"GET /api/workflow HTTP/1.1\r\n\r\n");
    assert_eq!(reply.code(), "forbidden_host");
}

#[test]
fn the_checks_run_in_the_order_the_contract_gives() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let no_token = |n: &str, v: String| if n == "Authorization" { None } else { Some(v) };
    // Path before method, method before origin.
    assert_eq!(call(&f, "GET", "/api/nothing", None).code(), "not_found");
    let reply = call(&f, "DELETE", "/api/workflow", None);
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (405, "method_not_allowed")
    );
    assert_eq!(reply.header("allow"), Some("GET, PUT"));
    assert_eq!(
        call(&f, "PUT", "/api/run", None).header("allow"),
        Some("POST")
    );
    let foreign = |n: &str, v: String| match n {
        "Origin" => Some("http://evil.example".to_string()),
        "Authorization" => None,
        _ => Some(v),
    };
    // Origin before the token.
    assert_eq!(
        call_with(&f, "PUT", "/api/workflow", Some("{}"), &foreign).code(),
        "forbidden_origin"
    );
    assert_eq!(
        call_with(&f, "GET", "/api/workflow", None, &no_token).code(),
        "unauthorized"
    );
    // Token before content type, content type before size, size before shape.
    let bad_type = |n: &str, v: String| match n {
        "Content-Type" => Some("text/plain".to_string()),
        "Authorization" => None,
        _ => Some(v),
    };
    assert_eq!(
        call_with(&f, "POST", "/api/validate", Some("{}"), &bad_type).code(),
        "unauthorized"
    );
    let bad_type = |n: &str, v: String| {
        if n == "Content-Type" {
            Some("text/plain".to_string())
        } else {
            Some(v)
        }
    };
    assert_eq!(
        call_with(
            &f,
            "POST",
            "/api/validate",
            Some("x".repeat(2 << 20).as_str()),
            &bad_type
        )
        .code(),
        "bad_request"
    );
    assert_eq!(
        call(&f, "POST", "/api/validate", Some(&"x".repeat(2 << 20))).code(),
        "too_large"
    );
    assert_eq!(
        call(&f, "POST", "/api/validate", Some("not json")).code(),
        "bad_request"
    );
    // Shape before name, name before the root, the root before base_hash, base_hash before the text.
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some("{\"text\":1,\"base_hash\":null}")
        )
        .code(),
        "bad_request"
    );
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some("{\"name\":\"Bad_Name\",\"text\":\"x\",\"base_hash\":\"zz\"}")
        )
        .code(),
        "bad_name"
    );
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some("{\"name\":\"other\",\"text\":\"x\",\"base_hash\":\"zz\"}")
        )
        .code(),
        "read_only_workflow"
    );
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some("{\"text\":\"x\",\"base_hash\":\"zz\"}")
        )
        .code(),
        "bad_hash"
    );
    let big = "a".repeat(262_145);
    assert_eq!(
        call(&f, "PUT", "/api/workflow", Some(&save_body(&big, None))).code(),
        "too_large"
    );
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some(&save_body("not: [valid", None))
        )
        .code(),
        "invalid_workflow"
    );
}

#[test]
fn a_body_over_one_mebibyte_is_refused_with_too_large() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let body = format!("{{\"text\":\"{}\"}}", "a".repeat(1_048_576));
    let reply = call(&f, "POST", "/api/validate", Some(&body));
    assert_eq!((reply.status, reply.code().as_str()), (413, "too_large"));
    // A body under the limit whose text is over the limit of the text (262,144 bytes) is `too_large` as well.
    assert_eq!(
        call(
            &f,
            "POST",
            "/api/validate",
            Some(&format!("{{\"text\":\"{}\"}}", "a".repeat(262_145)))
        )
        .code(),
        "too_large"
    );
}

/// The answer to a `HEAD` has the headers of the answer to a `GET` and no body: a client that reads a body after it
/// would take the next bytes for a new answer.
#[test]
fn the_answer_to_a_head_request_has_no_body() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let request = format!(
        "HEAD /api/workflow HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        f.port
    );
    let reply = raw(f.port, request.as_bytes());
    assert_eq!(reply.status, 405);
    assert_eq!(reply.header("Allow"), Some("GET, PUT"));
    assert!(reply.header("Content-Length").is_some_and(|n| n != "0"));
    assert_eq!(reply.body, "");
}

/// The limit is 1,048,576 bytes: a body of exactly that size is read and fails as a body that is not JSON, and one byte
/// more is `too_large` before it is read.
#[test]
fn the_body_limit_is_exactly_one_mebibyte() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let at_the_limit = "x".repeat(1_048_576);
    let reply = call(&f, "POST", "/api/validate", Some(&at_the_limit));
    assert_eq!((reply.status, reply.code().as_str()), (400, "bad_request"));
    let over = "x".repeat(1_048_577);
    let reply = call(&f, "POST", "/api/validate", Some(&over));
    assert_eq!((reply.status, reply.code().as_str()), (413, "too_large"));
}

#[test]
fn a_request_line_or_headers_over_their_caps_are_refused() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let long = format!(
        "GET /{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        "a".repeat(9000),
        f.port
    );
    assert_eq!(raw(f.port, long.as_bytes()).code(), "bad_request");
    let many: String = (0..70).map(|i| format!("X-H{i}: v\r\n")).collect();
    let req = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{many}\r\n", f.port);
    assert_eq!(raw(f.port, req.as_bytes()).code(), "bad_request");
    let wide = format!(
        "GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Big: {}\r\n\r\n",
        f.port,
        "a".repeat(40_000)
    );
    assert_eq!(raw(f.port, wide.as_bytes()).code(), "bad_request");
    let chunked = format!("POST /api/session HTTP/1.1\r\nHost: 127.0.0.1:{0}\r\nOrigin: http://127.0.0.1:{0}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n", f.port);
    assert_eq!(raw(f.port, chunked.as_bytes()).code(), "bad_request");
    assert_eq!(raw(f.port, b"nonsense\r\n\r\n").code(), "bad_request");
}

#[test]
fn the_server_listens_on_the_loopback_address_only() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let listing = Command::new("ss").args(["-ltnH"]).output();
    if let Ok(out) = listing {
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        let mine: Vec<&str> = text
            .lines()
            .filter(|l| l.contains(&format!(":{}", f.port)))
            .collect();
        assert!(!mine.is_empty(), "{text}");
        assert!(
            mine.iter()
                .all(|l| l.contains(&format!("127.0.0.1:{}", f.port))),
            "{mine:?}"
        );
    }
}

#[test]
fn idle_sockets_cannot_hold_the_connection_cap() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    // As many connections as the cap, each one open and silent.
    let idle: Vec<TcpStream> = (0..workflow_adapters::canvas::MAX_CONNECTIONS)
        .map(|_| TcpStream::connect(("127.0.0.1", f.port)).unwrap())
        .collect();
    // The next one takes the place of the oldest silent one, and is answered.
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    // The oldest silent connection was closed, so it reads the end of the stream and not a timeout.
    let mut oldest = &idle[0];
    oldest
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut byte = [0u8; 1];
    assert!(matches!(oldest.read(&mut byte), Ok(0) | Err(_)));
}

/// Sends the start of a request that is never finished, so the connection has sent a byte and stays open.
fn open_with_a_byte(port: u16) -> TcpStream {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.write_all(b"G").unwrap();
    stream
}

/// Whether the server has closed `stream`: it reads the end of the stream and not a timeout.
fn closed_by_the_server(stream: &TcpStream) -> bool {
    let mut stream = stream;
    stream
        .set_read_timeout(Some(Duration::from_millis(300)))
        .unwrap();
    let mut byte = [0u8; 1];
    matches!(stream.read(&mut byte), Ok(0))
        || matches!(
            stream.read(&mut byte),
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset
        )
}

/// How long a test waits for something that the server does. It is a ceiling for a loaded machine and not a duration
/// that the test depends on: a wait ends as soon as its condition is true.
const CEILING: Duration = Duration::from_secs(30);

/// Polls `condition` until it is true, and fails the test with `what` after [`CEILING`].
fn wait_until(what: &str, mut condition: impl FnMut() -> bool) {
    let until = Instant::now() + CEILING;
    while !condition() {
        assert!(Instant::now() < until, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Whether the server has read everything that `client` has sent: on Linux, the receive queue of the server's end of
/// the connection is empty (loopback delivers a write at once, so a queue that is empty means the server read it).
/// `None` where the connection table cannot be read.
fn server_has_read_all(client: &TcpStream, server_port: u16) -> Option<bool> {
    let client_port = client.local_addr().ok()?.port();
    let table = std::fs::read_to_string("/proc/net/tcp").ok()?;
    table.lines().skip(1).find_map(|line| {
        let mut fields = line.split_whitespace();
        let local = fields.nth(1)?;
        let remote = fields.next()?;
        let _state = fields.next()?;
        let queues = fields.next()?;
        let port_of = |address: &str| u16::from_str_radix(address.rsplit(':').next()?, 16).ok();
        if port_of(local)? != server_port || port_of(remote)? != client_port {
            return None;
        }
        let received = u32::from_str_radix(queues.split(':').nth(1)?, 16).ok()?;
        Some(received == 0)
    })
}

/// Waits until the server has read what `client` sent, so that the connection has moved on from reading its head.
/// Where that cannot be seen, it waits half a second, as it did before.
fn wait_until_the_server_has_read(client: &TcpStream, server_port: u16) {
    if server_has_read_all(client, server_port).is_none() {
        std::thread::sleep(Duration::from_millis(500));
        return;
    }
    wait_until("the server to read what was sent", || {
        server_has_read_all(client, server_port) == Some(true)
    });
}

#[test]
fn connections_that_sent_a_byte_cannot_hold_the_connection_cap() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    // As many connections as the cap, each one with a byte sent and nothing more.
    let held: Vec<TcpStream> = (0..workflow_adapters::canvas::MAX_CONNECTIONS)
        .map(|_| open_with_a_byte(f.port))
        .collect();
    let asked = Instant::now();
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(
        asked.elapsed() < Duration::from_secs(2),
        "{:?}",
        asked.elapsed()
    );
    assert!(closed_by_the_server(&held[0]), "the oldest one is closed");
}

#[test]
fn clients_that_never_read_a_large_answer_cannot_hold_the_connection_cap() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    f._page.write("big.bin", &vec![b'x'; 4_000_000]);
    let request = format!(
        "GET /big.bin HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        f.port
    );
    // One more client than the cap, each asking for the large file and reading none of it.
    let readers: Vec<TcpStream> = (0..=workflow_adapters::canvas::MAX_CONNECTIONS)
        .map(|_| {
            let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
            stream.write_all(request.as_bytes()).unwrap();
            stream
        })
        .collect();
    let asked = Instant::now();
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(
        asked.elapsed() < Duration::from_secs(2),
        "{:?}",
        asked.elapsed()
    );
    drop(readers);
}

/// A request whose body has only begun to arrive: the head is complete and `first` bytes of the body are sent.
fn begin_upload(f: &Fixture, body: &str, first: usize) -> TcpStream {
    let head = format!(
        "POST /api/validate HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {length}\r\n\r\n",
        port = f.port,
        token = f.token.as_deref().unwrap(),
        length = body.len()
    );
    let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(&body.as_bytes()[..first]).unwrap();
    stream
}

/// Sends the rest of the body and reads the answer to the end.
fn finish_upload(mut stream: TcpStream, body: &str, first: usize) -> Option<u16> {
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream.write_all(&body.as_bytes()[first..]).ok()?;
    let mut bytes = Vec::new();
    let _ = stream.read_to_end(&mut bytes);
    String::from_utf8_lossy(&bytes)
        .split(' ')
        .nth(1)
        .and_then(|status| status.parse().ok())
}

fn validate_body() -> String {
    let mut body = Json::object();
    body.insert("text", Json::str(HELLO));
    body.compact()
}

/// A request that is half sent is not closed to make room, however many connections come after it: a client that sends
/// a large save slowly would otherwise never finish it.
#[test]
fn a_slow_honest_upload_survives_a_churn_of_one_byte_sockets() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let body = validate_body();
    let first = body.len() / 2;
    let upload = begin_upload(&f, &body, first);
    // The upload is the oldest connection that has not passed the token check, so it is the one that would be closed
    // first if the churn came before the server had read its head. Wait until it has.
    wait_until_the_server_has_read(&upload, f.port);
    // Many more connections than the cap, each one with a byte sent, so each one is closed for the next.
    let churn: Vec<TcpStream> = (0..120).map(|_| open_with_a_byte(f.port)).collect();
    // The server takes the connections one after another. Each one beyond the cap closes the oldest, so all but the last 31 are
    // closed when it has taken all 120 (the upload and 31 of them fit). Wait for the last of them, which is what the old pause
    // stood for.
    wait_until("the server to take all the connections", || {
        closed_by_the_server(&churn[120 - (workflow_adapters::canvas::MAX_CONNECTIONS - 1) - 1])
    });
    assert_eq!(finish_upload(upload, &body, first), Some(200));
    drop(churn);
}

/// A connection that is still reading its head is closed before one that is reading its body, and the oldest of them
/// first.
#[test]
fn a_full_server_closes_a_head_before_a_body() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let body = validate_body();
    let first = body.len() / 2;
    // The upload is the oldest connection, and 31 connections with a byte sent come after it: the table is full.
    let upload = begin_upload(&f, &body, first);
    let heads: Vec<TcpStream> = (0..31).map(|_| open_with_a_byte(f.port)).collect();
    std::thread::sleep(Duration::from_millis(100));
    let newcomer = open_with_a_byte(f.port);
    std::thread::sleep(Duration::from_millis(200));
    assert!(closed_by_the_server(&heads[0]), "the oldest head is closed");
    assert!(!closed_by_the_server(&heads[1]), "and only that one");
    assert_eq!(finish_upload(upload, &body, first), Some(200));
    drop((heads, newcomer));
}

/// A request to `POST /api/session` that has sent its head and a part of its body: the body is read before there is any
/// token to check, so a stranger can hold a connection this way for as long as the body deadline lets it.
fn stalled_session(port: u16) -> TcpStream {
    let head = format!(
        "POST /api/session HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{{\"code\"",
    );
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.write_all(head.as_bytes()).unwrap();
    stream
}

/// A `GET /api/workflow` whose head arrives in two pieces, a little apart, as from a slow network: for that long the
/// connection is new and has no token checked. Answers the status.
fn get_workflow_with_a_slow_head(f: &Fixture) -> u16 {
    let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let first = format!(
        "GET /api/workflow HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n",
        f.port
    );
    let rest = format!(
        "Authorization: Bearer {}\r\n\r\n",
        f.token.as_deref().unwrap()
    );
    let _ = stream.write_all(first.as_bytes());
    std::thread::sleep(Duration::from_millis(40));
    let _ = stream.write_all(rest.as_bytes());
    let mut bytes = Vec::new();
    let _ = stream.read_to_end(&mut bytes);
    String::from_utf8_lossy(&bytes)
        .split(' ')
        .nth(1)
        .and_then(|status| status.parse().ok())
        .unwrap_or(0)
}

/// Sockets that stall a session body, arriving all the time, do not keep an honest call from being answered: the call
/// that has just arrived is not the one that makes room, because older connections that have passed no token check
/// are closed first. An attacker that opens one every 10 ms lands in the head of an honest call every time, so a rule
/// that closes the newest connection when the others are stalled bodies loses calls here.
#[test]
fn an_honest_call_is_answered_while_sockets_with_a_stalled_session_body_keep_arriving() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let stop = AtomicBool::new(false);
    /// Stops the attacker when the test ends, however it ends, so that a failed assertion does not wait for it.
    struct StopOnDrop<'a>(&'a AtomicBool);
    impl Drop for StopOnDrop<'_> {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
    std::thread::scope(|scope| {
        let _stopper = StopOnDrop(&stop);
        let attacker = scope.spawn(|| {
            let mut held: Vec<TcpStream> = (0..31).map(|_| stalled_session(f.port)).collect();
            while !stop.load(Ordering::SeqCst) {
                held.push(stalled_session(f.port));
                std::thread::sleep(Duration::from_millis(10));
            }
            held.len()
        });
        std::thread::sleep(Duration::from_millis(200));
        for round in 0..50 {
            assert_eq!(get_workflow_with_a_slow_head(&f), 200, "call {round}");
        }
        stop.store(true, Ordering::SeqCst);
        // About a hundred a second came in while the calls were made.
        assert!(attacker.join().unwrap() > 100);
    });
}

/// An honest upload with a token is not cut by stalled session bodies that keep arriving and fill the table over and
/// over for as long as the upload lasts, since only the ones with no token are closed to make room.
#[test]
fn a_slow_honest_upload_survives_a_churn_of_stalled_session_bodies_too() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let body = validate_body();
    let first = body.len() / 2;
    let upload = begin_upload(&f, &body, first);
    let mut churn: Vec<TcpStream> = Vec::new();
    for _ in 0..80 {
        churn.push(stalled_session(f.port));
        std::thread::sleep(Duration::from_millis(25));
    }
    assert_eq!(finish_upload(upload, &body, first), Some(200));
    drop(churn);
}

/// A fixture whose run start waits for the test, signed in. `release` lets one waiting start go on.
fn gated_fixture() -> (Fixture, mpsc::Sender<()>) {
    let (release, gate) = mpsc::channel();
    let mut f = build_fixture(None, None, Some(Arc::new(Mutex::new(gate))));
    let reply = call(
        &f,
        "POST",
        "/api/session",
        Some(&format!("{{\"code\":\"{CODE}\"}}")),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    f.token = reply
        .json()
        .get("token")
        .and_then(Json::as_str)
        .map(str::to_string);
    (f, release)
}

/// A request that is at work is not closed to make room, however many connections come after it, and its answer
/// arrives.
#[test]
fn a_request_at_work_is_not_cut_when_more_connections_arrive_and_still_gets_its_answer() {
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    std::thread::scope(|scope| {
        let working = scope.spawn(|| call(&f, "POST", "/api/run", Some(run_body())));
        // The start is inside the entry now, and the request is at work.
        wait_until("the request to be at work", || {
            f.entry.entered.load(Ordering::SeqCst) == 1
        });
        let churn: Vec<TcpStream> = (0..40).map(|_| open_with_a_byte(f.port)).collect();
        std::thread::sleep(Duration::from_millis(300));
        release.send(()).unwrap();
        let reply = working.join().unwrap();
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "trust_required"),
            "{}",
            reply.body
        );
        drop(churn);
    });
}

/// With every connection at work, there is nothing to close, and the next connection is refused at once.
#[test]
fn when_every_connection_is_at_work_the_next_one_is_closed() {
    use workflow_adapters::canvas::MAX_CONNECTIONS;
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    // One request at a time. A connection that has not yet passed the token check can be closed to make room, and on a
    // loaded machine a slow thread would lose its place, so each request is sent when the one before it has been read
    // by the server. The first one is inside the entry, which waits at the gate. The others wait for the lock that
    // a start holds, and nothing outside the server shows that they have reached it: after the last one has been
    // read they get a fixed settling pause for that. The assertion below needs the 32 to be past the token check, so
    // the pause is a time the test depends on, and a longer one only makes it safer.
    let request = run_request(&f);
    let mut workers = Vec::new();
    for _ in 0..MAX_CONNECTIONS {
        let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        wait_until_the_server_has_read(&stream, f.port);
        workers.push(stream);
    }
    wait_until("the first request to be at work", || {
        f.entry.entered.load(Ordering::SeqCst) >= 1
    });
    std::thread::sleep(Duration::from_millis(500));
    let request = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", f.port);
    let refused = raw(f.port, request.as_bytes());
    assert_eq!(refused.status, 0, "the 33rd connection gets no answer");
    for _ in 0..MAX_CONNECTIONS {
        release.send(()).unwrap();
    }
    for worker in workers {
        assert_eq!(finish_upload(worker, "", 0), Some(409));
    }
    // With the work done there is room again.
    assert_eq!(call(&f, "GET", "/", None).status, 200);
}

/// A connection that has been answered and is only being drained is not at work: it goes back to being one that can be
/// closed. Thirty-two clients that send a request with a wrong token and a large body, and then read nothing, are
/// answered at once and drained for up to five seconds; they must not keep the next connection out for that time.
#[test]
fn connections_that_are_only_being_drained_do_not_keep_the_next_one_out() {
    use workflow_adapters::canvas::MAX_CONNECTIONS;
    let _serial = one_at_a_time();
    let f = fixture(None);
    let request = format!(
        "PUT /api/workflow HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nAuthorization: Bearer wrong\r\nContent-Length: 5000000\r\n\r\n",
        port = f.port
    );
    let drained: Vec<TcpStream> = (0..MAX_CONNECTIONS)
        .map(|_| {
            let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
            stream.write_all(request.as_bytes()).unwrap();
            stream.write_all(&vec![b'x'; 100_000]).unwrap();
            stream
        })
        .collect();
    // Each was answered with 401 before its body was read, and the server now reads and drops what it sends.
    std::thread::sleep(Duration::from_millis(500));
    let asked = Instant::now();
    let reply = call(&f, "GET", "/", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(
        asked.elapsed() < Duration::from_secs(2),
        "{:?}",
        asked.elapsed()
    );
    drop(drained);
}

/// A connection that sends nothing is given up on at the first-byte time, with no other connection to make room.
#[test]
fn a_connection_that_sends_nothing_is_closed_at_the_first_byte_time() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(4)))
        .unwrap();
    let started = Instant::now();
    let mut byte = [0u8; 1];
    assert!(matches!((&stream).read(&mut byte), Ok(0)));
    assert!(
        started.elapsed() < Duration::from_millis(2600),
        "{:?}",
        started.elapsed()
    );
}

/// A head that is begun and not finished is given up on at the head time, which is later than the first-byte time.
#[test]
fn a_head_that_stops_is_closed_at_the_head_time() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let mut stream = TcpStream::connect(("127.0.0.1", f.port)).unwrap();
    stream.write_all(b"GET / HT").unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(8)))
        .unwrap();
    let started = Instant::now();
    let mut byte = [0u8; 1];
    assert!(matches!(stream.read(&mut byte), Ok(0)));
    let took = started.elapsed();
    assert!(
        took > Duration::from_secs(3) && took < Duration::from_secs(6),
        "{took:?}"
    );
}

/// The cap is 32: the 32nd silent connection is kept, and the 33rd closes the first. The timeouts are the numbers the
/// documents give.
#[test]
fn the_connection_cap_is_thirty_two_and_the_thirty_third_closes_the_first() {
    use workflow_adapters::canvas::{
        DRAIN_TIMEOUT, FIRST_BYTE_TIMEOUT, HEAD_TIMEOUT, MAX_CONNECTIONS, REQUEST_TIMEOUT,
        WRITE_CHUNK_BYTES, WRITE_TIMEOUT, YOUNG_GRACE,
    };
    assert_eq!(MAX_CONNECTIONS, 32);
    assert_eq!(DRAIN_TIMEOUT, Duration::from_secs(5));
    assert_eq!(WRITE_CHUNK_BYTES, 64 * 1024);
    assert_eq!(YOUNG_GRACE, Duration::from_secs(1));
    assert_eq!(FIRST_BYTE_TIMEOUT, Duration::from_secs(2));
    assert_eq!(HEAD_TIMEOUT, Duration::from_secs(5));
    assert_eq!(REQUEST_TIMEOUT, Duration::from_secs(15));
    assert_eq!(WRITE_TIMEOUT, Duration::from_secs(15));
    let _serial = one_at_a_time();
    let f = fixture(None);
    // Silent connections are closed after two seconds, so the whole test stays well inside that.
    let mut held: Vec<TcpStream> = (0..32)
        .map(|_| TcpStream::connect(("127.0.0.1", f.port)).unwrap())
        .collect();
    std::thread::sleep(Duration::from_millis(200));
    assert!(!closed_by_the_server(&held[0]), "32 connections fit");
    held.push(TcpStream::connect(("127.0.0.1", f.port)).unwrap());
    std::thread::sleep(Duration::from_millis(200));
    assert!(closed_by_the_server(&held[0]), "the 33rd closes the first");
    assert!(!closed_by_the_server(&held[1]), "and only the first");
}

// ---------------------------------------------------------------------------------------------------------------
// Session

/// The session reply has the fields of the contract's `SessionResponse` and no other. A field that a later contract
/// adds is added here with the code that fills it.
#[test]
fn the_session_reply_holds_only_the_fields_the_contract_names() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let body = format!("{{\"code\":\"{CODE}\"}}");
    let reply = call(&f, "POST", "/api/session", Some(&body)).json();
    let Json::Object(fields) = reply else {
        panic!("the session reply is not an object");
    };
    let names: Vec<&str> = fields.keys().map(String::as_str).collect();
    assert_eq!(
        names,
        [
            "api_version",
            "capabilities",
            "harness",
            "konductor_version",
            "limits",
            "project_root",
            "root",
            "token"
        ]
    );
}

#[test]
fn the_launch_code_works_once_and_a_wrong_one_does_not() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let body = |code: &str| format!("{{\"code\":\"{code}\"}}");
    assert_eq!(
        call(&f, "POST", "/api/session", Some(&body("wrong"))).code(),
        "invalid_code"
    );
    let first = call(&f, "POST", "/api/session", Some(&body(CODE)));
    assert_eq!(first.status, 200);
    let json = first.json();
    assert_eq!(json.get("root").and_then(Json::as_str), Some("hello"));
    assert_eq!(json.get("harness").and_then(Json::as_str), Some("fake"));
    assert_eq!(json.get("api_version").and_then(Json::as_u64), Some(1));
    assert_eq!(json.get("token").and_then(Json::as_str).unwrap().len(), 64);
    assert_eq!(
        call(&f, "POST", "/api/session", Some(&body(CODE))).code(),
        "invalid_code"
    );
    assert_eq!(
        call(
            &f,
            "POST",
            "/api/session",
            Some("{\"code\":\"x\",\"extra\":1}")
        )
        .code(),
        "bad_request"
    );
}

/// The session of a fresh server, and a fixture that holds its token.
fn session_of(f: &mut Fixture) -> Json {
    let session = call(
        f,
        "POST",
        "/api/session",
        Some(&format!("{{\"code\":\"{CODE}\"}}")),
    );
    assert_eq!(session.status, 200, "{}", session.body);
    let json = session.json();
    f.token = json.get("token").and_then(Json::as_str).map(str::to_string);
    json
}

#[test]
fn the_session_says_which_server_it_is_what_it_serves_and_its_limits() {
    let _serial = one_at_a_time();
    let mut f = fixture(None);
    let json = session_of(&mut f);
    assert_eq!(
        json.get("konductor_version").and_then(Json::as_str),
        Some("1.2.3-test")
    );
    let limits = json.get("limits").expect("limits");
    let limit = |key: &str| limits.get(key).and_then(Json::as_u64);
    assert_eq!(limit("text_bytes"), Some(262_144));
    assert_eq!(limit("stages"), Some(40));
    assert_eq!(limit("outcome_chars"), Some(300));
    assert_eq!(limit("prompt_chars"), Some(32_768));
    assert_eq!(limit("goal_chars"), Some(2048));
}

/// What the server answers on each operation of the contract that it serves, with the method and path.
const SERVED: [(&str, &str, &str); 20] = [
    ("createSession", "POST", "/api/session"),
    ("getWorkflow", "GET", "/api/workflow"),
    ("saveWorkflow", "PUT", "/api/workflow"),
    ("checkWorkflow", "POST", "/api/validate"),
    ("createWorkflow", "POST", "/api/workflows"),
    ("startRun", "POST", "/api/run"),
    ("getRun", "GET", "/api/runs/20261024-0412-a7b3c"),
    (
        "getRunEvents",
        "GET",
        "/api/runs/20261024-0412-a7b3c/events",
    ),
    (
        "getRunWorkflow",
        "GET",
        "/api/runs/20261024-0412-a7b3c/workflow",
    ),
    ("stopRun", "POST", "/api/runs/20261024-0412-a7b3c/stop"),
    (
        "getStageOutput",
        "GET",
        "/api/runs/20261024-0412-a7b3c/stages/write/output",
    ),
    ("resumeRun", "POST", "/api/runs/20261024-0412-a7b3c/resume"),
    (
        "sendStageInput",
        "POST",
        "/api/runs/20261024-0412-a7b3c/stages/write/input",
    ),
    ("listAgents", "GET", "/api/agents"),
    ("listRuns", "GET", "/api/runs"),
    ("listLibrary", "GET", "/api/library"),
    ("getLibraryWorkflow", "GET", "/api/library/library%2Fabsent"),
    (
        "copyLibraryWorkflow",
        "POST",
        "/api/library/library%2Fabsent/copy",
    ),
    ("listWorkflows", "GET", "/api/workflows"),
    ("openWorkflow", "POST", "/api/workflow/open"),
];

#[test]
fn the_capabilities_are_the_operations_that_the_server_answers_and_no_others() {
    let _serial = one_at_a_time();
    let mut f = fixture(None);
    let json = session_of(&mut f);
    let mut listed: Vec<&str> = json
        .get("capabilities")
        .and_then(Json::as_array)
        .expect("capabilities")
        .iter()
        .map(|id| id.as_str().expect("an operationId"))
        .collect();
    listed.sort_unstable();
    let mut served: Vec<&str> = SERVED.iter().map(|(id, _, _)| *id).collect();
    served.push("startLibraryRun");
    served.sort_unstable();
    assert_eq!(listed, served);
    for (id, method, path) in SERVED {
        let answer = call(&f, method, path, Some("{}"));
        // A run id that no run has is a 404 `not_found` of the operation itself, as is the reply to no body.
        assert_ne!(answer.status, 405, "{id} takes {method}");
        assert_ne!(answer.status, 401, "{id} is behind the token it was given");
    }
}

/// The agents of the contract's example for `listAgents`, as `(id, summary)`. The contract file is the one that the
/// Designer and the stub are checked against, so a list that matches it matches them.
fn contract_agents() -> Vec<(String, String)> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/openapi.yaml");
    let text = fs::read_to_string(path).expect("the contract is in the repository");
    let after = text
        .split("operationId: listAgents")
        .nth(1)
        .expect("the contract has listAgents");
    let example = after
        .split("example:\n")
        .nth(1)
        .and_then(|rest| rest.split("'401':").next())
        .expect("listAgents has an example");
    let mut agents = Vec::new();
    let mut id = None;
    for line in example.lines().map(str::trim) {
        if let Some(found) = line.strip_prefix("- id: ") {
            id = Some(found.to_string());
        } else if let (Some(summary), Some(id)) = (line.strip_prefix("summary: "), id.take()) {
            agents.push((id, summary.to_string()));
        }
    }
    agents
}

#[test]
fn listagents_gives_the_agents_of_the_contract_example() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let json = call(&f, "GET", "/api/agents", None).json();
    let text = |agent: &Json, key: &str| agent.get(key).and_then(Json::as_str).unwrap().to_string();
    let got: Vec<(String, String)> = json
        .get("agents")
        .and_then(Json::as_array)
        .expect("agents")
        .iter()
        .map(|agent| (text(agent, "id"), text(agent, "summary")))
        .collect();
    let want = contract_agents();
    assert_eq!(want.len(), 8, "the example was read: {want:?}");
    assert_eq!(got, want);
}

#[test]
fn listagents_gives_the_specialist_agents_in_the_order_of_their_ids() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let reply = call(&f, "GET", "/api/agents", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.header("x-konductor-api"), Some("1"));
    let json = reply.json();
    let agents = json.get("agents").and_then(Json::as_array).expect("agents");
    let ids: Vec<&str> = agents
        .iter()
        .map(|agent| agent.get("id").and_then(Json::as_str).unwrap())
        .collect();
    assert_eq!(
        ids,
        [
            "k-architect",
            "k-browser",
            "k-developer",
            "k-media-analyzer",
            "k-product-manager",
            "k-quality-assurance",
            "k-researcher",
            "k-tpm"
        ]
    );
    let mut sorted = ids.clone();
    sorted.sort_unstable();
    assert_eq!(ids, sorted, "in the order of the ids");
    for agent in agents {
        let id = agent.get("id").and_then(Json::as_str).unwrap();
        let summary = agent.get("summary").and_then(Json::as_str).unwrap();
        assert!(workflow_core::rules::is_name(id), "{id} is a name");
        assert!(
            (1..=120).contains(&summary.chars().count()),
            "{id} has a line of 1 to 120 characters"
        );
    }
    // An orchestrator is not an agent that a stage can name.
    assert!(!ids
        .iter()
        .any(|id| id.contains("orchestrator") || *id == "konductor"));
}

/// A list that needs the token, its own Host and a GET, as every other call does.
fn assert_list_is_guarded(f: &Fixture, path: &str) {
    let no_token = |n: &str, v: String| if n == "Authorization" { None } else { Some(v) };
    let bad_host = |n: &str, v: String| {
        if n == "Host" {
            Some("evil.example".to_string())
        } else {
            Some(v)
        }
    };
    assert_eq!(
        call_with(f, "GET", path, None, &no_token).code(),
        "unauthorized",
        "{path}"
    );
    assert_eq!(
        call_with(f, "GET", path, None, &bad_host).code(),
        "forbidden_host",
        "{path}"
    );
    let post = call(f, "POST", path, Some("{}"));
    assert_eq!(post.code(), "method_not_allowed", "{path}");
    assert_eq!(post.header("allow"), Some("GET"), "{path}");
}

#[test]
fn the_lists_take_the_token_and_a_get_like_every_other_call() {
    let _serial = one_at_a_time();
    let f = signed_in();
    assert_list_is_guarded(&f, "/api/agents");
    assert_list_is_guarded(&f, "/api/runs");
}

#[test]
fn a_call_with_a_wrong_or_missing_token_is_unauthorized_and_the_answer_holds_no_secret() {
    let _serial = one_at_a_time();
    let mut f = signed_in();
    let token = f.token.clone().unwrap();
    f.token = Some("0".repeat(64));
    let reply = call(&f, "GET", "/api/workflow", None);
    assert_eq!((reply.status, reply.code().as_str()), (401, "unauthorized"));
    assert!(!reply.body.contains(&token) && !reply.body.contains(CODE));
    f.token = None;
    assert_eq!(
        call(&f, "GET", "/api/workflow", None).code(),
        "unauthorized"
    );
}

// ---------------------------------------------------------------------------------------------------------------
// Workflow

#[test]
fn getworkflow_returns_the_text_the_hash_and_the_view() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let reply = call(&f, "GET", "/api/workflow", None);
    assert_eq!(reply.status, 200);
    let json = reply.json();
    assert_eq!(json.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(
        json.get("hash").and_then(Json::as_str),
        Some(sha256_hex(HELLO.as_bytes()).as_str())
    );
    assert_eq!(json.get("read_only"), Some(&Json::Bool(false)));
    let view = json.get("view").unwrap();
    assert_eq!(view.get("name").and_then(Json::as_str), Some("hello"));
    assert!(
        view.get("params").is_none(),
        "a key the file leaves out is left out"
    );
    assert_eq!(
        view.get("stages")
            .and_then(Json::as_array)
            .map(<[Json]>::len),
        Some(2)
    );
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=hello", None).status,
        200
    );
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=other", None).code(),
        "not_found"
    );
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=Bad_Name", None).code(),
        "bad_name"
    );
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=hello&name=hello", None).code(),
        "bad_name"
    );
}

/// The keys of the `agent` kind in the answer, as `(key, type, required)`.
fn agent_fields(json: &Json) -> Vec<(String, String, bool)> {
    json.get("stage_fields")
        .and_then(|fields| fields.get("agent"))
        .and_then(Json::as_array)
        .expect("stage_fields has the agent kind")
        .iter()
        .map(|field| {
            (
                field.get("key").and_then(Json::as_str).unwrap().to_string(),
                field
                    .get("type")
                    .and_then(Json::as_str)
                    .unwrap()
                    .to_string(),
                field.get("required") == Some(&Json::Bool(true)),
            )
        })
        .collect()
}

/// The `stage_fields` of the contract's first example for `getWorkflow`, read from the contract file as a value. The
/// block is plain: a list of fields, each a few `key: value` lines, with a string, a number, a boolean or a list of
/// words for a value.
fn contract_stage_fields() -> Json {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/openapi.yaml");
    let text = fs::read_to_string(path).expect("the contract is in the repository");
    let block = text
        .split("                    stage_fields:\n")
        .nth(1)
        .expect("the contract has an example with stage_fields");
    let mut fields: Vec<Json> = Vec::new();
    for line in block.lines() {
        let indent = line.len() - line.trim_start().len();
        if indent < 22 {
            break;
        }
        let line = line.trim();
        if line == "agent:" {
            continue;
        }
        let (key, value) = match line.strip_prefix("- ") {
            Some(first) => {
                fields.push(Json::object());
                first.split_once(": ").expect("a key and a value")
            }
            None => line.split_once(": ").expect("a key and a value"),
        };
        let value = if let Some(list) = value.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
            Json::Array(list.split(", ").map(Json::str).collect())
        } else if let Some(quoted) = value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
            Json::str(quoted)
        } else if value == "true" || value == "false" {
            Json::Bool(value == "true")
        } else if let Ok(number) = value.parse::<usize>() {
            Json::number(number)
        } else {
            Json::str(value)
        };
        if let Some(Json::Object(map)) = fields.last_mut() {
            map.insert(key.to_string(), value);
        }
    }
    let mut kinds = Json::object();
    kinds.insert("agent", Json::Array(fields));
    kinds
}

#[test]
fn getworkflow_says_which_keys_of_a_stage_a_client_may_edit_and_what_each_takes() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let json = call(&f, "GET", "/api/workflow", None).json();
    // The whole of it is the contract's example: a change to a pattern, a limit or the order of the fields turns this
    // red, and not only a change to a key.
    assert_eq!(json.get("stage_fields"), Some(&contract_stage_fields()));
    let want = [
        ("name", "name", true),
        ("agent", "name", true),
        ("prompt", "text", false),
        ("prompt_file", "path", false),
        ("outcome", "text", false),
    ]
    .map(|(key, kind, required)| (key.to_string(), kind.to_string(), required));
    assert_eq!(agent_fields(&json), want);
    let fields = json
        .get("stage_fields")
        .and_then(|f| f.get("agent"))
        .and_then(Json::as_array)
        .unwrap();
    let by_key = |key: &str| {
        fields
            .iter()
            .find(|f| f.get("key").and_then(Json::as_str) == Some(key))
            .unwrap()
    };
    // The limits are the ones the checker enforces.
    let prompt = by_key("prompt");
    assert_eq!(prompt.get("min_length").and_then(Json::as_u64), Some(1));
    assert_eq!(
        prompt.get("max_length").and_then(Json::as_u64),
        Some(32_768)
    );
    assert_eq!(
        prompt.get("excludes"),
        Some(&Json::Array(vec![Json::str("prompt_file")]))
    );
    assert_eq!(
        by_key("prompt_file").get("excludes"),
        Some(&Json::Array(vec![Json::str("prompt")]))
    );
    let name = by_key("name");
    assert_eq!(name.get("max_length").and_then(Json::as_u64), Some(64));
    assert_eq!(
        name.get("reserved"),
        Some(&Json::Array(
            ["start", "end", "run", "halt"].map(Json::str).to_vec()
        ))
    );
    assert_eq!(
        name.get("pattern").and_then(Json::as_str),
        Some("^[a-z0-9][a-z0-9-]{0,63}$")
    );
}

/// A workflow that declares params and outputs in an order that sorting would change.
const WITH_DATA: &str = "format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Say hello
params:
  zeta:
    description: Last in the alphabet.
  goal:
    default: Say hello
  alpha:
    required: false
    default: first
stages:
  - name: write
    agent: k-developer
    outputs:
      zebra: Z.md
      apple: docs/A.md
    prompt: Write {write.zebra} and {write.apple} for {run.alpha} and {run.zeta}.
  - name: review
    agent: k-quality-assurance
    outputs: {}
";

fn write_root(f: &Fixture, text: &str) {
    fs::write(
        f.project.path().join(".konductor/workflows/hello.yml"),
        text,
    )
    .unwrap();
}

#[test]
fn getworkflow_returns_params_and_outputs_in_the_order_of_the_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    write_root(&f, WITH_DATA);
    let reply = call(&f, "GET", "/api/workflow", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let view = reply.json().get("view").cloned().unwrap();
    // The answer is text, so the order of the keys in it is what a client reads.
    let at = |needle: &str| {
        reply
            .body
            .find(needle)
            .unwrap_or_else(|| panic!("{needle}"))
    };
    assert!(at("\"zeta\":{") < at("\"goal\":{") && at("\"goal\":{") < at("\"alpha\":{"));
    assert!(at("\"zebra\":") < at("\"apple\":"));
    // What each one holds is what the file wrote, and a key the file leaves out is left out.
    let alpha = view.get("params").and_then(|p| p.get("alpha")).unwrap();
    assert_eq!(alpha.get("required"), Some(&Json::Bool(false)));
    assert_eq!(alpha.get("default").and_then(Json::as_str), Some("first"));
    assert!(alpha.get("description").is_none());
    let stages = view.get("stages").and_then(Json::as_array).unwrap();
    assert_eq!(
        stages[0]
            .get("outputs")
            .and_then(|o| o.get("apple"))
            .and_then(Json::as_str),
        Some("docs/A.md")
    );
    assert_eq!(stages[1].get("outputs"), Some(&Json::object()));
}

const WITH_CHECKS: &str = "format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Say hello
  accept:
    - id: tests-pass
      run: [make, test]
    - id: plan-exists
      file: PLAN.md
stages:
  - name: write
    agent: k-developer
    done_when: [tests-pass, tests-pass, plan-exists]
  - name: review
    agent: k-quality-assurance
    done_when: []
  - name: ship
    agent: k-developer
";

#[test]
fn getworkflow_returns_run_checks_and_done_when() {
    let _serial = one_at_a_time();
    let f = signed_in();
    write_root(&f, WITH_CHECKS);
    let reply = call(&f, "GET", "/api/workflow", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let view = reply.json().get("view").cloned().unwrap();
    let accept = view
        .get("intent")
        .and_then(|i| i.get("accept"))
        .and_then(Json::as_array)
        .unwrap();
    let words: Vec<&str> = accept[0]
        .get("run")
        .and_then(Json::as_array)
        .unwrap()
        .iter()
        .filter_map(Json::as_str)
        .collect();
    assert_eq!(words, ["make", "test"]);
    assert_eq!(
        accept[1].get("file").and_then(Json::as_str),
        Some("PLAN.md")
    );
    assert!(accept[1].get("run").is_none());
    let stages = view.get("stages").and_then(Json::as_array).unwrap();
    let ids = |stage: &Json| -> Option<Vec<String>> {
        stage.get("done_when").and_then(Json::as_array).map(|list| {
            list.iter()
                .filter_map(Json::as_str)
                .map(str::to_string)
                .collect()
        })
    };
    // The ids come as the file lists them, a repeat included, and an empty list is kept. A stage with no key has none.
    assert_eq!(
        ids(&stages[0]),
        Some(vec![
            "tests-pass".to_string(),
            "tests-pass".to_string(),
            "plan-exists".to_string()
        ])
    );
    assert_eq!(ids(&stages[1]), Some(Vec::new()));
    assert_eq!(ids(&stages[2]), None);
}

#[test]
fn a_save_with_params_and_outputs_is_accepted_and_written_as_sent() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let hash = sha256_hex(HELLO.as_bytes());
    let reply = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(WITH_DATA, Some(&hash))),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    assert_eq!(fs::read_to_string(path).unwrap(), WITH_DATA);
    let json = reply.json();
    assert_eq!(
        json.get("hash").and_then(Json::as_str),
        Some(sha256_hex(WITH_DATA.as_bytes()).as_str())
    );
    assert!(json.get("view").and_then(|v| v.get("params")).is_some());
    // A save that breaks a rule of the data keys is refused, and the file stays.
    let bad = WITH_DATA.replace("zebra: Z.md", "Zebra: Z.md");
    let refused = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&bad, json.get("hash").and_then(Json::as_str))),
    );
    assert_eq!(refused.code(), "invalid_workflow");
}

#[test]
fn getworkflow_has_the_stage_fields_when_the_view_is_null() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let broken = HELLO.replace("version: 0.1.0", "version: '1.1'");
    fs::write(
        f.project.path().join(".konductor/workflows/hello.yml"),
        broken,
    )
    .unwrap();
    let json = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(json.get("view"), Some(&Json::Null));
    assert_eq!(agent_fields(&json).len(), 5);
}

#[test]
fn each_stage_of_a_view_has_its_kind_and_its_lines_in_every_answer_that_carries_a_view() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let stages_of = |json: &Json| -> Vec<(String, u64, u64)> {
        json.get("view")
            .and_then(|v| v.get("stages"))
            .and_then(Json::as_array)
            .expect("stages")
            .iter()
            .map(|stage| {
                let range = stage.get("range").expect("range");
                (
                    stage
                        .get("kind")
                        .and_then(Json::as_str)
                        .unwrap()
                        .to_string(),
                    range.get("line").and_then(Json::as_u64).unwrap(),
                    range.get("end_line").and_then(Json::as_u64).unwrap(),
                )
            })
            .collect()
    };
    // HELLO has two stages of two lines each, from line 7.
    let want = vec![("agent".to_string(), 7, 8), ("agent".to_string(), 9, 10)];
    let mut check_body = Json::object();
    check_body.insert("text", Json::str(HELLO));
    let check_body = check_body.compact();
    assert_eq!(
        stages_of(&call(&f, "GET", "/api/workflow", None).json()),
        want
    );
    assert_eq!(
        stages_of(&call(&f, "POST", "/api/validate", Some(&check_body)).json()),
        want
    );
    let hash = hash_of(&f);
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(HELLO, Some(&hash))),
    );
    assert_eq!(saved.status, 200, "{}", saved.body);
    assert_eq!(stages_of(&saved.json()), want);
}

#[test]
fn getworkflow_gives_the_same_diagnostics_as_the_checker() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let broken = HELLO.replace("version: 0.1.0", "version: '1.1'");
    fs::write(
        f.project.path().join(".konductor/workflows/hello.yml"),
        &broken,
    )
    .unwrap();
    let json = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(json.get("view"), Some(&Json::Null));
    let found = json.get("diagnostics").and_then(Json::as_array).unwrap();
    let checked = workflow_core::check_text("hello", &broken, &FileSource::under(f.project.path()));
    assert_eq!(found.len(), checked.diagnostics.len());
    assert_eq!(found[0], checked.diagnostics[0].to_json());
}

#[test]
fn a_file_that_is_a_link_a_directory_or_too_large_is_not_found_and_nothing_is_written() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    fs::remove_file(&path).unwrap();
    fs::write(f.project.path().join("elsewhere.yml"), HELLO).unwrap();
    std::os::unix::fs::symlink(f.project.path().join("elsewhere.yml"), &path).unwrap();
    assert_eq!(call(&f, "GET", "/api/workflow", None).code(), "not_found");
    assert_eq!(
        call(&f, "PUT", "/api/workflow", Some(&save_body(HELLO, None))).code(),
        "not_found"
    );
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "not_found"
    );
    assert_eq!(
        fs::read_to_string(f.project.path().join("elsewhere.yml")).unwrap(),
        HELLO
    );
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert_eq!(call(&f, "GET", "/api/workflow", None).code(), "not_found");
    fs::remove_dir(&path).unwrap();
    fs::write(&path, "a".repeat(262_145)).unwrap();
    assert_eq!(call(&f, "GET", "/api/workflow", None).code(), "not_found");
    fs::write(&path, [0xff, 0xfe]).unwrap();
    assert_eq!(call(&f, "GET", "/api/workflow", None).code(), "not_found");
}

#[test]
fn savework_writes_the_bytes_exactly_as_sent() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    // A byte order mark, CRLF line ends and no final newline: none of them is changed.
    let text = format!(
        "\u{feff}{}",
        HELLO.replace('\n', "\r\n").trim_end_matches("\r\n")
    );
    let reply = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&text, Some(&hash_of(&f)))),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(fs::read(&path).unwrap(), text.as_bytes());
    let json = reply.json();
    assert_eq!(
        json.get("hash").and_then(Json::as_str),
        Some(sha256_hex(text.as_bytes()).as_str())
    );
    // The same bytes with the current hash change nothing.
    let again = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&text, Some(&sha256_hex(text.as_bytes())))),
    );
    assert_eq!(again.status, 200);
    let loaded = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(
        loaded.get("text").and_then(Json::as_str),
        Some(text.as_str())
    );
    // No temporary file is left behind.
    let names: Vec<String> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["hello.yml"]);
}

#[test]
fn a_save_with_the_wrong_base_hash_is_a_conflict_and_changes_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    let changed = HELLO.replace("Say hello", "Say goodbye");
    let reply = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&changed, Some(&"0".repeat(64)))),
    );
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    assert_eq!(
        reply.json().get("current_hash").and_then(Json::as_str),
        Some(sha256_hex(HELLO.as_bytes()).as_str())
    );
    // A null base hash means the file must not exist yet.
    let reply = call(&f, "PUT", "/api/workflow", Some(&save_body(&changed, None)));
    assert_eq!(reply.code(), "conflict");
    assert!(reply.json().get("current_hash").is_some());
    assert_eq!(fs::read_to_string(&path).unwrap(), HELLO);
    // A hash for a file that is gone has no current hash.
    fs::remove_file(&path).unwrap();
    let reply = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&changed, Some(&"0".repeat(64)))),
    );
    assert_eq!(reply.code(), "conflict");
    assert!(reply.json().get("current_hash").is_none());
    // And a null hash creates it.
    let created = call(&f, "PUT", "/api/workflow", Some(&save_body(&changed, None)));
    assert_eq!(created.status, 200);
    assert_eq!(fs::read_to_string(&path).unwrap(), changed);
}

#[test]
fn a_second_save_with_the_hash_the_first_one_replaced_is_a_conflict() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let base = hash_of(&f);
    let (a, b) = (
        HELLO.replace("Say hello", "A"),
        HELLO.replace("Say hello", "B"),
    );
    let first = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&a, Some(&base))),
    );
    let second = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&b, Some(&base))),
    );
    assert_eq!(
        (first.status, second.status, second.code().as_str()),
        (200, 409, "conflict")
    );
}

/// Saves that race with one base hash: the read of the file, the comparison and the write happen under one lock, so
/// exactly one of them wins and the others see its file. Each round starts all the threads at one moment.
#[test]
fn of_saves_that_race_with_one_base_hash_exactly_one_succeeds() {
    const THREADS: usize = 8;
    let _serial = one_at_a_time();
    let f = signed_in();
    for round in 0..5 {
        let base = hash_of(&f);
        let barrier = std::sync::Barrier::new(THREADS);
        let statuses: Vec<u16> = std::thread::scope(|scope| {
            let workers: Vec<_> = (0..THREADS)
                .map(|n| {
                    let (f, base, barrier) = (&f, &base, &barrier);
                    scope.spawn(move || {
                        let text = HELLO.replace("Say hello", &format!("round {round} writer {n}"));
                        let body = save_body(&text, Some(base));
                        barrier.wait();
                        call(f, "PUT", "/api/workflow", Some(&body)).status
                    })
                })
                .collect();
            workers.into_iter().map(|w| w.join().unwrap()).collect()
        });
        let won = statuses.iter().filter(|s| **s == 200).count();
        let lost = statuses.iter().filter(|s| **s == 409).count();
        assert_eq!((won, lost), (1, THREADS - 1), "round {round}: {statuses:?}");
    }
}

#[test]
fn checkworkflow_reports_every_problem_and_writes_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let text = HELLO.replace("version: 0.1.0", "version: 0.1.0\nowner: me");
    let mut body = Json::object();
    body.insert("text", Json::str(&text));
    let reply = call(&f, "POST", "/api/validate", Some(&body.compact()));
    assert_eq!(reply.status, 200);
    let json = reply.json();
    assert_eq!(json.get("errors").and_then(Json::as_u64), Some(1));
    assert_eq!(json.get("view"), Some(&Json::Null));
    let summary = json.get("summary").unwrap();
    assert_eq!(summary.get("valid"), Some(&Json::Bool(false)));
    assert_eq!(
        fs::read_to_string(f.project.path().join(".konductor/workflows/hello.yml")).unwrap(),
        HELLO
    );
    let mut other = Json::object();
    other.insert("name", Json::str("other"));
    other.insert("text", Json::str(HELLO));
    assert_eq!(
        call(&f, "POST", "/api/validate", Some(&other.compact())).code(),
        "read_only_workflow"
    );
}

// ---------------------------------------------------------------------------------------------------------------
// Runs

/// The `name` of a run is optional and must be the root: after the body, a malformed one is `bad_name` and another one is
/// `read_only_workflow`, and both come before anything about the file or the trust is looked at.
#[test]
fn a_run_may_name_the_root_and_any_other_name_is_refused_before_anything_starts() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let with_name = |name: &str, params: &str| format!("{{\"name\":{name},\"params\":{params}}}");
    let goal = "{\"goal\":\"Say hello\"}";
    // The root passes the name check and meets the next one, the trust of the untrusted fixture.
    let root = call(&f, "POST", "/api/run", Some(&with_name("\"hello\"", goal)));
    assert_eq!(root.code(), "trust_required", "{}", root.body);
    let other = call(&f, "POST", "/api/run", Some(&with_name("\"other\"", goal)));
    assert_eq!(
        (other.status, other.code().as_str()),
        (403, "read_only_workflow")
    );
    assert!(other.body.contains("Reload the page"), "{}", other.body);
    let bad = call(
        &f,
        "POST",
        "/api/run",
        Some(&with_name("\"Not A Name\"", goal)),
    );
    assert_eq!((bad.status, bad.code().as_str()), (400, "bad_name"));
    // The body comes first: a missing goal is refused whatever the name is.
    let no_goal = call(&f, "POST", "/api/run", Some(&with_name("\"other\"", "{}")));
    assert_eq!(no_goal.code(), "bad_params");
    // A name that is not a string is a bad request.
    let number = call(&f, "POST", "/api/run", Some(&with_name("5", goal)));
    assert_eq!(number.code(), "bad_request");
}

#[test]
fn a_run_of_an_untrusted_workflow_is_refused_with_the_command_to_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_required")
    );
    let json = reply.json();
    let fix = json.get("fix").and_then(Json::as_str).unwrap();
    assert!(fix.contains("`konductor flow trust hello`"), "{fix}");
    assert_eq!(
        fix.matches('`').count(),
        2,
        "the command is the only text in backticks"
    );
    // Nothing was started: the runs folder was not even made.
    assert!(!f.project.path().join(".konductor/runs").exists());
}

// ---------------------------------------------------------------------------------------------------------------
// The trust question at the terminal of flow view

/// A person who trusts what the request holds: the record is for the hash of the bytes in the request, which are the
/// bytes that were shown.
fn trusting(home: PathBuf, key: String) -> Asker {
    Arc::new(move |request| {
        let hash = request.checked.trust_inputs.hash(&[]);
        FileTrustStore::new(Some(&home))
            .record(&key, request.name, &hash)
            .unwrap();
        TrustAnswer::Yes
    })
}

fn play(f: &Fixture, asker: Asker) {
    *f.entry.asker.lock().unwrap() = Some(asker);
}

fn hello_path(f: &Fixture) -> PathBuf {
    f.project.path().join(".konductor/workflows/hello.yml")
}

#[test]
fn each_answer_of_the_terminal_maps_to_its_code() {
    let _serial = one_at_a_time();
    let table = [
        (TrustAnswer::No, "trust_declined", false),
        (TrustAnswer::Busy, "trust_pending", false),
        (TrustAnswer::TimedOut, "trust_required", true),
        (TrustAnswer::Cancelled, "trust_required", true),
        (TrustAnswer::TooLong, "trust_required", true),
        (TrustAnswer::Cooldown, "trust_required", true),
        (TrustAnswer::Locked, "trust_required", true),
        (TrustAnswer::Unavailable, "trust_required", true),
    ];
    for (answer, code, has_fix) in table {
        let f = signed_in();
        play(&f, Arc::new(move |_| answer));
        let reply = call(&f, "POST", "/api/run", Some(run_body()));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, code),
            "{answer:?}"
        );
        assert_eq!(reply.json().get("fix").is_some(), has_fix, "{answer:?}");
        let said = reply
            .json()
            .get("error")
            .and_then(Json::as_str)
            .unwrap_or("")
            .to_string();
        let unanswered = said == "The trust question was not answered in time.";
        assert_eq!(
            unanswered,
            matches!(answer, TrustAnswer::TimedOut | TrustAnswer::Cancelled),
            "{answer:?}: {said}"
        );
        // The question is asked once and the start is not tried again, and nothing began.
        assert_eq!(f.entry.entered.load(Ordering::SeqCst), 1, "{answer:?}");
        assert!(!f.project.path().join(".konductor/runs").exists());
    }
    let f = signed_in();
    play(
        &f,
        trusting(f.home.path().to_path_buf(), f.entry.repo_key()),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    assert_eq!(f.entry.entered.load(Ordering::SeqCst), 2);
}

#[test]
fn no_question_is_put_when_the_workflow_is_already_trusted() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let asked = Arc::new(AtomicUsize::new(0));
    let counted = asked.clone();
    play(
        &f,
        Arc::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            TrustAnswer::No
        }),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    assert_eq!(asked.load(Ordering::SeqCst), 0);
}

#[test]
fn a_save_during_the_question_does_not_change_what_runs() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = hello_path(&f);
    let shown = Arc::new(Mutex::new(String::new()));
    let (seen_hash, rewrite) = (shown.clone(), path.clone());
    let record = trusting(f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            *seen_hash.lock().unwrap() = sha256_hex(request.found.text.as_bytes());
            let answer = record(request);
            // The page saves other bytes while the person reads.
            fs::write(&rewrite, HELLO.replace("Say hello", "Say something else")).unwrap();
            answer
        }),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let shown = shown.lock().unwrap().clone();
    let seen = f.entry.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].workflow_hash(), Some(shown.as_str()));
    assert_eq!(seen[0].workflow_text(), Some(HELLO));
    // The file on disk is the new one: the run did not read it.
    drop(seen);
    assert!(fs::read_to_string(&path)
        .unwrap()
        .contains("Say something else"));
}

#[test]
fn a_workflow_that_is_still_untrusted_after_a_yes_is_asked_once_and_refused() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let asked = Arc::new(AtomicUsize::new(0));
    let counted = asked.clone();
    // A yes that records nothing, as a record that could not be written.
    play(
        &f,
        Arc::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            TrustAnswer::Yes
        }),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_required")
    );
    assert!(reply.json().get("fix").is_some());
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    assert_eq!(f.entry.entered.load(Ordering::SeqCst), 2);
}

/// A question that is open, played by a test: it tells the test it is open, and answers `answer` when the test lets it.
fn open_question(f: &Fixture, answer: TrustAnswer) -> (mpsc::Receiver<()>, mpsc::Sender<()>) {
    let (open_tx, open_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let (open_tx, release_rx) = (Mutex::new(open_tx), Mutex::new(release_rx));
    let record = trusting(f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        f,
        Arc::new(move |request| {
            let _ = open_tx.lock().unwrap().send(());
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(20));
            if answer == TrustAnswer::Yes {
                return record(request);
            }
            answer
        }),
    );
    (open_rx, release_tx)
}

fn post_run_in_a_thread(f: &Fixture) -> std::thread::JoinHandle<Reply> {
    let (port, request) = (f.port, run_request(f));
    std::thread::spawn(move || raw(port, request.as_bytes()))
}

/// The root moves by a `create` here. An `open` takes the same two locks and bumps the same `generation`, and
/// `opening_another_workflow_during_the_question_starts_nothing` runs it with an `open` on a session that began with
/// nothing open.
#[test]
fn the_root_moving_during_the_question_starts_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (open, release) = open_question(&f, TrustAnswer::Yes);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    // The server is not held while the question is open: a create answers, and it moves the root.
    let created = create(&f, "other", &text_named("other"));
    assert_eq!(created.status, 200, "{}", created.body);
    release.send(()).unwrap();
    let reply = run.join().unwrap();
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (403, "read_only_workflow"),
        "{}",
        reply.body
    );
    assert!(f.entry.seen.lock().unwrap().is_empty());
    assert!(!f.project.path().join(".konductor/runs").exists());
}

#[test]
fn stop_during_the_question_answers_trust_required_and_starts_nothing() {
    let _serial = one_at_a_time();
    let mut f = signed_in();
    let (open, release) = open_question(&f, TrustAnswer::Yes);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    // The stop is not held up by the question, which holds no lock of the server.
    f.server.take().unwrap().stop(Duration::from_secs(5));
    release.send(()).unwrap();
    let reply = run.join().unwrap();
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_required"),
        "{}",
        reply.body
    );
    assert!(f.entry.seen.lock().unwrap().is_empty());
}

#[test]
fn other_calls_are_answered_while_a_question_is_open() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (open, release) = open_question(&f, TrustAnswer::No);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    let listed = call(&f, "GET", "/api/workflows", None);
    assert_eq!(listed.status, 200, "{}", listed.body);
    let created = create(&f, "second", &text_named("second"));
    assert_eq!(created.status, 200, "{}", created.body);
    release.send(()).unwrap();
    assert_eq!(run.join().unwrap().code(), "trust_declined");
}

/// While a question is open no other Run starts, whatever its workflow: it would write to the terminal that the person
/// is reading. Here the workflow is trusted by a record made elsewhere while the question is open, so only the open
/// question can be the reason for the refusal.
#[test]
fn a_run_of_a_trusted_workflow_is_refused_while_a_question_is_open() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (open_tx, open_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let (open_tx, release_rx) = (Mutex::new(open_tx), Mutex::new(release_rx));
    let entry = f.entry.clone();
    play(
        &f,
        Arc::new(move |_| {
            entry.question_open.store(true, Ordering::SeqCst);
            let _ = open_tx.lock().unwrap().send(());
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(20));
            entry.question_open.store(false, Ordering::SeqCst);
            TrustAnswer::No
        }),
    );
    let _open = OpenOnDrop(release_tx.clone());
    let run = post_run_in_a_thread(&f);
    open_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_pending"),
        "{}",
        reply.body
    );
    assert!(reply.json().get("fix").is_none());
    assert!(f.entry.seen.lock().unwrap().is_empty());
    assert!(!f.project.path().join(".konductor/runs").exists());
    release_tx.send(()).unwrap();
    assert_eq!(run.join().unwrap().code(), "trust_declined");
    // The question is over, so a Run of the trusted workflow starts.
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
}

/// The place for the question is taken when the start is refused for trust, under the lock for starts, and not when the
/// entry begins to show the question. Here the asker never takes the place itself, so a start that is refused as
/// pending between the refusal and the question can only be refused because of that first step.
#[test]
fn a_start_between_the_reservation_and_the_question_is_refused_as_pending() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (reached_tx, reached_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let (reached_tx, release_rx) = (Mutex::new(reached_tx), Mutex::new(release_rx));
    play(
        &f,
        Arc::new(move |_| {
            // The entry is asked, which is after the place was taken and before anything is shown.
            let _ = reached_tx.lock().unwrap().send(());
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(20));
            TrustAnswer::No
        }),
    );
    let _open = OpenOnDrop(release_tx.clone());
    let run = post_run_in_a_thread(&f);
    reached_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the entry was asked");
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_pending"),
        "{}",
        reply.body
    );
    assert!(f.entry.seen.lock().unwrap().is_empty());
    release_tx.send(()).unwrap();
    assert_eq!(run.join().unwrap().code(), "trust_declined");
    // The place is let go with the answer, so a start now goes through.
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
}

/// The place for the question is taken while the server holds the lock for starts: a second start that arrives before
/// the entry takes the place waits on that lock, and it finds the place taken when it gets it. Taken after the lock is
/// let go, the second start would run its checks and be refused for trust, not as pending.
#[test]
fn the_place_for_the_question_is_taken_under_the_lock_for_starts() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (reached_tx, reached_rx) = mpsc::channel::<()>();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    let (reached_tx, go_rx) = (Mutex::new(reached_tx), Mutex::new(go_rx));
    *f.entry.on_reservation.lock().unwrap() = Some(Arc::new(move || {
        let _ = reached_tx.lock().unwrap().send(());
        let _ = go_rx.lock().unwrap().recv_timeout(Duration::from_secs(20));
    }));
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let release_rx = Mutex::new(release_rx);
    play(
        &f,
        Arc::new(move |_| {
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(20));
            TrustAnswer::No
        }),
    );
    let _open = OpenOnDrop(release_tx.clone());
    let _go = OpenOnDrop(go_tx.clone());
    let first = post_run_in_a_thread(&f);
    reached_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the server reached the reservation");
    // The first start has been counted; a second one that got past the lock would count at once, and the wait is the
    // time that it is given to do so.
    let counted = f.entry.entered.load(Ordering::SeqCst);
    let second = post_run_in_a_thread(&f);
    let deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < deadline && f.entry.entered.load(Ordering::SeqCst) == counted {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        f.entry.entered.load(Ordering::SeqCst),
        counted,
        "a second start ran its checks before the place was taken"
    );
    go_tx.send(()).unwrap();
    let reply = second.join().unwrap();
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_pending"),
        "{}",
        reply.body
    );
    release_tx.send(()).unwrap();
    assert_eq!(first.join().unwrap().code(), "trust_declined");
}

/// A refusal that comes before anything is asked lets the place go too: the entry has no terminal here, so the Run is
/// refused for trust, and a Run after a trust made elsewhere starts.
#[test]
fn the_place_for_the_question_is_let_go_when_nothing_was_asked() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_required"),
        "{}",
        reply.body
    );
    assert!(!f.entry.question_open.load(Ordering::SeqCst));
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
}

/// A yes trusts the text of the workflow and not the goal of the Run that asked. The next Run of the same bytes with
/// another goal starts with no question. This is the trust model, as `flow trust` has it, and the question says so.
#[test]
fn a_yes_does_not_cover_the_goal_so_a_run_with_another_goal_asks_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let asked = Arc::new(AtomicUsize::new(0));
    let counted = asked.clone();
    let record = trusting(f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            counted.fetch_add(1, Ordering::SeqCst);
            record(request)
        }),
    );
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(first.status, 202, "{}", first.body);
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &run_id, "passed");
    let other = "{\"params\":{\"goal\":\"Say something else\"}}";
    let second = call(&f, "POST", "/api/run", Some(other));
    assert_eq!(second.status, 202, "{}", second.body);
    assert_eq!(asked.load(Ordering::SeqCst), 1, "only the first Run asked");
    let seen = f.entry.seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].goal, "Say hello");
    assert_eq!(seen[1].goal, "Say something else");
}

/// The page cannot answer the question: a `trust` or `yes` key in the run body is refused as a bad request, asks
/// nothing and leaves the open question open.
#[test]
fn an_extra_key_in_the_run_body_does_not_answer_the_question() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (open, release) = open_question(&f, TrustAnswer::No);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    for body in [
        "{\"params\":{\"goal\":\"Say hello\"},\"trust\":true}",
        "{\"params\":{\"goal\":\"Say hello\"},\"yes\":true}",
    ] {
        let request = run_request(&f).replace(run_body(), body).replace(
            &format!("Content-Length: {}", run_body().len()),
            &format!("Content-Length: {}", body.len()),
        );
        let reply = raw(f.port, request.as_bytes());
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_request"),
            "{}",
            reply.body
        );
    }
    assert!(f.entry.seen.lock().unwrap().is_empty());
    release.send(()).unwrap();
    assert_eq!(run.join().unwrap().code(), "trust_declined");
    assert!(f.entry.seen.lock().unwrap().is_empty());
}

#[test]
fn a_trusted_run_goes_through_the_fake_harness_and_passes() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &run_id, "passed");
    assert_eq!(run.get("harness").and_then(Json::as_str), Some("fake"));
    assert_eq!(run.get("exit_code").and_then(Json::as_u64), Some(0));
    assert!(run.get("owner").is_none(), "the owner stays on disk");
    assert!(f.project.path().join(".konductor/.gitignore").exists());
    assert_eq!(
        call(&f, "GET", "/api/runs/20200101-0000-aaaaa", None).code(),
        "not_found"
    );
    assert_eq!(
        call(&f, "GET", "/api/runs/not-an-id", None).code(),
        "not_found"
    );
}

#[test]
fn a_save_that_changes_the_bytes_leaves_the_trust_record_and_the_next_run_needs_trust() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let record = FileTrustStore::new(Some(f.home.path())).path().unwrap();
    let before = fs::read(&record).unwrap();
    let changed = HELLO.replace("Say hello", "Say goodbye");
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some(&save_body(&changed, Some(&hash_of(&f))))
        )
        .status,
        200
    );
    assert_eq!(
        fs::read(&record).unwrap(),
        before,
        "the server never writes the trust record"
    );
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "trust_required"
    );
    // Saving the original bytes back matches the record again.
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some(&save_body(HELLO, Some(&hash_of(&f))))
        )
        .status,
        200
    );
    assert_eq!(call(&f, "POST", "/api/run", Some(run_body())).status, 202);
}

#[test]
fn a_run_body_is_checked_before_anything_about_the_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for (body, code) in [
        ("{\"params\":{}}", "bad_params"),
        ("{\"params\":{\"goal\":\"\"}}", "bad_params"),
        (
            "{\"params\":{\"goal\":\"a\",\"other\":\"b\"}}",
            "bad_params",
        ),
        ("{}", "bad_request"),
        ("{\"params\":[]}", "bad_request"),
        ("{\"params\":{\"goal\":1}}", "bad_request"),
        // A value that is not a string is a malformed body, whatever its key, before anything about the run.
        ("{\"params\":{\"goal\":\"a\",\"other\":5}}", "bad_request"),
        ("{\"params\":{\"other\":true}}", "bad_request"),
        // A NUL cannot be an argument of a program, so it is refused here and not at the start of the session.
        ("{\"params\":{\"goal\":\"a\\u0000b\"}}", "bad_params"),
    ] {
        assert_eq!(
            call(&f, "POST", "/api/run", Some(body)).code(),
            code,
            "{body}"
        );
    }
    let long = format!("{{\"params\":{{\"goal\":\"{}\"}}}}", "é".repeat(2049));
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&long)).code(),
        "bad_params"
    );
    let exact = format!("{{\"params\":{{\"goal\":\"{}\"}}}}", "é".repeat(2048));
    // 2048 characters are 4096 bytes, and the limit counts characters, so only trust stops this one.
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&exact)).code(),
        "trust_required"
    );
}

/// The shape of the params is part of the body, so it is checked before the file is read: with no file, a param that is
/// not a string is still `bad_request` and not `not_found`.
#[test]
fn a_param_that_is_not_a_string_is_refused_before_the_file_is_read() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::remove_file(f.project.path().join(".konductor/workflows/hello.yml")).unwrap();
    let body = "{\"params\":{\"goal\":\"a\",\"other\":5}}";
    assert_eq!(
        call(&f, "POST", "/api/run", Some(body)).code(),
        "bad_request"
    );
}

fn run_params(params: &str) -> String {
    format!("{{\"params\":{{{params}}}}}")
}

#[test]
fn startrun_does_not_echo_an_undeclared_param_name_that_may_be_a_secret() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let secret = "abcdefghijkl1mnop";
    let reply = call(
        &f,
        "POST",
        "/api/run",
        Some(&run_params(&format!("\"goal\":\"g\",\"{secret}\":\"v\""))),
    );
    assert_eq!((reply.status, reply.code().as_str()), (422, "bad_params"));
    assert!(!reply.body.contains(secret), "{}", reply.body);
    assert!(reply.body.contains("(not shown)"), "{}", reply.body);
    // A plain name is shown, and a value never is.
    let reply = call(
        &f,
        "POST",
        "/api/run",
        Some(&run_params("\"goal\":\"g\",\"topic\":\"the-value\"")),
    );
    assert!(reply.body.contains("`topic`"), "{}", reply.body);
    assert!(!reply.body.contains("the-value"), "{}", reply.body);
}

#[test]
fn startrun_checks_the_params_in_the_order_of_the_contract() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    let long = "y".repeat(65_537);
    let undeclared = run_params("\"goal\":\"g\",\"topic\":\"v\"");
    let too_long = run_params(&format!("\"goal\":\"g\",\"topic\":\"{long}\""));
    let bad_name = run_params("\"goal\":\"g\",\"Topic\":\"v\"");
    let nul = run_params("\"goal\":\"g\",\"topic\":\"a\\u0000b\"");
    let goal_nul = run_params("\"goal\":\"a\\u0000b\"");
    let at_limit = run_params(&format!(
        "\"goal\":\"g\",\"topic\":\"{}\"",
        "😀".repeat(65_536)
    ));
    // Each value is judged on its own before the file is read: with no file these are still `bad_params`.
    fs::remove_file(&path).unwrap();
    for body in [&too_long, &bad_name, &nul, &goal_nul] {
        let reply = call(&f, "POST", "/api/run", Some(body));
        assert_eq!(reply.code(), "bad_params", "{}", &body[..40]);
    }
    // The declaration needs the file, so with no file the answer is `not_found`, and with a bad file it is
    // `invalid_workflow`.
    for body in [&undeclared, &at_limit] {
        assert_eq!(call(&f, "POST", "/api/run", Some(body)).code(), "not_found");
    }
    fs::write(&path, "not: [valid").unwrap();
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&undeclared)).code(),
        "invalid_workflow"
    );
    // With a good file the declaration comes before trust.
    fs::write(&path, HELLO).unwrap();
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&undeclared)).code(),
        "bad_params"
    );
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "trust_required"
    );
}

const NEEDS_TOPIC: &str = "format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Say hello
params:
  topic:
    required: true
  note:
    default: none
stages:
  - name: write
    agent: k-developer
    prompt: Write about {run.topic}, noting {run.note}.
  - name: review
    agent: k-quality-assurance
";

#[test]
fn startrun_takes_the_declared_params_and_refuses_the_rest_in_the_contract_order() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-params-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    write_root(&f, NEEDS_TOPIC);
    let goal = "\"goal\":\"g\"";
    // The declaration comes before trust, and nothing is trusted yet.
    let missing = call(&f, "POST", "/api/run", Some(&run_params(goal)));
    assert_eq!(
        (missing.status, missing.code().as_str()),
        (422, "bad_params")
    );
    assert!(
        missing.body.contains("`topic` is required"),
        "{}",
        missing.body
    );
    let undeclared = call(
        &f,
        "POST",
        "/api/run",
        Some(&run_params(&format!(
            "{goal},\"topic\":\"t\",\"other\":\"x\""
        ))),
    );
    assert!(undeclared
        .body
        .contains("does not declare the param `other`"));
    let good = run_params(&format!("{goal},\"topic\":\"the CHANGELOG\""));
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&good)).code(),
        "trust_required"
    );
    // An empty string is a value, and satisfies `required`.
    let empty = run_params(&format!("{goal},\"topic\":\"\""));
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&empty)).code(),
        "trust_required"
    );
    trust(&f);
    let started = call(&f, "POST", "/api/run", Some(&good));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &run_id, "running");
    {
        let seen = f.entry.seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        // The value that was sent, and the default of the param that was left out.
        assert_eq!(seen[0].params["topic"], "the CHANGELOG");
        assert_eq!(seen[0].params["note"], "none");
        assert!(seen[0].prompts[0].contains("Write about the CHANGELOG, noting none."));
    }
    fs::write(&fifo, "go").unwrap();
    wait_for_status(&f, &run_id, "passed");
}

/// Starts a trusted run of `NEEDS_TOPIC` with `topic` and waits until it has passed.
fn passed_run_with_topic(f: &Fixture, topic: &str) -> String {
    write_root(f, NEEDS_TOPIC);
    trust(f);
    let mut params = Json::object();
    params.insert("goal", Json::str("g"));
    params.insert("topic", Json::str(topic));
    let mut body = Json::object();
    body.insert("params", params);
    let started = call(f, "POST", "/api/run", Some(&body.compact()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(f, &run_id, "passed");
    run_id
}

#[test]
fn getrun_gives_every_param_value_the_run_started_with_and_the_list_gives_none() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let topic = format!("SECRET-k9 \"quoted\"\n{}", "é".repeat(40_000));
    let run_id = passed_run_with_topic(&f, &topic);
    let run = wait_for_status(&f, &run_id, "passed");
    let mut want = Json::object();
    want.insert("goal", Json::str("g"));
    want.insert("topic", Json::str(&topic));
    want.insert("note", Json::str("none"));
    assert_eq!(run.get("params"), Some(&want));
    let list = call(&f, "GET", "/api/runs", None);
    assert_eq!(list.status, 200, "{}", list.body);
    assert!(!list.body.contains("SECRET-k9"), "{}", list.body);
    assert!(!list.body.contains("\"params\""), "{}", list.body);
    let state = fs::read_to_string(
        f.project
            .path()
            .join(format!(".konductor/runs/{run_id}/state.json")),
    )
    .unwrap();
    assert!(!state.contains("SECRET-k9"), "{state}");
}

#[test]
fn getrun_reads_a_run_from_before_params_were_kept_with_no_params() {
    let _serial = one_at_a_time();
    let f = signed_in();
    write_run(
        f.project.path(),
        "20261024-0412-aaaaa",
        "hello",
        "g",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    let reply = call(&f, "GET", "/api/runs/20261024-0412-aaaaa", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.json().get("run").unwrap().get("params"), None);
}

/// A params file that cannot be read leaves the run readable, with no params.
#[test]
fn getrun_serves_a_run_whose_params_cannot_be_read_with_no_params() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = passed_run_with_topic(&f, "t");
    let path = f
        .project
        .path()
        .join(format!(".konductor/runs/{run_id}/params.json"));
    fs::write(&path, "{\"topic\":5}").unwrap();
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.json().get("run").unwrap().get("params"), None);
}

#[test]
fn a_prompt_over_the_cap_is_bad_params_before_trust_and_before_the_harness() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // 30000 four-byte characters are under the prompt rule of 32768 characters and over 100 KiB.
    let big = HELLO.replace(
        "    agent: k-developer\n",
        &format!(
            "    agent: k-developer\n    prompt: \"{}\"\n",
            "😀".repeat(30_000)
        ),
    );
    fs::write(f.project.path().join(".konductor/workflows/hello.yml"), big).unwrap();
    f.entry.harness_missing.store(true, Ordering::SeqCst);
    // Not trusted and no harness: the prompt is still the first thing refused.
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!((reply.status, reply.code().as_str()), (422, "bad_params"));
    assert!(reply.body.contains("`write`"), "{}", reply.body);
    assert!(f.entry.seen.lock().unwrap().is_empty());
}

#[test]
fn the_entry_is_handed_the_inputs_the_server_prepared() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let reply = call(
        &f,
        "POST",
        "/api/run",
        Some(&run_params("\"goal\":\"Ship it.\"")),
    );
    assert_eq!(reply.status, 202, "{}", reply.body);
    let seen = f.entry.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].goal, "Ship it.");
    assert_eq!(seen[0].prompts.len(), 2);
    assert!(seen[0].prompts[0].starts_with("Goal: Ship it."));
}

#[test]
fn startrun_checks_the_file_the_workflow_trust_the_active_run_and_the_harness_in_that_order() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    f.entry.harness_missing.store(true, Ordering::SeqCst);
    let _other = OtherOwner::start(f.project.path(), "20261024-0412-a7b3c");
    // The file, then the workflow.
    fs::remove_file(&path).unwrap();
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "not_found"
    );
    fs::write(&path, "not: [valid").unwrap();
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "invalid_workflow"
    );
    // Untrusted comes before the lock, which another process holds.
    fs::write(&path, HELLO).unwrap();
    let busy_untrusted = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(busy_untrusted.code(), "trust_required");
    assert!(
        !busy_untrusted.body.contains("20261024"),
        "a refused call does not reveal the run"
    );
    // Trusted: the active run comes before the harness.
    trust(&f);
    let busy = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (busy.status, busy.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(
        busy.json().get("run_id").and_then(Json::as_str),
        Some("20261024-0412-a7b3c")
    );
    drop(_other);
    let missing = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (missing.status, missing.code().as_str()),
        (409, "harness_unavailable")
    );
    assert!(missing.json().get("fix").and_then(Json::as_str).is_some());
}

#[test]
fn a_second_run_is_refused_while_the_first_holds_the_lock() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(first.status, 202);
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let running = wait_for_status(&f, &run_id, "running");
    assert!(running.get("finished_at") == Some(&Json::Null));
    let second = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (second.status, second.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(
        second.json().get("run_id").and_then(Json::as_str),
        Some(run_id.as_str())
    );
    // Release the session, and the run ends.
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
}

fn dead_run(project: &Path) -> String {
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
fn write_run(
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
fn write_run_on(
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
    let finished = status != RunStatus::Running;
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

fn rows_of(reply: &Reply) -> Vec<Json> {
    assert_eq!(reply.status, 200, "{}", reply.body);
    reply
        .json()
        .get("runs")
        .and_then(Json::as_array)
        .expect("runs")
        .to_vec()
}

fn field(row: &Json, key: &str) -> String {
    row.get(key).and_then(Json::as_str).unwrap().to_string()
}

#[test]
fn listruns_is_empty_before_the_first_run_and_leaves_no_folder_behind() {
    let _serial = one_at_a_time();
    let f = signed_in();
    assert!(rows_of(&call(&f, "GET", "/api/runs", None)).is_empty());
    assert!(!f.project.path().join(".konductor/runs").exists());
}

#[test]
fn listruns_gives_the_runs_of_the_root_newest_first_each_with_its_goal() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "Add a greeting",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0430-bbbbb",
        "hello",
        "Add a changelog line",
        "2026-10-24T04:30:11Z",
        RunStatus::Halted,
    );
    write_run(
        project,
        "20261024-0501-ccccc",
        "other",
        "Not mine",
        "2026-10-24T05:01:00Z",
        RunStatus::Passed,
    );
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    let got: Vec<(String, String, String, String)> = rows
        .iter()
        .map(|r| {
            (
                field(r, "run_id"),
                field(r, "started_at"),
                field(r, "status"),
                field(r, "goal"),
            )
        })
        .collect();
    let want = [
        (
            "20261024-0430-bbbbb",
            "2026-10-24T04:30:11Z",
            "halted",
            "Add a changelog line",
        ),
        (
            "20261024-0412-aaaaa",
            "2026-10-24T04:12:05Z",
            "passed",
            "Add a greeting",
        ),
    ]
    .map(|(a, b, c, d)| (a.to_string(), b.to_string(), c.to_string(), d.to_string()));
    assert_eq!(got, want, "a run of another workflow is not listed");
    assert!(rows
        .iter()
        .all(|r| r.get("goal_truncated") == Some(&Json::Bool(false))));
    // The listed run can be read, and the one that is not listed can be read too.
    assert_eq!(
        call(&f, "GET", "/api/runs/20261024-0430-bbbbb", None).status,
        200
    );
    assert_eq!(
        call(&f, "GET", "/api/runs/20261024-0501-ccccc", None).status,
        200
    );
}

#[test]
fn listruns_returns_at_most_limit_runs_and_refuses_a_limit_that_is_not_valid() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "One",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0430-bbbbb",
        "hello",
        "Two",
        "2026-10-24T04:30:11Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0431-ccccc",
        "hello",
        "Three",
        "2026-10-24T04:31:00Z",
        RunStatus::Passed,
    );
    let goals = |query: &str| -> Vec<String> {
        rows_of(&call(&f, "GET", &format!("/api/runs{query}"), None))
            .iter()
            .map(|r| field(r, "goal"))
            .collect()
    };
    assert_eq!(goals("?limit=1"), ["Three"]);
    assert_eq!(goals("?limit=2"), ["Three", "Two"]);
    assert_eq!(goals("?limit=200").len(), 3);
    assert_eq!(goals("").len(), 3);
    for query in [
        "?limit=0",
        "?limit=201",
        "?limit=all",
        "?limit=",
        "?limit=-1",
        "?limit=%2B1",
        "?limit=01",
        "?limit=1.0",
        "?limit=99999999999999999999",
        "?limit=1&limit=1",
    ] {
        let reply = call(&f, "GET", &format!("/api/runs{query}"), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_request"),
            "{query}"
        );
    }
}

#[test]
fn listruns_orders_the_runs_of_one_second_by_when_they_started() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    // Made in this order, which is the order they started in. Their ids say nothing about it.
    let made = [
        "20261024-0412-bbbbb",
        "20261024-0412-aaaaa",
        "20261024-0412-ccccc",
    ];
    for id in made {
        write_run(
            project,
            id,
            "hello",
            id,
            "2026-10-24T04:12:05Z",
            RunStatus::Passed,
        );
        // The file system stamps a folder with a clock that ticks every few milliseconds.
        std::thread::sleep(Duration::from_millis(30));
    }
    write_run(
        project,
        "20261024-0412-ddddd",
        "hello",
        "later",
        "2026-10-24T04:12:06Z",
        RunStatus::Passed,
    );
    let ids = |query: &str| -> Vec<String> {
        rows_of(&call(&f, "GET", &format!("/api/runs{query}"), None))
            .iter()
            .map(|r| field(r, "run_id"))
            .collect()
    };
    // A file system that keeps no creation time leaves the order of the ids.
    let has_creation_time = fs::metadata(project.join(".konductor/runs/20261024-0412-bbbbb"))
        .and_then(|meta| meta.created())
        .is_ok();
    let want_one_second = if has_creation_time {
        made.iter().rev().copied().collect::<Vec<_>>()
    } else {
        vec![
            "20261024-0412-ccccc",
            "20261024-0412-bbbbb",
            "20261024-0412-aaaaa",
        ]
    };
    let mut want = vec!["20261024-0412-ddddd"];
    want.extend(want_one_second.iter().copied());
    assert_eq!(ids(""), want);
    // With a limit, a second that is cut in the middle still keeps the newest of its runs.
    assert_eq!(ids("?limit=2"), want[..2]);
}

#[test]
fn listruns_cuts_a_goal_over_the_limit_at_a_character_and_keeps_one_at_the_limit_whole() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let at_limit = "😀".repeat(2048);
    let over = "é".repeat(2049);
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        &at_limit,
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0413-bbbbb",
        "hello",
        &over,
        "2026-10-24T04:13:05Z",
        RunStatus::Passed,
    );
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(field(&rows[0], "goal"), "é".repeat(2048));
    assert_eq!(rows[0].get("goal_truncated"), Some(&Json::Bool(true)));
    assert_eq!(field(&rows[1], "goal"), at_limit);
    assert_eq!(rows[1].get("goal_truncated"), Some(&Json::Bool(false)));
}

#[test]
fn listruns_lists_a_run_from_before_goals_were_kept_with_an_empty_goal() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "gone",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    let state = project.join(".konductor/runs/20261024-0412-aaaaa/state.json");
    let text = fs::read_to_string(&state)
        .unwrap()
        .replace("  \"goal\": \"gone\",\n", "");
    assert!(!text.contains("goal"));
    fs::write(&state, text).unwrap();
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(field(&rows[0], "goal"), "");
    assert_eq!(rows[0].get("goal_truncated"), Some(&Json::Bool(false)));
}

fn goal_of_run(f: &Fixture, id: &str) -> Option<Json> {
    let reply = call(f, "GET", &format!("/api/runs/{id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    reply
        .json()
        .get("run")
        .and_then(|run| run.get("goal"))
        .cloned()
}

#[test]
fn getrun_gives_the_whole_goal_where_the_list_gives_it_cut() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let over = format!("{}😀", "é".repeat(2048));
    write_run(
        f.project.path(),
        "20261024-0412-aaaaa",
        "hello",
        &over,
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    assert_eq!(
        goal_of_run(&f, "20261024-0412-aaaaa"),
        Some(Json::Str(over))
    );
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(field(&rows[0], "goal"), "é".repeat(2048));
}

#[test]
fn getrun_gives_an_empty_goal_as_empty() {
    let _serial = one_at_a_time();
    let f = signed_in();
    write_run(
        f.project.path(),
        "20261024-0412-aaaaa",
        "hello",
        "",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    assert_eq!(
        goal_of_run(&f, "20261024-0412-aaaaa"),
        Some(Json::Str(String::new()))
    );
}

#[test]
fn getrun_reads_a_run_from_before_goals_were_kept_with_an_empty_goal() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "gone",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    let state = project.join(".konductor/runs/20261024-0412-aaaaa/state.json");
    let text = fs::read_to_string(&state)
        .unwrap()
        .replace("  \"goal\": \"gone\",\n", "");
    assert!(!text.contains("goal"));
    fs::write(&state, text).unwrap();
    assert_eq!(
        goal_of_run(&f, "20261024-0412-aaaaa"),
        Some(Json::Str(String::new()))
    );
}

/// The values of the contract's `Harness` enum, read from `workflow-canvas/api/openapi.yaml`.
fn contract_harnesses() -> Vec<String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/openapi.yaml");
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let mut lines = text.lines().skip_while(|line| *line != "    Harness:");
    let enum_line = lines
        .find(|line| line.trim_start().starts_with("enum:"))
        .expect("the Harness schema has an enum");
    enum_line
        .trim_start()
        .trim_start_matches("enum:")
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .split(',')
        .map(|name| name.trim().to_string())
        .collect()
}

/// A run that `flow run` recorded on any harness, the ACP ones included, is listed and read with that harness name, and
/// the contract's `Harness` enum names it, so a client that checks the answer against the contract accepts it.
#[test]
fn a_run_recorded_on_an_acp_harness_is_listed_and_read_with_a_name_the_contract_allows() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let contract = contract_harnesses();
    let every_choice = [
        HarnessChoice::KiroCli,
        HarnessChoice::Claude,
        HarnessChoice::KiroCliAcp,
        HarnessChoice::ClaudeAcp,
        HarnessChoice::Fake {
            script: PathBuf::from("script"),
        },
    ];
    for (n, choice) in every_choice.iter().enumerate() {
        let id = format!("20261024-040{n}-aaaaa");
        let started = format!("2026-10-24T04:0{n}:00Z");
        write_run_on(
            project,
            &id,
            "hello",
            "Over a harness",
            &started,
            RunStatus::Passed,
            choice.name(),
        );
        let listed = rows_of(&call(&f, "GET", "/api/runs", None));
        let row = listed
            .iter()
            .find(|row| field(row, "run_id") == id)
            .expect("the run is listed");
        assert_eq!(field(row, "harness"), choice.name());
        let read = call(&f, "GET", &format!("/api/runs/{id}"), None);
        assert_eq!(read.status, 200, "{}", read.body);
        let run = read.json().get("run").cloned().expect("the run");
        assert_eq!(field(&run, "harness"), choice.name());
        assert!(
            contract.iter().any(|name| name == choice.name()),
            "the contract's Harness enum {contract:?} does not name {}",
            choice.name()
        );
    }
}

/// The ids and start times of `count` runs, one to a minute, from midnight of 24 October 2026.
fn runs_one_to_a_minute(count: usize) -> Vec<(String, String)> {
    (0..count)
        .map(|n| {
            let (hour, minute) = (n / 60, n % 60);
            (
                format!("20261024-{hour:02}{minute:02}-aaaaa"),
                format!("2026-10-24T{hour:02}:{minute:02}:00Z"),
            )
        })
        .collect()
}

/// A list settles the runs it returns, and only those: the many others that say `running` with no owner are not
/// rewritten, so a store left with thousands of crashed runs costs a request no more than a store with a few.
#[test]
fn listruns_settles_only_the_rows_it_returns() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let runs = runs_one_to_a_minute(120);
    for (id, at) in &runs {
        write_run(project, id, "hello", "Say hello", at, RunStatus::Running);
    }
    let asked = Instant::now();
    let rows = rows_of(&call(&f, "GET", "/api/runs?limit=5", None));
    assert!(
        asked.elapsed() < Duration::from_secs(3),
        "{:?}",
        asked.elapsed()
    );
    // The five newest, each read as halted.
    let listed: Vec<String> = rows.iter().map(|r| field(r, "run_id")).collect();
    let expected: Vec<String> = runs
        .iter()
        .rev()
        .take(5)
        .map(|(id, _)| id.clone())
        .collect();
    assert_eq!(listed, expected);
    assert!(rows.iter().all(|r| field(r, "status") == "halted"));
    // On disk only those five were ended.
    let halted: Vec<&String> = runs
        .iter()
        .map(|(id, _)| id)
        .filter(|id| run_state(project, id).status == RunStatus::Halted)
        .collect();
    assert_eq!(halted.len(), 5, "{halted:?}");
}

/// A run whose folder cannot be written is left as it is and reads `running`, in the list and in `getRun`: it does not
/// make the whole history fail, and the other runs are still ended.
#[test]
fn a_run_in_a_folder_that_cannot_be_written_reads_running_and_does_not_fail_the_list() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let runs = runs_one_to_a_minute(5);
    for (id, at) in &runs {
        write_run(project, id, "hello", "Say hello", at, RunStatus::Running);
    }
    let store = FileRunStore::existing(project).unwrap().unwrap();
    let locked_id = &runs[2].0;
    let locked = store.runs_dir().join(locked_id);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o500)).unwrap();
    // A user who can write anyway (root) cannot make the folder unwritable: nothing to test then.
    let probe = locked.join("probe");
    if fs::write(&probe, "x").is_ok() {
        fs::remove_file(&probe).unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();
        return;
    }
    let listed = call(&f, "GET", "/api/runs?limit=5", None);
    let single = call(&f, "GET", &format!("/api/runs/{locked_id}"), None);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();
    let rows = rows_of(&listed);
    assert_eq!(rows.len(), 5);
    for row in &rows {
        let expected = if field(row, "run_id") == *locked_id {
            "running"
        } else {
            "halted"
        };
        assert_eq!(field(row, "status"), expected, "{row:?}");
    }
    assert_eq!(single.status, 200, "{}", single.body);
    let status = single
        .json()
        .get("run")
        .and_then(|run| run.get("status"))
        .and_then(Json::as_str)
        .map(str::to_string);
    assert_eq!(status.as_deref(), Some("running"));
    assert_eq!(run_state(project, locked_id).status, RunStatus::Running);
}

/// A folder that is a link to another run's folder is not a run: `getRun` does not follow it and the list leaves it
/// out. A name that is no run id and a run that does not exist are refused the same way.
#[test]
fn getrun_and_listruns_do_not_follow_a_link_in_the_place_of_a_run_folder() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0100-aaaaa",
        "hello",
        "Say hello",
        "2026-10-24T01:00:00Z",
        RunStatus::Passed,
    );
    let store = FileRunStore::existing(project).unwrap().unwrap();
    let linked = "20261024-0200-bbbbb";
    std::os::unix::fs::symlink(
        store.runs_dir().join("20261024-0100-aaaaa"),
        store.runs_dir().join(linked),
    )
    .unwrap();
    for id in [linked, "20261024-0300-ccccc", "20261024-0100-AAAAA", ".."] {
        let reply = call(&f, "GET", &format!("/api/runs/{id}"), None);
        assert_eq!(reply.status, 404, "{id}: {}", reply.body);
    }
    let ok = call(&f, "GET", "/api/runs/20261024-0100-aaaaa", None);
    assert_eq!(ok.status, 200, "{}", ok.body);
    let ids: Vec<String> = rows_of(&call(&f, "GET", "/api/runs", None))
        .iter()
        .map(|r| field(r, "run_id"))
        .collect();
    assert_eq!(ids, vec!["20261024-0100-aaaaa".to_string()]);
}

/// A start is not kept waiting by a list of a store full of crashed runs.
#[test]
fn a_start_is_not_held_up_by_a_list_of_many_abandoned_runs() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let project = f.project.path();
    for (id, at) in &runs_one_to_a_minute(120) {
        write_run(project, id, "hello", "Say hello", at, RunStatus::Running);
    }
    std::thread::scope(|scope| {
        let listing = scope.spawn(|| call(&f, "GET", "/api/runs?limit=5", None));
        std::thread::sleep(Duration::from_millis(20));
        let asked = Instant::now();
        let started = call(&f, "POST", "/api/run", Some(run_body()));
        assert_eq!(started.status, 202, "{}", started.body);
        assert!(
            asked.elapsed() < Duration::from_secs(5),
            "{:?}",
            asked.elapsed()
        );
        assert_eq!(rows_of(&listing.join().unwrap()).len(), 5);
    });
}

/// A goal that is not a string reads as no goal, so a state with one is still listed, and a run that says `running`
/// with no owner is still ended.
#[test]
fn listruns_reads_a_goal_that_is_not_a_string_as_empty_and_still_ends_the_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "gone",
        "2026-10-24T04:12:05Z",
        RunStatus::Running,
    );
    let state = project.join(".konductor/runs/20261024-0412-aaaaa/state.json");
    let text = fs::read_to_string(&state)
        .unwrap()
        .replace("\"goal\": \"gone\"", "\"goal\": null");
    assert!(text.contains("\"goal\": null"));
    fs::write(&state, text).unwrap();
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "goal"), "");
    assert_eq!(field(&rows[0], "status"), "halted");
    assert_eq!(
        run_state(project, "20261024-0412-aaaaa").status,
        RunStatus::Halted
    );
}

/// With no `limit` a list has 50 rows, and with 200 it has all 51.
#[test]
fn listruns_gives_fifty_rows_without_a_limit() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for (id, at) in &runs_one_to_a_minute(51) {
        write_run(
            f.project.path(),
            id,
            "hello",
            "Say hello",
            at,
            RunStatus::Passed,
        );
    }
    assert_eq!(rows_of(&call(&f, "GET", "/api/runs", None)).len(), 50);
    assert_eq!(
        rows_of(&call(&f, "GET", "/api/runs?limit=200", None)).len(),
        51
    );
}

/// A minute is read whole: two runs whose ids are in one minute, and whose order by id is against their order by the
/// second they started in, give the later one for `limit=1`.
#[test]
fn listruns_reads_a_minute_whole_before_it_cuts_to_the_limit() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-zzzzz",
        "hello",
        "Early",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "Late",
        "2026-10-24T04:12:50Z",
        RunStatus::Passed,
    );
    let rows = rows_of(&call(&f, "GET", "/api/runs?limit=1", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "goal"), "Late");
}

#[test]
fn listruns_skips_a_run_folder_that_has_no_readable_state() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "Fine",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    fs::create_dir(project.join(".konductor/runs/20261024-0413-bbbbb")).unwrap();
    fs::create_dir(project.join(".konductor/runs/20261024-0414-ccccc")).unwrap();
    fs::write(
        project.join(".konductor/runs/20261024-0414-ccccc/state.json"),
        "not json",
    )
    .unwrap();
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "run_id"), "20261024-0412-aaaaa");
}

#[test]
fn a_folder_whose_state_names_another_run_is_neither_listed_nor_read() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "Fine",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    // A copy of the folder under another run id: its state still says `20261024-0412-aaaaa`.
    let runs = project.join(".konductor/runs");
    fs::create_dir(runs.join("20261024-0413-bbbbb")).unwrap();
    fs::copy(
        runs.join("20261024-0412-aaaaa/state.json"),
        runs.join("20261024-0413-bbbbb/state.json"),
    )
    .unwrap();
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "run_id"), "20261024-0412-aaaaa");
    let copy = call(&f, "GET", "/api/runs/20261024-0413-bbbbb", None);
    assert_eq!(copy.status, 404, "{}", copy.body);
    let own = call(&f, "GET", "/api/runs/20261024-0412-aaaaa", None);
    assert_eq!(own.status, 200, "{}", own.body);
}

#[test]
fn listruns_reads_a_run_whose_owner_is_gone_as_halted_like_getrun() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "run_id"), run_id);
    assert_eq!(field(&rows[0], "status"), "halted");
    assert_eq!(field(&rows[0], "goal"), "Say hello");
}

#[test]
fn listruns_shows_the_run_that_is_active_as_running_and_a_run_started_by_the_api_with_its_goal() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-list-live");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let started = call(
        &f,
        "POST",
        "/api/run",
        Some("{\"params\":{\"goal\":\"Say it twice\"}}"),
    );
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = field(&started.json(), "run_id");
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "run_id"), run_id);
    assert_eq!(field(&rows[0], "status"), "running");
    assert_eq!(field(&rows[0], "goal"), "Say it twice");
    // Let the run end, so the server can stop.
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
}

#[test]
fn listruns_gives_each_run_the_finished_at_and_harness_that_getrun_gives() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-list-ends");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let started = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
    let running = field(&started.json(), "run_id");
    write_run(
        f.project.path(),
        "20261024-0412-aaaaa",
        "hello",
        "Add a greeting",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        f.project.path(),
        "20261024-0430-bbbbb",
        "hello",
        "Add a changelog line",
        "2026-10-24T04:30:11Z",
        RunStatus::Halted,
    );
    // `write_run` ends a run at its start. This one ends later, so a row that took `started_at` for `finished_at`
    // would differ from the exact value below.
    {
        let mut store = FileRunStore::open(f.project.path()).unwrap();
        let text = store.read_state("20261024-0430-bbbbb").unwrap().unwrap();
        let mut later = Run::from_text(&text).unwrap();
        later.finished_at = Some(parse_timestamp("2026-10-24T04:41:37Z").unwrap());
        store
            .write_state("20261024-0430-bbbbb", &later.to_text())
            .unwrap();
    }
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 3);
    for row in &rows {
        let id = field(row, "run_id");
        let reply = call(&f, "GET", &format!("/api/runs/{id}"), None);
        let run = reply.json().get("run").cloned().unwrap();
        assert_eq!(row.get("finished_at"), run.get("finished_at"), "{id}");
        assert_eq!(row.get("harness"), run.get("harness"), "{id}");
    }
    let row_of = |id: &str| rows.iter().find(|r| field(r, "run_id") == id).unwrap();
    assert_eq!(row_of(&running).get("finished_at"), Some(&Json::Null));
    assert_eq!(field(row_of(&running), "status"), "running");
    assert_eq!(
        field(row_of("20261024-0412-aaaaa"), "finished_at"),
        "2026-10-24T04:12:05Z"
    );
    assert_eq!(
        field(row_of("20261024-0430-bbbbb"), "finished_at"),
        "2026-10-24T04:41:37Z"
    );
    assert_eq!(field(row_of("20261024-0430-bbbbb"), "harness"), "fake");
    assert!(!field(row_of(&running), "harness").is_empty());
    // Let the run end, so the server can stop.
    release_pipe(&fifo);
    wait_for_status(&f, &running, "passed");
}

#[test]
fn getrun_of_a_run_whose_owner_is_gone_reads_halted_and_the_state_is_written() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let run = reply.json().get("run").cloned().unwrap();
    assert_eq!(run.get("status").and_then(Json::as_str), Some("halted"));
    assert_eq!(run.get("exit_code").and_then(Json::as_u64), Some(1));
    let stages = run.get("stages").unwrap();
    assert_eq!(
        stages
            .get("write")
            .and_then(|s| s.get("status"))
            .and_then(Json::as_str),
        Some("blocked")
    );
    assert_eq!(
        stages
            .get("write")
            .and_then(|s| s.get("reason"))
            .and_then(Json::as_str),
        Some("SESSION_FAILED")
    );
    assert_eq!(
        stages
            .get("review")
            .and_then(|s| s.get("status"))
            .and_then(Json::as_str),
        Some("pending")
    );
    let on_disk = FileRunStore::open(f.project.path())
        .unwrap()
        .read_state(&run_id)
        .unwrap()
        .unwrap();
    assert_eq!(Run::from_text(&on_disk).unwrap().status, RunStatus::Halted);
}

/// There is no JSON schema validator in these tests, so this asserts the keys that the contract's `Run` requires and the
/// shape of `checks`: one state for each check the state document holds, whatever kind the check is.
#[test]
fn a_run_answer_holds_one_check_state_for_each_check() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    let mut held = Run::from_text(&store.read_state(&run_id).unwrap().unwrap()).unwrap();
    held.checks
        .insert("tests-pass".to_string(), CheckState::Verified);
    held.checks
        .insert("plan-exists".to_string(), CheckState::Deferred);
    store.write_state(&run_id, &held.to_text()).unwrap();
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let run = reply.json().get("run").cloned().unwrap();
    let Json::Object(fields) = &run else {
        panic!("the run is not an object");
    };
    let keys: Vec<&str> = fields.keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        [
            "checks",
            "exit_code",
            "finished_at",
            "goal",
            "harness",
            "order",
            "run_id",
            "stages",
            "started_at",
            "status",
            "workflow",
        ]
    );
    let checks = run.get("checks").expect("checks");
    assert_eq!(
        checks.get("tests-pass").and_then(Json::as_str),
        Some("verified")
    );
    assert_eq!(
        checks.get("plan-exists").and_then(Json::as_str),
        Some("deferred")
    );
    let Json::Object(entries) = checks else {
        panic!("checks is not an object");
    };
    assert_eq!(entries.len(), 2);
}

#[test]
fn getrun_while_another_process_holds_the_lock_only_reads() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    let run = reply.json().get("run").cloned().unwrap();
    assert_eq!(run.get("status").and_then(Json::as_str), Some("running"));
    let on_disk = FileRunStore::open(f.project.path())
        .unwrap()
        .read_state(&run_id)
        .unwrap()
        .unwrap();
    assert_eq!(Run::from_text(&on_disk).unwrap().status, RunStatus::Running);
}

#[test]
fn getrun_in_a_project_that_never_ran_anything_makes_no_folder() {
    let _serial = one_at_a_time();
    let f = signed_in();
    assert_eq!(
        call(&f, "GET", "/api/runs/20261024-0412-a7b3c", None).code(),
        "not_found"
    );
    assert!(!f.project.path().join(".konductor/runs").exists());
}

// ---------------------------------------------------------------------------------------------------------------
// getRunEvents

fn get_at(port: u16, token: &str, path: &str) -> Reply {
    let head = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\r\n"
    );
    raw(port, head.as_bytes())
}

fn events_in(reply: &Reply) -> Vec<Json> {
    reply
        .json()
        .get("events")
        .and_then(Json::as_array)
        .expect("events")
        .to_vec()
}

fn seq_of(event: &Json) -> u64 {
    event.get("seq").and_then(Json::as_u64).expect("seq")
}

fn kind_of(event: &Json) -> String {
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

fn next_of(reply: &Reply) -> u64 {
    reply
        .json()
        .get("next")
        .and_then(Json::as_u64)
        .expect("next")
}

fn finished_of(reply: &Reply) -> bool {
    reply.json().get("finished") == Some(&Json::Bool(true))
}

fn events_path(run_id: &str, query: &str) -> String {
    format!("/api/runs/{run_id}/events{query}")
}

/// Waits for `count` polls to be waiting. The count comes from the server and nothing sleeps: the loop gives up the
/// processor between looks and ends at a deadline.
fn await_waiting(f: &Fixture, count: usize) {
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
fn release_pipe(fifo: &Path) {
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
struct Held {
    f: Fixture,
    fifo: PathBuf,
    run_id: String,
    _dir: TempDir,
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
    fn release(&self) {
        release_pipe(&self.fifo);
    }

    fn token(&self) -> String {
        self.f.token.clone().unwrap()
    }

    fn poll(&self, query: &str) -> Reply {
        call(&self.f, "GET", &events_path(&self.run_id, query), None)
    }
}

fn held() -> Held {
    held_after(|_| {})
}

/// [`held`] with `setup` run on the fixture before the run starts.
fn held_after(setup: impl FnOnce(&Fixture)) -> Held {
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
fn follow(port: u16, token: &str, run_id: &str) -> Vec<Json> {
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
fn put_run(project: &Path, stages: [StageStatus; 2], status: RunStatus, logged: bool) -> String {
    put_run_with(project, stages, status, logged, None)
}

/// [`put_run`] with the hub of a server as the sink of the store that writes the state, which a run of that server has.
fn put_run_with(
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
    let finished = status != RunStatus::Running;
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

fn events_file(project: &Path, run_id: &str) -> PathBuf {
    project
        .join(".konductor/runs")
        .join(run_id)
        .join("events.jsonl")
}

// ---------------------------------------------------------------------------------------------------------------
// The workflow a run used

fn workflow_path(run_id: &str) -> String {
    format!("/api/runs/{run_id}/workflow")
}

fn run_copy(project: &Path, run_id: &str) -> PathBuf {
    project
        .join(".konductor/runs")
        .join(run_id)
        .join("workflow.yml")
}

/// A run that has a state and no copy of its workflow, as a run of a version before copies were kept.
fn run_without_copy(f: &Fixture) -> String {
    put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    )
}

/// What a read of the workflow of a run gives: the status, the code of an error, and the body.
fn read_workflow_of(f: &Fixture, run_id: &str) -> (u16, String, Json) {
    let reply = call(f, "GET", &workflow_path(run_id), None);
    (reply.status, reply.code(), reply.json())
}

#[test]
fn a_run_keeps_the_text_it_started_from_and_the_read_says_whether_the_file_changed() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-workflow-copy-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let started = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    // The first stage waits on the pipe, so the run is open while the file is edited.
    wait_for_status(&f, &run_id, "running");
    // The copy is the bytes that were hashed, kept where only the owner reads them.
    let copy = fs::read(run_copy(f.project.path(), &run_id)).unwrap();
    assert_eq!(copy, HELLO.as_bytes());
    assert_eq!(sha256_hex(&copy), hash_of(&f));
    use std::os::unix::fs::PermissionsExt;
    let mode = fs::metadata(run_copy(f.project.path(), &run_id))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    // The file is as it was: the text, and `changed` false.
    let (status, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(status, 200, "{body:?}");
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(false)));
    // The reply holds those two fields and no other.
    let Json::Object(fields) = &body else {
        panic!("the reply is not an object");
    };
    assert_eq!(
        fields.keys().map(String::as_str).collect::<Vec<_>>(),
        ["changed", "text"]
    );
    // After an edit the read gives the old text and says the file changed.
    let edited = HELLO.replace("Say hello", "Say goodbye");
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&edited, Some(&hash_of(&f)))),
    );
    assert_eq!(saved.status, 200, "{}", saved.body);
    let (status, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(status, 200, "{body:?}");
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(true)));
    // Putting the text back makes the file the one the run used again.
    let restored = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(HELLO, Some(&hash_of(&f)))),
    );
    assert_eq!(restored.status, 200, "{}", restored.body);
    let (_, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(body.get("changed"), Some(&Json::Bool(false)));
    // A saved file that is gone no longer matches either.
    fs::remove_file(f.project.path().join(".konductor/workflows/hello.yml")).unwrap();
    let (status, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(status, 200, "{body:?}");
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(true)));
    // A copy whose bytes are not the ones the run hashed is refused, and its text is not shown.
    let swapped = HELLO.replace("Say hello", "swapped-marker-text");
    fs::write(run_copy(f.project.path(), &run_id), &swapped).unwrap();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(
        !reply.body.contains("swapped-marker-text"),
        "{}",
        reply.body
    );
    fs::write(run_copy(f.project.path(), &run_id), HELLO).unwrap();
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
}

/// A finished run of `workflow` that started from `scope` (`None` for a state from before the place was kept), whose
/// state records the hash of `copy` and whose folder holds `copy`.
fn run_of(f: &Fixture, workflow: &str, scope: Option<&str>, copy: &str) -> String {
    let run_id = run_without_copy(f);
    let state = f
        .project
        .path()
        .join(".konductor/runs")
        .join(&run_id)
        .join("state.json");
    let mut run = Run::from_text(&fs::read_to_string(&state).unwrap()).unwrap();
    run.workflow = workflow.to_string();
    run.scope = scope.map(str::to_string);
    run.workflow_hash = Some(sha256_hex(copy.as_bytes()));
    fs::write(&state, run.to_text()).unwrap();
    fs::write(run_copy(f.project.path(), &run_id), copy).unwrap();
    run_id
}

fn changed_of(f: &Fixture, run_id: &str) -> bool {
    let (status, code, body) = read_workflow_of(f, run_id);
    assert_eq!(status, 200, "{code} {body:?}");
    match body.get("changed") {
        Some(Json::Bool(changed)) => *changed,
        other => panic!("changed is {other:?}"),
    }
}

/// The path of a file of the user folder, which is made if it is not there.
fn user_file(f: &Fixture, name: &str) -> PathBuf {
    let folder = f.home.path().join(".konductor/workflows");
    fs::create_dir_all(&folder).unwrap();
    folder.join(format!("{name}.yml"))
}

fn project_file(f: &Fixture, name: &str) -> PathBuf {
    f.project
        .path()
        .join(format!(".konductor/workflows/{name}.yml"))
}

#[test]
fn a_run_of_a_user_workflow_is_compared_with_the_user_file_even_with_no_project_file_of_that_name()
{
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::write(user_file(&f, "mine"), HELLO).unwrap();
    assert!(!project_file(&f, "mine").exists());
    let run_id = run_of(&f, "mine", Some("user"), HELLO);
    assert!(!changed_of(&f, &run_id));
    // A project file of the same name does not stand in for it, whatever it holds.
    fs::write(project_file(&f, "mine"), "name: other\n").unwrap();
    assert!(!changed_of(&f, &run_id));
    // An edit of the user file does.
    fs::write(user_file(&f, "mine"), format!("{HELLO}# edited\n")).unwrap();
    assert!(changed_of(&f, &run_id));
}

#[test]
fn a_run_of_a_project_workflow_is_not_compared_with_a_user_file_of_that_name() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::write(user_file(&f, "hello"), HELLO).unwrap();
    fs::write(project_file(&f, "hello"), format!("{HELLO}# edited\n")).unwrap();
    let run_id = run_of(&f, "hello", Some("project"), HELLO);
    assert!(changed_of(&f, &run_id));
    fs::write(project_file(&f, "hello"), HELLO).unwrap();
    assert!(!changed_of(&f, &run_id));
}

#[test]
fn a_run_of_a_shipped_workflow_is_compared_with_the_built_in_text() {
    let _serial = one_at_a_time();
    let shipped = shipped_text();
    let table = Library::from_rows(vec![row("built-in", Some(shipped.clone()))]).unwrap();
    let f = signed_in_library(Placement::Project, table);
    // A project file of the same name does not stand in for the built-in one.
    fs::write(project_file(&f, "built-in"), "name: other\n").unwrap();
    let same = run_of(&f, "built-in", Some("shipped"), &shipped);
    assert!(!changed_of(&f, &same));
    // A run of an earlier build's text reads as changed.
    let earlier = run_of(&f, "built-in", Some("shipped"), "name: earlier\n");
    assert!(changed_of(&f, &earlier));
}

#[test]
fn a_state_with_no_place_is_looked_up_as_a_bare_name() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_of(&f, "hello", None, HELLO);
    assert!(!changed_of(&f, &run_id));
    fs::write(project_file(&f, "hello"), format!("{HELLO}# edited\n")).unwrap();
    assert!(changed_of(&f, &run_id));
    fs::remove_file(project_file(&f, "hello")).unwrap();
    assert!(changed_of(&f, &run_id));
}

#[test]
fn a_run_from_a_place_this_build_does_not_know_reads_changed() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // The project file holds exactly the copy, so only the unknown place makes it read as changed.
    let run_id = run_of(&f, "hello", Some("future"), HELLO);
    assert_eq!(
        fs::read_to_string(project_file(&f, "hello")).unwrap(),
        HELLO
    );
    assert!(changed_of(&f, &run_id));
}

#[cfg(unix)]
#[test]
fn a_user_file_that_is_a_link_or_over_the_size_limit_reads_as_changed() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_of(&f, "mine", Some("user"), HELLO);
    fs::write(user_file(&f, "mine"), HELLO).unwrap();
    assert!(!changed_of(&f, &run_id));
    // A link to a file with the same text is not read.
    let real = f.home.path().join("real.yml");
    fs::write(&real, HELLO).unwrap();
    fs::remove_file(user_file(&f, "mine")).unwrap();
    std::os::unix::fs::symlink(&real, user_file(&f, "mine")).unwrap();
    assert!(changed_of(&f, &run_id));
    // A file over the size limit is not read, whatever its start holds.
    fs::remove_file(user_file(&f, "mine")).unwrap();
    let limit = workflow_core::limits::MAX_FILE_BYTES;
    fs::write(
        user_file(&f, "mine"),
        format!("{HELLO}{}", "#".repeat(limit)),
    )
    .unwrap();
    assert!(changed_of(&f, &run_id));
}

#[test]
fn a_state_that_records_no_hash_reads_changed_even_when_the_saved_file_has_the_text_of_the_copy() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // `put_run` writes a state with no `workflow_hash`, and the saved `hello.yml` holds exactly the copy.
    let run_id = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &run_id), HELLO).unwrap();
    assert_eq!(
        fs::read_to_string(f.project.path().join(".konductor/workflows/hello.yml")).unwrap(),
        HELLO
    );
    let (status, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(status, 200, "{body:?}");
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(true)));
}

/// A saved file that the server cannot open (mode 000) reads as changed, like one that is gone. Mode 000 stops no one
/// who is root, so a run as root fails and says why.
#[cfg(unix)]
#[test]
fn a_saved_file_the_server_cannot_open_reads_changed_and_the_copy_is_still_given() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &run_id), HELLO).unwrap();
    let saved = f.project.path().join(".konductor/workflows/hello.yml");
    fs::set_permissions(&saved, fs::Permissions::from_mode(0o000)).unwrap();
    let unreadable = fs::File::open(&saved).is_err();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    fs::set_permissions(&saved, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(
        unreadable,
        "mode 000 is still readable here (running as root), so this test would check nothing: run it as another user"
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    let body = reply.json();
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(true)));
}

#[test]
fn a_run_with_no_copy_is_404_workflow_not_kept_and_an_unknown_run_is_404_not_found() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    let (status, code, body) = read_workflow_of(&f, &run_id);
    assert_eq!(
        (status, code.as_str()),
        (404, "workflow_not_kept"),
        "{body:?}"
    );
    assert!(body.get("text").is_none());
    for id in [
        "20261024-0412-zzzzz",
        "not-a-run-id",
        "..",
        "20261024-0412-a7b3c%2F..",
    ] {
        let (status, code, _) = read_workflow_of(&f, id);
        assert_eq!((status, code.as_str()), (404, "not_found"), "{id}");
    }
    // A project that never ran anything has no run folder to look in.
    let fresh = signed_in();
    let (status, code, _) = read_workflow_of(&fresh, "20261024-0412-a7b3c");
    assert_eq!((status, code.as_str()), (404, "not_found"));
}

#[test]
fn a_copy_that_is_a_link_is_refused_and_nothing_is_read_through_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    let outside = f.project.path().join("outside.yml");
    fs::write(&outside, "name: secret-text-outside\n").unwrap();
    std::os::unix::fs::symlink(&outside, run_copy(f.project.path(), &run_id)).unwrap();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(
        !reply.body.contains("secret-text-outside")
            && !reply.body.contains(f.project.path().to_str().unwrap()),
        "{}",
        reply.body
    );
}

#[test]
fn a_copy_that_is_not_a_file_is_refused() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    fs::create_dir(run_copy(f.project.path(), &run_id)).unwrap();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    // A pipe is not a file either, and is not opened, so the read does not wait for a writer.
    let piped = run_without_copy(&f);
    assert!(Command::new("mkfifo")
        .arg(run_copy(f.project.path(), &piped))
        .status()
        .unwrap()
        .success());
    let reply = call(&f, "GET", &workflow_path(&piped), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
}

#[test]
fn a_copy_over_the_size_limit_of_a_workflow_is_refused_and_one_at_the_limit_is_read() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let limit = workflow_core::limits::MAX_FILE_BYTES;
    let fits = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &fits), "#".repeat(limit)).unwrap();
    let (status, _, body) = read_workflow_of(&f, &fits);
    assert_eq!(status, 200);
    assert_eq!(
        body.get("text").and_then(Json::as_str).map(str::len),
        Some(limit)
    );
    let over = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &over), "#".repeat(limit + 1)).unwrap();
    let reply = call(&f, "GET", &workflow_path(&over), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(!reply.body.contains('#'), "{}", reply.body);
}

#[test]
fn a_copy_that_is_not_utf8_is_refused() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &run_id), [0x66, 0xff, 0xfe]).unwrap();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
}

#[test]
fn the_workflow_of_a_run_is_guarded_like_the_other_reads_and_listed_as_served() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    assert_list_is_guarded(&f, &workflow_path(&run_id));
    // A trailing slash, or another suffix, is another path.
    for path in [
        format!("/api/runs/{run_id}/workflow/"),
        format!("/api/runs/{run_id}/workflows"),
        "/api/runs//workflow".to_string(),
    ] {
        assert_eq!(call(&f, "GET", &path, None).code(), "not_found", "{path}");
    }
}

#[test]
fn events_are_listed_in_capabilities_and_answer_on_their_path() {
    let _serial = one_at_a_time();
    let mut f = fixture(None);
    let json = session_of(&mut f);
    let listed: Vec<&str> = json
        .get("capabilities")
        .and_then(Json::as_array)
        .unwrap()
        .iter()
        .filter_map(Json::as_str)
        .collect();
    assert!(listed.contains(&"getRunEvents"), "{listed:?}");
    let reply = call(&f, "GET", &events_path("20261024-0412-a7b3c", ""), None);
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (404, "not_found"),
        "{}",
        reply.body
    );
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("There is no run with this id.")
    );
}

#[test]
fn events_check_the_guards_in_the_order_of_the_contract() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = events_path("20261024-0412-a7b3c", "?after=x");
    let code = |reply: Reply| (reply.status, reply.code());
    // Host, then the method, then Origin, then the token, and the query last of these.
    let bad_host = call_with(&f, "GET", &path, None, &|name, v| {
        (name != "Host")
            .then_some(v)
            .or(Some("evil.example".to_string()))
    });
    assert_eq!(code(bad_host), (403, "forbidden_host".to_string()));
    let post = call(&f, "POST", &path, Some("{}"));
    assert_eq!(post.status, 405);
    assert_eq!(post.header("allow"), Some("GET"));
    let cross_site = {
        let head = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: http://evil.example\r\nAuthorization: Bearer {}\r\n\r\n",
            f.port,
            f.token.clone().unwrap()
        );
        raw(f.port, head.as_bytes())
    };
    assert_eq!(code(cross_site), (403, "forbidden_origin".to_string()));
    let no_token = call_with(&f, "GET", &path, None, &|name, v| {
        (name != "Authorization").then_some(v)
    });
    assert_eq!(code(no_token), (401, "unauthorized".to_string()));
    // With everything right, the query is checked next.
    assert_eq!(
        code(call(&f, "GET", &path, None)),
        (400, "bad_request".to_string())
    );
}

#[test]
fn events_check_the_query_then_the_run_then_after() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let unknown = "20261024-0412-a7b3c";
    // The query comes before the run.
    let reply = call(&f, "GET", &events_path(unknown, "?wait=26"), None);
    assert_eq!((reply.status, reply.code().as_str()), (400, "bad_request"));
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("`wait` is not valid.")
    );
    // Then the run, for a run that is not there and for an id that is no id.
    for id in [unknown, "not-a-run-id", "20261024-0412-A7B3C"] {
        let reply = call(&f, "GET", &events_path(id, "?after=99"), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (404, "not_found"),
            "{id}"
        );
    }
    // Then `after` against the run.
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
    );
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let past = call(&f, "GET", &events_path(&run_id, "?after=2"), None);
    assert_eq!((past.status, past.code().as_str()), (400, "bad_request"));
    assert_eq!(
        past.json().get("error").and_then(Json::as_str),
        Some("`after` is past the last event of the run.")
    );
    assert_eq!(
        call(&f, "GET", &events_path(&run_id, "?after=1"), None).status,
        200
    );
}

#[test]
fn events_refuse_an_after_or_a_wait_that_is_not_a_whole_number_in_range_or_is_given_twice() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-a7b3c";
    for query in [
        "?after=01",
        "?after=-1",
        "?after=%2B1",
        "?after=1.5",
        "?after=abc",
        "?after=",
        "?after=1e3",
        "?after=99999999999999999",
        "?after=9007199254740992",
        "?after=1&after=2",
        "?wait=26",
        "?wait=01",
        "?wait=-1",
        "?wait=x",
        "?wait=1&wait=2",
    ] {
        let reply = call(&f, "GET", &events_path(id, query), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_request"),
            "{query}"
        );
    }
    // The edges of what is valid reach the run, which is not there.
    for query in [
        "",
        "?after=0&wait=0",
        "?after=9007199254740991&wait=25&other=1",
    ] {
        let reply = call(&f, "GET", &events_path(id, query), None);
        assert_eq!(reply.status, 404, "{query}");
    }
}

#[test]
fn a_held_run_answers_at_once_with_its_running_event_and_no_more() {
    let _serial = one_at_a_time();
    let held = held();
    let reply = held.poll("");
    assert_eq!(reply.status, 200);
    let events = events_in(&reply);
    assert_eq!(events.len(), 1, "{}", reply.body);
    assert_eq!(kind_of(&events[0]), "write running");
    assert_eq!(
        events[0].get("run_id").and_then(Json::as_str),
        Some(held.run_id.as_str())
    );
    assert_eq!(
        (seq_of(&events[0]), next_of(&reply), finished_of(&reply)),
        (1, 1, false)
    );
    held.release();
}

/// The `outputs` of each stage of a run, in the order of the run, as `getRun` serves them.
fn outputs_by_stage(f: &Fixture, run_id: &str) -> Vec<(String, String, Vec<String>)> {
    let reply = call(f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let run = reply.json().get("run").cloned().unwrap();
    let stages = run.get("stages").cloned().unwrap();
    run.get("order")
        .and_then(Json::as_array)
        .unwrap()
        .iter()
        .map(|name| {
            let name = name.as_str().unwrap();
            let stage = stages.get(name).unwrap();
            let paths = stage
                .get("outputs")
                .and_then(Json::as_array)
                .unwrap_or_else(|| panic!("{name} has no outputs: {}", reply.body))
                .iter()
                .map(|p| p.as_str().unwrap().to_string())
                .collect();
            (
                name.to_string(),
                stage
                    .get("status")
                    .and_then(Json::as_str)
                    .unwrap()
                    .to_string(),
                paths,
            )
        })
        .collect()
}

fn paths(list: &[&str]) -> Vec<String> {
    list.iter().map(|p| p.to_string()).collect()
}

fn reply_reporting(list: &[&str]) -> String {
    let quoted: Vec<String> = list.iter().map(|p| format!("\"{p}\"")).collect();
    format!(
        "KONDUCTOR_RESULT {{\"status\": \"success\", \"outputs\": [{}]}}",
        quoted.join(", ")
    )
}

#[test]
fn a_run_shows_the_paths_a_stage_reported_once_it_passed_and_none_before() {
    let _serial = one_at_a_time();
    let held = held_after(|f| {
        f.entry.replies.lock().unwrap().insert(
            "write".to_string(),
            reply_reporting(&["DRAFT.md", "docs/NOTES.md"]),
        );
    });
    let started = vec![
        ("write".to_string(), "running".to_string(), Vec::new()),
        ("review".to_string(), "pending".to_string(), Vec::new()),
    ];
    assert_eq!(outputs_by_stage(&held.f, &held.run_id), started);
    held.release();
    let events = follow(held.f.port, &held.token(), &held.run_id);
    let done = wait_for_status(&held.f, &held.run_id, "passed");
    assert_eq!(done.get("exit_code").and_then(Json::as_u64), Some(0));
    assert_eq!(
        outputs_by_stage(&held.f, &held.run_id),
        vec![
            (
                "write".to_string(),
                "passed".to_string(),
                paths(&["DRAFT.md", "docs/NOTES.md"])
            ),
            ("review".to_string(), "passed".to_string(), Vec::new()),
        ]
    );
    // A `passed` event carries the same list. No other stage event has one.
    let carried: Vec<(String, Option<Vec<String>>)> = events
        .iter()
        .filter(|e| e.get("type").and_then(Json::as_str) == Some("stage_state"))
        .map(|e| {
            let list = e.get("outputs").map(|list| {
                list.as_array()
                    .unwrap()
                    .iter()
                    .map(|p| p.as_str().unwrap().to_string())
                    .collect()
            });
            (kind_of(e), list)
        })
        .collect();
    assert_eq!(
        carried,
        vec![
            ("write running".to_string(), None),
            (
                "write passed".to_string(),
                Some(paths(&["DRAFT.md", "docs/NOTES.md"]))
            ),
            ("review running".to_string(), None),
            ("review passed".to_string(), Some(Vec::new())),
        ]
    );
}

#[test]
fn a_blocked_stage_has_no_outputs_and_the_stage_before_it_keeps_its_own() {
    let _serial = one_at_a_time();
    let held = held_after(|f| {
        let mut replies = f.entry.replies.lock().unwrap();
        replies.insert("write".to_string(), reply_reporting(&["DRAFT.md"]));
        replies.insert("review".to_string(), "I forgot to report.".to_string());
    });
    held.release();
    let events = follow(held.f.port, &held.token(), &held.run_id);
    wait_for_status(&held.f, &held.run_id, "halted");
    assert_eq!(
        outputs_by_stage(&held.f, &held.run_id),
        vec![
            (
                "write".to_string(),
                "passed".to_string(),
                paths(&["DRAFT.md"])
            ),
            ("review".to_string(), "blocked".to_string(), Vec::new()),
        ]
    );
    let blocked = events
        .iter()
        .find(|e| kind_of(e) == "review blocked")
        .expect("the blocked event");
    assert!(blocked.get("outputs").is_none(), "{}", blocked.compact());
}

#[test]
fn a_state_from_before_outputs_were_kept_reads_with_none_for_every_stage() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-aaaaa";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let mut run = Run {
        run_id: id.to_string(),
        workflow: "hello".to_string(),
        harness: "fake".to_string(),
        goal: "Say hello".to_string(),
        status: RunStatus::Passed,
        started_at: 1_700_000_000_000,
        finished_at: Some(1_700_000_001_000),
        exit_code: Some(0),
        stages: vec![StageState {
            name: "write".to_string(),
            status: StageStatus::Passed,
            reported_outputs: paths(&["DRAFT.md"]),
            detail: None,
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
    assert_eq!(
        outputs_by_stage(&f, id),
        vec![(
            "write".to_string(),
            "passed".to_string(),
            paths(&["DRAFT.md"])
        )]
    );
    // The same document with no `reported_outputs` key, as an older server wrote it.
    run.stages[0].reported_outputs.clear();
    let text = run.to_text();
    let old = text.replace("  \"reported_outputs\": {},\n", "");
    assert_ne!(old, text);
    store.write_state(id, &old).unwrap();
    assert_eq!(
        outputs_by_stage(&f, id),
        vec![("write".to_string(), "passed".to_string(), Vec::new())]
    );
}

#[test]
fn a_blocked_stage_serves_its_detail_on_the_run_and_its_event_and_a_passed_one_serves_none() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-ddddd";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let mut run = state_with_reported(
        id,
        StageStatus::Blocked(workflow_core::Reason::OutputMissing),
        &[],
    );
    run.stages[0].detail = Some("DESIGN.md: not there".to_string());
    run.stages.insert(
        0,
        StageState {
            name: "plan".to_string(),
            status: StageStatus::Passed,
            reported_outputs: Vec::new(),
            detail: Some("a passed stage keeps none".to_string()),
        },
    );
    store.write_state(id, &run.to_text()).unwrap();
    let reply = call(&f, "GET", &format!("/api/runs/{id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let stages = reply
        .json()
        .get("run")
        .and_then(|r| r.get("stages"))
        .cloned()
        .unwrap();
    let detail_of = |stage: &Json| {
        stage
            .get("detail")
            .and_then(Json::as_str)
            .map(str::to_string)
    };
    assert_eq!(
        detail_of(stages.get("write").unwrap()).as_deref(),
        Some("DESIGN.md: not there"),
        "{}",
        reply.body
    );
    assert_eq!(
        detail_of(stages.get("plan").unwrap()),
        None,
        "{}",
        reply.body
    );
    let events = follow(f.port, f.token.as_ref().unwrap(), id);
    for event in &events {
        let want = (kind_of(event) == "write blocked").then_some("DESIGN.md: not there");
        assert_eq!(detail_of(event).as_deref(), want, "{}", event.compact());
    }
    assert!(events.iter().any(|e| kind_of(e) == "write blocked"));
}

fn state_with_reported(id: &str, status: StageStatus, reported: &[&str]) -> Run {
    let ended = status != StageStatus::Running;
    Run {
        run_id: id.to_string(),
        workflow: "hello".to_string(),
        harness: "fake".to_string(),
        goal: "Say hello".to_string(),
        status: if status == StageStatus::Passed {
            RunStatus::Passed
        } else {
            RunStatus::Halted
        },
        started_at: 1_700_000_000_000,
        finished_at: ended.then_some(1_700_000_001_000),
        exit_code: ended.then_some(if status == StageStatus::Passed { 0 } else { 1 }),
        stages: vec![StageState {
            name: "write".to_string(),
            status,
            reported_outputs: paths(reported),
            detail: None,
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
    }
}

#[test]
fn a_state_with_paths_that_leave_the_project_serves_only_the_ones_that_stay() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-bbbbb";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let run = state_with_reported(
        id,
        StageStatus::Passed,
        &["../x", "/abs", "ok.md", "a/../b"],
    );
    store.write_state(id, &run.to_text()).unwrap();
    assert_eq!(
        outputs_by_stage(&f, id),
        vec![("write".to_string(), "passed".to_string(), paths(&["ok.md"]))]
    );
}

#[test]
fn a_state_with_too_many_or_too_long_paths_serves_the_first_256_and_none_over_1024_bytes() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-ddddd";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let long = "x".repeat(2000);
    let many: Vec<String> = std::iter::once("first.md".to_string())
        .chain(std::iter::once(long))
        .chain((1..300).map(|n| format!("f{n}.md")))
        .collect();
    let reported: Vec<&str> = many.iter().map(String::as_str).collect();
    let run = state_with_reported(id, StageStatus::Passed, &reported);
    store.write_state(id, &run.to_text()).unwrap();
    let served = outputs_by_stage(&f, id);
    let (_, _, got) = &served[0];
    assert_eq!(got.len(), 256, "the cap is on the count served");
    assert_eq!(got[0], "first.md");
    assert_eq!(
        got[1], "f1.md",
        "the long path is dropped, its neighbours are not"
    );
    assert_eq!(got[255], "f255.md");
}

#[test]
fn a_stage_that_did_not_pass_serves_no_outputs_even_when_its_state_holds_some() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-ccccc";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let run = state_with_reported(id, StageStatus::Pending, &["ok.md"]);
    store.write_state(id, &run.to_text()).unwrap();
    assert_eq!(
        outputs_by_stage(&f, id),
        vec![("write".to_string(), "pending".to_string(), Vec::new())]
    );
}

#[test]
fn a_poll_that_waits_is_answered_when_the_held_stage_is_released() {
    let _serial = one_at_a_time();
    let held = held();
    let (port, token, id) = (held.f.port, held.token(), held.run_id.clone());
    let poll =
        std::thread::spawn(move || get_at(port, &token, &events_path(&id, "?after=1&wait=5")));
    await_waiting(&held.f, 1);
    held.release();
    let reply = poll.join().unwrap();
    let events = events_in(&reply);
    assert!(!events.is_empty(), "{}", reply.body);
    assert_eq!(seq_of(&events[0]), 2);
    assert_eq!(kind_of(&events[0]), "console write 1");
}

/// The only thing that changes while the poll waits is the hub: a console line is numbered and the log does not grow,
/// and the owner check is a minute away. A poll that does not watch the hub would answer when its wait ran out.
#[test]
fn a_waiting_poll_is_woken_by_a_new_console_line_alone() {
    let _serial = one_at_a_time();
    let held = held();
    let hub = held.f.server.as_ref().unwrap().events();
    let log = events_file(held.f.project.path(), &held.run_id);
    let length_before = fs::metadata(&log).unwrap().len();
    let (sender, receiver) = mpsc::channel();
    let (port, token, id) = (held.f.port, held.token(), held.run_id.clone());
    let poll = std::thread::spawn(move || {
        let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
    });
    await_waiting(&held.f, 1);
    hub.taps(
        &held.run_id,
        vec!["write".to_string(), "review".to_string()],
    )
    .tap("write")
    .line("a live line");
    let reply = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("the poll woke for the line");
    assert_eq!(kinds_of(&reply), ["console write 1"], "{}", reply.body);
    assert_eq!(next_of(&reply), 2);
    assert_eq!(
        fs::metadata(&log).unwrap().len(),
        length_before,
        "the log did not grow, so only the hub can have woken the poll"
    );
    held.release();
    poll.join().unwrap();
}

#[test]
fn a_wait_that_runs_out_answers_with_no_events_and_the_same_next() {
    let _serial = one_at_a_time();
    let held = held();
    let started = Instant::now();
    let reply = held.poll("?after=1&wait=1");
    assert!(
        started.elapsed() >= Duration::from_millis(900),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(
        (
            events_in(&reply).len(),
            next_of(&reply),
            finished_of(&reply)
        ),
        (0, 1, false)
    );
    held.release();
}

#[test]
fn a_poll_on_a_finished_run_answers_at_once_whatever_its_wait() {
    let _serial = one_at_a_time();
    let held = held();
    held.release();
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let last = seq_of(all.last().unwrap());
    let started = Instant::now();
    let reply = held.poll(&format!("?after={last}&wait=25"));
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(
        (
            events_in(&reply).len(),
            next_of(&reply),
            finished_of(&reply)
        ),
        (0, last, true)
    );
}

#[test]
fn a_follower_that_follows_to_the_end_reads_every_event_in_order() {
    let _serial = one_at_a_time();
    let held = held();
    held.release();
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let kinds: Vec<String> = all.iter().map(kind_of).collect();
    assert_eq!(
        kinds,
        [
            "write running",
            "console write 1",
            "console write 2",
            "write passed",
            "review running",
            "console review 1",
            "console review 2",
            "review passed",
            "run_finished passed"
        ]
    );
    // With no line dropped, the numbers are one run of the whole numbers from 1.
    let numbers: Vec<u64> = all.iter().map(seq_of).collect();
    assert_eq!(numbers, (1..=9).collect::<Vec<u64>>());
}

#[test]
fn a_follower_reads_the_lines_of_a_stage_before_run_finished() {
    let _serial = one_at_a_time();
    let held = held();
    held.release();
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let text = |e: &Json| {
        e.get("text")
            .and_then(Json::as_str)
            .unwrap_or("")
            .to_string()
    };
    let lines: Vec<(String, String)> = all
        .iter()
        .filter(|e| e.get("type").and_then(Json::as_str) == Some("console"))
        .map(|e| (kind_of(e), text(e)))
        .collect();
    assert_eq!(
        lines,
        [
            (
                "console write 1".to_string(),
                "Working on the write stage.".to_string()
            ),
            (
                "console write 2".to_string(),
                "Writing the result of the write stage.".to_string()
            ),
            (
                "console review 1".to_string(),
                "Working on the review stage.".to_string()
            ),
            (
                "console review 2".to_string(),
                "Writing the result of the review stage.".to_string()
            ),
        ]
    );
    let finished_at = all
        .iter()
        .position(|e| kind_of(e).starts_with("run_finished"))
        .unwrap();
    let last_line = all
        .iter()
        .rposition(|e| kind_of(e).starts_with("console"))
        .unwrap();
    assert!(last_line < finished_at);
}

#[test]
fn the_events_of_a_run_replay_to_what_getrun_says_at_each_step() {
    let _serial = one_at_a_time();
    let held = held();
    let status_of = |held: &Held| -> BTreeMap<String, String> {
        let run = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None)
            .json()
            .get("run")
            .cloned()
            .unwrap();
        let stages = run.get("stages").cloned().unwrap();
        run.get("order")
            .and_then(Json::as_array)
            .unwrap()
            .iter()
            .filter_map(Json::as_str)
            .map(|name| {
                let status = stages
                    .get(name)
                    .and_then(|s| s.get("status"))
                    .and_then(Json::as_str);
                (name.to_string(), status.unwrap_or("").to_string())
            })
            .collect()
    };
    let replayed = |events: &[Json]| -> BTreeMap<String, String> {
        let mut map: BTreeMap<String, String> = ["write", "review"]
            .iter()
            .map(|n| (n.to_string(), "pending".to_string()))
            .collect();
        for e in events {
            if e.get("type").and_then(Json::as_str) == Some("stage_state") {
                map.insert(
                    e.get("stage").and_then(Json::as_str).unwrap().to_string(),
                    e.get("status").and_then(Json::as_str).unwrap().to_string(),
                );
            }
        }
        map
    };
    let first = events_in(&held.poll(""));
    assert_eq!(replayed(&first), status_of(&held));
    held.release();
    let all = follow(held.f.port, &held.token(), &held.run_id);
    wait_for_status(&held.f, &held.run_id, "passed");
    assert_eq!(replayed(&all), status_of(&held));
}

#[test]
fn two_polls_wait_and_the_others_are_answered_at_once() {
    let _serial = one_at_a_time();
    let held = held();
    let (sender, receiver) = mpsc::channel();
    let polls: Vec<_> = (0..5)
        .map(|_| {
            let (port, token, id, sender) = (
                held.f.port,
                held.token(),
                held.run_id.clone(),
                sender.clone(),
            );
            std::thread::spawn(move || {
                let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
            })
        })
        .collect();
    for _ in 0..3 {
        let reply = receiver
            .recv_timeout(Duration::from_secs(10))
            .expect("three answer at once");
        assert_eq!(
            (
                events_in(&reply).len(),
                next_of(&reply),
                finished_of(&reply)
            ),
            (0, 1, false)
        );
    }
    assert_eq!(held.f.server.as_ref().unwrap().waiting_polls(), 2);
    assert!(receiver.try_recv().is_err(), "a fourth poll answered");
    held.release();
    for _ in 0..2 {
        let reply = receiver
            .recv_timeout(Duration::from_secs(10))
            .expect("the two that waited");
        assert!(!events_in(&reply).is_empty());
    }
    for poll in polls {
        poll.join().unwrap();
    }
}

#[test]
fn an_honest_call_is_answered_while_two_polls_wait() {
    let _serial = one_at_a_time();
    let held = held();
    let (sender, receiver) = mpsc::channel();
    let polls: Vec<_> = (0..32)
        .map(|_| {
            let (port, token, id, sender) = (
                held.f.port,
                held.token(),
                held.run_id.clone(),
                sender.clone(),
            );
            std::thread::spawn(move || {
                let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
            })
        })
        .collect();
    for _ in 0..30 {
        let reply = receiver
            .recv_timeout(Duration::from_secs(20))
            .expect("thirty answer at once");
        assert_eq!(reply.status, 200);
    }
    assert_eq!(held.f.server.as_ref().unwrap().waiting_polls(), 2);
    let started = Instant::now();
    assert_eq!(call(&held.f, "GET", "/api/workflow", None).status, 200);
    assert_eq!(
        call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None).status,
        200
    );
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
    assert!(TcpStream::connect(("127.0.0.1", held.f.port)).is_ok());
    held.release();
    for poll in polls {
        poll.join().unwrap();
    }
}

#[test]
fn a_poll_gives_its_place_back_when_it_ends_by_answer_by_time_or_by_the_client_leaving() {
    let _serial = one_at_a_time();
    let held = held();
    // By time.
    held.poll("?after=1&wait=1");
    assert_eq!(held.f.server.as_ref().unwrap().waiting_polls(), 0);
    // By the client leaving: its socket is closed after the poll began to wait.
    let mut stream = TcpStream::connect(("127.0.0.1", held.f.port)).unwrap();
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\r\n",
        events_path(&held.run_id, "?after=1&wait=25"),
        held.f.port,
        held.token()
    );
    stream.write_all(request.as_bytes()).unwrap();
    await_waiting(&held.f, 1);
    drop(stream);
    await_waiting(&held.f, 0);
    // By an answer.
    let (port, token, id) = (held.f.port, held.token(), held.run_id.clone());
    let poll =
        std::thread::spawn(move || get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
    await_waiting(&held.f, 1);
    held.release();
    poll.join().unwrap();
    assert_eq!(held.f.server.as_ref().unwrap().waiting_polls(), 0);
    // Each place came back: two polls wait again on a new run once this one ends.
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn a_client_that_half_closes_after_its_request_still_gets_its_answer() {
    let _serial = one_at_a_time();
    let held = held();
    let mut stream = TcpStream::connect(("127.0.0.1", held.f.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\r\n",
        events_path(&held.run_id, "?after=1&wait=25"),
        held.f.port,
        held.token()
    );
    stream.write_all(request.as_bytes()).unwrap();
    stream.shutdown(std::net::Shutdown::Write).unwrap();
    let mut bytes = Vec::new();
    let _ = stream.read_to_end(&mut bytes);
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.starts_with("HTTP/1.1 200"), "{text}");
    assert!(text.contains("\"events\":[]"), "{text}");
    held.release();
}

#[test]
fn a_poll_over_a_wait_limit_is_answered_at_once_with_no_extra_header() {
    let _serial = one_at_a_time();
    let held = held();
    let polls: Vec<_> = (0..2)
        .map(|_| {
            let (port, token, id) = (held.f.port, held.token(), held.run_id.clone());
            std::thread::spawn(move || get_at(port, &token, &events_path(&id, "?after=1&wait=25")))
        })
        .collect();
    await_waiting(&held.f, 2);
    let third = held.poll("?after=1&wait=25");
    assert_eq!(third.status, 200);
    assert_eq!(
        (
            events_in(&third).len(),
            next_of(&third),
            finished_of(&third)
        ),
        (0, 1, false)
    );
    assert!(third.header("retry-after").is_none());
    held.release();
    for poll in polls {
        poll.join().unwrap();
    }
}

#[test]
fn a_poll_ends_when_the_server_stops() {
    let _serial = one_at_a_time();
    let mut held = held();
    let (sender, receiver) = mpsc::channel();
    let polls: Vec<_> = (0..2)
        .map(|_| {
            let (port, token, id, sender) = (
                held.f.port,
                held.token(),
                held.run_id.clone(),
                sender.clone(),
            );
            std::thread::spawn(move || {
                let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
            })
        })
        .collect();
    await_waiting(&held.f, 2);
    held.f.server.take().unwrap().stop(Duration::from_secs(1));
    for _ in 0..2 {
        let reply = receiver
            .recv_timeout(Duration::from_secs(10))
            .expect("a poll ended with the server");
        assert_eq!(reply.status, 200);
    }
    held.release();
    for poll in polls {
        poll.join().unwrap();
    }
}

#[test]
fn the_last_thousand_lines_are_kept_and_the_answer_skips_the_seq_of_the_rest() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-events-many");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    *f.entry.console.lock().unwrap() = Some((0..1200).map(|n| format!("line {n}")).collect());
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    release_pipe(&fifo);
    // Read from the start after the run has ended, so no line was read before the ring dropped it.
    wait_for_status(&f, &run_id, "passed");
    let all = follow(f.port, f.token.as_ref().unwrap(), &run_id);
    let lines: Vec<&Json> = all
        .iter()
        .filter(|e| kind_of(e).starts_with("console write"))
        .collect();
    // The ring holds the last 1000 lines of the run: 1200 of `write` and 2 of `review` are 1202, and 202 are gone.
    assert_eq!(lines.len(), 998);
    let all_lines = all
        .iter()
        .filter(|e| kind_of(e).starts_with("console"))
        .count();
    assert_eq!(all_lines, 1000);
    // Number 1 is `write running`, and the first 202 lines took 2 to 203.
    assert_eq!(seq_of(lines[0]), 204);
    assert_eq!(lines[0].get("n").and_then(Json::as_u64), Some(203));
    assert_eq!(
        lines[0].get("text").and_then(Json::as_str),
        Some("line 202")
    );
}

/// The state of a run as it is now, with the statuses of its two stages and its own status changed, written through a
/// store that logs it, or as a file alone.
fn rewrite_run(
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

fn sign_in(f: &mut Fixture) {
    let reply = call(
        f,
        "POST",
        "/api/session",
        Some(&format!("{{\"code\":\"{CODE}\"}}")),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    f.token = reply
        .json()
        .get("token")
        .and_then(Json::as_str)
        .map(str::to_string);
}

/// Stops the server and starts another on the same project, as a restart of `flow view` does. The old token is gone.
fn restart(f: &mut Fixture) {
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

fn kinds_of(reply: &Reply) -> Vec<String> {
    events_in(reply).iter().map(kind_of).collect()
}

#[test]
fn a_secret_looking_value_in_a_line_is_removed_and_a_long_line_is_cut() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-events-secret");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    *f.entry.console.lock().unwrap() = Some(vec![
        "key ghp_abcdefghijklmnopqrstuvwxyz0123456789 end".to_string(),
        "word ".repeat(1900),
    ]);
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
    let all = follow(f.port, f.token.as_ref().unwrap(), &run_id);
    let text = |kind: &str| {
        all.iter()
            .find(|e| kind_of(e) == kind)
            .and_then(|e| e.get("text").and_then(Json::as_str))
            .map(str::to_string)
            .unwrap_or_else(|| panic!("no {kind}"))
    };
    assert_eq!(text("console write 1"), "key (not shown) end");
    assert_eq!(text("console write 2").len(), 8192);
}

#[test]
fn console_lines_are_gone_sixty_seconds_after_run_finished() {
    let _serial = one_at_a_time();
    let held = held();
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
    let with_lines = follow(held.f.port, &held.token(), &held.run_id);
    assert_eq!(with_lines.len(), 9);
    // At 59 seconds the lines are still kept, and at 61 they are gone and their numbers are skipped.
    held.f.clock.advance(59_000);
    assert_eq!(follow(held.f.port, &held.token(), &held.run_id).len(), 9);
    held.f.clock.advance(2_000);
    let after = follow(held.f.port, &held.token(), &held.run_id);
    let kinds: Vec<String> = after.iter().map(kind_of).collect();
    assert_eq!(
        kinds,
        [
            "write running",
            "write passed",
            "review running",
            "review passed",
            "run_finished passed"
        ]
    );
    let numbers: Vec<u64> = after.iter().map(seq_of).collect();
    assert_eq!(numbers, [1, 4, 5, 8, 9]);
}

#[test]
fn a_follower_whose_lines_are_gone_gets_an_empty_finished_answer_and_not_a_400() {
    let _serial = one_at_a_time();
    let held = held();
    // For a run that is still active, a number the run has not given out is a mistake.
    let ahead = held.poll("?after=5");
    assert_eq!((ahead.status, ahead.code().as_str()), (400, "bad_request"));
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
    follow(held.f.port, &held.token(), &held.run_id);
    held.f.clock.advance(61_000);
    // A follower that read lines which are gone is above the last stored number.
    let reply = held.poll("?after=12&wait=25");
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(
        (
            events_in(&reply).len(),
            next_of(&reply),
            finished_of(&reply)
        ),
        (0, 12, true)
    );
}

#[test]
fn an_answer_holds_at_most_one_mebibyte_of_events_and_the_rest_follows() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-events-big");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    *f.entry.console.lock().unwrap() = Some((0..200).map(|_| "word ".repeat(1600)).collect());
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
    let (mut after, mut answers, mut biggest, mut lines) = (0, 0, 0, 0);
    loop {
        let reply = get_at(
            f.port,
            f.token.as_ref().unwrap(),
            &events_path(&run_id, &format!("?after={after}&wait=5")),
        );
        answers += 1;
        biggest = biggest.max(reply.body.len());
        let events = events_in(&reply);
        lines += events
            .iter()
            .filter(|e| kind_of(e).starts_with("console write"))
            .count();
        if answers == 1 {
            assert!(!finished_of(&reply), "the first answer is only a part");
        }
        after = next_of(&reply);
        if finished_of(&reply) {
            break;
        }
    }
    assert_eq!(lines, 200);
    assert!(answers >= 2, "{answers}");
    assert!(biggest <= 1_048_576 + 16_384, "{biggest}");
}

#[test]
fn a_run_that_another_process_owns_has_stage_events_and_no_console() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
    );
    let _owner = OtherOwner::start(project, &run_id);
    let first = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(kinds_of(&first), ["write running"]);
    // The owner goes on, writing through a store that knows no hub.
    rewrite_run(
        project,
        &run_id,
        [StageStatus::Passed, StageStatus::Running],
        RunStatus::Running,
        None,
        true,
    );
    let next = call(&f, "GET", &events_path(&run_id, "?after=1&wait=5"), None);
    assert_eq!(kinds_of(&next), ["write passed", "review running"]);
    assert!(!next.body.contains("\"console\""));
}

#[test]
fn a_run_whose_owner_died_reads_halted_with_one_blocked_and_one_run_finished() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    for _ in 0..2 {
        let reply = call(&f, "GET", &events_path(&run_id, ""), None);
        assert_eq!(
            kinds_of(&reply),
            ["write running", "write blocked", "run_finished halted"],
            "{}",
            reply.body
        );
        assert!(finished_of(&reply));
        let numbers: Vec<u64> = events_in(&reply).iter().map(seq_of).collect();
        assert_eq!(numbers, [1, 2, 3]);
    }
}

#[test]
fn a_poll_on_a_run_whose_owner_dies_ends_with_the_halt_events_before_its_wait_runs_out() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    // The lock is held by a live process, so the run reads as running.
    let owner = OtherOwner::start(f.project.path(), &run_id);
    let (sender, receiver) = mpsc::channel();
    let (port, token, id) = (f.port, f.token.clone().unwrap(), run_id.clone());
    let poll = std::thread::spawn(move || {
        let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
    });
    await_waiting(&f, 1);
    drop(owner);
    let started = Instant::now();
    let reply = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("the poll ended");
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(
        kinds_of(&reply),
        ["write blocked", "run_finished halted"],
        "{}",
        reply.body
    );
    assert!(finished_of(&reply));
    poll.join().unwrap();
}

/// Opens the gate of a start when it is dropped, so a test that fails with a start at its gate does not wait for the
/// start while the server is stopped. Declare it after the fixture: it is dropped first.
struct OpenOnDrop(mpsc::Sender<()>);

impl Drop for OpenOnDrop {
    fn drop(&mut self) {
        let _ = self.0.send(());
    }
}

#[test]
fn a_poll_does_not_block_on_a_slow_sweep() {
    let _serial = one_at_a_time();
    let (gate, gate_rx) = mpsc::channel();
    let mut f = build_fixture(None, None, Some(Arc::new(Mutex::new(gate_rx))));
    let _open = OpenOnDrop(gate.clone());
    sign_in(&mut f);
    let (entered_tx, entered_rx) = mpsc::channel();
    *f.entry.start_entered.lock().unwrap() = Some(entered_tx);
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let (sender, receiver) = mpsc::channel();
    let (port, token, id) = (f.port, f.token.clone().unwrap(), run_id.clone());
    let poll = std::thread::spawn(move || {
        let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=1")));
    });
    await_waiting(&f, 1);
    // A start is at its gate, holding the lock that a sweep holds.
    let (port, token) = (f.port, f.token.clone().unwrap());
    let start = std::thread::spawn(move || {
        let head = format!(
            "POST /api/run HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nContent-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{}",
            run_body().len(),
            run_body()
        );
        raw(port, head.as_bytes())
    });
    entered_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the start reached its gate");
    // The poll still ends at its own deadline while the start is held.
    let reply = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("the poll ended at its deadline");
    assert_eq!(reply.status, 200);
    assert_eq!(events_in(&reply).len(), 0);
    gate.send(()).unwrap();
    start.join().unwrap();
    poll.join().unwrap();
}

/// A start sits at its gate holding the lock `starts`, and a poll that looks for the first time still answers: it is not
/// held up by a start or a sweep, for a run that is running and for a finished run whose log is behind its state.
#[test]
fn the_first_look_of_a_poll_does_not_wait_for_a_start() {
    let _serial = one_at_a_time();
    let (gate, gate_rx) = mpsc::channel();
    let mut f = build_fixture(None, None, Some(Arc::new(Mutex::new(gate_rx))));
    let _open = OpenOnDrop(gate.clone());
    sign_in(&mut f);
    let (entered_tx, entered_rx) = mpsc::channel();
    *f.entry.start_entered.lock().unwrap() = Some(entered_tx);
    let live = dead_run(f.project.path());
    let behind = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let owner = OtherOwner::start(f.project.path(), &live);
    let (port, token) = (f.port, f.token.clone().unwrap());
    let start = std::thread::spawn(move || {
        let head = format!(
            "POST /api/run HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nContent-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{}",
            run_body().len(),
            run_body()
        );
        raw(port, head.as_bytes())
    });
    entered_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the start reached its gate");
    // The run is running, and its state is served as it is. A call that waits for the start ends with no answer.
    let running = call(&f, "GET", &events_path(&live, "?after=1"), None);
    assert_eq!(running.status, 200, "{}", running.body);
    assert_eq!(
        (events_in(&running).len(), finished_of(&running)),
        (0, false)
    );
    // The log is behind the state and cannot be completed now: what is there is served, and the run is not finished.
    let late = call(&f, "GET", &events_path(&behind, ""), None);
    assert_eq!(late.status, 200, "{}", late.body);
    assert_eq!((events_in(&late).len(), finished_of(&late)), (0, false));
    gate.send(()).unwrap();
    start.join().unwrap();
    drop(owner);
}

/// A poll that waits for a run that another process owns still wakes when that process appends to the log. Nothing else
/// wakes it here: the hub has heard of nothing and the check of the owner is an hour away.
#[test]
fn a_poll_is_woken_by_the_log_growing_and_by_nothing_else() {
    let _serial = one_at_a_time();
    let mut f = build_fixture_checking(None, None, None, Duration::from_secs(3600));
    sign_in(&mut f);
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let (sender, receiver) = mpsc::channel();
    let (port, token, id) = (f.port, f.token.clone().unwrap(), run_id.clone());
    let poll = std::thread::spawn(move || {
        let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
    });
    await_waiting(&f, 1);
    rewrite_run(
        f.project.path(),
        &run_id,
        [StageStatus::Passed, StageStatus::Running],
        RunStatus::Running,
        None,
        true,
    );
    let reply = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("the poll woke when the log grew");
    assert_eq!(
        kinds_of(&reply),
        ["write passed", "review running"],
        "{}",
        reply.body
    );
    poll.join().unwrap();
}

/// A line that follows a number that is not yet in the log is held back with all that follows it. A stored event is
/// reserved its number before it is appended, so a line takes the number after it, and a reader must not answer past
/// the event that is still on its way.
#[test]
fn a_line_that_follows_a_number_not_yet_in_the_log_is_held_back() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let hub = f.server.as_ref().unwrap().events();
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    hub.published(&run_id, 1, Some(0));
    let taps = hub.taps(&run_id, vec!["write".to_string(), "review".to_string()]);
    taps.tap("write").line("one");
    // The store has the number 3 and has not appended the event yet, and a line comes after it.
    assert_eq!(hub.reserve(&run_id, 1), 3);
    taps.tap("write").line("two");
    let reply = call(&f, "GET", &events_path(&run_id, "?after=1"), None);
    assert_eq!(kinds_of(&reply), ["console write 1"], "{}", reply.body);
    assert_eq!(next_of(&reply), 2);
    // A number just below the oldest line is held back the same way: the event 2 is chosen, not written, and the
    // first line of the run takes 3, so a follower must not be given 3 and miss 2.
    let other = dead_run(f.project.path());
    hub.published(&other, 1, Some(0));
    assert_eq!(hub.reserve(&other, 1), 2);
    hub.taps(&other, vec!["write".to_string(), "review".to_string()])
        .tap("write")
        .line("late");
    let reply = call(&f, "GET", &events_path(&other, "?after=1"), None);
    assert_eq!(events_in(&reply).len(), 0, "{}", reply.body);
    assert_eq!(next_of(&reply), 1);
}

/// A poll that waits looks at the hub on every tick and must not copy the ring of lines to do it, and a reader that has
/// all that the hub gave out does not copy it either.
#[test]
fn a_poll_that_waits_does_not_copy_the_ring() {
    let _serial = one_at_a_time();
    let held = held();
    let hub = held.f.server.as_ref().unwrap().events();
    let before = test_hooks::ring_copies(&hub);
    // A full second of ticks, at ten milliseconds each.
    let reply = held.poll("?after=1&wait=1");
    assert_eq!((events_in(&reply).len(), next_of(&reply)), (0, 1));
    assert_eq!(test_hooks::ring_copies(&hub), before);
    held.release();
}

/// A poll over a wait limit that has nothing new is answered from the counters of the hub and the waits: a log that
/// cannot be read does not change that, so the answer takes no read of the log, no lock of `starts` and no copy.
#[test]
fn a_poll_over_a_wait_limit_is_answered_from_counters_alone() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let mut f = build_fixture_checking(None, None, None, Duration::from_secs(3600));
    sign_in(&mut f);
    let hub = f.server.as_ref().unwrap().events();
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    hub.published(&run_id, 1, Some(0));
    let (sender, receiver) = mpsc::channel();
    let polls: Vec<_> = (0..2)
        .map(|_| {
            let (port, token, id, sender) = (
                f.port,
                f.token.clone().unwrap(),
                run_id.clone(),
                sender.clone(),
            );
            std::thread::spawn(move || {
                let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
            })
        })
        .collect();
    await_waiting(&f, 2);
    let log = events_file(f.project.path(), &run_id);
    fs::set_permissions(&log, fs::Permissions::from_mode(0o000)).unwrap();
    // A user who can read anyway (root) cannot make the log unreadable: nothing to test then.
    if fs::read(&log).is_ok() {
        fs::set_permissions(&log, fs::Permissions::from_mode(0o600)).unwrap();
        f.server.take().unwrap().stop(Duration::from_secs(1));
        for poll in polls {
            poll.join().unwrap();
        }
        return;
    }
    let copies = test_hooks::ring_copies(&hub);
    let third = call(&f, "GET", &events_path(&run_id, "?after=1&wait=25"), None);
    fs::set_permissions(&log, fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(third.status, 200, "{}", third.body);
    assert_eq!(
        (
            events_in(&third).len(),
            next_of(&third),
            finished_of(&third)
        ),
        (0, 1, false)
    );
    assert_eq!(test_hooks::ring_copies(&hub), copies);
    f.server.take().unwrap().stop(Duration::from_secs(1));
    for poll in polls {
        poll.join().unwrap();
    }
    drop(receiver);
}

/// The over-limit answer for a run that the hub knows nothing of, as one of another process, takes the full look and is
/// still answered at once.
#[test]
fn a_poll_over_a_wait_limit_for_a_run_of_another_process_is_answered_at_once() {
    let _serial = one_at_a_time();
    let mut f = build_fixture_checking(None, None, None, Duration::from_secs(3600));
    sign_in(&mut f);
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let polls: Vec<_> = (0..2)
        .map(|_| {
            let (port, token, id) = (f.port, f.token.clone().unwrap(), run_id.clone());
            std::thread::spawn(move || get_at(port, &token, &events_path(&id, "?after=1&wait=25")))
        })
        .collect();
    await_waiting(&f, 2);
    let asked = Instant::now();
    let third = call(&f, "GET", &events_path(&run_id, "?after=1&wait=25"), None);
    assert!(
        asked.elapsed() < Duration::from_secs(5),
        "{:?}",
        asked.elapsed()
    );
    assert_eq!(third.status, 200, "{}", third.body);
    assert_eq!((events_in(&third).len(), next_of(&third)), (0, 1));
    assert_eq!(f.server.as_ref().unwrap().waiting_polls(), 2);
    f.server.take().unwrap().stop(Duration::from_secs(1));
    for poll in polls {
        poll.join().unwrap();
    }
}

/// A finished run whose log cannot be completed because its folder cannot be written is served as it is, as `getRun`
/// serves it: 200, what the log holds, and not finished.
#[test]
fn a_run_folder_that_cannot_be_written_serves_what_is_there_and_not_finished() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let folder = project.join(".konductor/runs").join(&run_id);
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
    // A user who can write anyway (root) cannot make the folder unwritable: nothing to test then.
    let probe = folder.join("probe");
    if fs::write(&probe, "x").is_ok() {
        fs::remove_file(&probe).unwrap();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        return;
    }
    let events = call(&f, "GET", &events_path(&run_id, ""), None);
    let run = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(run.status, 200, "{}", run.body);
    assert_eq!(events.status, 200, "{}", events.body);
    assert_eq!((events_in(&events).len(), finished_of(&events)), (0, false));
}

#[test]
fn a_finished_run_with_no_events_file_gets_its_events_back_from_its_state() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let reply = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(
        kinds_of(&reply),
        [
            "write running",
            "write passed",
            "review running",
            "review passed",
            "run_finished passed"
        ]
    );
    assert!(finished_of(&reply));
}

#[test]
fn a_finished_run_is_healed_only_when_the_workspace_lock_is_free() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    // Another run holds the lock: this one is served as it is and is not written to.
    let other = OtherOwner::start(project, "20261024-0412-yyyyy");
    let held_by_other = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(kinds_of(&held_by_other), Vec::<String>::new());
    assert!(!finished_of(&held_by_other));
    assert!(!events_file(project, &run_id).exists());
    drop(other);
    // The lock of the run itself is skipped too: its owner is finishing.
    let own = OtherOwner::start(project, &run_id);
    assert!(!finished_of(&call(
        &f,
        "GET",
        &events_path(&run_id, ""),
        None
    )));
    assert!(!events_file(project, &run_id).exists());
    drop(own);
    let free = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(kinds_of(&free).len(), 5);
    assert!(finished_of(&free));
}

#[test]
fn a_finished_run_answers_not_finished_until_the_server_can_complete_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
    );
    // The run ended, and the log was not completed: a crash between the two writes.
    rewrite_run(
        project,
        &run_id,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        None,
        false,
    );
    let other = OtherOwner::start(project, "20261024-0412-yyyyy");
    // The run is not running, so a poll has nothing to wait for, whatever its `wait`: it is answered at once with
    // `finished` false, and a client that sees that asks again after its back-off.
    let behind = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(kinds_of(&behind), ["write running"]);
    assert!(!finished_of(&behind));
    // A poll that has read all there is: nothing in the log is above its `after`, and it must not wait for 25 seconds.
    let asked = Instant::now();
    let caught_up = call(&f, "GET", &events_path(&run_id, "?after=1&wait=25"), None);
    assert!(
        asked.elapsed() < Duration::from_secs(5),
        "{:?}",
        asked.elapsed()
    );
    assert_eq!((events_in(&caught_up).len(), next_of(&caught_up)), (0, 1));
    assert!(!finished_of(&caught_up));
    drop(other);
    let done = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(
        kinds_of(&done).last().map(String::as_str),
        Some("run_finished passed")
    );
    assert!(finished_of(&done));
}

#[test]
fn the_events_of_a_run_are_the_same_after_the_server_restarts_and_the_numbers_go_on() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-events-restart");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let mut f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
    let before = follow(f.port, f.token.as_ref().unwrap(), &run_id);
    restart(&mut f);
    let after = follow(f.port, f.token.as_ref().unwrap(), &run_id);
    let stored = |events: &[Json]| -> Vec<(u64, String)> {
        events
            .iter()
            .filter(|e| !kind_of(e).starts_with("console"))
            .map(|e| (seq_of(e), kind_of(e)))
            .collect()
    };
    assert_eq!(stored(&after), stored(&before));
    assert!(after.iter().all(|e| !kind_of(e).starts_with("console")));
    // A run that was left running is ended after the restart, and its numbers follow the file.
    let left = dead_run(f.project.path());
    let reply = call(&f, "GET", &events_path(&left, ""), None);
    let numbers: Vec<u64> = events_in(&reply).iter().map(seq_of).collect();
    assert_eq!(numbers, [1, 2, 3]);
    assert_eq!(
        kinds_of(&reply),
        ["write running", "write blocked", "run_finished halted"]
    );
}

/// A check of what a run owns holds the workspace lock for a moment, and says so with `"kind":"verify"` in the record,
/// and an empty `run_id`, as `flow verify` writes it: the text here is the one `LockRecord::verify` gives. A reader
/// must not read it as the owner of a run: it ends no run, completes no log and writes no event while the lock is
/// held, and does both once it is free.
#[test]
fn a_verify_lock_is_not_the_owner_of_a_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let dead = dead_run(project);
    let finished = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let record = LockRecord::verify(Owner {
        pid: 1,
        started: "2026-01-01T00:00:00Z".to_string(),
    })
    .to_text();
    assert!(record.contains("\"kind\":\"verify\""), "{record}");
    let verify = OtherOwner::start_with_text(project, &record);
    // The run that was left running keeps what it has, and is not ended by a reader.
    let still = call(&f, "GET", &events_path(&dead, ""), None);
    assert_eq!(kinds_of(&still), ["write running"]);
    assert!(!finished_of(&still));
    let state = call(&f, "GET", &format!("/api/runs/{dead}"), None);
    assert_eq!(
        state
            .json()
            .get("run")
            .and_then(|r| r.get("status"))
            .and_then(Json::as_str),
        Some("running")
    );
    // The run that ended is served from its log, which is not completed.
    let behind = call(&f, "GET", &events_path(&finished, ""), None);
    assert_eq!(kinds_of(&behind), Vec::<String>::new());
    assert!(!events_file(project, &finished).exists());
    // Nothing was written for either run.
    assert_eq!(
        fs::read_to_string(events_file(project, &dead))
            .unwrap()
            .lines()
            .count(),
        1
    );
    drop(verify);
    let ended = call(&f, "GET", &events_path(&dead, ""), None);
    assert_eq!(
        kinds_of(&ended),
        ["write running", "write blocked", "run_finished halted"]
    );
    assert_eq!(
        kinds_of(&call(&f, "GET", &events_path(&finished, ""), None)).len(),
        5
    );
}

/// A start is refused while a verify holds the lock, in words with no `run_id`, and so is a new file: a verify record has
/// no id, and an empty one would not be a run id.
#[test]
fn a_new_file_is_refused_while_a_verify_holds_the_lock_with_no_run_id() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let record = LockRecord::verify(Owner {
        pid: 1,
        started: "2026-01-01T00:00:00Z".to_string(),
    })
    .to_text();
    let verify = OtherOwner::start_with_text(project, &record);
    let refused = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "already_running")
    );
    assert!(refused.json().get("run_id").is_none(), "{}", refused.body);
    assert!(!project_workflows(&f).join("fresh.yml").exists());
    drop(verify);
    assert_eq!(create(&f, "fresh", &text_named("fresh")).status, 200);
}

#[test]
fn events_are_not_given_for_a_run_whose_folder_is_a_link() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = dead_run(project);
    let runs = project.join(".konductor/runs");
    fs::rename(runs.join(&run_id), runs.join("elsewhere")).unwrap();
    std::os::unix::fs::symlink(runs.join("elsewhere"), runs.join(&run_id)).unwrap();
    let reply = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (404, "not_found"));
}

#[test]
fn an_unreadable_events_file_is_a_500_io_error_without_a_path() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    fs::create_dir(events_file(project, &run_id)).unwrap();
    let reply = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(
        !reply.body.contains(project.to_str().unwrap()),
        "{}",
        reply.body
    );
}

#[test]
fn a_reader_never_skips_a_stored_event_appended_between_its_two_reads() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let hub = f.server.as_ref().unwrap().events();
    let run_id = put_run_with(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
        Some(hub.clone()),
    );
    let _owner = OtherOwner::start(project, &run_id);
    // The store stops after it has appended an event and before it tells the hub.
    let (entered_tx, entered_rx) = mpsc::channel();
    let (proceed_tx, proceed_rx) = mpsc::channel::<()>();
    let (entered_tx, proceed_rx) = (Mutex::new(entered_tx), Mutex::new(proceed_rx));
    let first = AtomicBool::new(true);
    test_hooks::set_publish_hook(
        &hub,
        Some(Arc::new(move || {
            if first.swap(false, Ordering::SeqCst) {
                let _ = entered_tx.lock().unwrap().send(());
                let _ = proceed_rx.lock().unwrap().recv();
            }
        })),
    );
    let (project_path, hub_for_writer, id) = (project.to_path_buf(), hub.clone(), run_id.clone());
    let writer = std::thread::spawn(move || {
        rewrite_run(
            &project_path,
            &id,
            [StageStatus::Passed, StageStatus::Running],
            RunStatus::Running,
            Some(hub_for_writer),
            true,
        );
    });
    entered_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the store reached the hook");
    // The file holds event 2 and the hub has not heard of it, so a reader answers up to what the hub covers.
    let during = call(&f, "GET", &events_path(&run_id, "?after=1"), None);
    assert_eq!(
        (events_in(&during).len(), next_of(&during)),
        (0, 1),
        "{}",
        during.body
    );
    proceed_tx.send(()).unwrap();
    writer.join().unwrap();
    let after = call(&f, "GET", &events_path(&run_id, "?after=1"), None);
    assert_eq!(kinds_of(&after), ["write passed", "review running"]);
}

/// A line that arrives while a stored event is appended and not yet published is numbered above that event. The hub's
/// highest number then jumps past the event, and a reader that read in that window must still give the event, the line
/// and the event that follows, each once and in order, with a cursor that never passes one it has not given.
#[test]
fn a_line_that_arrives_before_a_stored_event_is_published_does_not_make_a_reader_skip_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let hub = f.server.as_ref().unwrap().events();
    let run_id = put_run_with(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
        Some(hub.clone()),
    );
    let _owner = OtherOwner::start(project, &run_id);
    let (entered_tx, entered_rx) = mpsc::channel();
    let (proceed_tx, proceed_rx) = mpsc::channel::<()>();
    let (entered_tx, proceed_rx) = (Mutex::new(entered_tx), Mutex::new(proceed_rx));
    let first = AtomicBool::new(true);
    test_hooks::set_publish_hook(
        &hub,
        Some(Arc::new(move || {
            if first.swap(false, Ordering::SeqCst) {
                let _ = entered_tx.lock().unwrap().send(());
                let _ = proceed_rx.lock().unwrap().recv();
            }
        })),
    );
    let (project_path, hub_for_writer, id) = (project.to_path_buf(), hub.clone(), run_id.clone());
    let writer = std::thread::spawn(move || {
        rewrite_run(
            &project_path,
            &id,
            [StageStatus::Passed, StageStatus::Running],
            RunStatus::Running,
            Some(hub_for_writer),
            true,
        );
    });
    entered_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the store reached the hook");
    // The file holds event 2 and the hub has not published it. A line of the running stage takes the number 3.
    hub.taps(&run_id, vec!["write".to_string(), "review".to_string()])
        .tap("write")
        .line("a line in the window");
    assert_eq!(hub.snapshot(&run_id).high_water, 3);
    let during = call(&f, "GET", &events_path(&run_id, "?after=1"), None);
    assert_eq!(
        kinds_of(&during),
        ["write passed", "console write 1"],
        "{}",
        during.body
    );
    assert_eq!(next_of(&during), 3);
    proceed_tx.send(()).unwrap();
    writer.join().unwrap();
    // Asking from the cursor it was given, a follower gets the event that came after the line, and nothing twice.
    let after = call(&f, "GET", &events_path(&run_id, "?after=3"), None);
    assert_eq!(kinds_of(&after), ["review running"], "{}", after.body);
    assert_eq!(next_of(&after), 4);
}

#[test]
fn a_store_with_the_hub_numbers_a_halt_above_the_lines_and_one_without_does_not() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let hub = f.server.as_ref().unwrap().events();
    let run_id = dead_run(project);
    // The run was started by this server: the hub heard of its first event and was given two lines.
    hub.published(&run_id, 1, Some(0));
    let taps = hub.taps(&run_id, vec!["write".to_string(), "review".to_string()]);
    taps.tap("write").line("one");
    taps.tap("write").line("two");
    // The owner is gone, and the read that ends the run writes through the store of the server.
    assert_eq!(
        call(&f, "GET", &format!("/api/runs/{run_id}"), None).status,
        200
    );
    let numbers: Vec<u64> = FileRunStore::existing(project)
        .unwrap()
        .unwrap()
        .read_events(&run_id)
        .unwrap()
        .iter()
        .map(|e| e.seq)
        .collect();
    assert_eq!(numbers, [1, 4, 5]);
    // A store with no hub numbers from the file alone.
    let other = dead_run(project);
    let mut bare = FileRunStore::existing(project).unwrap().unwrap();
    let mut state = Run::from_text(&bare.read_state(&other).unwrap().unwrap()).unwrap();
    state.stages[0].status = StageStatus::Passed;
    bare.write_state(&other, &state.to_text()).unwrap();
    let numbers: Vec<u64> = bare
        .read_events(&other)
        .unwrap()
        .iter()
        .map(|e| e.seq)
        .collect();
    assert_eq!(numbers, [1, 2]);
}

// ---------------------------------------------------------------------------------------------------------------
// A stage's output

/// Three records of 30, 31 and 33 bytes, newlines included.
const STAGE_RECORDS: &str = "{\"kind\":\"final\",\"text\":\"one\"}\n{\"kind\":\"stderr\",\"text\":\"two\"}\n{\"kind\":\"later-kind\",\"text\":\"3\"}\n";

fn output_path(run_id: &str, stage: &str, query: &str) -> String {
    format!("/api/runs/{run_id}/stages/{stage}/output{query}")
}

/// A halted run whose `write` passed and kept [`STAGE_RECORDS`], and whose `review` is pending.
fn run_with_output(f: &Fixture) -> String {
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Pending],
        RunStatus::Halted,
        false,
    );
    FileRunStore::open(f.project.path())
        .unwrap()
        .write_stage_output(&run_id, 0, "write", STAGE_RECORDS)
        .unwrap();
    run_id
}

/// The kinds of the records of an answer, and its `next_offset`.
fn kinds_and_next(reply: &Reply) -> (Vec<String>, u64) {
    let body = reply.json();
    let kinds = body
        .get("records")
        .and_then(Json::as_array)
        .expect("records")
        .iter()
        .map(|r| r.get("kind").and_then(Json::as_str).unwrap().to_string())
        .collect();
    (
        kinds,
        body.get("next_offset").and_then(Json::as_u64).unwrap(),
    )
}

#[test]
fn a_stage_output_is_read_whole_with_its_size_and_whether_the_stage_ended() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let body = reply.json();
    assert_eq!(body.get("size").and_then(Json::as_u64), Some(94));
    assert_eq!(body.get("finished"), Some(&Json::Bool(true)));
    let records = body.get("records").and_then(Json::as_array).unwrap();
    assert_eq!(
        records[1],
        json::parse("{\"kind\":\"stderr\",\"text\":\"two\"}").unwrap()
    );
    assert_eq!(
        kinds_and_next(&reply),
        (
            vec!["final".into(), "stderr".into(), "later-kind".into()],
            94
        )
    );
    // The run reports the same size, and nothing for the stage that kept no file.
    let run = call(&f, "GET", &format!("/api/runs/{run_id}"), None).json();
    let stages = run.get("run").and_then(|r| r.get("stages")).unwrap();
    let bytes = |stage: &str| {
        stages
            .get(stage)
            .and_then(|s| s.get("output_bytes"))
            .cloned()
    };
    assert_eq!(bytes("write"), Some(Json::Number(94)));
    assert_eq!(bytes("review"), None);
}

#[test]
fn a_stage_output_is_read_from_an_offset_up_to_a_limit_in_whole_records() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let read = |query: &str| {
        let reply = call(&f, "GET", &output_path(&run_id, "write", query), None);
        assert_eq!(reply.status, 200, "{query}: {}", reply.body);
        kinds_and_next(&reply)
    };
    assert_eq!(
        read("?limit=61"),
        (vec!["final".into(), "stderr".into()], 61)
    );
    assert_eq!(read("?limit=60"), (vec!["final".into()], 30));
    // The first record is read even when it alone is over the limit, so every read moves on.
    assert_eq!(read("?limit=1"), (vec!["final".into()], 30));
    assert_eq!(read("?offset=30&limit=1"), (vec!["stderr".into()], 61));
    // An offset inside a record moves to the start of the next one.
    assert_eq!(read("?offset=1&limit=1"), (vec!["stderr".into()], 61));
    assert_eq!(read("?offset=60"), (vec!["later-kind".into()], 94));
    assert_eq!(read("?offset=93"), (vec![], 94));
    assert_eq!(read("?offset=5000"), (vec![], 94));
    // The largest offset a JSON client reads exactly is taken, and one above it is not.
    assert_eq!(read("?offset=9007199254740991"), (vec![], 94));
    for bad in [
        "?offset=9007199254740992",
        "?offset=-1",
        "?offset=01",
        "?offset=1&offset=1",
        "?limit=0",
        "?limit=262145",
        "?limit=x",
    ] {
        let reply = call(&f, "GET", &output_path(&run_id, "write", bad), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_request"),
            "{bad}"
        );
    }
}

#[test]
fn a_stage_that_kept_no_file_is_no_output_and_an_unknown_stage_or_run_is_not_found() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let answer = |path: &str| {
        let reply = call(&f, "GET", path, None);
        (reply.status, reply.code())
    };
    assert_eq!(
        answer(&output_path(&run_id, "review", "")),
        (404, "no_output".into())
    );
    for path in [
        output_path(&run_id, "deploy", ""),
        output_path(&run_id, "Write", ""),
        output_path("20261024-0412-zzzzz", "write", ""),
        output_path("not-a-run", "write", ""),
        format!("/api/runs/{run_id}/stages/write/x/output"),
        format!("/api/runs/{run_id}/stages//output"),
    ] {
        assert_eq!(answer(&path), (404, "not_found".into()), "{path}");
    }
    // A run from before the stage files were kept has no `stages` folder at all.
    let old = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    assert_eq!(
        answer(&output_path(&old, "write", "")),
        (404, "no_output".into())
    );
}

#[test]
fn a_stage_name_with_dots_or_an_encoded_slash_is_not_found_and_reads_no_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let run_dir = f.project.path().join(".konductor/runs").join(&run_id);
    let decoy = "{\"kind\":\"final\",\"text\":\"decoy-marker\"}\n";
    // Files where a path made from the request text would land.
    fs::write(run_dir.join("stages/0-...jsonl"), decoy).unwrap();
    fs::write(run_dir.join("stages/0-..%2Fstate.jsonl"), decoy).unwrap();
    fs::write(run_dir.join("0-write.jsonl"), decoy).unwrap();
    // A state edited by hand to hold such names is no help: a name that breaks the name rules is never made a file name.
    let edited = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let edited_dir = f.project.path().join(".konductor/runs").join(&edited);
    let mut other =
        Run::from_text(&fs::read_to_string(edited_dir.join("state.json")).unwrap()).unwrap();
    other.stages[0].name = "..%2Fstate".to_string();
    other.stages[1].name = "..".to_string();
    fs::write(edited_dir.join("state.json"), other.to_text()).unwrap();
    fs::create_dir(edited_dir.join("stages")).unwrap();
    fs::write(edited_dir.join("stages/0-..%2Fstate.jsonl"), decoy).unwrap();
    fs::write(edited_dir.join("stages/1-...jsonl"), decoy).unwrap();
    for (run, stage) in [
        (&run_id, ".."),
        (&run_id, "%2E%2E"),
        (&run_id, "..%2Fstate"),
        (&run_id, "write%2F..%2F..%2F0-write"),
        (&run_id, "%2Fwrite"),
        (&edited, ".."),
        (&edited, "..%2Fstate"),
    ] {
        let reply = call(&f, "GET", &output_path(run, stage, ""), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (404, "not_found"),
            "{stage}"
        );
        assert!(
            !reply.body.contains("decoy-marker"),
            "{stage}: {}",
            reply.body
        );
    }
    let run = call(&f, "GET", &format!("/api/runs/{edited}"), None);
    assert!(!run.body.contains("output_bytes"), "{}", run.body);
}

#[test]
fn a_stage_output_behind_a_link_is_a_storage_failure_and_is_not_read() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let file = f
        .project
        .path()
        .join(".konductor/runs")
        .join(&run_id)
        .join("stages/0-write.jsonl");
    let outside = f.project.path().join("outside.jsonl");
    fs::write(
        &outside,
        "{\"kind\":\"final\",\"text\":\"outside-marker\"}\n",
    )
    .unwrap();
    fs::remove_file(&file).unwrap();
    std::os::unix::fs::symlink(&outside, &file).unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(!reply.body.contains("outside-marker"), "{}", reply.body);
    let run = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert!(!run.body.contains("output_bytes"), "{}", run.body);
    // A line that is not a record of a kind and a text is not passed on either.
    fs::remove_file(&file).unwrap();
    for bad in [
        "{\"kind\":1,\"text\":\"x\"}",
        "{\"kind\":\"final\"}",
        "not json",
    ] {
        fs::write(
            &file,
            format!("{{\"kind\":\"final\",\"text\":\"ok\"}}\n{bad}\n"),
        )
        .unwrap();
        let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (500, "io_error"),
            "{bad}"
        );
    }
}

#[test]
fn a_stage_output_record_gives_only_its_kind_and_text() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let file = f
        .project
        .path()
        .join(".konductor/runs")
        .join(&run_id)
        .join("stages/0-write.jsonl");
    fs::write(
        &file,
        "{\"kind\":\"final\",\"text\":\"ok\",\"extra\":\"extra-marker\"}\n",
    )
    .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(!reply.body.contains("extra-marker"), "{}", reply.body);
    // A text longer than the contract's 8192 bytes is not a record either.
    let long = format!("{{\"kind\":\"final\",\"text\":\"{}\"}}\n", "y".repeat(8193));
    fs::write(&file, long).unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
}

#[test]
fn a_stage_output_is_finished_once_the_run_has_ended_whatever_the_stage_says() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Halted,
        false,
    );
    FileRunStore::open(f.project.path())
        .unwrap()
        .write_stage_output(&run_id, 0, "write", STAGE_RECORDS)
        .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(reply.body.contains("\"finished\":true"), "{}", reply.body);
}

#[test]
fn a_finished_stage_gives_its_last_line_even_with_no_newline() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let file = f
        .project
        .path()
        .join(".konductor/runs")
        .join(&run_id)
        .join("stages/0-write.jsonl");
    fs::write(
        &file,
        "{\"kind\":\"final\",\"text\":\"one\"}\n{\"kind\":\"note\",\"text\":\"tail\"}",
    )
    .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.json().get("finished"), Some(&Json::Bool(true)));
    assert_eq!(
        kinds_and_next(&reply),
        (vec!["final".into(), "note".into()], 59)
    );
    // A cut tail that is not a record is a storage failure, not a line left behind.
    fs::write(
        &file,
        "{\"kind\":\"final\",\"text\":\"one\"}\n{\"kind\":\"no",
    )
    .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
}

#[test]
fn a_stage_output_read_needs_the_token_the_host_the_origin_and_a_get() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let path = output_path(&run_id, "write", "");
    let code = |reply: Reply| (reply.status, reply.code());
    let changed = |header: &'static str, value: Option<&'static str>| {
        call_with(&f, "GET", &path, None, &move |name, v| {
            if name == header {
                value.map(str::to_string)
            } else {
                Some(v)
            }
        })
    };
    assert_eq!(
        code(changed("Host", Some("evil.example"))),
        (403, "forbidden_host".to_string())
    );
    // A GET sends no Origin of its own, so a foreign one and a cross-site fetch are written out here.
    let token = f.token.clone().unwrap();
    for foreign in ["Origin: http://evil.example", "Sec-Fetch-Site: cross-site"] {
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{foreign}\r\nAuthorization: Bearer {token}\r\n\r\n",
            f.port
        );
        let reply = raw(f.port, request.as_bytes());
        assert_eq!(
            code(reply),
            (403, "forbidden_origin".to_string()),
            "{foreign}"
        );
    }
    assert_eq!(
        code(changed("Authorization", None)),
        (401, "unauthorized".to_string())
    );
    let post = call(&f, "POST", &path, Some("{}"));
    assert_eq!(post.status, 405);
    assert_eq!(post.header("allow"), Some("GET"));
}

#[test]
fn a_stage_output_read_says_the_stage_has_not_ended_while_it_runs() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-stage-output-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let started = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &run_id, "running");
    // A file of a stage that is still running, as a later engine that writes while the session runs leaves one. Its
    // last line has no newline yet, so it is held back.
    FileRunStore::open(f.project.path())
        .unwrap()
        .write_stage_output(
            &run_id,
            0,
            "write",
            &format!("{STAGE_RECORDS}{{\"kind\":\"final\""),
        )
        .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.json().get("finished"), Some(&Json::Bool(false)));
    assert_eq!(
        kinds_and_next(&reply),
        (
            vec!["final".into(), "stderr".into(), "later-kind".into()],
            94
        )
    );
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.json().get("finished"), Some(&Json::Bool(true)));
}

#[test]
fn a_run_keeps_the_output_of_each_stage_and_the_read_gives_it_back() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let started = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &run_id, "passed");
    for stage in ["write", "review"] {
        let kept = run
            .get("stages")
            .and_then(|s| s.get(stage))
            .and_then(|s| s.get("output_bytes"))
            .and_then(Json::as_u64)
            .expect("output_bytes");
        let reply = call(&f, "GET", &output_path(&run_id, stage, ""), None);
        assert_eq!(reply.status, 200, "{}", reply.body);
        let body = reply.json();
        assert_eq!(body.get("size").and_then(Json::as_u64), Some(kept));
        assert_eq!(kinds_and_next(&reply).0[..2], ["prompt", "final"]);
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Stopping the server with a run that is live

/// The run state of `run_id`.
fn run_state(project: &Path, run_id: &str) -> Run {
    let store = FileRunStore::existing(project)
        .unwrap()
        .expect("a runs folder");
    Run::from_text(&store.read_state(run_id).unwrap().expect("a state")).expect("a run")
}

/// Waits until the run has recorded the process group of a session, and gives the group.
fn wait_for_group(project: &Path, run_id: &str) -> ProcessGroup {
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(group) = run_state(project, run_id).session_group {
            return group;
        }
        assert!(Instant::now() < until, "no session group was recorded");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn stage_status(run: &Run, name: &str) -> StageStatus {
    run.stages.iter().find(|s| s.name == name).unwrap().status
}

#[test]
fn stopping_the_server_ends_the_live_session_and_the_run_reads_halted() {
    let _serial = one_at_a_time();
    let mut f = signed_in_with_live(Live { gate: None });
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let group = wait_for_group(f.project.path(), &run_id);
    f.server.take().unwrap().stop(Duration::from_secs(30));
    let run = run_state(f.project.path(), &run_id);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(
        stage_status(&run, "write"),
        StageStatus::Blocked(workflow_core::Reason::SessionFailed)
    );
    assert_eq!(
        FileRunLock::peek(f.project.path()).unwrap(),
        Peek::Free,
        "the lock is given back"
    );
    assert_eq!(
        SystemLauncher::new().group_state(&group),
        GroupState::Gone,
        "no session is left"
    );
}

/// A run that says `running` with a dead owner, whose session lost its leader and has a member that ignores `TERM`, is
/// settled by a read of the run: the member is ended through the marker, the run reads halted, and the read returns within
/// the grace period (1 second here) and some slack (it is the one wait of the sweep, because the group step has
/// nothing to wait for when the leader is gone).
#[cfg(target_os = "linux")]
#[test]
fn the_canvas_settles_a_run_whose_session_lost_its_leader() {
    let _serial = one_at_a_time();
    let session = common::leaderless::Leaderless::start("canvas-leaderless");
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    let mut run = run_state(f.project.path(), &run_id);
    run.session_group = Some(session.group.clone());
    store.write_state(&run_id, &run.to_text()).unwrap();
    assert!(session.member_runs());
    // A server that nobody set gives the settle grace period, which is shorter than the one of a start.
    assert_eq!(
        f.server.as_ref().unwrap().settle_grace_ms(),
        workflow_adapters::canvas::SETTLE_GRACE_MS
    );
    f.server.as_ref().unwrap().set_settle_grace_ms(1000);
    let log = f.server.as_ref().unwrap().capture_log();

    let asked = Instant::now();
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    let took = asked.elapsed();
    assert_eq!(reply.status, 200, "{}", reply.body);
    let answered = reply.json().get("run").cloned().unwrap();
    assert_eq!(
        answered.get("status").and_then(Json::as_str),
        Some("halted")
    );
    assert!(!session.member_runs(), "the member was left running");
    // The member ignores `TERM`, so the sweep could not end it before the grace period (1 second) was over. No upper
    // bound on the time is asserted: how long a busy host takes is not what this test is about.
    assert!(took >= Duration::from_millis(900), "{took:?}");
    // What the sweep did is in the log of the server, not only in the run that reads halted.
    let lines = log.lock().unwrap().clone();
    assert!(
        lines.iter().any(|line| line.contains(&format!(
            "left 1 process(es) that still carried the session marker (process group {})",
            session.group.pgid
        ))),
        "{lines:?}"
    );
    assert_eq!(run_state(f.project.path(), &run_id).session_group, None);
}

#[test]
fn a_session_that_starts_in_the_gap_between_two_stages_is_ended_too() {
    let _serial = one_at_a_time();
    let (release, gate) = mpsc::channel();
    let mut f = signed_in_with_live(Live {
        gate: Some(Arc::new(Mutex::new(gate))),
    });
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    // The first stage holds no session group, so a stop now finds nothing to end.
    let server = f.server.take().unwrap();
    let stopper = std::thread::spawn(move || server.stop(Duration::from_secs(30)));
    // Real time, because the stop loop runs on its own clock: it has to look and find nothing at least once.
    std::thread::sleep(Duration::from_millis(400));
    assert!(!stopper.is_finished());
    // The first stage ends, and the second one starts its session after the stop began.
    release.send(()).unwrap();
    stopper.join().unwrap();
    let run = run_state(f.project.path(), &run_id);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(stage_status(&run, "write"), StageStatus::Passed);
    assert_eq!(
        stage_status(&run, "review"),
        StageStatus::Blocked(workflow_core::Reason::SessionFailed)
    );
    assert_eq!(FileRunLock::peek(f.project.path()).unwrap(), Peek::Free);
}

// ---------------------------------------------------------------------------------------------------------------
// createWorkflow

const CREATE: &str = "/api/workflows";

/// The text of `hello` under another name, which checks clean.
fn text_named(name: &str) -> String {
    HELLO.replace("name: hello", &format!("name: {name}"))
}

fn create_body(name: &str, text: &str) -> String {
    let mut body = Json::object();
    body.insert("name", Json::str(name));
    body.insert("text", Json::str(text));
    body.compact()
}

fn create(f: &Fixture, name: &str, text: &str) -> Reply {
    call(f, "POST", CREATE, Some(&create_body(name, text)))
}

fn signed_in_placed(placement: Placement) -> Fixture {
    let mut f = build_fixture_placed(None, None, None, placement, leaked(Library::none()));
    sign_in(&mut f);
    f
}

fn project_workflows(f: &Fixture) -> PathBuf {
    f.project.path().join(".konductor/workflows")
}

/// The names in a folder, in order.
fn listing(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

fn root_of(f: &Fixture) -> String {
    call(f, "GET", "/api/workflow", None)
        .json()
        .get("name")
        .and_then(Json::as_str)
        .unwrap()
        .to_string()
}

fn message_of(reply: &Reply, key: &str) -> String {
    reply
        .json()
        .get(key)
        .and_then(Json::as_str)
        .unwrap_or("")
        .to_string()
}

#[test]
fn a_create_writes_the_bytes_as_sent_and_moves_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // No final newline, a CRLF and a byte order mark are kept as they are.
    let text = format!("\u{feff}{}\r\n# no final newline", text_named("fresh"));
    let reply = create(&f, "fresh", &text);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let doc = reply.json();
    assert_eq!(doc.get("name").and_then(Json::as_str), Some("fresh"));
    assert_eq!(doc.get("text").and_then(Json::as_str), Some(text.as_str()));
    assert_eq!(
        doc.get("hash").and_then(Json::as_str),
        Some(sha256_hex(text.as_bytes()).as_str())
    );
    assert_eq!(doc.get("read_only"), Some(&Json::Bool(false)));
    assert_eq!(
        fs::read(project_workflows(&f).join("fresh.yml")).unwrap(),
        text.as_bytes()
    );
    // The root is the new file, and the old name is not the root any more.
    let now = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(now.get("name").and_then(Json::as_str), Some("fresh"));
    assert_eq!(now.get("text"), doc.get("text"));
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=hello", None).status,
        404
    );
}

#[test]
fn a_create_from_a_user_file_root_writes_to_the_project_and_needs_trust() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::UserFile);
    let reply = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(project_workflows(&f).join("fresh.yml").is_file());
    assert!(!f
        .home
        .path()
        .join(".konductor/workflows/fresh.yml")
        .exists());
    // The new file is a project file, so it asks for trust where a user file would not.
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!((run.status, run.code().as_str()), (409, "trust_required"));
}

#[test]
fn create_refuses_in_the_order_of_the_contract() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let big = "a".repeat(262_145);
    let reply = |body: &str| call(&f, "POST", CREATE, Some(body));
    let code = |body: &str| reply(body).code();
    // The shape before the name, the name before the size, the size before the check.
    assert_eq!(code("{\"name\":\"Bad\",\"text\":5}"), "bad_request");
    assert_eq!(code(&create_body("Bad", &big)), "bad_name");
    assert_eq!(code(&create_body("fresh", &big)), "too_large");
    assert_eq!(
        code(&create_body("hello", "not: [valid")),
        "invalid_workflow"
    );
    // The check before the state of the folder, and a taken name before a run that is active.
    let no_project = signed_in_placed(Placement::NoProject);
    assert_eq!(
        call(
            &no_project,
            "POST",
            CREATE,
            Some(&create_body("fresh", "not: [valid"))
        )
        .code(),
        "invalid_workflow"
    );
    let dir = TempDir::new("canvas-create-order");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let busy = signed_in_with(Some(fifo.clone()));
    trust(&busy);
    let run = call(&busy, "POST", "/api/run", Some(run_body()));
    assert_eq!(run.status, 202);
    let run_id = message_of(&run, "run_id");
    let taken = create(&busy, "hello", &text_named("hello"));
    assert_eq!((taken.status, taken.code().as_str()), (409, "conflict"));
    fs::write(&fifo, "go").unwrap();
    wait_for_status(&busy, &run_id, "passed");
}

#[test]
fn a_create_of_a_taken_name_is_a_conflict_with_no_hash_and_leaves_the_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let before = fs::read(project_workflows(&f).join("hello.yml")).unwrap();
    let reply = create(
        &f,
        "hello",
        &text_named("hello").replace("Say hello", "Changed"),
    );
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    assert!(reply.json().get("current_hash").is_none());
    assert_eq!(
        fs::read(project_workflows(&f).join("hello.yml")).unwrap(),
        before
    );
    assert_eq!(root_of(&f), "hello");
}

#[cfg(unix)]
#[test]
fn a_create_never_follows_a_link_in_the_way() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let folder = project_workflows(&f);
    let outside = f.project.path().join("outside.yml");
    fs::write(&outside, "outside").unwrap();
    std::os::unix::fs::symlink(&outside, folder.join("linked.yml")).unwrap();
    fs::create_dir(folder.join("dir.yml")).unwrap();
    fs::write(folder.join("binary.yml"), [0xff_u8, 0xfe]).unwrap();
    fs::write(folder.join("big.yml"), vec![b'#'; 262_145]).unwrap();
    for name in ["linked", "dir", "binary", "big"] {
        let reply = create(&f, name, &text_named(name));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "conflict"),
            "{name}"
        );
    }
    assert_eq!(fs::read(&outside).unwrap(), b"outside");
    assert!(folder.join("dir.yml").is_dir());
    assert_eq!(
        fs::read(folder.join("binary.yml")).unwrap(),
        [0xff_u8, 0xfe]
    );
    assert_eq!(root_of(&f), "hello");
}

/// A file that the server cannot read has the name, so it is a conflict. A folder that it cannot list says nothing
/// about the name, so that is a failure of its own storage. Mode 000 stops no one who is root, so a run as root fails.
#[cfg(unix)]
#[test]
fn a_create_over_an_unreadable_file_is_a_conflict_and_in_an_unreadable_folder_a_storage_error() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = signed_in();
    let folder = project_workflows(&f);
    let locked = folder.join("locked.yml");
    fs::write(&locked, "x").unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    // The CI runners are not root (`runs-on: ubuntu-latest`, no container), so this holds there. A run as root would
    // check nothing here, so it fails and says why instead of passing.
    assert!(
        fs::File::open(&locked).is_err(),
        "mode 000 is still readable here (running as root), so this test would check nothing: run it as another user"
    );
    let reply = create(&f, "locked", &text_named("locked"));
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o644)).unwrap();

    fs::set_permissions(&folder, fs::Permissions::from_mode(0o000)).unwrap();
    let reply = create(&f, "fresh", &text_named("fresh"));
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(!folder.join("fresh.yml").exists());
}

#[cfg(unix)]
#[test]
fn a_create_into_a_linked_workflow_folder_is_refused() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let folder = project_workflows(&f);
    let real = f.project.path().join(".konductor/real");
    fs::rename(&folder, &real).unwrap();
    std::os::unix::fs::symlink(&real, &folder).unwrap();
    let before = listing(&real);
    let reply = create(&f, "fresh", &text_named("fresh"));
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    assert_eq!(
        listing(&real),
        before,
        "nothing was written through the link"
    );
}

#[test]
fn with_no_project_folder_create_answers_no_project() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NoProject);
    let before = listing(&project_workflows(&f));
    let reply = create(&f, "fresh", &text_named("fresh"));
    assert_eq!((reply.status, reply.code().as_str()), (409, "no_project"));
    assert_eq!(message_of(&reply, "fix"), NO_PROJECT_FIX);
    assert!(message_of(&reply, "error").contains("no project folder to write in"));
    assert_eq!(listing(&project_workflows(&f)), before);
    assert_eq!(root_of(&f), "hello");
}

#[test]
fn create_and_save_answer_the_same_for_the_same_text() {
    let _serial = one_at_a_time();
    let saver = signed_in();
    let creator = signed_in();
    let hello_hash = hash_of(&saver);
    let no_name = |extra: &str| {
        HELLO
            .replace("name: hello\n", "")
            .replace("Say hello", &format!("Say hello{extra}"))
    };
    let cases: Vec<(&str, String)> = vec![
        ("empty", String::new()),
        ("nul", no_name("\u{0}")),
        ("over the limit", "a".repeat(262_145)),
        ("name mismatch", text_named("other")),
        ("unknown key", format!("{}extra: 1\n", no_name(""))),
        ("missing key", no_name("").replace("version: 0.1.0\n", "")),
        (
            "key of a later slice",
            format!("{}    outputs: [a.md]\n", no_name("")),
        ),
        (
            "missing prompt file",
            format!("{}    prompt_file: absent.md\n", no_name("")),
        ),
        ("valid", no_name("")),
    ];
    let shape = |reply: &Reply| {
        let diagnostics: Vec<String> = reply
            .json()
            .get("diagnostics")
            .and_then(Json::as_array)
            .map(|list| {
                list.iter()
                    .map(|d| {
                        ["code", "path", "line", "column"]
                            .iter()
                            .map(|k| format!("{:?}", d.get(k)))
                            .collect::<Vec<_>>()
                            .join(" ")
                    })
                    .collect()
            })
            .unwrap_or_default();
        (reply.status, reply.code(), diagnostics)
    };
    for (label, text) in cases {
        let saved = call(
            &saver,
            "PUT",
            "/api/workflow",
            Some(&save_body(&text, Some(&hello_hash))),
        );
        let created = create(&creator, "fresh", &text);
        let (save_status, save_code, save_diagnostics) = shape(&saved);
        let (create_status, create_code, create_diagnostics) = shape(&created);
        assert_eq!(
            create_status, save_status,
            "{label}: {} {}",
            created.body, saved.body
        );
        assert_eq!(create_code, save_code, "{label}");
        assert_eq!(create_diagnostics, save_diagnostics, "{label}");
    }
}

#[test]
fn create_reads_prompt_files_from_the_destination_folder() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::UserFile);
    let text = format!("{}    prompt_file: p.md\n", text_named("fresh"));
    // The prompt file is beside the root, in the user's folder, and not where the new file will be.
    fs::write(f.home.path().join(".konductor/workflows/p.md"), "Say it.").unwrap();
    let refused = create(&f, "fresh", &text);
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (422, "invalid_workflow")
    );
    fs::create_dir_all(project_workflows(&f)).unwrap();
    fs::write(project_workflows(&f).join("p.md"), "Say it.").unwrap();
    assert_eq!(create(&f, "fresh", &text).status, 200);
}

#[test]
fn after_a_create_the_old_name_is_read_only_and_not_found() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let hash = hash_of(&f);
    assert_eq!(create(&f, "fresh", &text_named("fresh")).status, 200);
    let named = |text: &str| format!("{{\"name\":\"hello\",\"text\":{:?}}}", text);
    let save = format!(
        "{{\"name\":\"hello\",\"text\":{:?},\"base_hash\":\"{hash}\"}}",
        HELLO
    );
    for (method, path, body) in [
        ("PUT", "/api/workflow", save),
        ("POST", "/api/validate", named(HELLO)),
        (
            "POST",
            "/api/run",
            "{\"name\":\"hello\",\"params\":{\"goal\":\"x\"}}".to_string(),
        ),
    ] {
        let reply = call(&f, method, path, Some(&body));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (403, "read_only_workflow"),
            "{method} {path}"
        );
    }
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=hello", None).status,
        404
    );
}

#[test]
fn a_same_name_create_from_a_user_root_is_safe_for_the_old_page() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::UserFile);
    let user_hash = hash_of(&f);
    let text = format!("{}# the project's own\n", text_named("hello"));
    let created = create(&f, "hello", &text);
    assert_eq!(created.status, 200, "{}", created.body);
    let project_file = project_workflows(&f).join("hello.yml");
    assert_eq!(fs::read_to_string(&project_file).unwrap(), text);
    // The page that still shows the user's file sends the hash it holds, and writes nothing.
    let save = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&format!("{HELLO}# edited\n"), Some(&user_hash))),
    );
    assert_eq!((save.status, save.code().as_str()), (409, "conflict"));
    assert_eq!(fs::read_to_string(&project_file).unwrap(), text);
    let user_file = f.home.path().join(".konductor/workflows/hello.yml");
    assert_eq!(fs::read_to_string(user_file).unwrap(), HELLO);
    // A run of the new file is a project file's run, which asks for trust.
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!((run.status, run.code().as_str()), (409, "trust_required"));
    // A read gives the new document, whose hash is not the one the old page holds.
    let read = call(&f, "GET", "/api/workflow", None).json();
    assert_ne!(
        read.get("hash").and_then(Json::as_str),
        Some(user_hash.as_str())
    );
}

#[test]
fn every_refusal_leaves_the_root_and_the_folder() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let before = listing(&project_workflows(&f));
    let big = "a".repeat(262_145);
    for body in [
        "{\"name\":\"fresh\"}".to_string(),
        create_body("Bad", &text_named("fresh")),
        create_body("fresh", &big),
        create_body("fresh", "not: [valid"),
        create_body("hello", &text_named("hello")),
    ] {
        let reply = call(&f, "POST", CREATE, Some(&body));
        assert!(reply.status >= 400, "{}", reply.body);
        assert_eq!(root_of(&f), "hello");
        assert_eq!(listing(&project_workflows(&f)), before);
    }
}

#[test]
fn a_create_during_a_held_run_is_refused_and_works_after_it_ends() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-create-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(run.status, 202);
    let run_id = message_of(&run, "run_id");
    wait_for_status(&f, &run_id, "running");
    let refused = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(message_of(&refused, "run_id"), run_id);
    assert!(!project_workflows(&f).join("fresh.yml").exists());
    assert_eq!(root_of(&f), "hello");
    fs::write(&fifo, "go").unwrap();
    wait_for_status(&f, &run_id, "passed");
    // The run's state says `passed` a moment before its thread gives the workspace lock back. That window is real, so
    // the test waits for the lock itself to be free, for a bounded time, and only then asks for the create.
    let until = Instant::now() + Duration::from_secs(10);
    while FileRunLock::peek(f.project.path()).unwrap() != Peek::Free {
        assert!(
            Instant::now() < until,
            "the workspace lock was still held 10 seconds after run {run_id} read passed"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(create(&f, "fresh", &text_named("fresh")).status, 200);
}

#[test]
fn eight_creates_of_one_name_through_two_servers_give_one_success() {
    let _serial = one_at_a_time();
    let first = signed_in();
    // A second server on the same project, as a second `flow view` would be.
    let entry = Arc::new(TestEntry {
        project: first.project.path().to_path_buf(),
        home: first.home.path().to_path_buf(),
        hold: None,
        live: None,
        harness_missing: AtomicBool::new(false),
        start_gate: None,
        start_entered: Mutex::new(None),
        console: Mutex::new(None),
        replies: Mutex::new(BTreeMap::new()),
        seen: Mutex::new(Vec::new()),
        check_script: Mutex::new(None),
        entered: AtomicUsize::new(0),
        typed: Mutex::new(None),
        asker: Mutex::new(None),
        question_open: Arc::new(AtomicBool::new(false)),
        on_reservation: Mutex::new(None),
    });
    let second = CanvasServer::start(CanvasConfig {
        root: Some(OpenRoot {
            name: "hello".to_string(),
            source: FileSource::under(first.project.path()),
            scope: Scope::Project,
        }),
        new_files: Ok(FileSource::under(first.project.path())),
        library: leaked(Library::none()),
        project_root: first.project.path().to_path_buf(),
        home: Some(first.home.path().to_path_buf()),
        harness: "fake".to_string(),
        konductor_version: "1.2.3-test".to_string(),
        page_dir: first._page.path().to_path_buf(),
        port: None,
        launch_code: CODE.to_string(),
        entry,
        clock: Arc::new(SystemClock),
        wait_tick: Duration::from_millis(10),
        owner_check: OWNER_CHECK,
        max_waits_per_run: MAX_WAITS_PER_RUN,
        max_waits_in_all: MAX_WAITS_IN_ALL,
    })
    .expect("the second server starts");
    let second_port = second.port();
    let token_of = |port: u16| {
        let reply = call_at(
            port,
            None,
            "POST",
            "/api/session",
            Some(&format!("{{\"code\":\"{CODE}\"}}")),
            &|_, v| Some(v),
        );
        message_of(&reply, "token")
    };
    let second_token = token_of(second_port);
    let first_token = first.token.clone().unwrap();
    let barrier = Arc::new(std::sync::Barrier::new(8));
    let workers: Vec<_> = (0..8)
        .map(|n| {
            let barrier = Arc::clone(&barrier);
            let (port, token) = if n % 2 == 0 {
                (first.port, first_token.clone())
            } else {
                (second_port, second_token.clone())
            };
            std::thread::spawn(move || {
                let text = format!("{}# writer {n}\n", text_named("fresh"));
                barrier.wait();
                let reply = call_at(
                    port,
                    Some(&token),
                    "POST",
                    CREATE,
                    Some(&create_body("fresh", &text)),
                    &|_, v| Some(v),
                );
                (reply.status, text)
            })
        })
        .collect();
    let outcomes: Vec<(u16, String)> = workers.into_iter().map(|w| w.join().unwrap()).collect();
    let winners: Vec<_> = outcomes
        .iter()
        .filter(|(status, _)| *status == 200)
        .collect();
    assert_eq!(winners.len(), 1, "{outcomes:?}");
    assert!(outcomes
        .iter()
        .all(|(status, _)| *status == 200 || *status == 409));
    assert_eq!(
        fs::read_to_string(project_workflows(&first).join("fresh.yml")).unwrap(),
        winners[0].1
    );
    second.stop(Duration::from_secs(5));
}

#[test]
fn the_create_path_answers_405_with_allow_and_no_other_method() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for method in ["PUT", "DELETE"] {
        let reply = call(&f, method, CREATE, None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (405, "method_not_allowed"),
            "{method}"
        );
        assert_eq!(reply.header("allow"), Some("GET, POST"), "{method}");
    }
    // The path of the root is another path, and `/api/workflows/x` is no path.
    assert_eq!(call(&f, "GET", "/api/workflows/x", None).status, 404);
}

/// Waits until `path` exists.
fn wait_for_file(path: &Path) {
    let until = Instant::now() + Duration::from_secs(20);
    while !path.exists() {
        assert!(Instant::now() < until, "{} was not made", path.display());
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Writes to a named pipe that a program reads, and fails the test if no reader takes it within 20 seconds. A plain
/// write waits for a reader for ever, so a check that never reached its read would hang the whole test binary.
fn release_fifo(path: &Path) {
    let target = path.to_path_buf();
    let writer = std::thread::spawn(move || fs::write(target, "go").unwrap());
    let until = Instant::now() + Duration::from_secs(20);
    while !writer.is_finished() {
        assert!(Instant::now() < until, "nothing read the pipe");
        std::thread::sleep(Duration::from_millis(20));
    }
    writer.join().unwrap();
}

/// Starts a run whose first stage has a `run` check that runs `script`, and gives its id once the check has begun,
/// which the script says by making `check-started` in the project.
fn start_run_held_in_a_check(f: &Fixture, script: &str) -> String {
    *f.entry.check_script.lock().unwrap() = Some(script.to_string());
    trust(f);
    let reply = call(f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_file(&f.project.path().join("check-started"));
    run_id
}

#[test]
fn getrun_shows_the_stage_running_and_the_check_deferred_while_the_check_runs() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let fifo = f.project.path().join("check-fifo");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let run_id = start_run_held_in_a_check(&f, "echo here > check-started; cat check-fifo");
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    let run = reply.json().get("run").cloned().unwrap();
    assert_eq!(run.get("status").and_then(Json::as_str), Some("running"));
    let first = run.get("stages").and_then(|s| s.get("write")).unwrap();
    assert_eq!(first.get("status").and_then(Json::as_str), Some("running"));
    assert_eq!(
        run.get("checks")
            .and_then(|c| c.get("gate"))
            .and_then(Json::as_str),
        Some("deferred")
    );
    // The check ends and passes, and the run goes on to its end with the check verified.
    release_fifo(&fifo);
    let done = wait_for_status(&f, &run_id, "passed");
    assert_eq!(
        done.get("checks")
            .and_then(|c| c.get("gate"))
            .and_then(Json::as_str),
        Some("verified")
    );
}

#[test]
fn stopping_the_server_ends_a_check_that_is_running() {
    let _serial = one_at_a_time();
    let mut f = signed_in();
    let run_id = start_run_held_in_a_check(&f, "echo here > check-started; sleep 300 & wait");
    let group = wait_for_group(f.project.path(), &run_id);
    f.server.take().unwrap().stop(Duration::from_secs(30));
    let run = run_state(f.project.path(), &run_id);
    assert_eq!(run.status, RunStatus::Halted);
    // The check ends with a signal, which is a status that is not 0, so the stage reads `CHECK_FAILED`.
    assert_eq!(
        stage_status(&run, "write"),
        StageStatus::Blocked(workflow_core::Reason::CheckFailed)
    );
    assert_eq!(run.checks["gate"], CheckState::Deferred);
    assert_eq!(FileRunLock::peek(f.project.path()).unwrap(), Peek::Free);
    assert_eq!(
        SystemLauncher::new().group_state(&group),
        GroupState::Gone,
        "the check is left running"
    );
}

// ---------------------------------------------------------------------------------------------------------------
// The workflow library

/// A text with no `name` key that checks clean, as a shipped text is.
fn shipped_text() -> String {
    HELLO.replace("name: hello\n", "")
}

fn row(stem: &str, text: Option<String>) -> Row {
    Row {
        stem: stem.to_string(),
        title: format!("Title of {stem}"),
        summary: format!("Summary of {stem}."),
        waits: text.is_none().then(|| format!("{stem} waits.")),
        text,
    }
}

/// A text with a key of a later slice, so a row that holds it is planned although it has a text.
fn later_text() -> String {
    format!("{}    outputs: [a.md]\n", shipped_text())
}

/// A table with a ready row `ready`, a ready row `zebra` and a planned row `apple`, given out of order.
fn small_library() -> Library {
    Library::from_rows(vec![
        row("zebra", Some(shipped_text())),
        row("apple", None),
        row("ready", Some(shipped_text())),
        row("zlater", Some(later_text())),
    ])
    .expect("table")
}

fn signed_in_library(placement: Placement, library: Library) -> Fixture {
    let mut f = build_fixture_placed(None, None, None, placement, leaked(library));
    sign_in(&mut f);
    f
}

/// The path of the entry `library/<stem>`, with its slash sent as `%2F`.
fn entry_path(stem: &str) -> String {
    format!("/api/library/library%2F{stem}")
}

fn copy_body(target: &str) -> String {
    format!("{{\"as\":\"{target}\"}}")
}

#[test]
fn listlibrary_gives_the_table_in_name_order_with_the_contract_fields() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let reply = call(&f, "GET", "/api/library", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let json = reply.json();
    let entries = json.get("entries").and_then(Json::as_array).unwrap();
    let names: Vec<&str> = entries
        .iter()
        .map(|e| e.get("name").and_then(Json::as_str).unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "library/apple",
            "library/ready",
            "library/zebra",
            "library/zlater"
        ]
    );
    let planned = &entries[0];
    assert_eq!(
        planned.get("status").and_then(Json::as_str),
        Some("planned")
    );
    assert_eq!(
        planned.get("waits").and_then(Json::as_str),
        Some("apple waits.")
    );
    assert_eq!(
        planned.get("title").and_then(Json::as_str),
        Some("Title of apple")
    );
    for ready in &entries[1..3] {
        assert_eq!(ready.get("status").and_then(Json::as_str), Some("ready"));
        assert!(ready.get("waits").is_none(), "a ready entry has no waits");
        assert!(ready.get("text").is_none(), "the list has no text");
    }
    // A row with a text that this build cannot read yet is planned, with the reason the build gives.
    let later = &entries[3];
    assert_eq!(later.get("status").and_then(Json::as_str), Some("planned"));
    assert_eq!(
        later.get("waits").and_then(Json::as_str),
        Some("This build cannot read every key of this workflow yet.")
    );
}

#[test]
fn list_library_at_its_response_limits() {
    let _serial = one_at_a_time();
    let rows: Vec<Row> = (0..100)
        .map(|n| Row {
            stem: format!("w{n}"),
            title: "t".repeat(120),
            summary: "s".repeat(240),
            waits: Some("w".repeat(240)),
            text: None,
        })
        .collect();
    let f = signed_in_library(Placement::Project, Library::from_rows(rows).unwrap());
    let reply = call(&f, "GET", "/api/library", None);
    assert_eq!(reply.status, 200);
    assert_eq!(
        reply
            .json()
            .get("entries")
            .and_then(Json::as_array)
            .map(<[Json]>::len),
        Some(100)
    );
}

/// A ready text of exactly the byte limit: padded with comment lines, so it still checks clean.
fn text_at_the_limit() -> String {
    let mut text = shipped_text();
    let limit = 262_144;
    while text.len() + 100 < limit {
        text.push_str(&format!("# {}\n", "x".repeat(97)));
    }
    let rest = limit - text.len();
    text.push_str(&format!("#{}", "y".repeat(rest - 1)));
    assert_eq!(text.len(), limit);
    text
}

#[test]
fn a_ready_text_at_the_byte_limit_is_listed_got_and_copied_with_equal_hash() {
    let _serial = one_at_a_time();
    let text = text_at_the_limit();
    let library = Library::from_rows(vec![row("big", Some(text.clone()))]).unwrap();
    assert_eq!(library.get("big").unwrap().status, Status::Ready);
    let f = signed_in_library(Placement::Project, library);
    let listed = call(&f, "GET", "/api/library", None).json();
    assert_eq!(
        listed
            .get("entries")
            .and_then(Json::as_array)
            .map(<[Json]>::len),
        Some(1)
    );
    let got = call(&f, "GET", &entry_path("big"), None);
    assert_eq!(got.status, 200);
    let hash = sha256_hex(text.as_bytes());
    assert_eq!(
        got.json().get("hash").and_then(Json::as_str),
        Some(hash.as_str())
    );
    let copied = call(
        &f,
        "POST",
        &format!("{}/copy", entry_path("big")),
        Some(&copy_body("mine")),
    );
    assert_eq!(
        copied.status,
        200,
        "{}",
        &copied.body[..copied.body.len().min(300)]
    );
    assert_eq!(
        copied.json().get("hash").and_then(Json::as_str),
        Some(hash.as_str())
    );
    assert_eq!(
        fs::read(project_workflows(&f).join("mine.yml")).unwrap(),
        text.as_bytes()
    );
}

#[test]
fn getlibrary_gives_a_ready_entry_read_only_and_refuses_the_rest() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let reply = call(&f, "GET", &entry_path("ready"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let doc = reply.json();
    let text = shipped_text();
    assert_eq!(
        doc.get("name").and_then(Json::as_str),
        Some("library/ready")
    );
    assert_eq!(doc.get("read_only"), Some(&Json::Bool(true)));
    assert_eq!(doc.get("text").and_then(Json::as_str), Some(text.as_str()));
    assert_eq!(
        doc.get("hash").and_then(Json::as_str),
        Some(sha256_hex(text.as_bytes()).as_str())
    );
    assert_eq!(
        doc.get("view")
            .and_then(|v| v.get("name"))
            .and_then(Json::as_str),
        Some("ready")
    );
    assert_eq!(
        doc.get("diagnostics")
            .and_then(Json::as_array)
            .map(<[Json]>::len),
        Some(0)
    );
    assert!(doc.get("stage_fields").is_some());
    // Nothing was written, and the root did not move.
    assert_eq!(root_of(&f), "hello");
    assert_eq!(
        (
            call(&f, "GET", &entry_path("apple"), None).status,
            call(&f, "GET", &entry_path("apple"), None).code()
        ),
        (422, "not_available".to_string())
    );
    assert_eq!(
        (
            call(&f, "GET", &entry_path("absent"), None).status,
            call(&f, "GET", &entry_path("absent"), None).code()
        ),
        (404, "not_found".to_string())
    );
    assert_eq!(
        call(&f, "GET", "/api/library/not-library", None).code(),
        "bad_name"
    );
}

#[test]
fn library_names_are_decoded_strictly() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    // The slash as `%2F` (either case) is the name. An unencoded one is another path.
    assert_eq!(
        call(&f, "GET", "/api/library/library%2fready", None).status,
        200
    );
    for path in [
        "/api/library/",
        "/api/library/library/ready",
        "/api/library/a/copy/b",
    ] {
        assert_eq!(call(&f, "GET", path, None).status, 404, "{path}");
    }
    for bad in [
        "library%2Fready%2",
        "library%2Fready%zz",
        "library%2F%ff",
        "library%252Fready",
        "library+ready",
        "library%2FReady",
        "library%2F..",
        "library%2Fready%00",
    ] {
        let reply = call(&f, "GET", &format!("/api/library/{bad}"), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_name"),
            "{bad}"
        );
    }
}

#[test]
fn a_copy_writes_the_shipped_bytes_and_moves_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let entry_hash = call(&f, "GET", &entry_path("ready"), None)
        .json()
        .get("hash")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let reply = call(
        &f,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    let doc = reply.json();
    assert_eq!(doc.get("name").and_then(Json::as_str), Some("mine"));
    assert_eq!(doc.get("read_only"), Some(&Json::Bool(false)));
    assert_eq!(
        doc.get("hash").and_then(Json::as_str),
        Some(entry_hash.as_str())
    );
    assert_eq!(
        fs::read_to_string(project_workflows(&f).join("mine.yml")).unwrap(),
        shipped_text()
    );
    assert_eq!(root_of(&f), "mine");
    // The copy is a project file, so it is not trusted.
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!((run.status, run.code().as_str()), (409, "trust_required"));
}

#[test]
fn copy_refuses_in_the_order_of_the_contract() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let copy = |stem: &str, body: &str| {
        call(
            &f,
            "POST",
            &format!("{}/copy", entry_path(stem)),
            Some(body),
        )
    };
    // The shape of the body before `as`.
    assert_eq!(copy("ready", "{\"as\":5}").code(), "bad_request");
    assert_eq!(
        copy("ready", "{\"as\":\"mine\",\"extra\":1}").code(),
        "bad_request"
    );
    assert_eq!(copy("ready", "{}").code(), "bad_request");
    // `as` before the name of the entry, and before the table: a bad `as` is `bad_name` for an unknown entry, a planned
    // one and a malformed one alike.
    for stem in ["absent", "apple"] {
        assert_eq!(copy(stem, &copy_body("Bad")).code(), "bad_name", "{stem}");
    }
    let malformed = call(
        &f,
        "POST",
        "/api/library/not-library/copy",
        Some(&copy_body("Bad")),
    );
    assert_eq!(malformed.code(), "bad_name");
    // The name of the entry, then the table: unknown is 404, planned is 422.
    let malformed = call(
        &f,
        "POST",
        "/api/library/not-library/copy",
        Some(&copy_body("mine")),
    );
    assert_eq!(malformed.code(), "bad_name");
    assert_eq!(
        (
            copy("absent", &copy_body("mine")).status,
            copy("apple", &copy_body("mine")).status
        ),
        (404, 422)
    );
    assert!(!project_workflows(&f).join("mine.yml").exists());
}

/// The copy half of the create test of the same name: a session with no project folder has nowhere to put the copy.
#[test]
fn with_no_project_folder_create_and_copy_answer_no_project() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::NoProject, small_library());
    let before = listing(&project_workflows(&f));
    let copy = |body: &str| {
        call(
            &f,
            "POST",
            &format!("{}/copy", entry_path("ready")),
            Some(body),
        )
    };
    let reply = copy(&copy_body("mine"));
    assert_eq!((reply.status, reply.code().as_str()), (409, "no_project"));
    assert_eq!(message_of(&reply, "fix"), NO_PROJECT_FIX);
    assert!(message_of(&reply, "error").contains("no project folder to write in"));
    assert_eq!(listing(&project_workflows(&f)), before);
    assert_eq!(root_of(&f), "hello");
    // A bad `as` is refused before the project is looked at, as it is for a create.
    assert_eq!(copy(&copy_body("Bad")).code(), "bad_name");
    // The create of the same session answers the same.
    let created = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(
        (created.status, created.code().as_str()),
        (409, "no_project")
    );
}

#[test]
fn a_copy_of_a_planned_entry_writes_nothing_and_leaves_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let before = listing(&project_workflows(&f));
    // One has no text. The other has a text that this build cannot read, and its text must not be written either.
    for stem in ["apple", "zlater"] {
        let path = entry_path(stem);
        let reply = call(
            &f,
            "POST",
            &format!("{path}/copy"),
            Some(&copy_body("mine")),
        );
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (422, "not_available"),
            "{stem}"
        );
        let read = call(&f, "GET", &path, None);
        assert_eq!(
            (read.status, read.code().as_str()),
            (422, "not_available"),
            "{stem}"
        );
        assert_eq!(listing(&project_workflows(&f)), before, "{stem}");
        assert_eq!(root_of(&f), "hello", "{stem}");
    }
}

#[test]
fn a_copy_during_a_held_run_is_refused() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-copy-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let mut f = build_fixture_placed(
        Some(fifo.clone()),
        None,
        None,
        Placement::Project,
        leaked(small_library()),
    );
    sign_in(&mut f);
    trust(&f);
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(run.status, 202);
    let run_id = message_of(&run, "run_id");
    wait_for_status(&f, &run_id, "running");
    let refused = call(
        &f,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(message_of(&refused, "run_id"), run_id);
    assert!(!project_workflows(&f).join("mine.yml").exists());
    fs::write(&fifo, "go").unwrap();
    wait_for_status(&f, &run_id, "passed");
}

/// A copy has the refusals of a create for a name that is taken, a folder that is a link and a session with no project.
#[cfg(unix)]
#[test]
fn a_copy_shares_the_rules_of_a_create_for_the_name_the_folder_and_no_project() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let folder = project_workflows(&f);
    let outside = f.project.path().join("outside.yml");
    fs::write(&outside, "outside").unwrap();
    std::os::unix::fs::symlink(&outside, folder.join("linked.yml")).unwrap();
    fs::create_dir(folder.join("dir.yml")).unwrap();
    fs::write(folder.join("binary.yml"), [0xff_u8, 0xfe]).unwrap();
    let copy = |target: &str| {
        call(
            &f,
            "POST",
            &format!("{}/copy", entry_path("ready")),
            Some(&copy_body(target)),
        )
    };
    for target in ["hello", "linked", "dir", "binary"] {
        let reply = copy(target);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "conflict"),
            "{target}"
        );
        assert!(reply.json().get("current_hash").is_none());
    }
    assert_eq!(fs::read(&outside).unwrap(), b"outside");
    assert_eq!(root_of(&f), "hello");

    let linked = signed_in_library(Placement::Project, small_library());
    let real = linked.project.path().join(".konductor/real");
    fs::rename(project_workflows(&linked), &real).unwrap();
    std::os::unix::fs::symlink(&real, project_workflows(&linked)).unwrap();
    let before = listing(&real);
    let reply = call(
        &linked,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    assert_eq!(listing(&real), before);

    let none = signed_in_library(Placement::NoProject, small_library());
    let reply = call(
        &none,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!((reply.status, reply.code().as_str()), (409, "no_project"));
    assert_eq!(message_of(&reply, "fix"), NO_PROJECT_FIX);
    assert_eq!(root_of(&none), "hello");
    // A planned entry is refused before the project is looked at.
    let planned = call(
        &none,
        "POST",
        &format!("{}/copy", entry_path("apple")),
        Some(&copy_body("mine")),
    );
    assert_eq!(planned.code(), "not_available");
}

#[test]
fn library_and_create_paths_answer_405_with_allow_and_odd_paths_404() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    for (method, path, allow) in [
        ("POST", "/api/library", "GET"),
        ("PUT", "/api/library", "GET"),
        ("POST", "/api/library/library%2Fready", "GET"),
        ("DELETE", "/api/library/library%2Fready", "GET"),
        ("GET", "/api/library/library%2Fready/copy", "POST"),
        ("PUT", "/api/library/library%2Fready/copy", "POST"),
    ] {
        let reply = call(&f, method, path, Some("{}"));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (405, "method_not_allowed"),
            "{method} {path}"
        );
        assert_eq!(reply.header("allow"), Some(allow), "{method} {path}");
    }
}

fn signed_in_with_live(live: Live) -> Fixture {
    let mut f = fixture_with(None, Some(live));
    let reply = call(
        &f,
        "POST",
        "/api/session",
        Some(&format!("{{\"code\":\"{CODE}\"}}")),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    f.token = reply
        .json()
        .get("token")
        .and_then(Json::as_str)
        .map(str::to_string);
    f
}

// ---------------------------------------------------------------------------------------------------------------
// A stop request, as an owner that looks for the marker sees it

/// Waits for the workspace lock to be free, which is a moment after the state of the run reads its end.
fn wait_for_free_lock(project: &Path) {
    let until = Instant::now() + Duration::from_secs(10);
    while FileRunLock::peek(project).unwrap() != Peek::Free {
        assert!(Instant::now() < until, "the workspace lock stayed held");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_marker_ends_a_held_run_with_the_stage_blocked_stopped() {
    let _serial = one_at_a_time();
    let held = held();
    StopMarker::request(held.f.project.path(), &held.run_id).unwrap();
    let run = wait_for_status(&held.f, &held.run_id, "halted");
    assert_eq!(run.get("exit_code").and_then(Json::as_u64), Some(1));
    let state = run_state(held.f.project.path(), &held.run_id);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::Stopped)
    );
    assert_eq!(stage_status(&state, "review"), StageStatus::Pending);
    wait_for_free_lock(held.f.project.path());
    // The events end with the stage blocked for the stop, then the end of the run.
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let kinds: Vec<String> = all.iter().map(kind_of).collect();
    assert_eq!(
        kinds[kinds.len() - 2..],
        ["write blocked", "run_finished halted"],
        "{kinds:?}"
    );
    let blocked = &all[all.len() - 2];
    assert_eq!(
        blocked.get("reason").and_then(Json::as_str),
        Some("STOPPED")
    );
    // A new run starts and goes to its end: the stop belonged to the run it was made for.
    let second = call(&held.f, "POST", "/api/run", Some(run_body()));
    assert_eq!(second.status, 202, "{}", second.body);
    let second_id = second
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    // The session of the stopped run left a reader on the pipe, and it takes a write too. A write that the new run
    // does not see is tried again, so the pipe is written until the new run has read one.
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        let reply = call(&held.f, "GET", &format!("/api/runs/{second_id}"), None);
        let run = reply.json().get("run").cloned().unwrap();
        if run.get("status").and_then(Json::as_str) == Some("passed") {
            break;
        }
        assert!(Instant::now() < until, "the new run never passed");
        use std::os::unix::fs::OpenOptionsExt;
        if let Ok(mut pipe) = fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(&held.fifo)
        {
            let _ = pipe.write_all(b"go");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_marker_ends_a_check_that_is_running_and_its_program() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_run_held_in_a_check(&f, "echo here > check-started; sleep 300 & wait");
    let group = wait_for_group(f.project.path(), &run_id);
    StopMarker::request(f.project.path(), &run_id).unwrap();
    wait_for_status(&f, &run_id, "halted");
    let state = run_state(f.project.path(), &run_id);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::Stopped)
    );
    assert_eq!(state.checks["gate"], CheckState::Deferred);
    assert_eq!(state.exit_code, Some(1));
    wait_for_free_lock(f.project.path());
    assert_eq!(SystemLauncher::new().group_state(&group), GroupState::Gone);
}

/// The owner ends the group of the child it started. The group that the state names is not read for a stop: a state
/// file is text that anything with the folder can edit, and a stop must not signal a process because a file said so.
#[test]
fn the_owner_ends_the_group_it_started_not_the_one_in_the_state() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_run_held_in_a_check(&f, "echo here > check-started; sleep 300 & wait");
    let group = wait_for_group(f.project.path(), &run_id);
    // A process of its own, in a group of its own, that is no part of the run. It is reaped when it ends, so a signal
    // that reached it would show as a group that is gone and not as a zombie that still leads it.
    let bystander = common::leaderless::Decoy::sleeping_and_reaped(&[]);
    let named = SystemLauncher::identify(bystander.pid()).expect("the bystander's group");
    assert_eq!(
        SystemLauncher::new().group_state(&named),
        GroupState::Matches
    );
    // The state now names the bystander's group in place of the check's.
    let mut store = FileRunStore::existing(f.project.path())
        .unwrap()
        .expect("a runs folder");
    let mut state = run_state(f.project.path(), &run_id);
    state.session_group = Some(named.clone());
    store.write_state(&run_id, &state.to_text()).unwrap();
    StopMarker::request(f.project.path(), &run_id).unwrap();
    wait_for_status(&f, &run_id, "halted");
    wait_for_free_lock(f.project.path());
    assert_eq!(SystemLauncher::new().group_state(&group), GroupState::Gone);
    assert_eq!(
        SystemLauncher::new().group_state(&named),
        GroupState::Matches,
        "the group that the state named was signalled"
    );
}

#[test]
fn a_marker_ends_a_live_session_with_its_whole_group() {
    let _serial = one_at_a_time();
    let f = signed_in_with_live(Live { gate: None });
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let group = wait_for_group(f.project.path(), &run_id);
    StopMarker::request(f.project.path(), &run_id).unwrap();
    wait_for_status(&f, &run_id, "halted");
    let state = run_state(f.project.path(), &run_id);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::Stopped)
    );
    assert_eq!(state.exit_code, Some(1));
    wait_for_free_lock(f.project.path());
    assert_eq!(SystemLauncher::new().group_state(&group), GroupState::Gone);
}

#[test]
fn a_marker_in_a_finished_run_folder_changes_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(first.status, 202, "{}", first.body);
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &run_id, "passed");
    wait_for_free_lock(f.project.path());
    let before = call(&f, "GET", &format!("/api/runs/{run_id}"), None).body;
    let events_before = call(&f, "GET", &events_path(&run_id, ""), None).body;
    StopMarker::request(f.project.path(), &run_id).unwrap();
    assert_eq!(
        call(&f, "GET", &format!("/api/runs/{run_id}"), None).body,
        before
    );
    assert_eq!(
        call(&f, "GET", &events_path(&run_id, ""), None).body,
        events_before
    );
    // The next run does not read the marker of the folder before it.
    let second = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(second.status, 202, "{}", second.body);
    let second_id = second
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &second_id, "passed");
}

// ---------------------------------------------------------------------------------------------------------------
// stopRun

fn stop_path(run_id: &str) -> String {
    format!("/api/runs/{run_id}/stop")
}

fn stop(f: &Fixture, run_id: &str) -> Reply {
    call(f, "POST", &stop_path(run_id), Some("{}"))
}

fn marker_of(project: &Path, run_id: &str) -> PathBuf {
    project.join(".konductor/runs").join(run_id).join("stop")
}

/// Whether anything at all is named `stop` in the run folder: a link counts, so a marker that was written is found.
fn has_marker(project: &Path, run_id: &str) -> bool {
    fs::symlink_metadata(marker_of(project, run_id)).is_ok()
}

fn running_run(project: &Path) -> String {
    put_run(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        false,
    )
}

/// A run that reads `running`, with a program of another owner that holds the lock and names the run in its record.
fn foreign_run(f: &Fixture) -> (String, OtherOwner) {
    let run_id = running_run(f.project.path());
    let owner = OtherOwner::start(f.project.path(), &run_id);
    (run_id, owner)
}

fn assert_not_running(reply: &Reply) {
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "not_running"),
        "{}",
        reply.body
    );
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The run is not running, so there is nothing to stop.")
    );
}

fn status_of(reply: &Reply) -> Option<String> {
    reply
        .json()
        .get("run")
        .and_then(|run| run.get("status"))
        .and_then(Json::as_str)
        .map(str::to_string)
}

#[test]
fn stop_ends_a_held_run_with_the_stage_blocked_stopped() {
    let _serial = one_at_a_time();
    let held = held();
    let reply = stop(&held.f, &held.run_id);
    assert_eq!(reply.status, 202, "{}", reply.body);
    // The answer says the request is saved, and the run it shows is the one that was running.
    assert_eq!(status_of(&reply).as_deref(), Some("running"));
    assert_eq!(
        reply
            .json()
            .get("run")
            .and_then(|run| run.get("run_id"))
            .and_then(Json::as_str),
        Some(held.run_id.as_str())
    );
    let run = wait_for_status(&held.f, &held.run_id, "halted");
    assert_eq!(run.get("exit_code").and_then(Json::as_u64), Some(1));
    let state = run_state(held.f.project.path(), &held.run_id);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::Stopped)
    );
    assert_eq!(stage_status(&state, "review"), StageStatus::Pending);
    wait_for_free_lock(held.f.project.path());
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let kinds: Vec<String> = all.iter().map(kind_of).collect();
    assert_eq!(
        kinds[kinds.len() - 2..],
        ["write blocked", "run_finished halted"],
        "{kinds:?}"
    );
    assert_eq!(
        all[all.len() - 2].get("reason").and_then(Json::as_str),
        Some("STOPPED")
    );
}

#[test]
fn stop_of_a_run_that_ended_is_409_and_makes_no_marker() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let passed = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let halted = put_run(
        project,
        [
            StageStatus::Blocked(workflow_core::Reason::SessionFailed),
            StageStatus::Pending,
        ],
        RunStatus::Halted,
        false,
    );
    for run_id in [&passed, &halted] {
        assert_not_running(&stop(&f, run_id));
        assert!(!has_marker(project, run_id), "{run_id}");
    }
}

#[test]
fn a_second_stop_is_202_and_there_is_one_marker() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let first = stop(&f, &run_id);
    assert_eq!(first.status, 202, "{}", first.body);
    let second = stop(&f, &run_id);
    assert_eq!(second.status, 202, "{}", second.body);
    assert_eq!(status_of(&second).as_deref(), Some("running"));
    // A request that another program made is the same request.
    StopMarker::request(project, &run_id).unwrap();
    assert_eq!(stop(&f, &run_id).status, 202);
    let folder = project.join(".konductor/runs").join(&run_id);
    let mut names: Vec<String> = fs::read_dir(&folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(names, ["state.json", "stop"]);
    let meta = fs::symlink_metadata(marker_of(project, &run_id)).unwrap();
    assert!(meta.is_file());
    assert_eq!(meta.len(), 0);
}

#[test]
fn stop_of_a_run_whose_owner_is_gone_settles_it_and_answers_409() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = dead_run(project);
    assert_not_running(&stop(&f, &run_id));
    // The state is read from the file and not through `getRun`, which would settle the run too.
    let state = run_state(project, &run_id);
    assert_eq!(state.status, RunStatus::Halted);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::SessionFailed)
    );
    assert!(!has_marker(project, &run_id));
}

#[test]
fn stop_checks_the_body_then_the_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let unknown = "20261024-0412-zzzzz";
    for body in ["{\"a\":1}", "[]", "null", "\"x\""] {
        for id in [run_id.as_str(), unknown, "not-a-run"] {
            let reply = call(&f, "POST", &stop_path(id), Some(body));
            assert_eq!(
                (reply.status, reply.code().as_str()),
                (400, "bad_request"),
                "{body} for {id}: {}",
                reply.body
            );
        }
    }
    // With a body that is right, the run is looked at: a malformed id and one that is not a run are the same 404.
    for id in [unknown, "not-a-run", "20261024-0412-ABCDE"] {
        let reply = stop(&f, id);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (404, "not_found"),
            "{id}: {}",
            reply.body
        );
        assert_eq!(
            reply.json().get("error").and_then(Json::as_str),
            Some("There is no run with this id.")
        );
    }
    let over = call(
        &f,
        "POST",
        &stop_path(&run_id),
        Some(&"x".repeat(1_048_577)),
    );
    assert_eq!((over.status, over.code().as_str()), (413, "too_large"));
    assert!(!has_marker(project, &run_id));
}

#[test]
fn stop_needs_the_token_the_host_the_origin_a_post_and_json() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let path = stop_path(&run_id);
    let code = |reply: Reply| (reply.status, reply.code());
    let changed = |header: &'static str, value: Option<&'static str>| {
        call_with(&f, "POST", &path, Some("{}"), &move |name, v| {
            if name == header {
                value.map(str::to_string)
            } else {
                Some(v)
            }
        })
    };
    assert_eq!(
        code(changed("Host", Some("evil.example"))),
        (403, "forbidden_host".to_string())
    );
    let get = call(&f, "GET", &path, None);
    assert_eq!(get.status, 405);
    assert_eq!(get.header("allow"), Some("POST"));
    assert_eq!(
        code(changed("Origin", Some("http://evil.example"))),
        (403, "forbidden_origin".to_string())
    );
    assert_eq!(
        code(changed("Authorization", None)),
        (401, "unauthorized".to_string())
    );
    assert_eq!(
        code(changed("Content-Type", Some("text/plain"))),
        (400, "bad_request".to_string())
    );
    assert!(!has_marker(project, &run_id));
}

#[test]
fn stop_does_not_write_through_a_link() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let target = project.join("target.txt");
    fs::write(&target, "kept").unwrap();
    std::os::unix::fs::symlink(&target, marker_of(project, &run_id)).unwrap();
    let reply = stop(&f, &run_id);
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (500, "io_error"),
        "{}",
        reply.body
    );
    // The path is told from the project root, and the machine's own folders stay with the server.
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some(
            format!("Could not write the stop request at `.konductor/runs/{run_id}/stop`.")
                .as_str()
        )
    );
    assert!(
        !reply.body.contains(&*project.to_string_lossy()),
        "{}",
        reply.body
    );
    assert_eq!(fs::read_to_string(&target).unwrap(), "kept");
}

/// What the store says about a folder that it cannot read names the whole path, and none of it reaches a client.
#[test]
fn stop_answers_a_failing_store_with_the_fixed_sentence_and_no_path() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let state = project
        .join(".konductor/runs")
        .join(&run_id)
        .join("state.json");
    let elsewhere = project.join("elsewhere.json");
    fs::rename(&state, &elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &state).unwrap();
    let reply = stop(&f, &run_id);
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (500, "io_error"),
        "{}",
        reply.body
    );
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The server could not read or write its files.")
    );
    assert!(
        !reply.body.contains(&*project.to_string_lossy()),
        "{}",
        reply.body
    );
    assert!(!has_marker(project, &run_id));
}

/// A program that leads a group of its own and writes a file when it is sent `TERM`, so a test can see whether a signal
/// reached the group. Given a lock file, it holds the lock too, as the owner of a run does.
struct TermTrap {
    child: Child,
    termed: PathBuf,
    group: ProcessGroup,
}

impl TermTrap {
    fn start(dir: &Path, lock: Option<&Path>) -> TermTrap {
        use std::os::unix::process::CommandExt;
        let termed = dir.join("termed");
        let ready = dir.join("ready");
        // The sleeps give up the lock file, so that a program that outlives the shell does not keep the lock.
        let script = r#"trap 'echo termed > "$1"' TERM
if [ -n "$3" ]; then exec 9<>"$3"; flock --exclusive 9 || exit 1; fi
: > "$2"
while :; do sleep 300 9>&- & wait; done"#;
        let child = Command::new("sh")
            .arg("-c")
            .arg(script)
            .arg("sh")
            .arg(&termed)
            .arg(&ready)
            .arg(lock.map_or_else(String::new, |path| path.to_string_lossy().into_owned()))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .expect("the trap starts");
        wait_for_file(&ready);
        let group = SystemLauncher::identify(child.id()).expect("the trap leads its group");
        TermTrap {
            child,
            termed,
            group,
        }
    }

    /// Whether the group was sent `TERM` and said so, looking for `window` before it answers no.
    fn was_termed_within(&self, window: Duration) -> bool {
        let until = Instant::now() + window;
        loop {
            if self.termed.exists() {
                return true;
            }
            if Instant::now() >= until {
                return false;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for TermTrap {
    fn drop(&mut self) {
        common::leaderless::kill(self.child.id(), true);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Writes `group` as the session group in the state of the run, as a state file that names a group would.
fn name_group(project: &Path, run_id: &str, group: ProcessGroup) {
    let mut store = FileRunStore::existing(project)
        .unwrap()
        .expect("a runs folder");
    let mut state = run_state(project, run_id);
    state.session_group = Some(group);
    store.write_state(run_id, &state.to_text()).unwrap();
}

/// How long a test looks for a signal that must not come. A signal that does come is sent before the route answers.
const QUIET_WINDOW: Duration = Duration::from_millis(300);

#[test]
fn stop_never_signals_a_run_whose_lock_is_held() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let record = LockRecord {
        owner: Owner {
            pid: 1,
            started: "2026-01-01T00:00:00Z".to_string(),
        },
        run_id: run_id.clone(),
    };
    let lock = FileRunLock::new(project);
    fs::write(lock.path(), record.to_text()).unwrap();
    let scratch = TempDir::new("canvas-trap");
    let trap = TermTrap::start(scratch.path(), Some(lock.path()));
    assert!(matches!(
        FileRunLock::peek(project).unwrap(),
        Peek::Held(Some(_))
    ));
    name_group(project, &run_id, trap.group.clone());
    let launcher = || SystemLauncher::new();
    for round in 1..=2 {
        let reply = stop(&f, &run_id);
        assert_eq!(reply.status, 202, "round {round}: {}", reply.body);
        assert!(!trap.was_termed_within(QUIET_WINDOW), "round {round}");
        assert_eq!(launcher().group_state(&trap.group), GroupState::Matches);
    }
    assert!(has_marker(project, &run_id));
    assert_eq!(run_state(project, &run_id).status, RunStatus::Running);
}

#[test]
fn stop_signals_only_through_the_settle_and_its_start_time_check() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let scratch = TempDir::new("canvas-trap");
    let trap = TermTrap::start(scratch.path(), None);
    // The state names the group with another start time: the number now belongs to another process.
    let mut named = trap.group.clone();
    named.started = "linux:another".to_string();
    name_group(project, &run_id, named);
    assert_not_running(&stop(&f, &run_id));
    assert_eq!(run_state(project, &run_id).status, RunStatus::Halted);
    assert!(!trap.was_termed_within(QUIET_WINDOW));
    assert_eq!(
        SystemLauncher::new().group_state(&trap.group),
        GroupState::Matches
    );
    assert!(!has_marker(project, &run_id));
}

#[test]
fn stop_of_a_run_whose_lock_another_run_holds_is_409() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let other = OtherOwner::start(project, "20261024-0412-zzzzz");
    assert_not_running(&stop(&f, &run_id));
    drop(other);
    // A check of a finished run holds the lock too, and its record names no run.
    let verify = OtherOwner::start_with_text(
        project,
        &LockRecord::verify(Owner {
            pid: 1,
            started: "2026-01-01T00:00:00Z".to_string(),
        })
        .to_text(),
    );
    assert_not_running(&stop(&f, &run_id));
    // Neither refusal ended the run or made a marker: that run is for whoever looks at it once the lock is free.
    assert_eq!(run_state(project, &run_id).status, RunStatus::Running);
    assert!(!has_marker(project, &run_id));
    drop(verify);
}

/// A process that holds the claim file of the lock, as a start does for a moment: a peek finds the owner unknown.
fn hold_claim(project: &Path) -> OtherOwner {
    let claim = project.join(".konductor/runs").join(CLAIM_FILE);
    let child = Command::new("sh")
        .arg("-c")
        .arg("exec 9<>\"$0\"; flock --exclusive 9 && exec sleep 60")
        .arg(&claim)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("flock is installed");
    let until = Instant::now() + Duration::from_secs(10);
    while FileRunLock::peek(project).unwrap() != Peek::Held(None) {
        assert!(Instant::now() < until, "the child never took the claim");
        std::thread::sleep(Duration::from_millis(10));
    }
    OtherOwner(child)
}

#[test]
fn stop_while_the_claim_is_busy_answers_202_and_a_retry_names_the_holder() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let busy = hold_claim(project);
    // Someone lives while the claim is taken, and a marker for a run that is gone does no harm.
    let first = stop(&f, &run_id);
    assert_eq!(first.status, 202, "{}", first.body);
    assert!(has_marker(project, &run_id));
    assert_eq!(run_state(project, &run_id).status, RunStatus::Running);
    drop(busy);
    // The claim is free and nobody holds the lock, so the run is the dead run of an owner that is gone.
    assert_not_running(&stop(&f, &run_id));
    assert_eq!(run_state(project, &run_id).status, RunStatus::Halted);
}

/// The peek that a stop makes takes the claim file for a moment, and a start in the same server that met it would be
/// refused with no run named. A start that is at work holds the lock for starts, so a stop waits for it and the two
/// never meet. The start is held at its gate while the stop is sent, and the stop is not answered until the start has
/// ended.
#[test]
fn a_stop_never_makes_a_start_fail_on_the_lock() {
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    trust(&f);
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let (answered, answers) = mpsc::channel();
    let (started, stopped) = std::thread::scope(|scope| {
        let start = scope.spawn(|| call(&f, "POST", "/api/run", Some(run_body())));
        wait_until("the start to be at work", || {
            f.entry.entered.load(Ordering::SeqCst) == 1
        });
        let stop_while_it_works = scope.spawn(|| {
            let reply = stop(&f, &run_id);
            let _ = answered.send(());
            reply
        });
        // A stop that does not wait for the start answers within a moment, and a stop that waits is never answered
        // before the start is let go.
        assert!(
            answers.recv_timeout(Duration::from_millis(300)).is_err(),
            "the stop was answered while a start was at work"
        );
        release.send(()).unwrap();
        (start.join().unwrap(), stop_while_it_works.join().unwrap())
    });
    // The start met the lock of the run, and read its record: it was never refused with the owner unknown.
    assert_eq!(
        (started.status, started.code().as_str()),
        (409, "already_running"),
        "{}",
        started.body
    );
    assert_eq!(
        started.json().get("run_id").and_then(Json::as_str),
        Some(run_id.as_str())
    );
    assert_eq!(stopped.status, 202, "{}", stopped.body);
    assert!(has_marker(project, &run_id));
}

// ---------------------------------------------------------------------------------------------------------------
// The project root, listWorkflows and openWorkflow

const OPEN: &str = "/api/workflow/open";

fn open_body(name: &str) -> String {
    let mut body = Json::object();
    body.insert("name", Json::str(name));
    body.compact()
}

fn user_workflows(f: &Fixture) -> PathBuf {
    f.home.path().join(".konductor/workflows")
}

/// The `(name, scope, path)` of each entry that `listWorkflows` answers, in its order.
fn listed_workflows(f: &Fixture) -> Vec<(String, String, String)> {
    let reply = call(f, "GET", "/api/workflows", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let field =
        |entry: &Json, key: &str| entry.get(key).and_then(Json::as_str).unwrap().to_string();
    reply
        .json()
        .get("workflows")
        .and_then(Json::as_array)
        .expect("workflows")
        .iter()
        .map(|entry| {
            (
                field(entry, "name"),
                field(entry, "scope"),
                field(entry, "path"),
            )
        })
        .collect()
}

#[test]
fn the_session_names_the_project_root_and_a_session_with_no_project_names_none() {
    let _serial = one_at_a_time();
    let mut f = fixture(None);
    let session = session_of(&mut f);
    assert_eq!(
        session.get("project_root").and_then(Json::as_str),
        Some(f.project.path().display().to_string().as_str())
    );
    let mut none = build_fixture_placed(
        None,
        None,
        None,
        Placement::NoProject,
        leaked(Library::none()),
    );
    assert_eq!(session_of(&mut none).get("project_root"), None);
}

#[test]
fn listworkflows_lists_each_project_and_user_workflow_once_and_the_project_file_wins() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(user_workflows(&f).join("alpha.yml"), text_named("alpha")).unwrap();
    fs::write(user_workflows(&f).join("hello.yml"), text_named("hello")).unwrap();
    fs::write(project_workflows(&f).join("notes.md"), "not a workflow").unwrap();
    let project_file = project_workflows(&f).join("hello.yml");
    assert_eq!(
        listed_workflows(&f),
        [
            (
                "alpha".to_string(),
                "user".to_string(),
                "~/.konductor/workflows/alpha.yml".to_string()
            ),
            (
                "hello".to_string(),
                "project".to_string(),
                project_file.display().to_string()
            ),
        ]
    );
}

#[test]
fn listworkflows_without_a_project_lists_only_the_user_folder() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NoProject);
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(user_workflows(&f).join("mine.yml"), text_named("mine")).unwrap();
    let names: Vec<(String, String)> = listed_workflows(&f)
        .into_iter()
        .map(|(name, scope, _)| (name, scope))
        .collect();
    assert_eq!(names, [("mine".to_string(), "user".to_string())]);
}

#[test]
fn openworkflow_without_a_project_opens_only_from_the_user_folder() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NoProject);
    fs::write(project_workflows(&f).join("other.yml"), text_named("other")).unwrap();
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(user_workflows(&f).join("mine.yml"), text_named("mine")).unwrap();
    let refused = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (404, "not_found")
    );
    assert_eq!(root_of(&f), "hello");
    let opened = call(&f, "POST", OPEN, Some(&open_body("mine")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(root_of(&f), "mine");
}

#[test]
fn listworkflows_leaves_out_the_built_in_workflows() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let names: Vec<String> = listed_workflows(&f)
        .into_iter()
        .map(|(name, _, _)| name)
        .collect();
    assert_eq!(names, ["hello"]);
}

#[test]
fn openworkflow_moves_the_root_to_a_user_file_writes_nothing_and_a_save_goes_to_that_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(user_workflows(&f).join("alpha.yml"), text_named("alpha")).unwrap();
    let project_before = listing(&project_workflows(&f));
    let opened = call(&f, "POST", OPEN, Some(&open_body("alpha")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(message_of(&opened, "name"), "alpha");
    assert_eq!(message_of(&opened, "text"), text_named("alpha"));
    assert_eq!(
        message_of(&opened, "hash"),
        sha256_hex(text_named("alpha").as_bytes())
    );
    assert_eq!(root_of(&f), "alpha");
    assert_eq!(listing(&project_workflows(&f)), project_before);
    assert_eq!(listing(&user_workflows(&f)), ["alpha.yml"]);
    let edited = text_named("alpha").replace("Say hello", "Say hi");
    let mut save = Json::object();
    save.insert("text", Json::str(&edited));
    save.insert(
        "base_hash",
        Json::str(&sha256_hex(text_named("alpha").as_bytes())),
    );
    let saved = call(&f, "PUT", "/api/workflow", Some(&save.compact()));
    assert_eq!(saved.status, 200, "{}", saved.body);
    assert_eq!(
        fs::read_to_string(user_workflows(&f).join("alpha.yml")).unwrap(),
        edited
    );
    assert!(!project_workflows(&f).join("alpha.yml").exists());
}

#[test]
fn openworkflow_opens_the_project_file_when_both_folders_have_the_name() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(project_workflows(&f).join("both.yml"), text_named("both")).unwrap();
    let user_text = text_named("both").replace("Say hello", "Say it from home");
    fs::write(user_workflows(&f).join("both.yml"), &user_text).unwrap();
    let opened = call(&f, "POST", OPEN, Some(&open_body("both")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(message_of(&opened, "text"), text_named("both"));
}

#[test]
fn openworkflow_refuses_a_bad_body_a_path_an_unknown_name_and_a_built_in_name() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let cases = [
        ("{}".to_string(), (400, "bad_request")),
        (
            "{\"name\":\"hello\",\"text\":\"x\"}".to_string(),
            (400, "bad_request"),
        ),
        ("{\"name\":7}".to_string(), (400, "bad_request")),
        (open_body("library/zebra"), (400, "bad_name")),
        (open_body("../hello"), (400, "bad_name")),
        (open_body("sub/hello"), (400, "bad_name")),
        (open_body("absent"), (404, "not_found")),
        (open_body("zebra"), (404, "not_found")),
    ];
    for (body, want) in cases {
        let reply = call(&f, "POST", OPEN, Some(&body));
        assert_eq!((reply.status, reply.code().as_str()), want, "{body}");
        assert_eq!(root_of(&f), "hello", "{body}");
    }
}

#[test]
fn openworkflow_while_another_process_holds_the_workspace_is_refused_and_keeps_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::write(project_workflows(&f).join("other.yml"), text_named("other")).unwrap();
    let owner = OtherOwner::start(f.project.path(), "20261024-0412-a7b3c");
    let refused = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(message_of(&refused, "run_id"), "20261024-0412-a7b3c");
    assert_eq!(root_of(&f), "hello");
    let absent = call(&f, "POST", OPEN, Some(&open_body("absent")));
    assert_eq!((absent.status, absent.code().as_str()), (404, "not_found"));
    drop(owner);
    let opened = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(root_of(&f), "other");
}

#[test]
fn the_open_path_answers_405_with_allow_post() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for method in ["GET", "PUT", "DELETE"] {
        let reply = call(&f, method, OPEN, None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (405, "method_not_allowed"),
            "{method}"
        );
        assert_eq!(reply.header("allow"), Some("POST"), "{method}");
    }
}

/// `hello` with an output on `write`, so a resume from `review` has an output to compare.
const HELLO_WRITES: &str = "format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Say hello\nstages:\n  - name: write\n    agent: k-developer\n    outputs:\n      out: OUT.md\n  - name: review\n    agent: k-quality-assurance\n";

/// A trusted run of the root `text` whose `review` stage gives no result, so the run halts there. Every stage after
/// this one succeeds again.
fn halted_at_review(f: &Fixture, text: &str) -> String {
    write_root(f, text);
    trust(f);
    f.entry
        .replies
        .lock()
        .unwrap()
        .insert("review".to_string(), "no result here".to_string());
    let started = call(f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(f, &run_id, "halted");
    f.entry.replies.lock().unwrap().clear();
    run_id
}

fn resume(f: &Fixture, run_id: &str, body: &str) -> Reply {
    call(f, "POST", &format!("/api/runs/{run_id}/resume"), Some(body))
}

fn refused_for(reply: &Reply) -> (u16, String, String) {
    let reason = reply
        .json()
        .get("reason")
        .and_then(Json::as_str)
        .unwrap_or("")
        .to_string();
    (reply.status, reply.code(), reason)
}

fn state_path(f: &Fixture, run_id: &str, file: &str) -> PathBuf {
    f.project
        .path()
        .join(format!(".konductor/runs/{run_id}/{file}"))
}

/// Makes `write` of a halted run of `HELLO_WRITES` read as passed with `OUT.md` hashed as `text`, as a run whose
/// harness wrote the file would have left it.
fn passed_write_with_output(f: &Fixture, run_id: &str, text: &str) {
    let path = state_path(f, run_id, "state.json");
    let mut run = run_state(f.project.path(), run_id);
    run.stages[0].status = StageStatus::Passed;
    run.stages[1].status = StageStatus::Blocked(workflow_core::Reason::SessionFailed);
    run.output_hashes = BTreeMap::from([(
        "write".to_string(),
        BTreeMap::from([("OUT.md".to_string(), sha256_hex(text.as_bytes()))]),
    )]);
    fs::write(&path, run.to_text()).unwrap();
}

#[test]
fn resumerun_starts_a_new_run_at_the_stage_that_did_not_pass_and_leaves_the_old_one() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let before = fs::read(state_path(&f, &old, "state.json")).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let body = reply.json();
    let new_id = body
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    assert_ne!(new_id, old);
    assert_eq!(
        body.get("resumed_from").and_then(Json::as_str),
        Some(old.as_str())
    );
    let run = wait_for_status(&f, &new_id, "passed");
    assert_eq!(
        run.get("resumed_from").and_then(Json::as_str),
        Some(old.as_str())
    );
    let seen = f.entry.seen.lock().unwrap().last().cloned().unwrap();
    let carried = seen.resume().expect("a resume");
    assert_eq!(
        (carried.from, carried.resumed_from.as_str()),
        (1, old.as_str())
    );
    assert_eq!(
        seen.params.get("goal").map(String::as_str),
        Some("Say hello")
    );
    assert_eq!(
        fs::read(state_path(&f, &old, "state.json")).unwrap(),
        before
    );
    let old_run = call(&f, "GET", &format!("/api/runs/{old}"), None).json();
    let old_run = old_run.get("run").unwrap();
    assert_eq!(old_run.get("status").and_then(Json::as_str), Some("halted"));
    assert_eq!(old_run.get("resumed_from"), None);
}

#[test]
fn resumerun_refuses_a_bad_body_an_unknown_run_and_a_run_that_did_not_halt() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    assert_eq!(resume(&f, &old, "{\"from\":\"write\"}").status, 400);
    assert_eq!(resume(&f, &old, "{\"from_stage\":1}").status, 400);
    assert_eq!(resume(&f, "20261024-0412-zzzzz", "{}").status, 404);
    assert_eq!(resume(&f, "not-a-run", "{}").status, 404);
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &new_id, "passed");
    assert_eq!(
        refused_for(&resume(&f, &new_id, "{}")),
        (409, "cannot_resume".to_string(), "not_halted".to_string())
    );
}

#[test]
fn resumerun_takes_from_stage_up_to_the_first_stage_that_did_not_pass() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let unknown = resume(&f, &old, "{\"from_stage\":\"deploy\"}");
    assert_eq!(
        (unknown.status, unknown.code()),
        (400, "bad_request".to_string())
    );
    let reply = resume(&f, &old, "{\"from_stage\":\"write\"}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &new_id, "passed");
    let seen = f.entry.seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(seen.resume().map(|r| r.from), Some(0));
}

#[test]
fn resumerun_refuses_a_workflow_that_changed_or_was_not_kept_and_params_that_were_not_kept() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    write_root(&f, &HELLO.replace("Say hello", "Say hi"));
    assert_eq!(
        refused_for(&resume(&f, &old, "{}")).2,
        "workflow_changed".to_string()
    );
    // The copy and the file in its place both changed, so they agree with each other but not with the recorded hash.
    let copy = state_path(&f, &old, "workflow.yml");
    let edited = HELLO.replace("Say hello", "Say hi");
    fs::write(&copy, &edited).unwrap();
    write_root(&f, &edited);
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "workflow_changed");
    fs::write(&copy, HELLO).unwrap();
    write_root(&f, HELLO);
    fs::remove_file(state_path(&f, &old, "params.json")).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(
        refused_for(&reply),
        (
            409,
            "cannot_resume".to_string(),
            "params_not_kept".to_string()
        )
    );
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("This run did not keep its params.")
    );
    fs::write(state_path(&f, &old, "params.json"), "{\"goal\":5}").unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "params_not_kept");
    fs::remove_file(state_path(&f, &old, "workflow.yml")).unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "workflow_not_kept");
    assert!(
        f.entry.seen.lock().unwrap().len() == 1,
        "no run was started"
    );
}

#[test]
fn resumerun_refuses_when_a_carried_output_changed_or_kept_no_hash() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO_WRITES);
    passed_write_with_output(&f, &old, "v1");
    fs::write(f.project.path().join("OUT.md"), "v2").unwrap();
    assert_eq!(
        refused_for(&resume(&f, &old, "{}")),
        (
            409,
            "cannot_resume".to_string(),
            "outputs_changed".to_string()
        )
    );
    fs::remove_file(f.project.path().join("OUT.md")).unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "outputs_changed");
    // A link to a file with the kept bytes is not the output either.
    fs::write(f.project.path().join("OUT-copy.md"), "v1").unwrap();
    std::os::unix::fs::symlink("OUT-copy.md", f.project.path().join("OUT.md")).unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "outputs_changed");
    fs::remove_file(f.project.path().join("OUT.md")).unwrap();
    fs::write(f.project.path().join("OUT.md"), "v1").unwrap();
    let state = state_path(&f, &old, "state.json");
    let mut run = run_state(f.project.path(), &old);
    let hashes = std::mem::take(&mut run.output_hashes);
    fs::write(&state, run.to_text()).unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "outputs_not_kept");
    run.output_hashes = hashes;
    fs::write(&state, run.to_text()).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &new_id, "passed");
    let stages = run.get("stages").unwrap();
    assert_eq!(
        stages
            .get("write")
            .and_then(|s| s.get("status"))
            .and_then(Json::as_str),
        Some("passed")
    );
}

#[test]
fn resumerun_reads_trust_again_and_refuses_a_workflow_that_is_no_longer_trusted() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    fs::remove_file(f.home.path().join(".konductor/trust.json")).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(
        (reply.status, reply.code()),
        (409, "trust_required".to_string())
    );
    assert!(
        reply.body.contains("konductor flow trust hello"),
        "{}",
        reply.body
    );
}

#[test]
fn resumerun_reads_the_workflow_from_the_place_the_run_started_from() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let state = state_path(&f, &old, "state.json");
    let mut run = run_state(f.project.path(), &old);
    run.scope = Some("user".to_string());
    fs::write(&state, run.to_text()).unwrap();
    fs::write(user_file(&f, &run.workflow), HELLO).unwrap();
    // A nearer project file of the same name does not stand in for the user file, whatever it holds.
    fs::write(
        project_file(&f, &run.workflow),
        format!("{HELLO}# edited\n"),
    )
    .unwrap();
    let reply = resume(&f, &old, "{}");
    assert_ne!(refused_for(&reply).2, "workflow_changed", "{}", reply.body);
}

// ---------------------------------------------------------------------------------------------------------------
// sendStageInput

fn input_path(run_id: &str, stage: &str) -> String {
    format!("/api/runs/{run_id}/stages/{stage}/input")
}

fn input_body(text: &str) -> String {
    let mut body = Json::object();
    body.insert("text", Json::str(text));
    body.compact()
}

fn send_input(f: &Fixture, run_id: &str, stage: &str, text: &str) -> Reply {
    call(
        f,
        "POST",
        &input_path(run_id, stage),
        Some(&input_body(text)),
    )
}

fn assert_code(reply: &Reply, status: u16, code: &str) {
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (status, code),
        "{}",
        reply.body
    );
}

/// The text of the one text block of a user line the stage got.
fn sent_text(line: &str) -> String {
    let value = json::parse(line).unwrap();
    value
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Json::as_array)
        .and_then(|blocks| blocks.first())
        .and_then(|block| block.get("text"))
        .and_then(Json::as_str)
        .unwrap()
        .to_string()
}

/// A run whose first stage takes typed input and is held on a pipe.
fn typed_held(typed: Typed) -> Held {
    held_after(move |f| *f.entry.typed.lock().unwrap() = Some(typed))
}

fn typed(accepting: bool) -> Typed {
    Typed {
        accepting,
        lines: Arc::new(Mutex::new(Vec::new())),
        after_end: None,
    }
}

/// Waits until the stage `write` of the held run takes input.
fn wait_for_input_open(held: &Held) -> Json {
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        let reply = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
        let stage = reply
            .json()
            .get("run")
            .and_then(|run| run.get("stages"))
            .and_then(|stages| stages.get("write"))
            .cloned()
            .unwrap();
        if stage.get("input_open").is_some() {
            return stage;
        }
        assert!(Instant::now() < until, "input never opened: {}", reply.body);
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn typed_messages_reach_the_running_stage_in_order_as_one_turn() {
    let _serial = one_at_a_time();
    let shape = typed(true);
    let lines = Arc::clone(&shape.lines);
    let held = typed_held(shape);
    let log = held.f.server.as_ref().unwrap().capture_log();
    let stage = wait_for_input_open(&held);
    assert_eq!(stage.get("input_open"), Some(&Json::Bool(true)));
    assert_eq!(
        stage.get("input_ends_at").and_then(Json::as_str),
        Some("2100-01-01T00:00:00Z")
    );
    let reply = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    let review = reply
        .json()
        .get("run")
        .and_then(|run| run.get("stages"))
        .and_then(|stages| stages.get("review"))
        .cloned()
        .unwrap();
    assert!(review.get("input_open").is_none(), "{}", reply.body);
    let first = send_input(&held.f, &held.run_id, "write", "TYPED-MARKER-31 first");
    assert_eq!(first.status, 202, "{}", first.body);
    assert_eq!(first.body, "{\"queued\":0}");
    let second = send_input(&held.f, &held.run_id, "write", "second\nline");
    assert_eq!(second.body, "{\"queued\":1}");
    held.release();
    let run = wait_for_status(&held.f, &held.run_id, "passed");
    let write = run.get("stages").and_then(|s| s.get("write")).unwrap();
    assert!(write.get("input_open").is_none(), "{}", run.compact());
    let lines = lines.lock().unwrap().clone();
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert_eq!(sent_text(&lines[0]), "the prompt");
    assert!(
        sent_text(&lines[1]).starts_with("TYPED-MARKER-31 first\n\nsecond\nline\n\n"),
        "{}",
        lines[1]
    );
    assert!(
        !log.lock()
            .unwrap()
            .iter()
            .any(|line| line.contains("TYPED-MARKER-31")),
        "the log holds the text"
    );
    // After the stage ended, a message is refused as not running, and the answer never holds the text.
    let late = send_input(&held.f, &held.run_id, "write", "TYPED-MARKER-31 late");
    assert_code(&late, 409, "not_running");
    assert!(!late.body.contains("TYPED-MARKER-31"));
}

#[test]
fn a_stage_that_takes_no_input_is_input_off_and_shows_no_input_open() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(false));
    // The stage opens as off, so the refusal changes from not running to input off once it runs.
    let until = Instant::now() + Duration::from_secs(10);
    let reply = loop {
        let reply = send_input(&held.f, &held.run_id, "write", "hello");
        if reply.code() != "not_running" {
            break reply;
        }
        assert!(Instant::now() < until, "{}", reply.body);
        std::thread::sleep(Duration::from_millis(10));
    };
    assert_code(&reply, 409, "input_off");
    let run = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    assert!(!run.body.contains("input_open"), "{}", run.body);
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn a_message_to_a_stage_that_chose_to_end_is_stage_ending() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-input-end");
    let after_end = dir.path().join("after-end");
    assert!(Command::new("mkfifo")
        .arg(&after_end)
        .status()
        .unwrap()
        .success());
    let mut shape = typed(true);
    shape.after_end = Some(after_end.clone());
    let held = typed_held(shape);
    wait_for_input_open(&held);
    held.release();
    let until = Instant::now() + Duration::from_secs(10);
    let reply = loop {
        let reply = send_input(&held.f, &held.run_id, "write", "too late");
        if reply.status != 202 {
            break reply;
        }
        assert!(Instant::now() < until, "{}", reply.body);
    };
    assert_code(&reply, 409, "stage_ending");
    let run = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    assert!(!run.body.contains("input_open"), "{}", run.body);
    release_pipe(&after_end);
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn the_twenty_first_message_for_one_turn_is_input_limit() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(true));
    wait_for_input_open(&held);
    for n in 0..20 {
        let reply = send_input(&held.f, &held.run_id, "write", "m");
        assert_eq!(reply.body, format!("{{\"queued\":{n}}}"));
    }
    assert_code(
        &send_input(&held.f, &held.run_id, "write", "m"),
        409,
        "input_limit",
    );
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn the_body_is_checked_before_the_run_and_a_command_like_text_is_input_command() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(true));
    wait_for_input_open(&held);
    let unknown = "20261024-0412-zzzzz";
    let at_limit = "a".repeat(16 * 1024);
    let over = "a".repeat(16 * 1024 + 1);
    for id in [held.run_id.as_str(), unknown, "not-a-run"] {
        for body in [
            "{}".to_string(),
            "[]".to_string(),
            "{\"text\":1}".to_string(),
            "{\"text\":\"a\",\"more\":1}".to_string(),
            input_body(&over),
            input_body(&"é".repeat(8 * 1024 + 1)),
            input_body("a\u{0}b"),
            input_body(""),
            input_body("  \n\t"),
            input_body("\u{200b}\u{feff}"),
        ] {
            let reply = call(&held.f, "POST", &input_path(id, "write"), Some(&body));
            assert_code(&reply, 400, "bad_request");
        }
        for text in [
            "/compact",
            "  @prompt",
            "\u{feff}/x",
            "see @ONE.txt",
            "(@x)",
        ] {
            let reply = send_input(&held.f, id, "write", text);
            assert_code(&reply, 400, "input_command");
            assert_eq!(
                reply.json().get("error").and_then(Json::as_str),
                Some("A typed message may not start with `/` or hold an `@` that does not follow a letter or digit.")
            );
        }
    }
    // A body that is right is looked at no further than its run.
    for id in [unknown, "not-a-run"] {
        let reply = send_input(&held.f, id, "write", "x");
        assert_code(&reply, 404, "not_found");
        assert_eq!(
            reply.json().get("error").and_then(Json::as_str),
            Some("There is no run with this id.")
        );
    }
    let reply = send_input(&held.f, &held.run_id, "nothing", "x");
    assert_code(&reply, 404, "not_found");
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The run has no stage with this name.")
    );
    // A text of exactly 16 KiB, a mid-text slash and an `@` after a letter are messages.
    assert_eq!(
        send_input(&held.f, &held.run_id, "write", &at_limit).body,
        "{\"queued\":0}"
    );
    assert_eq!(
        send_input(&held.f, &held.run_id, "write", "a /b c@d").body,
        "{\"queued\":1}"
    );
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn an_earlier_run_never_shows_input_open_for_the_stage_of_the_run_that_runs_now() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(true));
    wait_for_input_open(&held);
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
    let next = call(&held.f, "POST", "/api/run", Some(run_body()));
    assert_eq!(next.status, 202, "{}", next.body);
    let next_id = next
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(10);
    while !call(&held.f, "GET", &format!("/api/runs/{next_id}"), None)
        .body
        .contains("input_open")
    {
        assert!(Instant::now() < until, "input never opened");
        std::thread::sleep(Duration::from_millis(10));
    }
    let earlier = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    assert_eq!(earlier.status, 200, "{}", earlier.body);
    assert!(!earlier.body.contains("input_open"), "{}", earlier.body);
    held.release();
    wait_for_status(&held.f, &next_id, "passed");
}

#[test]
fn a_run_that_ended_is_not_running_and_one_another_program_runs_is_not_this_server() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let passed = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let reply = send_input(&f, &passed, "write", "x");
    assert_code(&reply, 409, "not_running");
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The stage is not running, so it takes no message.")
    );
    let (foreign, _owner) = foreign_run(&f);
    let reply = send_input(&f, &foreign, "write", "x");
    assert_code(&reply, 403, "not_this_server");
    let run = call(&f, "GET", &format!("/api/runs/{foreign}"), None);
    assert!(!run.body.contains("input_open"), "{}", run.body);
}

#[test]
fn a_stage_on_the_fake_harness_opens_no_input_and_is_not_running() {
    let _serial = one_at_a_time();
    let held = held();
    let reply = send_input(&held.f, &held.run_id, "write", "x");
    assert_code(&reply, 409, "not_running");
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The stage is not running, so it takes no message.")
    );
    let run = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    assert!(!run.body.contains("input_open"), "{}", run.body);
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}

/// Sends `head` with no body bytes and gives the answer, or `None` when the server is still waiting for the body.
fn answer_to_head(port: u16, head: &str) -> Option<Reply> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_millis(1500)))
        .unwrap();
    stream.write_all(head.as_bytes()).unwrap();
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => bytes.extend_from_slice(&chunk[..n]),
            Err(_) if bytes.is_empty() => return None,
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head
        .split(' ')
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    Some(Reply {
        status,
        headers: Vec::new(),
        body: body.to_string(),
    })
}

#[test]
fn every_guard_refuses_an_input_before_its_body_is_read() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(true));
    wait_for_input_open(&held);
    let port = held.f.port;
    let token = held.token();
    let path = input_path(&held.run_id, "write");
    let head = |host: &str, origin: Option<&str>, auth: bool, kind: &str, length: usize| {
        let mut head = format!("POST {path} HTTP/1.1\r\nHost: {host}\r\n");
        if let Some(origin) = origin {
            head.push_str(&format!("Origin: {origin}\r\n"));
        }
        if auth {
            head.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
        head.push_str(&format!(
            "Content-Type: {kind}\r\nContent-Length: {length}\r\n\r\n"
        ));
        head
    };
    let own_host = format!("127.0.0.1:{port}");
    let own_origin = format!("http://127.0.0.1:{port}");
    let json_type = "application/json";
    // A head that passes every guard waits for its body, so an answer to the others came before any body was read.
    assert!(
        answer_to_head(
            port,
            &head(&own_host, Some(&own_origin), true, json_type, 20)
        )
        .is_none(),
        "the server answered a good head before its body"
    );
    let rebound = format!("evil.example:{port}");
    let cases = [
        (
            head(&rebound, Some(&own_origin), true, json_type, 20),
            403,
            "forbidden_host",
        ),
        (
            head(&own_host, None, true, json_type, 20),
            403,
            "forbidden_origin",
        ),
        (
            head(&own_host, Some("http://evil.example"), true, json_type, 20),
            403,
            "forbidden_origin",
        ),
        (
            head(&own_host, Some(&own_origin), false, json_type, 20),
            401,
            "unauthorized",
        ),
        (
            head(&own_host, Some(&own_origin), true, "text/plain", 20),
            400,
            "bad_request",
        ),
        (
            head(&own_host, Some(&own_origin), true, json_type, 1_048_577),
            413,
            "too_large",
        ),
    ];
    for (head, status, code) in cases {
        let reply = answer_to_head(port, &head)
            .unwrap_or_else(|| panic!("no answer before the body: {head}"));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (status, code),
            "{head}"
        );
    }
    let get = call(&held.f, "GET", &path, None);
    assert_eq!(get.status, 405);
    assert_eq!(get.header("allow"), Some("POST"));
    // Nothing reached the stage.
    assert_eq!(
        send_input(&held.f, &held.run_id, "write", "x").body,
        "{\"queued\":0}"
    );
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}

// ---------------------------------------------------------------------------------------------------------------
// A session with no workflow open (`flow view` with no name)

/// The body of a save (`with_hash`) or a check, with the name of the workflow when there is one.
fn named_body(name: Option<&str>, with_hash: bool) -> String {
    let mut body = Json::object();
    if let Some(name) = name {
        body.insert("name", Json::str(name));
    }
    body.insert("text", Json::str(HELLO));
    if with_hash {
        body.insert("base_hash", Json::Null);
    }
    body.compact()
}

#[test]
fn a_session_with_nothing_open_has_no_root_field_and_keeps_the_project_root() {
    let _serial = one_at_a_time();
    let mut f = build_fixture_placed(
        None,
        None,
        None,
        Placement::NothingOpen,
        leaked(Library::none()),
    );
    let json = session_of(&mut f);
    assert!(json.get("root").is_none(), "{json:?}");
    assert!(json.get("project_root").is_some(), "{json:?}");
    assert!(json.get("token").is_some(), "{json:?}");
}

#[test]
fn with_nothing_open_the_four_operations_on_the_root_are_409_no_workflow_open() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let before = listing(&project_workflows(&f));
    let calls = [
        ("GET", "/api/workflow", None),
        ("PUT", "/api/workflow", Some(save_body(HELLO, None))),
        ("POST", "/api/validate", Some(named_body(None, false))),
        ("POST", "/api/run", Some(run_body().to_string())),
    ];
    for (method, path, body) in calls {
        let reply = call(&f, method, path, body.as_deref());
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "no_workflow_open"),
            "{method} {path}: {}",
            reply.body
        );
        assert!(
            !message_of(&reply, "fix").is_empty(),
            "{method} {path} has a fix"
        );
    }
    // A name does not make a root of a workflow that is not open, even one that is in the folder.
    let mut run = Json::object();
    run.insert("name", Json::str("hello"));
    let mut params = Json::object();
    params.insert("goal", Json::str("Say hello"));
    run.insert("params", params);
    for (method, path, body) in [
        ("PUT", "/api/workflow", named_body(Some("hello"), true)),
        ("POST", "/api/validate", named_body(Some("hello"), false)),
        ("POST", "/api/run", run.compact()),
    ] {
        let reply = call(&f, method, path, Some(&body));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "no_workflow_open"),
            "{method} {path} named: {}",
            reply.body
        );
    }
    assert_eq!(
        listing(&project_workflows(&f)),
        before,
        "nothing was written"
    );
}

/// With nothing open there is nothing to trust: `no_workflow_open` is answered before the trust refusals, the person at
/// the terminal is not asked, and nothing is recorded as trusted, whatever the answer would have been.
#[test]
fn with_nothing_open_a_run_is_no_workflow_open_before_any_trust_check_and_nothing_is_asked() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let asked = Arc::new(AtomicUsize::new(0));
    let counted = asked.clone();
    play(
        &f,
        Arc::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            TrustAnswer::Yes
        }),
    );
    for body in [run_body().to_string(), {
        let mut named = Json::object();
        named.insert("name", Json::str("hello"));
        let mut params = Json::object();
        params.insert("goal", Json::str("Say hello"));
        named.insert("params", params);
        named.compact()
    }] {
        let reply = call(&f, "POST", "/api/run", Some(&body));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "no_workflow_open"),
            "{}",
            reply.body
        );
    }
    assert_eq!(asked.load(Ordering::SeqCst), 0, "nothing was asked");
    assert_eq!(
        f.entry.entered.load(Ordering::SeqCst),
        0,
        "no start was tried"
    );
    assert!(!f.project.path().join(".konductor/runs").exists());
}

/// A Run on a workflow opened from the page after a start with no name asks about that workflow: the question carries
/// its name and its bytes, and the run keeps those bytes.
#[test]
fn a_run_on_a_workflow_opened_after_nothing_was_open_asks_about_that_workflow_with_its_name_and_bytes(
) {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    // `other`, not the default `hello`, so a stale or default name cannot pass.
    let other = text_named("other");
    fs::write(project_workflows(&f).join("other.yml"), &other).unwrap();
    let opened = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    let shown = Arc::new(Mutex::new((String::new(), String::new())));
    let (into, record) = (
        shown.clone(),
        trusting(f.home.path().to_path_buf(), f.entry.repo_key()),
    );
    play(
        &f,
        Arc::new(move |request| {
            *into.lock().unwrap() = (
                request.name.to_string(),
                sha256_hex(request.found.text.as_bytes()),
            );
            record(request)
        }),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let (name, hash) = shown.lock().unwrap().clone();
    assert_eq!(name, "other");
    assert_eq!(hash, sha256_hex(other.as_bytes()));
    let seen = f.entry.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].workflow_hash(), Some(hash.as_str()));
    assert_eq!(seen[0].workflow_text(), Some(other.as_str()));
}

/// The same move as `the_root_moving_during_the_question_starts_nothing`, by an `open` and on a session that began
/// with nothing open: the answer was for `hello`, so nothing starts and nothing is recorded for `other`.
#[test]
fn opening_another_workflow_during_the_question_starts_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    fs::write(project_workflows(&f).join("other.yml"), text_named("other")).unwrap();
    let opened = call(&f, "POST", OPEN, Some(&open_body("hello")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    let (open, release) = open_question(&f, TrustAnswer::Yes);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    let moved = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(moved.status, 200, "{}", moved.body);
    release.send(()).unwrap();
    let reply = run.join().unwrap();
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (403, "read_only_workflow"),
        "{}",
        reply.body
    );
    assert!(f.entry.seen.lock().unwrap().is_empty());
    assert!(!f.project.path().join(".konductor/runs").exists());
}

#[test]
fn with_nothing_open_a_body_or_a_name_that_is_malformed_is_still_a_400_or_422_first() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let bad_name = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&named_body(Some("Not A Name"), true)),
    );
    assert_eq!(
        (bad_name.status, bad_name.code().as_str()),
        (400, "bad_name")
    );
    let bad_body = call(&f, "PUT", "/api/workflow", Some("[]"));
    assert_eq!(
        (bad_body.status, bad_body.code().as_str()),
        (400, "bad_request")
    );
    let no_goal = call(&f, "POST", "/api/run", Some("{\"params\":{}}"));
    assert_eq!(
        (no_goal.status, no_goal.code().as_str()),
        (422, "bad_params")
    );
}

#[test]
fn with_nothing_open_listruns_is_an_empty_list_and_not_a_refusal() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let reply = call(&f, "GET", "/api/runs", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.body, "{\"runs\":[]}");
}

#[test]
fn an_open_or_a_create_with_nothing_open_sets_the_root_and_the_four_operations_work() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let opened = call(&f, "POST", OPEN, Some(&open_body("hello")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(root_of(&f), "hello");
    let hash = hash_of(&f);
    let changed = format!("{HELLO}# saved with nothing open at the start\n");
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&changed, Some(&hash))),
    );
    assert_eq!(saved.status, 200, "{}", saved.body);
    // The save went to the file that was opened.
    assert_eq!(
        fs::read_to_string(project_workflows(&f).join("hello.yml")).unwrap(),
        changed
    );
    let other = signed_in_placed(Placement::NothingOpen);
    let created = call(
        &other,
        "POST",
        CREATE,
        Some(&create_body("fresh", &text_named("fresh"))),
    );
    assert_eq!(created.status, 200, "{}", created.body);
    assert_eq!(root_of(&other), "fresh");
    assert_eq!(
        fs::read_to_string(project_workflows(&other).join("fresh.yml")).unwrap(),
        text_named("fresh")
    );
}

#[test]
fn a_copy_from_the_library_with_nothing_open_sets_the_root_and_the_old_name_is_then_read_only() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::NothingOpen, small_library());
    let copied = call(
        &f,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!(copied.status, 200, "{}", copied.body);
    assert_eq!(root_of(&f), "mine");
    assert_eq!(
        fs::read_to_string(project_workflows(&f).join("mine.yml")).unwrap(),
        shipped_text()
    );
    // The root moved from nothing to `mine`, so a page that still names another workflow is refused as a stale page.
    let stale = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&named_body(Some("hello"), true)),
    );
    assert_eq!(
        (stale.status, stale.code().as_str()),
        (403, "read_only_workflow"),
        "{}",
        stale.body
    );
    // After a second move (an open) the name of the copy is no longer the root, so it is stale too. This checks the
    // names the root answers to; the generation counter itself is pinned in the unit tests of `new_file.rs`.
    let opened = call(&f, "POST", OPEN, Some(&open_body("hello")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    let stale = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&named_body(Some("mine"), true)),
    );
    assert_eq!(
        (stale.status, stale.code().as_str()),
        (403, "read_only_workflow"),
        "{}",
        stale.body
    );
}

/// The body of a check, which has a text and no `base_hash`.
fn check_body(text: &str) -> String {
    let mut body = Json::object();
    body.insert("text", Json::str(text));
    body.compact()
}

#[test]
fn with_nothing_open_the_409_comes_before_the_hash_the_text_and_the_name_checks() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let too_large = "a".repeat(262_145);
    let mut bad_hash = Json::object();
    bad_hash.insert("text", Json::str(HELLO));
    bad_hash.insert("base_hash", Json::str("zz"));
    let mut other = Json::object();
    other.insert("name", Json::str("other"));
    other.insert("text", Json::str(HELLO));
    other.insert("base_hash", Json::Null);
    let calls = [
        ("a bad base_hash", "PUT", bad_hash.compact()),
        ("a text over the limit", "PUT", save_body(&too_large, None)),
        ("a text with errors", "PUT", save_body("a: [", None)),
        ("another name", "PUT", other.compact()),
        ("a text over the limit", "POST", check_body(&too_large)),
        ("a text with errors", "POST", check_body("a: [")),
    ];
    for (what, method, body) in calls {
        let path = if method == "PUT" {
            "/api/workflow"
        } else {
            "/api/validate"
        };
        let reply = call(&f, method, path, Some(&body));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "no_workflow_open"),
            "{method} {path} with {what}: {}",
            reply.body
        );
    }
    let other_read = call(&f, "GET", "/api/workflow?name=other", None);
    assert_eq!(
        (other_read.status, other_read.code().as_str()),
        (409, "no_workflow_open"),
        "a read of another name is not a 404: {}",
        other_read.body
    );
    // A `name` that is malformed, or given twice, is the 400 of the name format, before the 409.
    for query in ["?name=Not%20A%20Name", "?name=hello&name=hello"] {
        let reply = call(&f, "GET", &format!("/api/workflow{query}"), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_name"),
            "{query}: {}",
            reply.body
        );
    }
}

#[test]
fn with_nothing_open_the_library_the_runs_and_the_workflows_of_the_project_answer_as_before() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::NothingOpen, small_library());
    let library = call(&f, "GET", "/api/library", None);
    assert_eq!(library.status, 200, "{}", library.body);
    let entry = call(&f, "GET", &entry_path("ready"), None);
    assert_eq!(entry.status, 200, "{}", entry.body);
    let workflows = call(&f, "GET", "/api/workflows", None);
    assert_eq!(workflows.status, 200, "{}", workflows.body);
    assert!(workflows.body.contains("\"hello\""), "{}", workflows.body);
    // A run that does not exist is 404 whether or not a workflow is open.
    let stop = call(&f, "POST", "/api/runs/20261024-0412-a7b3c/stop", Some("{}"));
    assert_eq!(
        (stop.status, stop.code().as_str()),
        (404, "not_found"),
        "{}",
        stop.body
    );
    let run = call(&f, "GET", "/api/runs/20261024-0412-a7b3c", None);
    assert_eq!(
        (run.status, run.code().as_str()),
        (404, "not_found"),
        "{}",
        run.body
    );
    let run_workflow = call(&f, "GET", "/api/runs/20261024-0412-a7b3c/workflow", None);
    assert_eq!(
        (run_workflow.status, run_workflow.code().as_str()),
        (404, "not_found"),
        "{}",
        run_workflow.body
    );
}

/// A carried output that changes while the resume waits for `starts` is seen: the plan is made again once the other start
/// has let go.
#[test]
fn resumerun_plans_again_once_no_other_start_runs_and_sees_an_output_changed_in_the_wait() {
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    release.send(()).unwrap();
    let old = halted_at_review(&f, HELLO_WRITES);
    passed_write_with_output(&f, &old, "v1");
    fs::write(f.project.path().join("OUT.md"), "v1").unwrap();
    f.entry.harness_missing.store(true, Ordering::SeqCst);
    let entered = f.entry.entered.load(Ordering::SeqCst);
    std::thread::scope(|scope| {
        // This start holds `starts` inside the entry until the gate opens, and is then refused.
        let holder = scope.spawn(|| call(&f, "POST", "/api/run", Some(run_body())));
        wait_until("the other start to be in the entry", || {
            f.entry.entered.load(Ordering::SeqCst) == entered + 1
        });
        let resumed = scope.spawn(|| resume(&f, &old, "{}"));
        // The resume has made its first plan by now and waits for `starts`.
        std::thread::sleep(Duration::from_millis(500));
        fs::write(f.project.path().join("OUT.md"), "v2").unwrap();
        release.send(()).unwrap();
        assert_eq!(holder.join().unwrap().code(), "harness_unavailable");
        // A resume that reached the entry would need the gate again.
        let _ = release.send(());
        assert_eq!(
            refused_for(&resumed.join().unwrap()),
            (
                409,
                "cannot_resume".to_string(),
                "outputs_changed".to_string()
            )
        );
    });
}

/// A run whose stages are not the workflow's and whose params are gone is refused for the workflow, which the contract
/// checks first.
#[test]
fn resumerun_refuses_a_changed_stage_list_before_it_reads_the_params() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let mut run = run_state(f.project.path(), &old);
    run.stages[1].name = "check".to_string();
    fs::write(state_path(&f, &old, "state.json"), run.to_text()).unwrap();
    fs::remove_file(state_path(&f, &old, "params.json")).unwrap();
    assert_eq!(
        refused_for(&resume(&f, &old, "{}")),
        (
            409,
            "cannot_resume".to_string(),
            "workflow_changed".to_string()
        )
    );
}

#[test]
fn resumerun_gives_the_carried_stage_its_events_first_and_then_runs_the_rest() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    // A carried stage starts no session, so a `write` that ran again would block on this reply.
    f.entry
        .replies
        .lock()
        .unwrap()
        .insert("write".to_string(), "no result".to_string());
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let kinds: Vec<String> = follow(f.port, f.token.as_deref().unwrap(), &new_id)
        .iter()
        .map(kind_of)
        .filter(|kind| !kind.starts_with("console"))
        .collect();
    assert_eq!(
        kinds,
        [
            "write running",
            "write passed",
            "review running",
            "review passed",
            "run_finished passed"
        ]
    );
}

#[test]
fn resumerun_is_refused_as_a_start_is_while_another_run_holds_the_workspace_or_the_harness_is_missing(
) {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    f.entry.harness_missing.store(true, Ordering::SeqCst);
    let reply = resume(&f, &old, "{}");
    assert_eq!(
        (reply.status, reply.code()),
        (409, "harness_unavailable".to_string()),
        "{}",
        reply.body
    );
    let other = OtherOwner::start(f.project.path(), "20261024-0412-a7b3c");
    let reply = resume(&f, &old, "{}");
    assert_eq!(
        (reply.status, reply.code()),
        (409, "already_running".to_string()),
        "{}",
        reply.body
    );
    drop(other);
    assert_eq!(f.entry.seen.lock().unwrap().len(), 1, "no run was started");
}

/// A run that still reads `running` but whose owner is gone is ended by the resume's read, as by any read, and then
/// resumed.
#[test]
fn resumerun_ends_a_running_run_whose_owner_is_gone_and_resumes_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let mut run = run_state(f.project.path(), &old);
    run.status = RunStatus::Running;
    run.finished_at = None;
    run.exit_code = None;
    run.stages[1].status = StageStatus::Running;
    run.owner = Owner {
        pid: 4_000_000,
        started: "2026-01-01T00:00:00Z".to_string(),
    };
    fs::write(state_path(&f, &old, "state.json"), run.to_text()).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let ended = run_state(f.project.path(), &old);
    assert_eq!(ended.status, RunStatus::Halted);
    assert_eq!(
        ended.stages[1].status,
        StageStatus::Blocked(workflow_core::Reason::SessionFailed)
    );
}

/// A run that holds the workspace while the resume plans again can still write a carried output and end before the
/// entry looks at the lock. The resume must not start on the old plan.
#[test]
fn resumerun_is_refused_while_another_run_holds_the_workspace_as_it_plans_again() {
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    release.send(()).unwrap();
    let old = halted_at_review(&f, HELLO_WRITES);
    passed_write_with_output(&f, &old, "v1");
    fs::write(f.project.path().join("OUT.md"), "v1").unwrap();
    let mut other = Some(OtherOwner::start(f.project.path(), "20261024-0412-a7b3c"));
    let entered = f.entry.entered.load(Ordering::SeqCst);
    let reply = std::thread::scope(|scope| {
        let resumed = scope.spawn(|| resume(&f, &old, "{}"));
        wait_until("the resume to answer or reach the entry", || {
            resumed.is_finished() || f.entry.entered.load(Ordering::SeqCst) > entered
        });
        if !resumed.is_finished() {
            // The other run writes the carried output as its last act and lets go of the workspace.
            fs::write(f.project.path().join("OUT.md"), "v2").unwrap();
            drop(other.take());
            release.send(()).unwrap();
        }
        resumed.join().unwrap()
    });
    drop(other);
    assert_ne!(reply.status, 202, "{}", reply.body);
    assert_eq!(reply.code(), "already_running", "{}", reply.body);
}

/// A resume asks the trust question as a start does, and each answer maps as it does for a start.
#[test]
fn resumerun_asks_the_trust_question_as_a_start_does() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    fs::remove_file(f.home.path().join(".konductor/trust.json")).unwrap();
    play(&f, Arc::new(|_| TrustAnswer::No));
    assert_eq!(resume(&f, &old, "{}").code(), "trust_declined");
    play(&f, Arc::new(|_| TrustAnswer::Busy));
    assert_eq!(resume(&f, &old, "{}").code(), "trust_pending");
    let asked = Arc::new(Mutex::new(Vec::new()));
    let seen = asked.clone();
    let trust = trusting(f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            seen.lock().unwrap().push(request.name.to_string());
            trust(request)
        }),
    );
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    assert_eq!(*asked.lock().unwrap(), ["hello"]);
}

/// A carried output that changes while the trust question is open is seen when the start is tried again after the Yes,
/// and no run starts.
#[test]
fn resumerun_refuses_a_carried_output_that_changed_while_the_trust_question_was_open() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO_WRITES);
    passed_write_with_output(&f, &old, "v1");
    fs::write(f.project.path().join("OUT.md"), "v1").unwrap();
    fs::remove_file(f.home.path().join(".konductor/trust.json")).unwrap();
    let started = f.entry.seen.lock().unwrap().len();
    let out = f.project.path().join("OUT.md");
    let trust = trusting(f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            fs::write(&out, "v2").unwrap();
            trust(request)
        }),
    );
    assert_eq!(
        refused_for(&resume(&f, &old, "{}")),
        (
            409,
            "cannot_resume".to_string(),
            "outputs_changed".to_string()
        )
    );
    assert_eq!(
        f.entry.seen.lock().unwrap().len(),
        started,
        "no run was started"
    );
}

/// A Library run of `stem` from `library` whose `review` stage gives no result, so it halts there.
fn halted_library_run(f: &Fixture, stem: &str) -> String {
    f.entry
        .replies
        .lock()
        .unwrap()
        .insert("review".to_string(), "no result here".to_string());
    let started = call(
        f,
        "POST",
        "/api/run",
        Some(&library_run_body(&format!("library/{stem}"))),
    );
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(f, &run_id, "halted");
    f.entry.replies.lock().unwrap().clear();
    // `flow view` records where a run started from; the test entry does not.
    let state = state_path(f, &run_id, "state.json");
    let mut run = run_state(f.project.path(), &run_id);
    run.scope = Some("shipped".to_string());
    fs::write(&state, run.to_text()).unwrap();
    run_id
}

/// A resumed Library run with a `run` check needs trust under `library/<name>`: the refusal's fix and the question both
/// name it.
#[test]
fn resumerun_of_a_library_run_with_a_run_check_asks_trust_under_its_library_name() {
    let _serial = one_at_a_time();
    let text = text_with_run_check();
    let library = Library::from_rows(vec![row("checked", Some(text.clone()))]).unwrap();
    let f = signed_in_library(Placement::Project, library);
    let hash = workflow_core::check_text("checked", &text, &FileSource::empty())
        .trust_inputs
        .hash(&[]);
    let mut trusts = FileTrustStore::new(Some(f.home.path()));
    trusts
        .record(&f.entry.repo_key(), "library/checked", &hash)
        .unwrap();
    let old = halted_library_run(&f, "checked");
    fs::remove_file(f.home.path().join(".konductor/trust.json")).unwrap();
    let refused = resume(&f, &old, "{}");
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "trust_required"),
        "{}",
        refused.body
    );
    assert_eq!(
        refused.json().get("fix").and_then(Json::as_str),
        Some("Run `konductor flow trust library/checked` in a terminal, then try again.")
    );
    let asked = Arc::new(Mutex::new(Vec::new()));
    let seen = asked.clone();
    let (home, key) = (f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            let reference = request.found.reference(request.name);
            let hash = request.checked.trust_inputs.hash(&[]);
            FileTrustStore::new(Some(&home))
                .record(&key, &reference, &hash)
                .unwrap();
            seen.lock().unwrap().push(reference);
            TrustAnswer::Yes
        }),
    );
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    assert_eq!(*asked.lock().unwrap(), ["library/checked"]);
}

/// A resumed Library run with no `run` check needs no trust, as its start does.
#[test]
fn resumerun_of_a_library_run_without_a_run_check_needs_no_trust() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let old = halted_library_run(&f, "ready");
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &new_id, "passed");
    assert_eq!(run.get("workflow").and_then(Json::as_str), Some("ready"));
    assert_eq!(
        run.get("resumed_from").and_then(Json::as_str),
        Some(old.as_str())
    );
}

fn library_run_body(name: &str) -> String {
    format!("{{\"name\":\"{name}\",\"params\":{{\"goal\":\"Say hello\"}}}}")
}

/// A ready text with a `run` check, which needs trust wherever it is found.
fn text_with_run_check() -> String {
    shipped_text().replace(
        "  outcome: Say hello\n",
        "  outcome: Say hello\n  accept:\n    - id: ok\n      run: [\"true\"]\n",
    )
}

#[test]
fn startrun_runs_a_ready_library_entry_as_it_ships_and_leaves_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let started = call(
        &f,
        "POST",
        "/api/run",
        Some(&library_run_body("library/ready")),
    );
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &run_id, "passed");
    assert_eq!(run.get("workflow").and_then(Json::as_str), Some("ready"));
    let kept = call(&f, "GET", &format!("/api/runs/{run_id}/workflow"), None).json();
    assert_eq!(
        kept.get("text").and_then(Json::as_str),
        Some(shipped_text().as_str())
    );
    assert_eq!(kept.get("changed"), Some(&Json::Bool(false)));
    // The run needed no trust, wrote no workflow file and left the root where it was.
    assert_eq!(root_of(&f), "hello");
    assert_eq!(listing(&project_workflows(&f)), ["hello.yml"]);
}

#[test]
fn startrun_refuses_a_library_name_that_is_not_a_ready_entry_and_starts_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    for (name, status, code) in [
        ("library/apple", 422, "not_available"),
        ("library/zlater", 422, "not_available"),
        ("library/absent", 404, "not_found"),
        ("library/", 400, "bad_name"),
        ("library/Ready", 400, "bad_name"),
        ("library/a/b", 400, "bad_name"),
        ("library%2Fready", 400, "bad_name"),
        ("other", 403, "read_only_workflow"),
        ("ready", 403, "read_only_workflow"),
    ] {
        let reply = call(&f, "POST", "/api/run", Some(&library_run_body(name)));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (status, code),
            "{name}"
        );
    }
    assert_eq!(f.entry.entered.load(Ordering::SeqCst), 0);
}

#[test]
fn a_library_run_with_a_run_check_needs_trust_under_its_library_name() {
    let _serial = one_at_a_time();
    let text = text_with_run_check();
    let library = Library::from_rows(vec![row("checked", Some(text.clone()))]).unwrap();
    assert_eq!(library.get("checked").unwrap().status, Status::Ready);
    let f = signed_in_library(Placement::Project, library);
    let refused = call(
        &f,
        "POST",
        "/api/run",
        Some(&library_run_body("library/checked")),
    );
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "trust_required"),
        "{}",
        refused.body
    );
    assert_eq!(
        refused.json().get("fix").and_then(Json::as_str),
        Some("Run `konductor flow trust library/checked` in a terminal, then try again.")
    );
    // A record under the bare name is another workflow's, so it does not count.
    let hash = workflow_core::check_text("checked", &text, &FileSource::empty())
        .trust_inputs
        .hash(&[]);
    let mut trusts = FileTrustStore::new(Some(f.home.path()));
    trusts
        .record(&f.entry.repo_key(), "checked", &hash)
        .unwrap();
    let again = call(
        &f,
        "POST",
        "/api/run",
        Some(&library_run_body("library/checked")),
    );
    assert_eq!(again.code(), "trust_required");
    trusts
        .record(&f.entry.repo_key(), "library/checked", &hash)
        .unwrap();
    let started = call(
        &f,
        "POST",
        "/api/run",
        Some(&library_run_body("library/checked")),
    );
    assert_eq!(started.status, 202, "{}", started.body);
}

/// With nothing open a Library run is refused too: the format of the name first, then `no_workflow_open`, before the
/// entry is looked up.
#[test]
fn with_nothing_open_a_library_run_is_no_workflow_open_after_the_name_format() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::NothingOpen, small_library());
    for (name, status, code) in [
        ("library/ready", 409, "no_workflow_open"),
        ("library/absent", 409, "no_workflow_open"),
        ("library/apple", 409, "no_workflow_open"),
        ("library/Ready", 400, "bad_name"),
    ] {
        let reply = call(&f, "POST", "/api/run", Some(&library_run_body(name)));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (status, code),
            "{name}"
        );
    }
    assert_eq!(f.entry.entered.load(Ordering::SeqCst), 0);
}
