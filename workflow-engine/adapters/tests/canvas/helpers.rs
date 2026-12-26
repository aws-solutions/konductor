// SPDX-License-Identifier: Apache-2.0
//! The fixture, the harnesses, the HTTP calls and the other helpers that several modules share.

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

use workflow_adapters::canvas::{
    CanvasConfig, CanvasServer, OpenRoot, QuestionSlot, RunEntry, StartRefusal, StartRequest,
    StartedRun, TrustAnswer, TrustState, MAX_WAITS_IN_ALL, MAX_WAITS_PER_RUN,
};
use workflow_adapters::fake_harness::Entry;
use workflow_adapters::process::current_owner;
use workflow_adapters::run_lock::Peek;
use workflow_adapters::stop::StopMarker;
use workflow_adapters::{
    check_ports, FakeHarness, FileRunLock, FileRunStore, FileSource, FileTrustStore, Library, Row,
    Scope, Script, SimulatedClock, SystemClock, SystemLauncher,
};
use workflow_core::checks::Project;
use workflow_core::input::{LinePipe, PipeClosed, StageInputs, TurnEnd, UserLines};
use workflow_core::json::{self, Json};
use workflow_core::model::{Check, CheckKind};
use workflow_core::ports::ProjectFiles;
use workflow_core::ports::{
    Harness, Launch, LaunchEnd, LockRecord, Owner, ProcessGroup, ProcessLauncher, RunLock, Session,
    SessionEnd, SessionOutcome, TrustStore,
};
use workflow_core::runner::{execute_with_answers, start};
use workflow_core::trust::{decide, Verdict};

use crate::common::{NoFiles, TempDir};

/// How often a run of this suite looks for its stop marker.
const STOP_POLL_FOR_TESTS: Duration = Duration::from_millis(10);
pub(crate) const CODE: &str = "test-launch-code";
const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";
pub(crate) const HELLO: &str = "format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Say hello\nstages:\n  - name: write\n    agent: k-developer\n  - name: review\n    agent: k-quality-assurance\n";

/// A test's own library table, leaked so that it lives as long as a session may hold it. The server takes a reference
/// that lasts for the rest of the process, as the built-in table does.
pub(crate) fn leaked(table: Library) -> &'static Library {
    Box::leak(Box::new(table))
}

pub(crate) fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL.lock().unwrap_or_else(|p| p.into_inner())
}

/// The entry of a test: the same checks in the same order as `flow run`, on the fake harness. The trust record is the
/// real file store under a scratch home. A project with no tool configuration needs trust only for its workflow.
/// What a live run does: a session of `write` that waits for the gate (if there is one), and a session of every other
/// stage that sleeps in its own process group.
#[derive(Clone)]
pub(crate) struct Live {
    pub(crate) gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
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
pub(crate) struct Typed {
    /// Whether the stage takes input, or is opened as one that takes none.
    pub(crate) accepting: bool,
    /// Each line the stage got, the prompt first.
    pub(crate) lines: Arc<Mutex<Vec<String>>>,
    /// A second pipe the stage waits on after it chose to end, so a test can send to a stage that is ending.
    pub(crate) after_end: Option<PathBuf>,
}

struct Lines(Arc<Mutex<Vec<String>>>);

impl LinePipe for Lines {
    fn write_line(&mut self, line: &str) -> Result<(), PipeClosed> {
        self.0.lock().unwrap().push(line.to_string());
        Ok(())
    }
}

struct TypedHarness {
    pub(crate) typed: Typed,
    pub(crate) inputs: StageInputs,
    pub(crate) hold: Option<PathBuf>,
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
pub(crate) type Asker = Arc<dyn Fn(&StartRequest) -> TrustAnswer + Send + Sync>;

pub(crate) struct TestEntry {
    pub(crate) project: PathBuf,
    pub(crate) home: PathBuf,
    /// A named pipe that the first stage waits on, so a test can hold a run open. `None` runs at once.
    pub(crate) hold: Option<PathBuf>,
    /// Runs real sessions (a `sleep` in its own process group) instead of the fake harness.
    pub(crate) live: Option<Live>,
    pub(crate) harness_missing: AtomicBool,
    /// A start waits here for a unit before it does anything, so that a request stays at work as long as a test
    /// wants. `None` does not wait.
    pub(crate) start_gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
    /// Told when a start has reached its gate, which is while the server holds its lock for starts.
    pub(crate) start_entered: Mutex<Option<mpsc::Sender<()>>>,
    /// The lines that the first stage prints. `None` is the two lines of the stub.
    pub(crate) console: Mutex<Option<Vec<String>>>,
    /// The final message of a stage, by stage name, where a test wants other than a success that reports no file.
    pub(crate) replies: Mutex<BTreeMap<String, String>>,
    /// The inputs of each run that the server asked this entry to start, as it was handed them.
    pub(crate) seen: Mutex<Vec<workflow_core::runner::Prepared>>,
    /// A shell command that becomes a `run` check on the first stage, so a test can hold a run inside a check. No
    /// workflow file can declare one yet. `None` adds no check.
    pub(crate) check_script: Mutex<Option<String>>,
    /// How many starts have been called, counted before the gate, so a test can wait until its requests are at work.
    pub(crate) entered: AtomicUsize,
    /// Runs the first stage as one that takes typed input instead of on the fake harness. `None` does not.
    pub(crate) typed: Mutex<Option<Typed>>,
    /// What the question at the terminal answers. `None` is no terminal to ask.
    pub(crate) asker: Mutex<Option<Asker>>,
    /// Set while a test plays a question that is open: a start is then refused as the entry of `flow view` refuses it.
    pub(crate) question_open: Arc<AtomicBool>,
    /// Called once, when the server takes the place for a question and before the entry takes it, so that a test can
    /// send a second start at that point. `None` calls nothing.
    pub(crate) on_reservation: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    /// What `trust_state` says `can_ask` is: whether a person could be asked now. A test sets it to play a terminal
    /// that is there or not, in its cooldown or past its cap.
    pub(crate) can_ask: AtomicBool,
    /// Whether the entry implements `trust_state` at all. Off, it is the default method, as an entry that does not know
    /// about trust has it.
    pub(crate) knows_trust: AtomicBool,
}

/// Lets go of the place for a question when it is dropped.
struct ClearOnDrop(Arc<AtomicBool>);

impl Drop for ClearOnDrop {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl TestEntry {
    pub(crate) fn repo_key(&self) -> String {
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

    /// As `start` decides it, for the bytes of the document: the same hash and the same record key.
    fn trust_state(
        &self,
        name: &str,
        checked: &workflow_core::Checked,
        found: &workflow_adapters::Found,
    ) -> TrustState {
        if !self.knows_trust.load(Ordering::SeqCst) || !checked.is_valid() {
            return TrustState::default();
        }
        let hash = checked.trust_inputs.hash(&[]);
        let record = FileTrustStore::new(Some(&self.home))
            .recorded(&self.repo_key(), &found.reference(name));
        let needs_trust = found.scope == Scope::Project
            || checked
                .workflow
                .as_ref()
                .is_some_and(workflow_core::Workflow::has_run_check);
        TrustState {
            trusted: !needs_trust
                || matches!(decide(&hash, record.as_deref(), None), Verdict::Trusted),
            can_ask: self.can_ask.load(Ordering::SeqCst),
        }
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
        let names = prepared
            .workflow
            .stages
            .iter()
            .map(|stage| stage.name.clone())
            .collect();
        let taps = request.events.taps(&run_id, names);
        // A gate waits for the route, as it does in `flow view`.
        let mut answers = request
            .gates
            .for_run(&run_id, None)
            .with_stop(StopMarker::of_run(&self.project, &run_id));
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
            // A gate writes its answers to the files that it declares, so a workflow with a gate has the project folder.
            let mut no_files = NoFiles;
            let mut folder = workflow_adapters::ProjectDir::new(&cwd_for_checks);
            let files: &mut dyn ProjectFiles = if prepared.workflow.has_gate() {
                &mut folder
            } else {
                &mut no_files
            };
            let mut project = Project {
                files,
                checks: Some(check_ports(
                    &mut check_launcher,
                    &unchanged,
                    &cwd_for_checks,
                )),
            };
            let _ = execute_with_answers(
                &mut run,
                &prepared,
                &mut *harness,
                &*clock,
                &mut store,
                &mut project,
                &mut answers,
                &mut |_, _| {},
            );
            lock.release();
        });
        Ok(StartedRun { run_id, handle })
    }
}

pub(crate) struct Fixture {
    pub(crate) project: TempDir,
    pub(crate) home: TempDir,
    pub(crate) _page: TempDir,
    pub(crate) entry: Arc<TestEntry>,
    pub(crate) clock: Arc<TestClock>,
    pub(crate) server: Option<CanvasServer>,
    pub(crate) port: u16,
    pub(crate) token: Option<String>,
}

pub(crate) fn fixture(hold: Option<PathBuf>) -> Fixture {
    fixture_with(hold, None)
}

pub(crate) fn fixture_with(hold: Option<PathBuf>, live: Option<Live>) -> Fixture {
    build_fixture(hold, live, None)
}

/// How often a poll that waits checks its owner, in a test that does not care.
pub(crate) const OWNER_CHECK: Duration = Duration::from_millis(50);

/// Where the session's root is, and whether a new file has a place to go.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Placement {
    /// The root is a file of the project, and new files go to the project.
    Project,
    /// The root is a file of the user's folder, and new files still go to the project.
    UserFile,
    /// The root is a file of the project, and the session has no project folder to write new files in.
    NoProject,
    /// No workflow is open, as for `flow view` with no name. New files go to the project.
    NothingOpen,
}

pub(crate) const NO_PROJECT_FIX: &str =
    "Start flow view in a project, a folder that has a .konductor folder.";

pub(crate) fn build_fixture(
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

pub(crate) fn build_fixture_placed(
    hold: Option<PathBuf>,
    live: Option<Live>,
    start_gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
    placement: Placement,
    library: &'static Library,
) -> Fixture {
    build_fixture_with(hold, live, start_gate, placement, OWNER_CHECK, library)
}

/// A fixture whose polls check their owner every `owner_check`: a test sets it high to see what else wakes a poll.
pub(crate) fn build_fixture_checking(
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
        can_ask: AtomicBool::new(true),
        knows_trust: AtomicBool::new(true),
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
pub(crate) struct TestClock {
    added_ms: std::sync::atomic::AtomicU64,
}

impl TestClock {
    pub(crate) fn advance(&self, ms: u64) {
        self.added_ms.fetch_add(ms, Ordering::SeqCst);
    }
}

impl workflow_core::ports::Clock for TestClock {
    fn now_ms(&self) -> u64 {
        workflow_core::ports::Clock::now_ms(&SystemClock) + self.added_ms.load(Ordering::SeqCst)
    }

    fn pause(&self, ms: u64) {
        self.added_ms.fetch_add(ms, Ordering::SeqCst);
    }
}

pub(crate) fn config_of(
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

pub(crate) struct Reply {
    pub(crate) status: u16,
    pub(crate) headers: Vec<(String, String)>,
    pub(crate) body: String,
}

impl Reply {
    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub(crate) fn json(&self) -> Json {
        json::parse(&self.body).unwrap_or_else(|_| panic!("not JSON: {}", self.body))
    }

    pub(crate) fn code(&self) -> String {
        self.json()
            .get("code")
            .and_then(Json::as_str)
            .unwrap_or("")
            .to_string()
    }
}

/// Sends raw bytes and reads the answer to the end.
pub(crate) fn raw(port: u16, request: &[u8]) -> Reply {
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
pub(crate) fn call_with(
    f: &Fixture,
    method: &str,
    path: &str,
    body: Option<&str>,
    edit: &dyn Fn(&str, String) -> Option<String>,
) -> Reply {
    call_at(f.port, f.token.as_deref(), method, path, body, edit)
}

/// [`call_with`] for a server that is not the fixture's own.
pub(crate) fn call_at(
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

pub(crate) fn call(f: &Fixture, method: &str, path: &str, body: Option<&str>) -> Reply {
    call_with(f, method, path, body, &|_, v| Some(v))
}

pub(crate) fn signed_in() -> Fixture {
    signed_in_with(None)
}

pub(crate) fn signed_in_with(hold: Option<PathBuf>) -> Fixture {
    signed_in_checking(hold, OWNER_CHECK)
}

/// [`signed_in_with`] whose polls check their owner every `owner_check`.
pub(crate) fn signed_in_checking(hold: Option<PathBuf>, owner_check: Duration) -> Fixture {
    let mut f = build_fixture_checking(hold, None, None, owner_check);
    sign_in(&mut f);
    f
}

pub(crate) fn hash_of(f: &Fixture) -> String {
    let reply = call(f, "GET", "/api/workflow", None);
    reply
        .json()
        .get("hash")
        .and_then(Json::as_str)
        .unwrap()
        .to_string()
}

pub(crate) fn save_body(text: &str, base: Option<&str>) -> String {
    let mut body = Json::object();
    body.insert("text", Json::str(text));
    body.insert("base_hash", base.map_or(Json::Null, Json::str));
    body.compact()
}

/// The request of `POST /api/run` with the token of `f`, as one piece of text.
pub(crate) fn run_request(f: &Fixture) -> String {
    let body = run_body();
    format!(
        "POST /api/run HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {length}\r\n\r\n{body}",
        port = f.port,
        token = f.token.as_deref().unwrap(),
        length = body.len()
    )
}

pub(crate) fn run_body() -> &'static str {
    "{\"params\":{\"goal\":\"Say hello\"}}"
}

/// Records trust for the current bytes of `hello.yml`, as `flow trust` would.
pub(crate) fn trust(f: &Fixture) {
    let source = FileSource::under(f.project.path());
    let text = fs::read_to_string(f.project.path().join(".konductor/workflows/hello.yml")).unwrap();
    let checked = workflow_core::check_text("hello", &text, &source, None);
    let hash = checked.trust_inputs.hash(&[]);
    FileTrustStore::new(Some(f.home.path()))
        .record(&f.entry.repo_key(), "hello", &hash)
        .unwrap();
}

pub(crate) fn wait_for_status(f: &Fixture, run_id: &str, want: &str) -> Json {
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

/// Waits for the workspace lock to be free, which is a moment after the state of the run reads its end. A start or a
/// resume sent in that moment is refused `already_running`.
pub(crate) fn wait_for_free_lock(project: &Path) {
    let until = Instant::now() + Duration::from_secs(10);
    while FileRunLock::peek(project).unwrap() != Peek::Free {
        assert!(Instant::now() < until, "the workspace lock stayed held");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A process that holds the workspace lock, as a run of another `konductor` would.
pub(crate) struct OtherOwner(pub(crate) Child);

impl OtherOwner {
    pub(crate) fn start(project: &Path, run_id: &str) -> OtherOwner {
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
    pub(crate) fn start_with_text(project: &Path, text: &str) -> OtherOwner {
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

/// How long a test waits for something that the server does. It is a ceiling for a loaded machine and not a duration
/// that the test depends on: a wait ends as soon as its condition is true.
const CEILING: Duration = Duration::from_secs(30);

/// Polls `condition` until it is true, and fails the test with `what` after [`CEILING`].
pub(crate) fn wait_until(what: &str, mut condition: impl FnMut() -> bool) {
    let until = Instant::now() + CEILING;
    while !condition() {
        assert!(Instant::now() < until, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// A fixture whose run start waits for the test, signed in. `release` lets one waiting start go on.
pub(crate) fn gated_fixture() -> (Fixture, mpsc::Sender<()>) {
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

/// The session of a fresh server, and a fixture that holds its token.
pub(crate) fn session_of(f: &mut Fixture) -> Json {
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

/// A list that needs the token, its own Host and a GET, as every other call does.
pub(crate) fn assert_list_is_guarded(f: &Fixture, path: &str) {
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

pub(crate) fn write_root(f: &Fixture, text: &str) {
    fs::write(
        f.project.path().join(".konductor/workflows/hello.yml"),
        text,
    )
    .unwrap();
}

// ---------------------------------------------------------------------------------------------------------------
// The trust question at the terminal of flow view

/// A person who trusts what the request holds: the record is for the hash of the bytes in the request, which are the
/// bytes that were shown.
pub(crate) fn trusting(home: PathBuf, key: String) -> Asker {
    Arc::new(move |request| {
        let hash = request.checked.trust_inputs.hash(&[]);
        FileTrustStore::new(Some(&home))
            .record(&key, request.name, &hash)
            .unwrap();
        TrustAnswer::Yes
    })
}

pub(crate) fn play(f: &Fixture, asker: Asker) {
    *f.entry.asker.lock().unwrap() = Some(asker);
}

/// A question that is open, played by a test: it tells the test it is open, and answers `answer` when the test lets it.
pub(crate) fn open_question(
    f: &Fixture,
    answer: TrustAnswer,
) -> (mpsc::Receiver<()>, mpsc::Sender<()>) {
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

pub(crate) fn post_run_in_a_thread(f: &Fixture) -> std::thread::JoinHandle<Reply> {
    let (port, request) = (f.port, run_request(f));
    std::thread::spawn(move || raw(port, request.as_bytes()))
}

// ---------------------------------------------------------------------------------------------------------------
// createWorkflow

pub(crate) const CREATE: &str = "/api/workflows";

/// The text of `hello` under another name, which checks clean.
pub(crate) fn text_named(name: &str) -> String {
    HELLO.replace("name: hello", &format!("name: {name}"))
}

pub(crate) fn create_body(name: &str, text: &str) -> String {
    let mut body = Json::object();
    body.insert("name", Json::str(name));
    body.insert("text", Json::str(text));
    body.compact()
}

pub(crate) fn create(f: &Fixture, name: &str, text: &str) -> Reply {
    call(f, "POST", CREATE, Some(&create_body(name, text)))
}

pub(crate) fn signed_in_placed(placement: Placement) -> Fixture {
    let mut f = build_fixture_placed(None, None, None, placement, leaked(Library::none()));
    sign_in(&mut f);
    f
}

pub(crate) fn project_workflows(f: &Fixture) -> PathBuf {
    f.project.path().join(".konductor/workflows")
}

/// The names in a folder, in order.
pub(crate) fn listing(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

pub(crate) fn root_of(f: &Fixture) -> String {
    call(f, "GET", "/api/workflow", None)
        .json()
        .get("name")
        .and_then(Json::as_str)
        .unwrap()
        .to_string()
}

pub(crate) fn message_of(reply: &Reply, key: &str) -> String {
    reply
        .json()
        .get(key)
        .and_then(Json::as_str)
        .unwrap_or("")
        .to_string()
}

// ---------------------------------------------------------------------------------------------------------------
// The workflow library

/// A text with no `name` key that checks clean, as a shipped text is.
pub(crate) fn shipped_text() -> String {
    HELLO.replace("name: hello\n", "")
}

pub(crate) fn row(stem: &str, text: Option<String>) -> Row {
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
pub(crate) fn small_library() -> Library {
    Library::from_rows(vec![
        row("zebra", Some(shipped_text())),
        row("apple", None),
        row("ready", Some(shipped_text())),
        row("zlater", Some(later_text())),
    ])
    .expect("table")
}

pub(crate) fn signed_in_library(placement: Placement, library: Library) -> Fixture {
    let mut f = build_fixture_placed(None, None, None, placement, leaked(library));
    sign_in(&mut f);
    f
}

/// The path of the entry `library/<stem>`, with its slash sent as `%2F`.
pub(crate) fn entry_path(stem: &str) -> String {
    format!("/api/library/library%2F{stem}")
}

pub(crate) fn copy_body(target: &str) -> String {
    format!("{{\"as\":\"{target}\"}}")
}

/// The path of a file of the user folder, which is made if it is not there.
pub(crate) fn user_file(f: &Fixture, name: &str) -> PathBuf {
    let folder = f.home.path().join(".konductor/workflows");
    fs::create_dir_all(&folder).unwrap();
    folder.join(format!("{name}.yml"))
}

pub(crate) fn project_file(f: &Fixture, name: &str) -> PathBuf {
    f.project
        .path()
        .join(format!(".konductor/workflows/{name}.yml"))
}

pub(crate) fn sign_in(f: &mut Fixture) {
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

pub(crate) const NEEDS_TOPIC: &str = "format: konductor/1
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

pub(crate) fn library_run_body(name: &str) -> String {
    format!("{{\"name\":\"{name}\",\"params\":{{\"goal\":\"Say hello\"}}}}")
}

/// A ready text with a `run` check, which needs trust wherever it is found.
pub(crate) fn text_with_run_check() -> String {
    shipped_text().replace(
        "  outcome: Say hello\n",
        "  outcome: Say hello\n  accept:\n    - id: ok\n      run: [\"true\"]\n",
    )
}
