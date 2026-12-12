// SPDX-License-Identifier: Apache-2.0
//! The canvas server: the HTTP adapter that answers the operations of `workflow-canvas/api/openapi.yaml` from the
//! engine, and serves the built page.
//!
//! It adds no port to the core. It binds the loopback address only, whatever the caller asks, checks the `Host` and
//! `Origin` of every request, and needs the session token on every call but the one that makes it. A caller that holds
//! the launch code gets the token once, within 60 seconds.
//!
//! What starts a run is not here: the command that starts the server passes a [`RunEntry`], which is the entry that
//! `flow run` uses (trust, the lock, the harness). This module reads the saved file and checks it, calls the entry, and
//! keeps the thread that the run goes on in.
//!
//! The transport is the standard library's `TcpListener`, one thread for each connection and at most 32 open at once.
//! A small reader and writer in [`http`] handle the part of HTTP/1.1 that the contract uses. To use another transport,
//! swap [`http`] and [`server`] and keep the functions of [`api`].

mod api;
mod events;
mod guards;
mod http;
mod library;
mod local;
mod new_file;
mod pages;
mod server;

use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use workflow_core::ports::{Clock, PortError, RunStore};
use workflow_core::run::{Run, RunStatus};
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
pub use events::{MAX_WAITS_IN_ALL, MAX_WAITS_PER_RUN, OWNER_CHECK, WAIT_TICK};
pub use guards::{new_secret, same_secret, LAUNCH_WINDOW_MS};
pub use http::{
    DRAIN_TIMEOUT, MAX_BODY_BYTES, MAX_HEADERS, MAX_HEAD_BYTES, MAX_REQUEST_LINE, WRITE_CHUNK_BYTES,
};
pub use server::{
    FIRST_BYTE_TIMEOUT, HEAD_TIMEOUT, MAX_CONNECTIONS, REQUEST_TIMEOUT, WRITE_TIMEOUT, YOUNG_GRACE,
};

/// What the server hands the entry to start a run: the saved workflow, checked with no errors, and the run's inputs,
/// checked and rendered.
pub struct StartRequest<'a> {
    pub name: &'a str,
    pub checked: &'a Checked,
    pub found: &'a Found,
    pub prepared: &'a Prepared,
    /// The hub of the server. The entry gives it to the store of the run as its sink, and to the harness as its console
    /// taps, so that the events of the run reach the readers of this server.
    pub events: &'a Arc<RunEvents>,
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
}

/// The place for a question at the terminal, held from the refusal for trust to the end of the question.
pub type QuestionSlot = Box<dyn Send>;

/// What asking at the terminal came to. Only `Yes` and `No` are an answer of a person; each other value is a reason
/// that no one answered, and the call that asked is refused as if nothing had been asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustAnswer {
    /// The person trusted the workflow, and the record is written.
    Yes,
    /// The person declined, now or earlier in this session.
    No,
    /// The time limit ran out with no answer.
    TimedOut,
    /// The server is stopping or the terminal was interrupted.
    Cancelled,
    /// What the question has to show is longer than a terminal question may be.
    TooLong,
    /// A question went unanswered a moment ago, so none is asked yet.
    Cooldown,
    /// Another call has a question open.
    Busy,
    /// A run or a verify holds the workspace lock, so nothing is asked.
    Locked,
    /// There is no terminal to ask, or no way to record the answer.
    Unavailable,
}

/// What a server needs.
pub struct CanvasConfig {
    /// The workflow the session opens. Only the root can be loaded, saved, checked and run, and a create moves it.
    pub root: String,
    /// The folder of workflows that holds it, and the scope that folder stands for.
    pub source: FileSource,
    pub scope: Scope,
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
}

pub(crate) struct Active {
    pub run_id: String,
    pub handle: JoinHandle<()>,
}

/// The workflow the session is on. A create moves all of it at once.
#[derive(Debug, Clone)]
pub(crate) struct Root {
    pub name: String,
    pub source: FileSource,
    pub scope: Scope,
    /// Counts the moves. A call that began on an earlier root compares it, because two roots can have the same name,
    /// source and scope, and a file source has no equality.
    pub generation: u64,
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

    /// Binds `127.0.0.1` on a port the system picks and starts answering. The launch window opens now, so the caller
    /// prints [`CanvasServer::launch_address`] at once.
    pub fn start(config: CanvasConfig) -> Result<CanvasServer, CanvasError> {
        let pages = pages::Pages::open(config.page_dir.clone()).map_err(CanvasError::Page)?;
        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .map_err(CanvasError::Bind)?;
        listener.set_nonblocking(true).map_err(CanvasError::Bind)?;
        let port = listener.local_addr().map_err(CanvasError::Bind)?.port();
        let gate = guards::SessionGate::new(config.launch_code.clone(), config.clock.now_ms());
        let events = RunEvents::new(config.clock.clone());
        let root = Root {
            name: config.root.clone(),
            source: config.source.clone(),
            scope: config.scope,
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
    if run.status != RunStatus::Running {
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
        let dir = Scratch::new(&format!("canvas-mod-{label}"));
        std::fs::create_dir_all(dir.join("project/.konductor/workflows")).unwrap();
        std::fs::create_dir_all(dir.join("page")).unwrap();
        std::fs::write(dir.join("page/index.html"), "<html></html>").unwrap();
        std::fs::write(dir.join("project/.konductor/workflows/hello.yml"), WORKFLOW).unwrap();
        let entry = Arc::new(Counting(AtomicUsize::new(0)));
        let server = CanvasServer::start(CanvasConfig {
            root: "hello".to_string(),
            source: FileSource::under(&dir.join("project")),
            scope: Scope::Project,
            new_files: Ok(FileSource::under(&dir.join("project"))),
            library: Box::leak(Box::new(Library::none())),
            project_root: dir.join("project"),
            home: None,
            harness: "fake".to_string(),
            konductor_version: "0.0.0-test".to_string(),
            page_dir: dir.join("page"),
            launch_code: "code".to_string(),
            entry: entry.clone(),
            clock: Arc::new(SystemClock),
            wait_tick: WAIT_TICK,
            owner_check: OWNER_CHECK,
            max_waits_per_run: MAX_WAITS_PER_RUN,
            max_waits_in_all: MAX_WAITS_IN_ALL,
        })
        .unwrap();
        (server, entry, dir)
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
