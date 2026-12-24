// SPDX-License-Identifier: Apache-2.0
//! The canvas server: the HTTP adapter that answers the operations of `workflow-canvas/api/openapi.yaml` from the
//! engine, and serves the built page.
//!
//! It adds no port to the core. It binds the loopback address only, whatever the caller asks: a caller may name the port
//! (`CanvasConfig::port`) and never the address. It checks the `Host` and `Origin` of every request, and needs the
//! session token on every call but the one that makes it. A caller that holds
//! the launch code gets the token once, within 60 seconds.
//!
//! What starts a run is not here: the command that starts the server passes a [`RunEntry`], which is the entry that
//! `flow run` uses (trust, the lock, the harness). This module reads the saved file and checks it, calls the entry, and
//! keeps the thread that the run goes on in.
//!
//! The transport is the standard library's `TcpListener`, one thread for each connection and at most 32 open at once.
//! A small reader and writer in [`http`] handle the part of HTTP/1.1 that the contract uses. To use another transport,
//! swap [`http`] and [`server`] and keep the functions of [`api`].

mod answers;
mod api;
mod events;
mod guards;
mod http;
mod library;
mod local;
mod new_file;
mod pages;
mod server;
mod stage_output;

use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use workflow_core::input::StageInputs;
use workflow_core::ports::{Clock, PortError, RunStore};
use workflow_core::run::Run;
use workflow_core::runner::{sweep_session, Prepared};
use workflow_core::Checked;

use crate::file_source::FileSource;
use crate::launcher::SystemLauncher;
use crate::lookup::{Found, Scope};
use crate::run_events::RunEvents;
use crate::run_store::FileRunStore;
use crate::shipped::Library;

/// The grace period that a settle of an abandoned run gives a process between the terminate signal and the kill. It is
/// shorter than the one of a start, because the settle runs while a read holds the lock that every start and every other
/// settle takes.
pub const SETTLE_GRACE_MS: u64 = 2_000;
pub use answers::{CanvasAnswers, GateBox};
pub use api::CAPPED_MESSAGE;
pub use events::{MAX_WAITS_IN_ALL, MAX_WAITS_PER_RUN, OWNER_CHECK, WAIT_TICK};
pub use guards::{new_secret, same_secret, LAUNCH_WINDOW_MS};
pub use http::{
    DRAIN_TIMEOUT, MAX_BODY_BYTES, MAX_HEADERS, MAX_HEAD_BYTES, MAX_REQUEST_LINE, WRITE_CHUNK_BYTES,
};
pub use server::{
    FIRST_BYTE_TIMEOUT, HEAD_TIMEOUT, MAX_CONNECTIONS, REQUEST_TIMEOUT, WRITE_TIMEOUT, YOUNG_GRACE,
};

/// What the server hands the entry to start a run: the saved root or a ready Library entry, checked with no errors, and
/// the run's inputs, checked and rendered. `name` is the workflow's name, without `library/`.
pub struct StartRequest<'a> {
    pub name: &'a str,
    pub checked: &'a Checked,
    pub found: &'a Found,
    pub prepared: &'a Prepared,
    /// The hub of the server. The entry gives it to the store of the run as its sink, and to the harness as its console
    /// taps, so that the events of the run reach the readers of this server.
    pub events: &'a Arc<RunEvents>,
    /// The typed input of the server. The entry gives the harness its handle for the new run
    /// ([`StageInputs::for_run`]), which opens each stage in it, so that `sendStageInput` reaches the stage that runs.
    pub inputs: &'a StageInputs,
    /// The answers of the canvas route to the gates of the run. The entry gives the runner its source of answers for
    /// the new run ([`GateBox::for_run`]), so that `answerStage` reaches the gate that waits.
    pub gates: &'a GateBox,
}

/// A run that started. The run goes on in `handle`'s thread.
pub struct StartedRun {
    pub run_id: String,
    pub handle: JoinHandle<()>,
}

/// Why the entry did not start a run. The server maps each to the contract's error and adds the command to `fix`.
#[derive(Debug)]
pub enum StartRefusal {
    TrustRequired,
    /// A trust question is open at the terminal, so no other run starts until it is answered: a run would write to the
    /// terminal that the person is reading.
    TrustPending,
    /// The workflow cannot be trusted where it is, and no command helps. The text says what to do instead, for the
    /// `fix` of the answer.
    TrustImpossible(String),
    /// Another run holds the workspace lock. `Some` is its run, when its record could be read.
    AlreadyRunning(Option<String>),
    /// A `flow verify` holds the workspace lock. No run is active, so the answer names none.
    Verifying,
    HarnessUnavailable {
        error: String,
        fix: String,
    },
    /// The run state could not be written. The text is for standard error and never for the client.
    Storage(String),
}

/// What `flow run` does to start a run, as the server calls it. The checks are in the order of the contract: trust,
/// an active run, the harness. A run that starts holds the workspace lock until its thread ends.
pub trait RunEntry: Send + Sync {
    fn start(&self, request: &StartRequest) -> Result<StartedRun, StartRefusal>;

    /// Asks a person at the terminal of the server whether to trust the workflow in `request`, after `start` refused
    /// with [`StartRefusal::TrustRequired`]. It runs while no start lock is held and can take up to a question's time
    /// limit. A [`TrustAnswer::Yes`] means the trust record is written, and the server calls `start` once more with
    /// the same request. The default asks nothing.
    fn ask_to_trust(&self, request: &StartRequest) -> TrustAnswer {
        let _ = request;
        TrustAnswer::Unavailable
    }

    /// Takes the one place for a question, for a start that `start` refused with [`StartRefusal::TrustRequired`]. The
    /// server calls it while it still holds the lock for starts, so any other start, which needs that lock, finds the
    /// place taken and is refused with [`StartRefusal::TrustPending`] from then on, also during the checks that come
    /// before the question is shown. `None` means another question has the place. The place is let go when the value
    /// is dropped, however the question ends. The default has no such place.
    fn begin_question(&self) -> Option<QuestionSlot> {
        Some(Box::new(()))
    }

    /// What a Run of `found` would meet at the trust step now, for a document that the server answers: the same
    /// assessment, bytes, hash and record key that `start` uses, and nothing written. `checked` is the check of
    /// `found.text` under `name`. The default knows nothing, so an entry that does not implement it never says that a
    /// workflow is trusted.
    fn trust_state(&self, name: &str, checked: &Checked, found: &Found) -> TrustState {
        let _ = (name, checked, found);
        TrustState::default()
    }
}

/// What a document says about trust: read-only facts about the stored bytes at the time of the answer. The start of a
/// run decides again, so neither is a promise.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TrustState {
    /// The bytes would start without a trust question.
    pub trusted: bool,
    /// A person could be asked about these bytes at the terminal of the server now: there is a terminal, a record can
    /// be kept, no question is open, the pause after an unanswered question about other bytes is over, and the session
    /// is under its cap of refusals. The lock of a run is left out, because it changes in seconds.
    pub can_ask: bool,
}

/// The place for a question at the terminal, held from the refusal for trust to the end of the question.
pub type QuestionSlot = Box<dyn Send>;

/// What asking at the terminal came to. Only `Yes` and `No` are an answer of a person; each other value is a reason
/// that no one answered, and the call that asked is refused as if nothing had been asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustAnswer {
    /// The person trusted the workflow, and the record is written.
    Yes,
    /// The person declined, now or earlier since `flow view` started.
    No,
    /// The time limit ran out with no answer.
    TimedOut,
    /// The server is stopping, the terminal was interrupted, or its input ended.
    Cancelled,
    /// What the question has to show is longer than a terminal question may be.
    TooLong,
    /// A question about other bytes went unanswered a moment ago, so none is asked yet.
    Cooldown,
    /// `flow view` has had its fill of refusals and unanswered questions, so no more are asked until it restarts.
    Capped,
    /// Another call has a question open.
    Busy,
    /// A run or a verify holds the workspace lock, so nothing is asked.
    Locked,
    /// There is no terminal to ask, or no way to record the answer.
    Unavailable,
}

/// A workflow that a session has open: its name, the folder of workflows that holds it, and the scope that folder
/// stands for.
#[derive(Debug, Clone)]
pub struct OpenRoot {
    pub name: String,
    pub source: FileSource,
    pub scope: Scope,
}

/// What a server needs.
pub struct CanvasConfig {
    /// The workflow the session opens, or `None` for a session with nothing open, which a create, a copy or an open
    /// fills. Only the root can be loaded, saved and checked, and a create moves it. A run is of the root or of a ready
    /// Library entry, and needs a workflow open either way.
    pub root: Option<OpenRoot>,
    /// Where a new file goes: the project's workflow folder, whatever folder the root came from, or the sentence that
    /// tells the user how to get one when the session has no project.
    pub new_files: Result<FileSource, String>,
    /// The workflows built into the binary, which the library operations list, open and copy. The table is shared by
    /// every session and lives for the rest of the process, so a session holds a reference and copies nothing.
    pub library: &'static Library,
    /// The folder with `.konductor/`, where the run state is kept.
    pub project_root: PathBuf,
    /// The user's home folder, whose `.konductor/workflows` is the user folder of workflows, if there is a home. The
    /// session shows paths under it with `~`, and a run that started from a user workflow is compared with the file
    /// there.
    pub home: Option<PathBuf>,
    /// The harness that runs use. The session reports it.
    pub harness: String,
    /// The version of Konductor that serves the API, as `X.Y.Z` with an optional `-` suffix. The session reports it.
    pub konductor_version: String,
    /// The folder of the built page.
    pub page_dir: PathBuf,
    /// The port of `127.0.0.1` to listen on. `None` lets the system pick one. The address is never a choice.
    pub port: Option<u16>,
    pub launch_code: String,
    pub entry: Arc<dyn RunEntry>,
    /// The clock of the server. The hub of console lines counts the keep time of a finished run on it too.
    pub clock: Arc<dyn Clock + Send + Sync>,
    /// How often a poll that waits for an event looks again. [`WAIT_TICK`] unless a test sets it.
    pub wait_tick: Duration,
    /// How often a poll that waits checks that the owner of its run lives. [`OWNER_CHECK`] unless a test sets it.
    pub owner_check: Duration,
    /// At most this many polls wait for one run, and at most `max_waits_in_all` wait in all. A poll over a limit is
    /// answered at once with no events, so it holds no connection. [`MAX_WAITS_PER_RUN`] and [`MAX_WAITS_IN_ALL`].
    pub max_waits_per_run: usize,
    pub max_waits_in_all: usize,
}

/// Why a server did not start.
#[derive(Debug)]
pub enum CanvasError {
    /// The page folder has no `index.html`.
    Page(String),
    /// The port could not be bound.
    Bind(std::io::Error),
    /// The port the caller named could not be bound: another program holds it, the port needs more rights, or the
    /// system refused for another reason. The error carries the cause. Only the bind call itself gives this, so that
    /// the message can tell the person to pick another port.
    PortBind(u16, std::io::Error),
}

pub(crate) struct Active {
    pub run_id: String,
    pub handle: JoinHandle<()>,
}

/// The workflow the session is on, if any. A create moves all of it at once.
#[derive(Debug, Clone)]
pub(crate) struct Root {
    /// `None` until a create, a copy or an open gives the session a workflow.
    pub open: Option<OpenRoot>,
    /// Counts the moves, from nothing to a workflow too. A call that began on an earlier root compares it, because two
    /// roots can have the same name, source and scope, and a file source has no equality.
    pub generation: u64,
}

impl Root {
    /// The open workflow, or the 409 that says there is none. Every call that needs a root asks here, at the place of
    /// the contract's "`name` is the root" check.
    pub(crate) fn require(&self) -> Result<&OpenRoot, api::ApiError> {
        self.open.as_ref().ok_or_else(|| {
            api::ApiError::new("no_workflow_open").with(
                "fix",
                workflow_core::json::Json::str(
                    "Open one of your workflows, copy one from the Library, or make a new one.",
                ),
            )
        })
    }

    /// The name of the open workflow.
    pub(crate) fn name(&self) -> Option<&str> {
        self.open.as_ref().map(|open| open.name.as_str())
    }
}

pub struct Shared {
    pub(crate) config: CanvasConfig,
    pub(crate) port: u16,
    pub(crate) pages: pages::Pages,
    pub(crate) gate: Mutex<guards::SessionGate>,
    /// The session's workflow. Every call reads it once with [`Shared::root`] and uses that one value to the end.
    ///
    /// Lock order: `starts`, then `saves`, then this one for writing. `starts` goes first because a reader of a run
    /// holds it for a while, and a create that waits on it then holds nothing that a save needs.
    pub(crate) root: RwLock<Root>,
    /// One save at a time.
    pub(crate) saves: Mutex<()>,
    /// One start at a time, and no start while a reader looks at the lock.
    pub(crate) starts: Mutex<()>,
    pub(crate) active: Mutex<Option<Active>>,
    pub(crate) stopping: AtomicBool,
    /// The console lines and the numbering that they share with the stored events.
    pub(crate) events: Arc<RunEvents>,
    /// The polls that wait for an event.
    pub(crate) waits: events::Waits,
    /// The typed input of the stage that runs in the run this server started, if any.
    pub(crate) inputs: StageInputs,
    /// The gate of the run this server started that waits for an answer, if any.
    pub(crate) gates: GateBox,
    /// The grace period, in milliseconds, that the sweep of an abandoned run gives a process before it kills it.
    pub(crate) settle_grace_ms: AtomicU64,
    /// Where the lines that the server writes to its log are also kept, when a caller asked for them.
    pub(crate) log_copy: Mutex<Option<Arc<Mutex<Vec<String>>>>>,
}

impl Shared {
    /// The run store of the project that every route uses, with the hub as its sink. A store that has none would number
    /// the events that it writes without knowing the lines that were already given out. `None` when the project has
    /// never made a run.
    pub(crate) fn store(&self) -> Result<Option<FileRunStore>, PortError> {
        Ok(FileRunStore::existing(&self.config.project_root)?
            .map(|store| store.with_sink(self.events.clone())))
    }
}

impl Shared {
    /// The root as it is now. A poisoned lock is read through, as the other locks are, because a panic in another call
    /// leaves the root whole: it is only ever replaced.
    pub(crate) fn root(&self) -> Root {
        self.root
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

/// A running canvas server.
pub struct CanvasServer {
    shared: Arc<Shared>,
    accept: Option<JoinHandle<()>>,
}

impl Shared {
    /// Writes lines to the standard error of the server, and to the copy that a caller asked for.
    pub(crate) fn log_lines(&self, lines: &[String]) {
        for line in lines {
            eprintln!("{line}");
        }
        let copy = self
            .log_copy
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        if let Some(copy) = copy {
            copy.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .extend(lines.iter().cloned());
        }
    }
}

impl CanvasServer {
    /// Gives the sweep of an abandoned run a grace period of `ms` milliseconds, instead of the production one. A test
    /// uses it so that a settle does not wait ten seconds.
    pub fn set_settle_grace_ms(&self, ms: u64) {
        self.shared.settle_grace_ms.store(ms, Ordering::SeqCst);
    }

    /// The grace period, in milliseconds, that the sweep of an abandoned run gives a process before it kills it.
    pub fn settle_grace_ms(&self) -> u64 {
        self.shared.settle_grace_ms.load(Ordering::SeqCst)
    }

    /// The lines that the server writes to its log from now on, kept in the returned list as well as written.
    pub fn capture_log(&self) -> Arc<Mutex<Vec<String>>> {
        let copy = Arc::new(Mutex::new(Vec::new()));
        *self
            .shared
            .log_copy
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(Arc::clone(&copy));
        copy
    }

    /// Binds `127.0.0.1` on the port that `config.port` names, or on one the system picks, and starts answering. The
    /// launch window opens now, so the caller prints [`CanvasServer::launch_address`] at once.
    pub fn start(config: CanvasConfig) -> Result<CanvasServer, CanvasError> {
        let pages = pages::Pages::open(config.page_dir.clone()).map_err(CanvasError::Page)?;
        let listener = bind_loopback(config.port)?;
        listener.set_nonblocking(true).map_err(CanvasError::Bind)?;
        let port = listener.local_addr().map_err(CanvasError::Bind)?.port();
        let gate = guards::SessionGate::new(config.launch_code.clone(), config.clock.now_ms());
        let events = RunEvents::new(config.clock.clone());
        let root = Root {
            open: config.root.clone(),
            generation: 0,
        };
        let shared = Arc::new(Shared {
            config,
            port,
            pages,
            gate: Mutex::new(gate),
            root: RwLock::new(root),
            saves: Mutex::new(()),
            starts: Mutex::new(()),
            active: Mutex::new(None),
            stopping: AtomicBool::new(false),
            events,
            waits: events::Waits::default(),
            inputs: StageInputs::new(),
            gates: GateBox::new(),
            settle_grace_ms: AtomicU64::new(SETTLE_GRACE_MS),
            log_copy: Mutex::new(None),
        });
        let accept = {
            let shared = Arc::clone(&shared);
            std::thread::Builder::new()
                .name("canvas-accept".to_string())
                .spawn(move || server::accept_loop(shared, listener))
                .map_err(CanvasError::Bind)?
        };
        Ok(CanvasServer {
            shared,
            accept: Some(accept),
        })
    }

    pub fn port(&self) -> u16 {
        self.shared.port
    }

    /// How many polls of `GET /api/runs/{id}/events` are waiting for an event now. A test reads it to know that a poll
    /// has begun to wait, and that one has ended and given its place back, with no sleep.
    pub fn waiting_polls(&self) -> usize {
        self.shared.waits.waiting()
    }

    /// The hub that holds the console lines of the runs this server started.
    pub fn events(&self) -> Arc<RunEvents> {
        Arc::clone(&self.shared.events)
    }

    /// `http://127.0.0.1:<port>/#<code>`. The code is in the fragment, which a browser never sends to a server.
    pub fn launch_address(&self) -> String {
        format!(
            "http://127.0.0.1:{}/#{}",
            self.shared.port, self.shared.config.launch_code
        )
    }

    /// Stops answering, ends the sessions of a run that is live with their process group, and waits for its thread,
    /// so the run reads `halted` and the lock is given back. The session is ended again on every tick until the run's
    /// thread is done, because the runner clears the recorded group between two stages and a session that starts in
    /// that gap would otherwise run on. A `grace` that runs out leaves the thread, and the next run in the workspace
    /// ends what is left (D24).
    pub fn stop(mut self, grace: Duration) {
        self.shared.stopping.store(true, Ordering::SeqCst);
        if let Some(accept) = self.accept.take() {
            let _ = accept.join();
        }
        // A start that is under way finishes first, and a later one is refused, so no run begins after this point.
        let active = {
            let _no_start = self
                .shared
                .starts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            self.shared
                .active
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .take()
        };
        let Some(active) = active else { return };
        let until = Instant::now() + grace;
        while !active.handle.is_finished() && Instant::now() < until {
            end_live_session(&self.shared.config.project_root, &active.run_id);
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

/// Binds the loopback address, on `port` or on one the system picks. This is the only place a listener is made, and the
/// address is a constant: a caller can name the port and never the address.
fn bind_loopback(port: Option<u16>) -> Result<TcpListener, CanvasError> {
    TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port.unwrap_or(0))))
        .map_err(|error| bind_error(port, error))
}

/// A bind that failed. Only a port that was named gives `PortBind`: a bind that fails with no named port is a plain `Bind`
/// error.
fn bind_error(port: Option<u16>, error: std::io::Error) -> CanvasError {
    match port {
        Some(port) => CanvasError::PortBind(port, error),
        None => CanvasError::Bind(error),
    }
}

/// Whether `port` can be bound on the loopback address now, as the server will bind it. The listener is dropped at
/// once. A caller uses it to refuse a port before it asks a person anything. The bind in [`CanvasServer::start`] is
/// still the one that decides.
pub fn probe_port(port: u16) -> Result<(), CanvasError> {
    bind_loopback(Some(port)).map(drop)
}

/// Ends the process group that the live run recorded for its session, so that the run's own thread sees the session
/// end and halts the run. The run is live, so this never looks for members by marker: that is for a run whose owner is
/// dead ([`workflow_core::runner::sweep_abandoned`]), and the loop that calls this runs every 100 ms.
fn end_live_session(project_root: &std::path::Path, run_id: &str) {
    let Ok(Some(store)) = FileRunStore::existing(project_root) else {
        return;
    };
    let Ok(Some(text)) = store.read_state(run_id) else {
        return;
    };
    let Some(run) = Run::from_text(&text) else {
        return;
    };
    if !run.status.is_live() {
        return;
    }
    if let Some(group) = run.session_group {
        // The group is ended only if its leader has the recorded start time, as the sweep of a new run does.
        let _ = sweep_session(&group, &mut SystemLauncher::new());
    }
}

impl Drop for CanvasServer {
    fn drop(&mut self) {
        // A server that is dropped without `stop` still stops answering.
        self.shared.stopping.store(true, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::SystemClock;
    use crate::test_scratch::Scratch;
    use std::sync::atomic::AtomicUsize;
    use workflow_core::json;

    /// An entry that counts the starts it is asked for and starts none.
    struct Counting(AtomicUsize);

    impl RunEntry for Counting {
        fn start(&self, _: &StartRequest) -> Result<StartedRun, StartRefusal> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Err(StartRefusal::Storage(
                "a test entry starts nothing".to_string(),
            ))
        }
    }

    const WORKFLOW: &str = "format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Say hello\nstages:\n  - name: write\n    agent: k-developer\n";

    fn server(label: &str) -> (CanvasServer, Arc<Counting>, Scratch) {
        server_on(label, None).expect("the server starts")
    }

    fn server_on(
        label: &str,
        port: Option<u16>,
    ) -> Result<(CanvasServer, Arc<Counting>, Scratch), CanvasError> {
        let dir = Scratch::new(&format!("canvas-mod-{label}"));
        std::fs::create_dir_all(dir.join("project/.konductor/workflows")).unwrap();
        std::fs::create_dir_all(dir.join("page")).unwrap();
        std::fs::write(dir.join("page/index.html"), "<html></html>").unwrap();
        std::fs::write(dir.join("project/.konductor/workflows/hello.yml"), WORKFLOW).unwrap();
        let entry = Arc::new(Counting(AtomicUsize::new(0)));
        let server = CanvasServer::start(CanvasConfig {
            root: Some(OpenRoot {
                name: "hello".to_string(),
                source: FileSource::under(&dir.join("project")),
                scope: Scope::Project,
            }),
            new_files: Ok(FileSource::under(&dir.join("project"))),
            library: Box::leak(Box::new(Library::none())),
            project_root: dir.join("project"),
            home: None,
            harness: "fake".to_string(),
            konductor_version: "0.0.0-test".to_string(),
            page_dir: dir.join("page"),
            port,
            launch_code: "code".to_string(),
            entry: entry.clone(),
            clock: Arc::new(SystemClock),
            wait_tick: WAIT_TICK,
            owner_check: OWNER_CHECK,
            max_waits_per_run: MAX_WAITS_PER_RUN,
            max_waits_in_all: MAX_WAITS_IN_ALL,
        })?;
        Ok((server, entry, dir))
    }

    /// A port that was free a moment ago: bound on port 0, read, dropped.
    fn free_port() -> u16 {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        listener.local_addr().unwrap().port()
    }

    /// Starts a server on a free port. Another program may take the port between the pick and the bind, so a failed
    /// bind picks again. This is a race with other programs, not with the code under test, and it takes no time.
    fn server_on_a_free_port(label: &str) -> (u16, CanvasServer, Scratch) {
        for _ in 0..50 {
            let port = free_port();
            if let Ok((server, _, dir)) = server_on(label, Some(port)) {
                return (port, server, dir);
            }
        }
        panic!("no free port could be bound in 50 tries");
    }

    /// The status line of the answer to `GET /` with the given `Host`.
    fn status_for_host(port: u16, host: &str) -> String {
        status_for_request(
            port,
            &format!("GET / HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"),
        )
    }

    /// The status line of the answer to a request that is sent as written.
    fn status_for_request(port: u16, request: &str) -> String {
        use std::io::{Read, Write};
        let mut stream = std::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        answer.lines().next().unwrap_or_default().to_string()
    }

    #[test]
    fn a_named_port_is_the_port_that_is_bound_and_that_the_server_reports() {
        let (port, server, _dir) = server_on_a_free_port("named-port");
        assert_eq!(server.port(), port);
        assert!(server
            .launch_address()
            .starts_with(&format!("http://127.0.0.1:{port}/#")));
        server.stop(Duration::ZERO);
    }

    #[test]
    fn a_named_port_binds_the_loopback_address_and_no_other() {
        let (port, server, _dir) = server_on_a_free_port("loopback-only");
        // The kernel's own list of listeners says which address the socket has, not what the code meant to ask for.
        #[cfg(target_os = "linux")]
        assert_eq!(listening_addresses(port), vec!["0100007F".to_string()]);
        // Asked on a non-loopback local address of this machine, nothing answers. There may be none, so the check only
        // runs for an address the machine has.
        if let Some(other) = non_loopback_ipv4() {
            assert!(
                std::net::TcpStream::connect_timeout(
                    &SocketAddr::from((other, port)),
                    Duration::from_millis(500)
                )
                .is_err(),
                "the server answered on {other}"
            );
        }
        server.stop(Duration::ZERO);
    }

    /// The local addresses, as the kernel writes them (`0100007F` is 127.0.0.1, `00000000` is every address), of the
    /// IPv4 sockets that listen on `port`.
    #[cfg(target_os = "linux")]
    fn listening_addresses(port: u16) -> Vec<String> {
        let table = std::fs::read_to_string("/proc/net/tcp").unwrap();
        let suffix = format!(":{port:04X}");
        table
            .lines()
            .skip(1)
            .filter_map(|line| {
                let mut fields = line.split_whitespace().skip(1);
                let (local, state) = (fields.next()?, fields.nth(1)?);
                // State 0A is LISTEN.
                (state == "0A" && local.ends_with(&suffix))
                    .then(|| local.trim_end_matches(&suffix).to_string())
            })
            .collect()
    }

    /// An IPv4 address of this machine that is not loopback, found without sending anything: a UDP socket "connected"
    /// to a documentation address sends no packet and shows the local address the system would use.
    fn non_loopback_ipv4() -> Option<Ipv4Addr> {
        let socket = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
        socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
        match socket.local_addr().ok()?.ip() {
            std::net::IpAddr::V4(ip) if !ip.is_loopback() => Some(ip),
            _ => None,
        }
    }

    #[test]
    fn a_port_that_is_held_is_refused_naming_the_port_and_leaves_the_holder_alone() {
        let holder = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = holder.local_addr().unwrap().port();
        match server_on("held-port", Some(port)) {
            Err(CanvasError::PortBind(named, _)) => assert_eq!(named, port),
            Err(other) => panic!("expected PortBind, got {other:?}"),
            Ok(_) => panic!("a held port was bound"),
        }
        assert!(matches!(probe_port(port), Err(CanvasError::PortBind(p, _)) if p == port));
        // The holder still listens, and a client reaches it: the failed bind did not take its place.
        assert!(std::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_ok());
        let (_, _) = holder.accept().expect("the holder got the connection");
    }

    /// The cross-user case: another program holds the port on every address, not only on loopback. Linux refuses a bind
    /// beside a listener, so this is tested there only.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_port_held_on_every_address_is_refused() {
        let holder = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
        let port = holder.local_addr().unwrap().port();
        assert!(matches!(
            probe_port(port),
            Err(CanvasError::PortBind(p, _)) if p == port
        ));
        assert!(matches!(
            bind_loopback(Some(port)),
            Err(CanvasError::PortBind(..))
        ));
    }

    #[test]
    fn a_bind_that_fails_is_a_port_bind_error_only_when_a_port_was_named() {
        let failure = || std::io::Error::from(std::io::ErrorKind::AddrInUse);
        assert!(matches!(
            bind_error(Some(8123), failure()),
            CanvasError::PortBind(8123, _)
        ));
        assert!(matches!(bind_error(None, failure()), CanvasError::Bind(_)));
        // And a bind that works with no named port is a listener on a port the system picked.
        assert!(bind_loopback(None).is_ok());
    }

    #[test]
    fn with_a_named_port_only_the_host_of_that_port_is_accepted() {
        let (port, server, _dir) = server_on_a_free_port("host-of-port");
        let other = if port == u16::MAX { port - 1 } else { port + 1 };
        assert!(status_for_host(port, &format!("127.0.0.1:{port}")).contains("200"));
        assert!(status_for_host(port, &format!("127.0.0.1:{other}")).contains("403"));
        assert!(status_for_host(port, &format!("localhost:{other}")).contains("403"));
        // The name of the host is as good as its number, with the same port.
        assert!(status_for_host(port, &format!("localhost:{port}")).contains("200"));
        server.stop(Duration::ZERO);
    }

    #[test]
    fn with_a_named_port_only_the_origin_of_that_port_is_accepted() {
        let (port, server, _dir) = server_on_a_free_port("origin-of-port");
        let other = if port == u16::MAX { port - 1 } else { port + 1 };
        let post = |origin: &str| {
            status_for_request(
                port,
                &format!(
                    "POST /api/session HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {origin}\r\n\
                     Content-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
                ),
            )
        };
        let wrong_port = post(&format!("http://127.0.0.1:{other}"));
        assert!(wrong_port.contains("403"), "{wrong_port}");
        let wrong_host = post(&format!("http://localhost:{other}"));
        assert!(wrong_host.contains("403"), "{wrong_host}");
        // Its own origin passes the check: the body is `{}`, with no code, so it is refused for that and not for this.
        let own = post(&format!("http://127.0.0.1:{port}"));
        assert!(!own.contains("403"), "{own}");
        server.stop(Duration::ZERO);
    }

    fn run_body() -> json::Json {
        json::parse("{\"params\":{\"goal\":\"x\"}}").unwrap()
    }

    #[test]
    fn a_server_that_is_stopping_starts_no_run() {
        let (server, entry, dir) = server("stopping");
        let shared = Arc::clone(&server.shared);
        shared.stopping.store(true, Ordering::SeqCst);
        let refused = api::start_run(&shared, &run_body()).err().expect("refused");
        assert_eq!(refused.code, "io_error");
        assert_eq!(
            entry.0.load(Ordering::SeqCst),
            0,
            "the entry was never asked"
        );
        drop(server);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_start_that_waits_for_the_lock_while_the_server_stops_is_refused() {
        let (server, entry, dir) = server("waiting");
        let shared = Arc::clone(&server.shared);
        let held = shared.starts.lock().unwrap();
        let waiting = {
            let shared = Arc::clone(&shared);
            std::thread::spawn(move || api::start_run(&shared, &run_body()).err().map(|e| e.code))
        };
        // The start is queued on the lock. The server begins to stop, and then the lock is given up.
        std::thread::sleep(Duration::from_millis(200));
        shared.stopping.store(true, Ordering::SeqCst);
        drop(held);
        assert_eq!(waiting.join().unwrap(), Some("io_error"));
        assert_eq!(entry.0.load(Ordering::SeqCst), 0);
        server.stop(Duration::from_secs(1));
        let _ = std::fs::remove_dir_all(dir);
    }
}
