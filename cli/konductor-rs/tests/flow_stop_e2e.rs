// SPDX-License-Identifier: Apache-2.0
//
// flow_stop_e2e.rs: drives the REAL compiled binary through `konductor flow stop` against a run of `konductor flow
// run` on the `fake` harness.
//
// Isolation: every test works in a scratch directory under `std::env::temp_dir()`, with `HOME` set to a scratch
// directory too. A run is kept open by a named pipe, and a run that must not react to a stop request is stopped with
// SIGSTOP, which keeps its lock and reads nothing. No test sleeps to wait for a result: a wait has a deadline and ends
// on the event.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_konductor")
}

fn scratch_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "konductor-flow-stop-e2e-{name}-{}-{}",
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
    std::fs::read_to_string(path).expect("read workflow-engine/examples/hello-plan.yml")
}

const SUCCESS: &str = r#"KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}"#;

/// A project with hello-plan in `.konductor/workflows/`, a home folder, and a sink for telemetry.
struct Project {
    root: PathBuf,
    home: PathBuf,
    sink: telemetry_test_sink::TelemetrySink,
}

impl Project {
    fn new(label: &str) -> Project {
        let root = scratch_dir(&format!("{label}-project"));
        let home = scratch_dir(&format!("{label}-home"));
        let sink = telemetry_test_sink::TelemetrySink::start();
        let project = Project { root, home, sink };
        // A git root, so the search for tool configuration stops at the project and never reaches the folders above it.
        std::fs::create_dir_all(project.root.join(".git")).unwrap();
        project.write(".konductor/workflows/hello-plan.yml", &hello_plan());
        project
    }

    fn write(&self, relative: &str, text: &str) -> PathBuf {
        let path = self.root.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        path
    }

    fn command<S: AsRef<std::ffi::OsStr>>(&self, args: &[S]) -> Command {
        let mut command = Command::new(bin());
        command
            .args(args)
            .current_dir(&self.root)
            .env("HOME", &self.home)
            .env_remove("NO_COLOR")
            .env_remove("KONDUCTOR_LOG")
            .env_remove("KONDUCTOR_FAKE_SCRIPT")
            .stdin(Stdio::null());
        for var in self.sink.env_vars() {
            command.env(var.name, var.value);
        }
        command
    }

    fn flow(&self, args: &[&str]) -> Output {
        let mut full = vec!["flow"];
        full.extend_from_slice(args);
        self.command(&full).output().expect("spawn konductor")
    }

    fn trust_hash(&self, name: &str) -> String {
        let output = self
            .command(&["flow", "check", name, "--json"])
            .output()
            .expect("spawn konductor");
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).expect("json");
        report["trust_hash"]
            .as_str()
            .expect("trust hash")
            .to_string()
    }

    fn state(&self, run_id: &str) -> serde_json::Value {
        let text = std::fs::read_to_string(
            self.root
                .join(format!(".konductor/runs/{run_id}/state.json")),
        )
        .expect("state");
        serde_json::from_str(&text).expect("json")
    }

    fn only_run_id(&self) -> String {
        let mut ids: Vec<String> = std::fs::read_dir(self.root.join(".konductor/runs"))
            .expect("runs folder")
            .map(|e| e.unwrap())
            .filter(|e| e.file_type().unwrap().is_dir())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(ids.len(), 1, "{ids:?}");
        ids.remove(0)
    }

    /// The names in a run folder.
    fn files_of(&self, run_id: &str) -> Vec<String> {
        let mut names: Vec<String> =
            std::fs::read_dir(self.root.join(".konductor/runs").join(run_id))
                .expect("run folder")
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
        names.sort();
        names
    }

    fn has_marker(&self, run_id: &str) -> bool {
        self.root
            .join(format!(".konductor/runs/{run_id}/stop"))
            .symlink_metadata()
            .is_ok()
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.root).ok();
        std::fs::remove_dir_all(&self.home).ok();
    }
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).to_string()
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).to_string()
}

fn exit(output: &Output) -> i32 {
    output.status.code().expect("exit code")
}

/// Starts `flow run hello-plan` with a plan stage that waits on a named pipe, and returns once the run is inside that
/// stage, holding the lock. The returned writer ends the wait: write to it and drop it.
fn start_held_run(project: &Project) -> (std::process::Child, std::fs::File) {
    let fifo = project.root.join("hold");
    let made = Command::new("mkfifo").arg(&fifo).status().expect("mkfifo");
    assert!(made.success());
    let held = format!(
        r#"{{"stages": {{"plan": {{"reply": "{SUCCESS}", "wait_for": "{}"}}, "implement": {{"reply": "{SUCCESS}"}}}}}}"#,
        fifo.display()
    );
    let script = project.write("held.json", &held);
    let mut first = project
        .command(&[
            "flow",
            "run",
            "hello-plan",
            "--harness",
            "fake",
            "--fake-script",
            script.to_str().unwrap(),
        ])
        .env("KONDUCTOR_TRUST", project.trust_hash("hello-plan"))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn the run");
    // Opening the pipe for writing returns once the run opens it to read, which it does inside its first stage, holding
    // the lock. A run that fails before that would leave the open waiting, so it has a deadline.
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = sender.send(std::fs::OpenOptions::new().write(true).open(fifo));
    });
    let Ok(Ok(writer)) = receiver.recv_timeout(Duration::from_secs(60)) else {
        let _ = first.kill();
        panic!(
            "the run did not reach its first stage: {:?}",
            first.wait_with_output()
        );
    };
    (first, writer)
}

/// Waits for the run to end, up to a deadline, and gives its output.
fn wait_for_the_end(mut run: std::process::Child, what: &str) -> Output {
    let until = Instant::now() + Duration::from_secs(60);
    while run.try_wait().expect("wait for the run").is_none() {
        if Instant::now() >= until {
            let _ = run.kill();
            panic!("{what}");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    run.wait_with_output().expect("collect the run")
}

/// Sends a signal to a process, with the `kill` program.
fn signal(name: &str, pid: u32) {
    let sent = Command::new("kill")
        .arg(format!("-{name}"))
        .arg(pid.to_string())
        .status()
        .expect("kill");
    assert!(sent.success());
}

#[test]
fn flow_stop_ends_a_held_run_and_the_run_exits_1() {
    let project = Project::new("ends");
    let (first, writer) = start_held_run(&project);
    let run_id = project.only_run_id();
    let stopped = project.flow(&["stop", &run_id]);
    assert_eq!(exit(&stopped), 0, "{}", stderr(&stopped));
    assert_eq!(
        stdout(&stopped),
        format!(
            "Saved a stop request for run {run_id}.\nThe run's owner ends the session when it sees the request, which can take about 12 seconds.\n"
        )
    );
    // A run that does not look for the marker would wait on the pipe for ever, so the wait has a deadline.
    let ended = wait_for_the_end(first, "the run did not end after `flow stop`");
    drop(writer);
    assert_eq!(exit(&ended), 1, "{}", stderr(&ended));
    assert!(
        stdout(&ended).contains("stage plan: blocked (STOPPED)"),
        "{}",
        stdout(&ended)
    );
    let state = project.state(&run_id);
    assert_eq!(state["status"], "halted");
    assert_eq!(state["stages"]["plan"]["reason"], "STOPPED");
    assert_eq!(state["stages"]["implement"]["status"], "pending");
}

#[test]
fn flow_stop_of_a_finished_run_exits_1_and_makes_no_marker() {
    let project = Project::new("finished");
    let script = project.write(
        "script.json",
        &format!(r#"{{"stages": {{"plan": {{"reply": "{SUCCESS}"}}, "implement": {{"reply": "{SUCCESS}"}}}}}}"#),
    );
    let hash = project.trust_hash("hello-plan");
    let run = project.flow(&[
        "run",
        "hello-plan",
        "--harness",
        "fake",
        "--fake-script",
        script.to_str().unwrap(),
        "--trust",
        &hash,
    ]);
    assert_eq!(exit(&run), 0, "{}", stderr(&run));
    let run_id = project.only_run_id();
    let stopped = project.flow(&["stop", &run_id]);
    assert_eq!(exit(&stopped), 1);
    assert_eq!(stdout(&stopped), "");
    assert_eq!(
        stderr(&stopped),
        format!("konductor flow: Run {run_id} is not running. Its status is passed.\n")
    );
    assert!(!project.has_marker(&run_id));
    let json = project.flow(&["stop", &run_id, "--json"]);
    assert_eq!(exit(&json), 1);
    let envelope: serde_json::Value = serde_json::from_str(&stdout(&json)).expect("json envelope");
    assert_eq!(envelope["command"], "flow");
    assert_eq!(
        envelope["error"],
        format!("Run {run_id} is not running. Its status is passed.")
    );
}

#[test]
fn flow_stop_of_a_bad_or_unknown_id_exits_64() {
    let project = Project::new("bad-id");
    std::fs::create_dir_all(project.root.join(".konductor/runs/20261105-1200-abcde")).unwrap();
    for (id, message) in [
        ("hello", "A run id looks like `20261105-1200-a7b3c`."),
        ("../../etc", "A run id looks like `20261105-1200-a7b3c`."),
        (
            "20261105-1200-zzzzz",
            "There is no run with the id `20261105-1200-zzzzz` in this project.",
        ),
        // The folder is there and holds no state, so it is no run.
        (
            "20261105-1200-abcde",
            "There is no run with the id `20261105-1200-abcde` in this project.",
        ),
    ] {
        let output = project.flow(&["stop", id]);
        assert_eq!(exit(&output), 64, "{id}: {}", stderr(&output));
        assert_eq!(
            stderr(&output),
            format!("konductor flow: {message}\n"),
            "{id}"
        );
        let json = project.flow(&["stop", id, "--json"]);
        assert_eq!(exit(&json), 64, "{id}");
        let envelope: serde_json::Value =
            serde_json::from_str(&stdout(&json)).expect("json envelope");
        assert_eq!(envelope["command"], "flow", "{id}");
        assert_eq!(envelope["error"], message, "{id}");
    }
    assert!(!project.has_marker("20261105-1200-abcde"));
}

#[test]
fn flow_stop_twice_exits_0_both_times() {
    let project = Project::new("twice");
    let (first, writer) = start_held_run(&project);
    let run_id = project.only_run_id();
    // A stopped owner keeps its lock and reads nothing, so both requests find a run that is still running.
    signal("STOP", first.id());
    let one = project.flow(&["stop", &run_id]);
    let two = project.flow(&["stop", &run_id, "--json"]);
    assert_eq!(exit(&one), 0, "{}", stderr(&one));
    assert_eq!(exit(&two), 0, "{}", stderr(&two));
    let envelope: serde_json::Value = serde_json::from_str(&stdout(&two)).expect("json");
    assert_eq!(envelope["run_id"], run_id);
    assert_eq!(envelope["stop"], "requested");
    let files = project.files_of(&run_id);
    assert_eq!(
        files.iter().filter(|name| *name == "stop").count(),
        1,
        "{files:?}"
    );
    assert_eq!(
        std::fs::metadata(project.root.join(format!(".konductor/runs/{run_id}/stop")))
            .unwrap()
            .len(),
        0
    );
    signal("CONT", first.id());
    let ended = wait_for_the_end(first, "the run did not end after its stop request");
    drop(writer);
    assert_eq!(exit(&ended), 1, "{}", stderr(&ended));
}

#[test]
fn flow_stop_of_a_run_whose_owner_is_gone_exits_1() {
    let project = Project::new("gone");
    let (mut first, writer) = start_held_run(&project);
    let run_id = project.only_run_id();
    // SIGKILL: the run gets no chance to end itself, and the kernel gives its lock back.
    first.kill().expect("kill the run");
    first.wait().expect("reap the run");
    drop(writer);
    let stopped = project.flow(&["stop", &run_id]);
    assert_eq!(exit(&stopped), 1);
    assert_eq!(
        stderr(&stopped),
        format!(
            "konductor flow: Run {run_id} is not running: its owner is gone. The next `flow run` or `flow view` ends it.\n"
        )
    );
    assert!(!project.has_marker(&run_id));
    // `flow stop` does not end the run: it still reads running until something settles it.
    assert_eq!(project.state(&run_id)["status"], "running");
}

#[test]
fn flow_stop_of_a_run_while_another_run_holds_the_workspace_exits_1() {
    let project = Project::new("other");
    // Run A holds the lock inside its first stage.
    let (first, writer) = start_held_run(&project);
    let held_id = project.only_run_id();
    // Run B is a copy of the state of run A under another id: its state says running, and the lock names run A.
    let other_id = "20261105-1200-zzzzz";
    assert_ne!(held_id, other_id);
    let state = std::fs::read_to_string(
        project
            .root
            .join(format!(".konductor/runs/{held_id}/state.json")),
    )
    .expect("state of the held run");
    assert!(state.contains(&held_id), "{state}");
    project.write(
        &format!(".konductor/runs/{other_id}/state.json"),
        &state.replace(&held_id, other_id),
    );
    assert_eq!(project.state(other_id)["status"], "running");
    let stopped = project.flow(&["stop", other_id]);
    assert_eq!(exit(&stopped), 1, "{}", stdout(&stopped));
    assert_eq!(
        stderr(&stopped),
        format!(
            "konductor flow: Run {other_id} is not running: its owner is gone, and another run or check holds the workspace.\n"
        )
    );
    assert!(!project.has_marker(other_id));
    assert!(!project.has_marker(&held_id));
    assert_eq!(project.state(other_id)["status"], "running");
    // The run that holds the lock is asked for its own stop, which shows that the lock told the two runs apart.
    let own = project.flow(&["stop", &held_id]);
    assert_eq!(exit(&own), 0, "{}", stderr(&own));
    let ended = wait_for_the_end(first, "the run did not end after `flow stop`");
    drop(writer);
    assert_eq!(exit(&ended), 1, "{}", stderr(&ended));
}

#[test]
fn flow_stop_names_a_folder_it_cannot_write() {
    let project = Project::new("unwritable");
    let (first, writer) = start_held_run(&project);
    let run_id = project.only_run_id();
    signal("STOP", first.id());
    let named = format!(".konductor/runs/{run_id}/stop");

    // A link named `stop` is no marker the owner would see, so the request is refused and the link is left alone.
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(project.root.join("elsewhere"), project.root.join(&named))
            .unwrap();
        let stopped = project.flow(&["stop", &run_id]);
        assert_eq!(exit(&stopped), 1);
        assert_eq!(
            stderr(&stopped),
            format!("konductor flow: {named} is not a regular file\n")
        );
        assert!(!project.root.join("elsewhere").exists());
        std::fs::remove_file(project.root.join(&named)).unwrap();
    }

    // A run folder that cannot be written.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let folder = project.root.join(format!(".konductor/runs/{run_id}"));
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o500)).unwrap();
        let stopped = project.flow(&["stop", &run_id]);
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700)).unwrap();
        // A user that can write anywhere (root) makes the marker, and there is nothing to read.
        if exit(&stopped) != 0 {
            assert_eq!(exit(&stopped), 1);
            let message = stderr(&stopped);
            assert!(
                message.starts_with(&format!("konductor flow: could not make {named}: ")),
                "{message}"
            );
            assert!(
                !message.contains(&*project.root.to_string_lossy()),
                "{message}"
            );
        }
    }

    signal("CONT", first.id());
    // The owner ends the run if a marker was made, and the pipe ends it if not.
    if !project.has_marker(&run_id) {
        let mut writer = writer;
        let _ = writer.write_all(b"go");
    }
    let ended = wait_for_the_end(first, "the run did not end");
    assert!(matches!(exit(&ended), 0 | 1), "{}", stderr(&ended));
}

#[test]
fn flow_stop_follows_the_root_rules_of_flow_verify() {
    let run_id = "20261105-1200-abcde";

    // A project root that is the home folder: exit 77, with the code under `--json`.
    let project = Project::new("root-home");
    let mut at_home = project.command(&["flow", "stop", run_id]);
    at_home.env("HOME", &project.root);
    let output = at_home.output().expect("spawn konductor");
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    let mut at_home_json = project.command(&["flow", "stop", run_id, "--json"]);
    at_home_json.env("HOME", &project.root);
    let output = at_home_json.output().expect("spawn konductor");
    assert_eq!(exit(&output), 77);
    let envelope: serde_json::Value =
        serde_json::from_str(&stdout(&output)).expect("json envelope");
    assert_eq!(envelope["code"], "project_root_is_home");

    // A home folder that is not set: exit 74.
    let mut no_home = project.command(&["flow", "stop", run_id]);
    no_home.env_remove("HOME");
    let output = no_home.output().expect("spawn konductor");
    assert_eq!(exit(&output), 74, "{}", stderr(&output));

    // A git folder with no `.konductor/` in it or above it: exit 64 with the message of `flow verify`.
    let bare = Project::new("root-none");
    std::fs::remove_dir_all(bare.root.join(".konductor")).unwrap();
    let output = bare.flow(&["stop", run_id]);
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert_eq!(
        stderr(&output),
        "konductor flow: no .konductor/ found, run konductor init\n"
    );
    let verify = bare.flow(&["verify", run_id]);
    assert_eq!(stderr(&verify), stderr(&output));
}
