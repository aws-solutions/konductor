// SPDX-License-Identifier: Apache-2.0
//! The runner with in-memory ports and a fake clock: state transitions, limits, the lock and abandoned runs.

mod common;

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;

use common::NoFiles;
use workflow_core::checks::Project;
use workflow_core::events::stage_file;
use workflow_core::limits::{
    KEPT_STAGE_OUTPUT_RUNS, MAX_GOAL_CHARS, MAX_PROMPT_BYTES, MAX_SESSION_OUTPUT_BYTES,
    STAGE_TIME_LIMIT_MS,
};
use workflow_core::model::{Check, CheckKind, Intent, Param, Stage, Workflow};
use workflow_core::ports::{
    Claim, Clock, EndedMember, GroupState, Harness, Launch, LaunchEnd, Launched, LockRecord,
    MemberEnd, Owner, PortError, ProcessGroup, ProcessLauncher, RunLock, RunStore, Session,
    SessionEnd, SessionOutcome,
};
use workflow_core::prompt::RESULT_ENDING;
use workflow_core::run::{CheckState, Run, RunStatus, StageStatus};
use workflow_core::runner::{
    acquire, end_abandoned, execute, judge, keep_tail, prepare, start, sweep_abandoned,
    sweep_session, AbandonedSweep, Prepared, StartError, SweepResult, SweptGroup, UsageError,
};
use workflow_core::template::parse;
use workflow_core::time::{format_timestamp, is_run_id, parse_timestamp, run_id_prefix};
use workflow_core::Reason;

// 2026-11-05T12:30:00Z
const T0: u64 = 1_793_881_800_000;

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}";

/// A launcher for runs that record no process group.
struct NoGroups;

impl ProcessLauncher for NoGroups {
    fn launch(
        &mut self,
        _: &Launch,
        _: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        Launched {
            end: LaunchEnd::NotStarted("this test starts no process".to_string()),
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

struct FakeClock(Cell<u64>);

impl Clock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.0.get()
    }

    fn pause(&self, ms: u64) {
        self.0.set(self.0.get() + ms);
    }
}

/// One scripted session: what it says, how it ends and how long it takes on the fake clock.
#[derive(Clone)]
struct Reply {
    message: String,
    end: SessionEnd,
    duration_ms: u64,
    errors: String,
    turn_outputs: Vec<String>,
}

fn reply(message: &str) -> Reply {
    Reply {
        message: message.to_string(),
        end: SessionEnd::Exited(0),
        duration_ms: 1000,
        errors: String::new(),
        turn_outputs: Vec::new(),
    }
}

struct FakeHarness<'a> {
    clock: &'a FakeClock,
    replies: BTreeMap<String, Reply>,
    sessions: Vec<(String, String, String)>,
}

impl Harness for FakeHarness<'_> {
    fn run_session(&mut self, session: &Session) -> SessionOutcome {
        self.sessions.push((
            session.stage.to_string(),
            session.agent.to_string(),
            session.prompt.to_string(),
        ));
        assert_eq!(session.time_limit_ms, STAGE_TIME_LIMIT_MS);
        let Some(reply) = self.replies.get(session.stage).cloned() else {
            return SessionOutcome {
                end: SessionEnd::NotStarted,
                final_message: String::new(),
                errors_tail: String::new(),
                notes: Vec::new(),
                stream: Vec::new(),
                final_cut: false,
                errors_cut: false,
                turn_outputs: Vec::new(),
            };
        };
        self.clock.0.set(self.clock.0.get() + reply.duration_ms);
        SessionOutcome {
            end: reply.end,
            final_message: reply.message,
            errors_tail: reply.errors,
            notes: Vec::new(),
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: reply.turn_outputs,
        }
    }
}

/// A run store in memory. `writes` keeps every state document in the order it was written. A write to a run in
/// `unwritable` fails.
#[derive(Default)]
struct MemoryStore {
    states: BTreeMap<String, Option<String>>,
    writes: Vec<String>,
    next: usize,
    unwritable: Vec<String>,
    /// The copy of the workflow of each run, and whether the run had a state when the copy was written.
    copies: BTreeMap<String, (String, bool)>,
    /// Set to make every write of a copy fail.
    copy_fails: bool,
    /// The params of each run, and whether the run had a state when they were written.
    params: BTreeMap<String, (BTreeMap<String, String>, bool)>,
    /// Set to make every write of the params fail.
    params_fail: bool,
    /// Each stage output kept: run id, stage index, stage name and the records.
    outputs: Vec<(String, usize, String, String)>,
    /// Set to make every write of a stage output fail.
    output_fails: bool,
    /// The `keep` of each prune, in order.
    prunes: Vec<usize>,
}

impl RunStore for MemoryStore {
    fn write_workflow(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        if self.copy_fails {
            return Err(PortError(format!("{run_id} cannot keep a copy")));
        }
        let had_state = matches!(self.states.get(run_id), Some(Some(_)));
        self.copies
            .insert(run_id.to_string(), (text.to_string(), had_state));
        Ok(())
    }
    fn read_workflow(&self, run_id: &str) -> Result<Option<String>, PortError> {
        Ok(self.copies.get(run_id).map(|(text, _)| text.clone()))
    }
    fn write_params(
        &mut self,
        run_id: &str,
        params: &BTreeMap<String, String>,
    ) -> Result<(), PortError> {
        if self.params_fail {
            return Err(PortError(format!("{run_id} cannot keep its params")));
        }
        let had_state = matches!(self.states.get(run_id), Some(Some(_)));
        self.params
            .insert(run_id.to_string(), (params.clone(), had_state));
        Ok(())
    }
    fn reserve(&mut self, prefix: &str) -> Result<String, PortError> {
        self.next += 1;
        let id = format!("{prefix}-run{:02}", self.next);
        self.states.insert(id.clone(), None);
        Ok(id)
    }
    fn discard(&mut self, run_id: &str) -> Result<(), PortError> {
        self.states.remove(run_id);
        Ok(())
    }
    fn write_state(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        if self.unwritable.iter().any(|id| id == run_id) {
            return Err(PortError(format!("{run_id} is read-only")));
        }
        self.states
            .insert(run_id.to_string(), Some(text.to_string()));
        self.writes.push(text.to_string());
        Ok(())
    }
    fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError> {
        Ok(self.states.get(run_id).cloned().flatten())
    }
    fn list(&self) -> Result<Vec<String>, PortError> {
        Ok(self.states.keys().cloned().collect())
    }
    fn write_stage_output(
        &mut self,
        run_id: &str,
        index: usize,
        stage: &str,
        text: &str,
    ) -> Result<(), PortError> {
        if self.output_fails {
            return Err(PortError(format!("{run_id} cannot keep stage output")));
        }
        self.outputs.push((
            run_id.to_string(),
            index,
            stage.to_string(),
            text.to_string(),
        ));
        Ok(())
    }
    fn prune_stage_outputs(&mut self, keep: usize) {
        self.prunes.push(keep);
    }
}

impl MemoryStore {
    fn run(&self, run_id: &str) -> Run {
        Run::from_text(self.states[run_id].as_deref().expect("state")).expect("valid state")
    }
}

/// A lock in memory. `holder` is the record of whoever holds it. `unreadable` stands for a lock that another process
/// holds or is taking, whose record cannot be read.
#[derive(Default)]
struct MemoryLock {
    holder: Option<LockRecord>,
    unreadable: bool,
}

impl RunLock for MemoryLock {
    fn try_claim(&mut self, record: &LockRecord) -> Result<Claim, PortError> {
        if self.unreadable {
            return Ok(Claim::Held(None));
        }
        match &self.holder {
            Some(holder) => Ok(Claim::Held(Some(holder.clone()))),
            None => {
                self.holder = Some(record.clone());
                Ok(Claim::Acquired)
            }
        }
    }
    fn release(&mut self) {
        self.holder = None;
    }
}

fn owner(pid: u32, started: &str) -> Owner {
    Owner {
        pid,
        started: started.to_string(),
    }
}

fn me() -> Owner {
    owner(100, "2026-11-05T12:29:58Z")
}

fn stage(name: &str, agent: &str) -> Stage {
    Stage {
        name: name.to_string(),
        agent: agent.to_string(),
        outcome: None,
        prompt: Some(format!("Do {name}.")),
        prompt_file: None,
        template: None,
        outputs: Vec::new(),
        done_when: Vec::new(),
        typed_input: false,
        on_fail: None,
        gate: None,
        uses: None,
        with: Vec::new(),
    }
}

fn workflow(stage_names: &[&str]) -> Workflow {
    let mut params = BTreeMap::new();
    params.insert(
        "goal".to_string(),
        Param {
            default: Some("Default goal.".to_string()),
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
                id: "plan-exists".to_string(),
                kind: CheckKind::File("PLAN.md".to_string()),
            }],
        },
        params,
        stages: stage_names
            .iter()
            .map(|name| stage(name, "k-developer"))
            .collect(),
    }
}

fn prepared(stage_names: &[&str]) -> Prepared {
    prepare(workflow(stage_names), Some("Ship it."), &BTreeMap::new()).expect("prepared")
}

/// Starts and executes a run of `stage_names` with `replies`, from a fresh store and lock.
fn run_through(stage_names: &[&str], replies: &[(&str, Reply)]) -> (Run, MemoryStore, Vec<String>) {
    run_through_store(MemoryStore::default(), stage_names, replies)
}

/// [`run_through`] with `store`, which holds no run yet.
fn run_through_store(
    store: MemoryStore,
    stage_names: &[&str],
    replies: &[(&str, Reply)],
) -> (Run, MemoryStore, Vec<String>) {
    run_prepared(store, prepared(stage_names), replies)
}

/// [`run_through_store`] of a workflow already prepared.
fn run_prepared(
    mut store: MemoryStore,
    prepared: Prepared,
    replies: &[(&str, Reply)],
) -> (Run, MemoryStore, Vec<String>) {
    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared,
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .expect("start");
    let mut run = started.run;
    let mut harness = FakeHarness {
        clock: &clock,
        replies: replies
            .iter()
            .map(|(name, reply)| (name.to_string(), reply.clone()))
            .collect(),
        sessions: Vec::new(),
    };
    let mut reported = Vec::new();
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &clock,
        &mut store,
        &mut Project::files_only(&mut NoFiles),
        &mut |stage, _| {
            reported.push(format!("{}:{}", stage.name, stage.status.as_str()));
        },
    )
    .expect("execute");
    assert_eq!(lock.holder, Some(started.record.clone()));
    lock.release();
    assert_eq!(lock.holder, None);
    (run, store, reported)
}

fn statuses(run: &Run) -> Vec<StageStatus> {
    run.stages.iter().map(|s| s.status).collect()
}

// --- state transitions ---------------------------------------------------------------------------------------------

#[test]
fn a_run_whose_stages_all_succeed_passes_and_records_every_transition() {
    let (run, store, reported) = run_through(
        &["plan", "build"],
        &[
            ("plan", reply(SUCCESS)),
            (
                "build",
                reply("ok\nKONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}"),
            ),
        ],
    );
    assert_eq!(run.status, RunStatus::Passed);
    assert_eq!(run.exit_code, Some(0));
    assert_eq!(run.started_at, T0);
    assert_eq!(run.finished_at, Some(T0 + 2000));
    assert_eq!(statuses(&run), [StageStatus::Passed, StageStatus::Passed]);
    assert_eq!(run.stages[0].reported_outputs, ["PLAN.md"]);
    assert_eq!(run.checks["plan-exists"], CheckState::Deferred);
    assert_eq!(reported, ["plan:passed", "build:passed"]);
    assert_eq!(store.run(&run.run_id), run);

    let history: Vec<(RunStatus, Vec<StageStatus>)> = store
        .writes
        .iter()
        .map(|text| {
            let run = Run::from_text(text).expect("valid");
            (run.status, statuses(&run))
        })
        .collect();
    use StageStatus::{Passed, Pending, Running};
    assert_eq!(
        history,
        [
            (RunStatus::Running, vec![Pending, Pending]),
            (RunStatus::Running, vec![Running, Pending]),
            (RunStatus::Running, vec![Passed, Pending]),
            (RunStatus::Running, vec![Passed, Running]),
            (RunStatus::Running, vec![Passed, Passed]),
            (RunStatus::Passed, vec![Passed, Passed]),
        ]
    );
}

#[test]
fn a_stage_keeps_the_outputs_of_every_turn_in_first_seen_order() {
    let last =
        "ok\nKONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"TWO.md\", \"ONE.md\"]}";
    let turns = Reply {
        turn_outputs: vec!["ONE.md".to_string(), "THREE.md".to_string()],
        ..reply(last)
    };
    let (run, _, _) = run_through(&["plan"], &[("plan", turns)]);
    assert_eq!(run.status, RunStatus::Passed);
    assert_eq!(
        run.stages[0].reported_outputs,
        ["ONE.md", "THREE.md", "TWO.md"]
    );
}

#[test]
fn each_session_gets_its_stage_agent_and_full_prompt() {
    let clock = FakeClock(Cell::new(T0));
    let mut store = MemoryStore::default();
    let mut lock = MemoryLock::default();
    let prepared = prepared(&["plan", "build"]);
    let mut run = start(
        &prepared,
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .expect("start")
    .run;
    let mut harness = FakeHarness {
        clock: &clock,
        replies: [("plan", reply(SUCCESS)), ("build", reply(SUCCESS))]
            .into_iter()
            .map(|(n, r)| (n.to_string(), r))
            .collect(),
        sessions: Vec::new(),
    };
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &clock,
        &mut store,
        &mut Project::files_only(&mut NoFiles),
        &mut |_, _| {},
    )
    .unwrap();
    assert_eq!(harness.sessions.len(), 2);
    assert_eq!(harness.sessions[1].0, "build");
    assert_eq!(harness.sessions[1].1, "k-developer");
    assert_eq!(harness.sessions[1].2, prepared.prompts[1]);
    assert!(prepared.prompts[1].starts_with("Goal: Ship it.\n"));
    assert!(prepared.prompts[1].ends_with("or use []."));
}

#[test]
fn a_blocked_stage_halts_the_run_and_later_stages_stay_pending() {
    let (run, _, reported) = run_through(
        &["plan", "build", "check"],
        &[
            ("plan", reply(SUCCESS)),
            ("build", reply("I did it.")),
            ("check", reply(SUCCESS)),
        ],
    );
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(run.exit_code, Some(1));
    assert_eq!(run.finished_at, Some(T0 + 2000));
    assert_eq!(
        statuses(&run),
        [
            StageStatus::Passed,
            StageStatus::Blocked(Reason::ResultMissing),
            StageStatus::Pending
        ]
    );
    assert_eq!(reported, ["plan:passed", "build:blocked"]);
}

#[test]
fn every_blocked_stage_records_its_reason() {
    let cases = [
        (reply("no line"), Reason::ResultMissing),
        (
            reply("KONDUCTOR_RESULT {\"status\": \"success\"}"),
            Reason::ResultInvalid,
        ),
        (
            reply("KONDUCTOR_RESULT {\"status\": \"failure\", \"outputs\": []}"),
            Reason::ResultFailure,
        ),
        (
            Reply {
                end: SessionEnd::Exited(3),
                ..reply(SUCCESS)
            },
            Reason::SessionFailed,
        ),
        (
            Reply {
                end: SessionEnd::TimedOut,
                ..reply(SUCCESS)
            },
            Reason::Timeout,
        ),
    ];
    for (reply, reason) in cases {
        let (run, store, _) = run_through(&["only"], &[("only", reply)]);
        assert_eq!(statuses(&run), [StageStatus::Blocked(reason)]);
        let text = store.states[&run.run_id].clone().unwrap();
        assert!(
            text.contains(&format!("\"reason\": \"{}\"", reason.as_str())),
            "{text}"
        );
    }
}

#[test]
fn a_session_that_does_not_start_is_session_failed() {
    let (run, _, _) = run_through(&["only"], &[]);
    assert_eq!(
        statuses(&run),
        [StageStatus::Blocked(Reason::SessionFailed)]
    );
}

#[test]
fn a_uses_stage_that_the_runner_reaches_is_blocked_with_no_session() {
    let mut workflow = workflow(&["plan", "check", "ship"]);
    workflow.stages[1].agent = String::new();
    workflow.stages[1].prompt = None;
    workflow.stages[1].uses = Some("review-code".to_string());
    let prepared = prepare(workflow, Some("Ship it."), &BTreeMap::new()).expect("prepared");
    // `check` has a reply that would pass, so only the guard can block it.
    let (run, _, reported) = run_prepared(
        MemoryStore::default(),
        prepared,
        &[("plan", reply(SUCCESS)), ("check", reply(SUCCESS))],
    );
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(
        statuses(&run),
        [
            StageStatus::Passed,
            StageStatus::Blocked(Reason::SessionFailed),
            StageStatus::Pending
        ]
    );
    assert_eq!(
        run.stages[1].detail.as_deref(),
        Some(workflow_core::USES_NOT_RUN)
    );
    assert_eq!(reported, ["plan:passed", "check:blocked"]);
}

// --- kept stage output ---------------------------------------------------------------------------------------------

#[test]
fn a_passed_and_a_blocked_stage_each_keep_their_prompt_final_message_and_stderr_tail() {
    let passing = Reply {
        errors: "warning: slow network\n".to_string(),
        ..reply(SUCCESS)
    };
    let failing = Reply {
        end: SessionEnd::Exited(3),
        errors: "error: not logged in\n".to_string(),
        ..reply("I could not log in.")
    };
    let (run, store, _) = run_through(
        &["plan", "build", "ship"],
        &[("plan", passing.clone()), ("build", failing.clone())],
    );
    assert_eq!(
        statuses(&run),
        [
            StageStatus::Passed,
            StageStatus::Blocked(Reason::SessionFailed),
            StageStatus::Pending
        ]
    );
    let prompts = prepared(&["plan", "build", "ship"]).prompts;
    let expected = |index: usize, reply: &Reply| {
        stage_file(
            &prompts[index],
            &SessionOutcome {
                end: reply.end.clone(),
                final_message: reply.message.clone(),
                errors_tail: reply.errors.clone(),
                notes: Vec::new(),
                stream: Vec::new(),
                final_cut: false,
                errors_cut: false,
                turn_outputs: Vec::new(),
            },
        )
    };
    assert_eq!(
        store.outputs,
        [
            (
                run.run_id.clone(),
                0,
                "plan".to_string(),
                expected(0, &passing)
            ),
            (
                run.run_id.clone(),
                1,
                "build".to_string(),
                expected(1, &failing)
            ),
        ]
    );
    for (_, _, _, text) in &store.outputs {
        assert!(
            text.starts_with(r#"{"kind":"prompt","text":"Goal: Ship it."#),
            "{text}"
        );
        assert!(text.contains(r#"{"kind":"final","text":"#), "{text}");
        assert!(text.contains(r#"{"kind":"stderr","text":"#), "{text}");
    }
}

#[test]
fn a_session_that_gives_back_nothing_keeps_no_output() {
    let (run, store, _) = run_through(&["only"], &[]);
    assert_eq!(
        statuses(&run),
        [StageStatus::Blocked(Reason::SessionFailed)]
    );
    assert!(store.outputs.is_empty());
}

#[test]
fn a_secret_in_a_final_message_is_kept_as_not_shown() {
    let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
    let (_, store, _) = run_through(
        &["only"],
        &[("only", reply(&format!("The key is {key}.\n{SUCCESS}")))],
    );
    let text = &store.outputs[0].3;
    assert!(text.contains("The key is (not shown)."), "{text}");
    assert!(!text.contains(&key[..8]), "{text}");
}

#[test]
fn a_stage_output_that_cannot_be_kept_leaves_the_verdict_as_it_was() {
    let failing = MemoryStore {
        output_fails: true,
        ..MemoryStore::default()
    };
    let (run, store, _) = run_through_store(
        failing,
        &["plan", "build"],
        &[("plan", reply(SUCCESS)), ("build", reply("no line"))],
    );
    assert_eq!(
        statuses(&run),
        [
            StageStatus::Passed,
            StageStatus::Blocked(Reason::ResultMissing)
        ]
    );
    assert_eq!(run.status, RunStatus::Halted);
    assert!(store.outputs.is_empty());
}

#[test]
fn a_start_prunes_the_stage_outputs_of_older_runs_once_it_holds_the_lock() {
    let mut store = MemoryStore::default();
    start_into(&prepared(&["a"]), &mut store).expect("start");
    assert_eq!(store.prunes, [KEPT_STAGE_OUTPUT_RUNS]);
    assert_eq!(KEPT_STAGE_OUTPUT_RUNS, 20);
}

// --- limits --------------------------------------------------------------------------------------------------------

#[test]
fn a_session_that_the_harness_reports_timed_out_blocks_the_stage_with_timeout() {
    let late = Reply {
        end: SessionEnd::TimedOut,
        duration_ms: STAGE_TIME_LIMIT_MS,
        ..reply(SUCCESS)
    };
    let (run, _, _) = run_through(
        &["slow", "next"],
        &[("slow", late), ("next", reply(SUCCESS))],
    );
    assert_eq!(
        statuses(&run),
        [StageStatus::Blocked(Reason::Timeout), StageStatus::Pending]
    );
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(run.finished_at, Some(T0 + STAGE_TIME_LIMIT_MS));
}

#[test]
fn a_stage_that_exits_0_with_a_valid_result_passes_however_long_the_clock_says_it_took() {
    let long = Reply {
        duration_ms: STAGE_TIME_LIMIT_MS + 1,
        ..reply(SUCCESS)
    };
    let (run, _, _) = run_through(&["slow"], &[("slow", long)]);
    assert_eq!(statuses(&run), [StageStatus::Passed]);
    assert_eq!(run.status, RunStatus::Passed);
}

#[test]
fn a_time_out_comes_before_the_exit_status_and_the_exit_status_before_the_result() {
    let outcome = |end, message: &str| SessionOutcome {
        end,
        final_message: message.to_string(),
        errors_tail: String::new(),
        notes: Vec::new(),
        stream: Vec::new(),
        final_cut: false,
        errors_cut: false,
        turn_outputs: Vec::new(),
    };
    assert_eq!(
        judge(&outcome(SessionEnd::TimedOut, SUCCESS)),
        Err(Reason::Timeout)
    );
    assert_eq!(
        judge(&outcome(SessionEnd::Exited(1), SUCCESS)),
        Err(Reason::SessionFailed)
    );
    assert_eq!(
        judge(&outcome(SessionEnd::Exited(-1), SUCCESS)),
        Err(Reason::SessionFailed)
    );
    assert!(judge(&outcome(SessionEnd::Exited(0), SUCCESS)).is_ok());
}

#[test]
fn only_the_last_mebibyte_of_a_final_message_is_read() {
    let ok = |message: String| {
        judge(&SessionOutcome {
            end: SessionEnd::Exited(0),
            final_message: message,
            errors_tail: String::new(),
            notes: Vec::new(),
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: Vec::new(),
        })
    };
    let noise = "x".repeat(MAX_SESSION_OUTPUT_BYTES * 2);
    assert!(ok(format!("{noise}\n{SUCCESS}")).is_ok());
    let after = "y\n".repeat(MAX_SESSION_OUTPUT_BYTES / 2 + 1);
    assert_eq!(
        ok(format!("{SUCCESS}\n{after}")),
        Err(Reason::ResultMissing)
    );
}

#[test]
fn the_kept_tail_starts_on_a_character_boundary() {
    assert_eq!(keep_tail("aé", 1), "");
    assert_eq!(keep_tail("aé", 2), "é");
    assert_eq!(keep_tail("aé", 9), "aé");
}

#[test]
fn the_goal_comes_from_the_flag_or_the_default_and_a_missing_one_is_a_usage_error() {
    let none = BTreeMap::new();
    assert_eq!(
        prepare(workflow(&["a"]), None, &none).unwrap().goal,
        "Default goal."
    );
    assert_eq!(
        prepare(workflow(&["a"]), Some("Mine."), &none)
            .unwrap()
            .goal,
        "Mine."
    );
    let mut no_default = workflow(&["a"]);
    no_default.params.clear();
    assert_eq!(
        prepare(no_default, None, &none),
        Err(UsageError::GoalMissing)
    );
}

#[test]
fn a_blank_goal_is_a_usage_error() {
    let none = BTreeMap::new();
    for blank in ["", " ", "\t\n", "\u{3000}"] {
        assert_eq!(
            prepare(workflow(&["a"]), Some(blank), &none),
            Err(UsageError::GoalBlank),
            "{blank:?}"
        );
    }
    assert!(UsageError::GoalBlank
        .message()
        .contains("`--goal` is blank"));
    assert_eq!(
        prepare(workflow(&["a"]), Some(" x "), &none).unwrap().goal,
        " x "
    );
}

#[test]
fn a_goal_over_its_limit_is_a_usage_error() {
    let none = BTreeMap::new();
    let at_limit = "é".repeat(MAX_GOAL_CHARS);
    assert!(prepare(workflow(&["a"]), Some(&at_limit), &none).is_ok());
    let over = "é".repeat(MAX_GOAL_CHARS + 1);
    assert_eq!(
        prepare(workflow(&["a"]), Some(&over), &none),
        Err(UsageError::GoalTooLong {
            chars: MAX_GOAL_CHARS + 1
        })
    );
}

/// A workflow whose `goal` has a default, with the params given declared, and one stage whose prompt is `prompt`
/// parsed for references.
fn declaring(params: &[(&str, Param)], prompt: &str) -> Workflow {
    let mut workflow = workflow(&["a"]);
    for (name, param) in params {
        workflow.params.insert(name.to_string(), param.clone());
    }
    workflow.stages[0].prompt = Some(prompt.to_string());
    workflow.stages[0].template = Some(parse(prompt));
    workflow
}

fn optional() -> Param {
    Param::default()
}

fn required() -> Param {
    Param {
        required: Some(true),
        ..Param::default()
    }
}

fn with_default(text: &str) -> Param {
    Param {
        default: Some(text.to_string()),
        ..Param::default()
    }
}

fn given(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect()
}

/// The text a stage is given after the shared preamble: the authored prompt as rendered.
fn authored(prepared: &Prepared) -> String {
    authored_of(prepared, 0)
}

#[test]
fn prepare_resolves_the_params_of_a_declaring_workflow() {
    let workflow = declaring(
        &[
            ("topic", with_default("the README")),
            ("notes", optional()),
            ("pr_url", required()),
        ],
        "Review {run.topic} for {run.goal}: {run.notes}|{run.pr_url}.",
    );
    let prepared = prepare(
        workflow.clone(),
        Some("Ship it."),
        &given(&[("pr_url", "http://x/1"), ("notes", "n")]),
    )
    .unwrap();
    assert_eq!(
        authored(&prepared),
        "Review the README for Ship it.: n|http://x/1."
    );
    assert_eq!(
        prepared.params,
        given(&[
            ("goal", "Ship it."),
            ("topic", "the README"),
            ("notes", "n"),
            ("pr_url", "http://x/1"),
        ])
    );
    // A value that is given beats the default, and a param with no value renders as nothing.
    let prepared = prepare(
        workflow,
        None,
        &given(&[("topic", "CHANGELOG"), ("pr_url", "u")]),
    )
    .unwrap();
    assert_eq!(
        authored(&prepared),
        "Review CHANGELOG for Default goal.: |u."
    );
    assert!(!prepared.params.contains_key("notes"));
}

#[test]
fn a_param_the_workflow_does_not_declare_is_refused() {
    let declared_topic = declaring(&[("topic", optional())], "x");
    let error = prepare(declared_topic, None, &given(&[("topc", "v")])).unwrap_err();
    assert_eq!(
        error,
        UsageError::UnknownParam {
            name: "topc".to_string()
        }
    );
    assert_eq!(
        error.message(),
        "The workflow does not declare the param `topc`."
    );
    // `goal` is not a param of the map.
    let error = prepare(workflow(&["a"]), None, &given(&[("goal", "v")])).unwrap_err();
    assert!(
        matches!(error, UsageError::UnknownParam { .. }),
        "{error:?}"
    );
}

#[test]
fn names_of_properties_that_other_languages_inherit_are_plain_names() {
    let declaring_topic = declaring(&[("topic", optional())], "x");
    // Not declared: refused as any other undeclared name.
    let error = prepare(
        declaring_topic.clone(),
        None,
        &given(&[("constructor", "v")]),
    )
    .unwrap_err();
    assert_eq!(
        error,
        UsageError::UnknownParam {
            name: "constructor".to_string()
        }
    );
    // Not a param name at all.
    let error = prepare(declaring_topic, None, &given(&[("__proto__", "v")])).unwrap_err();
    assert!(
        matches!(error, UsageError::BadParamName { .. }),
        "{error:?}"
    );
    // Declared, it is an ordinary param.
    let declared = declaring(&[("constructor", optional())], "{run.constructor}");
    let prepared = prepare(declared, None, &given(&[("constructor", "V")])).unwrap();
    assert_eq!(prepared.params["constructor"], "V");
    assert!(authored(&prepared).ends_with('V'));
}

#[test]
fn a_required_param_with_no_value_and_no_default_is_refused() {
    let workflow = declaring(&[("topic", required())], "x");
    let error = prepare(workflow.clone(), None, &BTreeMap::new()).unwrap_err();
    assert_eq!(
        error.message(),
        "The param `topic` is required and has no default, so the run needs a value for it."
    );
    // A default satisfies it, and so does the empty string.
    let mut defaulted = workflow.clone();
    defaulted.params.get_mut("topic").unwrap().default = Some("d".to_string());
    assert!(prepare(defaulted, None, &BTreeMap::new()).is_ok());
    let prepared = prepare(workflow, None, &given(&[("topic", "")])).unwrap();
    assert_eq!(prepared.params["topic"], "");
}

#[test]
fn a_param_limit_counts_characters_and_the_prompt_cap_counts_bytes() {
    use workflow_core::limits::MAX_PARAM_CHARS;
    let unused = declaring(&[("notes", optional())], "x");
    // 65536 four-byte characters are 256 KiB, and the param limit allows them.
    let emoji = "😀".repeat(MAX_PARAM_CHARS);
    assert!(prepare(unused.clone(), None, &given(&[("notes", &emoji)])).is_ok());
    let error = prepare(
        unused.clone(),
        None,
        &given(&[("notes", &"n".repeat(MAX_PARAM_CHARS + 1))]),
    )
    .unwrap_err();
    assert_eq!(
        error,
        UsageError::ParamTooLong {
            name: "notes".to_string(),
            chars: MAX_PARAM_CHARS + 1
        }
    );
    assert!(error.message().contains("65536"), "{}", error.message());
    // The same value in a prompt makes the prompt over its cap, and the stage is named.
    let used = declaring(&[("notes", optional())], "{run.notes}");
    let error = prepare(used, None, &given(&[("notes", &emoji)])).unwrap_err();
    let UsageError::PromptTooLarge { stage, bytes } = &error else {
        panic!("{error:?}");
    };
    assert_eq!(stage, "a");
    assert!(*bytes > MAX_PROMPT_BYTES);
}

#[test]
fn a_nul_in_any_value_or_in_a_rendered_prompt_is_refused() {
    let workflow = declaring(&[("notes", optional())], "{run.notes}");
    assert_eq!(
        prepare(workflow.clone(), None, &given(&[("notes", "a\0b")])),
        Err(UsageError::ParamHasNul {
            name: "notes".to_string()
        })
    );
    assert_eq!(
        prepare(workflow.clone(), Some("a\0b"), &BTreeMap::new()),
        Err(UsageError::GoalHasNul)
    );
    // A default that holds a NUL gets through the value checks, and the rendered prompt is refused.
    let mut nul_default = workflow;
    nul_default.params.get_mut("notes").unwrap().default = Some("a\0b".to_string());
    assert_eq!(
        prepare(nul_default, None, &BTreeMap::new()),
        Err(UsageError::PromptHasNul {
            stage: "a".to_string()
        })
    );
}

#[test]
fn the_name_of_a_param_must_be_a_param_name() {
    let workflow = declaring(&[("topic", optional())], "x");
    for name in ["Topic", "1a", "a-b", "", &"a".repeat(65)] {
        let error = prepare(workflow.clone(), None, &given(&[(name, "v")])).unwrap_err();
        assert!(matches!(error, UsageError::BadParamName { .. }), "{name}");
    }
}

#[test]
fn the_inputs_are_refused_in_the_order_of_the_contract() {
    let workflow = declaring(
        &[("need", required()), ("notes", optional())],
        "{run.notes}",
    );
    // The goal first.
    assert_eq!(
        prepare(workflow.clone(), Some("a\0"), &given(&[("zzz", "v")])),
        Err(UsageError::GoalHasNul)
    );
    // Each value on its own, before the declaration.
    let long = "n".repeat(65_537);
    let error = prepare(
        workflow.clone(),
        None,
        &given(&[("zzz", "v"), ("notes", &long)]),
    );
    assert!(
        matches!(error, Err(UsageError::ParamTooLong { .. })),
        "{error:?}"
    );
    // An undeclared param before a missing required one.
    let error = prepare(workflow.clone(), None, &given(&[("zzz", "v")]));
    assert!(
        matches!(error, Err(UsageError::UnknownParam { .. })),
        "{error:?}"
    );
    // The declaration before the rendered prompt.
    let error = prepare(workflow.clone(), None, &given(&[("notes", "😀")]));
    assert!(
        matches!(error, Err(UsageError::MissingParam { .. })),
        "{error:?}"
    );
    // Then the prompt.
    let error = prepare(
        workflow,
        None,
        &given(&[("need", "x"), ("notes", &"😀".repeat(30_000))]),
    );
    assert!(
        matches!(error, Err(UsageError::PromptTooLarge { .. })),
        "{error:?}"
    );
}

#[test]
fn a_secret_looking_param_name_is_not_in_the_message() {
    let secret = "abcdefghijkl1mnop";
    let workflow = declaring(&[(secret, required())], "x");
    let unknown = prepare(workflow.clone(), None, &given(&[("ghp_abcdef", "v")])).unwrap_err();
    assert!(!unknown.message().contains("ghp_"), "{}", unknown.message());
    assert!(unknown.message().contains("(not shown)"));
    let missing = prepare(workflow, None, &BTreeMap::new()).unwrap_err();
    assert!(!missing.message().contains(secret), "{}", missing.message());
    assert!(missing.message().contains("(not shown)"));
    // No message holds a value.
    let error = prepare(
        declaring(&[("t", optional())], "x"),
        None,
        &given(&[("t", &format!("secret\0{}", "z".repeat(10)))]),
    )
    .unwrap_err();
    assert!(!error.message().contains("secret"), "{}", error.message());
}

#[test]
fn values_are_not_normalized_and_literal_parts_are() {
    let workflow = declaring(
        &[("diff", optional())],
        "  \r\n{run.diff}  \r\nthen\r\n{run.diff}\r\n  ",
    );
    let diff = "  a\r\nb  ";
    let prepared = prepare(workflow, None, &given(&[("diff", diff)])).unwrap();
    // The literal parts have `\n` line ends and are trimmed at the two ends of the whole text. The value is as given,
    // with its CRs and its spaces, also at the start of the prompt.
    assert_eq!(authored(&prepared), format!("{diff}  \nthen\n{diff}"));
}

#[test]
fn a_rendered_prompt_over_its_cap_is_a_usage_error() {
    let none = BTreeMap::new();
    // The prompt rule allows 32768 characters, and four-byte characters take that past 100 KiB.
    let mut big = workflow(&["a", "b"]);
    big.stages[1].prompt = Some("😀".repeat(32_768));
    let error = prepare(big, None, &none).unwrap_err();
    let UsageError::PromptTooLarge { stage, bytes } = &error else {
        panic!("{error:?}");
    };
    assert_eq!(stage, "b");
    assert!(*bytes > MAX_PROMPT_BYTES);

    let mut fits = workflow(&["a"]);
    let shared = prepare(fits.clone(), None, &none).unwrap().prompts[0].len() - "Do a.".len();
    fits.stages[0].prompt = Some("p".repeat(MAX_PROMPT_BYTES - shared));
    assert_eq!(
        prepare(fits.clone(), None, &none).unwrap().prompts[0].len(),
        MAX_PROMPT_BYTES
    );
    fits.stages[0].prompt = Some("p".repeat(MAX_PROMPT_BYTES - shared + 1));
    assert!(matches!(
        prepare(fits, None, &none),
        Err(UsageError::PromptTooLarge { .. })
    ));
}

// --- the lock ------------------------------------------------------------------------------------------------------

fn record(owner: Owner, run_id: &str) -> LockRecord {
    LockRecord {
        owner,
        run_id: run_id.to_string(),
    }
}

#[test]
fn a_held_lock_refuses_a_second_run_and_no_run_folder_is_left() {
    let clock = FakeClock(Cell::new(T0));
    let mut store = MemoryStore::default();
    let holder = record(owner(42, "2026-11-05T11:59:40Z"), "20261105-1200-abcde");
    let mut lock = MemoryLock {
        holder: Some(holder.clone()),
        ..MemoryLock::default()
    };
    let error = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap_err();
    assert_eq!(error, StartError::AlreadyRunning(holder.clone()));
    assert!(store.states.is_empty());
    assert!(
        store.prunes.is_empty(),
        "a start without the lock prunes nothing"
    );
    assert_eq!(lock.holder, Some(holder));
}

#[test]
fn a_free_lock_is_taken_with_the_record_of_the_new_run() {
    let clock = FakeClock(Cell::new(T0));
    let mut store = MemoryStore::default();
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap();
    assert_eq!(lock.holder, Some(started.record.clone()));
    assert_eq!(started.record.owner, me());
    assert_eq!(started.record.run_id, started.run.run_id);
}

#[test]
fn a_run_whose_first_state_cannot_be_written_leaves_no_folder_and_no_lock() {
    struct Full(MemoryStore);
    impl RunStore for Full {
        fn reserve(&mut self, prefix: &str) -> Result<String, PortError> {
            self.0.reserve(prefix)
        }
        fn discard(&mut self, run_id: &str) -> Result<(), PortError> {
            self.0.discard(run_id)
        }
        fn write_state(&mut self, _: &str, _: &str) -> Result<(), PortError> {
            Err(PortError("disk full".to_string()))
        }
        fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError> {
            self.0.read_state(run_id)
        }
        fn list(&self) -> Result<Vec<String>, PortError> {
            self.0.list()
        }
    }
    let clock = FakeClock(Cell::new(T0));
    let mut store = Full(MemoryStore::default());
    let mut lock = MemoryLock::default();
    let error = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap_err();
    assert_eq!(error, StartError::Port(PortError("disk full".to_string())));
    assert!(store.0.states.is_empty());
    assert_eq!(lock.holder, None);
}

#[test]
fn an_unreadable_lock_refuses_the_run() {
    let mut lock = MemoryLock {
        unreadable: true,
        ..MemoryLock::default()
    };
    assert_eq!(
        acquire(&mut lock, &record(me(), "20261105-1200-abcde")),
        Err(StartError::UnreadableLock)
    );
}

// --- abandoned runs ------------------------------------------------------------------------------------------------

/// A store that holds one run left `running` by `left_by`, with the given stage states.
fn store_with_abandoned(left_by: Owner, stages: &[StageStatus]) -> (MemoryStore, String) {
    let clock = FakeClock(Cell::new(T0 - 60_000));
    let mut store = MemoryStore::default();
    let mut lock = MemoryLock::default();
    let names: Vec<String> = (0..stages.len()).map(|i| format!("s{i}")).collect();
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    let mut run = start(
        &prepared(&names),
        "fake",
        left_by,
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap()
    .run;
    for (state, status) in run.stages.iter_mut().zip(stages) {
        state.status = *status;
    }
    store
        .write_state(&run.run_id.clone(), &run.to_text())
        .unwrap();
    (store, run.run_id)
}

#[test]
fn a_run_whose_owner_is_gone_reads_halted_on_the_next_start() {
    use StageStatus::{Passed, Pending, Running};
    let (mut store, old) = store_with_abandoned(owner(9, "gone"), &[Passed, Running, Pending]);
    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap();
    let ended = store.run(&old);
    assert_eq!(ended.status, RunStatus::Halted);
    assert_eq!(ended.exit_code, Some(1));
    assert_eq!(ended.finished_at, Some(T0));
    assert_eq!(
        statuses(&ended),
        [Passed, StageStatus::Blocked(Reason::SessionFailed), Pending]
    );
    assert_eq!(started.recovered, [ended]);
}

#[test]
fn a_run_left_running_is_ended_whatever_its_owner_record_says() {
    // Holding the lock proves that no process runs it, even one whose PID and start time look live from here, such as
    // an owner in another PID namespace.
    use StageStatus::{Pending, Running};
    let (mut store, old) = store_with_abandoned(owner(9, "looks-alive"), &[Running, Pending]);
    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap();
    assert_eq!(store.run(&old).status, RunStatus::Halted);
    assert_eq!(started.recovered.len(), 1);
}

#[test]
fn an_abandoned_run_that_cannot_be_written_is_skipped_and_reported() {
    use StageStatus::{Pending, Running};
    let (mut store, stuck) = store_with_abandoned(owner(9, "gone"), &[Running]);
    // A second abandoned run that can still be ended. Its id sorts after the stuck one, so it is reached only if the
    // failed write does not stop recovery.
    let (other_store, _) = store_with_abandoned(owner(8, "gone"), &[Running, Pending]);
    let ended_id = format!("{}-zzzzz", run_id_prefix(T0 - 60_000));
    assert!(ended_id > stuck);
    let other_text = other_store
        .states
        .values()
        .next()
        .cloned()
        .flatten()
        .unwrap();
    let mut other = Run::from_text(&other_text).unwrap();
    other.run_id = ended_id.clone();
    store.states.insert(ended_id.clone(), Some(other.to_text()));
    store.unwritable.push(stuck.clone());

    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .expect("one unwritable run does not stop the start");
    assert_eq!(started.unrecovered.len(), 1);
    assert_eq!(started.unrecovered[0].run_id, stuck);
    assert!(started.unrecovered[0].error.0.contains("read-only"));
    assert_eq!(store.run(&stuck).status, RunStatus::Running);
    assert_eq!(started.recovered.len(), 1);
    assert_eq!(started.recovered[0].run_id, ended_id);
    assert_eq!(store.run(&ended_id).status, RunStatus::Halted);
    assert_eq!(store.run(&started.run.run_id).status, RunStatus::Running);
}

#[test]
fn a_run_that_did_not_start_ends_no_abandoned_run() {
    use StageStatus::Running;
    let (mut store, old) = store_with_abandoned(owner(9, "gone"), &[Running]);
    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock {
        holder: Some(record(
            owner(42, "2026-11-05T11:59:40Z"),
            "20261105-1200-abcde",
        )),
        ..MemoryLock::default()
    };
    let error = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap_err();
    assert!(matches!(error, StartError::AlreadyRunning(_)));
    assert_eq!(store.run(&old).status, RunStatus::Running);
}

/// Starts a run of `prepared` into `store` and gives the result.
fn start_into(
    prepared: &Prepared,
    store: &mut MemoryStore,
) -> Result<workflow_core::runner::Started, StartError> {
    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock::default();
    start(
        prepared,
        "fake",
        me(),
        store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
}

#[test]
fn a_start_keeps_the_text_it_was_given_before_the_first_state() {
    let mut prepared = prepared(&["a"]);
    prepared.keep_workflow("name: kept\n");
    let mut store = MemoryStore::default();
    let started = start_into(&prepared, &mut store).expect("start");
    let (text, had_state) = store.copies[&started.run.run_id].clone();
    assert_eq!(text, "name: kept\n");
    assert!(!had_state, "the copy is written before the first state");
    assert!(store.read_state(&started.run.run_id).unwrap().is_some());
}

#[test]
fn keeping_a_workflow_sets_its_hash_and_its_text_together() {
    let mut prepared = prepared(&["a"]);
    prepared.keep_workflow("name: kept\r\n");
    assert_eq!(prepared.workflow_text(), Some("name: kept\r\n"));
    assert_eq!(
        prepared.workflow_hash(),
        Some(workflow_core::trust::sha256_hex(b"name: kept\r\n").as_str())
    );
}

#[test]
fn a_start_with_no_text_keeps_no_copy() {
    let prepared = prepared(&["a"]);
    assert_eq!(prepared.workflow_text(), None);
    assert_eq!(prepared.workflow_hash(), None);
    let mut store = MemoryStore::default();
    start_into(&prepared, &mut store).expect("start");
    assert!(store.copies.is_empty());
}

#[test]
fn a_start_whose_copy_cannot_be_written_writes_no_state_and_leaves_no_run() {
    let mut prepared = prepared(&["a"]);
    prepared.keep_workflow("name: kept\n");
    let mut store = MemoryStore {
        copy_fails: true,
        ..MemoryStore::default()
    };
    let Err(error) = start_into(&prepared, &mut store) else {
        panic!("the start worked");
    };
    assert!(matches!(error, StartError::Port(_)));
    assert!(store.writes.is_empty(), "no state was written");
    assert!(store.states.is_empty(), "the reserved run was discarded");
}

#[test]
fn a_start_keeps_every_param_value_before_the_first_state_and_the_state_holds_none() {
    let workflow = declaring(
        &[("topic", with_default("the README")), ("token", required())],
        "{run.topic} {run.token}",
    );
    let prepared = prepare(
        workflow,
        Some("Ship it."),
        &given(&[("token", "SECRET-k9")]),
    )
    .unwrap();
    let mut store = MemoryStore::default();
    let started = start_into(&prepared, &mut store).expect("start");
    let (params, had_state) = store.params[&started.run.run_id].clone();
    assert_eq!(
        params,
        given(&[
            ("goal", "Ship it."),
            ("topic", "the README"),
            ("token", "SECRET-k9")
        ])
    );
    assert!(!had_state, "the params are written before the first state");
    let state = store.read_state(&started.run.run_id).unwrap().unwrap();
    assert!(!state.contains("SECRET-k9"), "{state}");
}

#[test]
fn a_start_whose_params_cannot_be_written_writes_no_state_and_leaves_no_run() {
    let mut store = MemoryStore {
        params_fail: true,
        ..MemoryStore::default()
    };
    let Err(error) = start_into(&prepared(&["a"]), &mut store) else {
        panic!("the start worked");
    };
    assert!(matches!(error, StartError::Port(_)));
    assert!(store.writes.is_empty(), "no state was written");
    assert!(store.states.is_empty(), "the reserved run was discarded");
}

#[test]
fn an_abandoned_run_blocks_the_next_pending_stage_or_passes_when_every_stage_passed() {
    use StageStatus::{Blocked, Passed, Pending};
    let (mut store, old) = store_with_abandoned(owner(9, "gone"), &[Passed, Pending]);
    let mut run = store.run(&old);
    end_abandoned(&mut run, T0);
    assert_eq!(statuses(&run), [Passed, Blocked(Reason::SessionFailed)]);

    let (s, old) = store_with_abandoned(owner(9, "gone"), &[Passed, Passed]);
    store = s;
    let mut run = store.run(&old);
    end_abandoned(&mut run, T0);
    assert_eq!((run.status, run.exit_code), (RunStatus::Passed, Some(0)));
}

#[test]
fn a_run_left_running_by_the_caller_itself_is_ended_too() {
    use StageStatus::Running;
    let (mut store, old) = store_with_abandoned(me(), &[Running]);
    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock::default();
    start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap();
    assert_eq!(store.run(&old).status, RunStatus::Halted);
}

#[test]
fn a_run_that_finished_before_the_next_start_is_left_as_passed() {
    // The owner wrote `passed` before it ended, so recover reads the state inside its own lock, sees that the status
    // is not `running`, and leaves it. Nothing is written over.
    use StageStatus::Passed;
    let (mut store, old) = store_with_abandoned(owner(9, "gone"), &[Passed]);
    let mut run = store.run(&old);
    run.pass(T0 - 1000);
    store.write_state(&old, &run.to_text()).unwrap();
    let before = store.writes.len();
    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap();
    assert_eq!(store.run(&old), run);
    assert_eq!(started.recovered, Vec::<Run>::new());
    assert_eq!(started.unrecovered, Vec::new());
    // Only the new run's first state was written after the recover sweep.
    assert_eq!(store.writes.len() - before, 1);
    assert_eq!(
        Run::from_text(&store.writes[before]).unwrap().run_id,
        started.run.run_id,
    );
}

#[test]
fn a_start_sweeps_abandoned_runs_before_writing_its_own_first_state() {
    // The lock holder ends the abandoned run before it writes its own first state, so a reader of the store sees the
    // old run as `halted` before any trace of the new one.
    use StageStatus::Running;
    let (mut store, old) = store_with_abandoned(owner(9, "gone"), &[Running]);
    let before = store.writes.len();
    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap();
    let writes: Vec<Run> = store.writes[before..]
        .iter()
        .map(|text| Run::from_text(text).unwrap())
        .collect();
    assert_eq!(writes.len(), 2);
    assert_eq!(writes[0].run_id, old);
    assert_eq!(writes[0].status, RunStatus::Halted);
    assert_eq!(writes[1].run_id, started.run.run_id);
    assert_eq!(writes[1].status, RunStatus::Running);
}

// --- the state document --------------------------------------------------------------------------------------------

#[test]
fn the_state_document_has_the_contract_fields_and_reads_back() {
    let (run, store, _) = run_through(&["plan", "build"], &[("plan", reply(SUCCESS))]);
    let text = store.states[&run.run_id].clone().unwrap();
    let expected = format!(
        r#"{{
  "checks": {{
    "plan-exists": "deferred"
  }},
  "exit_code": 1,
  "finished_at": "2026-11-05T12:30:01Z",
  "goal": "Ship it.",
  "harness": "fake",
  "order": [
    "plan",
    "build"
  ],
  "owner": {{
    "pid": 100,
    "started": "2026-11-05T12:29:58Z"
  }},
  "reported_outputs": {{
    "plan": [
      "PLAN.md"
    ]
  }},
  "run_id": "{}",
  "stages": {{
    "build": {{
      "reason": "SESSION_FAILED",
      "status": "blocked"
    }},
    "plan": {{
      "status": "passed"
    }}
  }},
  "started_at": "2026-11-05T12:30:00Z",
  "status": "halted",
  "workflow": "t"
}}
"#,
        run.run_id
    );
    assert_eq!(text, expected);
    assert_eq!(Run::from_text(&text), Some(run));
}

#[test]
fn a_state_document_from_before_the_goal_was_recorded_or_with_a_goal_that_is_not_a_string_reads_with_an_empty_goal(
) {
    let (run, _, _) = run_through(&["plan"], &[("plan", reply(SUCCESS))]);
    assert_eq!(run.goal, "Ship it.");
    let old = run.to_text().replace("  \"goal\": \"Ship it.\",\n", "");
    assert!(!old.contains("goal"), "{old}");
    let read = Run::from_text(&old).expect("an old document reads");
    assert_eq!(read.goal, "");
    // A goal that is not a string counts as none, as a damaged record does, so it never keeps its run from being read.
    for odd in ["7", "null", "[]"] {
        let damaged = old.replace("\"harness\"", &format!("\"goal\": {odd},\n  \"harness\""));
        let read = Run::from_text(&damaged).unwrap_or_else(|| panic!("a goal of {odd} reads"));
        assert_eq!(read.goal, "", "{odd}");
    }
}

#[test]
fn a_state_document_with_no_reported_outputs_reads_with_none_for_every_stage() {
    let (run, _, _) = run_through(&["plan", "build"], &[("plan", reply(SUCCESS))]);
    assert_eq!(run.stages[0].reported_outputs, ["PLAN.md"]);
    let old = run.to_text().replace(
        "  \"reported_outputs\": {\n    \"plan\": [\n      \"PLAN.md\"\n    ]\n  },\n",
        "",
    );
    assert!(!old.contains("reported_outputs"), "{old}");
    let read = Run::from_text(&old).expect("an old document reads");
    assert!(read.stages.iter().all(|s| s.reported_outputs.is_empty()));
    assert_eq!(read.stages[0].status, run.stages[0].status);
}

#[test]
fn only_a_blocked_stage_keeps_a_detail_and_a_document_from_before_reads_with_none() {
    let (mut run, _, _) = run_through(&["plan", "build"], &[("plan", reply(SUCCESS))]);
    let before = run.to_text();
    run.stages[0].detail = Some("a passed stage keeps none".to_string());
    run.stages[1].detail = Some("PLAN.md: not there".to_string());
    let text = run.to_text();
    assert_eq!(
        text.replace("      \"detail\": \"PLAN.md: not there\",\n", ""),
        before
    );
    let read = Run::from_text(&text).expect("a document reads");
    assert_eq!(read.stages[0].detail, None);
    assert_eq!(read.stages[1].detail.as_deref(), Some("PLAN.md: not there"));
    // A document from before the detail was kept.
    let old = Run::from_text(&before).expect("an old document reads");
    assert!(old.stages.iter().all(|s| s.detail.is_none()));
    // A detail on a stage that is not blocked, or one that is not a string, counts as none.
    let on_passed = before.replace(
        "\"status\": \"passed\"",
        "\"detail\": \"x\",\n      \"status\": \"passed\"",
    );
    assert_ne!(on_passed, before);
    assert_eq!(
        Run::from_text(&on_passed).expect("reads").stages[0].detail,
        None
    );
    let not_text = text.replace("\"PLAN.md: not there\"", "7");
    assert_eq!(
        Run::from_text(&not_text).expect("reads").stages[1].detail,
        None
    );
}

#[test]
fn a_detail_edited_into_a_document_is_cleaned_and_cut_when_it_is_read() {
    let (mut run, _, _) = run_through(&["plan", "build"], &[("plan", reply(SUCCESS))]);
    run.stages[1].detail = Some("placeholder".to_string());
    let text = run.to_text();
    let secret = "ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z";
    let edited = text.replace("placeholder", &format!("token={secret}"));
    let read = Run::from_text(&edited).expect("reads");
    assert_eq!(read.stages[1].detail.as_deref(), Some("token=(not shown)"));
    let long = text.replace("placeholder", &"é".repeat(3000));
    let read = Run::from_text(&long).expect("reads");
    assert_eq!(
        read.stages[1].detail.as_deref(),
        Some("é".repeat(2048).as_str())
    );
}

#[test]
fn a_state_document_that_breaks_the_rules_does_not_read() {
    let (run, _, _) = run_through(&["plan"], &[("plan", reply(SUCCESS))]);
    let good = run.to_text();
    for (from, to) in [
        ("\"status\": \"passed\",", "\"status\": \"done\","),
        (
            "\"status\": \"passed\"\n    }",
            "\"status\": \"blocked\"\n    }",
        ),
        ("\"exit_code\": 0", "\"exit_code\": 300"),
        ("\"deferred\"", "\"later\""),
        ("2026-11-05T12:30:00Z", "2026-11-05 12:30:00"),
        ("\"pid\": 100", "\"pid\": \"100\""),
    ] {
        let bad = good.replacen(from, to, 1);
        assert_ne!(bad, good, "{from}");
        assert_eq!(Run::from_text(&bad), None, "{from} -> {to}");
    }
    assert_eq!(Run::from_text(&good.replace(&run.run_id, "run-1")), None);
}

#[test]
fn the_lock_record_reads_back_from_its_text() {
    let lock = record(owner(4_000_000_000, "123"), "20261105-1230-abc12");
    assert_eq!(
        lock.to_text(),
        "{\"pid\":4000000000,\"run_id\":\"20261105-1230-abc12\",\"started\":\"123\"}"
    );
    assert_eq!(LockRecord::from_text(&lock.to_text()), Some(lock));
    assert_eq!(
        LockRecord::from_text("{\"pid\":1,\"run_id\":\"\\u001b[2Jx\",\"started\":\"1\"}"),
        None
    );
    assert_eq!(
        LockRecord::from_text("{\"pid\":5000000000,\"run_id\":\"x\",\"started\":\"1\"}"),
        None
    );
    assert_eq!(LockRecord::from_text(""), None);
}

#[test]
fn times_and_run_ids_follow_the_contract() {
    assert_eq!(format_timestamp(T0 + 999), "2026-11-05T12:30:00Z");
    assert_eq!(parse_timestamp("2026-11-05T12:30:00Z"), Some(T0));
    assert_eq!(format_timestamp(0), "1970-01-01T00:00:00Z");
    assert_eq!(
        parse_timestamp("2024-02-29T23:59:59Z")
            .map(format_timestamp)
            .as_deref(),
        Some("2024-02-29T23:59:59Z")
    );
    for bad in [
        "2023-02-29T00:00:00Z",
        "2026-13-01T00:00:00Z",
        "2026-11-05T24:00:00Z",
        "2026-11-05T12:30:00",
        "1969-12-31T23:59:59Z",
    ] {
        assert_eq!(parse_timestamp(bad), None, "{bad}");
    }
    assert_eq!(run_id_prefix(T0), "20261105-1230");
    assert!(is_run_id("20261105-1230-a1b2c"));
    for bad in [
        "20261105-1230-A1B2C",
        "20261105-1230-a1b2",
        "2026110-51230-a1b2c",
        "20261105_1230-a1b2c",
        "x",
    ] {
        assert!(!is_run_id(bad), "{bad}");
    }
}

// --- the record of a session's process group (D24) ------------------------------------------------------------------

fn group(pgid: u32) -> ProcessGroup {
    ProcessGroup {
        pgid,
        started: "t1".to_string(),
        deadline_ms: None,
        marker: None,
    }
}

/// A recorded marker, 32 lower-case hex digits.
const MARKER: &str = "0123456789abcdef0123456789abcdef";

fn group_with_marker(pgid: u32, marker: &str) -> ProcessGroup {
    ProcessGroup {
        marker: Some(marker.to_string()),
        ..group(pgid)
    }
}

/// A launcher that answers for recorded groups and remembers which ones it was asked to end.
struct ScriptedGroups {
    state: GroupState,
    /// What `group_state` answers from the second question on, when it is set.
    state_after: Option<GroupState>,
    asked: usize,
    end: Result<(), String>,
    ended: Vec<u32>,
    members: MemberEnd,
    /// The markers it was asked to end the members of.
    members_asked: Vec<String>,
    /// The recorded group number that it was asked about, each time.
    pgids_asked: Vec<u32>,
}

impl ScriptedGroups {
    fn new(state: GroupState) -> ScriptedGroups {
        ScriptedGroups {
            state,
            state_after: None,
            asked: 0,
            end: Ok(()),
            ended: Vec::new(),
            members: MemberEnd::NotCovered("not covered".to_string()),
            members_asked: Vec::new(),
            pgids_asked: Vec::new(),
        }
    }
}

impl ProcessLauncher for ScriptedGroups {
    fn launch(
        &mut self,
        _: &Launch,
        _: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        unreachable!("the sweep starts nothing")
    }
    fn group_state(&mut self, _: &ProcessGroup) -> GroupState {
        self.asked += 1;
        match (&self.state_after, self.asked) {
            (Some(after), 2..) => after.clone(),
            _ => self.state.clone(),
        }
    }
    fn end_group(&mut self, group: &ProcessGroup) -> Result<(), String> {
        self.ended.push(group.pgid);
        self.end.clone()
    }
    fn end_members(&mut self, marker: &str, pgid: u32) -> MemberEnd {
        self.pgids_asked.push(pgid);
        self.members_asked.push(marker.to_string());
        self.members.clone()
    }
}

/// A harness that reports a process group, as a real one does, and looks at the state document while its session runs.
struct RecordingHarness<'a> {
    store: &'a RefCell<MemoryStore>,
    run_id: String,
    seen_while_running: Vec<Option<ProcessGroup>>,
}

impl Harness for RecordingHarness<'_> {
    fn run_session(&mut self, _: &Session) -> SessionOutcome {
        unreachable!("the runner starts sessions through run_session_recorded")
    }
    fn run_session_recorded(
        &mut self,
        _: &Session,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> SessionOutcome {
        started(&group(4242)).unwrap();
        let text = self.store.borrow().states[&self.run_id].clone().unwrap();
        self.seen_while_running
            .push(Run::from_text(&text).unwrap().session_group);
        SessionOutcome {
            end: SessionEnd::Exited(0),
            final_message: SUCCESS.to_string(),
            errors_tail: String::new(),
            notes: Vec::new(),
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: Vec::new(),
        }
    }
}

#[test]
fn the_group_is_saved_while_the_session_runs_and_gone_from_the_next_write() {
    // `execute` writes through `&mut dyn RunStore`, so the store sits behind a RefCell that the harness can also read.
    struct Shared<'a>(&'a RefCell<MemoryStore>);
    impl RunStore for Shared<'_> {
        fn reserve(&mut self, prefix: &str) -> Result<String, PortError> {
            self.0.borrow_mut().reserve(prefix)
        }
        fn discard(&mut self, run_id: &str) -> Result<(), PortError> {
            self.0.borrow_mut().discard(run_id)
        }
        fn write_state(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
            self.0.borrow_mut().write_state(run_id, text)
        }
        fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError> {
            self.0.borrow().read_state(run_id)
        }
        fn list(&self) -> Result<Vec<String>, PortError> {
            self.0.borrow().list()
        }
    }
    let clock = FakeClock(Cell::new(T0));
    let store = RefCell::new(MemoryStore::default());
    let mut lock = MemoryLock::default();
    let prepared = prepared(&["plan"]);
    let mut shared = Shared(&store);
    let mut run = start(
        &prepared,
        "fake",
        me(),
        &mut shared,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap()
    .run;
    let mut harness = RecordingHarness {
        store: &store,
        run_id: run.run_id.clone(),
        seen_while_running: Vec::new(),
    };
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &clock,
        &mut shared,
        &mut Project::files_only(&mut NoFiles),
        &mut |_, _| {},
    )
    .unwrap();
    assert_eq!(harness.seen_while_running, [Some(group(4242))]);
    assert_eq!(run.session_group, None);
    assert_eq!(store.borrow().run(&run.run_id).session_group, None);
    assert_eq!(store.borrow().run(&run.run_id).status, RunStatus::Passed);
}

/// A store that refuses every state document that holds a session group, as a full disk would refuse the write.
struct RefusesGroup(MemoryStore);

impl RunStore for RefusesGroup {
    fn reserve(&mut self, prefix: &str) -> Result<String, PortError> {
        self.0.reserve(prefix)
    }
    fn discard(&mut self, run_id: &str) -> Result<(), PortError> {
        self.0.discard(run_id)
    }
    fn write_state(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        if text.contains("\"session_group\"") {
            return Err(PortError("disk full".to_string()));
        }
        self.0.write_state(run_id, text)
    }
    fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError> {
        self.0.read_state(run_id)
    }
    fn list(&self) -> Result<Vec<String>, PortError> {
        self.0.list()
    }
}

/// A harness that obeys the contract of `run_session_recorded`: a group that cannot be recorded stops the session.
#[derive(Default)]
struct StopsWhenUnrecorded {
    refusal: Option<String>,
    session_ran: bool,
}

impl Harness for StopsWhenUnrecorded {
    fn run_session(&mut self, _: &Session) -> SessionOutcome {
        unreachable!("the runner starts sessions through run_session_recorded")
    }
    fn run_session_recorded(
        &mut self,
        _: &Session,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> SessionOutcome {
        if let Err(why) = started(&group(4242)) {
            self.refusal = Some(why);
            return SessionOutcome {
                end: SessionEnd::NotStarted,
                final_message: String::new(),
                errors_tail: String::new(),
                notes: Vec::new(),
                stream: Vec::new(),
                final_cut: false,
                errors_cut: false,
                turn_outputs: Vec::new(),
            };
        }
        self.session_ran = true;
        SessionOutcome {
            end: SessionEnd::Exited(0),
            final_message: SUCCESS.to_string(),
            errors_tail: String::new(),
            notes: Vec::new(),
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: Vec::new(),
        }
    }
}

#[test]
fn a_group_that_cannot_be_recorded_is_reported_to_the_harness_and_the_stage_is_blocked() {
    let clock = FakeClock(Cell::new(T0));
    let mut store = RefusesGroup(MemoryStore::default());
    let mut lock = MemoryLock::default();
    let prepared = prepared(&["plan", "build"]);
    let mut run = start(
        &prepared,
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap()
    .run;
    let mut harness = StopsWhenUnrecorded::default();
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &clock,
        &mut store,
        &mut Project::files_only(&mut NoFiles),
        &mut |_, _| {},
    )
    .unwrap();
    assert_eq!(harness.refusal.as_deref(), Some("disk full"));
    assert!(!harness.session_ran);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(
        run.stages[0].status,
        StageStatus::Blocked(Reason::SessionFailed)
    );
    assert_eq!(run.stages[1].status, StageStatus::Pending);
    // The group is not in the saved state, so the document is the one a later run reads as an ordinary halted run.
    assert_eq!(run.session_group, None);
    assert_eq!(store.0.run(&run.run_id).session_group, None);
}

#[test]
fn a_state_document_without_the_record_reads_as_no_group() {
    use StageStatus::Running;
    let (store, old) = store_with_abandoned(owner(9, "gone"), &[Running]);
    let text = store.states[&old].clone().unwrap();
    assert!(!text.contains("session_group"));
    assert_eq!(Run::from_text(&text).unwrap().session_group, None);
    let mut run = Run::from_text(&text).unwrap();
    run.session_group = Some(group(77));
    let again = Run::from_text(&run.to_text()).unwrap();
    assert_eq!(again.session_group, Some(group(77)));
    // A record that cannot be read does not keep the run from being read.
    let damaged = run.to_text().replace("\"pgid\": 77", "\"pgid\": \"x\"");
    assert_eq!(Run::from_text(&damaged).unwrap().session_group, None);
}

#[test]
fn the_deadline_of_a_recorded_group_reads_back_to_the_second_and_an_older_record_has_none() {
    use StageStatus::Running;
    let (store, old) = store_with_abandoned(owner(9, "gone"), &[Running]);
    let mut run = Run::from_text(&store.states[&old].clone().unwrap()).unwrap();
    // A record from before the deadline was kept still reads, with no deadline.
    run.session_group = Some(group(77));
    let text = run.to_text();
    assert!(!text.contains("deadline"));
    assert_eq!(
        Run::from_text(&text).unwrap().session_group,
        Some(group(77))
    );
    // A deadline is written as a timestamp, to the whole second.
    let mut with = group(77);
    with.deadline_ms = Some(T0 + 1500);
    run.session_group = Some(with.clone());
    let text = run.to_text();
    assert!(text.contains("\"deadline\": \""), "{text}");
    let read = Run::from_text(&text).unwrap().session_group.unwrap();
    assert_eq!(read.deadline_ms, Some(T0 + 1500 - (T0 + 1500) % 1000));
    assert_eq!((read.pgid, read.started), (with.pgid, with.started));
    // A deadline that cannot be read is no deadline. The group is still on record, so it is still swept.
    let damaged = text.replace("\"deadline\": \"20", "\"deadline\": \"xx");
    let read = Run::from_text(&damaged).unwrap().session_group.unwrap();
    assert_eq!((read.pgid, read.deadline_ms), (77, None));
}

/// The abandoned run of `store_with_abandoned`, with `group(99)` recorded, and a new run started over it with
/// `launcher`.
fn start_over_recorded_group(
    launcher: &mut ScriptedGroups,
) -> (MemoryStore, String, Vec<SweptGroup>) {
    start_over_group(launcher, group(99))
}

/// Like [`start_over_recorded_group`], with `recorded` as the group.
fn start_over_group(
    launcher: &mut ScriptedGroups,
    recorded: ProcessGroup,
) -> (MemoryStore, String, Vec<SweptGroup>) {
    let (mut store, old) = store_with_abandoned(owner(9, "gone"), &[StageStatus::Running]);
    let mut run = store.run(&old);
    run.session_group = Some(recorded);
    store.write_state(&old, &run.to_text()).unwrap();
    let clock = FakeClock(Cell::new(T0));
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared(&["a"]),
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        launcher,
    )
    .unwrap();
    (store, old, started.swept)
}

#[test]
fn a_recorded_group_that_matches_is_ended_before_its_run_reads_halted() {
    let mut launcher = ScriptedGroups::new(GroupState::Matches);
    let (store, old, swept) = start_over_recorded_group(&mut launcher);
    assert_eq!(launcher.ended, [99]);
    assert_eq!(
        swept,
        [SweptGroup {
            run_id: old.clone(),
            group: group(99),
            result: SweepResult::Ended,
            members: None
        }]
    );
    let ended = store.run(&old);
    assert_eq!(ended.status, RunStatus::Halted);
    assert_eq!(ended.session_group, None);
}

#[test]
fn a_group_with_another_start_time_is_left_alone_and_its_run_still_ends() {
    let mut launcher = ScriptedGroups::new(GroupState::Differs);
    let (store, old, swept) = start_over_recorded_group(&mut launcher);
    assert!(launcher.ended.is_empty());
    assert_eq!(swept[0].result, SweepResult::Differs);
    assert_eq!(store.run(&old).status, RunStatus::Halted);
}

#[test]
fn a_group_with_no_process_left_is_reported_as_gone() {
    let mut launcher = ScriptedGroups::new(GroupState::Gone);
    let (_, _, swept) = start_over_recorded_group(&mut launcher);
    assert!(launcher.ended.is_empty());
    assert_eq!(swept[0].result, SweepResult::Gone);
}

#[test]
fn a_group_that_cannot_be_checked_or_ended_is_reported_and_its_run_still_ends() {
    let mut launcher = ScriptedGroups::new(GroupState::Unknown("no leader".to_string()));
    let (store, old, swept) = start_over_recorded_group(&mut launcher);
    assert_eq!(
        swept[0].result,
        SweepResult::Failed("no leader".to_string())
    );
    assert_eq!(store.run(&old).status, RunStatus::Halted);

    let mut launcher = ScriptedGroups::new(GroupState::Matches);
    launcher.end = Err("still running".to_string());
    let (_, _, swept) = start_over_recorded_group(&mut launcher);
    assert_eq!(
        swept[0].result,
        SweepResult::Failed("still running".to_string())
    );
}

// --- evidence ------------------------------------------------------------------------------------------------------

#[test]
fn a_blocked_stage_is_never_written_passed_first() {
    let clock = FakeClock(Cell::new(T0));
    let mut store = MemoryStore::default();
    let mut lock = MemoryLock::default();
    let mut workflow = workflow(&["a", "b"]);
    workflow.stages[0].outputs = vec![("note".to_string(), "X.md".to_string())];
    let prepared = prepare(workflow, Some("Ship it."), &BTreeMap::new()).unwrap();
    let started = start(
        &prepared,
        "fake",
        me(),
        &mut store,
        &mut lock,
        &clock,
        &mut NoGroups,
    )
    .unwrap();
    let mut run = started.run;
    let mut harness = FakeHarness {
        clock: &clock,
        replies: BTreeMap::from([("a".to_string(), reply(SUCCESS))]),
        sessions: Vec::new(),
    };
    let mut details = Vec::new();
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &clock,
        &mut store,
        &mut Project::files_only(&mut NoFiles),
        &mut |stage, detail| details.push((stage.name.clone(), detail.map(str::to_string))),
    )
    .unwrap();
    // Every state that was written, in order: the stage is never `passed` in one of them.
    for text in &store.writes {
        let written = Run::from_text(text).unwrap();
        assert_ne!(written.stages[0].status, StageStatus::Passed, "{text}");
    }
    assert_eq!(
        statuses(&run),
        [
            StageStatus::Blocked(Reason::OutputMissing),
            StageStatus::Pending
        ]
    );
    assert_eq!(
        details,
        [("a".to_string(), Some("X.md: not there".to_string()))]
    );
    // The stage keeps the line from the write that blocks it, and no earlier write has it.
    let (last, earlier) = store.writes.split_last().unwrap();
    let kept = Run::from_text(last).unwrap();
    assert_eq!(kept.stages[0].detail.as_deref(), Some("X.md: not there"));
    assert!(!earlier.iter().any(|text| text.contains("not there")));
    assert_eq!(run.status, RunStatus::Halted);
}

#[test]
fn the_new_reasons_round_trip_through_the_state_document() {
    for reason in [
        Reason::OutputMissing,
        Reason::OutputUnchanged,
        Reason::CheckFailed,
    ] {
        let mut store = MemoryStore::default();
        let mut run = prepared_run(&mut store);
        run.halt(0, reason, T0);
        let read = Run::from_text(&run.to_text()).expect("a state that reads back");
        assert_eq!(read.stages[0].status, StageStatus::Blocked(reason));
        assert!(run.to_text().contains(reason.as_str()));
    }
}

fn prepared_run(store: &mut MemoryStore) -> Run {
    let clock = FakeClock(Cell::new(T0));
    start(
        &prepared(&["a"]),
        "fake",
        me(),
        store,
        &mut MemoryLock::default(),
        &clock,
        &mut NoGroups,
    )
    .unwrap()
    .run
}

#[test]
fn a_reference_to_an_output_renders_as_the_declared_path() {
    let mut workflow = declaring(&[], "Read {a.note} then {b.note}.");
    workflow.stages[0].outputs = vec![("note".to_string(), "docs/NOTE.md".to_string())];
    let mut second = stage("b", "k-developer");
    second.outputs = vec![("note".to_string(), "OTHER.md".to_string())];
    second.prompt = Some("Read {a.note} then {b.note}.".to_string());
    second.template = Some(parse("Read {a.note} then {b.note}."));
    workflow.stages.push(second);
    let prepared = prepare(workflow, None, &BTreeMap::new()).unwrap();
    // The loader refuses a reference to a stage that runs later, so rendering does not look at the order.
    assert_eq!(
        authored_of(&prepared, 0),
        "Read docs/NOTE.md then OTHER.md."
    );
    assert_eq!(
        authored_of(&prepared, 1),
        "Read docs/NOTE.md then OTHER.md."
    );
}

fn authored_of(prepared: &Prepared, index: usize) -> String {
    // After the line about paths, and the line about files a stage must write when it has one, comes a blank line.
    let marker = "All file paths are relative to the project root.\n";
    let prompt = &prepared.prompts[index];
    let after = prompt.find(marker).unwrap() + marker.len();
    let from = if prompt[after..].starts_with('\n') {
        after + 1
    } else {
        after + prompt[after..].find("\n\n").unwrap() + 2
    };
    let ending = format!("\n\n{RESULT_ENDING}");
    prompt[from..].strip_suffix(&ending).unwrap().to_string()
}

// --- the members of a group, found by the marker the launch recorded ------------------------------------------------

fn ended_members(pids: &[u32]) -> MemberEnd {
    MemberEnd::Ended {
        ended: pids
            .iter()
            .map(|pid| EndedMember {
                pid: *pid,
                name: "sleep".to_string(),
            })
            .collect(),
        left: Vec::new(),
        unreadable: 0,
    }
}

#[test]
fn a_sweep_with_a_marker_follows_the_rules_in_order() {
    let recorded = group_with_marker(99, MARKER);
    let leaderless = || GroupState::Unknown("its leader has ended".to_string());

    // Rule 4, in every state of the group: the member step runs and its answer is kept beside the group's.
    for (state, expected) in [
        (GroupState::Gone, SweepResult::Gone),
        (GroupState::Differs, SweepResult::Differs),
        (GroupState::Matches, SweepResult::Ended),
    ] {
        let mut launcher = ScriptedGroups::new(state);
        launcher.members = ended_members(&[7]);
        let swept = sweep_abandoned(&recorded, &mut launcher);
        assert_eq!(
            swept,
            AbandonedSweep {
                group: expected,
                members: Some(ended_members(&[7]))
            }
        );
        assert_eq!(launcher.members_asked, [MARKER]);
        // The member step is told which group the members belong to, so it can leave the others alone.
        assert_eq!(launcher.pgids_asked, [recorded.pgid]);
    }

    // Rule 1: a group that matched and could not be ended is not followed by the member step.
    let mut launcher = ScriptedGroups::new(GroupState::Matches);
    launcher.end = Err("still running".to_string());
    launcher.members = ended_members(&[7]);
    let swept = sweep_abandoned(&recorded, &mut launcher);
    assert_eq!(
        swept,
        AbandonedSweep {
            group: SweepResult::Failed("still running".to_string()),
            members: None
        }
    );
    assert!(launcher.members_asked.is_empty());

    // Rule 3: a leaderless group whose members were ended is asked about again, and is gone now.
    let mut launcher = ScriptedGroups::new(leaderless());
    launcher.state_after = Some(GroupState::Gone);
    launcher.members = ended_members(&[7, 8]);
    let swept = sweep_abandoned(&recorded, &mut launcher);
    assert_eq!(swept.group, SweepResult::Gone);
    assert_eq!(swept.members, Some(ended_members(&[7, 8])));

    // Rule 3: the group still has a process that does not carry the marker, so the warning stays true.
    let mut launcher = ScriptedGroups::new(leaderless());
    launcher.state_after = Some(leaderless());
    launcher.members = ended_members(&[7]);
    let swept = sweep_abandoned(&recorded, &mut launcher);
    assert_eq!(
        swept.group,
        SweepResult::Failed("its leader has ended".to_string())
    );

    // Rule 3: nothing carried the marker, so the group is not asked about again and the warning stays.
    let mut launcher = ScriptedGroups::new(leaderless());
    launcher.state_after = Some(GroupState::Gone);
    launcher.members = ended_members(&[]);
    let swept = sweep_abandoned(&recorded, &mut launcher);
    assert_eq!(
        swept.group,
        SweepResult::Failed("its leader has ended".to_string())
    );
    assert_eq!(launcher.asked, 1);

    // A member step that is not covered, or failed, leaves the group result as it was.
    for members in [
        MemberEnd::NotCovered("no /proc".to_string()),
        MemberEnd::Failed("2 still running".to_string()),
    ] {
        let mut launcher = ScriptedGroups::new(leaderless());
        launcher.members = members.clone();
        let swept = sweep_abandoned(&recorded, &mut launcher);
        assert_eq!(
            swept.group,
            SweepResult::Failed("its leader has ended".to_string())
        );
        assert_eq!(swept.members, Some(members));
    }
}

#[test]
fn a_record_without_a_marker_is_swept_as_before() {
    for state in [
        GroupState::Gone,
        GroupState::Differs,
        GroupState::Matches,
        GroupState::Unknown("x".to_string()),
    ] {
        let mut launcher = ScriptedGroups::new(state.clone());
        let swept = sweep_abandoned(&group(99), &mut launcher);
        assert_eq!(swept.members, None, "{state:?}");
        assert_eq!(swept.group, sweep_session(&group(99), &mut launcher));
        assert!(launcher.members_asked.is_empty(), "{state:?}");
    }
}

#[test]
fn the_live_sweep_never_looks_for_members() {
    let recorded = group_with_marker(99, MARKER);
    for state in [
        GroupState::Gone,
        GroupState::Differs,
        GroupState::Matches,
        GroupState::Unknown("x".to_string()),
    ] {
        let mut launcher = ScriptedGroups::new(state.clone());
        launcher.members = ended_members(&[7]);
        sweep_session(&recorded, &mut launcher);
        assert!(launcher.members_asked.is_empty(), "{state:?}");
    }
}

#[test]
fn a_bad_marker_does_not_change_the_group_step() {
    for bad in ["", "ABCDEF0123456789abcdef0123456789", "xyz", &MARKER[1..]] {
        let mut launcher = ScriptedGroups::new(GroupState::Matches);
        launcher.members = ended_members(&[7]);
        let swept = sweep_abandoned(&group_with_marker(99, bad), &mut launcher);
        assert_eq!(launcher.ended, [99], "{bad:?}");
        assert_eq!(swept.group, SweepResult::Ended, "{bad:?}");
        assert_eq!(
            swept.members,
            Some(MemberEnd::Failed(
                "the recorded marker is not valid".to_string()
            )),
            "{bad:?}"
        );
        assert!(launcher.members_asked.is_empty(), "{bad:?}");
    }
}

#[test]
fn recover_reports_members_and_drops_the_record_when_they_survive() {
    let mut launcher = ScriptedGroups::new(GroupState::Unknown("its leader has ended".to_string()));
    launcher.members =
        MemberEnd::Failed("1 process still running after the kill signal".to_string());
    let (store, old, swept) = start_over_group(&mut launcher, group_with_marker(99, MARKER));
    assert_eq!(
        swept[0].members,
        Some(MemberEnd::Failed(
            "1 process still running after the kill signal".to_string()
        ))
    );
    // The record is dropped with the run, so the next run does not sweep it again.
    let ended = store.run(&old);
    assert_eq!(ended.status, RunStatus::Halted);
    assert_eq!(ended.session_group, None);

    let mut launcher = ScriptedGroups::new(GroupState::Unknown("its leader has ended".to_string()));
    launcher.members = ended_members(&[7]);
    launcher.state_after = Some(GroupState::Gone);
    let (_, _, swept) = start_over_group(&mut launcher, group_with_marker(99, MARKER));
    assert_eq!(swept[0].result, SweepResult::Gone);
    assert_eq!(swept[0].members, Some(ended_members(&[7])));
}
