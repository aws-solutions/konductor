// SPDX-License-Identifier: Apache-2.0
//
// flow_kiro_e2e.rs: drives the REAL compiled binary through `konductor flow run` on the `kiro-cli` harness, with a
// fake `kiro-cli` (a shell script first on PATH) in place of the real one. It covers the choice of the harness from the
// install index, the agents the harness cannot see, a run that passes, the standard error of a failed session, the end
// of a session when the owner gets SIGINT, SIGTERM or SIGHUP, and the orphan sweep after an owner is killed with
// SIGKILL during a session.
//
// Isolation: every run happens in a scratch directory under `std::env::temp_dir()`, with `HOME` set to a scratch
// directory too, so the user's own install index and agents are never read. No test starts the real Kiro CLI.

#![cfg(unix)]

#[cfg(target_os = "linux")]
mod common;

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_konductor")
}

fn scratch_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "konductor-flow-kiro-e2e-{name}-{}-{}",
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

const SUCCESS: &str = r#"KONDUCTOR_RESULT {"status": "success", "outputs": ["PLAN.md"]}"#;

const V2_AGENT: &str = r#"{"name":"agent","allowedTools":["fs_read","fs_write"]}"#;

/// The V2 agent file for `id`. Kiro identifies an agent by the `name` in its JSON, so the name is the id.
fn v2_agent(id: &str) -> String {
    V2_AGENT.replacen("\"name\":\"agent\"", &format!("\"name\":\"{id}\""), 1)
}

/// A project with hello-plan, a home folder, and a folder of fake programs that comes first on PATH.
struct Project {
    root: PathBuf,
    home: PathBuf,
    bin: PathBuf,
    /// Stands in for the telemetry endpoint, so no command reaches the network.
    sink: telemetry_test_sink::TelemetrySink,
}

impl Project {
    fn new(label: &str) -> Project {
        let project = Project {
            root: scratch_dir(&format!("{label}-project")),
            home: scratch_dir(&format!("{label}-home")),
            bin: scratch_dir(&format!("{label}-bin")),
            sink: telemetry_test_sink::TelemetrySink::start(),
        };
        // A git root, so the search for tool configuration stops at the project and never reaches the folders above
        // it, which belong to the machine running the test.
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

    /// An agent file for each stage agent of hello-plan, in the project root.
    fn with_agents(self) -> Project {
        for agent in ["k-architect", "k-developer"] {
            self.write(&format!(".kiro/agents/{agent}.json"), &v2_agent(agent));
        }
        self
    }

    /// The install index, with one entry for each `(target, strategies, status)`.
    fn index(&self, entries: &[(&str, &[&str], &str)]) {
        let entries: Vec<String> = entries
            .iter()
            .map(|(target, strategies, status)| {
                let strategies: Vec<String> =
                    strategies.iter().map(|s| format!("\"{s}\"")).collect();
                format!(
                    r#"{{"target_dir":"{target}","strategies":[{}],"installed_at":"2026-11-01T00:00:00Z","status":"{status}"}}"#,
                    strategies.join(",")
                )
            })
            .collect();
        std::fs::create_dir_all(self.home.join(".konductor")).unwrap();
        std::fs::write(
            self.home.join(".konductor/installs"),
            format!(
                r#"{{"schema_version":2,"installs":[{}]}}"#,
                entries.join(",")
            ),
        )
        .unwrap();
    }

    /// Puts an executable `kiro-cli` script on PATH.
    fn fake_kiro(&self, body: &str) {
        use std::os::unix::fs::PermissionsExt;
        let path = self.bin.join("kiro-cli");
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn command<S: AsRef<std::ffi::OsStr>>(&self, args: &[S]) -> Command {
        let mut command = Command::new(bin());
        let path = std::env::var_os("PATH").unwrap_or_default();
        let mut dirs = vec![self.bin.clone()];
        dirs.extend(std::env::split_paths(&path));
        command
            .args(args)
            .current_dir(&self.root)
            .env("HOME", &self.home)
            .env("PATH", std::env::join_paths(dirs).unwrap())
            .env_remove("NO_COLOR")
            .env_remove("KONDUCTOR_LOG")
            .env_remove("KONDUCTOR_FAKE_SCRIPT")
            .stdin(Stdio::null());
        for var in self.sink.env_vars() {
            command.env(var.name, var.value);
        }
        command
    }

    fn trust_hash(&self) -> String {
        let output = self
            .command(&["flow", "check", "hello-plan", "--json"])
            .output()
            .expect("spawn konductor");
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).expect("json");
        report["trust_hash"]
            .as_str()
            .expect("trust hash")
            .to_string()
    }

    fn run_args(&self, extra: &[&str]) -> Vec<String> {
        let mut args: Vec<String> = ["flow", "run", "hello-plan", "--goal", "Do it."]
            .iter()
            .map(|a| (*a).to_string())
            .collect();
        args.extend(extra.iter().map(|a| (*a).to_string()));
        args.push("--trust".to_string());
        args.push(self.trust_hash());
        args
    }

    /// `flow run hello-plan --goal ...` plus `extra`, given the trust hash.
    fn run(&self, extra: &[&str]) -> Output {
        self.command(&self.run_args(extra))
            .output()
            .expect("spawn konductor")
    }

    fn state(&self, run_id: &str) -> serde_json::Value {
        let text = std::fs::read_to_string(
            self.root
                .join(format!(".konductor/runs/{run_id}/state.json")),
        )
        .expect("state");
        serde_json::from_str(&text).expect("json")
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
        for dir in [&self.root, &self.home, &self.bin] {
            std::fs::remove_dir_all(dir).ok();
        }
    }
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).to_string()
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).to_string()
}

/// Whether this machine has `timeout` or `gtimeout` in an absolute folder of PATH, as the launcher looks for it.
fn timeout_on_path() -> bool {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .any(|dir| dir.join("timeout").is_file() || dir.join("gtimeout").is_file())
}

/// `err` without the warning that a machine with no `timeout` prints, so a test of another line does not depend on it.
fn without_timeout_warning(err: &str) -> String {
    err.lines()
        .filter(|line| !line.starts_with("warning: Neither `timeout` nor `gtimeout`"))
        .map(|line| format!("{line}\n"))
        .collect()
}

fn exit(output: &Output) -> i32 {
    output.status.code().expect("exit code")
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

fn wait_for(what: &str, mut ready: impl FnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(20);
    while Instant::now() < until {
        if ready() {
            return;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    panic!("timed out waiting for {what}");
}

// --- choosing the harness from the install index -------------------------------------------------------------------

#[test]
fn without_a_harness_the_one_installed_runner_harness_is_used() {
    for strategy in ["kiro-v3", "kiro-cli-v2"] {
        let project = Project::new("pick").with_agents();
        project.index(&[("/some/target", &[strategy], "complete")]);
        project.fake_kiro(&format!("echo 'done'\necho '{SUCCESS}'"));
        let output = project.run(&[]);
        assert_eq!(exit(&output), 0, "{strategy}: {}", stderr(&output));
        let ids = project.run_ids();
        assert_eq!(ids.len(), 1);
        assert_eq!(project.state(&ids[0])["harness"], "kiro-cli");
        assert_eq!(project.state(&ids[0])["status"], "passed");
    }
}

#[test]
fn a_hello_plan_run_passes_on_kiro_with_the_arguments_the_spec_gives() {
    let project = Project::new("args").with_agents();
    let log = project.bin.join("args.log");
    project.fake_kiro(&format!(
        "pwd >> '{0}'\nfor a in \"$@\"; do echo \"$a\"; done >> '{0}'\necho '{SUCCESS}'",
        log.display()
    ));
    let output = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(
        stdout(&output).contains("stage plan: passed"),
        "{}",
        stdout(&output)
    );
    let text = std::fs::read_to_string(&log).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    // The session starts in the project root, with the V2 engine flag and no trust flag.
    assert_eq!(
        Path::new(lines[0]),
        std::fs::canonicalize(&project.root).unwrap()
    );
    assert_eq!(
        &lines[1..6],
        ["chat", "--no-interactive", "--agent", "k-architect", "--v2"]
    );
    assert!(lines[6].starts_with("Goal: Do it."), "{}", lines[6]);
    assert!(!text.contains("--trust"), "{text}");
}

#[test]
fn a_session_that_fails_halts_the_run_and_says_why_in_one_line() {
    let project = Project::new("fails").with_agents();
    project.fake_kiro("echo 'Mode not found'; exit 4");
    let output = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&output), 1);
    assert!(stdout(&output).contains("stage plan: blocked (SESSION_FAILED)"));
    let err = without_timeout_warning(&stderr(&output));
    assert_eq!(err.lines().count(), 1, "{err}");
    assert!(err.contains("exit status 4"), "{err}");
    let ids = project.run_ids();
    assert_eq!(project.state(&ids[0])["status"], "halted");
}

#[test]
fn what_a_failed_session_wrote_to_standard_error_is_shown_on_the_terminal_and_not_kept() {
    let project = Project::new("stderr").with_agents();
    project.fake_kiro(
        "echo 'the reply'; echo 'Error: not logged in. Run kiro-cli login.' >&2; exit 1",
    );
    let output = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&output), 1);
    let err = stderr(&output);
    let mut lines = err.lines();
    assert!(
        lines.next().is_some_and(|l| l.contains("exit status 1")),
        "{err}"
    );
    assert!(
        err.contains("\n    Error: not logged in. Run kiro-cli login."),
        "{err}"
    );
    // Nothing of it is in the run state, or on standard output.
    let ids = project.run_ids();
    let state = std::fs::read_to_string(
        project
            .root
            .join(format!(".konductor/runs/{}/state.json", ids[0])),
    )
    .unwrap();
    assert!(!state.contains("not logged in"), "{state}");
    assert!(!stdout(&output).contains("not logged in"));
}

#[test]
fn both_or_neither_installed_makes_the_flag_required_and_claude_alone_is_chosen_but_needs_its_agents(
) {
    let neither = Project::new("neither").with_agents();
    let output = neither.run(&[]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("`--harness` is required"),
        "{}",
        stderr(&output)
    );

    let both = Project::new("both").with_agents();
    both.index(&[
        ("/a", &["kiro-v3"], "complete"),
        ("/b", &["claude"], "complete"),
    ]);
    let output = both.run(&[]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("both `kiro-cli` and `claude` are installed"),
        "{}",
        stderr(&output)
    );

    let only_claude = Project::new("claude").with_agents();
    only_claude.index(&[("/a", &["claude"], "complete")]);
    for extra in [&[][..], &["--harness", "claude"][..]] {
        let output = only_claude.run(extra);
        assert_eq!(exit(&output), 64, "{extra:?}");
        // Claude was chosen, and the project holds Kiro agent files only.
        assert!(
            stderr(&output).contains("Claude Code cannot see it"),
            "{}",
            stderr(&output)
        );
    }
    // Nothing ran, and nothing was written.
    for project in [&neither, &both, &only_claude] {
        assert!(project.run_ids().is_empty());
    }
}

#[test]
fn an_unfinished_install_does_not_count_as_installed() {
    let project = Project::new("unfinished").with_agents();
    project.index(&[("/a", &["kiro-v3"], "in_progress")]);
    let output = project.run(&[]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("`--harness` is required"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn every_refusal_under_json_is_the_error_envelope_on_standard_output() {
    let neither = Project::new("json-neither").with_agents();
    let both = Project::new("json-both").with_agents();
    both.index(&[
        ("/a", &["kiro-v3"], "complete"),
        ("/b", &["claude"], "complete"),
    ]);
    let claude = Project::new("json-claude").with_agents();
    let unseen = Project::new("json-unseen");
    unseen.index(&[("/a", &["kiro-v3"], "complete")]);
    let cases: [(&Project, &[&str], &str); 4] = [
        (&neither, &["--json"], "`--harness` is required"),
        (&both, &["--json"], "both `kiro-cli` and `claude`"),
        (
            &claude,
            &["--json", "--harness", "claude"],
            "Claude Code cannot see it",
        ),
        (
            &unseen,
            &["--json", "--harness", "kiro-cli"],
            "cannot see it",
        ),
    ];
    for (project, extra, phrase) in cases {
        let output = project.run(extra);
        assert_eq!(exit(&output), 64, "{phrase}: {}", stderr(&output));
        assert_eq!(stderr(&output), "", "{phrase}");
        let envelope: serde_json::Value = serde_json::from_str(stdout(&output).trim())
            .unwrap_or_else(|e| panic!("{phrase}: {e}: {}", stdout(&output)));
        assert_eq!(envelope["command"], "flow");
        assert!(
            envelope["error"].as_str().unwrap().contains(phrase),
            "{envelope}"
        );
    }
}

// --- agents the harness cannot see ---------------------------------------------------------------------------------

#[test]
fn an_agent_installed_to_another_target_is_named_before_any_stage_runs() {
    let project = Project::new("target");
    let target = scratch_dir("target-elsewhere");
    std::fs::create_dir_all(target.join(".kiro/agents")).unwrap();
    std::fs::write(
        target.join(".kiro/agents/k-architect.json"),
        v2_agent("k-architect"),
    )
    .unwrap();
    project.index(&[(target.to_str().unwrap(), &["kiro-cli-v2"], "complete")]);
    let marker = project.bin.join("ran");
    project.fake_kiro(&format!("echo ran > '{}'", marker.display()));
    let output = project.run(&["--harness", "kiro-cli"]);
    let err = stderr(&output);
    assert_eq!(exit(&output), 64, "{err}");
    assert!(err.contains("`k-architect`"), "{err}");
    assert!(err.contains("~/.konductor/installs"), "{err}");
    assert!(
        err.contains(&format!(
            "at {}, which is neither the project root nor the home folder",
            target.display()
        )),
        "{err}"
    );
    assert!(!marker.exists(), "a session started");
    assert!(project.run_ids().is_empty());
    std::fs::remove_dir_all(target).ok();
}

#[test]
fn an_agent_in_no_install_says_so() {
    let project = Project::new("noagent");
    project.index(&[("/nowhere", &["kiro-v3"], "complete")]);
    let output = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("lists no install that has this agent"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn an_agent_in_the_home_folder_is_seen() {
    let project = Project::new("homeagent");
    for agent in ["k-architect", "k-developer"] {
        let path = project.home.join(format!(".kiro/agents/{agent}.json"));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, v2_agent(agent)).unwrap();
    }
    project.fake_kiro(&format!("echo '{SUCCESS}'"));
    let output = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
}

#[test]
fn an_agent_file_with_an_unclear_engine_fails_before_the_first_stage() {
    let project = Project::new("engine");
    for agent in ["k-architect", "k-developer"] {
        // It has a `name`, so Kiro finds it, and neither engine's key, so the engine is unclear.
        project.write(
            &format!(".kiro/agents/{agent}.json"),
            &format!(r#"{{"name":"{agent}","tools":["read"]}}"#),
        );
    }
    let output = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("neither `allowedTools`"),
        "{}",
        stderr(&output)
    );
    assert!(project.run_ids().is_empty());
}

/// The file `kiro-cli agent create` writes has both `allowedTools` and `permissions.rules`, and both engines load it.
/// The run reads its tools from `allowedTools` and starts the V2 engine.
#[test]
fn the_agent_file_that_kiro_writes_by_default_runs_on_the_v2_engine() {
    let project = Project::new("default-file");
    for agent in ["k-architect", "k-developer"] {
        project.write(
            &format!(".kiro/agents/{agent}.json"),
            &format!(
                r#"{{"$schema":"https://example.invalid/agent-v1.json","name":"{agent}","description":"","prompt":null,"mcpServers":{{}},"tools":["*"],"toolAliases":{{}},"allowedTools":[],"resources":[],"hooks":{{}},"toolsSettings":{{}},"includeMcpJson":false,"model":null,"permissions":{{"rules":[{{"capability":"fs_read","effect":"allow"}}]}},"kiroUpgrade":{{"version":"3"}}}}"#
            ),
        );
    }
    let log = project.bin.join("args.log");
    project.fake_kiro(&format!(
        "for a in \"$@\"; do echo \"$a\"; done >> '{0}'\necho '{SUCCESS}'",
        log.display()
    ));
    let output = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let text = std::fs::read_to_string(&log).unwrap();
    assert!(text.lines().any(|l| l == "--v2"), "{text}");
    assert!(!text.lines().any(|l| l == "--v3"), "{text}");
}

// --- the orphan sweep ----------------------------------------------------------------------------------------------

/// Ends the processes that a test started, even when the test fails.
struct Cleanup(Vec<PathBuf>);

impl Drop for Cleanup {
    fn drop(&mut self) {
        for file in &self.0 {
            if let Some(pid) = std::fs::read_to_string(file)
                .ok()
                .and_then(|text| text.trim().parse::<u32>().ok())
            {
                let _ = Command::new("/bin/kill")
                    .args(["-KILL", "--", &format!("-{pid}")])
                    .output();
            }
        }
    }
}

/// Ends the owner of a test if the test stops before it does.
struct KillOnDrop(Child);

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Runs a session that never ends by itself, sends `signal` to the owner and checks that the whole group of the session
/// is gone, the run is halted and the owner exits 1.
fn a_signal_to_the_owner_ends_the_session(label: &str, signal: &str) {
    let project = Project::new(label).with_agents();
    let pid_file = project.bin.join("session.pid");
    let child_file = project.bin.join("child.pid");
    // Whatever happens, no process of the test outlives it.
    let _cleanup = Cleanup(vec![pid_file.clone()]);
    project.fake_kiro(&format!(
        "echo $$ > '{pid}'; sleep 600 & echo $! > '{child}'; wait",
        pid = pid_file.display(),
        child = child_file.display()
    ));
    let owner = project
        .command(&project.run_args(&["--harness", "kiro-cli"]))
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn owner");
    let owner_pid = owner.id();
    let mut owner = KillOnDrop(owner);
    wait_for("the session to write both pids", || {
        let ready =
            |f: &Path| std::fs::read_to_string(f).is_ok_and(|t| t.trim().parse::<u32>().is_ok());
        ready(&pid_file) && ready(&child_file)
    });
    let read = |f: &Path| -> u32 { std::fs::read_to_string(f).unwrap().trim().parse().unwrap() };
    let (session, child) = (read(&pid_file), read(&child_file));
    let id = project.run_ids().remove(0);
    wait_for("the session group in the run state", || {
        std::fs::read_to_string(
            project
                .root
                .join(format!(".konductor/runs/{id}/state.json")),
        )
        .is_ok_and(|text| text.contains("session_group"))
    });
    assert!(alive(session) && alive(child));

    let sent = Command::new("/bin/kill")
        .args([
            format!("-{signal}"),
            "--".to_string(),
            owner_pid.to_string(),
        ])
        .status()
        .expect("run kill");
    assert!(sent.success());

    // Bounded: the owner gives the session a 10 second grace period at most.
    let until = Instant::now() + Duration::from_secs(30);
    let status = loop {
        if let Some(status) = owner.0.try_wait().unwrap() {
            break status;
        }
        assert!(
            Instant::now() < until,
            "the owner did not exit after {signal}"
        );
        std::thread::sleep(Duration::from_millis(25));
    };
    assert_eq!(status.code(), Some(1), "{status:?}");
    assert!(!alive(session), "the session ended");
    assert!(!alive(child), "the session's own child ended");
    let mut err = String::new();
    std::io::Read::read_to_string(owner.0.stderr.as_mut().unwrap(), &mut err).unwrap();
    assert!(err.contains("interrupted"), "{err}");
    // A user who waits for the session to end is told why.
    assert!(err.contains("stopping the session"), "{err}");
    let state = project.state(&id);
    assert_eq!(state["status"], "halted");
    assert_eq!(state["exit_code"], 1);
    assert!(state.get("session_group").is_none(), "{state}");
    assert_eq!(state["stages"]["plan"]["status"], "blocked", "{state}");
    assert_eq!(state["stages"]["implement"]["status"], "pending", "{state}");
}

#[test]
fn sigint_to_the_owner_ends_the_session_group_and_halts_the_run() {
    a_signal_to_the_owner_ends_the_session("sigint", "INT");
}

#[test]
fn sigterm_to_the_owner_ends_the_session_group_and_halts_the_run() {
    a_signal_to_the_owner_ends_the_session("sigterm", "TERM");
}

#[test]
fn sighup_to_the_owner_ends_the_session_group_and_halts_the_run() {
    a_signal_to_the_owner_ends_the_session("sighup", "HUP");
}

#[test]
fn sigquit_to_the_owner_ends_the_session_group_and_halts_the_run() {
    a_signal_to_the_owner_ends_the_session("sigquit", "QUIT");
}

// --- `kiro-cli` is found in absolute folders of PATH only ---------------------------------------------------------

/// Runs the `flow run` of hello-plan with `path` as the whole `PATH`.
fn run_with_path(project: &Project, path: &std::ffi::OsStr) -> Output {
    let args = project.run_args(&["--harness", "kiro-cli"]);
    project
        .command(&args)
        .env("PATH", path)
        .output()
        .expect("spawn konductor")
}

#[test]
fn a_kiro_cli_in_the_project_root_is_not_run_when_path_has_an_empty_or_relative_entry() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new("path-shadow").with_agents();
    let marker = project.root.join("ran");
    let script = project.root.join("kiro-cli");
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\necho ran > '{}'\necho '{SUCCESS}'\n",
            marker.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    // `/usr/bin:/bin` has no `kiro-cli`, and the empty entry and `.` both mean the project root, where the script is.
    for path in ["/usr/bin:/bin:", "/usr/bin:/bin:.", ":/usr/bin:/bin"] {
        let output = run_with_path(&project, std::ffi::OsStr::new(path));
        let err = stderr(&output);
        assert_eq!(exit(&output), 64, "{path}: {err}");
        assert!(err.contains("absolute folder of `PATH`"), "{path}: {err}");
        assert!(!marker.exists(), "{path}: the file in the project ran");
    }
}

#[test]
fn a_kiro_cli_in_an_absolute_folder_of_path_is_run() {
    let project = Project::new("path-absolute").with_agents();
    let marker = project.bin.join("ran");
    project.fake_kiro(&format!(
        "echo ran > '{}'\necho '{SUCCESS}'",
        marker.display()
    ));
    // An empty entry after the absolute folder changes nothing: the absolute one is found.
    let path = format!("{}:/usr/bin:/bin:", project.bin.display());
    let output = run_with_path(&project, std::ffi::OsStr::new(&path));
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(marker.exists());
}

#[test]
fn a_session_left_running_by_a_killed_owner_is_ended_by_the_next_run() {
    let project = Project::new("sweep").with_agents();
    let pid_file = project.bin.join("session.pid");
    let hang = project.bin.join("hang");
    std::fs::write(&hang, "").unwrap();
    let _cleanup = Cleanup(vec![pid_file.clone()]);
    // While `hang` exists the session starts a child and waits. Without it the session replies at once.
    project.fake_kiro(&format!(
        "if [ -e '{hang}' ]; then echo $$ > '{pid}'; sleep 600 & wait; fi\necho '{SUCCESS}'",
        hang = hang.display(),
        pid = pid_file.display()
    ));

    let mut owner: Child = project
        .command(&project.run_args(&["--harness", "kiro-cli"]))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn owner");
    // The group is in the state document while the session runs.
    let mut old = String::new();
    wait_for("the session group in the run state", || {
        let ids = project.run_ids();
        let Some(id) = ids.first() else { return false };
        let ready = std::fs::read_to_string(
            project
                .root
                .join(format!(".konductor/runs/{id}/state.json")),
        )
        .is_ok_and(|text| text.contains("session_group"));
        if ready {
            old.clone_from(id);
        }
        ready
    });
    let record = project.state(&old)["session_group"].clone();
    let pgid = u32::try_from(record["pgid"].as_u64().unwrap()).unwrap();
    wait_for("the session to write its pid", || pid_file.is_file());
    let session: u32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    // The session is a member of the recorded group. The group is led by `timeout` when it is installed, and by the
    // session itself otherwise.
    let group_of_session = Command::new("/bin/ps")
        .args(["-o", "pgid=", "-p", &session.to_string()])
        .output()
        .expect("run ps");
    assert_eq!(
        String::from_utf8_lossy(&group_of_session.stdout).trim(),
        pgid.to_string(),
        "the session runs in the recorded process group"
    );
    // The record names the time the session's limit ends, to the second.
    let deadline = record["deadline"]
        .as_str()
        .expect("a deadline in the record");
    assert!(
        deadline.ends_with('Z') && deadline.len() == 20,
        "{deadline}"
    );

    owner.kill().expect("SIGKILL the owner");
    owner.wait().unwrap();
    assert!(alive(session), "the session outlives its killed owner");
    assert_eq!(project.state(&old)["status"], "running");

    std::fs::remove_file(&hang).unwrap();
    let output = project.run(&["--harness", "kiro-cli"]);
    let err = stderr(&output);
    assert_eq!(exit(&output), 0, "{err}");
    assert!(!alive(session), "the next run ended the session's group");
    let group_note = format!(
        "note: Run {old} left a session running in process group {pgid} (its time limit ends at {deadline}). It was \
         ended."
    );
    let halted_note = format!("note: Run {old} was left running by process");
    let at = |needle: &str| {
        err.find(needle)
            .unwrap_or_else(|| panic!("{needle}\n{err}"))
    };
    assert!(at(&group_note) < at(&halted_note), "{err}");
    let ended = project.state(&old);
    assert_eq!(ended["status"], "halted");
    assert!(ended.get("session_group").is_none());
}

/// The session carries the marker that the run state records. A member that left the group is in a session and a group of
/// its own, so the group step cannot reach it: the next run lists it and leaves it running, and ends it only with
/// `--end-leftovers`. Linux only: the marker is made only where `/proc` can be read.
#[cfg(target_os = "linux")]
#[test]
fn a_member_that_left_the_group_is_listed_and_left_running_by_the_next_run() {
    a_session_with_a_member_that_left_the_group(&[]);
}

#[cfg(target_os = "linux")]
#[test]
fn the_next_run_ends_a_member_that_left_the_group_with_end_leftovers() {
    a_session_with_a_member_that_left_the_group(&["--end-leftovers"]);
}

/// A run whose owner is killed while its session holds a member started with `setsid`, then a second run with `extra`
/// among its arguments.
#[cfg(target_os = "linux")]
fn a_session_with_a_member_that_left_the_group(extra: &[&str]) {
    let project = Project::new(if extra.is_empty() {
        "marker"
    } else {
        "marker-flag"
    })
    .with_agents();
    let marker_file = project.bin.join("marker.out");
    let member_file = project.bin.join("member.pid");
    let hang = project.bin.join("hang");
    std::fs::write(&hang, "").unwrap();
    let _cleanup = Cleanup(vec![member_file.clone()]);
    project.fake_kiro(&format!(
        "if [ -e '{hang}' ]; then echo \"$KONDUCTOR_SESSION_MARKER\" > '{marker}'; setsid sleep 600 & echo $! > '{member}'; \
         wait; fi\necho '{SUCCESS}'",
        hang = hang.display(),
        marker = marker_file.display(),
        member = member_file.display()
    ));

    let mut owner: Child = project
        .command(&project.run_args(&["--harness", "kiro-cli"]))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn owner");
    let mut old = String::new();
    wait_for("the session group in the run state", || {
        let ids = project.run_ids();
        let Some(id) = ids.first() else { return false };
        let ready = std::fs::read_to_string(
            project
                .root
                .join(format!(".konductor/runs/{id}/state.json")),
        )
        .is_ok_and(|text| text.contains("session_group"));
        if ready {
            old.clone_from(id);
        }
        ready
    });
    wait_for("the session to write its marker and its member", || {
        std::fs::read_to_string(&marker_file).is_ok_and(|text| text.ends_with('\n'))
            && std::fs::read_to_string(&member_file).is_ok_and(|text| text.ends_with('\n'))
    });
    let record = project.state(&old)["session_group"].clone();
    let recorded = record["marker"].as_str().expect("a marker in the record");
    assert_eq!(recorded.len(), 32, "{recorded}");
    assert!(
        recorded
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        "{recorded}"
    );
    assert_eq!(
        std::fs::read_to_string(&marker_file).unwrap().trim(),
        recorded,
        "the session's environment holds the marker that the run state records"
    );
    let pgid = u32::try_from(record["pgid"].as_u64().unwrap()).unwrap();
    let member: u32 = std::fs::read_to_string(&member_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(alive(member));

    owner.kill().expect("SIGKILL the owner");
    owner.wait().unwrap();
    assert!(alive(member), "the member outlives its killed owner");

    std::fs::remove_file(&hang).unwrap();
    let mut args = vec!["--harness", "kiro-cli"];
    args.extend_from_slice(extra);
    let output = project.run(&args);
    let err = stderr(&output);
    assert_eq!(exit(&output), 0, "{err}");
    if extra.is_empty() {
        // Without the flag the member is listed with its number, name and start time, and left running.
        assert!(
            alive(member),
            "the next run ended a member that left the group: {err}"
        );
        assert!(
            err.contains(&format!(
                "note: Run {old} left 1 process(es) that carry the session marker but are not in process group {pgid}, so they were not ended."
            )),
            "{err}"
        );
        assert!(
            err.contains(&format!("  {member} sleep (started ")),
            "{err}"
        );
        assert!(
            err.contains(&format!("To end them, run `kill {member}`"))
                && err.contains("shown once"),
            "{err}"
        );
    } else {
        assert!(!alive(member), "the next run ended the member: {err}");
        assert!(
            err.contains(&format!(
                "note: Run {old} left 1 process(es) that still carried the session marker (process group {pgid}): sleep {member}. They were ended."
            )),
            "{err}"
        );
    }
    // The marker is not in what the run printed, but it is in the state while the session runs, and the state of an
    // ended run holds no group.
    assert!(project.state(&old).get("session_group").is_none());
}

#[test]
fn a_session_group_that_cannot_be_ended_is_a_warning_even_under_json() {
    // A record with a group number that no process has: nothing is signalled and the run still ends.
    let project = Project::new("gone").with_agents();
    project.fake_kiro(&format!("echo '{SUCCESS}'"));
    let first = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&first), 0);
    let old = project.run_ids().remove(0);
    let path = project
        .root
        .join(format!(".konductor/runs/{old}/state.json"));
    let mut state: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    state["status"] = "running".into();
    state["finished_at"] = serde_json::Value::Null;
    state["exit_code"] = serde_json::Value::Null;
    state["stages"]["implement"] = serde_json::json!({"status": "running"});
    state["session_group"] = serde_json::json!({"pgid": 1, "started": "linux:x:1"});
    std::fs::write(&path, serde_json::to_string_pretty(&state).unwrap()).unwrap();

    let output = project.run(&["--harness", "kiro-cli", "--json"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(
        stderr(&output).contains(&format!("warning: Run {old} left a session running in process group 1, and it could not be ended")),
        "{}",
        stderr(&output)
    );
    assert_eq!(project.state(&old)["status"], "halted");
}

/// An abandoned run whose recorded group is a leader that is alive with the recorded start time, and the second run
/// over it with `extra` among its arguments. Gives the output of the second run and the id of the abandoned run.
#[cfg(target_os = "linux")]
fn run_over_a_group_that_the_sweep_ends(label: &str, extra: &[&str]) -> (Output, String, bool) {
    let project = Project::new(label).with_agents();
    project.fake_kiro(&format!("echo '{SUCCESS}'"));
    let first = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&first), 0);
    let old = project.run_ids().remove(0);
    let leader = common::Leader::start();
    let path = project
        .root
        .join(format!(".konductor/runs/{old}/state.json"));
    let mut state: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    state["status"] = "running".into();
    state["finished_at"] = serde_json::Value::Null;
    state["exit_code"] = serde_json::Value::Null;
    state["stages"]["implement"] = serde_json::json!({"status": "running"});
    state["session_group"] = serde_json::json!({"pgid": leader.pid, "started": leader.started()});
    std::fs::write(&path, serde_json::to_string_pretty(&state).unwrap()).unwrap();

    let mut args = vec!["--harness", "kiro-cli"];
    args.extend_from_slice(extra);
    let output = project.run(&args);
    wait_for("the leader to end", || !alive(leader.pid));
    let ended = project.state(&old)["status"] == "halted";
    (output, old, ended)
}

/// Linux only: the start time of a group is read from `/proc`.
#[cfg(target_os = "linux")]
#[test]
fn a_group_that_the_sweep_ends_is_noted_for_a_person() {
    let (output, old, halted) = run_over_a_group_that_the_sweep_ends("note-human", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(halted);
    assert!(
        stderr(&output).contains(&format!(
            "note: Run {old} left a session running in process group"
        )),
        "{}",
        stderr(&output)
    );
}

/// Linux only: the start time of a group is read from `/proc`.
#[cfg(target_os = "linux")]
#[test]
fn a_group_that_the_sweep_ends_is_not_noted_under_json_and_the_json_is_one_object() {
    let (output, old, halted) = run_over_a_group_that_the_sweep_ends("note-json", &["--json"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(halted);
    assert!(
        !stderr(&output).contains(&format!("Run {old} left a session running")),
        "{}",
        stderr(&output)
    );
    let json: serde_json::Value =
        serde_json::from_str(stdout(&output).trim()).expect("one JSON object");
    assert_eq!(json["status"], "passed");
}

#[test]
fn without_timeout_on_path_one_warning_names_the_cost_and_the_run_still_passes() {
    let project = Project::new("no-timeout").with_agents();
    project.fake_kiro(&format!("echo '{SUCCESS}'"));
    // PATH holds only the folder of the fake `kiro-cli`, which has no `timeout` or `gtimeout`.
    let output = project
        .command(&project.run_args(&["--harness", "kiro-cli"]))
        .env("PATH", &project.bin)
        .output()
        .expect("run the binary");
    let err = stderr(&output);
    assert_eq!(exit(&output), 0, "{err}");
    assert_eq!(
        err.matches("warning: Neither `timeout` nor `gtimeout`")
            .count(),
        1,
        "{err}"
    );
    assert_eq!(err.lines().count(), 1, "{err}");
    // The limit is still enforced by the run itself, and the state does not change shape.
    assert_eq!(project.state(&project.run_ids()[0])["status"], "passed");
}

#[test]
fn with_timeout_on_path_no_warning_is_printed() {
    if !timeout_on_path() {
        eprintln!(
            "skipped: neither `timeout` nor `gtimeout` is on PATH, so the warning is expected"
        );
        return;
    }
    let project = Project::new("timeout-ok").with_agents();
    project.fake_kiro(&format!("echo '{SUCCESS}'"));
    let output = project.run(&["--harness", "kiro-cli"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(
        stderr(&output),
        "",
        "no line on stderr when the limit has a program to hold it"
    );
}
