// SPDX-License-Identifier: Apache-2.0
//! The shipped review workflow, run end to end on the fake harness with the real run store, lock and project folder.
//! The fake writes the files that each stage declares, so the run shows what the workflow needs from its stages and
//! what it does when one of them does not give it.

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::rc::Rc;

use common::TempDir;
use workflow_adapters::fake_harness::{Entry, FileWrite};
use workflow_adapters::process::current_owner;
use workflow_adapters::{
    FakeHarness, FileRunLock, FileRunStore, FileSource, ProjectDir, Script, SimulatedClock,
    SystemLauncher,
};
use workflow_core::checks::Project;
use workflow_core::ports::RunLock;
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{execute, prepare, start, Prepared};
use workflow_core::{check_text, Reason};

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";

fn port_text() -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../library/k-adversarial-pull-request-review.yml");
    fs::read_to_string(path).expect("read the review workflow")
}

fn prepared(project: &Path) -> Prepared {
    let source = FileSource::under(project);
    let checked = check_text(
        "k-adversarial-pull-request-review",
        &port_text(),
        &source,
        None,
    );
    assert_eq!(checked.diagnostics, vec![], "{:#?}", checked.diagnostics);
    let workflow = checked.workflow.expect("the port checks clean");
    let params = BTreeMap::from([("diff_input".to_string(), "origin/main...HEAD".to_string())]);
    prepare(workflow, None, &params).expect("prepared")
}

/// The first line a stage writes. A lens writes the `Pass status:` line the port asks for, with `state` after the
/// lens name (`ran`, or `could not complete (<reason>)`); the other stages have no status line.
fn first_line(stage: &str, state: &str) -> String {
    match stage.strip_prefix("review-") {
        Some(lens) => format!("Pass status: {lens} {state}"),
        None => format!("{stage} done"),
    }
}

/// What a stage writes: each file it declares, with the line of `first_line` first.
fn stage_entry(prepared: &Prepared, stage: &str, state: &str) -> Entry {
    let declared = prepared
        .workflow
        .stages
        .iter()
        .find(|s| s.name == stage)
        .expect("a stage of the port");
    Entry {
        reply: SUCCESS.to_string(),
        exit_status: 0,
        stderr: String::new(),
        duration_ms: 1,
        wait_for: None,
        console: None,
        writes: declared
            .outputs
            .iter()
            .map(|(name, path)| FileWrite {
                path: path.clone(),
                content: format!("{}\n{name} of {stage}\n", first_line(stage, state)),
                mtime_secs: None,
            })
            .collect(),
    }
}

/// A script for every stage of the port, with `change` applied to the entries before the run.
fn script(prepared: &Prepared, change: impl FnOnce(&mut BTreeMap<String, Entry>)) -> Script {
    let mut entries: BTreeMap<String, Entry> = prepared
        .workflow
        .stages
        .iter()
        .map(|s| (s.name.clone(), stage_entry(prepared, &s.name, "ran")))
        .collect();
    change(&mut entries);
    Script {
        stages: entries,
        ..Script::default()
    }
}

/// Runs the port in `project` and gives the run.
fn run_port(project: &Path, prepared: &Prepared, script: Script) -> Run {
    let mut store = FileRunStore::open(project).expect("store");
    let mut lock = FileRunLock::new(project);
    let clock = Rc::new(SimulatedClock::default());
    let started = start(
        prepared,
        "fake",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut SystemLauncher::new(),
    )
    .expect("start");
    let mut run = started.run;
    let mut harness = FakeHarness::new(script, Rc::clone(&clock)).with_root(project);
    let mut files = ProjectDir::new(project);
    execute(
        &mut run,
        prepared,
        &mut harness,
        &*clock,
        &mut store,
        &mut Project::files_only(&mut files),
        &mut |_, _| {},
    )
    .expect("execute");
    lock.release();
    run
}

#[test]
fn the_port_runs_end_to_end_on_the_fake_harness() {
    let project = TempDir::new("review-run");
    let prepared = prepared(project.path());
    let run = run_port(project.path(), &prepared, script(&prepared, |_| {}));
    assert_eq!(run.status, RunStatus::Passed);
    assert_eq!(run.stages.len(), 8);
    assert!(run.stages.iter().all(|s| s.status == StageStatus::Passed));
    // Every declared file is there, and the report is the one the check of the workflow names.
    for stage in &prepared.workflow.stages {
        for (_, path) in &stage.outputs {
            assert!(
                project.path().join(path).is_file(),
                "{path} of {}",
                stage.name
            );
        }
    }
    assert!(project
        .path()
        .join("adversarial-review-report.md")
        .is_file());
}

#[test]
fn a_lens_that_could_not_complete_still_leaves_its_findings_file() {
    let project = TempDir::new("review-incomplete");
    let prepared = prepared(project.path());
    let change = |entries: &mut BTreeMap<String, Entry>| {
        entries.insert(
            "review-integrity".to_string(),
            stage_entry(&prepared, "review-integrity", "could not complete (test)"),
        );
    };
    let run = run_port(project.path(), &prepared, script(&prepared, change));
    // The stage passes on the file it left, and the run reaches the verdict, which reads the status from the file.
    assert_eq!(run.status, RunStatus::Passed);
    let findings = fs::read_to_string(
        project
            .path()
            .join("adversarial-review/findings-integrity.md"),
    )
    .unwrap();
    assert!(
        findings.starts_with("Pass status: integrity could not complete (test)"),
        "{findings}"
    );
    assert_eq!(run.stages.last().unwrap().status, StageStatus::Passed);
}

#[test]
fn a_lens_session_that_dies_halts_the_run_before_the_verdict() {
    let project = TempDir::new("review-dies");
    let prepared = prepared(project.path());
    let change = |entries: &mut BTreeMap<String, Entry>| {
        let mut dying = stage_entry(&prepared, "review-schema", "ran");
        dying.exit_status = 1;
        dying.writes.clear();
        entries.insert("review-schema".to_string(), dying);
    };
    let run = run_port(project.path(), &prepared, script(&prepared, change));
    assert_eq!(run.status, RunStatus::Halted);
    let by_name = |name: &str| run.stages.iter().find(|s| s.name == name).unwrap().status;
    assert_eq!(by_name("review-integrity"), StageStatus::Passed);
    assert_eq!(
        by_name("review-schema"),
        StageStatus::Blocked(Reason::SessionFailed)
    );
    for later in ["review-reuse", "validate", "filter", "verdict"] {
        assert_eq!(by_name(later), StageStatus::Pending, "{later}");
    }
    assert!(!project.path().join("adversarial-review-report.md").exists());
}

#[test]
fn a_stage_that_leaves_no_file_is_blocked_for_it() {
    let project = TempDir::new("review-no-file");
    let prepared = prepared(project.path());
    let change = |entries: &mut BTreeMap<String, Entry>| {
        entries.get_mut("review-security").unwrap().writes.clear();
    };
    let run = run_port(project.path(), &prepared, script(&prepared, change));
    assert_eq!(run.status, RunStatus::Halted);
    let blocked = run
        .stages
        .iter()
        .find(|s| s.name == "review-security")
        .unwrap()
        .status;
    assert_eq!(blocked, StageStatus::Blocked(Reason::OutputMissing));
}
