// SPDX-License-Identifier: Apache-2.0
//
// flow_e2e.rs: drives the REAL compiled binary through `konductor flow check` and `konductor flow show`, and
// through `install`, `update` and `uninstall` to confirm they leave `.konductor/workflows/` alone.
//
// Isolation: every run happens in a scratch directory under `std::env::temp_dir()`. `HOME` is set to a scratch
// directory too, because `flow` reads `~/.konductor/workflows/` and the CLI writes an invocation log under `$HOME`.
// Telemetry goes to a loopback sink. There is no network access.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_konductor")
}

fn scratch_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "konductor-flow-e2e-{name}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The example file that the docs ship. The test reads it from the repo so the docs and the engine cannot drift.
fn hello_plan() -> String {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-engine/examples/hello-plan.yml");
    std::fs::read_to_string(path).expect("read workflow-engine/examples/hello-plan.yml")
}

/// A project directory with a `.konductor/workflows/` folder, and a separate home directory.
struct Project {
    root: PathBuf,
    home: PathBuf,
}

impl Project {
    fn new(label: &str) -> Project {
        let root = scratch_dir(&format!("{label}-project"));
        let home = scratch_dir(&format!("{label}-home"));
        std::fs::create_dir_all(root.join(".konductor/workflows")).unwrap();
        // A git root, so the search for tool configuration stops at the project and never reaches the folders above
        // it, which belong to the machine running the test.
        std::fs::create_dir_all(root.join(".git")).unwrap();
        Project { root, home }
    }

    fn write(&self, name: &str, text: &str) {
        let path = self.root.join(".konductor/workflows").join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn write_user(&self, name: &str, text: &str) {
        let dir = self.home.join(".konductor/workflows");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(name), text).unwrap();
    }

    fn flow(&self, args: &[&str]) -> Output {
        self.flow_with_home(args, true)
    }

    fn flow_with_home(&self, args: &[&str], home_set: bool) -> Output {
        let mut command = Command::new(bin());
        command
            .arg("flow")
            .args(args)
            .current_dir(&self.root)
            .env_remove("NO_COLOR")
            .env_remove("KONDUCTOR_LOG");
        if home_set {
            command.env("HOME", &self.home);
        } else {
            command.env_remove("HOME");
        }
        command.output().expect("spawn konductor")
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

/// The codes of the diagnostics in the JSON of `flow check --json`, in order.
fn codes_of(output: &Output) -> Vec<String> {
    let report: serde_json::Value = serde_json::from_str(&stdout(output)).expect("json report");
    report["diagnostics"]
        .as_array()
        .expect("diagnostics")
        .iter()
        .map(|d| d["code"].as_str().expect("code").to_string())
        .collect()
}

/// The text of a `flow check` with its `trust_hash`, which hashes the bytes of the file, taken out. Panics if the field
/// is not there or is not 64 lowercase hex digits.
fn without_trust_hash(text: &str) -> String {
    let marker = "\"trust_hash\":\"";
    let at = text.find(marker).expect("a trust_hash field");
    let digits = &text[at + marker.len()..at + marker.len() + 64];
    assert!(
        digits
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        "{digits}"
    );
    assert_eq!(
        &text[at + marker.len() + 64..at + marker.len() + 66],
        "\",",
        "{text}"
    );
    format!("{}{}", &text[..at], &text[at + marker.len() + 66..])
}

/// The two lines of a good plain `flow check`: the ok line, and the trust hash.
fn ok_lines(output: &Output) -> (String, String) {
    let text = stdout(output);
    let mut lines = text.lines();
    let ok = lines.next().expect("ok line").to_string();
    let hash = lines.next().expect("hash line").to_string();
    assert_eq!(lines.next(), None, "{text}");
    let digits = hash.strip_prefix("trust hash: ").expect("trust hash line");
    assert_eq!(digits.len(), 64, "{hash}");
    (ok, hash)
}

// --- flow check ------------------------------------------------------------------------------------------------------

#[test]
fn check_passes_on_the_hello_plan_example() {
    let project = Project::new("hello");
    project.write("hello-plan.yml", &hello_plan());
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(ok_lines(&output).0, "ok: hello-plan (project, 2 stages)");

    let output = project.flow(&["check", "hello-plan", "--json"]);
    assert_eq!(exit(&output), 0);
    assert_eq!(
        without_trust_hash(&stdout(&output)),
        "{\"diagnostics\":[],\"errors\":0,\"infos\":0,\"name\":\"hello-plan\",\"scope\":\"project\",\"skipped\":[],\"summary\":{\"counts\":{\"stages\":2},\"valid\":true},\"warnings\":0}\n"
    );
}

#[test]
fn the_example_with_data_between_stages_checks_clean() {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-engine/examples/hello-data.yml");
    let text = std::fs::read_to_string(path).expect("read workflow-engine/examples/hello-data.yml");
    assert!(
        text.contains("{run.topic}") && text.contains("{note.note}") && text.contains("outputs:")
    );
    let project = Project::new("hello-data");
    project.write("hello-data.yml", &text);
    let output = project.flow(&["check", "hello-data"]);
    assert_eq!(exit(&output), 0, "{}", stdout(&output));
    assert_eq!(ok_lines(&output).0, "ok: hello-data (project, 2 stages)");
    // `flow show` lists the param and the outputs.
    let shown = project.flow(&["show", "hello-data"]);
    assert_eq!(exit(&shown), 0);
    let out = stdout(&shown);
    assert!(
        out.contains("\"outputs\"") && out.contains("\"topic\""),
        "{out}"
    );
}

#[test]
fn the_example_with_a_run_check_checks_clean() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../workflow-engine/examples/hello-checks.yml");
    let text =
        std::fs::read_to_string(path).expect("read workflow-engine/examples/hello-checks.yml");
    assert!(text.contains("run: [test, -s, NOTE.md]") && text.contains("done_when:"));
    let project = Project::new("hello-checks");
    project.write("hello-checks.yml", &text);
    let output = project.flow(&["check", "hello-checks"]);
    assert_eq!(exit(&output), 0, "{}", stdout(&output));
    assert_eq!(ok_lines(&output).0, "ok: hello-checks (project, 1 stage)");
    // `flow show` lists the command and the ids.
    let shown = project.flow(&["show", "hello-checks"]);
    assert_eq!(exit(&shown), 0);
    let out = stdout(&shown);
    assert!(
        out.contains("\"run\"") && out.contains("\"done_when\"") && out.contains("\"-s\""),
        "{out}"
    );
}

#[test]
fn check_accepts_run_and_done_when_and_refuses_what_they_may_not_hold() {
    let good = "format: konductor/1\nname: c\nversion: 0.1.0\nintent:\n  outcome: o\n  accept:\n    - id: a\n      run: RUN\nstages:\n  - name: s\n    agent: k-developer\n    done_when: [a]\n";
    let project = Project::new("run-keys");
    for (label, run, expected) in [
        ("ok", "[make, test]", 0),
        ("empty", "[]", 65),
        ("string", "make", 65),
        ("dotdot", "[../make]", 65),
    ] {
        project.write("c.yml", &good.replace("RUN", run));
        let output = project.flow(&["check", "c"]);
        assert_eq!(exit(&output), expected, "{label}: {}", stdout(&output));
    }
}

#[test]
fn check_finds_the_workflow_in_the_home_folder_when_the_project_has_none() {
    let project = Project::new("home");
    project.write_user("hello-plan.yml", &hello_plan());
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
}

#[test]
fn the_project_file_is_checked_before_the_home_file() {
    let project = Project::new("nearest");
    project.write("hello-plan.yml", "a: [");
    project.write_user("hello-plan.yml", &hello_plan());
    let output = project.flow(&["check", "hello-plan", "--json"]);
    assert_eq!(exit(&output), 65);
    assert_eq!(codes_of(&output), ["YAML_SYNTAX"]);
}

#[test]
fn check_of_broken_files_exits_65_with_the_expected_codes() {
    let good = hello_plan();
    let cases: Vec<(&str, String, Vec<&str>)> = vec![
        (
            "no-format",
            good.replace("format: konductor/1\n", ""),
            vec!["MISSING_KEY"],
        ),
        (
            "format",
            good.replace("konductor/1", "konductor/2"),
            vec!["UNSUPPORTED_FORMAT"],
        ),
        (
            "version",
            good.replace("version: 0.1.0", "version: '1.1'"),
            vec!["INVALID_VALUE"],
        ),
        (
            "name",
            good.replace("name: hello-plan", "name: other"),
            vec!["NAME_MISMATCH"],
        ),
        ("syntax", "a: [\n".to_string(), vec!["YAML_SYNTAX"]),
        (
            "anchor",
            good.replace("version: 0.1.0", "version: &v 0.1.0"),
            vec!["YAML_UNSUPPORTED"],
        ),
        ("not-a-mapping", "- a\n".to_string(), vec!["NOT_A_MAPPING"]),
        ("unknown", format!("{good}bogus: 1\n"), vec!["UNKNOWN_KEY"]),
        (
            "duplicate",
            format!("{good}name: hello-plan\n"),
            vec!["DUPLICATE_KEY"],
        ),
        (
            "wrong-type",
            good.replace("version: 0.1.0", "version: 1.1"),
            vec!["WRONG_TYPE"],
        ),
        (
            "invalid-name",
            good.replace("name: plan", "name: Plan"),
            vec!["INVALID_NAME"],
        ),
        (
            "reserved",
            good.replace("name: plan", "name: halt"),
            vec!["RESERVED_NAME"],
        ),
        (
            "duplicate-stage",
            good.replace("name: implement", "name: plan"),
            vec!["DUPLICATE_STAGE"],
        ),
        (
            "stage-kind",
            good.replace("    agent: k-architect\n", ""),
            vec!["STAGE_KIND_MISSING"],
        ),
        (
            "ambiguous",
            good.replace(
                "    agent: k-architect\n",
                "    agent: k-architect\n    run: [make]\n",
            ),
            vec!["STAGE_KIND_AMBIGUOUS", "NOT_SUPPORTED_BY_THIS_BUILD"],
        ),
        (
            "later-slice",
            good.replace(
                "    agent: k-architect\n",
                "    agent: k-architect\n    parallel: stop\n",
            ),
            vec!["NOT_SUPPORTED_BY_THIS_BUILD"],
        ),
        (
            "intent-string",
            good.replace("intent:\n  outcome: A short plan", "intent: A short plan")
                .replace(
                    "\n  accept:\n    - id: plan-exists\n      file: PLAN.md",
                    "",
                ),
            vec!["NOT_SUPPORTED_BY_THIS_BUILD"],
        ),
    ];
    for (label, text, expected) in cases {
        let project = Project::new(label);
        project.write("hello-plan.yml", &text);
        let output = project.flow(&["check", "hello-plan", "--json"]);
        assert_eq!(exit(&output), 65, "{label}: {}", stdout(&output));
        assert_eq!(codes_of(&output), expected, "{label}: {}", stdout(&output));
        assert_eq!(stderr(&output), "", "{label}");

        let text_mode = project.flow(&["check", "hello-plan"]);
        assert_eq!(exit(&text_mode), 65, "{label}");
        assert!(
            stdout(&text_mode).contains("error "),
            "{label}: {}",
            stdout(&text_mode)
        );
    }
}

/// The release binary reads the loop keys.
#[test]
fn a_release_build_reads_the_loop_keys() {
    let project = Project::new("loop-key");
    let text = hello_plan().replace(
        "    agent: k-architect\n",
        "    agent: k-architect\n    on_fail: plan\n    max_iterations: 2\n",
    );
    project.write("hello-plan.yml", &text);
    let output = project.flow(&["check", "hello-plan", "--json"]);
    assert_eq!(exit(&output), 0, "{}", stdout(&output));
    assert!(codes_of(&output).is_empty(), "{}", stdout(&output));
}

/// The release binary reads a gate file.
#[test]
fn a_release_build_reads_the_gate_keys() {
    let project = Project::new("gate-key");
    let text = "format: konductor/1\nversion: 0.1.0\nname: gate\nintent:\n  outcome: Ask.\nstages:\n  - name: ask\n    human_review: Look at it.\n";
    project.write("gate.yml", text);
    let output = project.flow(&["check", "gate", "--json"]);
    assert_eq!(exit(&output), 0, "{}", stdout(&output));
    assert!(codes_of(&output).is_empty(), "{}", stdout(&output));
}

/// A gate file checks clean, and with no terminal to ask at `flow run` refuses it as a usage error that
/// names the first gate.
#[cfg(unix)]
#[test]
fn a_gate_file_checks_clean_and_flow_run_without_a_terminal_refuses_it() {
    let project = Project::new("gate");
    let text = "format: konductor/1\nversion: 0.1.0\nname: gate\nintent:\n  outcome: Ask.\nstages:\n  - name: ask\n    human_review: Look at it.\n";
    project.write("gate.yml", text);
    let output = project.flow(&["check", "gate", "--json"]);
    assert_eq!(exit(&output), 0, "{}", stdout(&output));
    let output = project.flow(&["trust", "gate", "--yes"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    // A `claude` that is on `PATH`, so that the refusal is the one for the gate and not for a missing program.
    let bin_dir = project.root.join("fake-bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    let claude = bin_dir.join("claude");
    std::fs::write(&claude, "#!/bin/sh\nexit 0\n").unwrap();
    std::fs::set_permissions(&claude, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let output = Command::new(bin())
        .args(["flow", "run", "gate", "--harness", "claude", "--goal", "g"])
        .current_dir(&project.root)
        .env("HOME", &project.home)
        .env("PATH", &bin_dir)
        .stdin(std::process::Stdio::null())
        .output()
        .expect("spawn konductor");
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("The stage ask waits for a person"),
        "{}",
        stderr(&output)
    );
}

/// A build with the reuse keys checks a `uses` file whose target checks clean, `flow show` prints `uses` and does not
/// expand the used workflow, and `flow run` refuses the file as a usage error.
#[cfg(feature = "preview-slice-7")]
#[test]
fn a_uses_file_checks_clean_shows_its_value_and_flow_run_refuses_it() {
    let project = Project::new("uses");
    let text = "format: konductor/1\nversion: 0.1.0\nname: parent\nintent:\n  outcome: Review.\nstages:\n  - name: check\n    uses: review-code\n";
    project.write("parent.yml", text);
    // The used workflow has a stage `inner`, so expanding it would show.
    project.write(
        "review-code.yml",
        "format: konductor/1\nversion: 0.1.0\nname: review-code\nintent:\n  outcome: Review.\nstages:\n  - name: inner\n    agent: k-developer\n",
    );
    let output = project.flow(&["check", "parent", "--json"]);
    assert_eq!(exit(&output), 0, "{}", stdout(&output));
    let output = project.flow(&["show", "parent"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let shown = stdout(&output);
    assert!(shown.contains("\"uses\": \"review-code\""), "{shown}");
    assert!(
        !shown.contains("\"agent\"") && !shown.contains("inner"),
        "{shown}"
    );
    assert_eq!(shown.matches("\"name\":").count(), 2, "{shown}");
    let output = project.flow(&["run", "parent", "--harness", "claude"]);
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
    assert!(
        stderr(&output).contains("does not run used workflows here"),
        "{}",
        stderr(&output)
    );
}

/// The workflow pair of the spec's Reuse keys, which the tests and demos that name `ship-feature` or `review-code` use.
#[cfg(feature = "preview-slice-7")]
const REUSE_FIXTURE: [(&str, &str); 2] = [
    (
        "ship-feature.yml",
        include_str!("fixtures/reuse/.konductor/workflows/ship-feature.yml"),
    ),
    (
        "review-code.yml",
        include_str!("fixtures/reuse/.konductor/workflows/review-code.yml"),
    ),
];

/// A file whose stage `check` uses `target`, in the project.
#[cfg(feature = "preview-slice-7")]
fn uses_file(target: &str) -> String {
    format!("format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Use one.\nstages:\n  - name: check\n    uses: {target}\n")
}

/// The exit code of `flow check --json` on `name`, and each diagnostic's code, path and message.
#[cfg(feature = "preview-slice-7")]
fn check_codes(project: &Project, name: &str) -> (i32, Vec<[String; 3]>) {
    let output = project.flow(&["check", name, "--json"]);
    let report = workflow_core::json::parse(&stdout(&output)).expect("json");
    let field = |d: &workflow_core::json::Json, key| {
        d.get(key).and_then(|v| v.as_str()).unwrap().to_string()
    };
    let found = report
        .get("diagnostics")
        .and_then(|d| d.as_array())
        .unwrap();
    let found = found
        .iter()
        .map(|d| [field(d, "code"), field(d, "path"), field(d, "message")]);
    (exit(&output), found.collect())
}

/// Whether the answer is one `USES_TARGET_MISSING` at the `uses` value of the stage `check`.
#[cfg(feature = "preview-slice-7")]
fn one_missing_target(answer: &(i32, Vec<[String; 3]>)) -> bool {
    let at_uses = |d: &[String; 3]| d[0] == "USES_TARGET_MISSING" && d[1] == "stages.check.uses";
    answer.0 == 65 && answer.1.len() == 1 && at_uses(&answer.1[0])
}

#[cfg(feature = "preview-slice-7")]
#[test]
fn the_reuse_fixture_checks_clean() {
    let project = Project::new("reuse-fixture");
    for (name, text) in REUSE_FIXTURE {
        project.write(name, text);
    }
    assert_eq!(check_codes(&project, "ship-feature"), (0, vec![]));
}

#[cfg(feature = "preview-slice-7")]
#[test]
fn a_planned_library_row_and_a_skipped_file_before_a_built_in_one_are_missing_targets() {
    let project = Project::new("uses-missing");
    for (name, target) in [
        ("planned", "k-design-doc-creation"),
        ("library", "library/k-design-doc-creation"),
    ] {
        project.write(&format!("{name}.yml"), &uses_file(target));
        let answer = check_codes(&project, name);
        assert!(one_missing_target(&answer), "{target}: {answer:?}");
    }
    // A project file of a built-in name that is not UTF-8 is passed over, and the built-in one is not used for it.
    std::fs::write(
        project.root.join(".konductor/workflows/k-plan.yml"),
        [0xff, 0xfe],
    )
    .unwrap();
    project.write("skipped.yml", &uses_file("k-plan"));
    let answer = check_codes(&project, "skipped");
    assert!(one_missing_target(&answer), "{answer:?}");
    assert!(answer.1[0][2].contains("`library/k-plan`"), "{answer:?}");
}

#[cfg(feature = "preview-slice-7")]
#[test]
fn a_user_file_does_not_reach_a_project_workflow() {
    let project = Project::new("uses-user");
    project.write("child.yml", REUSE_FIXTURE[1].1);
    project.write_user("parent.yml", &uses_file("child"));
    let answer = check_codes(&project, "parent");
    assert!(one_missing_target(&answer), "{answer:?}");
}

#[cfg(feature = "preview-slice-7")]
#[test]
fn a_chain_of_five_workflows_is_too_deep_at_the_first() {
    let project = Project::new("uses-deep");
    for (name, next) in [("check", "b"), ("b", "c"), ("c", "d"), ("d", "e")] {
        project.write(&format!("{name}.yml"), &uses_file(next));
    }
    project.write("e.yml", REUSE_FIXTURE[1].1);
    let answer = check_codes(&project, "check");
    assert_eq!(answer.0, 65, "{answer:?}");
    assert_eq!(answer.1.len(), 1, "{answer:?}");
    assert_eq!(answer.1[0][..2], ["USES_TOO_DEEP", "stages.check.uses"]);
}

#[cfg(feature = "preview-slice-7")]
#[test]
fn a_with_key_that_the_used_workflow_does_not_declare_is_invalid_at_the_key() {
    let project = Project::new("uses-with-key");
    project.write("review-code.yml", REUSE_FIXTURE[1].1);
    let text = uses_file("review-code") + "    with: { target: a.py, depth: deep }\n";
    project.write("check.yml", &text);
    let answer = check_codes(&project, "check");
    assert_eq!(answer.0, 65, "{answer:?}");
    assert_eq!(answer.1.len(), 1, "{answer:?}");
    assert_eq!(
        answer.1[0][..2],
        ["INVALID_VALUE", "stages.check.with.depth"]
    );
}

#[cfg(feature = "preview-slice-7")]
#[test]
fn a_file_that_uses_itself_is_a_cycle() {
    let project = Project::new("uses-self");
    project.write("check.yml", &uses_file("check"));
    let answer = check_codes(&project, "check");
    assert_eq!(answer.0, 65, "{answer:?}");
    assert_eq!(answer.1.len(), 1, "{answer:?}");
    assert_eq!(answer.1[0][..2], ["USES_CYCLE", "stages.check.uses"]);
}

#[test]
fn check_reports_the_place_of_each_problem_in_text_mode() {
    let project = Project::new("place");
    project.write(
        "hello-plan.yml",
        &hello_plan().replace("version: 0.1.0", "version: '1.1' # note"),
    );
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 65);
    let text = stdout(&output);
    assert!(
        text.starts_with("hello-plan.yml:4:10: error INVALID_VALUE: "),
        "{text}"
    );
    assert!(text.contains("    suggestion: 0.1.0\n"), "{text}");
    assert!(text.ends_with("hello-plan (project): 1 error\n"), "{text}");
}

#[test]
fn check_reads_a_prompt_file_from_the_workflow_folder() {
    let project = Project::new("prompt-file");
    project.write("prompts/plan.md", "Write the plan.\n");
    project.write(
        "hello-plan.yml",
        &hello_plan().replace(
            "    prompt: >-\n      Write a short plan for the goal to PLAN.md: three to five numbered steps. Do not change any other file.\n",
            "    prompt_file: prompts/plan.md\n",
        ),
    );
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 0, "{}", stdout(&output));

    std::fs::remove_file(project.root.join(".konductor/workflows/prompts/plan.md")).unwrap();
    let output = project.flow(&["check", "hello-plan", "--json"]);
    assert_eq!(exit(&output), 65);
    assert_eq!(codes_of(&output), ["INVALID_VALUE"]);
}

#[cfg(unix)]
#[test]
fn check_does_not_follow_a_link_to_a_workflow_or_a_prompt_file() {
    let project = Project::new("links");
    let outside = scratch_dir("links-outside");
    std::fs::write(outside.join("hello-plan.yml"), hello_plan()).unwrap();
    std::fs::write(outside.join("plan.md"), "secret").unwrap();
    std::os::unix::fs::symlink(
        outside.join("hello-plan.yml"),
        project.root.join(".konductor/workflows/hello-plan.yml"),
    )
    .unwrap();
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 64, "a link is treated as not there");

    std::fs::remove_file(project.root.join(".konductor/workflows/hello-plan.yml")).unwrap();
    std::os::unix::fs::symlink(
        outside.join("plan.md"),
        project.root.join(".konductor/workflows/plan.md"),
    )
    .unwrap();
    project.write(
        "hello-plan.yml",
        &hello_plan().replace(
            "    prompt: >-\n      Write a short plan for the goal to PLAN.md: three to five numbered steps. Do not change any other file.\n",
            "    prompt_file: plan.md\n",
        ),
    );
    let output = project.flow(&["check", "hello-plan", "--json"]);
    assert_eq!(exit(&output), 65);
    assert_eq!(codes_of(&output), ["INVALID_VALUE"]);
    std::fs::remove_dir_all(outside).ok();
}

#[test]
fn a_file_over_the_size_limit_is_treated_as_not_there() {
    let project = Project::new("big");
    let padding = "#".repeat(262_144);
    project.write("hello-plan.yml", &format!("{padding}\n{}", hello_plan()));
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 64, "{}", stderr(&output));
}

// --- which file was checked ------------------------------------------------------------------------------------------

#[test]
fn check_says_which_folder_the_workflow_came_from() {
    let project = Project::new("scope");
    project.write_user("hello-plan.yml", &hello_plan());
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 0);
    assert_eq!(ok_lines(&output).0, "ok: hello-plan (user, 2 stages)");
}

#[test]
fn a_project_file_that_is_passed_over_is_named_in_the_note_and_in_the_json() {
    let project = Project::new("fall-through");
    project.write("hello-plan.yml", &"#".repeat(262_145));
    project.write_user("hello-plan.yml", &hello_plan());
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 0);
    assert_eq!(ok_lines(&output).0, "ok: hello-plan (user, 2 stages)");
    assert_eq!(
        stderr(&output),
        "note: Skipped the project file hello-plan.yml because it is over 256 KiB.\n"
    );
    // The JSON says which file was checked and what was passed over, and stderr stays empty.
    let output = project.flow(&["check", "hello-plan", "--json"]);
    assert_eq!(stderr(&output), "");
    let report: serde_json::Value = serde_json::from_str(&stdout(&output)).expect("json");
    assert_eq!(report["scope"], "user");
    assert_eq!(
        report["skipped"],
        serde_json::json!([{"scope": "project", "reason": "too_large"}])
    );
    assert_eq!(report["errors"], 0);
    // `show` keeps stdout to the JSON.
    let output = project.flow(&["show", "hello-plan"]);
    assert_eq!(stdout(&output), HELLO_PLAN_SHOWN);
    assert!(
        stderr(&output).starts_with("note: Skipped the project file"),
        "{}",
        stderr(&output)
    );
}

#[cfg(unix)]
#[test]
fn a_linked_project_file_is_named_when_the_user_file_is_used() {
    let project = Project::new("fall-through-link");
    std::fs::write(project.root.join("elsewhere.yml"), hello_plan()).unwrap();
    std::os::unix::fs::symlink(
        project.root.join("elsewhere.yml"),
        project.root.join(".konductor/workflows/hello-plan.yml"),
    )
    .unwrap();
    project.write_user("hello-plan.yml", &hello_plan());
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 0);
    assert_eq!(
        stderr(&output),
        "note: Skipped the project file hello-plan.yml because it is a link.\n"
    );
}

/// Makes a file unreadable. Returns false when it stays readable anyway, which is so for root.
#[cfg(unix)]
fn make_unreadable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).unwrap();
    std::fs::File::open(path).is_err()
}

#[cfg(unix)]
#[test]
fn an_unreadable_project_file_falls_through_to_the_user_file_and_says_so() {
    // The chosen behavior: a file the engine cannot read is treated as not there, so the user file is used, and the
    // note names the file that was passed over.
    let project = Project::new("unreadable");
    project.write("hello-plan.yml", &hello_plan());
    project.write_user("hello-plan.yml", &hello_plan());
    if !make_unreadable(&project.root.join(".konductor/workflows/hello-plan.yml")) {
        eprintln!("SKIPPED: mode 000 is still readable here (running as root), so this test checked nothing.");
        return;
    }
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(ok_lines(&output).0, "ok: hello-plan (user, 2 stages)");
    assert_eq!(
        stderr(&output),
        "note: Skipped the project file hello-plan.yml because it could not be read.\n"
    );
}

#[cfg(unix)]
#[test]
fn an_unreadable_project_file_with_no_user_file_exits_64_and_names_the_file() {
    let project = Project::new("unreadable-alone");
    project.write("hello-plan.yml", &hello_plan());
    if !make_unreadable(&project.root.join(".konductor/workflows/hello-plan.yml")) {
        eprintln!("SKIPPED: mode 000 is still readable here (running as root), so this test checked nothing.");
        return;
    }
    let output = project.flow(&["check", "hello-plan"]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output)
            .contains("Skipped the project file hello-plan.yml because it could not be read."),
        "{}",
        stderr(&output)
    );
}

// --- usage errors ----------------------------------------------------------------------------------------------------

#[test]
fn a_bad_name_exits_64() {
    let project = Project::new("bad-name");
    for name in ["Bad", "../etc/passwd", "a/b", "x.yml", "a b"] {
        for command in ["check", "show"] {
            let output = project.flow(&[command, name]);
            assert_eq!(exit(&output), 64, "{command} {name}");
            assert_eq!(stdout(&output), "");
            assert!(
                stderr(&output).starts_with("konductor flow: "),
                "{}",
                stderr(&output)
            );
        }
    }
}

#[test]
fn a_shipped_name_the_binary_does_not_have_exits_64_and_says_so() {
    let project = Project::new("library");
    for command in ["check", "show"] {
        let output = project.flow(&[command, "library/x"]);
        assert_eq!(exit(&output), 64);
        assert!(
            stderr(&output).contains("No built-in workflow named `library/x`."),
            "{}",
            stderr(&output)
        );
    }
    let output = project.flow(&["check", "library/x", "--json"]);
    assert_eq!(exit(&output), 64);
    assert!(
        stdout(&output).starts_with("{\"command\":\"flow\",\"error\":"),
        "{}",
        stdout(&output)
    );
}

#[test]
fn a_name_that_matches_no_file_exits_64() {
    let project = Project::new("ghost");
    let output = project.flow(&["check", "ghost"]);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("No workflow named `ghost`"),
        "{}",
        stderr(&output)
    );
}

#[test]
fn json_usage_errors_are_one_envelope_on_stdout_and_nothing_on_stderr() {
    let project = Project::new("json-usage");
    for args in [
        &["show", "nope", "--json"][..],
        &["check", "library/x", "--json"],
        &["show", "library/x", "--json"],
        &["check", "Bad", "--json"],
    ] {
        let output = project.flow(args);
        assert_eq!(exit(&output), 64, "{args:?}");
        assert_eq!(stderr(&output), "", "{args:?}");
        let text = stdout(&output);
        assert_eq!(text.lines().count(), 1, "{text}");
        let envelope: serde_json::Value = serde_json::from_str(&text).expect("json");
        assert_eq!(envelope["command"], "flow");
        assert!(
            envelope["error"].as_str().is_some_and(|e| !e.is_empty()),
            "{text}"
        );
    }
}

#[test]
fn without_a_home_variable_a_missing_name_exits_64_with_a_message() {
    let project = Project::new("no-home");
    let output = project.flow_with_home(&["check", "ghost"], false);
    assert_eq!(exit(&output), 64);
    assert!(
        stderr(&output).contains("No workflow named `ghost`"),
        "{}",
        stderr(&output)
    );
    assert!(
        stderr(&output).contains("HOME is not set, so the home folder was not searched."),
        "{}",
        stderr(&output)
    );
    // A workflow in the project is still found.
    project.write("hello-plan.yml", &hello_plan());
    let output = project.flow_with_home(&["check", "hello-plan"], false);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
}

#[test]
fn a_missing_name_or_subcommand_is_a_usage_error_and_never_exits_2() {
    let project = Project::new("missing");
    let output = project.flow(&["check"]);
    assert_eq!(exit(&output), 64);
    let output = project.flow(&["nope", "x"]);
    assert_eq!(exit(&output), 64);
}

#[test]
fn no_flow_command_ever_exits_2() {
    let project = Project::new("never-2");
    project.write("a.yml", "a: [");
    for args in [
        &["check", "a"][..],
        &["show", "a"],
        &["check", "Bad"],
        &["show", "ghost"],
        &["check", "library/a"],
    ] {
        assert_ne!(exit(&project.flow(args)), 2, "{args:?}");
    }
}

// --- flow show -------------------------------------------------------------------------------------------------------

const HELLO_PLAN_SHOWN: &str = r#"{
  "format": "konductor/1",
  "intent": {
    "accept": [
      {
        "file": "PLAN.md",
        "id": "plan-exists"
      }
    ],
    "outcome": "A short plan for the goal is written to PLAN.md, and the first step of it is done."
  },
  "name": "hello-plan",
  "params": {
    "goal": {
      "default": "Add a README section that explains how to run the tests.",
      "description": "What the workflow should accomplish."
    }
  },
  "stages": [
    {
      "agent": "k-architect",
      "name": "plan",
      "prompt": "Write a short plan for the goal to PLAN.md: three to five numbered steps. Do not change any other file."
    },
    {
      "agent": "k-developer",
      "name": "implement",
      "prompt": "Read PLAN.md and do its first step only. Do not edit PLAN.md."
    }
  ],
  "version": "0.1.0"
}
"#;

/// `hello-plan.yml` with the keys of every mapping in another order. The stages stay in their order, because that is
/// the order of the workflow.
const HELLO_PLAN_REORDERED: &str = "stages:
  - prompt: >-
      Write a short plan for the goal to PLAN.md: three to five numbered steps. Do not change any other file.
    agent: k-architect
    name: plan
  - prompt: Read PLAN.md and do its first step only. Do not edit PLAN.md.
    agent: k-developer
    name: implement
params:
  goal:
    default: Add a README section that explains how to run the tests.
    description: What the workflow should accomplish.
version: 0.1.0
intent:
  accept:
    - file: PLAN.md
      id: plan-exists
  outcome: A short plan for the goal is written to PLAN.md, and the first step of it is done.
name: hello-plan
format: konductor/1
";

#[test]
fn show_prints_the_resolved_hello_plan_with_prompt_text() {
    let project = Project::new("show");
    project.write("hello-plan.yml", &hello_plan());
    let output = project.flow(&["show", "hello-plan", "--json"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    assert_eq!(stdout(&output), HELLO_PLAN_SHOWN);
    assert_eq!(stderr(&output), "");
    // Without --json the output is the same JSON.
    assert_eq!(
        stdout(&project.flow(&["show", "hello-plan"])),
        HELLO_PLAN_SHOWN
    );
}

#[test]
fn show_is_stable_across_two_key_orders() {
    let original = hello_plan();
    let reordered = HELLO_PLAN_REORDERED;
    let a = Project::new("order-a");
    a.write("hello-plan.yml", &original);
    let b = Project::new("order-b");
    b.write("hello-plan.yml", reordered);
    let shown_a = a.flow(&["show", "hello-plan", "--json"]);
    let shown_b = b.flow(&["show", "hello-plan", "--json"]);
    assert_eq!(exit(&shown_a), 0, "{}", stderr(&shown_a));
    assert_eq!(exit(&shown_b), 0, "{}", stderr(&shown_b));
    assert_eq!(stdout(&shown_a), stdout(&shown_b));
    assert_eq!(stdout(&shown_a), HELLO_PLAN_SHOWN);
    let checked_a = a.flow(&["check", "hello-plan", "--json"]);
    let checked_b = b.flow(&["check", "hello-plan", "--json"]);
    // The trust hash is the one field that follows the bytes of the file.
    assert_ne!(stdout(&checked_a), stdout(&checked_b));
    assert_eq!(
        without_trust_hash(&stdout(&checked_a)),
        without_trust_hash(&stdout(&checked_b))
    );
}

#[test]
fn show_names_no_machine_path() {
    let project = Project::new("no-paths");
    project.write("prompts/plan.md", "Plan it.\n");
    project.write(
        "hello-plan.yml",
        &hello_plan().replace(
            "    prompt: >-\n      Write a short plan for the goal to PLAN.md: three to five numbered steps. Do not change any other file.\n",
            "    prompt_file: prompts/plan.md\n",
        ),
    );
    let output = project.flow(&["show", "hello-plan"]);
    assert_eq!(exit(&output), 0, "{}", stderr(&output));
    let text = stdout(&output);
    assert!(
        text.contains("\"prompt_file\": \"prompts/plan.md\""),
        "{text}"
    );
    assert!(text.contains("\"prompt\": \"Plan it.\\n\""), "{text}");
    for machine in [
        project.root.to_string_lossy().to_string(),
        project.home.to_string_lossy().to_string(),
    ] {
        assert!(!text.contains(&machine), "{text}");
    }
}

#[test]
fn only_check_prints_a_trust_hash() {
    let project = Project::new("no-trust");
    project.write("hello-plan.yml", &hello_plan());
    for args in [
        &["show", "hello-plan"][..],
        &["show", "hello-plan", "--json"],
    ] {
        assert!(!stdout(&project.flow(args)).contains("trust"), "{args:?}");
    }
    let json = stdout(&project.flow(&["check", "hello-plan", "--json"]));
    let plain = project.flow(&["check", "hello-plan"]);
    let hash = ok_lines(&plain).1;
    assert!(json.contains(&format!(
        "\"trust_hash\":\"{}\"",
        &hash["trust hash: ".len()..]
    )));
}

#[test]
fn show_of_a_broken_workflow_exits_65_without_printing_a_workflow() {
    let project = Project::new("show-broken");
    project.write(
        "hello-plan.yml",
        &hello_plan().replace("konductor/1", "konductor/9"),
    );
    let output = project.flow(&["show", "hello-plan"]);
    assert_eq!(exit(&output), 65);
    assert_eq!(stdout(&output), "");
    assert!(
        stderr(&output).contains("UNSUPPORTED_FORMAT"),
        "{}",
        stderr(&output)
    );

    let output = project.flow(&["show", "hello-plan", "--json"]);
    assert_eq!(exit(&output), 65);
    assert_eq!(codes_of(&output), ["UNSUPPORTED_FORMAT"]);
}

// --- install, update and uninstall leave the workflows alone ---------------------------------------------------------

/// Every file under a folder, with its bytes, so two snapshots can be compared.
fn snapshot(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(base, &path, out);
            } else {
                let rel = path
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .to_string();
                out.insert(rel, std::fs::read(&path).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    if dir.is_dir() {
        walk(dir, dir, &mut out);
    }
    out
}

fn seed_source(repo: &Path) {
    std::fs::create_dir_all(repo.join("agents")).unwrap();
    std::fs::write(
        repo.join("agents/k-example.agent-spec.json"),
        br#"{
  "schemaVersion": "1",
  "name": "k-example",
  "config": { "description": "An example agent.", "model": "claude-sonnet-5", "systemPrompt": "You are a helpful agent." },
  "clientConfig": { "kiroCli": {} }
}
"#,
    )
    .unwrap();
    std::fs::create_dir_all(repo.join("skills/example-skill")).unwrap();
    std::fs::write(
        repo.join("skills/example-skill/SKILL.md"),
        b"---\nname: example-skill\ndescription: An example skill.\n---\n\n# example-skill\n\nBody.\n",
    )
    .unwrap();
}

fn lifecycle(
    cwd: &Path,
    home: &Path,
    sink: &telemetry_test_sink::TelemetrySink,
    args: &[&str],
) -> Output {
    let mut command = Command::new(bin());
    command.args(args).current_dir(cwd).env("HOME", home);
    for var in sink.env_vars() {
        command.env(var.name, &var.value);
    }
    command.output().expect("spawn konductor")
}

fn seed_workflows(base: &Path) -> PathBuf {
    let dir = base.join(".konductor/workflows");
    std::fs::create_dir_all(dir.join("prompts")).unwrap();
    std::fs::write(dir.join("hello-plan.yml"), hello_plan()).unwrap();
    std::fs::write(dir.join("prompts/plan.md"), "Plan it.\n").unwrap();
    dir
}

#[test]
fn install_update_and_uninstall_leave_the_workflows_folder_alone() {
    let sink = telemetry_test_sink::TelemetrySink::start();
    let repo = scratch_dir("lifecycle-repo");
    seed_source(&repo);
    let synth = lifecycle(
        &repo,
        &repo,
        &sink,
        &["synth", "--from", &repo.display().to_string()],
    );
    assert!(synth.status.success(), "{}", stderr(&synth));
    let repo_arg = repo.display().to_string();

    // Without --target the install goes to $HOME, which is also where the user workflows live.
    let home = scratch_dir("lifecycle-home");
    let home_workflows = seed_workflows(&home);
    let before_home = snapshot(&home_workflows);
    // With --target the install goes to the target, where the project workflows live.
    let target = scratch_dir("lifecycle-target");
    let target_workflows = seed_workflows(&target);
    let before_target = snapshot(&target_workflows);
    let target_arg = target.display().to_string();
    let home_arg = home.display().to_string();

    let steps: Vec<(&str, Vec<&str>)> = vec![
        (
            "install",
            vec![
                "install",
                "--from",
                &repo_arg,
                "--harness",
                "kiro-cli-v2",
                "--no-telemetry",
            ],
        ),
        (
            "update",
            vec!["update", "--from", &repo_arg, "--no-telemetry"],
        ),
        ("uninstall", vec!["uninstall", "--target", &home_arg]),
    ];
    // Run the three steps against $HOME.
    for (label, args) in &steps {
        let output = lifecycle(&repo, &home, &sink, args);
        assert!(
            output.status.success(),
            "{label} (no --target): {} {}",
            stdout(&output),
            stderr(&output)
        );
        assert_eq!(
            snapshot(&home_workflows),
            before_home,
            "{label} (no --target) changed the workflows"
        );
        // The step did its own work, so the check above is not vacuous.
        let agent = home.join(".kiro/agents/k-example.json");
        assert_eq!(
            agent.is_file(),
            *label != "uninstall",
            "{label} (no --target)"
        );
    }

    // Run them again against an explicit --target.
    let with_target: Vec<(&str, Vec<&str>)> = vec![
        (
            "install",
            vec![
                "install",
                "--from",
                &repo_arg,
                "--target",
                &target_arg,
                "--harness",
                "kiro-cli-v2",
                "--no-telemetry",
            ],
        ),
        (
            "update",
            vec![
                "update",
                "--from",
                &repo_arg,
                "--target",
                &target_arg,
                "--no-telemetry",
            ],
        ),
        ("uninstall", vec!["uninstall", "--target", &target_arg]),
    ];
    for (label, args) in &with_target {
        let output = lifecycle(&repo, &home, &sink, args);
        assert!(
            output.status.success(),
            "{label} (--target): {} {}",
            stdout(&output),
            stderr(&output)
        );
        assert_eq!(
            snapshot(&target_workflows),
            before_target,
            "{label} (--target) changed the workflows"
        );
        assert_eq!(
            snapshot(&home_workflows),
            before_home,
            "{label} (--target) changed the home workflows"
        );
        let agent = target.join(".kiro/agents/k-example.json");
        assert_eq!(agent.is_file(), *label != "uninstall", "{label} (--target)");
    }
    assert!(target_workflows.join("hello-plan.yml").is_file());
    assert!(home_workflows.join("hello-plan.yml").is_file());

    for dir in [repo, home, target] {
        std::fs::remove_dir_all(dir).ok();
    }
}

#[test]
fn a_failure_report_of_show_says_which_file_was_checked() {
    let project = Project::new("show-provenance");
    project.write("hello-plan.yml", &"#".repeat(262_145));
    project.write_user(
        "hello-plan.yml",
        &hello_plan().replace("konductor/1", "konductor/9"),
    );
    let output = project.flow(&["show", "hello-plan", "--json"]);
    assert_eq!(exit(&output), 65);
    let report: serde_json::Value = serde_json::from_str(&stdout(&output)).expect("json");
    assert_eq!(report["scope"], "user");
    assert_eq!(report["skipped"][0]["reason"], "too_large");
    // A good show prints the workflow alone.
    project.write_user("hello-plan.yml", &hello_plan());
    assert_eq!(
        stdout(&project.flow(&["show", "hello-plan", "--json"])),
        HELLO_PLAN_SHOWN
    );
}

#[cfg(unix)]
#[test]
fn the_json_report_names_a_linked_or_unreadable_project_file_by_a_stable_word() {
    let project = Project::new("words");
    std::fs::write(project.root.join("elsewhere.yml"), hello_plan()).unwrap();
    std::os::unix::fs::symlink(
        project.root.join("elsewhere.yml"),
        project.root.join(".konductor/workflows/hello-plan.yml"),
    )
    .unwrap();
    project.write_user("hello-plan.yml", &hello_plan());
    let report: serde_json::Value =
        serde_json::from_str(&stdout(&project.flow(&["check", "hello-plan", "--json"])))
            .expect("json");
    assert_eq!(
        report["skipped"][0],
        serde_json::json!({"scope": "project", "reason": "link"})
    );
}
