// SPDX-License-Identifier: Apache-2.0
//
// flow_verify_e2e.rs: drives the REAL compiled binary through `konductor flow verify <run-id>`. A run is made first on
// the `fake` harness, and then its workflow is verified. Every test works in a scratch project with a scratch HOME.
// The trust gate is the one of `flow run`, so a project workflow needs its hash.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_konductor")
}

fn scratch_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "konductor-flow-verify-e2e-{name}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn hello_checks() -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../workflow-engine/examples/hello-checks.yml");
    std::fs::read_to_string(path).expect("read hello-checks.yml")
}

const SUCCESS: &str = r#"KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"NOTE.md\"]}"#;

/// A workflow with one stage and no check.
const BARE: &str = "format: konductor/1\nname: bare\nversion: 0.1.0\nintent:\n  outcome: Say hello\nparams:\n  goal:\n    default: Hello\nstages:\n  - name: say\n    agent: k-architect\n";

/// A script for `hello-checks` whose stage writes `content` to `NOTE.md`.
fn note_script(content: &str) -> String {
    format!(
        r#"{{"stages": {{"note": {{"reply": "{SUCCESS}", "writes": [{{"path": "NOTE.md", "content": "{content}"}}]}}}}}}"#
    )
}

fn bare_script() -> String {
    format!(r#"{{"stages": {{"say": {{"reply": "{SUCCESS}"}}}}}}"#)
}

struct Project {
    root: PathBuf,
    home: PathBuf,
    sink: telemetry_test_sink::TelemetrySink,
}

impl Project {
    fn new(label: &str) -> Project {
        let project = Project {
            root: scratch_dir(&format!("{label}-project")),
            home: scratch_dir(&format!("{label}-home")),
            sink: telemetry_test_sink::TelemetrySink::start(),
        };
        // A git root, so the search for tool configuration stops at the project.
        std::fs::create_dir_all(project.root.join(".git")).unwrap();
        std::fs::create_dir_all(project.root.join(".konductor/workflows")).unwrap();
        project
    }

    fn write(&self, relative: &str, text: &str) {
        let path = self.root.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn write_user(&self, name: &str, text: &str) {
        let path = self.home.join(".konductor/workflows").join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn read(&self, relative: &str) -> String {
        std::fs::read_to_string(self.root.join(relative)).unwrap()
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
            .env_remove("KONDUCTOR_TRUST")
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

    fn hash(&self, name: &str) -> String {
        let output = self.flow(&["check", name, "--json"]);
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        report["trust_hash"].as_str().unwrap().to_string()
    }

    /// Runs `name` on the fake harness with `script` and gives the id of the run.
    fn run(&self, name: &str, script: &str) -> String {
        let before = self.run_ids();
        let output = self.run_output(name, script);
        assert_eq!(exit(&output), 0, "{}", stderr(&output));
        self.new_run(&before)
    }

    /// The one run folder that is not in `before`. The ids end in random letters, so the last one in order is not the
    /// newest.
    fn new_run(&self, before: &[String]) -> String {
        let mut fresh: Vec<String> = self
            .run_ids()
            .into_iter()
            .filter(|id| !before.contains(id))
            .collect();
        assert_eq!(fresh.len(), 1, "{fresh:?}");
        fresh.remove(0)
    }

    fn run_output(&self, name: &str, script: &str) -> Output {
        self.write("script.json", script);
        let path = self.root.join("script.json");
        let hash = self.hash(name);
        self.flow(&[
            "run",
            name,
            "--harness",
            "fake",
            "--fake-script",
            path.to_str().unwrap(),
            "--trust",
            &hash,
        ])
    }

    fn run_ids(&self) -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(self.root.join(".konductor/runs")) else {
            return Vec::new();
        };
        let mut ids: Vec<String> = entries
            .map(|e| e.unwrap())
            .filter(|e| e.file_type().unwrap().is_dir())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        ids.sort();
        ids
    }

    fn state(&self, run_id: &str) -> serde_json::Value {
        serde_json::from_str(&self.read(&format!(".konductor/runs/{run_id}/state.json"))).unwrap()
    }

    /// `flow verify <id>` with the trust hash of `name`.
    fn verify(&self, run_id: &str, name: &str, extra: &[&str]) -> Output {
        let hash = self.hash(name);
        let mut args = vec!["verify", run_id, "--trust", &hash];
        args.extend_from_slice(extra);
        self.flow(&args)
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

fn checks_project(label: &str) -> (Project, String) {
    let project = Project::new(label);
    project.write(".konductor/workflows/hello-checks.yml", &hello_checks());
    let run_id = project.run("hello-checks", &note_script("a note"));
    (project, run_id)
}

// --- results and exit codes ----------------------------------------------------------------------------------------

#[test]
fn the_three_results_and_their_exit_codes() {
    // Passed: every check verified. Nothing else in the run changes.
    let (project, run_id) = checks_project("results");
    // The state before the verify has the checks the run itself verified, so they are made deferred again first.
    let before = project.state(&run_id);
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(
        stdout(&output),
        format!(
            "check note-exists: verified\ncheck note-has-text: verified\nrun {run_id}: passed\n"
        )
    );
    let after = project.state(&run_id);
    for key in ["status", "started_at", "finished_at", "exit_code", "stages"] {
        assert_eq!(before[key], after[key], "{key}");
    }

    // Failed: a check does not pass. It stays deferred, and the exit code is 1.
    std::fs::write(project.root.join("NOTE.md"), "").unwrap();
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert_eq!(
        stdout(&output),
        format!(
            "check note-exists: verified\ncheck note-has-text: failed (exit 1)\nrun {run_id}: failed\n"
        )
    );
    assert!(
        stderr(&output).contains("check note-has-text: exit 1"),
        "{}",
        stderr(&output)
    );
    // The check that was `verified` a moment ago and is not now is named, and the one that still is, is not.
    assert!(
        stderr(&output).contains("note: The check `note-has-text` was `verified`"),
        "{}",
        stderr(&output)
    );
    assert!(
        !stderr(&output).contains("The check `note-exists` was"),
        "{}",
        stderr(&output)
    );
    let after = project.state(&run_id);
    assert_eq!(after["checks"]["note-exists"], "verified");
    assert_eq!(after["checks"]["note-has-text"], "deferred");
    assert_eq!(after["status"], "passed");

    // Unverified: the workflow declares no check, and the exit code is 0.
    let project = Project::new("unverified");
    project.write(".konductor/workflows/bare.yml", BARE);
    let run_id = project.run("bare", &bare_script());
    let output = project.verify(&run_id, "bare", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(stdout(&output), format!("run {run_id}: unverified\n"));
    assert!(
        stderr(&output).contains("declares no check"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn a_verify_adds_no_event() {
    // The events of a run are its stage changes and its end. A verify rewrites the state of the checks only, so the
    // log of the run is the same bytes after it, whether the checks pass or not.
    let (project, run_id) = checks_project("no-event");
    let log = project
        .root
        .join(format!(".konductor/runs/{run_id}/events.jsonl"));
    let before = std::fs::read(&log).expect("the run recorded its events");
    assert!(!before.is_empty());
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(std::fs::read(&log).unwrap(), before);
    std::fs::write(project.root.join("NOTE.md"), "").unwrap();
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert_eq!(std::fs::read(&log).unwrap(), before);
}

#[test]
fn json_holds_the_result_and_each_check() {
    let (project, run_id) = checks_project("json");
    let output = project.verify(&run_id, "hello-checks", &["--json"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let out = stdout(&output);
    assert_eq!(out.lines().count(), 1, "{out}");
    let printed: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(
        printed,
        serde_json::json!({
            "run_id": run_id,
            "workflow": "hello-checks",
            "result": "passed",
            "checks": {"note-exists": "verified", "note-has-text": "verified"},
        })
    );
    std::fs::write(project.root.join("NOTE.md"), "").unwrap();
    let output = project.verify(&run_id, "hello-checks", &["--json"]);
    assert_eq!(exit(&output), 1);
    let printed: serde_json::Value = serde_json::from_str(&stdout(&output)).unwrap();
    assert_eq!(printed["result"], "failed");
    assert_eq!(printed["checks"]["note-has-text"], "failed");
}

// --- usage errors, workflow errors and trust -----------------------------------------------------------------------

#[test]
fn usage_errors_exit_64_and_never_2() {
    let (project, run_id) = checks_project("usage");
    let hash = project.hash("hello-checks");
    let cases: Vec<(&str, Vec<String>)> = vec![
        ("not a run id", vec!["verify".into(), "latest".into()]),
        (
            "no such run",
            vec![
                "verify".into(),
                "20260101-0000-aaaaa".into(),
                "--trust".into(),
                hash.clone(),
            ],
        ),
    ];
    for (label, args) in cases {
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let output = project.flow(&args);
        assert_eq!(exit(&output), 64, "{label}: {}", stderr(&output));
    }
    // A bad id is said to be one, and a good id that no run has is said to be missing.
    let output = project.flow(&["verify", "latest"]);
    assert!(
        stderr(&output).contains("looks like"),
        "{}",
        stderr(&output)
    );
    let output = project.flow(&["verify", "20260101-0000-aaaaa", "--trust", &hash]);
    assert!(
        stderr(&output).contains("There is no run with the id"),
        "{}",
        stderr(&output)
    );
    // The workflow of the run is gone.
    std::fs::remove_file(project.root.join(".konductor/workflows/hello-checks.yml")).unwrap();
    let output = project.flow(&["verify", &run_id, "--trust", &hash]);
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    // A usage error is the CLI's envelope under `--json`.
    let output = project.flow(&["verify", "latest", "--json"]);
    assert_eq!(exit(&output), 64);
    assert!(
        stdout(&output).starts_with("{\"command\":\"flow\",\"error\":"),
        "{}",
        stdout(&output)
    );
}

#[test]
fn a_workflow_with_errors_exits_65_and_an_untrusted_one_exits_77() {
    let (project, run_id) = checks_project("errors-trust");
    // No hash and no terminal: the question cannot be asked.
    let output = project.flow(&["verify", &run_id]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    assert_eq!(stdout(&output), "");
    // A matching hash passes, and one that differs is refused.
    let hash = project.hash("hello-checks");
    let output = project.flow(&["verify", &run_id, "--trust", &hash]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let other = "0".repeat(64);
    let output = project.flow(&["verify", &run_id, "--trust", &other]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    // The environment variable works as the flag does.
    let output = project
        .command(&["flow", "verify", &run_id])
        .env("KONDUCTOR_TRUST", &hash)
        .output()
        .unwrap();
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    // A workflow with errors is exit 65, before any check.
    project.write(
        ".konductor/workflows/hello-checks.yml",
        &hello_checks().replace(
            "done_when: [note-exists, note-has-text]",
            "done_when: [nope]",
        ),
    );
    let output = project.flow(&["verify", &run_id, "--trust", &hash]);
    assert_eq!(exit(&output), 65, "{}", stderr(&output));
}

#[test]
fn an_unrelated_agent_file_does_not_stop_a_verify() {
    // Two files for one agent refuse `flow run`, because the harness could use either. Verify starts no agent.
    let (project, run_id) = checks_project("agents");
    let agent = "---\nname: k-architect\ndescription: d\ntools: Read\n---\nBody\n";
    project.write(".claude/agents/k-architect.md", agent);
    project.write(".claude/agents/team/copy.md", agent);
    let hash = project.hash("hello-checks");
    let output = project.flow(&["verify", &run_id, "--trust", &hash]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let run = project.run_output("hello-checks", &note_script("a note"));
    assert_eq!(exit(&run), 77, "{}", stderr(&run));
}

// --- states that a verify refuses or settles ----------------------------------------------------------------------

impl Project {
    /// Rewrites the state of a run: `change` edits its JSON.
    fn edit_state(&self, run_id: &str, change: impl FnOnce(&mut serde_json::Value)) {
        let path = self
            .root
            .join(format!(".konductor/runs/{run_id}/state.json"));
        let mut state: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        change(&mut state);
        std::fs::write(&path, serde_json::to_string_pretty(&state).unwrap()).unwrap();
    }
}

/// A gate in the file: a verify runs the checks and asks nobody, writes no event, and leaves the trust record as it was.
#[cfg(feature = "preview-slice-5")]
#[test]
fn a_workflow_with_a_gate_verifies_without_asking_and_leaves_the_trust_record_as_it_was() {
    const GATED: &str = "format: konductor/1
name: gated
version: 0.1.0
intent:
  outcome: A note is written after the scope is known.
  accept:
    - id: scope-has-text
      run: [test, -s, SCOPE.md]
    - id: note-exists
      file: NOTE.md
params:
  goal:
    default: Write a note.
stages:
  - name: scope
    human_input: Which part should it touch?
    outputs: { area: SCOPE.md }
  - name: note
    agent: k-architect
    outputs:
      note: NOTE.md
    done_when: [note-exists]
    prompt: Write a note about {scope.area}.
";
    let project = Project::new("gate-verify");
    project.write(".konductor/workflows/gated.yml", GATED);
    // The record of trust exists before the run, so that a change to it shows.
    let trusted = project.flow(&["trust", "gated", "--yes"]);
    assert_eq!(exit(&trusted), 0, "{}", stderr(&trusted));
    let script = format!(
        r#"{{"stages": {{"scope": {{"answers": {{"area": "the cli"}}}}, "note": {{"reply": "{SUCCESS}", "writes": [{{"path": "NOTE.md", "content": "a note"}}]}}}}}}"#
    );
    let run_id = project.run("gated", &script);
    assert_eq!(project.read("SCOPE.md"), "the cli\n");
    let record = project.home.join(".konductor/trust.json");
    let record_before = std::fs::read(&record).expect("a trust record");
    let log = project
        .root
        .join(format!(".konductor/runs/{run_id}/events.jsonl"));
    let events_before = std::fs::read(&log).unwrap();
    let output = project.verify(&run_id, "gated", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(std::fs::read(&log).unwrap(), events_before);
    assert_eq!(std::fs::read(&record).unwrap(), record_before);
    let state = project.state(&run_id);
    assert_eq!(state["stages"]["scope"]["status"], "passed", "{state}");
    assert_eq!(state["checks"]["scope-has-text"], "verified", "{state}");
}

#[test]
fn a_run_of_a_shipped_workflow_is_looked_up_among_the_shipped_ones_and_only_there() {
    let (project, run_id) = checks_project("scope-shipped");
    let shipped = "k-adversarial-pull-request-review";
    project.edit_state(&run_id, |state| {
        state["scope"] = "shipped".into();
        state["workflow"] = shipped.into();
        state["checks"] = serde_json::json!({"report-written": "deferred"});
    });
    // The built-in workflow needs no trust, and its check, a file the run did not leave, does not pass.
    let output = project.flow(&["verify", &run_id]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert_eq!(
        stdout(&output),
        format!(
            "check report-written: failed (adversarial-review-report.md: not there)\nrun {run_id}: failed\n"
        ),
        "{}",
        stderr(&output)
    );
    // A run that was found in a folder is not looked up among the built-in ones, whatever the name.
    project.edit_state(&run_id, |state| state["scope"] = "project".into());
    let output = project.flow(&["verify", &run_id]);
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("is not in the place it was found in"),
        "{}",
        stderr(&output)
    );
}

/// A shipped workflow is trusted under `library/<name>`, the key `flow trust` and `flow run` use, so a verify of one of
/// its runs finds the record that they wrote.
#[test]
fn a_shipped_workflow_that_was_trusted_verifies_without_a_new_question() {
    let (project, run_id) = checks_project("shipped-trust");
    let shipped = "k-adversarial-pull-request-review";
    let reference = format!("library/{shipped}");
    project.edit_state(&run_id, |state| {
        state["scope"] = "shipped".into();
        state["workflow"] = shipped.into();
        state["checks"] = serde_json::json!({"report-written": "deferred"});
    });
    // A tool configuration file makes every workflow in the repository need trust, a built-in one too.
    project.write(".claude/settings.json", "{\"hooks\": {}}");
    let output = project.flow(&["verify", &run_id]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    assert!(
        stderr(&output).contains(&format!("konductor flow trust {reference}")),
        "{}",
        stderr(&output)
    );
    // The trust that the user gives the built-in workflow is the record that the verify looks up. The check itself
    // fails, because the run left no report, so the exit code is the failed result and not the trust refusal.
    assert_eq!(exit(&project.flow(&["trust", &reference, "--yes"])), 0);
    let output = project.flow(&["verify", &run_id]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert!(
        stdout(&output).contains(&format!("run {run_id}: failed")),
        "{}",
        stdout(&output)
    );
    // A changed configuration is another hash, and it asks again.
    project.write(".claude/settings.json", "{\"hooks\": {\"x\": 1}}");
    let output = project.flow(&["verify", &run_id]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
}

#[test]
fn a_run_of_a_place_this_build_does_not_know_is_a_usage_error() {
    let (project, run_id) = checks_project("scope-words");
    project.edit_state(&run_id, |state| state["scope"] = "elsewhere".into());
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("a place this build does not know (elsewhere)"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn a_state_that_names_another_run_is_not_that_run() {
    let (project, run_id) = checks_project("other-id");
    project.edit_state(&run_id, |state| {
        state["run_id"] = "20260101-0000-aaaaa".into()
    });
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("There is no run with the id"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn a_run_that_an_owner_left_running_is_settled_and_then_verified() {
    let (project, run_id) = checks_project("abandoned");
    project.edit_state(&run_id, |state| {
        state["status"] = "running".into();
        state["finished_at"] = serde_json::Value::Null;
        state["exit_code"] = serde_json::Value::Null;
        state["stages"]["note"] = serde_json::json!({"status": "running"});
        // An owner that is gone.
        state["owner"]["pid"] = 4_000_000.into();
    });
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let state = project.state(&run_id);
    assert_eq!(state["status"], "halted", "{state}");
    assert_eq!(state["checks"]["note-has-text"], "verified");
}

#[test]
fn a_run_that_an_owner_left_waiting_is_settled_and_then_verified() {
    let (project, run_id) = checks_project("abandoned-waiting");
    project.edit_state(&run_id, |state| {
        state["status"] = "waiting".into();
        state["finished_at"] = serde_json::Value::Null;
        state["exit_code"] = serde_json::Value::Null;
        state["stages"]["note"] = serde_json::json!({
            "status": "waiting",
            "wait_ends_at": "2026-11-05T13:30:00Z"
        });
        // An owner that is gone.
        state["owner"]["pid"] = 4_000_000.into();
    });
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let state = project.state(&run_id);
    assert_eq!(state["status"], "halted", "{state}");
    assert_eq!(
        state["stages"]["note"]["reason"], "SESSION_FAILED",
        "{state}"
    );
    assert_eq!(state["checks"]["note-has-text"], "verified");
}

#[test]
fn a_missing_program_is_could_not_start() {
    let (project, run_id) = checks_project("could-not-start");
    project.write(
        ".konductor/workflows/hello-checks.yml",
        &hello_checks().replace("[test, -s, NOTE.md]", "[konductor-no-such-program]"),
    );
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert!(
        stdout(&output).contains("check note-has-text: could not start\n"),
        "{}",
        stdout(&output)
    );
    assert!(
        stderr(&output).contains("konductor-no-such-program: program not found"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn a_result_that_cannot_be_kept_is_printed_first_and_then_reported() {
    use std::os::unix::fs::PermissionsExt;
    let (project, run_id) = checks_project("read-only");
    let folder = project.root.join(format!(".konductor/runs/{run_id}"));
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o555)).unwrap();
    let output = project.verify(&run_id, "hello-checks", &[]);
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert!(
        stdout(&output).contains(&format!("run {run_id}: passed")),
        "{}",
        stdout(&output)
    );
    assert!(
        stderr(&output).contains("The result could not be kept in the run"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn a_record_for_the_old_file_does_not_cover_the_file_as_it_is_now() {
    let (project, run_id) = checks_project("stale-record");
    assert_eq!(exit(&project.flow(&["trust", "hello-checks", "--yes"])), 0);
    // The record covers the file as it was, so a verify with no flag goes on.
    assert_eq!(exit(&project.flow(&["verify", &run_id])), 0);
    project.write(
        ".konductor/workflows/hello-checks.yml",
        &hello_checks().replace("[test, -s, NOTE.md]", "[test, -f, NOTE.md]"),
    );
    let output = project.flow(&["verify", &run_id]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("changed since run"),
        "{}",
        stderr(&output)
    );
    assert!(
        stderr(&output).contains("nothing was verified"),
        "{}",
        stderr(&output)
    );
}

// --- the scope and the hash of the run -----------------------------------------------------------------------------

#[test]
fn the_workflow_of_the_run_is_found_where_it_was_found_and_a_change_is_said() {
    let project = Project::new("scope");
    project.write_user("hello-checks.yml", &hello_checks());
    // A user workflow with a `run` check needs its confirmation.
    let hash = project.hash("hello-checks");
    project.write("script.json", &note_script("a note"));
    let script = project.root.join("script.json");
    let output = project.flow(&[
        "run",
        "hello-checks",
        "--harness",
        "fake",
        "--fake-script",
        script.to_str().unwrap(),
        "--trust",
        &hash,
    ]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let run_id = project.run_ids().remove(0);
    assert_eq!(project.state(&run_id)["scope"], "user");
    assert_eq!(
        project.state(&run_id)["workflow_hash"]
            .as_str()
            .unwrap()
            .len(),
        64
    );
    // A project file of the same name, with a check that fails, does not stand in for the user's.
    project.write(
        ".konductor/workflows/hello-checks.yml",
        &hello_checks().replace("[test, -s, NOTE.md]", "[false]"),
    );
    let output = project.flow(&["verify", &run_id, "--trust", &hash]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(
        !stderr(&output).contains("changed since"),
        "{}",
        stderr(&output)
    );
    // The file of the run, edited since, is checked as it is now, and the command says so.
    project.write_user(
        "hello-checks.yml",
        &hello_checks().replace("[test, -s, NOTE.md]", "[test, -f, NOTE.md]"),
    );
    let hash = project.hash_in_home("hello-checks");
    let output = project.flow(&["verify", &run_id, "--trust", &hash]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("changed since run"),
        "{}",
        stderr(&output)
    );
}

impl Project {
    /// The trust hash of the user workflow `name`, with the project file of that name taken away for the look.
    fn hash_in_home(&self, name: &str) -> String {
        let project_file = self.root.join(format!(".konductor/workflows/{name}.yml"));
        let kept = std::fs::read_to_string(&project_file).ok();
        std::fs::remove_file(&project_file).ok();
        let hash = self.hash(name);
        if let Some(text) = kept {
            std::fs::write(&project_file, text).unwrap();
        }
        hash
    }
}

#[test]
fn a_state_with_no_scope_or_hash_is_looked_up_as_a_bare_name_and_says_nothing_of_a_change() {
    let (project, run_id) = checks_project("old-state");
    let path = project
        .root
        .join(format!(".konductor/runs/{run_id}/state.json"));
    let mut state: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    state.as_object_mut().unwrap().remove("scope");
    state.as_object_mut().unwrap().remove("workflow_hash");
    std::fs::write(&path, serde_json::to_string_pretty(&state).unwrap()).unwrap();
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(
        !stderr(&output).contains("changed since"),
        "{}",
        stderr(&output)
    );
}

// --- the state ---------------------------------------------------------------------------------------------------

#[test]
fn verify_updates_only_the_check_states_and_leaves_an_id_the_run_does_not_hold() {
    let (project, run_id) = checks_project("states");
    // A check that the file has now and the run does not hold.
    project.write(
        ".konductor/workflows/hello-checks.yml",
        &hello_checks().replace(
            "  accept:\n",
            "  accept:\n    - id: added\n      file: NOTE.md\n",
        ),
    );
    let before = project.state(&run_id);
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let after = project.state(&run_id);
    assert!(after["checks"].get("added").is_none(), "{after}");
    assert!(
        stderr(&output).contains("The check `added` is not one of run"),
        "{}",
        stderr(&output)
    );
    for key in [
        "status",
        "stages",
        "started_at",
        "finished_at",
        "exit_code",
        "owner",
    ] {
        assert_eq!(before[key], after[key], "{key}");
    }
}

// --- the lock ----------------------------------------------------------------------------------------------------

/// Starts `flow run` of `hello-checks` with its session held on a named pipe, and gives the child and the pipe.
fn run_held_on_a_pipe(project: &Project) -> (Child, PathBuf) {
    let fifo = project.root.join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let script = format!(
        r#"{{"stages": {{"note": {{"reply": "{SUCCESS}", "wait_for": "{}", "writes": [{{"path": "NOTE.md", "content": "a note"}}]}}}}}}"#,
        fifo.display()
    );
    project.write("script.json", &script);
    let hash = project.hash("hello-checks");
    let script_path = project.root.join("script.json");
    let child = project
        .command(&[
            "flow",
            "run",
            "hello-checks",
            "--harness",
            "fake",
            "--fake-script",
            script_path.to_str().unwrap(),
            "--trust",
            &hash,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    (child, fifo)
}

fn wait_for(path: &Path) {
    let until = Instant::now() + Duration::from_secs(30);
    while !path.exists() {
        assert!(Instant::now() < until, "{} was not made", path.display());
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_verify_is_refused_while_a_run_holds_the_lock() {
    let (project, run_id) = checks_project("lock-run");
    let (child, fifo) = run_held_on_a_pipe(&project);
    // The new run makes its folder before it takes the lock, so the test waits until the lock names it.
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let lock =
            std::fs::read_to_string(project.root.join(".konductor/runs/lock")).unwrap_or_default();
        if project
            .run_ids()
            .iter()
            .any(|id| *id != run_id && lock.contains(id.as_str()))
        {
            break;
        }
        assert!(Instant::now() < until, "the second run never took the lock");
        std::thread::sleep(Duration::from_millis(20));
    }
    let output = project.verify(&run_id, "hello-checks", &[]);
    assert_eq!(exit(&output), 75, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("Another run is active"),
        "{}",
        stderr(&output)
    );
    // Release the session so the held run ends.
    let writer = std::thread::spawn(move || std::fs::write(fifo, "go").unwrap());
    let ended = child.wait_with_output().unwrap();
    writer.join().unwrap();
    assert_eq!(exit(&ended), 0, "{}", stderr(&ended));
}

/// Kills a verify that a test started and that is still going when the test ends, so its check does not outlive it.
struct InterruptOnDrop(Option<Child>);

impl Drop for InterruptOnDrop {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            if child.try_wait().ok().flatten().is_none() {
                let _ = Command::new("kill")
                    .args(["-INT", &child.id().to_string()])
                    .status();
                let _ = child.wait();
            }
        }
    }
}

/// Starts `flow verify` on a run of `hello-checks` whose `run` check makes `check-began` and then waits.
fn slow_verify(project: &Project, run_id: &str, name: &str) -> InterruptOnDrop {
    let hash = project.hash(name);
    let child = project
        .command(&["flow", "verify", run_id, "--trust", &hash])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let began = project.root.join("check-began");
    wait_for(&began);
    InterruptOnDrop(Some(child))
}

fn slow_workflow() -> String {
    hello_checks().replace(
        "run: [test, -s, NOTE.md]",
        "run: [sh, -c, 'echo begun > check-began; sleep 300']",
    )
}

#[test]
fn a_run_is_refused_with_75_while_a_verify_holds_the_lock() {
    let (project, run_id) = checks_project("lock-verify");
    project.write(".konductor/workflows/hello-checks.yml", &slow_workflow());
    let mut verify = slow_verify(&project, &run_id, "hello-checks");
    let output = project.run_output("hello-checks", &note_script("a note"));
    assert_eq!(exit(&output), 75, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("A `flow verify` is running"),
        "{}",
        stderr(&output)
    );
    // The refusal names no run, and the lock record says it is a verify's.
    let json = project
        .command(&[
            "flow",
            "run",
            "hello-checks",
            "--harness",
            "fake",
            "--fake-script",
            project.root.join("script.json").to_str().unwrap(),
            "--trust",
            &project.hash("hello-checks"),
            "--json",
        ])
        .output()
        .unwrap();
    assert_eq!(exit(&json), 75);
    let envelope: serde_json::Value = serde_json::from_slice(&json.stdout).unwrap();
    assert_eq!(envelope["code"], "already_running");
    assert!(envelope.get("run_id").is_none(), "{envelope}");
    let lock = std::fs::read_to_string(project.root.join(".konductor/runs/lock")).unwrap();
    assert!(lock.contains("\"kind\":\"verify\""), "{lock}");
    // Ctrl-C ends the verify: the check is stopped, and nothing is written to the run.
    let before = project.state(&run_id);
    let child = verify.0.take().unwrap();
    let _ = Command::new("kill")
        .args(["-INT", &child.id().to_string()])
        .status();
    let ended = child.wait_with_output().unwrap();
    assert_eq!(exit(&ended), 1, "{}", stderr(&ended));
    assert_eq!(project.state(&run_id), before);
    assert!(stderr(&ended).contains("interrupted"), "{}", stderr(&ended));
    // The check that was running says so, and is not one that could not start.
    assert!(
        String::from_utf8_lossy(&ended.stdout).contains("check note-has-text: interrupted\n"),
        "{}",
        String::from_utf8_lossy(&ended.stdout)
    );
}

// --- timeout -----------------------------------------------------------------------------------------------------

fn program_on_path(name: &str) -> PathBuf {
    std::env::split_paths(&std::env::var_os("PATH").expect("PATH"))
        .map(|folder| folder.join(name))
        .find(|path| path.is_file())
        .unwrap_or_else(|| panic!("{name} is not on PATH"))
}

#[test]
fn without_the_timeout_program_a_run_check_is_refused_and_a_file_only_workflow_verifies() {
    let bin_dir = scratch_dir("verify-no-timeout-bin");
    std::os::unix::fs::symlink(program_on_path("test"), bin_dir.join("test")).unwrap();
    let (project, run_id) = checks_project("no-timeout");
    let hash = project.hash("hello-checks");
    let output = project
        .command(&["flow", "verify", &run_id, "--trust", &hash])
        .env("PATH", &bin_dir)
        .output()
        .unwrap();
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert!(stderr(&output).contains("`timeout`"), "{}", stderr(&output));
    // The same run, verified where `timeout` is, still passes: the refusal wrote nothing.
    assert_eq!(exit(&project.verify(&run_id, "hello-checks", &[])), 0);

    // A workflow of `file` checks starts no program.
    project.write(
        ".konductor/workflows/files-only.yml",
        &hello_checks()
            .replace("name: hello-checks", "name: files-only")
            .replace(
                "    - id: note-has-text\n      run: [test, -s, NOTE.md]\n",
                "",
            )
            .replace("[note-exists, note-has-text]", "[note-exists]"),
    );
    let run_id = project.run("files-only", &note_script("a note"));
    let hash = project.hash("files-only");
    let output = project
        .command(&["flow", "verify", &run_id, "--trust", &hash])
        .env("PATH", &bin_dir)
        .output()
        .unwrap();
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    std::fs::remove_dir_all(&bin_dir).ok();
}
