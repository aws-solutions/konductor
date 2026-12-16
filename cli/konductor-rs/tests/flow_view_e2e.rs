// SPDX-License-Identifier: Apache-2.0
//
// flow_view_e2e.rs: drives the REAL compiled binary through `konductor flow view` on the `fake` harness.
//
// Isolation: every test uses a scratch project and a scratch `HOME`, a scratch page folder (`KONDUCTOR_CANVAS_DIR`),
// and no terminal. Telemetry, if a command reaches it, goes to a loopback sink. The server is stopped with a signal.

#[cfg(target_os = "linux")]
mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_konductor")
}

fn scratch_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "konductor-flow-view-e2e-{name}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn hello_plan() -> String {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-engine/examples/hello-plan.yml");
    std::fs::read_to_string(path).expect("read hello-plan.yml")
}

const SUCCESS: &str = r#"KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}"#;

struct Project {
    root: PathBuf,
    home: PathBuf,
    page: PathBuf,
    script: PathBuf,
    /// A folder of stand-in programs that comes first on `PATH`.
    programs: PathBuf,
    sink: telemetry_test_sink::TelemetrySink,
}

impl Project {
    fn new(label: &str) -> Project {
        let root = scratch_dir(&format!("{label}-project"));
        let home = scratch_dir(&format!("{label}-home"));
        let page = scratch_dir(&format!("{label}-page"));
        std::fs::write(
            page.join("index.html"),
            "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'\">",
        )
        .unwrap();
        let script = home.join("fake-script.json");
        std::fs::write(
            &script,
            format!(
                r#"{{"stages": {{"plan": {{"reply": "Wrote it.\n{SUCCESS}"}}, "implement": {{"reply": "{SUCCESS}"}}}}}}"#
            ),
        )
        .unwrap();
        // A git top folder bounds the search for agent files at the project, so that a folder above the scratch one,
        // wherever TMPDIR is, cannot change what a trust record covers.
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::create_dir_all(root.join(".konductor/workflows")).unwrap();
        std::fs::write(
            root.join(".konductor/workflows/hello-plan.yml"),
            hello_plan(),
        )
        .unwrap();
        let programs = scratch_dir(&format!("{label}-programs"));
        let sink = telemetry_test_sink::TelemetrySink::start();
        Project {
            root,
            home,
            page,
            script,
            programs,
            sink,
        }
    }

    /// Removes the scratch folders of the project.
    fn clean(&self) {
        for folder in [&self.root, &self.home, &self.page, &self.programs] {
            let _ = std::fs::remove_dir_all(folder);
        }
    }

    fn command<S: AsRef<std::ffi::OsStr>>(&self, args: &[S]) -> Command {
        let mut command = Command::new(bin());
        let path = std::env::var_os("PATH").unwrap_or_default();
        let mut dirs = vec![self.programs.clone()];
        dirs.extend(std::env::split_paths(&path));
        command
            .args(args)
            .current_dir(&self.root)
            .env("HOME", &self.home)
            .env("PATH", std::env::join_paths(dirs).unwrap())
            .env("KONDUCTOR_CANVAS_DIR", &self.page)
            .env("KONDUCTOR_FAKE_SCRIPT", &self.script)
            .env_remove("NO_COLOR")
            .env_remove("KONDUCTOR_LOG")
            .stdin(Stdio::null());
        for var in self.sink.env_vars() {
            command.env(var.name, var.value);
        }
        command
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command(args).output().expect("spawn konductor")
    }

    /// Starts `flow view hello-plan --harness fake` and reads its launch line.
    fn view(&self) -> View {
        self.view_with(&["flow", "view", "hello-plan", "--harness", "fake"])
    }

    fn view_with(&self, args: &[&str]) -> View {
        self.view_in(&self.root, args)
    }

    /// Starts `flow view` with `dir` as the working folder.
    fn view_in(&self, dir: &Path, args: &[&str]) -> View {
        self.view_with_env(dir, args, &[])
    }

    /// `view_in` with more environment variables for the program.
    fn view_with_env(&self, dir: &Path, args: &[&str], env: &[(&str, &str)]) -> View {
        let mut child = self
            .command(args)
            .envs(env.iter().copied())
            .current_dir(dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn konductor");
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        // The first line is sent at once. Anything after it is kept, so that a second line fails the test.
        let (extra_tx, extra_rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut lines = BufReader::new(stdout).lines();
            let _ = tx.send(lines.next().and_then(Result::ok));
            for line in lines.map_while(Result::ok) {
                let _ = extra_tx.send(line);
            }
        });
        let line = loop {
            if let Some(status) = child.try_wait().unwrap() {
                let mut err = String::new();
                child
                    .stderr
                    .take()
                    .unwrap()
                    .read_to_string(&mut err)
                    .unwrap();
                panic!("flow view ended early with {status}: {err}");
            }
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(Some(line)) => break line,
                Ok(None) => panic!("flow view printed nothing"),
                Err(_) => {}
            }
        };
        let (address, code) = line
            .split_once("/#")
            .expect("a launch address with a fragment");
        let port: u16 = address
            .strip_prefix("http://127.0.0.1:")
            .unwrap_or_else(|| panic!("not a loopback address: {line}"))
            .parse()
            .unwrap();
        View {
            child,
            port,
            code: code.to_string(),
            line,
            extra: extra_rx,
            token: None,
        }
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        self.clean();
    }
}

struct View {
    child: Child,
    port: u16,
    code: String,
    line: String,
    /// Lines after the first on standard output.
    extra: mpsc::Receiver<String>,
    token: Option<String>,
}

impl View {
    fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<&str>,
    ) -> (u16, Vec<(String, String)>, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut head = format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n",
            self.port
        );
        if method != "GET" {
            head.push_str(&format!(
                "Origin: http://127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
                self.port,
                body.unwrap_or("").len()
            ));
        }
        if let Some(token) = &self.token {
            head.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
        head.push_str("\r\n");
        head.push_str(body.unwrap_or(""));
        stream.write_all(head.as_bytes()).unwrap();
        let mut bytes = Vec::new();
        let _ = stream.read_to_end(&mut bytes);
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
        let mut lines = head.split("\r\n");
        let status = lines
            .next()
            .unwrap()
            .split(' ')
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        let headers = lines
            .filter_map(|l| l.split_once(": "))
            .map(|(n, v)| (n.to_ascii_lowercase(), v.to_string()))
            .collect();
        (status, headers, body.to_string())
    }

    fn sign_in(&mut self) -> serde_json::Value {
        let body = format!("{{\"code\":\"{}\"}}", self.code);
        let (status, _, text) = self.call("POST", "/api/session", Some(&body));
        assert_eq!(status, 200, "{text}");
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        self.token = json["token"].as_str().map(str::to_string);
        json
    }

    /// Ends the server with a signal and gives the exit status.
    fn stop(mut self, signal: &str) -> std::process::ExitStatus {
        let pid = self.child.id().to_string();
        assert!(Command::new("kill")
            .args([&format!("-{signal}"), &pid])
            .status()
            .unwrap()
            .success());
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            assert!(Instant::now() < until, "flow view did not stop");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for View {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn code_of(output: &Output) -> i32 {
    output.status.code().expect("exit code")
}

#[test]
fn view_starts_prints_one_line_answers_the_session_and_ends_on_a_signal() {
    let project = Project::new("start");
    let mut view = project.view();
    assert!(view.line.starts_with("http://127.0.0.1:") && view.line.contains("/#"));
    assert!(view.code.len() >= 32, "a code of at least 128 bits");
    let session = view.sign_in();
    assert_eq!(session["root"], "hello-plan");
    assert_eq!(session["harness"], "fake");
    assert_eq!(session["api_version"], 1);
    // The code works once.
    let again = format!("{{\"code\":\"{}\"}}", view.code);
    assert_eq!(view.call("POST", "/api/session", Some(&again)).0, 401);
    // A run that does not exist, and the loaded workflow.
    let (status, _, body) = view.call("GET", "/api/runs/20261024-0412-a7b3c", None);
    assert_eq!(status, 404, "{body}");
    let (status, _, body) = view.call("GET", "/api/workflow", None);
    assert_eq!(status, 200);
    assert!(body.contains("\"name\":\"hello-plan\""));
    // The page carries the policy header.
    let (status, headers, _) = view.call("GET", "/", None);
    assert_eq!(status, 200);
    let policy = headers
        .iter()
        .find(|(n, _)| n == "content-security-policy")
        .unwrap();
    assert!(policy.1.contains("frame-ancestors 'none'"));
    // The launch code is nowhere in the process list.
    let ps = Command::new("ps").args(["-eo", "args"]).output().unwrap();
    assert!(!String::from_utf8_lossy(&ps.stdout).contains(&view.code));
    // The server holds nothing in the project until a run starts.
    assert!(!project.root.join(".konductor/runs").exists());
    let extra = view.extra.try_recv();
    let status = view.stop("TERM");
    assert_eq!(status.code(), Some(0));
    assert!(extra.is_err(), "only one line on stdout: {extra:?}");
}

#[test]
fn view_ends_with_status_0_on_the_interrupt_signal() {
    let project = Project::new("int");
    let view = project.view();
    assert_eq!(view.stop("INT").code(), Some(0));
}

#[test]
fn view_ends_with_status_0_when_the_terminal_hangs_up() {
    let project = Project::new("hup");
    let view = project.view();
    assert_eq!(view.stop("HUP").code(), Some(0));
}

#[test]
fn a_run_of_an_untrusted_workflow_is_refused_and_a_trusted_one_runs_to_the_end() {
    let project = Project::new("run");
    let mut view = project.view();
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 409, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["code"], "trust_required");
    assert!(json["fix"]
        .as_str()
        .unwrap()
        .contains("`konductor flow trust hello-plan`"));

    // The command that the answer names records the trust, and the next run goes.
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    let run = loop {
        let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            break json["run"].clone();
        }
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(run["status"], "passed", "{run}");
    assert_eq!(run["harness"], "fake");
    // The run state is where `flow run` keeps it, and git ignores it.
    assert!(project
        .root
        .join(format!(".konductor/runs/{run_id}/state.json"))
        .is_file());
    let ignore = std::fs::read_to_string(project.root.join(".konductor/.gitignore")).unwrap();
    assert!(ignore.lines().any(|l| l == "runs/"));
    // A save that changes the bytes ends the trust: the next run needs it again.
    let (_, _, loaded) = view.call("GET", "/api/workflow", None);
    let loaded: serde_json::Value = serde_json::from_str(&loaded).unwrap();
    // Even a comment changes the bytes, and any change ends the trust.
    let text = format!(
        "{}# edited in the canvas\n",
        loaded["text"].as_str().unwrap()
    );
    let save = serde_json::json!({"text": text, "base_hash": loaded["hash"]}).to_string();
    let (status, _, body) = view.call("PUT", "/api/workflow", Some(&save));
    assert_eq!(status, 200, "{body}");
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 409, "{body}");
    assert!(body.contains("trust_required"));
}

#[test]
fn a_canvas_run_serves_each_stage_prompt_from_its_file_and_never_logs_it() {
    let project = Project::new("stage-prompt");
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );
    let mut view = project.view_with_env(
        &project.root,
        &["flow", "view", "hello-plan", "--harness", "fake"],
        &[("KONDUCTOR_LOG", "debug")],
    );
    view.sign_in();
    let mut stderr = view.child.stderr.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        let _ = tx.send(text);
    });
    let goal = "{\"params\":{\"goal\":\"Shout PROMPTMARKER7\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let (_, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            assert_eq!(json["run"]["status"], "passed", "{body}");
            break;
        }
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(20));
    }
    let (status, _, body) = view.call(
        "GET",
        &format!("/api/runs/{run_id}/stages/plan/output"),
        None,
    );
    assert_eq!(status, 200, "{body}");
    let output: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(output["records"][0]["kind"], "prompt", "{body}");
    let prompt = output["records"][0]["text"].as_str().unwrap();
    assert!(
        prompt.starts_with("Goal: Shout PROMPTMARKER7\n"),
        "{prompt}"
    );
    for path in [
        "/api/runs".to_string(),
        format!("/api/runs/{run_id}"),
        format!("/api/runs/{run_id}/events"),
    ] {
        let (status, _, body) = view.call("GET", &path, None);
        assert_eq!(status, 200, "{path}: {body}");
        assert!(!body.contains("You are stage"), "{path}: {body}");
    }
    assert_eq!(view.stop("HUP").code(), Some(0));
    let log = rx.recv_timeout(Duration::from_secs(5)).unwrap_or_default();
    assert!(
        !log.contains("PROMPTMARKER7") && !log.contains("You are stage"),
        "{log}"
    );
}

/// The params are judged before trust, so an untrusted workflow with a bad param says what is wrong with the param
/// and not that it needs trust. The entry is handed the result and does not prepare the run again.
#[test]
fn a_bad_param_is_answered_before_trust_on_the_real_entry() {
    let project = Project::new("bad-param");
    let mut view = project.view();
    view.sign_in();
    let undeclared = "{\"params\":{\"goal\":\"g\",\"topic\":\"S3CRETVALUE\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(undeclared));
    assert_eq!(status, 422, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["code"], "bad_params");
    assert!(
        json["error"].as_str().unwrap().contains("`topic`"),
        "{body}"
    );
    assert!(!body.contains("S3CRETVALUE"), "{body}");
    // The same call with a good body reaches the trust question.
    let good = "{\"params\":{\"goal\":\"g\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(good));
    assert_eq!(
        (status, body.contains("trust_required")),
        (409, true),
        "{body}"
    );
}

/// A stage that leaves its declared output behind blocks a canvas run, and what blocked it goes to the log of the
/// server (its standard error) and to the page, as the stage's `detail` next to the reason code.
#[test]
fn a_canvas_run_that_leaves_no_output_logs_the_file_and_tells_the_page_the_detail() {
    let project = Project::new("blocked-output");
    let data =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-engine/examples/hello-data.yml");
    std::fs::write(
        project.root.join(".konductor/workflows/hello-data.yml"),
        std::fs::read_to_string(data).unwrap(),
    )
    .unwrap();
    let script = project.home.join("data-script.json");
    std::fs::write(
        &script,
        format!(
            r#"{{"stages": {{"note": {{"reply": "{SUCCESS}"}}, "summary": {{"reply": "{SUCCESS}"}}}}}}"#
        ),
    )
    .unwrap();
    let trusted = project.run(&["flow", "trust", "hello-data", "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );
    let mut view = project.view_with_env(
        &project.root,
        &["flow", "view", "hello-data", "--harness", "fake"],
        &[("KONDUCTOR_FAKE_SCRIPT", script.to_str().unwrap())],
    );
    view.sign_in();
    let mut stderr = view.child.stderr.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        let _ = tx.send(text);
    });
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"g\"}}"));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    let answer = loop {
        let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            break body;
        }
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(20));
    };
    let run: serde_json::Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(run["run"]["status"], "halted", "{answer}");
    assert_eq!(
        run["run"]["stages"]["note"]["reason"], "OUTPUT_MISSING",
        "{answer}"
    );
    assert_eq!(
        run["run"]["stages"]["note"]["detail"], "NOTE.md: not there",
        "{answer}"
    );
    assert_eq!(view.stop("HUP").code(), Some(0));
    let log = rx.recv_timeout(Duration::from_secs(5)).unwrap_or_default();
    assert!(log.contains("stage note: NOTE.md: not there"), "{log}");
}

/// A run read through the canvas carries its whole goal, and the server's standard error never holds it.
#[test]
fn a_canvas_run_gives_the_page_its_goal_and_keeps_it_out_of_the_log() {
    let project = Project::new("goal");
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );
    let mut view = project.view();
    view.sign_in();
    let mut stderr = view.child.stderr.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        let _ = tx.send(text);
    });
    let goal = "Write the plan for GOAL-7f3kq";
    let start = serde_json::json!({"params": {"goal": goal}}).to_string();
    let (status, _, body) = view.call("POST", "/api/run", Some(&start));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    let run = loop {
        let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            break json["run"].clone();
        }
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(run["status"], "passed", "{run}");
    assert_eq!(run["goal"], goal, "{run}");
    let (status, _, body) = view.call("GET", "/api/runs", None);
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("GOAL-7f3kq"), "{body}");
    assert_eq!(view.stop("HUP").code(), Some(0));
    let log = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("standard error was read to its end");
    assert!(!log.contains("GOAL-7f3kq"), "{log}");
}

/// A canvas run keeps its param values and gives them back through `getRun`, and the server's standard error never
/// holds one: not while the run goes, and not when the kept file cannot be read.
#[test]
fn a_canvas_run_gives_back_its_params_and_keeps_them_out_of_the_log() {
    let project = Project::new("params");
    let workflow = "format: konductor/1\nname: hello-secret\nversion: 0.1.0\nintent:\n  outcome: A note is written.\nparams:\n  token:\n    required: true\nstages:\n  - name: note\n    agent: k-developer\n    prompt: Use {run.token}.\n";
    let (view, rx) = view_of_a_workflow_with_checks(&project, "hello-secret", workflow);
    let start = serde_json::json!({"params": {"goal": "g", "token": "PARAM-z7q2x"}}).to_string();
    let (status, _, body) = view.call("POST", "/api/run", Some(&start));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    let run = loop {
        let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            break json["run"].clone();
        }
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(run["status"], "passed", "{run}");
    assert_eq!(
        run["params"],
        serde_json::json!({"goal": "g", "token": "PARAM-z7q2x"})
    );
    let (status, _, body) = view.call("GET", "/api/runs", None);
    assert_eq!(status, 200, "{body}");
    assert!(!body.contains("PARAM-z7q2x"), "{body}");
    let kept = project
        .root
        .join(format!(".konductor/runs/{run_id}/params.json"));
    std::fs::write(&kept, r#"{"token":"PARAM-z7q2x","n":1}"#).unwrap();
    let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(status, 200, "{body}");
    assert!(!body.contains("PARAM-z7q2x"), "{body}");
    assert_eq!(view.stop("HUP").code(), Some(0));
    let log = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("standard error was read to its end");
    assert!(
        log.contains("the kept params were not read"),
        "the unreadable file is told: {log}"
    );
    assert!(!log.contains("PARAM-z7q2x"), "{log}");
}

/// Starts `flow view` on a project that holds `workflow` as `name`, with the fake harness and a script whose stage
/// `note` writes `NOTE.md`. The workflow is trusted. Standard error is read on a thread, and its text comes on the
/// channel when the server ends.
fn view_of_a_workflow_with_checks(
    project: &Project,
    name: &str,
    workflow: &str,
) -> (View, mpsc::Receiver<String>) {
    view_of_a_workflow_with_checks_after(project, name, workflow, "", None)
}

/// The same, where the first session also has `more` after its `writes`, such as a `wait_for`, and the server has
/// `path` as its `PATH` when one is given.
fn view_of_a_workflow_with_checks_after(
    project: &Project,
    name: &str,
    workflow: &str,
    more: &str,
    path: Option<&Path>,
) -> (View, mpsc::Receiver<String>) {
    std::fs::write(
        project
            .root
            .join(format!(".konductor/workflows/{name}.yml")),
        workflow,
    )
    .unwrap();
    let script = project.home.join("checks-script.json");
    std::fs::write(
        &script,
        format!(
            r#"{{"stages": {{"note": {{"reply": "{SUCCESS}", "writes": [{{"path": "NOTE.md", "content": "text"}}]{more}}}}}}}"#
        ),
    )
    .unwrap();
    let trusted = project.run(&["flow", "trust", name, "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );
    let mut env = vec![("KONDUCTOR_FAKE_SCRIPT", script.to_str().unwrap())];
    if let Some(path) = path {
        env.push(("PATH", path.to_str().unwrap()));
    }
    let mut view = project.view_with_env(
        &project.root,
        &["flow", "view", name, "--harness", "fake"],
        &env,
    );
    view.sign_in();
    let mut stderr = view.child.stderr.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        let _ = tx.send(text);
    });
    (view, rx)
}

fn checks_example() -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../workflow-engine/examples/hello-checks.yml");
    std::fs::read_to_string(path).unwrap()
}

/// A canvas run whose `run` check fails: the check, how it ended and the end of its output go to the log of the server,
/// and to the page as the stage's `detail` next to the reason code.
#[test]
fn a_canvas_run_with_a_failing_check_logs_the_check_and_tells_the_page_the_detail() {
    let project = Project::new("failing-check");
    let workflow = checks_example().replace(
        "run: [test, -s, NOTE.md]",
        r#"run: [sh, -c, 'echo widget-broke; exit 4']"#,
    );
    let (view, rx) = view_of_a_workflow_with_checks(&project, "hello-checks", &workflow);
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"g\"}}"));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    let answer = loop {
        let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            break body;
        }
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(20));
    };
    let run: serde_json::Value = serde_json::from_str(&answer).unwrap();
    assert_eq!(run["run"]["status"], "halted", "{answer}");
    assert_eq!(run["run"]["stages"]["note"]["reason"], "CHECK_FAILED");
    assert_eq!(run["run"]["checks"]["note-exists"], "verified");
    assert_eq!(run["run"]["checks"]["note-has-text"], "deferred");
    assert_eq!(
        run["run"]["stages"]["note"]["detail"], "check note-has-text: exit 4\n  widget-broke",
        "{answer}"
    );
    // A run from the canvas keeps where its workflow was found and a hash of the file, as `flow run` does.
    let state: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(
            project
                .root
                .join(format!(".konductor/runs/{run_id}/state.json")),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(state["scope"], "project", "{state}");
    assert_eq!(
        state["workflow_hash"].as_str().map(str::len),
        Some(64),
        "{state}"
    );
    // It also keeps the exact bytes it hashed, which `GET /api/runs/{id}/workflow` gives back.
    assert_eq!(
        std::fs::read_to_string(
            project
                .root
                .join(format!(".konductor/runs/{run_id}/workflow.yml"))
        )
        .unwrap(),
        workflow
    );
    let (status, _, kept) = view.call("GET", &format!("/api/runs/{run_id}/workflow"), None);
    assert_eq!(status, 200, "{kept}");
    let kept: serde_json::Value = serde_json::from_str(&kept).unwrap();
    assert_eq!(kept["text"], workflow.as_str());
    assert_eq!(kept["changed"], false);
    assert_eq!(view.stop("HUP").code(), Some(0));
    let log = rx.recv_timeout(Duration::from_secs(5)).unwrap_or_default();
    assert!(
        log.contains("stage note: check note-has-text: exit 4\n  widget-broke"),
        "{log}"
    );
}

/// The signal that stops the server ends the program of a running check too, and the run reads as halted.
#[test]
fn a_signal_ends_the_program_of_a_running_check_and_the_server_exits_0() {
    let project = Project::new("live-check");
    let pid_file = project.root.join("check.pid");
    let workflow = checks_example().replace(
        "run: [test, -s, NOTE.md]",
        &format!(
            "run: [sh, -c, 'sleep 300 & echo $! > {}; wait']",
            pid_file.display()
        ),
    );
    let (view, _log) = view_of_a_workflow_with_checks(&project, "hello-checks", &workflow);
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"g\"}}"));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    let child = loop {
        if let Some(pid) = std::fs::read_to_string(&pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok())
        {
            break pid;
        }
        assert!(Instant::now() < until, "the check never started");
        std::thread::sleep(Duration::from_millis(25));
    };
    assert!(alive(child));
    assert_eq!(view.stop("INT").code(), Some(0));
    let until = Instant::now() + Duration::from_secs(10);
    while alive(child) {
        assert!(Instant::now() < until, "the check outlived the server");
        std::thread::sleep(Duration::from_millis(25));
    }
    let state = std::fs::read_to_string(
        project
            .root
            .join(format!(".konductor/runs/{run_id}/state.json")),
    )
    .unwrap();
    let state: serde_json::Value = serde_json::from_str(&state).unwrap();
    assert_eq!(state["status"], "halted", "{state}");
    assert_eq!(state["checks"]["note-has-text"], "deferred");
}

/// An empty `stop` file in the run folder, made by hand as `touch` would, ends the program of the check that runs and
/// halts the run for the stop. The server goes on, and the run reads the same through the page.
#[test]
fn a_stop_marker_ends_the_check_of_a_canvas_run_and_the_server_goes_on() {
    let project = Project::new("stop-marker-check");
    let pid_file = project.root.join("check.pid");
    let workflow = checks_example().replace(
        "run: [test, -s, NOTE.md]",
        &format!(
            "run: [sh, -c, 'sleep 300 & echo $! > {}; wait']",
            pid_file.display()
        ),
    );
    let (view, _log) = view_of_a_workflow_with_checks(&project, "hello-checks", &workflow);
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"g\"}}"));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    let child = loop {
        if let Some(pid) = std::fs::read_to_string(&pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok())
        {
            break pid;
        }
        assert!(Instant::now() < until, "the check never started");
        std::thread::sleep(Duration::from_millis(25));
    };
    assert!(alive(child));
    std::fs::write(
        project.root.join(format!(".konductor/runs/{run_id}/stop")),
        "",
    )
    .unwrap();
    let until = Instant::now() + Duration::from_secs(30);
    let run = loop {
        let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            break json["run"].clone();
        }
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(run["status"], "halted", "{run}");
    assert_eq!(run["exit_code"], 1, "{run}");
    assert_eq!(run["stages"]["note"]["reason"], "STOPPED", "{run}");
    assert_eq!(run["checks"]["note-has-text"], "deferred", "{run}");
    let until = Instant::now() + Duration::from_secs(10);
    while alive(child) {
        assert!(Instant::now() < until, "the check outlived the stop");
        std::thread::sleep(Duration::from_millis(25));
    }
    // The server is still there, and a signal ends it as always.
    let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(status, 200, "{body}");
    assert_eq!(view.stop("HUP").code(), Some(0));
}

/// A canvas run of a workflow with a `run` check, on a `PATH` with no `timeout` program, says so in the log of the server
/// before the first check, as `flow run` does.
#[test]
fn a_canvas_run_with_a_run_check_and_no_timeout_program_says_so_in_the_log() {
    let bin_dir = scratch_dir("view-no-timeout-bin");
    let test_program = std::env::split_paths(&std::env::var_os("PATH").expect("PATH"))
        .map(|folder| folder.join("test"))
        .find(|path| path.is_file())
        .expect("test is on PATH");
    std::os::unix::fs::symlink(test_program, bin_dir.join("test")).unwrap();
    let project = Project::new("view-no-timeout");
    let (view, rx) = view_of_a_workflow_with_checks_after(
        &project,
        "hello-checks",
        &checks_example(),
        "",
        Some(&bin_dir),
    );
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"g\"}}"));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let (_, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            assert_eq!(json["run"]["status"], "passed", "{body}");
            break;
        }
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(view.stop("HUP").code(), Some(0));
    let log = rx.recv_timeout(Duration::from_secs(5)).unwrap_or_default();
    assert!(
        log.contains("warning: Neither `timeout` nor `gtimeout` was found on PATH"),
        "{log}"
    );
    std::fs::remove_dir_all(&bin_dir).ok();
}

/// While `flow verify` works, a start from the canvas is refused as `already_running` with no run id, because the lock is
/// held by a verify and there is no run to point the page at.
#[test]
fn a_start_from_the_canvas_is_refused_without_a_run_id_while_a_verify_holds_the_lock() {
    let project = Project::new("verify-lock");
    std::fs::write(
        project.root.join(".konductor/workflows/hello-checks.yml"),
        checks_example(),
    )
    .unwrap();
    let script = project.home.join("verify-script.json");
    std::fs::write(
        &script,
        format!(
            r#"{{"stages": {{"note": {{"reply": "{SUCCESS}", "writes": [{{"path": "NOTE.md", "content": "text"}}]}}}}}}"#
        ),
    )
    .unwrap();
    let trusted = project.run(&["flow", "trust", "hello-checks", "--yes"]);
    assert_eq!(code_of(&trusted), 0);
    let made = project.run(&[
        "flow",
        "run",
        "hello-checks",
        "--harness",
        "fake",
        "--fake-script",
        script.to_str().unwrap(),
    ]);
    assert_eq!(
        code_of(&made),
        0,
        "{}",
        String::from_utf8_lossy(&made.stderr)
    );
    let run_id = std::fs::read_dir(project.root.join(".konductor/runs"))
        .unwrap()
        .map(|e| e.unwrap())
        .find(|e| e.file_type().unwrap().is_dir())
        .unwrap()
        .file_name()
        .to_string_lossy()
        .into_owned();
    // The check now waits, so the verify holds the lock until it is stopped. The change to the file is confirmed again.
    std::fs::write(
        project.root.join(".konductor/workflows/hello-checks.yml"),
        checks_example().replace(
            "run: [test, -s, NOTE.md]",
            "run: [sh, -c, 'echo begun > check-began; sleep 300']",
        ),
    )
    .unwrap();
    let trusted = project.run(&["flow", "trust", "hello-checks", "--yes"]);
    assert_eq!(code_of(&trusted), 0);
    let mut verify = project
        .command(&["flow", "verify", &run_id])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let began = project.root.join("check-began");
    let until = Instant::now() + Duration::from_secs(30);
    while !began.exists() {
        assert!(Instant::now() < until, "the check never began");
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut view = project.view_with_env(
        &project.root,
        &["flow", "view", "hello-checks", "--harness", "fake"],
        &[("KONDUCTOR_FAKE_SCRIPT", script.to_str().unwrap())],
    );
    view.sign_in();
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"g\"}}"));
    assert_eq!(status, 409, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["code"], "already_running", "{body}");
    assert!(json.get("run_id").is_none(), "{body}");
    assert_eq!(
        json["error"],
        "A `konductor flow verify` is checking a finished run. Try again when it ends."
    );
    let _ = Command::new("kill")
        .args(["-INT", &verify.id().to_string()])
        .status();
    let _ = verify.wait();
}

/// A signal that comes while the stage is still in its session keeps its check from starting: the run goes on to the
/// check, which sees the interrupt first and does not run the program.
#[test]
fn a_signal_before_a_check_starts_keeps_its_program_from_starting() {
    let project = Project::new("signal-before-check");
    let fifo = project.root.join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let workflow = checks_example().replace(
        "run: [test, -s, NOTE.md]",
        "run: [sh, -c, 'echo begun > check-began; sleep 300']",
    );
    let more = format!(r#", "wait_for": "{}""#, fifo.display());
    let (mut view, _log) =
        view_of_a_workflow_with_checks_after(&project, "hello-checks", &workflow, &more, None);
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"g\"}}"));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    // The server is told to stop while the session waits on the pipe. It waits for the run, so it has not exited.
    let pid = view.child.id().to_string();
    assert!(Command::new("kill")
        .args(["-INT", &pid])
        .status()
        .unwrap()
        .success());
    // Releasing the session lets the run reach its check, which the interrupt keeps from starting.
    let release = std::thread::spawn(move || std::fs::write(&fifo, "go").unwrap());
    let until = Instant::now() + Duration::from_secs(30);
    let status = loop {
        if let Some(status) = view.child.try_wait().unwrap() {
            break status;
        }
        assert!(Instant::now() < until, "flow view did not stop");
        std::thread::sleep(Duration::from_millis(20));
    };
    release.join().unwrap();
    assert_eq!(status.code(), Some(0));
    assert!(!project.root.join("check-began").exists());
    let state = std::fs::read_to_string(
        project
            .root
            .join(format!(".konductor/runs/{run_id}/state.json")),
    )
    .unwrap();
    let state: serde_json::Value = serde_json::from_str(&state).unwrap();
    assert_eq!(
        state["stages"]["note"]["reason"], "SESSION_FAILED",
        "{state}"
    );
}

/// Whether a process still runs. A zombie that nobody has reaped yet does not count.
fn alive(pid: u32) -> bool {
    let output = Command::new("/bin/ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .expect("run ps");
    let stat = String::from_utf8_lossy(&output.stdout);
    let stat = stat.trim();
    !stat.is_empty() && !stat.starts_with('Z')
}

/// The server writes what the sweep did to the session of an abandoned run, when a run starts over it, to its standard
/// error, as `flow run` does. Here the group is led by a process that is alive with the recorded start time, so the
/// sweep ends it and says so.
#[cfg(target_os = "linux")]
#[test]
fn a_run_over_an_abandoned_group_says_on_standard_error_that_it_ended_it() {
    let project = Project::new("sweep-note");
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(code_of(&trusted), 0);
    let first = project.run(&[
        "flow",
        "run",
        "hello-plan",
        "--goal",
        "Write the plan",
        "--harness",
        "fake",
    ]);
    assert_eq!(
        code_of(&first),
        0,
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let runs = project.root.join(".konductor/runs");
    let old = std::fs::read_dir(&runs)
        .unwrap()
        .filter_map(Result::ok)
        .find(|entry| entry.path().join("state.json").is_file())
        .expect("a run")
        .file_name()
        .to_string_lossy()
        .into_owned();
    let leader = common::Leader::start();
    let path = runs.join(&old).join("state.json");
    let mut state: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    state["status"] = "running".into();
    state["finished_at"] = serde_json::Value::Null;
    state["exit_code"] = serde_json::Value::Null;
    state["stages"]["implement"] = serde_json::json!({"status": "running"});
    state["session_group"] = serde_json::json!({"pgid": leader.pid, "started": leader.started()});
    std::fs::write(&path, serde_json::to_string_pretty(&state).unwrap()).unwrap();

    let mut view = project.view();
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 202, "{body}");
    let until = Instant::now() + Duration::from_secs(30);
    while alive(leader.pid) {
        assert!(Instant::now() < until, "the sweep never ended the leader");
        std::thread::sleep(Duration::from_millis(20));
    }
    let _ = view.child.kill();
    let _ = view.child.wait();
    let mut err = String::new();
    view.child
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut err)
        .unwrap();
    assert!(
        err.contains(&format!(
            "note: Run {old} left a session running in process group {}. It was ended.",
            leader.pid
        )),
        "{err}"
    );
}

/// A real session, not the fake harness: the stand-in `kiro-cli` writes its process id and sleeps. The signal that
/// stops the server must end that session before the server exits, and the run must read as halted.
#[test]
fn a_signal_ends_the_live_session_of_a_run_and_the_server_exits_0() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("live");
    for agent in ["k-architect", "k-developer"] {
        let file = project.root.join(format!(".kiro/agents/{agent}.json"));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(
            &file,
            format!(r#"{{"name":"{agent}","allowedTools":["fs_read","fs_write"]}}"#),
        )
        .unwrap();
    }
    let pid_file = project.programs.join("live-session.pid");
    let program = project.programs.join("kiro-cli");
    std::fs::write(
        &program,
        format!(
            "#!/bin/sh\necho $$ > '{}'\nexec sleep 120\n",
            pid_file.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );

    let mut view = project.view_with(&["flow", "view", "hello-plan", "--harness", "kiro-cli"]);
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(30);
    let session = loop {
        if let Some(pid) = std::fs::read_to_string(&pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok())
        {
            break pid;
        }
        assert!(Instant::now() < until, "the session never started");
        std::thread::sleep(Duration::from_millis(25));
    };
    assert!(alive(session));

    assert_eq!(view.stop("INT").code(), Some(0));
    let until = Instant::now() + Duration::from_secs(10);
    while alive(session) {
        assert!(Instant::now() < until, "the session outlived the server");
        std::thread::sleep(Duration::from_millis(25));
    }
    let state = std::fs::read_to_string(
        project
            .root
            .join(format!(".konductor/runs/{run_id}/state.json")),
    )
    .unwrap();
    let state: serde_json::Value = serde_json::from_str(&state).unwrap();
    assert_eq!(state["status"], "halted", "{state}");
}

/// A real session on a stand-in `kiro-cli` that prints a line and then waits on a pipe. The line reaches the events of
/// the run while the session is still held, so it is read as the session prints it and not when the stage ends.
#[test]
fn a_kiro_session_prints_lines_that_reach_the_events_route_while_the_session_still_runs() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("kiro-lines");
    for agent in ["k-architect", "k-developer"] {
        let file = project.root.join(format!(".kiro/agents/{agent}.json"));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(
            &file,
            format!(r#"{{"name":"{agent}","allowedTools":["fs_read","fs_write"]}}"#),
        )
        .unwrap();
    }
    let fifo = project.programs.join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let mark = project.programs.join("seen-first");
    let program = project.programs.join("kiro-cli");
    std::fs::write(
        &program,
        format!(
            "#!/bin/sh\necho 'Reading the plan.'\nif [ ! -e '{mark}' ]; then touch '{mark}'; read held < '{fifo}'; fi\n\
             echo 'KONDUCTOR_RESULT {{\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}}'\n",
            mark = mark.display(),
            fifo = fifo.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );

    let mut view = project.view_with(&["flow", "view", "hello-plan", "--harness", "kiro-cli"]);
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    // Calls that wait up to 5 seconds for an event, until the line is there. The session is held on the pipe, so the
    // line can only have come while it ran.
    let until = Instant::now() + Duration::from_secs(60);
    let mut after = 0;
    let line = loop {
        let path = format!("/api/runs/{run_id}/events?after={after}&wait=5");
        let (status, _, body) = view.call("GET", &path, None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        after = json["next"].as_u64().unwrap();
        let found = json["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|event| event["type"] == "console")
            .cloned();
        if let Some(event) = found {
            break event;
        }
        assert!(Instant::now() < until, "the line never came: {body}");
    };
    assert_eq!(line["stage"], "plan");
    assert_eq!(line["n"], 1);
    assert_eq!(line["text"], "Reading the plan.");
    let (_, _, running) = view.call("GET", &format!("/api/runs/{run_id}"), None);
    let running: serde_json::Value = serde_json::from_str(&running).unwrap();
    assert_eq!(running["run"]["status"], "running", "{running}");
    // Release the session and let the run end.
    std::fs::write(&fifo, "go").unwrap();
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        let path = format!("/api/runs/{run_id}/events?after={after}&wait=5");
        let (_, _, body) = view.call("GET", &path, None);
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        after = json["next"].as_u64().unwrap();
        if json["finished"] == true {
            break;
        }
        assert!(Instant::now() < until, "the run never ended: {body}");
    }
}

/// The same on a stand-in `claude`: an assistant text of its stream-json output reaches the events of the run while the
/// session is held, and the tool result printed before it never does.
#[test]
fn a_claude_session_streams_its_text_to_the_events_route_while_the_session_still_runs() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("claude-lines");
    for agent in ["k-architect", "k-developer"] {
        let file = project.root.join(format!(".claude/agents/{agent}.md"));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(
            &file,
            format!("---\nname: {agent}\ndescription: x\ntools: Read, Write\n---\nBody.\n"),
        )
        .unwrap();
    }
    let fifo = project.programs.join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let mark = project.programs.join("seen-first");
    let program = project.programs.join("claude");
    std::fs::write(
        &program,
        format!(
            "#!/bin/sh\n\
             echo '{{\"type\":\"user\",\"message\":{{\"content\":[{{\"type\":\"tool_result\",\"content\":\"BODY-MARKER-5\"}}]}}}}'\n\
             echo '{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"text\",\"text\":\"Reading the plan.\"}}]}}}}'\n\
             if [ ! -e '{mark}' ]; then touch '{mark}'; read held < '{fifo}'; fi\n\
             echo '{{\"type\":\"result\",\"is_error\":false,\"result\":\"KONDUCTOR_RESULT {{\\\"status\\\": \\\"success\\\", \\\"outputs\\\": [\\\"PLAN.md\\\"]}}\"}}'\n",
            mark = mark.display(),
            fifo = fifo.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );

    let mut view = project.view_with(&["flow", "view", "hello-plan", "--harness", "claude"]);
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(60);
    let mut after = 0;
    let lines = loop {
        let path = format!("/api/runs/{run_id}/events?after={after}&wait=5");
        let (status, _, body) = view.call("GET", &path, None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        after = json["next"].as_u64().unwrap();
        let found: Vec<serde_json::Value> = json["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|event| event["type"] == "console")
            .cloned()
            .collect();
        if !found.is_empty() {
            break found;
        }
        assert!(Instant::now() < until, "the line never came: {body}");
    };
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert_eq!(lines[0]["stage"], "plan");
    assert_eq!(lines[0]["text"], "Reading the plan.");
    std::fs::write(&fifo, "go").unwrap();
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        let path = format!("/api/runs/{run_id}/events?after={after}&wait=5");
        let (_, _, body) = view.call("GET", &path, None);
        assert!(!body.contains("BODY-MARKER-5"), "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        after = json["next"].as_u64().unwrap();
        if json["finished"] == true {
            break;
        }
        assert!(Instant::now() < until, "the run never ended: {body}");
    }
}

/// A typed message to a stand-in `claude` stage of a run that `flow view` started reaches the session as its next turn
/// while the stage runs, and is kept cleaned in the stage file. The server's standard error never holds the text.
#[test]
fn a_typed_message_reaches_a_claude_stage_and_never_the_server_log() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("claude-typed");
    for agent in ["k-architect", "k-developer"] {
        let file = project.root.join(format!(".claude/agents/{agent}.md"));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(
            &file,
            format!("---\nname: {agent}\ndescription: x\ntools: Read, Write\n---\nBody.\n"),
        )
        .unwrap();
    }
    std::fs::write(
        project.root.join(".konductor/workflows/hello-plan.yml"),
        hello_plan().replace(
            "    agent: k-architect\n",
            "    agent: k-architect\n    typed_input: true\n",
        ),
    )
    .unwrap();
    let fifo = project.programs.join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let mark = project.programs.join("seen-first");
    let got = project.programs.join("got");
    let program = project.programs.join("claude");
    std::fs::write(
        &program,
        format!(
            "#!/bin/sh\n\
             if [ \"$1\" = --version ]; then echo '2.1.300 (Claude Code)'; exit 0; fi\n\
             IFS= read -r prompt\n\
             echo '{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"text\",\"text\":\"Ready.\"}}]}}}}'\n\
             if [ ! -e '{mark}' ]; then\n\
               touch '{mark}'\n\
               read held < '{fifo}'\n\
               echo '{{\"type\":\"result\",\"is_error\":false,\"result\":\"waiting\"}}'\n\
               IFS= read -r typed\n\
               printf '%s\\n' \"$typed\" >> '{got}'\n\
             fi\n\
             echo '{{\"type\":\"result\",\"is_error\":false,\"result\":\"KONDUCTOR_RESULT {{\\\"status\\\": \\\"success\\\", \\\"outputs\\\": [\\\"PLAN.md\\\"]}}\"}}'\n\
             while IFS= read -r rest; do :; done\n",
            mark = mark.display(),
            fifo = fifo.display(),
            got = got.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );

    let mut view = project.view_with(&["flow", "view", "hello-plan", "--harness", "claude"]);
    let mut server_err = view.child.stderr.take().unwrap();
    let server_log = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = server_err.read_to_string(&mut text);
        text
    });
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let input = format!("/api/runs/{run_id}/stages/plan/input");
    let until = Instant::now() + Duration::from_secs(60);
    let stage = loop {
        let (_, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        let stage = json["run"]["stages"]["plan"].clone();
        if stage["input_open"] == true {
            break stage;
        }
        assert!(Instant::now() < until, "the stage never took input: {body}");
        std::thread::sleep(Duration::from_millis(50));
    };
    assert!(stage["input_ends_at"].as_str().is_some(), "{stage}");
    let secret = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
    let text = format!("TYPED-MARKER-62 also check {secret}");
    let message = serde_json::json!({ "text": text }).to_string();
    let (status, _, body) = view.call("POST", &input, Some(&message));
    assert_eq!(status, 202, "{body}");
    assert_eq!(body, "{\"queued\":0}");
    std::fs::write(&fifo, "go").unwrap();
    let until = Instant::now() + Duration::from_secs(60);
    let mut after = 0;
    let mut events = String::new();
    loop {
        let path = format!("/api/runs/{run_id}/events?after={after}&wait=5");
        let (status, _, body) = view.call("GET", &path, None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        after = json["next"].as_u64().unwrap();
        events.push_str(&body);
        if json["finished"] == true {
            break;
        }
        assert!(Instant::now() < until, "the run never ended: {body}");
    }
    assert!(events.contains("[input] TYPED-MARKER-62"), "{events}");
    assert!(!events.contains(secret), "{events}");
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        let (_, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            break;
        }
        assert!(Instant::now() < until, "the run never ended: {body}");
        std::thread::sleep(Duration::from_millis(50));
    }
    let (status, _, body) = view.call("POST", &input, Some(&message));
    assert_eq!(status, 409, "{body}");
    assert!(!body.contains("TYPED-MARKER-62"), "{body}");
    let got = std::fs::read_to_string(&got).unwrap();
    let line: serde_json::Value = serde_json::from_str(got.trim_end()).unwrap();
    let sent = line["message"]["content"][0]["text"].as_str().unwrap();
    assert!(sent.starts_with(&format!("{text}\n\n")), "{sent}");
    let kept = std::fs::read_to_string(
        project
            .root
            .join(format!(".konductor/runs/{run_id}/stages/0-plan.jsonl")),
    )
    .unwrap();
    assert!(kept.contains("\"input\""), "{kept}");
    assert!(kept.contains("TYPED-MARKER-62"), "{kept}");
    assert!(!kept.contains(secret), "{kept}");
    assert!(view.stop("TERM").success());
    let log = server_log.join().unwrap();
    assert!(!log.contains("TYPED-MARKER-62"), "{log}");
    assert!(!log.contains(secret), "{log}");
    assert!(
        !log.contains("takes typed messages only"),
        "flow view gave the harness no typed input: {log}"
    );
}

/// A session that ignores the terminate signal keeps the first stop waiting. The second signal then runs the default
/// action, so the server dies from it instead of waiting out the grace period.
#[test]
fn a_second_signal_ends_the_server_while_the_first_still_waits_for_a_session() {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::process::ExitStatusExt;
    let project = Project::new("twice");
    for agent in ["k-architect", "k-developer"] {
        let file = project.root.join(format!(".kiro/agents/{agent}.json"));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(
            &file,
            format!(r#"{{"name":"{agent}","allowedTools":["fs_read","fs_write"]}}"#),
        )
        .unwrap();
    }
    let pid_file = project.programs.join("twice-session.pid");
    let program = project.programs.join("kiro-cli");
    std::fs::write(
        &program,
        format!(
            "#!/bin/sh\ntrap '' TERM INT HUP\necho $$ > '{}'\nwhile :; do sleep 1; done\n",
            pid_file.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(code_of(&trusted), 0);

    let mut view = project.view_with(&["flow", "view", "hello-plan", "--harness", "kiro-cli"]);
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 202, "{body}");
    let until = Instant::now() + Duration::from_secs(30);
    let session = loop {
        if let Some(pid) = std::fs::read_to_string(&pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok())
        {
            break pid;
        }
        assert!(Instant::now() < until, "the session never started");
        std::thread::sleep(Duration::from_millis(25));
    };
    // The launcher runs the program under `timeout`, so the stand-in is not the leader of its group.
    let group = Command::new("/bin/ps")
        .args(["-o", "pgid=", "-p", &session.to_string()])
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .unwrap_or_default();
    let pid = view.child.id().to_string();
    let send = |signal: &str| {
        assert!(Command::new("kill")
            .args([&format!("-{signal}"), &pid])
            .status()
            .unwrap()
            .success());
    };
    send("INT");
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        view.child.try_wait().unwrap().is_none(),
        "the server did not wait for the session"
    );
    send("INT");
    let until = Instant::now() + Duration::from_secs(10);
    let status = loop {
        if let Some(status) = view.child.try_wait().unwrap() {
            break status;
        }
        assert!(
            Instant::now() < until,
            "the second signal did not end the server"
        );
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(status.signal(), Some(2), "{status:?}");
    // The session ignores the signals that ended the server, so end its group here.
    if !group.is_empty() {
        let _ = Command::new("kill")
            .args(["-KILL", "--", &format!("-{group}")])
            .status();
    }
    // The line that says the stop has begun tells the truth about a second signal.
    let mut stderr = view.child.stderr.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        let _ = tx.send(text);
    });
    let text = rx.recv_timeout(Duration::from_secs(5)).unwrap_or_default();
    assert!(
        text.contains("A second signal ends this program at once and leaves the session"),
        "{text}"
    );
    assert!(!text.contains("ignored"), "{text}");
}

/// A tool configuration entry that the scan refuses (a link to a folder) names its path in the text of `flow trust`.
/// The canvas never gets that text: a run answers `trust_required` with the generic command, and nothing in the answer
/// holds a path of the machine.
#[test]
fn a_refused_tool_configuration_entry_reaches_the_browser_as_a_plain_trust_required() {
    let project = Project::new("refused-config");
    // Trusted first, so that only the refused entry can be the reason for the answer.
    let trusted = project.run(&["flow", "trust", "hello-plan", "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );
    let target = project.root.join("somewhere");
    std::fs::create_dir_all(&target).unwrap();
    std::os::unix::fs::symlink(&target, project.root.join(".mcp.json")).unwrap();
    let mut view = project.view();
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 409, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["code"], "trust_required");
    assert!(json["fix"]
        .as_str()
        .unwrap()
        .contains("`konductor flow trust hello-plan`"));
    for private in [
        project.root.to_str().unwrap(),
        project.home.to_str().unwrap(),
        ".mcp.json",
        "somewhere",
    ] {
        assert!(
            !body.contains(private),
            "a private path or file name leaked into the trust_required response"
        );
    }
}

#[test]
fn a_workflow_with_errors_still_starts_the_server() {
    let project = Project::new("errors");
    std::fs::write(
        project.root.join(".konductor/workflows/hello-plan.yml"),
        "format: konductor/2\n",
    )
    .unwrap();
    let mut view = project.view();
    view.sign_in();
    let (status, _, body) = view.call("GET", "/api/workflow", None);
    assert_eq!(status, 200);
    assert!(
        body.contains("UNSUPPORTED_FORMAT") && body.contains("MISSING_KEY"),
        "{body}"
    );
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"x\"}}"));
    assert_eq!(status, 422, "{body}");
}

#[test]
fn a_home_that_is_unset_does_not_stop_the_view_and_a_run_needs_trust() {
    let project = Project::new("nohome");
    let mut command = project.command(&["flow", "view", "hello-plan", "--harness", "fake"]);
    command
        .env_remove("HOME")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let port: u16 = line
        .trim()
        .strip_prefix("http://127.0.0.1:")
        .and_then(|r| r.split('/').next())
        .unwrap()
        .parse()
        .unwrap();
    let code = line.trim().split("/#").nth(1).unwrap().to_string();
    let (_keep, extra) = mpsc::channel();
    let mut view = View {
        child,
        port,
        code,
        line,
        extra,
        token: None,
    };
    view.sign_in();
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"x\"}}"));
    assert_eq!(status, 409, "{body}");
    assert!(body.contains("trust_required"));
    // The fix says what is missing, and not a command that would fail without a home folder.
    let fix = serde_json::from_str::<serde_json::Value>(&body).unwrap()["fix"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(fix.contains("HOME") && !fix.contains('`'), "{fix}");
}

#[test]
fn a_workflow_that_is_not_in_a_project_is_refused_a_run_and_never_trusted() {
    let project = Project::new("loose");
    // The workflow lives in the home folder. The working folder is a git repository with no `.konductor` folder, so
    // `flow run` would refuse it.
    let user_folder = project.home.join(".konductor/workflows");
    std::fs::create_dir_all(&user_folder).unwrap();
    std::fs::rename(
        project.root.join(".konductor/workflows/hello-plan.yml"),
        user_folder.join("hello-plan.yml"),
    )
    .unwrap();
    std::fs::remove_dir_all(project.root.join(".konductor")).unwrap();
    std::fs::create_dir_all(project.root.join(".git")).unwrap();
    let flow_run = project.run(&["flow", "run", "hello-plan", "--harness", "fake"]);
    assert_eq!(code_of(&flow_run), 64, "flow run refuses it first");
    let mut view = project.view();
    view.sign_in();
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"x\"}}"));
    assert_eq!(status, 409, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["code"], "trust_required");
    let fix = json["fix"].as_str().unwrap();
    assert!(fix.contains("project") && !fix.contains('`'), "{fix}");
    // Nothing ran, and nothing was made in the working folder.
    assert!(!project.root.join(".konductor").exists());
}

/// A child that is killed when the test ends, so a failed assertion leaves no run behind.
struct Reaped(Child);

impl Drop for Reaped {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Waits for the stand-in `kiro-cli` to write the process id of its session, and removes the file.
fn take_session_pid(file: &Path) -> u32 {
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(pid) = std::fs::read_to_string(file)
            .ok()
            .and_then(|text| text.trim().parse::<u32>().ok())
        {
            std::fs::remove_file(file).unwrap();
            return pid;
        }
        assert!(Instant::now() < until, "the session never started");
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// A view started in a folder below the project root keeps its run lock, its run state and its sessions in the project
/// root, where `flow run` keeps them. So a `flow run` at the root and a run from the canvas contend for one lock, and
/// no second `.konductor/runs` appears below.
#[test]
fn a_view_started_below_the_project_root_keeps_lock_state_and_sessions_in_the_root() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("below");
    // A git checkout with `.konductor/` at its top, and a folder below it that has none. The workflow is the user's
    // own, because a view looks for its file in the working folder and then in the home folder only.
    std::fs::create_dir_all(project.root.join(".git")).unwrap();
    let below = project.root.join("packages/app");
    std::fs::create_dir_all(&below).unwrap();
    std::fs::create_dir_all(project.home.join(".konductor/workflows")).unwrap();
    std::fs::rename(
        project.root.join(".konductor/workflows/hello-plan.yml"),
        project.home.join(".konductor/workflows/hello-plan.yml"),
    )
    .unwrap();
    for agent in ["k-architect", "k-developer"] {
        let file = project.root.join(format!(".kiro/agents/{agent}.json"));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(
            &file,
            format!(r#"{{"name":"{agent}","allowedTools":["fs_read","fs_write"]}}"#),
        )
        .unwrap();
    }
    let session_pid = project.programs.join("below-session.pid");
    let session_dir = project.programs.join("below-session.dir");
    let program = project.programs.join("kiro-cli");
    std::fs::write(
        &program,
        format!(
            "#!/bin/sh\npwd -P > '{}'\necho $$ > '{}'\nexec sleep 120\n",
            session_dir.display(),
            session_pid.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    // The trust question is asked from the folder the view starts in, and its answer must be the one a run uses.
    let trusted = project
        .command(&["flow", "trust", "hello-plan", "--yes"])
        .current_dir(&below)
        .output()
        .unwrap();
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );

    let mut view = project.view_in(
        &below,
        &["flow", "view", "hello-plan", "--harness", "kiro-cli"],
    );
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";

    // A `flow run` at the root holds the root lock, so the view answers `already_running`.
    let mut flow_run = Reaped(
        project
            .command(&[
                "flow",
                "run",
                "hello-plan",
                "--harness",
                "kiro-cli",
                "--goal",
                "Write the plan",
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let first_session = take_session_pid(&session_pid);
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 409, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["code"], "already_running", "{body}");

    // A hard kill leaves a session and a run that reads as running. The next run from the canvas ends them.
    flow_run.0.kill().unwrap();
    flow_run.0.wait().unwrap();
    assert!(Command::new("kill")
        .args(["-9", &first_session.to_string()])
        .status()
        .unwrap()
        .success());
    std::fs::remove_file(&session_dir).unwrap();

    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 202, "{body}");
    let run_id = serde_json::from_str::<serde_json::Value>(&body).unwrap()["run_id"]
        .as_str()
        .unwrap()
        .to_string();
    let session = take_session_pid(&session_pid);
    let root = std::fs::canonicalize(&project.root).unwrap();
    assert_eq!(
        std::fs::read_to_string(&session_dir).unwrap().trim(),
        root.to_str().unwrap(),
        "the session starts in the project root"
    );
    assert!(root.join(".konductor/runs/lock").is_file());
    assert!(root
        .join(format!(".konductor/runs/{run_id}/state.json"))
        .is_file());
    let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(status, 200, "{body}");
    // Nothing of a run was made below the root.
    assert!(!below.join(".konductor").exists());
    assert!(!root.join("packages/.konductor").exists());

    assert_eq!(view.stop("INT").code(), Some(0));
    let until = Instant::now() + Duration::from_secs(10);
    while alive(session) {
        assert!(Instant::now() < until, "the session outlived the server");
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// The project is a git checkout with `.konductor/` at its top, and the view starts in a folder below it.
fn below_the_root(project: &Project) -> PathBuf {
    std::fs::create_dir_all(project.root.join(".git")).unwrap();
    let below = project.root.join("packages/app");
    std::fs::create_dir_all(&below).unwrap();
    below
}

/// `flow run` finds a project workflow from a subfolder, so `flow view` does too, and a save goes to the project.
#[test]
fn a_project_only_workflow_is_found_from_a_subfolder_by_view_as_by_run() {
    let project = Project::new("below-project-only");
    let below = below_the_root(&project);
    let mut view = project.view_in(&below, &["flow", "view", "hello-plan", "--harness", "fake"]);
    view.sign_in();
    let (status, _, body) = view.call("GET", "/api/workflow", None);
    assert_eq!(status, 200, "{body}");
    let loaded: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(loaded["text"], hello_plan().as_str());
    let text = format!("{}# edited below the root\n", hello_plan());
    let save = serde_json::json!({"text": text, "base_hash": loaded["hash"]}).to_string();
    let (status, _, body) = view.call("PUT", "/api/workflow", Some(&save));
    assert_eq!(status, 200, "{body}");
    let saved =
        std::fs::read_to_string(project.root.join(".konductor/workflows/hello-plan.yml")).unwrap();
    assert_eq!(saved, text, "the save goes to the project folder");
    assert!(!below.join(".konductor").exists());
}

/// A project file shadows a home file of the same name under `flow run`. The view shows and runs the project one, and
/// the trust the user recorded for it from the same folder is the trust the run needs.
#[test]
fn a_workflow_in_both_the_project_and_home_resolves_to_the_project_one_and_trusts_the_project_record(
) {
    let project = Project::new("below-both");
    let below = below_the_root(&project);
    std::fs::create_dir_all(project.home.join(".konductor/workflows")).unwrap();
    std::fs::write(
        project.home.join(".konductor/workflows/hello-plan.yml"),
        format!("{}# the home copy\n", hello_plan()),
    )
    .unwrap();
    let trusted = project
        .command(&["flow", "trust", "hello-plan", "--yes"])
        .current_dir(&below)
        .output()
        .unwrap();
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );
    let mut view = project.view_in(&below, &["flow", "view", "hello-plan", "--harness", "fake"]);
    view.sign_in();
    let (_, _, body) = view.call("GET", "/api/workflow", None);
    let loaded: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(loaded["text"], hello_plan().as_str(), "the project file");
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(
        status, 202,
        "the project record covers the project file: {body}"
    );
}

/// The variable that sets the launch code is for the browser tests, which run on the `fake` harness. A real harness
/// always gets a code from the random source, so a value left in the environment by habit cannot choose it.
#[test]
fn a_real_harness_ignores_the_launch_code_variable() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("real-code");
    let program = project.programs.join("kiro-cli");
    std::fs::write(&program, "#!/bin/sh\nexec sleep 1\n").unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    let chosen = "chosen-by-the-environment";
    let view = project.view_with_env(
        &project.root,
        &["flow", "view", "hello-plan", "--harness", "kiro-cli"],
        &[("KONDUCTOR_LAUNCH_CODE", chosen)],
    );
    assert_ne!(view.code, chosen);
    assert_eq!(view.code.len(), 64);
    // The fake harness takes it, which is what the browser tests rely on.
    let fake = project.view_with_env(
        &project.root,
        &["flow", "view", "hello-plan", "--harness", "fake"],
        &[("KONDUCTOR_LAUNCH_CODE", chosen)],
    );
    assert_eq!(fake.code, chosen);
}

#[test]
fn usage_errors_exit_64() {
    let project = Project::new("usage");
    for (args, why) in [
        (
            vec!["flow", "view", "library/hello", "--harness", "fake"],
            "a shipped workflow",
        ),
        (
            vec!["flow", "view", "nothing-here", "--harness", "fake"],
            "a missing file",
        ),
        (
            vec!["flow", "view", "hello-plan"],
            "no harness and none installed",
        ),
        (
            vec!["flow", "view", "hello-plan", "--harness", "bogus"],
            "a harness that is not one",
        ),
        (
            vec!["flow", "view", "Bad_Name", "--harness", "fake"],
            "a bad name",
        ),
    ] {
        let output = project.run(&args);
        assert_eq!(
            code_of(&output),
            64,
            "{why}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let output = project.run(&["flow", "view", "library/hello", "--harness", "fake"]);
    assert!(String::from_utf8_lossy(&output.stderr)
        .contains("No built-in workflow named `library/hello`."));
    let output = project.run(&[
        "flow",
        "view",
        "library/k-adversarial-pull-request-review",
        "--harness",
        "fake",
    ]);
    assert_eq!(code_of(&output), 64);
    assert!(String::from_utf8_lossy(&output.stderr)
        .contains("A built-in workflow cannot be the root of a canvas session."));
    // `fake` with no script is a usage error as well.
    let mut command = project.command(&["flow", "view", "hello-plan", "--harness", "fake"]);
    command.env_remove("KONDUCTOR_FAKE_SCRIPT");
    assert_eq!(code_of(&command.output().unwrap()), 64);
}

#[test]
fn a_missing_page_folder_exits_74_and_names_the_variable_and_the_build_command() {
    let project = Project::new("nopage");
    let mut command = project.command(&["flow", "view", "hello-plan", "--harness", "fake"]);
    command.env("KONDUCTOR_CANVAS_DIR", project.root.join("no-such-folder"));
    let output = command.output().unwrap();
    assert_eq!(code_of(&output), 74);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("KONDUCTOR_CANVAS_DIR") && stderr.contains("npm run build"),
        "{stderr}"
    );
}

/// A copy of the binary with a `dist/` next to it, as an install would have, and the command to run it. The page
/// folder variable is not set unless a test sets it.
struct Installed {
    program: PathBuf,
    dist: PathBuf,
}

impl Drop for Installed {
    fn drop(&mut self) {
        if let Some(folder) = self.program.parent() {
            let _ = std::fs::remove_dir_all(folder);
        }
    }
}

impl Installed {
    fn new(project: &Project, label: &str) -> Installed {
        use std::os::unix::fs::PermissionsExt;
        let folder = scratch_dir(&format!("{label}-install"));
        let program = folder.join("konductor");
        std::fs::copy(bin(), &program).unwrap();
        let dist = folder.join("dist");
        std::fs::create_dir_all(dist.join("assets")).unwrap();
        std::fs::write(dist.join("index.html"), "<html></html>").unwrap();
        std::fs::write(dist.join("assets/app.js"), "x").unwrap();
        for (path, mode) in [
            (dist.clone(), 0o755),
            (dist.join("assets"), 0o755),
            (dist.join("index.html"), 0o644),
            (dist.join("assets/app.js"), 0o644),
        ] {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        }
        let _ = project;
        Installed { program, dist }
    }

    fn mode(&self, relative: &str, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        let path = if relative.is_empty() {
            self.dist.clone()
        } else {
            self.dist.join(relative)
        };
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    fn command(&self, project: &Project) -> Command {
        let mut command = Command::new(&self.program);
        command
            .args(["flow", "view", "hello-plan", "--harness", "fake"])
            .current_dir(&project.root)
            .env("HOME", &project.home)
            .env("KONDUCTOR_FAKE_SCRIPT", &project.script)
            .env_remove("KONDUCTOR_CANVAS_DIR")
            .stdin(Stdio::null());
        for var in project.sink.env_vars() {
            command.env(var.name, var.value);
        }
        command
    }

    /// Starts it and gives its first line of output, or its status and error text if it ends first.
    fn start(mut command: Command) -> Result<String, (i32, String)> {
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        // A program that was just written can look busy while another test thread forks, until that fork has done
        // its exec. The open is tried again.
        let mut attempts = 0;
        let mut child = loop {
            match command.spawn() {
                Ok(child) => break child,
                Err(e) if e.raw_os_error() == Some(26) && attempts < 100 => {
                    attempts += 1;
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(e) => panic!("spawn: {e}"),
            }
        };
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        if line.is_empty() {
            let mut error = String::new();
            child
                .stderr
                .take()
                .unwrap()
                .read_to_string(&mut error)
                .unwrap();
            let status = child.wait().unwrap();
            return Err((status.code().unwrap(), error));
        }
        let _ = child.kill();
        let _ = child.wait();
        Ok(line)
    }
}

#[test]
fn a_page_folder_next_to_the_program_that_every_user_can_write_to_is_refused() {
    let project = Project::new("dist");
    let installed = Installed::new(&project, "dist");
    // The folder, a folder in it, the index and another file: each is enough, and none is served.
    for relative in ["", "assets", "index.html", "assets/app.js"] {
        installed.mode(relative, if relative.contains('.') { 0o666 } else { 0o777 });
        let (code, error) = Installed::start(installed.command(&project)).expect_err(relative);
        assert_eq!(code, 74, "{relative}: {error}");
        assert!(
            error.contains("every user") && error.contains("KONDUCTOR_CANVAS_DIR"),
            "{error}"
        );
        installed.mode(relative, if relative.contains('.') { 0o644 } else { 0o755 });
    }
    // A group-writable folder is the normal result of a build with a umask of 002.
    installed.mode("", 0o775);
    installed.mode("index.html", 0o664);
    let line = Installed::start(installed.command(&project)).expect("it starts");
    assert!(line.starts_with("http://127.0.0.1:"), "{line}");
}

#[test]
fn the_page_folder_variable_skips_the_check_of_the_folder_next_to_the_program() {
    let project = Project::new("dist-var");
    let installed = Installed::new(&project, "dist-var");
    installed.mode("", 0o777);
    let mut command = installed.command(&project);
    command.env("KONDUCTOR_CANVAS_DIR", &installed.dist);
    let line = Installed::start(command).expect("a folder that the user names is not checked");
    assert!(line.starts_with("http://127.0.0.1:"), "{line}");
}

#[test]
fn a_workflow_in_the_home_folder_is_refused_a_run_and_the_fix_says_to_use_a_project() {
    let mut project = Project::new("ishome");
    // The working folder is the home folder, which is a git folder: `flow run` would refuse that root.
    // The folder that `Project::new` made for the root is no longer the root, so nothing would remove it.
    let _ = std::fs::remove_dir_all(&project.root);
    project.root = project.home.clone();
    std::fs::create_dir_all(project.home.join(".konductor/workflows")).unwrap();
    std::fs::write(
        project.home.join(".konductor/workflows/hello-plan.yml"),
        hello_plan(),
    )
    .unwrap();
    std::fs::create_dir(project.home.join(".git")).unwrap();
    let mut view = project.view();
    view.sign_in();
    let (status, _, body) = view.call("POST", "/api/run", Some("{\"params\":{\"goal\":\"x\"}}"));
    assert_eq!(status, 409, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["code"], "trust_required");
    let fix = json["fix"].as_str().unwrap();
    assert!(
        fix.contains("home folder") && fix.contains("project") && !fix.contains('`'),
        "{fix}"
    );
}

#[test]
fn the_session_shows_a_project_under_home_with_a_tilde_and_lists_and_opens_a_user_workflow() {
    let mut project = Project::new("yours");
    let _ = std::fs::remove_dir_all(&project.root);
    project.root = project.home.join("work/app");
    std::fs::create_dir_all(project.root.join(".git")).unwrap();
    std::fs::create_dir_all(project.root.join(".konductor/workflows")).unwrap();
    std::fs::write(
        project.root.join(".konductor/workflows/hello-plan.yml"),
        hello_plan(),
    )
    .unwrap();
    std::fs::create_dir_all(project.home.join(".konductor/workflows")).unwrap();
    std::fs::write(
        project.home.join(".konductor/workflows/mine.yml"),
        hello_plan().replace("name: hello-plan", "name: mine"),
    )
    .unwrap();
    let mut view = project.view();
    let session = view.sign_in();
    assert_eq!(session["project_root"], "~/work/app");
    let (status, _, body) = view.call("GET", "/api/workflows", None);
    assert_eq!(status, 200, "{body}");
    let listed: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(
        listed["workflows"],
        serde_json::json!([
            {"name": "hello-plan", "scope": "project", "path": "~/work/app/.konductor/workflows/hello-plan.yml"},
            {"name": "mine", "scope": "user", "path": "~/.konductor/workflows/mine.yml"},
        ])
    );
    let (status, _, body) = view.call("POST", "/api/workflow/open", Some("{\"name\":\"mine\"}"));
    assert_eq!(status, 200, "{body}");
    let (_, _, body) = view.call("GET", "/api/workflow", None);
    assert!(body.contains("\"name\":\"mine\""), "{body}");
}

/// A port that was free a moment ago: bound on port 0, read, dropped.
fn free_port() -> u16 {
    std::net::TcpListener::bind(("127.0.0.1", 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[test]
fn a_named_port_is_the_port_of_the_launch_address_and_a_second_view_on_it_exits_74_naming_it() {
    let project = Project::new("port");
    let port = free_port();
    let port_text = port.to_string();
    let mut view = project.view_with(&[
        "flow",
        "view",
        "hello-plan",
        "--harness",
        "fake",
        "--port",
        &port_text,
    ]);
    assert_eq!(view.port, port);
    assert!(
        view.line.starts_with(&format!("http://127.0.0.1:{port}/#")),
        "{}",
        view.line
    );
    assert_eq!(view.sign_in()["root"], "hello-plan");
    // A second one on the same port ends with 74, says which port, and prints no launch address.
    let second = project.run(&[
        "flow",
        "view",
        "hello-plan",
        "--harness",
        "fake",
        "--port",
        &port_text,
    ]);
    assert_eq!(code_of(&second), 74);
    let stderr = String::from_utf8_lossy(&second.stderr);
    assert!(
        stderr.contains(&format!("127.0.0.1:{port}")) && stderr.contains("Pick another port"),
        "{stderr}"
    );
    assert!(second.stdout.is_empty(), "no launch line");
    // The first server is untouched by the failed second one.
    assert_eq!(view.call("GET", "/api/workflow", None).0, 200);
    assert_eq!(view.stop("TERM").code(), Some(0));
}

#[test]
fn a_port_held_by_another_program_exits_74_and_without_a_port_the_system_picks() {
    let project = Project::new("port-held");
    let holder = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = holder.local_addr().unwrap().port().to_string();
    let output = project.run(&[
        "flow",
        "view",
        "hello-plan",
        "--harness",
        "fake",
        "--port",
        &port,
    ]);
    assert_eq!(
        code_of(&output),
        74,
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stderr).contains(&format!("127.0.0.1:{port}")));
    // Nothing else changes: with no `--port` a free port is picked.
    let view = project.view();
    assert_ne!(view.port.to_string(), port);
    assert_eq!(view.stop("TERM").code(), Some(0));
}

#[test]
fn port_values_that_are_not_a_port_are_usage_errors() {
    let project = Project::new("port-usage");
    for value in ["0", "65536", "-1", "x", ""] {
        let output = project.run(&[
            "flow",
            "view",
            "hello-plan",
            "--harness",
            "fake",
            "--port",
            value,
        ]);
        assert_eq!(code_of(&output), 64, "--port {value:?}");
    }
}

/// `flow view` with the given arguments under `script`, which gives it a pseudo-terminal, so that the
/// trust question can be asked. Standard input and output are the pipes of `script`.
#[cfg(target_os = "linux")]
fn view_under_a_terminal(project: &Project, args: &[&str]) -> Child {
    let inner = project.command(args);
    // `script -e` gives the exit code of the program, and `-f` writes at once.
    let mut line = String::new();
    for part in std::iter::once(inner.get_program()).chain(inner.get_args()) {
        line.push('\'');
        line.push_str(&part.to_string_lossy().replace('\'', "'\\''"));
        line.push_str("' ");
    }
    let mut command = Command::new("script");
    command
        .args(["-qefc", &line, "/dev/null"])
        .current_dir(&project.root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (name, value) in inner.get_envs() {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
    command.spawn().expect("spawn script (util-linux)")
}

/// Reads from the terminal until `needle` has been shown, and returns everything shown so far. Ends at the end of the
/// output as well, so a program that never shows it gives a red test and not a test that waits.
#[cfg(target_os = "linux")]
fn read_until(out: &mut impl Read, needle: &str) -> String {
    let mut shown = Vec::new();
    let mut chunk = [0u8; 256];
    while !String::from_utf8_lossy(&shown).contains(needle) {
        match out.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => shown.extend_from_slice(&chunk[..n]),
        }
    }
    String::from_utf8_lossy(&shown).into_owned()
}

/// Every path under `dir`, as text, so that two listings can be compared. A folder that is not there lists as empty.
#[cfg(target_os = "linux")]
fn tree_of(dir: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(next) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&next) else {
            continue;
        };
        for entry in entries.flatten() {
            found.push(entry.path().display().to_string());
            if entry.path().is_dir() {
                pending.push(entry.path());
            }
        }
    }
    found.sort();
    found
}

/// The question of the trust gate is asked in a terminal, so this one runs the program under `script`.
///
/// First the control: on a free port the question is shown. Then the same command on a held port, with a yes already
/// waiting on its input. The held port must end the command before the question, so the question is not on the screen,
/// the answer is not read, and the trust store is as it was.
#[cfg(target_os = "linux")]
#[test]
fn a_held_port_ends_the_command_before_the_trust_question_and_records_nothing() {
    let project = Project::new("port-before-question");

    // Control: with a port that is free, the question is asked.
    let port = free_port().to_string();
    let mut control = view_under_a_terminal(
        &project,
        &[
            "flow",
            "view",
            "hello-plan",
            "--harness",
            "fake",
            "--port",
            &port,
        ],
    );
    let mut stdin = control.stdin.take().unwrap();
    let mut screen = control.stdout.take().unwrap();
    // One read to the end of the question, which ends in its answer prompt.
    let shown = read_until(&mut screen, "[y/N] ");
    assert!(
        shown.contains("Trust 'hello-plan'"),
        "the control did not show the question, so this test cannot tell: {shown}"
    );
    // A no, so that the control records nothing either. It is typed after the drain window in which the terminal drops
    // what was typed, with a second to spare on a slow runner. The server then starts; ^C on the terminal ends it.
    std::thread::sleep(workflow_adapters::terminal::DRAIN_WINDOW + Duration::from_secs(1));
    stdin.write_all(b"n\n").unwrap();
    let started = read_until(&mut screen, "http://127.0.0.1:");
    assert!(
        started.contains("http://127.0.0.1:"),
        "the control did not start: {started}"
    );
    stdin.write_all(&[3]).unwrap();
    drop(stdin);
    let _ = control.wait();

    // The held port, with a yes waiting before any question is put. If a regression showed the question, the drain
    // would likely drop this yes too and the trust store check would pass anyway, so the prompt check is the main guard.
    let before = tree_of(&project.home.join(".konductor"));
    let holder = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = holder.local_addr().unwrap().port();
    let held_port = port.to_string();
    let mut held = view_under_a_terminal(
        &project,
        &[
            "flow",
            "view",
            "hello-plan",
            "--harness",
            "fake",
            "--port",
            &held_port,
        ],
    );
    held.stdin.take().unwrap().write_all(b"y\n").unwrap();
    let output = held.wait_with_output().unwrap();
    let shown = String::from_utf8_lossy(&output.stdout).into_owned()
        + &String::from_utf8_lossy(&output.stderr);
    assert_eq!(code_of(&output), 74, "{shown}");
    assert!(shown.contains(&format!("127.0.0.1:{port}")), "{shown}");
    assert!(
        !shown.contains("[y/N] "),
        "the trust question was asked first: {shown}"
    );
    assert_eq!(
        tree_of(&project.home.join(".konductor")),
        before,
        "the trust store was changed"
    );
    assert!(
        !project.home.join(".konductor/trust.json").exists(),
        "a trust record was made"
    );
}

/// The trust record of the scratch home, if one was made.
fn trust_record_exists(project: &Project) -> bool {
    project.home.join(".konductor/trust.json").exists()
}

#[test]
fn view_with_no_name_starts_with_nothing_open_and_makes_no_trust_record() {
    let project = Project::new("no-name");
    let mut view = project.view_with(&["flow", "view", "--harness", "fake"]);
    assert!(view.line.starts_with("http://127.0.0.1:") && view.line.contains("/#"));
    let session = view.sign_in();
    // Left out, not null, as `project_root` is left out when there is no project.
    assert!(session.get("root").is_none(), "{session}");
    assert!(session.get("project_root").is_some(), "{session}");
    let (status, _, body) = view.call("GET", "/api/workflow", None);
    assert_eq!(status, 409, "{body}");
    assert!(body.contains("\"code\":\"no_workflow_open\""), "{body}");
    // With nothing open there is no run of the root, and that is an empty list.
    let (status, _, body) = view.call("GET", "/api/runs", None);
    assert_eq!(status, 200, "{body}");
    assert_eq!(body, "{\"runs\":[]}");
    // The workflows of the project are still listed, so the page can offer them.
    let (status, _, body) = view.call("GET", "/api/workflows", None);
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("hello-plan"), "{body}");
    // This view has no terminal, so a question would be skipped here whatever the code did: the test that asks no
    // question under a terminal is the one that checks that. This only shows that nothing is recorded.
    assert_eq!(view.stop("TERM").code(), Some(0));
    assert!(!trust_record_exists(&project));
}

/// `hello-plan` needs a trust question, and with a name `flow view` asks it in a terminal. With no name there is
/// nothing to ask about, so the terminal never shows the question.
#[cfg(target_os = "linux")]
#[test]
fn view_with_no_name_asks_no_trust_question_in_a_terminal() {
    let project = Project::new("no-name-terminal");
    let mut view = view_under_a_terminal(&project, &["flow", "view", "--harness", "fake"]);
    let mut stdin = view.stdin.take().unwrap();
    let mut screen = view.stdout.take().unwrap();
    // A no is already waiting, so a question that is asked gets answered and shows on the screen before the address,
    // and does not hold the test up.
    stdin.write_all(b"no\n").unwrap();
    // The launch address comes with no question before it.
    let shown = read_until(&mut screen, "http://127.0.0.1:");
    assert!(shown.contains("http://127.0.0.1:"), "{shown}");
    assert!(!shown.contains("To confirm, type"), "{shown}");
    stdin.write_all(&[3]).unwrap();
    drop(stdin);
    let _ = view.wait();
    assert!(!trust_record_exists(&project));
}

#[test]
fn view_with_no_name_outside_a_project_says_so_and_still_serves() {
    let project = Project::new("no-name-outside");
    let outside = scratch_dir("no-name-outside-folder");
    // A git top folder bounds the search for a project, so that a `.konductor` folder above the scratch folder,
    // wherever TMPDIR is, cannot make it a project.
    std::fs::create_dir_all(outside.join(".git")).unwrap();
    // A workflow of the user folder is all there is to open outside a project.
    let user_workflows = project.home.join(".konductor/workflows");
    std::fs::create_dir_all(&user_workflows).unwrap();
    std::fs::write(user_workflows.join("hello-plan.yml"), hello_plan()).unwrap();
    let mut view = project.view_in(&outside, &["flow", "view", "--harness", "fake"]);
    let session = view.sign_in();
    assert!(session.get("root").is_none(), "{session}");
    // Nothing is open.
    let (status, _, body) = view.call("GET", "/api/workflow", None);
    assert_eq!(status, 409, "{body}");
    // The page can still ask what there is to open: the user folder, and not the project that is elsewhere.
    let (status, _, body) = view.call("GET", "/api/workflows", None);
    assert_eq!(status, 200, "{body}");
    assert!(
        body.contains("\"name\":\"hello-plan\"") && body.contains("\"scope\":\"user\""),
        "{body}"
    );
    assert!(!body.contains("\"scope\":\"project\""), "{body}");
    // Making a workflow needs a project, and says so with the fix.
    let create = serde_json::json!({"name": "hello-plan", "text": hello_plan()}).to_string();
    let (status, _, body) = view.call("POST", "/api/workflows", Some(&create));
    assert_eq!(status, 409, "{body}");
    assert!(body.contains("\"code\":\"no_project\""), "{body}");
    assert!(body.contains("\"fix\""), "{body}");
    // The note about the missing project is printed, as it is with a name.
    let mut stderr = view.child.stderr.take().unwrap();
    assert_eq!(view.stop("TERM").code(), Some(0));
    let mut text = String::new();
    stderr.read_to_string(&mut text).unwrap();
    assert!(
        text.contains("note: The workflow must be in a project"),
        "{text}"
    );
    let _ = std::fs::remove_dir_all(&outside);
}

/// The trust question is asked at `flow view` only for a named workflow, so a workflow opened later from the page was
/// never asked about. The gate on Run is what covers it: an untrusted workflow opened after the start refuses a run
/// with `trust_required`, and no run state is made.
#[test]
fn a_workflow_opened_after_a_start_with_no_name_still_needs_trust_to_run() {
    let project = Project::new("no-name-open-run");
    let mut view = project.view_with(&["flow", "view", "--harness", "fake"]);
    view.sign_in();
    let goal = "{\"params\":{\"goal\":\"Write the plan\"}}";
    // With nothing open, a run is refused for that, before trust comes into it.
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 409, "{body}");
    assert!(body.contains("\"code\":\"no_workflow_open\""), "{body}");
    // Open the workflow from the page, and run it without any trust record.
    let (status, _, body) = view.call(
        "POST",
        "/api/workflow/open",
        Some("{\"name\":\"hello-plan\"}"),
    );
    assert_eq!(status, 200, "{body}");
    let (status, _, body) = view.call("POST", "/api/run", Some(goal));
    assert_eq!(status, 409, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(json["code"], "trust_required", "{body}");
    assert!(json["fix"]
        .as_str()
        .unwrap()
        .contains("`konductor flow trust hello-plan`"));
    // Nothing ran and nothing was trusted.
    let (status, _, body) = view.call("GET", "/api/runs", None);
    assert_eq!(status, 200, "{body}");
    assert_eq!(body, "{\"runs\":[]}");
    assert!(!project.root.join(".konductor/runs").exists());
    assert!(!trust_record_exists(&project));
    assert_eq!(view.stop("TERM").code(), Some(0));
}

#[test]
fn view_with_a_bad_name_is_still_a_usage_error_and_a_name_still_opens_it() {
    let project = Project::new("no-name-bad");
    let output = project.run(&["flow", "view", "Not A Name", "--harness", "fake"]);
    assert_eq!(code_of(&output), 64);
    let mut view = project.view();
    let session = view.sign_in();
    assert_eq!(session["root"], "hello-plan");
    let (status, _, body) = view.call("GET", "/api/workflow", None);
    assert_eq!(status, 200, "{body}");
    assert_eq!(view.stop("TERM").code(), Some(0));
}

/// A `POST /api/run` of `name`, with a goal and the `objective` that `k-plan` requires.
fn library_run(view: &View, name: &str) -> (u16, serde_json::Value) {
    let params = if name == "library/k-plan" {
        serde_json::json!({"goal": "Plan it", "objective": "A plan"})
    } else {
        serde_json::json!({"goal": "Review it"})
    };
    let body = serde_json::json!({"name": name, "params": params}).to_string();
    let (status, _, text) = view.call("POST", "/api/run", Some(&body));
    (status, serde_json::from_str(&text).unwrap())
}

/// The fake-harness script for every stage of the shipped `library/<stem>`: each stage writes the files it declares
/// and reports them, so the run can pass. `first` is added to the first stage's entry, such as a `wait_for`.
fn write_library_script(project: &Project, stem: &str, first: &str) {
    let text = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../../workflow-engine/library/{stem}.yml")),
    )
    .unwrap();
    let mut stages: Vec<(String, Vec<String>)> = Vec::new();
    let mut in_outputs = false;
    for line in text.lines() {
        if let Some(name) = line.strip_prefix("  - name: ") {
            stages.push((name.trim().to_string(), Vec::new()));
            in_outputs = false;
        } else if line == "    outputs:" {
            in_outputs = true;
        } else if in_outputs && line.starts_with("      ") && !line.starts_with("       ") {
            let path = line.split_once(": ").expect("an output line").1.trim();
            stages.last_mut().unwrap().1.push(path.to_string());
        } else if !line.starts_with("      ") {
            in_outputs = false;
        }
    }
    assert!(!stages.is_empty(), "no stages read from {stem}");
    let mut entries = serde_json::Map::new();
    for (n, (stage, paths)) in stages.iter().enumerate() {
        let result = serde_json::json!({"status": "success", "outputs": paths});
        let mut entry = serde_json::json!({
            "reply": format!("KONDUCTOR_RESULT {result}"),
            "writes": paths.iter().map(|p| serde_json::json!({"path": p, "content": "text"})).collect::<Vec<_>>(),
        });
        if n == 0 && !first.is_empty() {
            let more: serde_json::Value = serde_json::from_str(first).unwrap();
            entry
                .as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
        }
        entries.insert(stage.clone(), entry);
    }
    std::fs::write(
        &project.script,
        serde_json::json!({"stages": entries}).to_string(),
    )
    .unwrap();
}

/// Waits until the run is no longer running, checks that it passed and gives it.
fn passed_run(view: &View, run_id: &str) -> serde_json::Value {
    let run = ended_run(view, run_id);
    assert_eq!(run["status"], "passed", "{run}");
    run
}

/// Waits until the run is no longer running and gives it.
fn ended_run(view: &View, run_id: &str) -> serde_json::Value {
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let (status, _, body) = view.call("GET", &format!("/api/runs/{run_id}"), None);
        assert_eq!(status, 200, "{body}");
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        if json["run"]["status"] != "running" {
            return json["run"].clone();
        }
        assert!(Instant::now() < until, "the run never ended");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A ready Library entry with no `run` check, in a repo with no tool configuration, runs as it ships with no trust,
/// even though the root is a project workflow that is not trusted. The run keeps the shipped bytes and the place.
#[test]
fn a_library_run_needs_no_trust_and_keeps_the_shipped_bytes_and_place() {
    let project = Project::new("library-run");
    write_library_script(&project, "k-code-review-workflow", "");
    let mut view = project.view();
    let session = view.sign_in();
    assert!(session["capabilities"]
        .as_array()
        .unwrap()
        .contains(&serde_json::json!("startLibraryRun")));
    let (status, json) = library_run(&view, "library/k-code-review-workflow");
    assert_eq!(status, 202, "{json}");
    let run_id = json["run_id"].as_str().unwrap().to_string();
    let run = passed_run(&view, &run_id);
    assert_eq!(run["workflow"], "k-code-review-workflow", "{run}");
    let state: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(
            project
                .root
                .join(format!(".konductor/runs/{run_id}/state.json")),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(state["scope"], "shipped", "{state}");
    let (_, _, kept) = view.call("GET", &format!("/api/runs/{run_id}/workflow"), None);
    let kept: serde_json::Value = serde_json::from_str(&kept).unwrap();
    let shipped = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../workflow-engine/library/k-code-review-workflow.yml"),
    )
    .unwrap();
    assert_eq!(kept["text"].as_str(), Some(shipped.as_str()));
    assert_eq!(kept["changed"], false);
    // No file was written for it, and the root is the same.
    assert!(!project
        .root
        .join(".konductor/workflows/k-code-review-workflow.yml")
        .exists());
    let (_, _, loaded) = view.call("GET", "/api/workflow", None);
    assert!(loaded.contains("\"name\":\"hello-plan\""), "{loaded}");
}

/// A Library entry with a `run` check needs trust, and the fix names it as `library/<name>`.
#[test]
fn a_library_run_with_a_run_check_needs_trust_under_its_library_name() {
    let project = Project::new("library-run-check");
    let mut view = project.view();
    view.sign_in();
    let (status, json) = library_run(&view, "library/k-plan");
    assert_eq!(
        (status, json["code"].as_str()),
        (409, Some("trust_required"))
    );
    assert_eq!(
        json["fix"],
        "Run `konductor flow trust library/k-plan` in a terminal in the project folder, then press Run again."
    );
}

/// In a repo with tool configuration every Library run needs trust, and the record `flow trust library/<name>` makes
/// is the one the canvas reads.
#[test]
fn a_library_run_in_a_repo_with_tool_configuration_reads_the_library_trust_record() {
    let project = Project::new("library-run-config");
    write_library_script(&project, "k-code-review-workflow", "");
    std::fs::write(project.root.join(".mcp.json"), "{\"mcpServers\": {}}\n").unwrap();
    let mut view = project.view();
    view.sign_in();
    let name = "library/k-code-review-workflow";
    let (status, json) = library_run(&view, name);
    assert_eq!(
        (status, json["code"].as_str()),
        (409, Some("trust_required"))
    );
    assert_eq!(
        json["fix"],
        format!(
            "Run `konductor flow trust {name}` in a terminal in the project folder, then press Run again."
        )
    );
    let trusted = project.run(&["flow", "trust", name, "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );
    let (status, json) = library_run(&view, name);
    assert_eq!(status, 202, "{json}");
    passed_run(&view, json["run_id"].as_str().unwrap());
}

/// A change to the tool configuration while a trusted Library run waits in its first stage halts the run before its
/// next stage, and the server's log names the trust command with `library/<name>`.
#[test]
fn a_library_run_halted_by_a_tool_configuration_change_names_the_library_trust_command() {
    let project = Project::new("library-run-halt");
    let fifo = project.root.join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let first = serde_json::json!({"wait_for": fifo.to_str().unwrap()}).to_string();
    write_library_script(&project, "k-code-review-workflow", &first);
    std::fs::write(project.root.join(".mcp.json"), "{\"mcpServers\": {}}\n").unwrap();
    let name = "library/k-code-review-workflow";
    let trusted = project.run(&["flow", "trust", name, "--yes"]);
    assert_eq!(
        code_of(&trusted),
        0,
        "{}",
        String::from_utf8_lossy(&trusted.stderr)
    );
    let mut view = project.view();
    view.sign_in();
    let mut stderr = view.child.stderr.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        let _ = tx.send(text);
    });
    let (status, json) = library_run(&view, name);
    assert_eq!(status, 202, "{json}");
    let run_id = json["run_id"].as_str().unwrap().to_string();
    // Opening the pipe for writing returns once the first session has it open, so its check before the session is
    // past. Only then does the configuration change, and the next stage's check sees it.
    let (opened_tx, opened_rx) = mpsc::channel();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    let release = std::thread::spawn(move || {
        let mut pipe = std::fs::OpenOptions::new().write(true).open(&fifo).unwrap();
        opened_tx.send(()).unwrap();
        go_rx.recv().unwrap();
        pipe.write_all(b"go").unwrap();
    });
    opened_rx
        .recv_timeout(Duration::from_secs(30))
        .expect("the first session opened its pipe");
    std::fs::write(
        project.root.join(".mcp.json"),
        "{\"mcpServers\": {\"x\": {\"command\": \"x\"}}}\n",
    )
    .unwrap();
    go_tx.send(()).unwrap();
    release.join().unwrap();
    let run = ended_run(&view, &run_id);
    assert_eq!(run["status"], "halted", "{run}");
    let _ = view.stop("TERM");
    let log = rx.recv_timeout(Duration::from_secs(30)).unwrap();
    assert!(
        log.contains(&format!("run `konductor flow trust {name}`")),
        "{log}"
    );
}
