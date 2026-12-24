// SPDX-License-Identifier: Apache-2.0
//
// flow_run_e2e.rs: drives the REAL compiled binary through `konductor flow run` on the `fake` harness, and through
// `konductor init` for the run folder's git-ignore line.
//
// Isolation: every run happens in a scratch directory under `std::env::temp_dir()`, with `HOME` set to a scratch
// directory too. `KONDUCTOR_FAKE_SCRIPT` is removed from the environment unless a test sets it. Telemetry, if a
// command reaches it, goes to a loopback `telemetry_test_sink`. The fake harness runs no agent and needs no network. No
// test sleeps: the one that keeps a run open holds it on a named pipe.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;
use std::time::Duration;

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_konductor")
}

fn scratch_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "konductor-flow-run-e2e-{name}-{}-{}",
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

/// A script whose stages all reply with a valid success line.
fn passing_script() -> String {
    format!(
        r#"{{"stages": {{"plan": {{"reply": "Wrote it.\n{SUCCESS}", "duration_ms": 1500}},
            "implement": {{"reply": "{SUCCESS}"}}}}}}"#
    )
}

/// A project with hello-plan in `.konductor/workflows/`, a home folder, and a script.
struct Project {
    root: PathBuf,
    home: PathBuf,
    sink: telemetry_test_sink::TelemetrySink,
}

impl Project {
    fn new(label: &str) -> Project {
        let project = Project::bare(label);
        // A git root, so the search for tool configuration stops at the project and never reaches the folders above
        // it, which belong to the machine running the test.
        std::fs::create_dir_all(project.root.join(".git")).unwrap();
        project.write(".konductor/workflows/hello-plan.yml", &hello_plan());
        project
    }

    fn bare(label: &str) -> Project {
        let root = scratch_dir(&format!("{label}-project"));
        let home = scratch_dir(&format!("{label}-home"));
        let sink = telemetry_test_sink::TelemetrySink::start();
        Project { root, home, sink }
    }

    fn write(&self, relative: &str, text: &str) -> PathBuf {
        let path = self.root.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        path
    }

    fn read(&self, relative: &str) -> String {
        std::fs::read_to_string(self.root.join(relative))
            .unwrap_or_else(|e| panic!("{relative}: {e}"))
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

    /// Runs `konductor flow <args>`. A `run` is given the trust hash of its workflow, since these tests are about the
    /// run and not the trust gate (`flow_trust_e2e.rs` covers that). A test that passes `--trust` itself keeps it.
    fn flow(&self, args: &[&str]) -> Output {
        let mut full = vec!["flow".to_string()];
        full.extend(args.iter().map(|a| a.to_string()));
        if args.first() == Some(&"run") && !args.contains(&"--trust") {
            if let Some(hash) = args.get(1).and_then(|name| self.trust_hash(name)) {
                full.push("--trust".to_string());
                full.push(hash);
            }
        }
        self.command(&full).output().expect("spawn konductor")
    }

    /// The trust hash `flow check` prints for a workflow, or `None` if it prints none.
    fn trust_hash(&self, name: &str) -> Option<String> {
        let output = self
            .command(&["flow", "check", name, "--json"])
            .output()
            .expect("spawn konductor");
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
        Some(report.get("trust_hash")?.as_str()?.to_string())
    }

    /// `flow run hello-plan --harness fake --fake-script <script>`, plus `extra`.
    fn run_with_script(&self, script: &str, extra: &[&str]) -> Output {
        let path = self.write("script.json", script);
        let path = path.to_str().unwrap();
        let mut args = vec![
            "run",
            "hello-plan",
            "--harness",
            "fake",
            "--fake-script",
            path,
        ];
        args.extend_from_slice(extra);
        self.flow(&args)
    }

    /// The only run folder's state, as JSON.
    fn only_state(&self) -> serde_json::Value {
        let runs = self.run_ids();
        assert_eq!(runs.len(), 1, "{runs:?}");
        self.state(&runs[0])
    }

    fn state(&self, run_id: &str) -> serde_json::Value {
        serde_json::from_str(&self.read(&format!(".konductor/runs/{run_id}/state.json")))
            .expect("json")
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

// --- a run that passes, and one that halts -------------------------------------------------------------------------

#[test]
fn hello_plan_passes_on_the_fake_harness() {
    let project = Project::new("pass");
    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let out = stdout(&output);
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(
        lines[..2],
        ["stage plan: passed", "stage implement: passed"]
    );
    let state = project.only_state();
    assert_eq!(
        lines[2],
        format!(
            "run {}: passed (harness: fake, no agent ran)",
            state["run_id"].as_str().unwrap()
        )
    );
    assert_eq!(state["status"], "passed");
    assert_eq!(state["exit_code"], 0);
    assert_eq!(state["harness"], "fake");
    assert_eq!(state["checks"]["plan-exists"], "deferred");
    assert_eq!(state["stages"]["implement"]["status"], "passed");
    let run_id = state["run_id"].as_str().unwrap();
    let pattern = |c: char| c.is_ascii_digit() || c.is_ascii_lowercase();
    assert!(
        run_id.len() == 19 && run_id.chars().all(|c| pattern(c) || c == '-'),
        "{run_id}"
    );
    // The lock file stays, since it is never deleted, but the lock was given back: the next run starts.
    assert!(project.root.join(".konductor/runs/lock").is_file());
    assert_eq!(exit(&project.run_with_script(&passing_script(), &[])), 0);
}

#[test]
fn a_run_leaves_an_events_file_with_a_line_for_each_transition() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("events");
    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let state = project.only_state();
    let path = project.root.join(format!(
        ".konductor/runs/{}/events.jsonl",
        state["run_id"].as_str().unwrap()
    ));
    let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "{mode:o}");
    let lines: Vec<serde_json::Value> = std::fs::read_to_string(&path)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let shape: Vec<(u64, String, String)> = lines
        .iter()
        .map(|line| {
            (
                line["seq"].as_u64().unwrap(),
                format!(
                    "{} {}",
                    line["type"].as_str().unwrap(),
                    line["stage"].as_str().unwrap_or("")
                ),
                line["status"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    let expected: Vec<(u64, String, String)> = [
        (1, "stage_state plan", "running"),
        (2, "stage_state plan", "passed"),
        (3, "stage_state implement", "running"),
        (4, "stage_state implement", "passed"),
        (5, "run_finished ", "passed"),
    ]
    .iter()
    .map(|(n, kind, status)| (*n, kind.to_string(), status.to_string()))
    .collect();
    assert_eq!(shape, expected);
    // The end of the run has the time of the state, and the output of `flow run` has no word of the events.
    assert_eq!(lines[4]["at"], state["finished_at"]);
    assert!(!stdout(&output).contains("events"), "{}", stdout(&output));
}

/// Every file under `dir` that holds `needle`, as paths.
fn files_holding(dir: &Path, needle: &str) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return found;
    };
    for entry in entries.map(|e| e.unwrap()) {
        let path = entry.path();
        if entry.file_type().unwrap().is_dir() {
            found.extend(files_holding(&path, needle));
        } else if String::from_utf8_lossy(&std::fs::read(&path).unwrap()).contains(needle) {
            found.push(path);
        }
    }
    found
}

#[test]
fn each_stage_file_starts_with_its_cleaned_prompt_and_no_log_or_terminal_holds_it() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("stage-prompt");
    let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
    let goal = format!("Shout PROMPTMARKER7 with {key}");
    let script = project.write("script.json", &passing_script());
    let hash = project.trust_hash("hello-plan").expect("trust hash");
    let output = project
        .command(&[
            "flow",
            "run",
            "hello-plan",
            "--harness",
            "fake",
            "--fake-script",
            script.to_str().unwrap(),
            "--goal",
            &goal,
            "--trust",
            &hash,
        ])
        .env("KONDUCTOR_LOG", "debug")
        .output()
        .expect("spawn konductor");
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    for text in [stdout(&output), stderr(&output)] {
        assert!(
            !text.contains("PROMPTMARKER7") && !text.contains("You are stage"),
            "{text}"
        );
    }
    // The invocation log keeps the command line, `--goal` included, so only the text the prompt adds is looked for.
    assert!(!files_holding(&project.home, "argv=").is_empty());
    assert_eq!(
        files_holding(&project.home, "You are stage"),
        Vec::<PathBuf>::new()
    );

    let state = project.only_state();
    let stages = project.root.join(format!(
        ".konductor/runs/{}/stages",
        state["run_id"].as_str().unwrap()
    ));
    let mut elsewhere = files_holding(&project.root, "You are stage");
    elsewhere.retain(|path| !path.starts_with(&stages));
    assert_eq!(elsewhere, Vec::<PathBuf>::new());
    for name in ["0-plan.jsonl", "1-implement.jsonl"] {
        let path = stages.join(name);
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "{mode:o}");
        let text = std::fs::read_to_string(&path).unwrap();
        let first: serde_json::Value = serde_json::from_str(text.lines().next().unwrap()).unwrap();
        assert_eq!(first["kind"], "prompt", "{text}");
        let prompt = first["text"].as_str().unwrap();
        assert!(
            prompt.starts_with("Goal: Shout PROMPTMARKER7 with (not shown)\n"),
            "{prompt}"
        );
        assert!(!text.contains(&key[..8]), "{text}");
    }
}

#[test]
fn a_run_keeps_the_exact_bytes_of_its_workflow_next_to_its_state() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("copy");
    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let state = project.only_state();
    let copy = project.root.join(format!(
        ".konductor/runs/{}/workflow.yml",
        state["run_id"].as_str().unwrap()
    ));
    assert_eq!(std::fs::read_to_string(&copy).unwrap(), hello_plan());
    let mode = std::fs::metadata(&copy).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "{mode:o}");
    assert!(
        !stdout(&output).contains("workflow.yml"),
        "{}",
        stdout(&output)
    );
}

#[test]
fn the_goal_flag_reaches_the_run_and_json_prints_the_state() {
    let project = Project::new("json");
    let output = project.run_with_script(&passing_script(), &["--goal", "Mine.", "--json"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let out = stdout(&output);
    assert_eq!(out.lines().count(), 1, "{out}");
    let printed: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(printed, project.only_state());
    assert_eq!(stderr(&output), "");
}

#[test]
fn the_invocation_log_hides_the_goal_and_param_values() {
    let project = data_project("log-hidden");
    let script = data_script(WRITE_NOTE, WRITE_SUMMARY);
    let output = project.run_data(
        &script,
        &["--goal", "goal-secret", "--param=topic=param-secret"],
    );
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let log = std::fs::read_to_string(project.home.join(".konductor/logs/konductor.log")).unwrap();
    assert!(!log.contains("goal-secret"), "{log}");
    assert!(!log.contains("param-secret"), "{log}");
    assert!(
        log.contains(r#""--goal", "<hidden>", "--param=<hidden>""#),
        "{log}"
    );
}

// --- data between stages ---------------------------------------------------------------------------------------------

fn hello_data() -> String {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-engine/examples/hello-data.yml");
    std::fs::read_to_string(path).expect("read workflow-engine/examples/hello-data.yml")
}

/// A script for `hello-data` whose stages succeed, with the `writes` of each given as JSON.
fn data_script(note_writes: &str, summary_writes: &str) -> String {
    format!(
        r#"{{"stages": {{"note": {{"reply": "{SUCCESS}", "writes": {note_writes}}},
            "summary": {{"reply": "{SUCCESS}", "writes": {summary_writes}}}}}}}"#
    )
}

const WRITE_NOTE: &str = r#"[{"path": "NOTE.md", "content": "a note"}]"#;
const WRITE_SUMMARY: &str = r#"[{"path": "SUMMARY.md", "content": "a summary"}]"#;

impl Project {
    /// `flow run hello-data` on the fake harness with `script`, plus `extra`.
    fn run_data(&self, script: &str, extra: &[&str]) -> Output {
        let path = self.write("script.json", script);
        let path = path.to_str().unwrap();
        let mut args = vec![
            "run",
            "hello-data",
            "--harness",
            "fake",
            "--fake-script",
            path,
        ];
        args.extend_from_slice(extra);
        self.flow(&args)
    }
}

fn data_project(label: &str) -> Project {
    let project = Project::new(label);
    project.write(".konductor/workflows/hello-data.yml", &hello_data());
    project
}

#[test]
fn a_run_with_a_param_and_a_declared_output_passes_and_blocks_without_the_file() {
    let project = data_project("data-run");
    let script = data_script(WRITE_NOTE, WRITE_SUMMARY);
    let output = project.run_data(&script, &["--param", "topic=the CHANGELOG"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(project.root.join("NOTE.md").is_file() && project.root.join("SUMMARY.md").is_file());
    assert_eq!(project.only_state()["status"], "passed");

    // The param is rendered into the prompt of the stage that uses it: a value that fits as a param (30000 four-byte
    // characters) and makes that prompt too long for a command line is a usage error, with the stage named.
    let project = data_project("data-run-long");
    let long = format!("topic={}", "😀".repeat(30_000));
    let output = project.run_data(&script, &["--param", &long]);
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("The prompt of stage `note` has"),
        "{}",
        stderr(&output)
    );
    assert!(project.run_ids().is_empty());

    // The same run in a project where the stage leaves no file behind.
    let project = data_project("data-run-missing");
    let output = project.run_data(&data_script("[]", "[]"), &[]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert_eq!(
        stdout(&output).lines().next(),
        Some("stage note: blocked (OUTPUT_MISSING)")
    );
    let state = project.only_state();
    assert_eq!(state["stages"]["note"]["reason"], "OUTPUT_MISSING");
    assert_eq!(state["stages"]["summary"]["status"], "pending");
}

#[test]
fn a_blocked_output_is_named_on_standard_error_and_kept_on_the_stage() {
    // One case for each way an output can be refused. The stage line is on standard output, and the file that blocked
    // the stage is on standard error and kept as the stage's `detail` in the run state.
    struct Case {
        label: &'static str,
        setup: fn(&Project),
        reason: &'static str,
        said: &'static str,
    }
    let cases = [
        Case {
            label: "not-there",
            setup: |_| {},
            reason: "OUTPUT_MISSING",
            said: "stage note: NOTE.md: not there",
        },
        Case {
            label: "unchanged",
            setup: |project| {
                project.write("NOTE.md", "old");
            },
            reason: "OUTPUT_UNCHANGED",
            said: "stage note: NOTE.md: not changed by the stage",
        },
        Case {
            label: "pipe",
            setup: |project| {
                let status = Command::new("mkfifo")
                    .arg(project.root.join("NOTE.md"))
                    .status()
                    .unwrap();
                assert!(status.success());
            },
            reason: "OUTPUT_MISSING",
            said: "stage note: NOTE.md: is not a regular file",
        },
        Case {
            label: "link",
            setup: |project| {
                let target = scratch_dir("data-link-target");
                std::os::unix::fs::symlink(&target, project.root.join("docs")).unwrap();
            },
            reason: "OUTPUT_MISSING",
            said: "stage note: docs/NOTE.md: a link at docs",
        },
    ];
    for case in cases {
        let project = Project::new(&format!("blocked-{}", case.label));
        let text = if case.label == "link" {
            hello_data().replace("note: NOTE.md", "note: docs/NOTE.md")
        } else {
            hello_data()
        };
        project.write(".konductor/workflows/hello-data.yml", &text);
        (case.setup)(&project);
        let output = project.run_data(&data_script("[]", "[]"), &[]);
        let err = stderr(&output);
        assert_eq!(exit(&output), 1, "{}: {err}", case.label);
        assert_eq!(
            stdout(&output).lines().next(),
            Some(format!("stage note: blocked ({})", case.reason).as_str()),
            "{}",
            case.label
        );
        assert!(err.contains(case.said), "{}: {err}", case.label);
        let state = std::fs::read_to_string(project.root.join(format!(
            ".konductor/runs/{}/state.json",
            project.run_ids()[0]
        )))
        .unwrap();
        assert!(state.contains(case.reason), "{}", case.label);
        let state: serde_json::Value = serde_json::from_str(&state).unwrap();
        assert_eq!(
            state["stages"]["note"]["detail"].as_str(),
            case.said.strip_prefix("stage note: "),
            "{}",
            case.label
        );
    }
}

#[test]
fn param_flag_refuses_a_bad_argument() {
    let project = Project::new("param-refused");
    let over = format!("big={}", "x".repeat(65_537));
    let cases: [(&[&str], &str); 11] = [
        (&["--param", "S3CRETVALUE"], "needs `name=value`"),
        (&["--param", "Topic=S3CRETVALUE"], "is not a param name"),
        (&["--param", "goal=S3CRETVALUE"], "`--goal`"),
        (
            &["--param", "a=S3CRETVALUE", "--param", "a=other"],
            "more than once",
        ),
        (
            &["--param", "topic=S3CRETVALUE"],
            "does not declare the param `topic`",
        ),
        (&["--param", &over], "65536"),
        (
            &["--param", "abcdefghijkl1mnop=S3CRETVALUE"],
            "does not declare the param (not shown)",
        ),
        // A name that is refused by the command line itself is never echoed when it looks like a secret.
        (
            &["--param", "AKIAIOSFODNN7EXAMPLE=S3CRETVALUE"],
            "(not shown) is not a param name",
        ),
        (
            &[
                "--param",
                "abcdefghijkl1mnop=a",
                "--param",
                "abcdefghijkl1mnop=S3CRETVALUE",
            ],
            "The param (not shown) is given more than once",
        ),
        // Names that are properties of an object in another language are plain names here.
        (
            &["--param", "constructor=S3CRETVALUE"],
            "does not declare the param `constructor`",
        ),
        (
            &["--param", "__proto__=S3CRETVALUE"],
            "`__proto__` is not a param name",
        ),
    ];
    for (extra, message) in cases {
        let output = project.run_with_script(&passing_script(), extra);
        let err = stderr(&output);
        assert_eq!(exit(&output), 64, "{extra:?}: {err}");
        assert!(err.contains(message), "{extra:?}: {err}");
        assert!(!err.contains("S3CRETVALUE"), "{extra:?}: {err}");
        assert!(!err.contains("abcdefghijkl1mnop"), "{extra:?}: {err}");
        assert!(!err.contains("AKIAIOSFODNN7EXAMPLE"), "{extra:?}: {err}");
        assert!(project.run_ids().is_empty(), "{extra:?}");
    }
}

#[test]
fn the_final_line_of_a_fake_run_names_the_harness_so_it_cannot_pass_for_a_real_run() {
    let project = Project::new("fake-label");
    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let out = stdout(&output);
    let last = out.lines().last().expect("a last line");
    assert!(last.starts_with("run "), "{last}");
    assert!(
        last.ends_with("passed (harness: fake, no agent ran)"),
        "{last}"
    );
}

#[test]
fn a_missing_result_line_halts_the_run_with_exit_1_and_later_stages_stay_pending() {
    let project = Project::new("missing");
    let script = format!(
        r#"{{"stages": {{"plan": {{"reply": "I wrote PLAN.md."}}, "implement": {{"reply": "{SUCCESS}"}}}}}}"#
    );
    let output = project.run_with_script(&script, &[]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert!(
        stdout(&output).starts_with("stage plan: blocked (RESULT_MISSING)\nrun "),
        "{}",
        stdout(&output)
    );
    assert!(stdout(&output).ends_with(": halted (harness: fake, no agent ran)\n"));
    let state = project.only_state();
    assert_eq!(state["status"], "halted");
    assert_eq!(state["exit_code"], 1);
    assert_eq!(state["stages"]["plan"]["status"], "blocked");
    assert_eq!(state["stages"]["plan"]["reason"], "RESULT_MISSING");
    assert_eq!(
        state["stages"]["implement"],
        serde_json::json!({"status": "pending"})
    );
}

#[test]
fn a_session_that_hangs_past_the_limit_halts_with_timeout() {
    let project = Project::new("hang");
    let script =
        format!(r#"{{"stages": {{"plan": {{"reply": "{SUCCESS}", "duration_ms": 1800001}}}}}}"#);
    let output = project.run_with_script(&script, &[]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert_eq!(project.only_state()["stages"]["plan"]["reason"], "TIMEOUT");
}

#[test]
fn a_failed_session_and_a_failure_result_have_their_reasons() {
    for (entry, reason) in [
        (
            format!(r#"{{"reply": "{SUCCESS}", "exit_status": 2}}"#),
            "SESSION_FAILED",
        ),
        (
            r#"{"reply": "KONDUCTOR_RESULT {\"status\": \"failure\", \"outputs\": []}"}"#
                .to_string(),
            "RESULT_FAILURE",
        ),
        (
            r#"{"reply": "KONDUCTOR_RESULT {\"status\": \"done\"}"}"#.to_string(),
            "RESULT_INVALID",
        ),
    ] {
        let project = Project::new("reasons");
        let output = project.run_with_script(&format!(r#"{{"stages": {{"plan": {entry}}}}}"#), &[]);
        assert_eq!(exit(&output), 1, "{reason}: {}", stderr(&output));
        assert_eq!(project.only_state()["stages"]["plan"]["reason"], reason);
    }
}

// --- a run left running by a process that is gone ------------------------------------------------------------------

/// The PID of a process that has ended and been reaped.
fn dead_pid() -> u32 {
    let mut child = Command::new("true").spawn().expect("spawn true");
    let pid = child.id();
    child.wait().expect("wait");
    pid
}

#[test]
fn a_run_left_running_by_a_dead_process_reads_halted_and_its_lock_does_not_block() {
    let project = Project::new("dead");
    let pid = dead_pid();
    let old = "20261105-1200-old01";
    let owner = format!(r#"{{"pid": {pid}, "started": "gone"}}"#);
    project.write(
        &format!(".konductor/runs/{old}/state.json"),
        &format!(
            r#"{{"checks": {{"plan-exists": "deferred"}}, "exit_code": null, "finished_at": null, "harness": "fake",
            "order": ["plan", "implement"], "owner": {owner}, "reported_outputs": {{}}, "run_id": "{old}",
            "stages": {{"implement": {{"status": "pending"}}, "plan": {{"status": "running"}}}},
            "started_at": "2026-11-05T12:00:00Z", "status": "running", "workflow": "hello-plan"}}"#
        ),
    );
    project.write(
        ".konductor/runs/lock",
        &format!(r#"{{"pid":{pid},"run_id":"{old}","started":"gone"}}"#),
    );
    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(
        stderr(&output),
        format!("note: Run {old} was left running by process {pid}, which is gone. It now reads as halted.\n")
    );
    let ended = project.state(old);
    assert_eq!(ended["status"], "halted");
    assert_eq!(ended["exit_code"], 1);
    assert_eq!(ended["stages"]["plan"]["reason"], "SESSION_FAILED");
    assert_eq!(ended["stages"]["implement"]["status"], "pending");
    assert!(ended["finished_at"].is_string());
    assert_eq!(project.run_ids().len(), 2);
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
        .env("KONDUCTOR_TRUST", project.trust_hash("hello-plan").unwrap())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn the first run");

    // Opening the pipe for writing returns once the first run opens it to read, which it does inside its first stage,
    // holding the lock. A run that fails before that would leave the open waiting, so it has a deadline.
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = sender.send(std::fs::OpenOptions::new().write(true).open(fifo));
    });
    let Ok(Ok(writer)) = receiver.recv_timeout(Duration::from_secs(60)) else {
        let _ = first.kill();
        panic!(
            "the first run did not reach its first stage: {:?}",
            first.wait_with_output()
        );
    };
    (first, writer)
}

#[test]
fn a_run_killed_while_it_holds_the_lock_reads_halted_and_does_not_block() {
    let project = Project::new("killed");
    let (mut first, writer) = start_held_run(&project);
    let pid = first.id();
    let old = project.only_state()["run_id"].as_str().unwrap().to_string();
    // SIGKILL: the run gets no chance to give anything back. The kernel ends its lock.
    first.kill().expect("kill the first run");
    first.wait().expect("reap the first run");
    drop(writer);
    assert!(project.read(".konductor/runs/lock").contains(&old));

    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(
        stderr(&output),
        format!("note: Run {old} was left running by process {pid}, which is gone. It now reads as halted.\n")
    );
    let ended = project.state(&old);
    assert_eq!(ended["status"], "halted");
    assert_eq!(ended["exit_code"], 1);
    assert_eq!(ended["stages"]["plan"]["reason"], "SESSION_FAILED");
    assert_eq!(ended["stages"]["implement"]["status"], "pending");
    assert_eq!(project.run_ids().len(), 2);
}

// --- a stop request ------------------------------------------------------------------------------------------------

#[test]
fn a_stop_marker_ends_a_held_run_halted_with_the_stage_blocked_stopped_and_gives_the_lock_back() {
    let project = Project::new("stop-marker");
    let (mut first, writer) = start_held_run(&project);
    let run_id = project.only_state()["run_id"].as_str().unwrap().to_string();
    // What a person does with `touch`: an empty file in the run folder. The pipe is never written to.
    project.write(&format!(".konductor/runs/{run_id}/stop"), "");
    // A run that does not look for the marker would wait on the pipe for ever, so the wait has a deadline.
    let until = std::time::Instant::now() + Duration::from_secs(60);
    while first.try_wait().expect("wait for the run").is_none() {
        if std::time::Instant::now() >= until {
            let _ = first.kill();
            panic!("the run did not end after its stop marker was made");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let ended = first.wait_with_output().expect("collect the run");
    drop(writer);
    assert_eq!(exit(&ended), 1, "{}", stderr(&ended));
    let out = stdout(&ended);
    assert!(out.contains("stage plan: blocked (STOPPED)"), "{out}");
    assert!(out.contains(&format!("run {run_id}: halted")), "{out}");
    let state = project.state(&run_id);
    assert_eq!(state["status"], "halted");
    assert_eq!(state["exit_code"], 1);
    assert_eq!(state["stages"]["plan"]["reason"], "STOPPED");
    assert_eq!(state["stages"]["implement"]["status"], "pending");
    // The lock is free and the marker is still there, so the next run starts and is its own run.
    assert!(project
        .root
        .join(format!(".konductor/runs/{run_id}/stop"))
        .is_file());
    assert_eq!(exit(&project.run_with_script(&passing_script(), &[])), 0);
    assert_eq!(project.run_ids().len(), 2);
}

// --- one run per workspace -----------------------------------------------------------------------------------------

#[test]
fn a_second_flow_run_is_refused_while_the_first_process_is_alive() {
    let project = Project::new("two");
    let (first, mut writer) = start_held_run(&project);

    let second = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&second), 75, "{}", stderr(&second));
    let message = stderr(&second);
    assert!(
        message.contains(&format!("owned by process {}", first.id())),
        "{message}"
    );
    assert!(
        message.starts_with("konductor flow: Another run is active in this workspace"),
        "{message}"
    );
    let json = project.run_with_script(&passing_script(), &["--json"]);
    assert_eq!(exit(&json), 75);
    let envelope: serde_json::Value = serde_json::from_str(&stdout(&json)).expect("json envelope");
    assert_eq!(envelope["code"], "already_running");
    assert_eq!(envelope["pid"], first.id());

    writer.write_all(b"go").unwrap();
    drop(writer);
    let first = first.wait_with_output().expect("wait for the first run");
    assert_eq!(exit(&first), 0, "{}", stderr(&first));
    // Only the first run has a folder; the refused ones left none.
    assert_eq!(project.run_ids().len(), 1);
    // With the first run done, a new one starts.
    assert_eq!(exit(&project.run_with_script(&passing_script(), &[])), 0);
}

#[test]
fn a_held_lock_whose_record_cannot_be_read_exits_75_with_the_owner_unknown() {
    let project = Project::new("unreadable");
    let (first, mut writer) = start_held_run(&project);
    // The first run holds the lock. Its record is cut short, as if it were still being written.
    let record = project.read(".konductor/runs/lock");
    project.write(".konductor/runs/lock", &record[..record.len() / 2]);
    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 75);
    assert!(
        stderr(&output)
            .contains("is held but its record cannot be read, or another start is taking it"),
        "{}",
        stderr(&output)
    );
    let json = project.run_with_script(&passing_script(), &["--json"]);
    assert_eq!(exit(&json), 75);
    let envelope: serde_json::Value = serde_json::from_str(&stdout(&json)).expect("json envelope");
    assert_eq!(envelope["code"], "lock_unreadable");
    assert!(envelope.get("run_id").is_none() && envelope.get("pid").is_none());
    assert_eq!(project.run_ids().len(), 1);

    writer.write_all(b"go").unwrap();
    drop(writer);
    let first = first.wait_with_output().expect("wait for the first run");
    assert_eq!(exit(&first), 0, "{}", stderr(&first));
    // With no holder, a record that cannot be read blocks nothing.
    project.write(".konductor/runs/lock", "not a record");
    assert_eq!(exit(&project.run_with_script(&passing_script(), &[])), 0);
}

#[test]
fn a_start_that_meets_another_start_taking_the_lock_exits_75_with_the_owner_unknown() {
    let project = Project::new("claiming");
    project.write(".konductor/runs/lock", "");
    // This test process holds `claim`, as a start does while it writes its record.
    let claim = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(project.root.join(".konductor/runs/claim"))
        .unwrap();
    claim.try_lock().expect("take claim");
    let json = project.run_with_script(&passing_script(), &["--json"]);
    assert_eq!(exit(&json), 75, "{}", stderr(&json));
    let envelope: serde_json::Value = serde_json::from_str(&stdout(&json)).expect("json envelope");
    assert_eq!(envelope["code"], "lock_unreadable");
    assert_eq!(project.run_ids().len(), 0);
    // No run is tried after `claim` is given back here. A process that another test is starting at that moment holds
    // a copy of this file until it runs its program, so `claim` could still look taken.
    drop(claim);
}

#[test]
fn a_lock_write_that_fails_is_a_runtime_error_and_the_next_run_starts() {
    let project = Project::new("write-fails");
    // With the line already there, `flow run` writes no file before the lock.
    project.write(".konductor/.gitignore", "runs/\n");
    let script = project.write("script.json", &passing_script());
    // `ulimit -f 0` makes every write to a file fail, and with SIGXFSZ ignored the write returns an error.
    let command = "trap '' XFSZ; ulimit -f 0; exec \"$0\" flow run hello-plan --harness fake --fake-script \"$1\"";
    let mut shell = Command::new("sh");
    shell
        .args(["-c", command, bin(), script.to_str().unwrap()])
        .current_dir(&project.root)
        .env("HOME", &project.home)
        .env_remove("NO_COLOR")
        .env_remove("KONDUCTOR_LOG")
        .env_remove("KONDUCTOR_FAKE_SCRIPT")
        .env("KONDUCTOR_TRUST", project.trust_hash("hello-plan").unwrap())
        .stdin(Stdio::null());
    for var in project.sink.env_vars() {
        shell.env(var.name, var.value);
    }
    let output = shell.output().expect("spawn sh");
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("could not write"),
        "{}",
        stderr(&output)
    );
    let mut names: Vec<String> = std::fs::read_dir(project.root.join(".konductor/runs"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    // The two lock files are made empty and stay; no temp file and no run folder is left.
    assert_eq!(names, ["claim", "lock"]);
    assert_eq!(project.read(".konductor/runs/lock"), "");
    let next = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&next), 0, "{}", stderr(&next));
}

#[test]
fn many_flow_runs_against_a_stale_record_leave_exactly_one_active() {
    const TRIALS: usize = 3;
    const STARTERS: usize = 6;
    for trial in 0..TRIALS {
        let project = Project::new("stress");
        project.write(
            ".konductor/runs/lock",
            &format!(
                r#"{{"pid":{},"run_id":"20261105-1200-stale","started":"gone"}}"#,
                dead_pid()
            ),
        );
        let fifo = project.root.join("hold");
        assert!(Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .expect("mkfifo")
            .success());
        let held = format!(
            r#"{{"stages": {{"plan": {{"reply": "{SUCCESS}", "wait_for": "{}"}}, "implement": {{"reply": "{SUCCESS}"}}}}}}"#,
            fifo.display()
        );
        let script = project.write("held.json", &held);
        let (sender, receiver) = mpsc::channel();
        let mut pids = Vec::new();
        let trust = project.trust_hash("hello-plan").unwrap();
        for _ in 0..STARTERS {
            let child = project
                .command(&[
                    "flow",
                    "run",
                    "hello-plan",
                    "--harness",
                    "fake",
                    "--fake-script",
                    script.to_str().unwrap(),
                    "--json",
                ])
                .env("KONDUCTOR_TRUST", &trust)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .expect("spawn flow run");
            let sender = sender.clone();
            pids.push(child.id().to_string());
            std::thread::spawn(move || {
                let pid = child.id();
                let _ = sender.send((pid, child.wait_with_output()));
            });
        }
        // Every start but the one that holds the lock is refused, and the holder waits on the pipe.
        let mut refused = Vec::new();
        for _ in 1..STARTERS {
            let Ok((pid, Ok(output))) = receiver.recv_timeout(Duration::from_secs(60)) else {
                let _ = Command::new("kill").args(&pids).status();
                panic!(
                    "trial {trial}: fewer than {} starts were refused",
                    STARTERS - 1
                );
            };
            assert_eq!(exit(&output), 75, "trial {trial}: {}", stdout(&output));
            let envelope: serde_json::Value =
                serde_json::from_str(&stdout(&output)).expect("json envelope");
            refused.push((pid, envelope));
        }
        let holder: serde_json::Value =
            serde_json::from_str(&project.read(".konductor/runs/lock")).expect("lock record");
        for (pid, envelope) in &refused {
            assert_ne!(holder["pid"], *pid, "trial {trial}");
            match envelope["code"].as_str() {
                // A refused start never names the stale record: records are only read under `claim`.
                Some("already_running") => assert_eq!(envelope["pid"], holder["pid"]),
                Some("lock_unreadable") => {}
                other => panic!("trial {trial}: {other:?} {envelope}"),
            }
        }
        let mut writer = std::fs::OpenOptions::new().write(true).open(&fifo).unwrap();
        writer.write_all(b"go").unwrap();
        drop(writer);
        let (pid, output) = receiver
            .recv_timeout(Duration::from_secs(60))
            .expect("the holder ends");
        let output = output.unwrap();
        assert_eq!(exit(&output), 0, "trial {trial}: {}", stderr(&output));
        assert_eq!(holder["pid"], pid, "trial {trial}");
        assert_eq!(project.run_ids().len(), 1, "trial {trial}");
    }
}

// --- choosing the harness ------------------------------------------------------------------------------------------

#[test]
fn a_missing_or_unknown_harness_is_a_usage_error_and_claude_needs_its_agents() {
    let project = Project::new("harness");
    let output = project.flow(&["run", "hello-plan"]);
    assert_eq!(exit(&output), 64);
    assert!(stderr(&output).contains("--harness"), "{}", stderr(&output));
    let output = project.flow(&["run", "hello-plan", "--harness", "claude"]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("Claude Code cannot see it"),
        "{}",
        stderr(&output)
    );
    let output = project.flow(&["run", "hello-plan", "--harness", "kiro"]);
    assert_eq!(exit(&output), 64);
    assert!(project.run_ids().is_empty());
}

#[test]
fn fake_needs_a_script_and_the_variable_works_in_place_of_the_flag() {
    let project = Project::new("fake-script");
    let output = project.flow(&["run", "hello-plan", "--harness", "fake"]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("KONDUCTOR_FAKE_SCRIPT"),
        "{}",
        stderr(&output)
    );
    assert!(!project.root.join(".konductor/runs").exists());

    let script = project.write("script.json", &passing_script());
    let output = project
        .command(&["flow", "run", "hello-plan", "--harness", "fake"])
        .env("KONDUCTOR_FAKE_SCRIPT", &script)
        .env("KONDUCTOR_TRUST", project.trust_hash("hello-plan").unwrap())
        .output()
        .unwrap();
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(project.only_state()["status"], "passed");
}

#[test]
fn a_bad_script_is_a_usage_error() {
    let project = Project::new("bad-script");
    let output = project.run_with_script("{\"stages\": []}", &[]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("The fake script cannot be used"),
        "{}",
        stderr(&output)
    );
    let output = project.flow(&[
        "run",
        "hello-plan",
        "--harness",
        "fake",
        "--fake-script",
        "none.json",
    ]);
    assert_eq!(exit(&output), 64);
    assert!(project.run_ids().is_empty());
}

// --- inputs that refuse the run before it starts -------------------------------------------------------------------

#[test]
fn a_workflow_with_errors_exits_65_and_writes_nothing() {
    let project = Project::bare("broken");
    project.write(".konductor/workflows/hello-plan.yml", "a: [");
    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 65);
    assert!(
        stderr(&output).contains("YAML_SYNTAX"),
        "{}",
        stderr(&output)
    );
    assert!(!project.root.join(".konductor/runs").exists());
    assert!(!project.root.join(".konductor/.gitignore").exists());
}

#[test]
fn a_goal_or_a_prompt_over_its_limit_exits_64_before_anything_runs() {
    let project = Project::new("limits");
    let long_goal = "g".repeat(2049);
    let output = project.run_with_script(&passing_script(), &["--goal", &long_goal]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("2049 characters"),
        "{}",
        stderr(&output)
    );
    assert_eq!(
        exit(&project.run_with_script(&passing_script(), &["--goal", &"g".repeat(2048)])),
        0
    );

    let project = Project::bare("big-prompt");
    let big = "😀".repeat(32_768);
    project.write(
        ".konductor/workflows/hello-plan.yml",
        &format!(
            "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nparams:\n  goal:\n    default: g\n\
             stages:\n  - name: plan\n    agent: k-architect\n    prompt: {big}\n"
        ),
    );
    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("The prompt of stage `plan`"),
        "{}",
        stderr(&output)
    );
    assert!(project.run_ids().is_empty());
}

#[test]
fn a_blank_goal_exits_64_before_anything_runs() {
    let project = Project::new("blank-goal");
    for blank in ["", "   ", "\t\n"] {
        let output = project.run_with_script(&passing_script(), &["--goal", blank]);
        assert_eq!(exit(&output), 64, "{blank:?}: {}", stderr(&output));
        assert!(
            stderr(&output).contains("`--goal` is blank"),
            "{}",
            stderr(&output)
        );
    }
    assert!(!project.root.join(".konductor/runs").exists());
}

#[test]
fn a_workflow_with_no_default_goal_needs_the_flag() {
    let project = Project::bare("no-goal");
    project.write(
        ".konductor/workflows/hello-plan.yml",
        "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: plan\n    agent: k-architect\n",
    );
    let output = project.run_with_script(&passing_script(), &[]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("`--goal` is required"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn a_shipped_or_bad_name_is_a_usage_error() {
    let project = Project::new("names");
    let script = project.write("script.json", &passing_script());
    let script = script.to_str().unwrap();
    let output = project.flow(&[
        "run",
        "library/hello-plan",
        "--harness",
        "fake",
        "--fake-script",
        script,
    ]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("No built-in workflow named `library/hello-plan`."),
        "{}",
        stderr(&output)
    );
    for name in ["Bad", "ghost"] {
        let output = project.flow(&["run", name, "--harness", "fake", "--fake-script", script]);
        assert_eq!(exit(&output), 64, "{name}");
    }
}

#[test]
fn no_flow_run_ever_exits_2() {
    let project = Project::new("never-2");
    for args in [
        &["run"][..],
        &["run", "hello-plan"],
        &["run", "hello-plan", "--harness"],
        &["run", "hello-plan", "--harness", "fake", "--goal"],
        &["run", "hello-plan", "--harness", "fake", "--bogus"],
    ] {
        let code = exit(&project.flow(args));
        assert_eq!(code, 64, "{args:?}");
    }
}

// --- the project root search --------------------------------------------------------------------------------------

/// `flow run hello-plan --harness fake --fake-script <script>` with `adjust` applied to the command, to change `HOME`
/// for the child only.
fn run_with_env(project: &Project, extra: &[&str], adjust: impl FnOnce(&mut Command)) -> Output {
    let script = project.write("script.json", &passing_script());
    let script = script.to_str().unwrap();
    let mut args = vec![
        "flow",
        "run",
        "hello-plan",
        "--harness",
        "fake",
        "--fake-script",
        script,
    ];
    args.extend_from_slice(extra);
    let mut command = project.command(&args);
    adjust(&mut command);
    command.output().expect("spawn konductor")
}

#[test]
fn a_git_top_folder_that_is_home_exits_77_and_searches_nothing() {
    let project = Project::new("git-is-home");
    // The project holds `.konductor/` and `.git`, so a search would find a root. The refusal comes first.
    project.write(".git/HEAD", "ref: refs/heads/main\n");
    let output = run_with_env(&project, &["--json"], |command| {
        command.env("HOME", &project.root);
    });
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    let envelope: serde_json::Value = serde_json::from_str(stdout(&output).trim()).expect("json");
    assert_eq!(envelope["code"], "project_root_is_home");
    assert_eq!(envelope["command"], "flow");
    assert!(!project.root.join(".konductor/runs").exists());
    assert!(!project.root.join(".konductor/.gitignore").exists());
}

#[test]
fn a_working_folder_that_is_home_with_no_git_folder_exits_77() {
    let project = Project::new("cwd-is-home");
    let output = run_with_env(&project, &[], |command| {
        command.env("HOME", &project.root);
    });
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("home folder"),
        "{}",
        stderr(&output)
    );
    assert!(!project.root.join(".konductor/runs").exists());
}

#[test]
fn an_unset_or_relative_home_exits_74_with_a_clear_message() {
    let project = Project::new("home-unusable");
    let output = run_with_env(&project, &[], |command| {
        command.env_remove("HOME");
    });
    assert_eq!(exit(&output), 74, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("HOME is not set to an absolute path"),
        "{}",
        stderr(&output)
    );
    let output = run_with_env(&project, &["--json"], |command| {
        command.env("HOME", "relative/home");
    });
    assert_eq!(exit(&output), 74, "{}", stderr(&output));
    let envelope: serde_json::Value = serde_json::from_str(stdout(&output).trim()).expect("json");
    assert_eq!(envelope["code"], "home_unusable");
    assert!(!project.root.join(".konductor/runs").exists());
}

#[test]
fn a_git_folder_with_no_konductor_folder_exits_64_and_says_to_run_init() {
    let project = Project::bare("git-no-konductor");
    project.write(".git/HEAD", "ref: refs/heads/main\n");
    let output = run_with_env(&project, &[], |_| {});
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("no .konductor/ found, run konductor init"),
        "{}",
        stderr(&output)
    );
    assert!(!project.root.join(".konductor").exists());
}

// --- checks ----------------------------------------------------------------------------------------------------------

fn hello_checks() -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../workflow-engine/examples/hello-checks.yml");
    std::fs::read_to_string(path).expect("read workflow-engine/examples/hello-checks.yml")
}

/// A script for `hello-checks` whose stage succeeds and writes `content` to `NOTE.md`.
fn checks_script(content: &str) -> String {
    format!(
        r#"{{"stages": {{"note": {{"reply": "{SUCCESS}", "writes": [{{"path": "NOTE.md", "content": "{content}"}}]}}}}}}"#
    )
}

impl Project {
    /// `flow run <name>` on the fake harness with `script`, plus `extra`.
    fn run_named(&self, name: &str, script: &str, extra: &[&str]) -> Output {
        let path = self.write("script.json", script);
        let path = path.to_str().unwrap();
        let mut args = vec!["run", name, "--harness", "fake", "--fake-script", path];
        args.extend_from_slice(extra);
        self.flow(&args)
    }
}

fn checks_project(label: &str) -> Project {
    let project = Project::new(label);
    project.write(".konductor/workflows/hello-checks.yml", &hello_checks());
    project
}

#[test]
fn a_run_whose_checks_pass_verifies_them() {
    let project = checks_project("checks-pass");
    let output = project.run_named("hello-checks", &checks_script("a note"), &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let state = project.only_state();
    assert_eq!(state["status"], "passed");
    assert_eq!(state["checks"]["note-exists"], "verified");
    assert_eq!(state["checks"]["note-has-text"], "verified");
    assert_eq!(stderr(&output), "");
}

#[test]
fn a_failing_check_blocks_the_stage_and_halts_the_run() {
    let project = checks_project("checks-fail");
    // The file is there and empty, so the output is judged fine and the `run` check does not pass.
    let output = project.run_named("hello-checks", &checks_script(""), &[]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert_eq!(
        stdout(&output).lines().next(),
        Some("stage note: blocked (CHECK_FAILED)")
    );
    let state = project.only_state();
    assert_eq!(state["status"], "halted");
    assert_eq!(state["stages"]["note"]["reason"], "CHECK_FAILED");
    assert_eq!(state["checks"]["note-exists"], "verified");
    assert_eq!(state["checks"]["note-has-text"], "deferred");
}

#[test]
fn a_failed_check_is_named_on_standard_error_with_the_end_of_its_output_and_kept_on_the_stage() {
    let project = Project::new("checks-loud");
    // The program prints two lines and, on standard error, an escape sequence that would clear a screen.
    let text = hello_checks().replace(
        "run: [test, -s, NOTE.md]",
        r#"run: [sh, -c, 'printf "compiling\nboom\n"; printf "\033[2Jgone" >&2; exit 3']"#,
    );
    project.write(
        ".konductor/workflows/loud.yml",
        &text.replace("hello-checks", "loud"),
    );
    let output = project.run_named("loud", &checks_script("a note"), &[]);
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    let err = stderr(&output);
    assert!(
        err.contains("stage note: check note-has-text: exit 3\n  compiling\n  boom\n"),
        "{err}"
    );
    assert!(!err.contains('\u{1b}'), "{err:?}");
    let state = project.only_state();
    let detail = state["stages"]["note"]["detail"]
        .as_str()
        .unwrap_or_default();
    assert!(
        detail.starts_with("check note-has-text: exit 3\n  compiling\n  boom\n"),
        "{detail:?}"
    );
    assert!(!detail.contains('\u{1b}'), "{detail:?}");
}

#[test]
fn an_interrupt_during_a_check_blocks_the_stage_with_session_failed() {
    let project = Project::new("checks-interrupt");
    // The check says it has begun by making a file, and then waits.
    let text = hello_checks()
        .replace(
            "run: [test, -s, NOTE.md]",
            "run: [sh, -c, 'echo begun > check-began; sleep 300']",
        )
        .replace("hello-checks", "slow");
    project.write(".konductor/workflows/slow.yml", &text);
    let script = project.write("script.json", &checks_script("a note"));
    let script = script.to_str().unwrap().to_string();
    let hash = project.trust_hash("slow").expect("a hash");
    let child = project
        .command(&[
            "flow",
            "run",
            "slow",
            "--harness",
            "fake",
            "--fake-script",
            &script,
            "--trust",
            &hash,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn konductor");
    let child_id = child.id();
    let mut child = InterruptOnDrop(Some(child));
    let began = project.root.join("check-began");
    let until = std::time::Instant::now() + Duration::from_secs(30);
    while !began.exists() {
        assert!(std::time::Instant::now() < until, "the check never began");
        std::thread::sleep(Duration::from_millis(20));
    }
    let signalled = Command::new("kill")
        .args(["-INT", &child_id.to_string()])
        .status()
        .expect("kill");
    assert!(signalled.success());
    let output = child.0.take().unwrap().wait_with_output().expect("wait");
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    let state = project.only_state();
    assert_eq!(state["stages"]["note"]["reason"], "SESSION_FAILED");
    assert_eq!(state["status"], "halted");
}

/// A run that is still going when a test fails is interrupted, so the program of its check does not outlive the test.
struct InterruptOnDrop(Option<std::process::Child>);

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

/// The first executable called `name` in the folders of `PATH`.
fn program_on_path(name: &str) -> PathBuf {
    std::env::split_paths(&std::env::var_os("PATH").expect("PATH"))
        .map(|folder| folder.join(name))
        .find(|path| path.is_file())
        .unwrap_or_else(|| panic!("{name} is not on PATH"))
}

#[test]
fn a_run_check_with_no_timeout_program_prints_the_warning_and_a_file_only_workflow_does_not() {
    // A `PATH` that holds `test` and nothing else, so neither `timeout` nor `gtimeout` is found.
    let bin_dir = scratch_dir("checks-no-timeout-bin");
    std::os::unix::fs::symlink(program_on_path("test"), bin_dir.join("test")).unwrap();
    let project = checks_project("checks-warning");
    let script = project.write("script.json", &checks_script("a note"));
    let script = script.to_str().unwrap().to_string();
    let hash = project.trust_hash("hello-checks").expect("a hash");
    let output = project
        .command(&[
            "flow",
            "run",
            "hello-checks",
            "--harness",
            "fake",
            "--fake-script",
            &script,
            "--trust",
            &hash,
        ])
        .env("PATH", &bin_dir)
        .output()
        .expect("spawn konductor");
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("warning: Neither `timeout` nor `gtimeout` was found on PATH"),
        "{}",
        stderr(&output)
    );
    assert!(
        stderr(&output).contains("a session or a check"),
        "{}",
        stderr(&output)
    );
    // A workflow with only file checks runs no program of its own, so it says nothing about `timeout`.
    let plain = Project::new("checks-no-warning");
    let script = plain.write("script.json", &passing_script());
    let output = plain
        .command(&[
            "flow",
            "run",
            "hello-plan",
            "--harness",
            "fake",
            "--fake-script",
            script.to_str().unwrap(),
            "--trust",
            &plain.trust_hash("hello-plan").expect("a hash"),
        ])
        .env("PATH", &bin_dir)
        .output()
        .expect("spawn konductor");
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(!stderr(&output).contains("timeout"), "{}", stderr(&output));
    std::fs::remove_dir_all(&bin_dir).ok();
}

// --- the git-ignore line for the runs ------------------------------------------------------------------------------

#[test]
fn init_writes_the_runs_line_to_the_konductor_gitignore() {
    let project = Project::bare("init");
    let output = project.command(&["init"]).output().unwrap();
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let text = project.read(".konductor/.gitignore");
    assert!(text.lines().any(|line| line == "runs/"), "{text}");
}

#[test]
fn flow_run_makes_the_konductor_gitignore_when_it_is_missing() {
    let project = Project::new("ignore-missing");
    assert_eq!(exit(&project.run_with_script(&passing_script(), &[])), 0);
    assert_eq!(project.read(".konductor/.gitignore"), "runs/\n");
}

#[test]
fn flow_run_adds_the_runs_line_once_and_keeps_the_other_lines() {
    let project = Project::new("ignore-keep");
    project.write(".konductor/.gitignore", "# mine\n*.key");
    assert_eq!(exit(&project.run_with_script(&passing_script(), &[])), 0);
    assert_eq!(exit(&project.run_with_script(&passing_script(), &[])), 0);
    assert_eq!(
        project.read(".konductor/.gitignore"),
        "# mine\n*.key\nruns/\n"
    );
}

// --- a loop ------------------------------------------------------------------------------------------------------

#[test]
fn the_loop_example_repeats_its_review_once_and_passes() {
    let project = Project::new("loop-run");
    let example = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-engine/examples");
    let text =
        std::fs::read_to_string(example.join("hello-loop.yml")).expect("read hello-loop.yml");
    project.write(".konductor/workflows/hello-loop.yml", &text);
    let script = example.join("hello-loop.fake.json");
    let output = project.flow(&[
        "run",
        "hello-loop",
        "--harness",
        "fake",
        "--fake-script",
        script.to_str().unwrap(),
    ]);
    assert_eq!(exit(&output), 0, "{}{}", stdout(&output), stderr(&output));
    let printed = stdout(&output);
    assert!(
        printed.contains("stage review: blocked (CHECK_FAILED)")
            && printed.matches("stage review: passed").count() == 1,
        "{printed}"
    );
}

// --- a gate ------------------------------------------------------------------------------------------------------

#[test]
fn the_gate_example_takes_its_answers_from_the_script_and_repeats_after_a_rejection() {
    let project = Project::new("gate-run");
    let example = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-engine/examples");
    let text =
        std::fs::read_to_string(example.join("hello-gate.yml")).expect("read hello-gate.yml");
    project.write(".konductor/workflows/hello-gate.yml", &text);
    let script = example.join("hello-gate.fake.json");
    let output = project.flow(&[
        "run",
        "hello-gate",
        "--harness",
        "fake",
        "--fake-script",
        script.to_str().unwrap(),
    ]);
    assert_eq!(exit(&output), 0, "{}{}", stdout(&output), stderr(&output));
    let printed = stdout(&output);
    assert!(
        printed.contains("stage approve: blocked (REJECTED)")
            && printed.matches("stage approve: passed").count() == 1,
        "{printed}"
    );
    assert_eq!(project.read("SCOPE.md"), "The test commands\n");
    assert_eq!(project.read("REVIEW-NOTES.md"), "Looks clear.\n");
}
