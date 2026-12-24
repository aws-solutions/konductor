// SPDX-License-Identifier: Apache-2.0
//! `flow verify` in the core: every check once and none skipped, the result, and what is written to the run. The
//! launcher answers from a script, so no program starts.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;

use workflow_core::checks::{CheckPorts, Project};
use workflow_core::model::{Check, CheckKind, Intent, Param, Workflow};
use workflow_core::ports::{
    Clock, GroupState, Launch, LaunchEnd, Launched, LockRecord, Owner, Probe, ProcessGroup,
    ProcessLauncher, ProjectFiles,
};
use workflow_core::run::{CheckState, Run, RunStatus, StageState, StageStatus};
use workflow_core::verify::{apply, verify_checks, Outcome, VerifyResult};

struct FakeClock(Cell<u64>);

impl Clock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.0.get()
    }

    fn pause(&self, ms: u64) {
        self.0.set(self.0.get() + ms);
    }
}

/// One answer of the launcher: how the program ended, and how long it took on the clock.
#[derive(Clone)]
struct Step(LaunchEnd, u64);

struct Scripted<'a> {
    clock: &'a FakeClock,
    steps: RefCell<Vec<Step>>,
    seen: Vec<String>,
    groups: usize,
}

impl ProcessLauncher for Scripted<'_> {
    fn launch(
        &mut self,
        launch: &Launch,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        self.seen.push(launch.args.join(" "));
        let Step(end, takes) = self.steps.borrow_mut().remove(0);
        let _ = started(&ProcessGroup {
            pgid: 1,
            started: "x".to_string(),
            deadline_ms: None,
            marker: None,
        });
        self.groups += 1;
        self.clock.0.set(self.clock.0.get() + takes);
        Launched {
            end,
            output: String::new(),
            head: String::new(),
            errors: String::new(),
            output_cut: false,
            errors_cut: false,
        }
    }
    fn group_state(&mut self, _: &ProcessGroup) -> GroupState {
        GroupState::Gone
    }
    fn end_group(&mut self, _: &ProcessGroup) -> Result<(), String> {
        Ok(())
    }
}

struct NoFiles;

impl ProjectFiles for NoFiles {
    fn probe(&mut self, _: &str, _: u64) -> Probe {
        Probe::Absent
    }
}

fn run_check(id: &str, arg: &str) -> Check {
    Check {
        id: id.to_string(),
        kind: CheckKind::Run(vec!["make".to_string(), arg.to_string()]),
    }
}

fn workflow(accept: Vec<Check>) -> Workflow {
    let mut params = BTreeMap::new();
    params.insert("goal".to_string(), Param::default());
    Workflow {
        format: "konductor/1".to_string(),
        name: "t".to_string(),
        version: "0.1.0".to_string(),
        intent: Intent {
            outcome: "Done.".to_string(),
            accept,
        },
        params,
        stages: Vec::new(),
    }
}

/// Verifies `accept` with `steps` as the answers of the launcher, and a total time of `total_ms`.
fn verify(
    accept: Vec<Check>,
    steps: Vec<Step>,
    total_ms: u64,
) -> (workflow_core::verify::Verification, Vec<String>, usize) {
    let clock = FakeClock(Cell::new(0));
    let mut launcher = Scripted {
        clock: &clock,
        steps: RefCell::new(steps),
        seen: Vec::new(),
        groups: 0,
    };
    let find = |name: &str| Some(format!("/bin/{name}"));
    let unchanged = || Ok(());
    let mut files = NoFiles;
    let mut project = Project {
        files: &mut files,
        checks: Some(CheckPorts {
            launcher: &mut launcher,
            find_program: &find,
            unchanged: &unchanged,
            clock: Box::new(&clock),
            root: "/work",
            limit_ms: 600_000,
            total_ms,
        }),
    };
    let found = verify_checks(&workflow(accept), &mut project, total_ms);
    drop(project);
    (found, launcher.seen, launcher.groups)
}

fn ok() -> Step {
    Step(LaunchEnd::Exited(0), 10)
}

fn fails() -> Step {
    Step(LaunchEnd::Exited(2), 10)
}

fn words(found: &workflow_core::verify::Verification) -> Vec<&'static str> {
    found.checks.iter().map(|(_, o)| o.word()).collect()
}

#[test]
fn every_check_runs_once_in_the_order_of_the_file_and_none_is_skipped_after_a_failure() {
    let accept = vec![
        run_check("a", "one"),
        run_check("b", "two"),
        run_check("c", "three"),
    ];
    let (found, seen, _) = verify(accept, vec![fails(), ok(), fails()], 1_000_000);
    assert_eq!(seen, ["one", "two", "three"]);
    assert_eq!(words(&found), ["failed", "verified", "failed"]);
    assert_eq!(found.result(), VerifyResult::Failed);
}

#[test]
fn the_result_is_passed_failed_or_unverified() {
    let (found, _, _) = verify(vec![run_check("a", "x")], vec![ok()], 1_000_000);
    assert_eq!(found.result(), VerifyResult::Passed);
    let (found, _, _) = verify(vec![run_check("a", "x")], vec![fails()], 1_000_000);
    assert_eq!(found.result(), VerifyResult::Failed);
    let (found, seen, _) = verify(Vec::new(), Vec::new(), 1_000_000);
    assert_eq!(found.result(), VerifyResult::Unverified);
    assert!(seen.is_empty());
}

#[test]
fn a_program_that_ends_past_its_limit_or_cannot_start_is_said_so() {
    let steps = vec![
        Step(LaunchEnd::TimedOut, 10),
        Step(LaunchEnd::NotStarted("no".to_string()), 10),
    ];
    let (found, _, _) = verify(
        vec![run_check("a", "x"), run_check("b", "y")],
        steps,
        1_000_000,
    );
    assert_eq!(words(&found), ["timed_out", "not_started"]);
    assert_eq!(found.result(), VerifyResult::Failed);
}

#[test]
fn an_interrupt_ends_the_check_and_starts_no_other() {
    let accept = vec![
        run_check("a", "x"),
        run_check("b", "y"),
        run_check("c", "z"),
    ];
    let (found, seen, _) = verify(
        accept,
        vec![ok(), Step(LaunchEnd::Interrupted, 10), ok()],
        1_000_000,
    );
    assert_eq!(seen, ["x", "y"]);
    assert_eq!(words(&found), ["verified", "interrupted", "not_started"]);
    assert!(found.interrupted);
    assert_eq!(found.result(), VerifyResult::Failed);
}

#[test]
fn a_check_that_ends_as_stopped_reads_as_an_interrupt() {
    let accept = vec![run_check("a", "x"), run_check("b", "y")];
    let (found, seen, _) = verify(accept, vec![Step(LaunchEnd::Stopped, 10), ok()], 1_000_000);
    assert_eq!(seen, ["x"]);
    assert_eq!(words(&found), ["interrupted", "not_started"]);
    assert!(found.interrupted);
}

#[test]
fn the_checks_of_a_verify_share_one_total_time() {
    // The third check finds no time left, so it does not start.
    let accept = vec![
        run_check("a", "x"),
        run_check("b", "y"),
        run_check("c", "z"),
    ];
    let steps = vec![
        Step(LaunchEnd::Exited(0), 700),
        Step(LaunchEnd::Exited(0), 300),
    ];
    let (found, seen, groups) = verify(accept, steps, 1000);
    // The third check finds no time left and does not start.
    assert_eq!(seen, ["x", "y"]);
    assert_eq!(groups, 2);
    assert_eq!(words(&found), ["verified", "verified", "timed_out"]);
}

fn a_run(checks: &[(&str, CheckState)]) -> Run {
    Run {
        run_id: "20261105-1200-abcde".to_string(),
        workflow: "t".to_string(),
        harness: "fake".to_string(),
        goal: "g".to_string(),
        status: RunStatus::Passed,
        started_at: 1_793_881_800_000,
        finished_at: Some(1_793_881_860_000),
        exit_code: Some(0),
        stages: vec![StageState {
            name: "s".to_string(),
            status: StageStatus::Passed,
            reported_outputs: Vec::new(),
            detail: None,
            iteration: 1,
            passes: Vec::new(),
            wait_ends_at: None,
        }],
        checks: checks.iter().map(|(id, s)| (id.to_string(), *s)).collect(),
        owner: Owner {
            pid: 1,
            started: "2026-11-05T12:00:00Z".to_string(),
        },
        session_group: None,
        scope: Some("project".to_string()),
        workflow_hash: Some("a".repeat(64)),
        output_hashes: Default::default(),
        resumed_from: None,
    }
}

#[test]
fn apply_changes_only_the_checks_the_run_holds_and_nothing_else() {
    let mut run = a_run(&[("a", CheckState::Deferred), ("b", CheckState::Verified)]);
    let before = run.clone();
    let accept = vec![
        run_check("a", "x"),
        run_check("b", "y"),
        run_check("new", "z"),
    ];
    let (found, _, _) = verify(accept, vec![ok(), fails(), ok()], 1_000_000);
    let unknown = apply(&mut run, &found);
    assert_eq!(unknown, ["new"]);
    assert_eq!(run.checks["a"], CheckState::Verified);
    assert_eq!(run.checks["b"], CheckState::Deferred);
    assert!(!run.checks.contains_key("new"));
    let mut same = run.clone();
    same.checks = before.checks.clone();
    assert_eq!(same, before);
}

#[test]
fn the_scope_and_the_hash_of_a_run_are_kept_and_an_unreadable_value_counts_as_none() {
    let run = a_run(&[]);
    let again = Run::from_text(&run.to_text()).expect("a state");
    assert_eq!(again.scope.as_deref(), Some("project"));
    assert_eq!(again.workflow_hash, Some("a".repeat(64)));
    let text = run
        .to_text()
        .replace("\"scope\": \"project\"", "\"scope\": \"Else where!\"")
        .replace(&"a".repeat(64), "not a hash");
    let damaged = Run::from_text(&text).expect("still a state");
    assert_eq!((damaged.scope, damaged.workflow_hash), (None, None));
    // A word of a later build is kept, so that a verify can refuse it.
    let later = run
        .to_text()
        .replace("\"scope\": \"project\"", "\"scope\": \"elsewhere\"");
    assert_eq!(
        Run::from_text(&later).expect("a state").scope.as_deref(),
        Some("elsewhere")
    );
    // A state from before they were kept has neither, and reads.
    let mut old = a_run(&[]);
    old.scope = None;
    old.workflow_hash = None;
    assert!(!old.to_text().contains("scope"));
    assert!(Run::from_text(&old.to_text()).is_some());
}

#[test]
fn the_lock_record_of_a_verify_has_no_run_and_says_what_it_is() {
    let owner = Owner {
        pid: 7,
        started: "2026-11-05T12:00:00Z".to_string(),
    };
    let record = LockRecord::verify(owner.clone());
    assert!(record.is_verify());
    assert!(
        record.to_text().contains("\"kind\":\"verify\""),
        "{}",
        record.to_text()
    );
    assert_eq!(LockRecord::from_text(&record.to_text()), Some(record));
    // A record of a run has no kind, and one with an empty id and no kind is not a record.
    let run_record = LockRecord {
        owner: owner.clone(),
        run_id: "20261105-1200-abcde".to_string(),
    };
    assert!(!run_record.is_verify() && !run_record.to_text().contains("kind"));
    assert_eq!(
        LockRecord::from_text(&run_record.to_text()),
        Some(run_record)
    );
    let no_kind = r#"{"pid":7,"run_id":"","started":"2026-11-05T12:00:00Z"}"#;
    assert_eq!(LockRecord::from_text(no_kind), None);
    let kind_with_id = r#"{"kind":"verify","pid":7,"run_id":"20261105-1200-abcde","started":"2026-11-05T12:00:00Z"}"#;
    assert_eq!(LockRecord::from_text(kind_with_id), None);
}

#[test]
fn an_outcome_has_its_word() {
    assert_eq!(Outcome::Verified.word(), "verified");
    assert_eq!(Outcome::Failed(String::new()).word(), "failed");
    assert_eq!(Outcome::TimedOut(String::new()).word(), "timed_out");
    assert_eq!(Outcome::NotStarted(String::new()).word(), "not_started");
    assert_eq!(Outcome::Interrupted.word(), "interrupted");
}
