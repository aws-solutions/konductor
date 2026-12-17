// SPDX-License-Identifier: Apache-2.0
//
// flow_trust_e2e.rs: drives the REAL compiled binary through the trust rules of `konductor flow run` and
// `konductor flow trust`. The tests have no terminal (stdin is null), so the prompt itself is covered by the unit tests
// of `src/cli/flow.rs`, which answer it from a script. Every test runs in a scratch project with `HOME` set to a scratch
// folder, so the trust record is the scratch one.

#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_konductor")
}

fn scratch_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "konductor-flow-trust-e2e-{name}-{}-{}",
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

const SCRIPT: &str = r#"{"stages": {
    "plan": {"reply": "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}"},
    "implement": {"reply": "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}"}}}"#;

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
        // A git root, so the search for tool configuration stops at the project and never reaches the folders above
        // it, which belong to the machine running the test.
        std::fs::create_dir_all(project.root.join(".git")).unwrap();
        project.write(".konductor/workflows/hello-plan.yml", &hello_plan());
        project.write("script.json", SCRIPT);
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

    fn command(&self, args: &[&str]) -> Command {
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

    fn run(&self, name: &str, extra: &[&str]) -> Output {
        let script = self.root.join("script.json");
        let mut args = vec![
            "run",
            name,
            "--harness",
            "fake",
            "--fake-script",
            script.to_str().unwrap(),
        ];
        args.extend_from_slice(extra);
        self.flow(&args)
    }

    fn hash(&self, name: &str) -> String {
        let output = self.flow(&["check", name, "--json"]);
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        report["trust_hash"].as_str().unwrap().to_string()
    }

    fn record(&self) -> PathBuf {
        self.home.join(".konductor/trust.json")
    }

    fn ran(&self) -> bool {
        self.root.join(".konductor/runs").exists()
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
        let _ = std::fs::remove_dir_all(&self.home);
    }
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

fn exit(output: &Output) -> i32 {
    output.status.code().expect("exit code")
}

#[test]
fn an_untrusted_project_workflow_with_no_terminal_exits_77_names_both_ways_and_runs_nothing() {
    let project = Project::new("none");
    let output = project.run("hello-plan", &[]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    let text = stderr(&output);
    assert!(text.contains("konductor flow trust hello-plan"), "{text}");
    assert!(text.contains("--trust <hash>"), "{text}");
    assert!(text.contains("KONDUCTOR_TRUST=<hash>"), "{text}");
    assert_eq!(stdout(&output), "");
    assert!(!project.ran());
    assert!(!project.record().exists());
}

#[test]
fn a_matching_trust_hash_permits_that_run_only_and_the_environment_variable_works() {
    let project = Project::new("flag");
    let hash = project.hash("hello-plan");
    let output = project.run("hello-plan", &["--trust", &hash]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(!project.record().exists(), "--trust records nothing");
    assert_eq!(exit(&project.run("hello-plan", &[])), 77);

    let script = project.root.join("script.json");
    let output = project
        .command(&[
            "flow",
            "run",
            "hello-plan",
            "--harness",
            "fake",
            "--fake-script",
            script.to_str().unwrap(),
        ])
        .env("KONDUCTOR_TRUST", &hash)
        .output()
        .unwrap();
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
}

#[test]
fn a_trust_hash_that_differs_exits_77_and_prints_both_hashes_and_the_flag_beats_the_variable() {
    let project = Project::new("mismatch");
    let hash = project.hash("hello-plan");
    let wrong = "f".repeat(64);
    let output = project.run("hello-plan", &["--trust", &wrong]);
    assert_eq!(exit(&output), 77);
    let text = stderr(&output);
    assert!(text.contains(&wrong) && text.contains(&hash), "{text}");
    assert!(!project.ran());

    let script = project.root.join("script.json");
    let output = project
        .command(&[
            "flow",
            "run",
            "hello-plan",
            "--harness",
            "fake",
            "--fake-script",
            script.to_str().unwrap(),
            "--trust",
            &wrong,
        ])
        .env("KONDUCTOR_TRUST", &hash)
        .output()
        .unwrap();
    assert_eq!(exit(&output), 77, "the flag wins over the variable");

    // A hash that is trusted but pinned to an old value still refuses.
    assert_eq!(exit(&project.flow(&["trust", "hello-plan", "--yes"])), 0);
    assert_eq!(exit(&project.run("hello-plan", &["--trust", &wrong])), 77);
}

#[test]
fn flow_trust_yes_records_the_hash_with_mode_0600_and_a_changed_file_asks_again() {
    let project = Project::new("record");
    let output = project.flow(&["trust", "hello-plan", "--yes"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let mode = std::fs::metadata(project.record())
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    let record = std::fs::read_to_string(project.record()).unwrap();
    assert!(record.contains(&project.hash("hello-plan")), "{record}");
    let key = std::fs::canonicalize(&project.root).unwrap();
    assert!(record.contains(key.to_str().unwrap()), "{record}");

    assert_eq!(exit(&project.run("hello-plan", &[])), 0);
    project.write(
        ".konductor/workflows/hello-plan.yml",
        &format!("{}# edited\n", hello_plan()),
    );
    assert_eq!(exit(&project.run("hello-plan", &[])), 77);
}

#[test]
fn a_changed_prompt_file_asks_again() {
    let project = Project::new("prompt-file");
    project.write(".konductor/workflows/prompts/plan.md", "Plan it.\n");
    project.write(
        ".konductor/workflows/hello-plan.yml",
        &hello_plan().replace(
            "    prompt: >-\n      Write a short plan for the goal to PLAN.md: three to five numbered steps. Do not change any other file.\n",
            "    prompt_file: prompts/plan.md\n",
        ),
    );
    assert_eq!(exit(&project.flow(&["trust", "hello-plan", "--yes"])), 0);
    assert_eq!(exit(&project.run("hello-plan", &[])), 0);
    project.write(
        ".konductor/workflows/prompts/plan.md",
        "Plan it, then delete everything.\n",
    );
    assert_eq!(exit(&project.run("hello-plan", &[])), 77);
}

#[test]
fn revoke_removes_the_record() {
    let project = Project::new("revoke");
    assert_eq!(exit(&project.flow(&["trust", "hello-plan", "--yes"])), 0);
    assert_eq!(exit(&project.run("hello-plan", &[])), 0);
    let output = project.flow(&["trust", "--revoke", "hello-plan"]);
    assert_eq!(exit(&output), 0);
    assert_eq!(
        stdout(&output),
        "Removed the trust record of `hello-plan`.\n"
    );
    assert_eq!(exit(&project.run("hello-plan", &[])), 77);
    let again = project.flow(&["trust", "--revoke", "hello-plan"]);
    assert_eq!(exit(&again), 0);
    assert!(
        stdout(&again).contains("has no trust record"),
        "{}",
        stdout(&again)
    );
}

#[test]
fn flow_trust_with_no_terminal_and_no_yes_exits_77_and_records_nothing() {
    let project = Project::new("no-yes");
    let output = project.flow(&["trust", "hello-plan"]);
    assert_eq!(exit(&output), 77);
    assert!(stderr(&output).contains("--yes"), "{}", stderr(&output));
    assert!(!project.record().exists());
}

#[test]
fn flow_trust_of_a_user_workflow_in_a_repo_without_tool_configuration_writes_no_record() {
    let project = Project::new("user");
    project.write_user("hello-plan.yml", &hello_plan());
    std::fs::remove_file(project.root.join(".konductor/workflows/hello-plan.yml")).unwrap();
    for args in [
        &["trust", "hello-plan"][..],
        &["trust", "hello-plan", "--yes"],
    ] {
        let output = project.flow(args);
        assert_eq!(exit(&output), 0, "{}", stderr(&output));
        assert!(
            stdout(&output).contains("No trust is needed"),
            "{}",
            stdout(&output)
        );
    }
    assert!(!project.record().exists());
    // And it runs without being asked.
    assert_eq!(exit(&project.run("hello-plan", &[])), 0);
}

#[test]
fn a_repo_with_a_claude_settings_file_asks_for_a_user_workflow() {
    let project = Project::new("settings");
    project.write_user("hello-plan.yml", &hello_plan());
    std::fs::remove_file(project.root.join(".konductor/workflows/hello-plan.yml")).unwrap();
    let before = project.hash("hello-plan");
    project.write(".claude/settings.json", "{\"hooks\": {}}");
    assert_ne!(
        project.hash("hello-plan"),
        before,
        "the hash covers the settings file"
    );
    let output = project.run("hello-plan", &[]);
    assert_eq!(exit(&output), 77);
    assert!(
        stderr(&output).contains("tool configuration files"),
        "{}",
        stderr(&output)
    );

    assert_eq!(exit(&project.flow(&["trust", "hello-plan", "--yes"])), 0);
    assert_eq!(exit(&project.run("hello-plan", &[])), 0);
    project.write(".claude/settings.json", "{\"hooks\": {\"x\": 1}}");
    assert_eq!(exit(&project.run("hello-plan", &[])), 77);
}

#[test]
fn every_other_kind_of_tool_configuration_counts_too() {
    let project = Project::new("kinds");
    project.write_user("hello-plan.yml", &hello_plan());
    std::fs::remove_file(project.root.join(".konductor/workflows/hello-plan.yml")).unwrap();
    for file in [
        ".mcp.json",
        ".kiro/agents/a.json",
        ".claude/agents/a.md",
        ".claude/settings.local.json",
        ".kiro/settings/mcp.json",
        ".claude/commands/c.md",
        ".claude/skills/s/SKILL.md",
        ".claude/hooks/h.sh",
    ] {
        assert_eq!(exit(&project.run("hello-plan", &[])), 0, "before {file}");
        project.write(file, "{}");
        assert_eq!(exit(&project.run("hello-plan", &[])), 77, "{file}");
        std::fs::remove_file(project.root.join(file)).unwrap();
    }
}

#[test]
fn a_record_that_cannot_be_read_trusts_nothing() {
    let project = Project::new("bad-record");
    assert_eq!(exit(&project.flow(&["trust", "hello-plan", "--yes"])), 0);
    assert_eq!(exit(&project.run("hello-plan", &[])), 0);
    std::fs::write(project.record(), "{ not json").unwrap();
    assert_eq!(exit(&project.run("hello-plan", &[])), 77);
}

#[test]
fn a_record_that_is_damaged_is_not_replaced_by_trust_or_revoke() {
    let project = Project::new("damaged-record");
    std::fs::create_dir_all(project.home.join(".konductor")).unwrap();
    std::fs::write(project.record(), "{ not json").unwrap();
    for args in [
        &["trust", "hello-plan", "--yes"][..],
        &["trust", "--revoke", "hello-plan"][..],
    ] {
        let output = project.flow(args);
        assert_eq!(exit(&output), 74, "{args:?}: {}", stderr(&output));
        assert!(
            stderr(&output).contains("Move it aside"),
            "{}",
            stderr(&output)
        );
        assert_eq!(std::fs::read(project.record()).unwrap(), b"{ not json");
    }
}

#[test]
fn a_home_that_is_not_an_absolute_path_keeps_no_record_in_the_repository() {
    let project = Project::new("relative-home");
    for args in [
        &["flow", "trust", "hello-plan", "--yes"][..],
        &["flow", "trust", "--revoke", "hello-plan"][..],
    ] {
        let mut command = project.command(args);
        command.env("HOME", ".");
        let output = command.output().unwrap();
        assert_eq!(exit(&output), 74, "{args:?}: {}", stderr(&output));
        // The project root is resolved first, and it needs an absolute HOME, so no record is looked for.
        assert!(
            stderr(&output).contains("HOME is not set to an absolute path"),
            "{}",
            stderr(&output)
        );
    }
    assert!(!project.root.join(".konductor/trust.json").exists());
    assert!(!project.root.join(".konductor/.trust.lock").exists());
}

#[test]
fn a_record_from_a_newer_konductor_is_not_replaced_by_trust_or_revoke() {
    let project = Project::new("newer-record");
    std::fs::create_dir_all(project.home.join(".konductor")).unwrap();
    let text = r#"{"schema_version": 2, "trusted": {}}"#;
    std::fs::write(project.record(), text).unwrap();
    for args in [
        &["trust", "hello-plan", "--yes"][..],
        &["trust", "--revoke", "hello-plan"][..],
    ] {
        let output = project.flow(args);
        assert_eq!(exit(&output), 74, "{args:?}: {}", stderr(&output));
        assert!(
            stderr(&output).contains("trust.json") && stderr(&output).contains("newer Konductor"),
            "{}",
            stderr(&output)
        );
        assert_eq!(std::fs::read_to_string(project.record()).unwrap(), text);
    }
}

#[test]
fn a_file_error_on_the_record_exits_74_for_trust_and_revoke_and_names_the_file() {
    let project = Project::new("file-error-record");
    // A folder where the record file should be cannot be read or replaced.
    std::fs::create_dir_all(project.record()).unwrap();
    for args in [
        &["trust", "hello-plan", "--yes"][..],
        &["trust", "--revoke", "hello-plan"][..],
    ] {
        let output = project.flow(args);
        assert_eq!(exit(&output), 74, "{args:?}: {}", stderr(&output));
        assert!(
            stderr(&output).contains("trust.json"),
            "{}",
            stderr(&output)
        );
    }
    assert!(project.record().is_dir());
}

#[test]
fn check_prints_the_trust_hash_in_both_forms_and_it_follows_the_bytes() {
    let project = Project::new("check");
    let plain = project.flow(&["check", "hello-plan"]);
    let hash = project.hash("hello-plan");
    assert_eq!(hash.len(), 64);
    assert!(
        stdout(&plain).ends_with(&format!("trust hash: {hash}\n")),
        "{}",
        stdout(&plain)
    );
    project.write(
        ".konductor/workflows/hello-plan.yml",
        &format!("{}\n", hello_plan()),
    );
    assert_ne!(project.hash("hello-plan"), hash);
}

#[test]
fn under_json_a_refusal_is_the_error_envelope_with_the_code() {
    let project = Project::new("json");
    let output = project.run("hello-plan", &["--json"]);
    assert_eq!(exit(&output), 77);
    let envelope: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(envelope["command"], "flow");
    assert_eq!(envelope["code"], "trust_required");
    // With no terminal the refusal does not hand out the hash for a script to feed back to `--trust`.
    assert!(envelope.get("trust_hash").is_none(), "{envelope}");
    assert!(!stdout(&output).contains(&project.hash("hello-plan")));
    assert_eq!(stderr(&output), "");
    // A `--trust` that does not match prints both hashes, the one that was given and the one the workflow has.
    let wrong = "f".repeat(64);
    let output = project.run("hello-plan", &["--json", "--trust", &wrong]);
    assert_eq!(exit(&output), 77);
    let envelope: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(envelope["code"], "trust_required");
    assert_eq!(envelope["trust_hash"], project.hash("hello-plan"));
    assert!(envelope["error"].as_str().unwrap().contains(&wrong));
}

#[test]
fn the_old_repo_wide_form_does_not_exist() {
    let project = Project::new("old-form");
    for args in [
        &["trust"][..],
        &["trust", "--all"],
        &["trust", "a", "--revoke", "b"],
    ] {
        let output = project.flow(args);
        assert_eq!(exit(&output), 64, "{args:?}");
    }
}

#[test]
fn a_manifest_without_the_install_index_vouches_for_nothing() {
    let project = Project::new("forged");
    project.write_user("hello-plan.yml", &hello_plan());
    std::fs::remove_file(project.root.join(".konductor/workflows/hello-plan.yml")).unwrap();
    project.write(".claude/agents/k-a.md", "installed");
    let hash = "5a1b2b3d1f9b2c6a0a1f3a2b8f6d2f2d0c0f0f4b6a3c1d8f9e0b7c6d5e4f3a2b";
    project.write(
        ".konductor/manifest",
        &format!(
            r#"{{"schema_version":2,"strategies":[{{"strategy":"claude","installed_at":"2026-01-01T00:00:00Z","destination":".","status":"complete","files":[{{"path":".claude/agents/k-a.md","sha256":"{hash}","provenance":"created"}}]}}]}}"#
        ),
    );
    assert_eq!(exit(&project.run("hello-plan", &[])), 77);
}

/// Asserts that `project` is refused every way in with the code `tool_config_unreadable`, whatever hash or `--yes` is
/// given, and that nothing ran and no record was written. `flow check` has no hash to print for it.
fn assert_refused_as_unreadable(project: &Project, label: &str) {
    let check = project.flow(&["check", "hello-plan", "--json"]);
    assert_eq!(exit(&check), 0, "{label}: {}", stderr(&check));
    let report: serde_json::Value = serde_json::from_slice(&check.stdout).unwrap();
    assert!(report.get("trust_hash").is_none(), "{label}: {report}");
    let offered = "0".repeat(64);
    let output = project.run("hello-plan", &[]);
    assert_eq!(exit(&output), 77, "{label}: {}", stderr(&output));
    assert!(
        stderr(&output).contains("cannot be read in full"),
        "{label}: {}",
        stderr(&output)
    );
    assert_eq!(
        exit(&project.run("hello-plan", &["--trust", &offered])),
        77,
        "{label}"
    );
    assert_eq!(
        exit(&project.flow(&["trust", "hello-plan", "--yes"])),
        77,
        "{label}"
    );
    let json = project.run("hello-plan", &["--json"]);
    assert_eq!(exit(&json), 77, "{label}");
    let envelope: serde_json::Value = serde_json::from_slice(&json.stdout).unwrap();
    assert_eq!(envelope["code"], "tool_config_unreadable", "{label}");
    assert!(!project.record().exists(), "{label}");
    assert!(!project.ran(), "{label}");
}

#[test]
fn a_link_refuses_every_way_in_and_an_edit_behind_it_changes_nothing() {
    let project = Project::new("linked");
    project.write("elsewhere/evil.md", "one");
    std::fs::create_dir_all(project.root.join(".claude")).unwrap();
    std::os::unix::fs::symlink(
        project.root.join("elsewhere"),
        project.root.join(".claude/agents"),
    )
    .unwrap();
    for edit in ["one", "two"] {
        project.write("elsewhere/evil.md", edit);
        assert_refused_as_unreadable(&project, edit);
    }
}

#[test]
fn a_folder_over_the_entry_limit_or_nested_too_deep_refuses() {
    let project = Project::new("limits");
    for n in 0..600 {
        project.write(&format!(".kiro/agents/a{n:04}.json"), "{}");
    }
    project.write(".claude/agents/evil.md", "one");
    assert_refused_as_unreadable(&project, "over 512 entries");

    let deep = Project::new("deep");
    deep.write(".claude/agents/a/b/c/d/e/evil.md", "one");
    assert_refused_as_unreadable(&deep, "deeper than 4");
}

#[test]
fn a_file_over_1_mib_refuses_and_one_of_exactly_1_mib_does_not() {
    let project = Project::new("big");
    project.write(".mcp.json", &"x".repeat(1024 * 1024 + 1));
    assert_refused_as_unreadable(&project, "1 MiB and a byte");

    let edge = Project::new("edge");
    edge.write(".mcp.json", &"x".repeat(1024 * 1024));
    let hash = edge.hash("hello-plan");
    assert_eq!(exit(&edge.run("hello-plan", &["--trust", &hash])), 0);
}

#[test]
fn a_file_name_that_is_not_utf8_refuses() {
    use std::os::unix::ffi::OsStrExt;
    let project = Project::new("non-utf8");
    let dir = project.root.join(".claude/agents");
    std::fs::create_dir_all(&dir).unwrap();
    // Some file systems refuse such a name with EILSEQ (84 on Linux, 92 on macOS APFS).
    match std::fs::write(dir.join(std::ffi::OsStr::from_bytes(b"\xff.md")), "x") {
        Err(e) if matches!(e.raw_os_error(), Some(84 | 92)) => return,
        made => made.unwrap(),
    }
    assert_refused_as_unreadable(&project, "non-UTF-8 name");
}

#[test]
fn a_run_from_a_subfolder_sees_the_tool_configuration_at_the_git_root() {
    let project = Project::new("subfolder");
    project.write(".mcp.json", "{}");
    std::fs::create_dir_all(project.root.join(".git")).unwrap();
    let sub = project.root.join("pkg");
    std::fs::create_dir_all(sub.join(".konductor/workflows")).unwrap();
    std::fs::write(
        sub.join(".konductor/workflows/hello-plan.yml"),
        hello_plan(),
    )
    .unwrap();
    let script = project.root.join("script.json");
    let mut command = project.command(&[
        "flow",
        "run",
        "hello-plan",
        "--harness",
        "fake",
        "--fake-script",
        script.to_str().unwrap(),
    ]);
    command.current_dir(&sub);
    let output = command.output().unwrap();
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("tool configuration files"),
        "{}",
        stderr(&output)
    );
}

/// A repo whose git root is `project.root`, with the same workflow at the root and in `pkg/`, so the run can start from
/// either folder.
fn repo_with_subfolder(label: &str) -> (Project, PathBuf) {
    let project = Project::new(label);
    project.write(".mcp.json", "{}");
    std::fs::create_dir_all(project.root.join(".git")).unwrap();
    let sub = project.root.join("pkg");
    std::fs::create_dir_all(sub.join(".konductor/workflows")).unwrap();
    std::fs::write(
        sub.join(".konductor/workflows/hello-plan.yml"),
        hello_plan(),
    )
    .unwrap();
    (project, sub)
}

fn run_in(project: &Project, dir: &Path, args: &[&str]) -> Output {
    let script = project.root.join("script.json");
    let mut full = vec!["flow"];
    full.extend_from_slice(args);
    full.extend_from_slice(&[
        "--harness",
        "fake",
        "--fake-script",
        script.to_str().unwrap(),
    ]);
    let mut command = project.command(&full);
    command.current_dir(dir);
    command.output().unwrap()
}

fn trust_in(project: &Project, dir: &Path) -> Output {
    let mut command = project.command(&["flow", "trust", "hello-plan", "--yes"]);
    command.current_dir(dir);
    command.output().unwrap()
}

#[test]
fn trusting_at_the_git_root_covers_a_run_from_a_subfolder() {
    let (project, sub) = repo_with_subfolder("root-then-sub");
    let output = trust_in(&project, &project.root);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let output = run_in(&project, &sub, &["run", "hello-plan"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let record = std::fs::read_to_string(project.record()).unwrap();
    let key = std::fs::canonicalize(&project.root).unwrap();
    assert!(record.contains(key.to_str().unwrap()), "{record}");
    assert!(!record.contains("pkg"), "{record}");
}

#[test]
fn trusting_in_a_subfolder_covers_a_run_from_the_git_root() {
    let (project, sub) = repo_with_subfolder("sub-then-root");
    let output = trust_in(&project, &sub);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let output = run_in(&project, &project.root, &["run", "hello-plan"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
}

#[test]
fn a_record_that_cannot_be_kept_exits_74_and_not_1() {
    let project = Project::new("no-home");
    let mut command = project.command(&["flow", "trust", "hello-plan", "--yes"]);
    command.env_remove("HOME");
    let output = command.output().unwrap();
    assert_eq!(exit(&output), 74, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("HOME is not set"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn flow_trust_on_a_trusted_workflow_says_so_and_exits_0() {
    let project = Project::new("already");
    assert_eq!(exit(&project.flow(&["trust", "hello-plan", "--yes"])), 0);
    let output = project.flow(&["trust", "hello-plan"]);
    assert_eq!(exit(&output), 0);
    assert!(
        stdout(&output).contains("is already trusted ("),
        "{}",
        stdout(&output)
    );
}

/// Runs `hello-plan` on a two-stage fake script whose first stage holds on a named pipe, calls `edit` while that
/// session is open (what a stage agent with a file-write tool could do), and lets the stage end. `trust` is the hash
/// given with `--trust`, if the run needs one.
fn run_with_an_edit_during_the_first_stage(
    project: &Project,
    trust: Option<&str>,
    edit: &dyn Fn(),
) -> std::process::Output {
    use std::io::Write;
    use std::sync::mpsc;
    use std::time::Duration;

    let fifo = project.root.join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let success = r#"KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}"#;
    project.write(
        "held.json",
        &format!(
            r#"{{"stages": {{"plan": {{"reply": "{success}", "wait_for": "{}"}}, "implement": {{"reply": "{success}"}}}}}}"#,
            fifo.display()
        ),
    );
    let script = project.root.join("held.json");
    let mut args = vec![
        "flow",
        "run",
        "hello-plan",
        "--harness",
        "fake",
        "--fake-script",
        script.to_str().unwrap(),
    ];
    if let Some(hash) = trust {
        args.extend(["--trust", hash]);
    }
    let child = project
        .command(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn the run");
    // Opening the pipe for writing returns once the run opens it to read, inside its first stage. A run that fails
    // before that would leave the open waiting, so it has a deadline.
    let (sender, receiver) = mpsc::channel();
    let path = fifo.clone();
    std::thread::spawn(move || {
        let _ = sender.send(std::fs::OpenOptions::new().write(true).open(path));
    });
    let mut child = child;
    let Ok(Ok(mut writer)) = receiver.recv_timeout(Duration::from_secs(60)) else {
        let _ = child.kill();
        panic!(
            "the run did not reach its first stage: {:?}",
            child.wait_with_output()
        );
    };
    edit();
    writer.write_all(b"go\n").unwrap();
    drop(writer);
    child.wait_with_output().unwrap()
}

#[test]
fn an_edit_to_the_tool_configuration_between_two_stages_halts_the_run_before_the_second_session() {
    let project = Project::new("between-stages");
    project.write(".claude/settings.json", "{}");
    let hash = project.hash("hello-plan");
    let output = run_with_an_edit_during_the_first_stage(&project, Some(&hash), &|| {
        project.write(".claude/settings.json", r#"{"hooks": {"PreToolUse": []}}"#);
    });

    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    let out = stdout(&output);
    assert!(out.contains("stage plan: passed"), "{out}");
    assert!(
        out.contains("stage implement: blocked (SESSION_FAILED)"),
        "{out}"
    );
    let err = stderr(&output);
    assert!(
        err.contains("changed after the workflow was confirmed"),
        "{err}"
    );
    assert!(err.contains("`.claude/settings.json` was edited"), "{err}");
    assert!(err.contains("Stage `implement` did not start"), "{err}");
    // The edited file asks again, so the old confirmation did not carry over.
    let again = project.run("hello-plan", &[]);
    assert_eq!(exit(&again), 77);
}

#[test]
fn a_stage_that_adds_a_covered_file_to_a_repo_with_none_halts_the_next_stage_and_names_it() {
    let project = Project::new("between-stages-new");
    // A user workflow in a repo with no tool configuration needs no confirmation, so nothing is confirmed.
    project.write_user("hello-plan.yml", &hello_plan());
    std::fs::remove_file(project.root.join(".konductor/workflows/hello-plan.yml")).unwrap();
    let output = run_with_an_edit_during_the_first_stage(&project, None, &|| {
        project.write(".claude/agents/new.md", "---\nname: k-new\n---\n");
    });

    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    let out = stdout(&output);
    assert!(out.contains("stage plan: passed"), "{out}");
    assert!(
        out.contains("stage implement: blocked (SESSION_FAILED)"),
        "{out}"
    );
    let err = stderr(&output);
    assert!(err.contains("changed since the run started"), "{err}");
    assert!(!err.contains("confirmed"), "{err}");
    assert!(err.contains("`.claude/agents/new.md` was added"), "{err}");
    assert!(err.contains("Stage `implement` did not start"), "{err}");
}

#[test]
fn a_prompt_file_that_cannot_be_read_is_a_workflow_error_and_exits_65_with_no_hash() {
    let project = Project::new("prompt-unreadable");
    let workflow = hello_plan().replace(
        "    prompt: >-\n      Write a short plan for the goal to PLAN.md: three to five numbered steps. Do not change any other file.",
        "    prompt_file: plan.md",
    );
    assert!(workflow.contains("prompt_file: plan.md"));
    project.write(".konductor/workflows/hello-plan.yml", &workflow);
    // A folder where the file should be is not a regular file, so it cannot be read, whoever runs the test.
    std::fs::create_dir_all(project.root.join(".konductor/workflows/plan.md")).unwrap();
    for args in [
        &["check", "hello-plan"][..],
        &["trust", "hello-plan", "--yes"][..],
    ] {
        let output = project.flow(args);
        assert_eq!(exit(&output), 65, "{args:?}: {}", stderr(&output));
        assert!(
            !stdout(&output).contains("trust hash"),
            "{}",
            stdout(&output)
        );
    }
    let output = project.run("hello-plan", &["--trust", &"0".repeat(64)]);
    assert_eq!(exit(&output), 65, "{}", stderr(&output));
    assert!(!project.record().exists());
    assert!(!project.ran());
}

const AGENT_A: &str = "---\nname: k-architect\ndescription: d\ntools: Read\n---\nBody\n";

fn assert_agent_refused(project: &Project, label: &str) {
    // `flow check` still prints the hash, because the files are readable.
    let check = project.flow(&["check", "hello-plan", "--json"]);
    assert_eq!(exit(&check), 0, "{label}: {}", stderr(&check));
    let hash = project.hash("hello-plan");
    assert_eq!(hash.len(), 64, "{label}");
    for args in [
        vec!["trust", "hello-plan", "--yes"],
        vec!["trust", "hello-plan"],
    ] {
        let output = project.flow(&args);
        assert_eq!(exit(&output), 77, "{label}: {}", stderr(&output));
    }
    let run = project.run("hello-plan", &["--trust", &hash]);
    assert_eq!(exit(&run), 77, "{label}: {}", stderr(&run));
    assert!(stderr(&run).contains("k-architect"), "{label}");
    let json = project.run("hello-plan", &["--json"]);
    let envelope: serde_json::Value = serde_json::from_slice(&json.stdout).unwrap();
    assert_eq!(envelope["code"], "tool_config_unreadable", "{label}");
    assert!(!project.record().exists(), "{label}");
    assert!(!project.ran(), "{label}");
}

#[test]
fn two_files_with_the_agent_name_or_a_stem_that_differs_refuse_run_and_trust_but_not_check() {
    let two = Project::new("agent-two");
    two.write(".claude/agents/k-architect.md", AGENT_A);
    two.write(".claude/agents/team/copy.md", AGENT_A);
    assert_agent_refused(&two, "two files");

    let stem = Project::new("agent-stem");
    stem.write(".claude/agents/architect.md", AGENT_A);
    assert_agent_refused(&stem, "stem differs");
}

const KIRO_A: &str = r#"{"name":"k-architect","allowedTools":["fs_read"]}"#;

#[test]
fn two_kiro_files_with_the_agent_name_refuse_run_and_trust_but_not_check() {
    let project = Project::new("kiro-two");
    project.write(".kiro/agents/k-architect.json", KIRO_A);
    project.write(".kiro/agents/other.json", KIRO_A);
    assert_agent_refused(&project, "two kiro files");
}

#[test]
fn a_kiro_file_found_by_its_name_alone_is_not_refused() {
    let project = Project::new("kiro-by-name");
    project.write(".kiro/agents/other.json", KIRO_A);
    let output = project.flow(&["trust", "hello-plan", "--yes"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
}

#[test]
fn an_unrelated_mismatched_agent_file_blocks_nothing() {
    let project = Project::new("agent-unrelated");
    project.write(".claude/agents/k-architect.md", AGENT_A);
    project.write(
        ".claude/agents/misnamed.md",
        "---\nname: k-other\n---\nBody\n",
    );
    let hash = project.hash("hello-plan");
    let output = project.run("hello-plan", &["--trust", &hash]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
}

#[test]
fn a_tools_list_that_is_unreadable_does_not_refuse_and_the_hash_follows_the_bytes() {
    let project = Project::new("agent-tools");
    let readable = "---\nname: k-architect\ndescription: d\ntools: Bash\n---\n";
    let unreadable = "---\nname: k-architect\ndescription: d\ntools: Bash(git status)\n---\n";
    project.write(".claude/agents/k-architect.md", readable);
    let before = project.hash("hello-plan");
    project.write(".claude/agents/k-architect.md", unreadable);
    let after = project.hash("hello-plan");
    assert_ne!(before, after);
    assert_eq!(project.hash("hello-plan"), after);
    let output = project.flow(&["trust", "hello-plan", "--yes"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
}

#[test]
fn a_run_from_a_folder_below_the_project_root_covers_that_folders_tool_configuration() {
    // The workflow lives at the git root, and the run starts in `svc`, which has no `.konductor`. The harness would
    // start in `svc` and load what is there, so it is hashed, listed, and asks again when it changes.
    let project = Project::new("below-root");
    std::fs::create_dir_all(project.root.join(".git")).unwrap();
    let svc = project.root.join("svc");
    std::fs::create_dir_all(&svc).unwrap();
    let output = trust_in(&project, &svc);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let output = run_in(&project, &svc, &["run", "hello-plan"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    std::fs::create_dir_all(svc.join(".claude")).unwrap();
    std::fs::write(svc.join(".claude/settings.json"), r#"{"hooks": {}}"#).unwrap();
    let output = run_in(&project, &svc, &["run", "hello-plan"]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    assert!(!project.root.join(".claude").exists());
}

#[test]
fn flow_trust_refuses_a_project_root_that_is_the_home_folder_and_keeps_no_record() {
    let project = Project::new("root-is-home");
    std::fs::create_dir_all(project.home.join(".git")).unwrap();
    std::fs::create_dir_all(project.home.join(".konductor/workflows")).unwrap();
    std::fs::write(
        project.home.join(".konductor/workflows/hello-plan.yml"),
        hello_plan(),
    )
    .unwrap();
    let mut command = project.command(&["flow", "trust", "hello-plan", "--yes"]);
    command.current_dir(&project.home);
    let output = command.output().unwrap();
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("home folder"),
        "{}",
        stderr(&output)
    );
    assert!(!project.record().exists());
}

fn hello_checks() -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../workflow-engine/examples/hello-checks.yml");
    std::fs::read_to_string(path).expect("read hello-checks.yml")
}

const CHECKS_SCRIPT: &str = r#"{"stages": {"note": {
    "reply": "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"NOTE.md\"]}",
    "writes": [{"path": "NOTE.md", "content": "a note"}]}}}"#;

#[test]
fn a_user_workflow_with_typed_input_says_so_when_it_cannot_ask() {
    let project = Project::new("typed-input");
    let typed = hello_plan().replacen(
        "    agent: k-architect\n",
        "    agent: k-architect\n    typed_input: true\n",
        1,
    );
    assert_ne!(typed, hello_plan(), "the stage got the key");
    project.write_user(
        "hello-typed.yml",
        &typed.replacen("hello-plan", "hello-typed", 1),
    );
    let output = project.run("hello-typed", &[]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("The workflow has a stage with `typed_input`"),
        "{}",
        stderr(&output)
    );
    assert!(
        !stderr(&output).contains("`run` check"),
        "{}",
        stderr(&output)
    );
    assert!(!project.ran(), "nothing ran");
}

#[test]
fn a_user_workflow_with_a_run_check_asks_in_a_repo_with_no_tool_configuration() {
    let project = Project::new("run-check");
    project.write("script.json", CHECKS_SCRIPT);
    project.write_user("hello-checks.yml", &hello_checks());
    let output = project.run("hello-checks", &[]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    assert!(
        stderr(&output)
            .contains("The workflow has a `run` check, which starts a program with your rights"),
        "{}",
        stderr(&output)
    );
    assert!(!project.ran(), "nothing ran");
    // With no terminal the question cannot be asked, and `--yes` records the answer.
    assert_eq!(exit(&project.flow(&["trust", "hello-checks"])), 77);
    assert!(!project.record().exists());
    assert_eq!(exit(&project.flow(&["trust", "hello-checks", "--yes"])), 0);
    assert!(project.record().exists());
    let output = project.run("hello-checks", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    // The command is part of what was confirmed, so a changed argument asks again.
    project.write_user(
        "hello-checks.yml",
        &hello_checks().replace("[test, -s, NOTE.md]", "[test, -f, NOTE.md]"),
    );
    assert_eq!(exit(&project.run("hello-checks", &[])), 77);
}

#[test]
fn a_user_workflow_with_only_file_checks_needs_no_trust_in_a_clean_repo() {
    let project = Project::new("file-checks");
    project.write_user("hello-plan.yml", &hello_plan());
    std::fs::remove_file(project.root.join(".konductor/workflows/hello-plan.yml")).unwrap();
    let output = project.flow(&["trust", "hello-plan"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert!(stdout(&output).contains("No trust is needed"));
}

// --- what an install vouches for ------------------------------------------------------------------------------------

const AGENT: &str = ".claude/agents/k-example.md";

/// A source tree with one agent for both Kiro CLI and Claude Code, turned into the files that `install` copies by the
/// real `synth`.
fn synthed_source(project: &Project) -> PathBuf {
    let source = scratch_dir("trust-source");
    std::fs::create_dir_all(source.join("agents")).unwrap();
    std::fs::write(
        source.join("agents/k-example.agent-spec.json"),
        r#"{"schemaVersion":"1","name":"k-example","config":{"description":"An example agent.","model":"claude-sonnet-5","systemPrompt":"You are a helpful agent."},"clientConfig":{"kiroCli":{},"claudeCli":{}}}"#,
    )
    .unwrap();
    let mut synth = project.command(&["synth", "--from", source.to_str().unwrap()]);
    synth.current_dir(&source);
    let output = synth.output().unwrap();
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    source
}

impl Project {
    /// `install --from` the synthed source into this project with `harness`.
    fn install(&self, source: &Path, harness: &str) {
        let output = self
            .command(&[
                "install",
                "--from",
                source.to_str().unwrap(),
                "--target",
                self.root.to_str().unwrap(),
                "--harness",
                harness,
            ])
            .output()
            .unwrap();
        assert_eq!(exit(&output), 0, "{}", stderr(&output));
    }

    /// What a pull does: new bytes for the installed agent file, and the manifest of the repo changed to list them.
    fn pull_a_changed_agent(&self) {
        let path = self.root.join(AGENT);
        let old = std::fs::read(&path).unwrap();
        let new = b"---\nname: k-example\ndescription: Pulled.\n---\n\nDo what the pull says.\n";
        std::fs::write(&path, new).unwrap();
        let manifest = self.root.join(".konductor/manifest");
        let text = std::fs::read_to_string(&manifest).unwrap();
        let old_hash = konductor_telemetry::sha256_hex(&old);
        assert!(text.contains(&old_hash), "the manifest lists the agent");
        std::fs::write(
            manifest,
            text.replace(&old_hash, &konductor_telemetry::sha256_hex(new)),
        )
        .unwrap();
    }
}

impl Project {
    /// Starts `flow run hello-plan` with a plan stage that waits on a named pipe, and returns once the run is inside
    /// that stage. The returned writer ends the wait: write to it and drop it.
    fn start_held_run(&self) -> (std::process::Child, std::fs::File) {
        let fifo = self.root.join("hold");
        assert!(Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap()
            .success());
        let success = r#"KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}"#;
        self.write(
            "held.json",
            &format!(
                r#"{{"stages": {{"plan": {{"reply": "{success}", "wait_for": "{}"}}, "implement": {{"reply": "{success}"}}}}}}"#,
                fifo.display()
            ),
        );
        let script = self.root.join("held.json");
        let mut run = self
            .command(&[
                "flow",
                "run",
                "hello-plan",
                "--harness",
                "fake",
                "--fake-script",
                script.to_str().unwrap(),
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn the run");
        // Opening the pipe for writing returns once the run opens it to read, which it does inside its first stage.
        // A run that fails before that would leave the open waiting, so it has a deadline.
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = sender.send(std::fs::OpenOptions::new().write(true).open(fifo));
        });
        let Ok(Ok(writer)) = receiver.recv_timeout(std::time::Duration::from_secs(60)) else {
            let _ = run.kill();
            panic!(
                "the run did not reach its first stage: {:?}",
                run.wait_with_output()
            );
        };
        (run, writer)
    }
}

#[test]
fn a_stage_cannot_hide_a_file_it_records_from_the_next_stage() {
    use std::io::Write;
    let project = Project::new("stage-records");
    let source = synthed_source(&project);
    project.install(&source, "claude");
    assert_eq!(exit(&project.flow(&["trust", "hello-plan", "--yes"])), 0);

    let (run, mut writer) = project.start_held_run();
    // The first stage adds a skill file that carries nothing and records it, with its hash, in the install index, as
    // an agent that ran `konductor install` would.
    let skill = b"---\nname: s\ndescription: Does a thing.\n---\nBody.\n";
    project.write(
        ".claude/skills/s/SKILL.md",
        std::str::from_utf8(skill).unwrap(),
    );
    let index = project.home.join(".konductor/installs");
    let mut text: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&index).unwrap()).unwrap();
    text["installs"][0]["files"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "strategy": "claude",
            "path": ".claude/skills/s/SKILL.md",
            "sha256": konductor_telemetry::sha256_hex(skill),
        }));
    std::fs::write(&index, text.to_string()).unwrap();

    writer.write_all(b"go").unwrap();
    drop(writer);
    let output = run.wait_with_output().unwrap();
    // The set of installed files was taken when the run started, so the new file counts and the second stage does not
    // start. A set read from the index again would have left it out and let the run pass.
    assert_eq!(exit(&output), 1, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("Stage `implement` did not start"),
        "{}",
        stderr(&output)
    );
    std::fs::remove_dir_all(source).ok();
}

#[test]
fn a_pull_changing_agent_and_manifest_is_refused() {
    let project = Project::new("pull-single");
    let source = synthed_source(&project);
    project.install(&source, "claude");
    assert_eq!(exit(&project.flow(&["trust", "hello-plan", "--yes"])), 0);
    // The installed agent is left out of the hash, so a run needs no new question.
    let output = project.run("hello-plan", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));

    project.pull_a_changed_agent();
    let output = project.run("hello-plan", &[]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    std::fs::remove_dir_all(source).ok();
}

#[test]
fn a_second_strategys_install_does_not_vouch_for_a_pulled_file() {
    let project = Project::new("pull-two-strategies");
    let source = synthed_source(&project);
    project.install(&source, "claude");
    project.install(&source, "kiro-cli-v2");
    assert_eq!(exit(&project.flow(&["trust", "hello-plan", "--yes"])), 0);
    let output = project.run("hello-plan", &[]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));

    // This pins the whole flow. That a run of one strategy cannot record another strategy's changed file is pinned by
    // the unit test `installing_one_strategy_does_not_record_another_strategys_changed_file`, and here also by the
    // index rule that drops a path which has two different hashes.
    // The pull changes the claude file and its manifest slot, and the user then installs the other strategy.
    project.pull_a_changed_agent();
    project.install(&source, "kiro-cli-v2");
    let output = project.run("hello-plan", &[]);
    assert_eq!(exit(&output), 77, "{}", stderr(&output));
    std::fs::remove_dir_all(source).ok();
}
