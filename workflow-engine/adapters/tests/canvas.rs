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
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use common::TempDir;
use workflow_adapters::canvas::{
    CanvasConfig, CanvasServer, RunEntry, StartRefusal, StartRequest, StartedRun,
};
use workflow_adapters::fake_harness::Entry;
use workflow_adapters::process::current_owner;
use workflow_adapters::run_lock::Peek;
use workflow_adapters::{
    FakeHarness, FileRunLock, FileRunStore, FileSource, FileTrustStore, Scope, Script,
    SimulatedClock, SystemClock, SystemLauncher,
};
use workflow_core::json::{self, Json};
use workflow_core::ports::{
    GroupState, Harness, Launch, LaunchEnd, LockRecord, Owner, ProcessGroup, ProcessLauncher,
    RunLock, RunStore, Session, SessionEnd, SessionOutcome, TrustStore,
};
use workflow_core::run::{Run, RunStatus, StageState, StageStatus};
use workflow_core::runner::{execute, prepare, start};
use workflow_core::time::parse_timestamp;
use workflow_core::trust::{decide, sha256_hex, Verdict};

const CODE: &str = "test-launch-code";
const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";
const HELLO: &str = "format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Say hello\nstages:\n  - name: write\n    agent: k-developer\n  - name: review\n    agent: k-quality-assurance\n";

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
            },
            started,
        );
        let end = match launched.end {
            LaunchEnd::Exited(code) => SessionEnd::Exited(code),
            LaunchEnd::TimedOut => SessionEnd::TimedOut,
            LaunchEnd::NotStarted(_) => SessionEnd::NotStarted,
            LaunchEnd::Interrupted => SessionEnd::Interrupted,
        };
        SessionOutcome {
            end,
            final_message: launched.output,
        }
    }
}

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
    fn start(&self, request: &StartRequest) -> Result<StartedRun, StartRefusal> {
        if let Some(gate) = &self.start_gate {
            let _ = gate.lock().unwrap().recv();
        }
        let hash = request.checked.trust_inputs.hash(&[]);
        let record = FileTrustStore::new(Some(&self.home)).recorded(&self.repo_key(), request.name);
        if !matches!(decide(&hash, record.as_deref(), None), Verdict::Trusted) {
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
        let workflow = request.checked.workflow.clone().unwrap();
        let prepared = prepare(workflow, Some(request.goal), &BTreeMap::new()).unwrap();
        let mut store =
            FileRunStore::open(&self.project).map_err(|error| StartRefusal::Storage(error.0))?;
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
        let hold = self.hold.clone();
        let live = self.live.clone();
        let cwd = self.project.to_string_lossy().into_owned();
        let handle = std::thread::spawn(move || {
            let mut script = Script::default();
            for (n, stage) in ["write", "review"].iter().enumerate() {
                script.stages.insert(
                    stage.to_string(),
                    Entry {
                        reply: SUCCESS.to_string(),
                        exit_status: 0,
                        duration_ms: 0,
                        wait_for: if n == 0 { hold.clone() } else { None },
                    },
                );
            }
            let clock = Rc::new(SimulatedClock::default());
            let mut harness: Box<dyn Harness> = match live {
                Some(live) => Box::new(LiveHarness {
                    gate: live.gate,
                    launcher: SystemLauncher::new(),
                    cwd,
                }),
                None => Box::new(FakeHarness::new(script, Rc::clone(&clock))),
            };
            let mut run = started.run;
            let _ = execute(
                &mut run,
                &prepared,
                &mut *harness,
                &*clock,
                &mut store,
                &mut |_| {},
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

fn build_fixture(
    hold: Option<PathBuf>,
    live: Option<Live>,
    start_gate: Option<Arc<Mutex<mpsc::Receiver<()>>>>,
) -> Fixture {
    let project = TempDir::new("canvas-project");
    let home = TempDir::new("canvas-home");
    let page = TempDir::new("canvas-page");
    project.write(".konductor/workflows/hello.yml", HELLO.as_bytes());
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
    });
    let server = CanvasServer::start(CanvasConfig {
        root: "hello".to_string(),
        source: FileSource::under(project.path()),
        scope: Scope::Project,
        project_root: project.path().to_path_buf(),
        harness: "fake".to_string(),
        konductor_version: "1.2.3-test".to_string(),
        page_dir: page.path().to_path_buf(),
        launch_code: CODE.to_string(),
        entry: entry.clone(),
        clock: Arc::new(SystemClock),
    })
    .expect("the server starts");
    let port = server.port();
    Fixture {
        project,
        home,
        _page: page,
        entry,
        server: Some(server),
        port,
        token: None,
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
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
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
    let mut head = format!("{method} {path} HTTP/1.1\r\n");
    let mut add = |name: &str, value: String| {
        if let Some(value) = edit(name, value) {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
    };
    add("Host", format!("127.0.0.1:{}", f.port));
    if method != "GET" {
        add("Origin", format!("http://127.0.0.1:{}", f.port));
        add("Content-Type", "application/json".to_string());
    }
    if let Some(token) = &f.token {
        add("Authorization", format!("Bearer {token}"));
    }
    let body = body.unwrap_or("");
    if method != "GET" {
        add("Content-Length", body.len().to_string());
    }
    head.push_str("\r\n");
    head.push_str(body);
    raw(f.port, head.as_bytes())
}

fn call(f: &Fixture, method: &str, path: &str, body: Option<&str>) -> Reply {
    call_with(f, method, path, body, &|_, v| Some(v))
}

fn signed_in() -> Fixture {
    signed_in_with(None)
}

fn signed_in_with(hold: Option<PathBuf>) -> Fixture {
    let mut f = fixture(hold);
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
        let mut store = FileRunStore::open(project).unwrap();
        let _ = &mut store;
        let lock = FileRunLock::new(project);
        let record = LockRecord {
            owner: Owner {
                pid: 1,
                started: "2026-01-01T00:00:00Z".to_string(),
            },
            run_id: run_id.to_string(),
        };
        fs::write(lock.path(), record.to_text()).unwrap();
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
    // Many more connections than the cap, each one with a byte sent, so each one is closed for the next.
    let churn: Vec<TcpStream> = (0..120).map(|_| open_with_a_byte(f.port)).collect();
    // The server takes the connections one after another, so give it the time to take all of them.
    std::thread::sleep(Duration::from_millis(300));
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
        std::thread::sleep(Duration::from_millis(300));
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
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..MAX_CONNECTIONS)
            .map(|_| scope.spawn(|| call(&f, "POST", "/api/run", Some(run_body()))))
            .collect();
        std::thread::sleep(Duration::from_millis(800));
        let request = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", f.port);
        let refused = raw(f.port, request.as_bytes());
        assert_eq!(refused.status, 0, "the 33rd connection gets no answer");
        for _ in 0..MAX_CONNECTIONS {
            release.send(()).unwrap();
        }
        for worker in workers {
            let reply = worker.join().unwrap();
            assert_eq!(reply.status, 409, "{}", reply.body);
        }
        // With the work done there is room again.
        assert_eq!(call(&f, "GET", "/", None).status, 200);
    });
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
const SERVED: [(&str, &str, &str); 8] = [
    ("createSession", "POST", "/api/session"),
    ("getWorkflow", "GET", "/api/workflow"),
    ("saveWorkflow", "PUT", "/api/workflow"),
    ("checkWorkflow", "POST", "/api/validate"),
    ("startRun", "POST", "/api/run"),
    ("getRun", "GET", "/api/runs/20261024-0412-a7b3c"),
    ("listAgents", "GET", "/api/agents"),
    ("listRuns", "GET", "/api/runs"),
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
    served.sort_unstable();
    assert_eq!(listed, served);
    for (id, method, path) in SERVED {
        let answer = call(&f, method, path, Some("{}"));
        // A run id that no run has is a 404 `not_found` of the operation itself, as is the reply to no body.
        assert_ne!(answer.status, 405, "{id} takes {method}");
        assert_ne!(answer.status, 401, "{id} is behind the token it was given");
    }
    // An operation that is not listed is not answered: not the events of a run, and not the three of the library.
    assert_eq!(
        call(&f, "GET", "/api/runs/20261024-0412-a7b3c/events", None).code(),
        "not_found"
    );
    for (method, path, body) in [
        ("GET", "/api/library", None),
        ("GET", "/api/library/hello", None),
        ("POST", "/api/library/hello/copy", Some("{\"as\":\"mine\"}")),
    ] {
        let reply = call(&f, method, path, body);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (404, "not_found"),
            "{method} {path}"
        );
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
    fs::write(&fifo, "go").unwrap();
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
            })
            .collect(),
        checks: BTreeMap::new(),
        owner: Owner {
            pid: 4_000_000,
            started: "2026-01-01T00:00:00Z".to_string(),
        },
        session_group: None,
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
    let mut store = FileRunStore::open(project).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let finished = status != RunStatus::Running;
    let run = Run {
        run_id: id.to_string(),
        workflow: workflow.to_string(),
        harness: "fake".to_string(),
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
        }],
        checks: BTreeMap::new(),
        owner: Owner {
            pid: 4_000_000,
            started: "2026-01-01T00:00:00Z".to_string(),
        },
        session_group: None,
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
    fs::write(&fifo, "go").unwrap();
    wait_for_status(&f, &run_id, "passed");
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
/// shape of `checks`: present, an object, and empty, because the engine refuses check keys until slice 3a.
#[test]
fn a_run_answer_has_every_key_the_contract_requires_and_an_empty_checks_map() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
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
            "harness",
            "order",
            "run_id",
            "stages",
            "started_at",
            "status",
            "workflow",
        ]
    );
    assert_eq!(run.get("checks"), Some(&Json::object()));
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
