// SPDX-License-Identifier: Apache-2.0
//! A stop request in the runner: the stage that was open, or the one that was next, is blocked for `STOPPED` and the
//! run halts with exit code 1. The ports answer from scripts, so no program starts.

use std::cell::Cell;
use std::collections::BTreeMap;
use std::rc::Rc;

use workflow_core::checks::{CheckPorts, Project};
use workflow_core::model::{Check, CheckKind, Intent, Param, Stage, Workflow};
use workflow_core::ports::{
    Claim, Clock, GroupState, Harness, Launch, LaunchEnd, Launched, LockRecord, Owner, PortError,
    Probe, ProcessGroup, ProcessLauncher, ProjectFiles, RunLock, RunStore, Session, SessionEnd,
    SessionOutcome,
};
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{execute, prepare, start};
use workflow_core::Reason;

const T0: u64 = 1_793_881_800_000;
const DONE: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";

struct FixedClock;

impl Clock for FixedClock {
    fn now_ms(&self) -> u64 {
        T0
    }

    fn pause(&self, _ms: u64) {
        unreachable!("no gate waits in this test");
    }
}

/// A store in memory that says a stop was requested once `flag` is set.
struct FlagStore {
    flag: Rc<Cell<bool>>,
    states: BTreeMap<String, String>,
    kept: Vec<usize>,
}

impl RunStore for FlagStore {
    fn reserve(&mut self, prefix: &str) -> Result<String, PortError> {
        Ok(format!("{prefix}-run01"))
    }
    fn discard(&mut self, _: &str) -> Result<(), PortError> {
        Ok(())
    }
    fn write_state(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        self.states.insert(run_id.to_string(), text.to_string());
        Ok(())
    }
    fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError> {
        Ok(self.states.get(run_id).cloned())
    }
    fn list(&self) -> Result<Vec<String>, PortError> {
        Ok(self.states.keys().cloned().collect())
    }
    fn stop_requested(&self, _: &str) -> bool {
        self.flag.get()
    }
    fn write_stage_output(
        &mut self,
        _: &str,
        index: usize,
        _: &str,
        _: &str,
    ) -> Result<(), PortError> {
        self.kept.push(index);
        Ok(())
    }
}

struct FreeLock;

impl RunLock for FreeLock {
    fn try_claim(&mut self, _: &LockRecord) -> Result<Claim, PortError> {
        Ok(Claim::Acquired)
    }
    fn release(&mut self) {}
}

/// A harness that gives `ends[n]` for the n-th session, sets `flag` after the session numbered `raise_after`, and
/// counts the sessions it ran.
struct Scripted {
    ends: Vec<SessionEnd>,
    message: String,
    flag: Rc<Cell<bool>>,
    raise_after: Option<usize>,
    ran: Vec<String>,
}

impl Harness for Scripted {
    fn run_session(&mut self, session: &Session) -> SessionOutcome {
        let n = self.ran.len();
        self.ran.push(session.stage.to_string());
        if self.raise_after == Some(n) {
            self.flag.set(true);
        }
        SessionOutcome {
            end: self.ends.get(n).cloned().unwrap_or(SessionEnd::Exited(0)),
            final_message: self.message.clone(),
            errors_tail: String::new(),
            notes: Vec::new(),
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: Vec::new(),
        }
    }
}

/// A launcher whose every program ends with `end`.
struct Ends(LaunchEnd);

impl ProcessLauncher for Ends {
    fn launch(
        &mut self,
        _: &Launch,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        let _ = started(&ProcessGroup {
            pgid: 4242,
            started: "boot-1".to_string(),
            deadline_ms: None,
            marker: None,
        });
        Launched {
            end: self.0.clone(),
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

fn stage(name: &str, done_when: &[&str]) -> Stage {
    Stage {
        name: name.to_string(),
        agent: "k-developer".to_string(),
        outcome: None,
        prompt: Some(format!("Do {name}.")),
        prompt_file: None,
        template: None,
        outputs: Vec::new(),
        done_when: done_when.iter().map(|id| id.to_string()).collect(),
        typed_input: false,
        on_fail: None,
        gate: None,
        uses: None,
        with: Vec::new(),
    }
}

fn workflow(stages: Vec<Stage>) -> Workflow {
    let mut params = BTreeMap::new();
    params.insert(
        "goal".to_string(),
        Param {
            default: Some("Ship it.".to_string()),
            ..Param::default()
        },
    );
    Workflow {
        format: "konductor/1".to_string(),
        name: "t".to_string(),
        version: "0.1.0".to_string(),
        intent: Intent {
            outcome: "Done.".to_string(),
            accept: vec![Check {
                id: "gate".to_string(),
                kind: CheckKind::Run(vec!["make".to_string(), "gate".to_string()]),
            }],
        },
        params,
        stages,
    }
}

fn three_stages() -> Workflow {
    workflow(vec![
        stage("one", &[]),
        stage("two", &[]),
        stage("three", &[]),
    ])
}

struct Found {
    run: Run,
    ran: Vec<String>,
    reported: Vec<(String, Option<String>)>,
    kept: Vec<usize>,
}

/// Runs `workflow`. `raised` is whether a stop is already requested, `raise_after` the session after which it is, and
/// `check_end` how the program of a check ends.
fn go(
    workflow: Workflow,
    raised: bool,
    raise_after: Option<usize>,
    ends: Vec<SessionEnd>,
    message: &str,
    check_end: LaunchEnd,
) -> Found {
    let flag = Rc::new(Cell::new(raised));
    let prepared = prepare(workflow, Some("Ship it."), &BTreeMap::new()).expect("prepared");
    let mut store = FlagStore {
        flag: Rc::clone(&flag),
        states: BTreeMap::new(),
        kept: Vec::new(),
    };
    let owner = Owner {
        pid: 100,
        started: "2026-11-05T12:29:58Z".to_string(),
    };
    let mut start_launcher = Ends(LaunchEnd::Exited(0));
    let started = start(
        &prepared,
        "fake",
        owner,
        &mut store,
        &mut FreeLock,
        &FixedClock,
        &mut start_launcher,
    )
    .expect("start");
    let mut run = started.run;
    let mut harness = Scripted {
        ends,
        message: message.to_string(),
        flag,
        raise_after,
        ran: Vec::new(),
    };
    let mut launcher = Ends(check_end);
    let find = |name: &str| Some(format!("/usr/bin/{name}"));
    let unchanged = || Ok(());
    let mut files = NoFiles;
    let mut project = Project {
        files: &mut files,
        checks: Some(CheckPorts {
            launcher: &mut launcher,
            find_program: &find,
            unchanged: &unchanged,
            clock: Box::new(FixedClock),
            root: "/work/project",
            limit_ms: 600_000,
            total_ms: 3_600_000,
        }),
    };
    let mut reported = Vec::new();
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &FixedClock,
        &mut store,
        &mut project,
        &mut |stage, detail| reported.push((stage.name.clone(), detail.map(str::to_string))),
    )
    .expect("executed");
    drop(project);
    Found {
        run,
        ran: harness.ran,
        reported,
        kept: store.kept,
    }
}

fn statuses(run: &Run) -> Vec<StageStatus> {
    run.stages.iter().map(|s| s.status).collect()
}

fn pending() -> StageStatus {
    StageStatus::Pending
}

#[test]
fn a_stop_before_the_first_stage_blocks_it_and_starts_no_session() {
    let found = go(
        three_stages(),
        true,
        None,
        vec![],
        DONE,
        LaunchEnd::Exited(0),
    );
    assert!(found.ran.is_empty());
    assert_eq!(
        statuses(&found.run),
        [StageStatus::Blocked(Reason::Stopped), pending(), pending()]
    );
    assert_eq!(found.run.status, RunStatus::Halted);
    assert_eq!(found.run.exit_code, Some(1));
    assert_eq!(found.reported.len(), 1);
    assert_eq!(found.reported[0].0, "one");
}

#[test]
fn a_stop_between_two_stages_blocks_the_next_one_and_the_stage_before_it_stays_passed() {
    let found = go(
        three_stages(),
        false,
        Some(0),
        vec![],
        DONE,
        LaunchEnd::Exited(0),
    );
    assert_eq!(found.ran, ["one"]);
    assert_eq!(
        statuses(&found.run),
        [
            StageStatus::Passed,
            StageStatus::Blocked(Reason::Stopped),
            pending()
        ]
    );
    assert_eq!(found.run.status, RunStatus::Halted);
    assert_eq!(found.run.exit_code, Some(1));
}

#[test]
fn a_stage_that_a_stop_blocks_before_its_session_keeps_no_output() {
    let found = go(
        three_stages(),
        false,
        Some(0),
        vec![],
        DONE,
        LaunchEnd::Exited(0),
    );
    assert_eq!(found.kept, [0]);
}

#[test]
fn a_stop_that_comes_after_the_last_session_leaves_the_run_passed() {
    // The flag is set while the third of three sessions runs, and no stage is left to look at it. The run is over.
    let found = go(
        three_stages(),
        false,
        Some(2),
        vec![],
        DONE,
        LaunchEnd::Exited(0),
    );
    assert_eq!(found.ran, ["one", "two", "three"]);
    assert_eq!(
        statuses(&found.run),
        [
            StageStatus::Passed,
            StageStatus::Passed,
            StageStatus::Passed
        ]
    );
    assert_eq!(found.run.status, RunStatus::Passed);
    assert_eq!(found.run.exit_code, Some(0));
}

#[test]
fn a_session_that_the_harness_stopped_blocks_its_stage_whatever_it_said_last() {
    // The final message holds a valid success result, and the stage is still not passed.
    let found = go(
        three_stages(),
        false,
        None,
        vec![SessionEnd::Exited(0), SessionEnd::Stopped],
        DONE,
        LaunchEnd::Exited(0),
    );
    assert_eq!(found.ran, ["one", "two"]);
    assert_eq!(
        statuses(&found.run),
        [
            StageStatus::Passed,
            StageStatus::Blocked(Reason::Stopped),
            pending()
        ]
    );
    assert_eq!(found.run.exit_code, Some(1));
}

#[test]
fn a_check_that_a_stop_ended_blocks_its_stage_for_the_stop() {
    let found = go(
        workflow(vec![stage("one", &["gate"]), stage("two", &[])]),
        false,
        None,
        vec![],
        DONE,
        LaunchEnd::Stopped,
    );
    assert_eq!(found.ran, ["one"]);
    assert_eq!(
        statuses(&found.run),
        [StageStatus::Blocked(Reason::Stopped), pending()]
    );
    assert_eq!(found.run.status, RunStatus::Halted);
    let (name, detail) = &found.reported[0];
    assert_eq!(name, "one");
    assert_eq!(detail.as_deref(), Some("check gate: stopped"));
}

#[test]
fn an_interrupted_check_is_still_a_failed_session_and_not_a_stop() {
    let found = go(
        workflow(vec![stage("one", &["gate"])]),
        false,
        None,
        vec![],
        DONE,
        LaunchEnd::Interrupted,
    );
    assert_eq!(
        statuses(&found.run),
        [StageStatus::Blocked(Reason::SessionFailed)]
    );
}

#[test]
fn without_a_stop_the_run_passes() {
    let found = go(
        three_stages(),
        false,
        None,
        vec![],
        DONE,
        LaunchEnd::Exited(0),
    );
    assert_eq!(found.ran, ["one", "two", "three"]);
    assert_eq!(found.run.status, RunStatus::Passed);
    assert_eq!(found.run.exit_code, Some(0));
}

#[test]
fn a_stopped_stage_round_trips_through_the_state_text() {
    let found = go(
        three_stages(),
        true,
        None,
        vec![],
        DONE,
        LaunchEnd::Exited(0),
    );
    let text = found.run.to_text();
    assert!(text.contains("\"STOPPED\""), "{text}");
    let back = Run::from_text(&text).expect("read back");
    assert_eq!(back.stages[0].status, StageStatus::Blocked(Reason::Stopped));
}
