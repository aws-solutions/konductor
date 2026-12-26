// SPDX-License-Identifier: Apache-2.0
//! The checks of a stage: `done_when` ids run in order after the outputs, with a fake launcher that answers from a
//! script, so no program starts. The adapters' tests start real programs.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;

use workflow_core::checks::{echo, CheckPorts, Project};
use workflow_core::limits::{ECHO_LINES, ECHO_WIDTH};
use workflow_core::model::{Check, CheckKind, Intent, Param, Stage, Workflow};
use workflow_core::ports::{
    Clock, GroupState, Harness, Launch, LaunchEnd, Launched, LockRecord, Owner, PortError, Probe,
    ProcessGroup, ProcessLauncher, ProjectFiles, RunLock, RunStore, Session, SessionEnd,
    SessionOutcome,
};
use workflow_core::run::{CheckState, Run, RunStatus, StageStatus};
use workflow_core::runner::{execute, prepare, start};
use workflow_core::Reason;

const T0: u64 = 1_793_881_800_000;
const DONE: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";

struct FakeClock(Cell<u64>);

impl Clock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.0.get()
    }

    fn pause(&self, ms: u64) {
        self.0.set(self.0.get() + ms);
    }
}

/// A session that always succeeds at once.
struct Succeeds;

impl Harness for Succeeds {
    fn run_session(&mut self, _: &Session) -> SessionOutcome {
        SessionOutcome {
            end: SessionEnd::Exited(0),
            final_message: DONE.to_string(),
            errors_tail: String::new(),
            notes: Vec::new(),
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: Vec::new(),
        }
    }
}

#[derive(Default)]
struct MemoryStore {
    states: BTreeMap<String, String>,
    writes: Vec<String>,
}

impl RunStore for MemoryStore {
    fn reserve(&mut self, prefix: &str) -> Result<String, PortError> {
        Ok(format!("{prefix}-run01"))
    }
    fn discard(&mut self, _: &str) -> Result<(), PortError> {
        Ok(())
    }
    fn write_state(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        self.states.insert(run_id.to_string(), text.to_string());
        self.writes.push(text.to_string());
        Ok(())
    }
    fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError> {
        Ok(self.states.get(run_id).cloned())
    }
    fn list(&self) -> Result<Vec<String>, PortError> {
        Ok(self.states.keys().cloned().collect())
    }
}

#[derive(Default)]
struct FreeLock;

impl RunLock for FreeLock {
    fn try_claim(&mut self, _: &LockRecord) -> Result<workflow_core::ports::Claim, PortError> {
        Ok(workflow_core::ports::Claim::Acquired)
    }
    fn release(&mut self) {}
}

/// What a check's program does when it is started: how it ends, what it printed, and how long it takes on the clock.
#[derive(Clone)]
struct Step {
    end: LaunchEnd,
    output: String,
    errors: String,
    takes_ms: u64,
}

fn exits(code: i32) -> Step {
    Step {
        end: LaunchEnd::Exited(code),
        output: String::new(),
        errors: String::new(),
        takes_ms: 10,
    }
}

/// One start of a program, as the launcher saw it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Started {
    program: String,
    args: Vec<String>,
    cwd: String,
    limit_ms: u64,
}

/// A launcher that answers each start from `steps`, in order, moves the clock by what the step takes and reports a
/// process group when it is asked to.
struct Scripted<'a> {
    clock: &'a FakeClock,
    steps: RefCell<Vec<Step>>,
    seen: Vec<Started>,
}

impl ProcessLauncher for Scripted<'_> {
    fn launch(
        &mut self,
        launch: &Launch,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        self.seen.push(Started {
            program: launch.program.to_string(),
            args: launch.args.to_vec(),
            cwd: launch.cwd.to_string(),
            limit_ms: launch.time_limit_ms,
        });
        let step = self.steps.borrow_mut().remove(0);
        let _ = started(&ProcessGroup {
            pgid: 4242,
            started: "boot-1".to_string(),
            deadline_ms: None,
            marker: None,
        });
        self.clock.0.set(self.clock.0.get() + step.takes_ms);
        Launched {
            end: step.end,
            output: step.output,
            head: String::new(),
            errors: step.errors,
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

/// The files of a project, by path.
#[derive(Default)]
struct Files(BTreeMap<String, Probe>);

impl ProjectFiles for Files {
    fn probe(&mut self, path: &str, _: u64) -> Probe {
        self.0.get(path).cloned().unwrap_or(Probe::Absent)
    }
}

fn file_probe() -> Probe {
    Probe::File {
        size: 1,
        modified_ns: Some(1),
        hash: None,
    }
}

fn run_check_kind(id: &str, argv: &[&str]) -> Check {
    Check {
        id: id.to_string(),
        kind: CheckKind::Run(argv.iter().map(|w| w.to_string()).collect()),
    }
}

fn file_check(id: &str, path: &str) -> Check {
    Check {
        id: id.to_string(),
        kind: CheckKind::File(path.to_string()),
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

fn workflow(accept: Vec<Check>, stages: Vec<Stage>) -> Workflow {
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
            accept,
        },
        params,
        stages,
    }
}

/// How a test sets up the world of a check.
struct World {
    steps: Vec<Step>,
    files: Files,
    /// Programs that `find_program` knows, by bare name.
    programs: Vec<(&'static str, &'static str)>,
    /// `Err` is a guard that refuses.
    guard: Result<(), String>,
    limit_ms: u64,
    total_ms: u64,
}

impl Default for World {
    fn default() -> World {
        World {
            steps: Vec::new(),
            files: Files::default(),
            programs: vec![("make", "/usr/bin/make"), ("test", "/usr/bin/test")],
            guard: Ok(()),
            limit_ms: 600_000,
            total_ms: 3_600_000,
        }
    }
}

/// What a run of the workflow left behind.
struct Outcome {
    run: Run,
    store: MemoryStore,
    seen: Vec<Started>,
    reported: Vec<(String, Option<String>)>,
}

fn run_workflow(workflow: Workflow, world: World) -> Outcome {
    let clock = FakeClock(Cell::new(T0));
    let prepared = prepare(workflow, Some("Ship it."), &BTreeMap::new()).expect("prepared");
    let mut store = MemoryStore::default();
    let owner = Owner {
        pid: 100,
        started: "2026-11-05T12:29:58Z".to_string(),
    };
    let mut start_launcher = Scripted {
        clock: &clock,
        steps: RefCell::new(Vec::new()),
        seen: Vec::new(),
    };
    let started = start(
        &prepared,
        "fake",
        owner,
        &mut store,
        &mut FreeLock,
        &clock,
        &mut start_launcher,
    )
    .expect("start");
    let mut run = started.run;
    let mut launcher = Scripted {
        clock: &clock,
        steps: RefCell::new(world.steps.clone()),
        seen: Vec::new(),
    };
    let programs = world.programs.clone();
    let find = move |name: &str| {
        programs
            .iter()
            .find(|(bare, _)| *bare == name)
            .map(|(_, path)| path.to_string())
    };
    let guard = world.guard.clone();
    let unchanged = move || guard.clone();
    let mut files = world.files;
    let mut project = Project {
        files: &mut files,
        checks: Some(CheckPorts {
            launcher: &mut launcher,
            find_program: &find,
            unchanged: &unchanged,
            clock: Box::new(&clock),
            root: "/work/project",
            limit_ms: world.limit_ms,
            total_ms: world.total_ms,
        }),
    };
    let mut reported = Vec::new();
    execute(
        &mut run,
        &prepared,
        &mut Succeeds,
        &clock,
        &mut store,
        &mut project,
        &mut |stage, detail| reported.push((stage.name.clone(), detail.map(str::to_string))),
    )
    .expect("executed");
    drop(project);
    Outcome {
        run,
        store,
        seen: launcher.seen,
        reported,
    }
}

fn blocked_with(outcome: &Outcome, stage: usize) -> Option<Reason> {
    match outcome.run.stages[stage].status {
        StageStatus::Blocked(reason) => Some(reason),
        _ => None,
    }
}

#[test]
fn checks_that_pass_are_verified_in_the_order_of_done_when_and_the_stage_passes() {
    let accept = vec![
        run_check_kind("first", &["make", "one"]),
        run_check_kind("second", &["make", "two"]),
    ];
    // `done_when` lists them the other way round, and that order is the one that runs.
    let outcome = run_workflow(
        workflow(accept, vec![stage("build", &["second", "first"])]),
        World {
            steps: vec![exits(0), exits(0)],
            ..World::default()
        },
    );
    assert_eq!(outcome.run.status, RunStatus::Passed);
    assert_eq!(outcome.run.checks["first"], CheckState::Verified);
    assert_eq!(outcome.run.checks["second"], CheckState::Verified);
    let args: Vec<&str> = outcome.seen.iter().map(|s| s.args[0].as_str()).collect();
    assert_eq!(args, ["two", "one"]);
}

#[test]
fn a_check_that_a_stage_does_not_name_stays_deferred() {
    let accept = vec![
        run_check_kind("named", &["make"]),
        run_check_kind("other", &["make", "other"]),
    ];
    let outcome = run_workflow(
        workflow(accept, vec![stage("build", &["named"])]),
        World {
            steps: vec![exits(0)],
            ..World::default()
        },
    );
    assert_eq!(outcome.run.checks["named"], CheckState::Verified);
    assert_eq!(outcome.run.checks["other"], CheckState::Deferred);
    assert_eq!(outcome.seen.len(), 1);
}

#[test]
fn a_check_listed_twice_runs_once() {
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("a", &["make"])],
            vec![stage("build", &["a", "a"])],
        ),
        World {
            steps: vec![exits(0)],
            ..World::default()
        },
    );
    assert_eq!(outcome.seen.len(), 1);
    assert_eq!(outcome.run.status, RunStatus::Passed);
}

#[test]
fn the_first_check_that_fails_blocks_the_stage_and_the_later_ones_do_not_run() {
    let accept = vec![
        run_check_kind("a", &["make", "a"]),
        run_check_kind("b", &["make", "b"]),
        run_check_kind("c", &["make", "c"]),
    ];
    let outcome = run_workflow(
        workflow(
            accept,
            vec![stage("build", &["a", "b", "c"]), stage("ship", &[])],
        ),
        World {
            steps: vec![exits(0), exits(2)],
            ..World::default()
        },
    );
    assert_eq!(blocked_with(&outcome, 0), Some(Reason::CheckFailed));
    assert_eq!(outcome.run.status, RunStatus::Halted);
    assert_eq!(outcome.run.stages[1].status, StageStatus::Pending);
    assert_eq!(outcome.seen.len(), 2);
    // The check that passed stays verified, the one that failed and the one never run stay deferred.
    assert_eq!(outcome.run.checks["a"], CheckState::Verified);
    assert_eq!(outcome.run.checks["b"], CheckState::Deferred);
    assert_eq!(outcome.run.checks["c"], CheckState::Deferred);
}

#[test]
fn a_program_that_ends_past_its_limit_is_timeout_and_one_that_cannot_start_is_check_failed() {
    let timed_out = Step {
        end: LaunchEnd::TimedOut,
        ..exits(0)
    };
    let not_started = Step {
        end: LaunchEnd::NotStarted("no such program".to_string()),
        ..exits(0)
    };
    for (step, reason) in [
        (timed_out, Reason::Timeout),
        (not_started, Reason::CheckFailed),
    ] {
        let outcome = run_workflow(
            workflow(
                vec![run_check_kind("a", &["make"])],
                vec![stage("build", &["a"])],
            ),
            World {
                steps: vec![step],
                ..World::default()
            },
        );
        assert_eq!(blocked_with(&outcome, 0), Some(reason));
    }
}

#[test]
fn an_interrupt_during_a_check_is_session_failed() {
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("a", &["make"])],
            vec![stage("build", &["a"])],
        ),
        World {
            steps: vec![Step {
                end: LaunchEnd::Interrupted,
                ..exits(0)
            }],
            ..World::default()
        },
    );
    assert_eq!(blocked_with(&outcome, 0), Some(Reason::SessionFailed));
    assert_eq!(outcome.run.checks["a"], CheckState::Deferred);
}

#[test]
fn a_failed_check_names_its_id_and_the_end_of_its_output_in_the_detail() {
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("tests-pass", &["make", "test"])],
            vec![stage("build", &["tests-pass"])],
        ),
        World {
            steps: vec![Step {
                end: LaunchEnd::Exited(2),
                output: "compiling\nFAILED: widget\n".to_string(),
                errors: String::new(),
                takes_ms: 5,
            }],
            ..World::default()
        },
    );
    let detail = outcome.reported[0].1.as_deref().expect("a detail");
    assert_eq!(
        detail,
        "check tests-pass: exit 2\n  compiling\n  FAILED: widget"
    );
}

#[test]
fn a_failed_check_is_kept_on_its_stage_with_secrets_hidden_and_a_passed_stage_keeps_none() {
    let secret = "ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z";
    let outcome = run_workflow(
        workflow(
            vec![
                run_check_kind("lint", &["make", "lint"]),
                run_check_kind("tests-pass", &["make", "test"]),
            ],
            vec![stage("plan", &["lint"]), stage("build", &["tests-pass"])],
        ),
        World {
            steps: vec![
                exits(0),
                Step {
                    end: LaunchEnd::Exited(2),
                    output: format!("token={secret}\nFAILED: widget\n"),
                    errors: String::new(),
                    takes_ms: 5,
                },
            ],
            ..World::default()
        },
    );
    let kept = "check tests-pass: exit 2\n  token=(not shown)\n  FAILED: widget";
    assert_eq!(outcome.run.stages[0].detail, None);
    assert_eq!(outcome.run.stages[1].detail.as_deref(), Some(kept));
    let text = &outcome.store.states[&outcome.run.run_id];
    assert!(!text.contains(secret), "{text}");
    let read = Run::from_text(text).expect("a state");
    assert_eq!(read.stages[1].detail.as_deref(), Some(kept));
    assert!(!outcome.reported[1].1.as_deref().unwrap().contains(secret));
}

#[test]
fn a_secret_that_crosses_the_echo_cut_and_colour_codes_never_reach_the_detail() {
    let key = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("tests-pass", &["make", "test"])],
            vec![stage("build", &["tests-pass"])],
        ),
        World {
            steps: vec![Step {
                end: LaunchEnd::Exited(1),
                output: format!("{} {key}\n\u{1b}[31mFAILED\u{1b}[0m\n", "x".repeat(175)),
                errors: String::new(),
                takes_ms: 5,
            }],
            ..World::default()
        },
    );
    let detail = outcome.run.stages[0].detail.as_deref().expect("a detail");
    assert!(!detail.contains("wJalrXUtnFEMI"), "{detail}");
    assert!(
        detail.contains("FAILED") && !detail.contains("[31m"),
        "{detail}"
    );
}

#[test]
fn the_last_line_of_standard_output_does_not_run_into_the_first_of_standard_error() {
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("a", &["make"])],
            vec![stage("build", &["a"])],
        ),
        World {
            steps: vec![Step {
                end: LaunchEnd::Exited(1),
                output: "no newline at the end".to_string(),
                errors: "error: first\n".to_string(),
                takes_ms: 5,
            }],
            ..World::default()
        },
    );
    assert_eq!(
        outcome.reported[0].1.as_deref(),
        Some("check a: exit 1\n  no newline at the end\n  error: first")
    );
}

#[test]
fn an_echoed_line_with_its_indent_is_at_most_200_characters() {
    let detail = echo(&"x".repeat(1000));
    assert_eq!(format!("  {}", detail[0]).chars().count(), 200);
}

#[test]
fn a_program_is_started_as_written_in_the_project_folder_with_its_resolved_path() {
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("a", &["make", "$HOME", "*"])],
            vec![stage("build", &["a"])],
        ),
        World {
            steps: vec![exits(0)],
            ..World::default()
        },
    );
    assert_eq!(
        outcome.seen,
        [Started {
            program: "/usr/bin/make".to_string(),
            args: vec!["$HOME".to_string(), "*".to_string()],
            cwd: "/work/project".to_string(),
            limit_ms: 600_000,
        }]
    );
}

#[test]
fn a_word_with_a_slash_is_a_path_from_the_project_and_a_missing_program_starts_nothing() {
    let relative = run_workflow(
        workflow(
            vec![run_check_kind("a", &["scripts/check.sh"])],
            vec![stage("build", &["a"])],
        ),
        World {
            steps: vec![exits(0)],
            ..World::default()
        },
    );
    assert_eq!(relative.seen[0].program, "/work/project/scripts/check.sh");

    let missing = run_workflow(
        workflow(
            vec![run_check_kind("a", &["nonesuch"])],
            vec![stage("build", &["a"])],
        ),
        World::default(),
    );
    assert!(missing.seen.is_empty());
    assert_eq!(blocked_with(&missing, 0), Some(Reason::CheckFailed));
    assert_eq!(
        missing.reported[0].1.as_deref(),
        Some("check a: nonesuch: program not found")
    );
}

#[test]
fn a_guard_that_refuses_keeps_the_program_from_starting_and_its_cause_is_the_detail() {
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("a", &["make"])],
            vec![stage("build", &["a"])],
        ),
        World {
            steps: vec![exits(0)],
            guard: Err(".mcp.json: changed since you confirmed".to_string()),
            ..World::default()
        },
    );
    assert!(outcome.seen.is_empty());
    assert_eq!(blocked_with(&outcome, 0), Some(Reason::CheckFailed));
    assert_eq!(
        outcome.reported[0].1.as_deref(),
        Some("check a: .mcp.json: changed since you confirmed")
    );
}

#[test]
fn a_file_check_needs_a_regular_file_in_the_project() {
    let mut files = Files::default();
    files.0.insert("PLAN.md".to_string(), file_probe());
    files.0.insert(
        "link.md".to_string(),
        Probe::Unusable("a link at link.md".to_string()),
    );
    for (path, passes) in [("PLAN.md", true), ("link.md", false), ("none.md", false)] {
        let mut files = Files(files.0.clone());
        files.0.entry(path.to_string()).or_insert(Probe::Absent);
        let outcome = run_workflow(
            workflow(vec![file_check("f", path)], vec![stage("plan", &["f"])]),
            World {
                files,
                ..World::default()
            },
        );
        assert_eq!(outcome.run.status == RunStatus::Passed, passes, "{path}");
        let expected = if passes {
            CheckState::Verified
        } else {
            CheckState::Deferred
        };
        assert_eq!(outcome.run.checks["f"], expected, "{path}");
        if !passes {
            assert_eq!(
                blocked_with(&outcome, 0),
                Some(Reason::CheckFailed),
                "{path}"
            );
        }
    }
}

#[test]
fn a_check_is_verified_in_a_state_that_is_written_at_once_with_the_stage_still_running() {
    let outcome = run_workflow(
        workflow(
            vec![
                run_check_kind("a", &["make", "a"]),
                run_check_kind("b", &["make", "b"]),
            ],
            vec![stage("build", &["a", "b"])],
        ),
        World {
            steps: vec![exits(0), exits(0)],
            ..World::default()
        },
    );
    let mid_run: Vec<Run> = outcome
        .store
        .writes
        .iter()
        .filter_map(|text| Run::from_text(text))
        .filter(|run| {
            run.checks["a"] == CheckState::Verified && run.checks["b"] == CheckState::Deferred
        })
        .collect();
    assert!(
        !mid_run.is_empty(),
        "no state shows a verified and b deferred"
    );
    assert!(mid_run
        .iter()
        .all(|run| run.stages[0].status == StageStatus::Running));
}

#[test]
fn the_group_of_a_check_is_recorded_while_it_runs_and_cleared_after() {
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("a", &["make"])],
            vec![stage("build", &["a"])],
        ),
        World {
            steps: vec![exits(0)],
            ..World::default()
        },
    );
    let groups: Vec<bool> = outcome
        .store
        .writes
        .iter()
        .filter_map(|text| Run::from_text(text))
        .map(|run| run.session_group.is_some())
        .collect();
    // One state holds the group, and the one after it, and every later one, hold none.
    let at = groups
        .iter()
        .position(|has| *has)
        .expect("a recorded group");
    assert!(groups[at + 1..].iter().all(|has| !has));
    assert_eq!(outcome.run.session_group, None);
}

#[test]
fn the_checks_of_a_run_stop_at_the_total_time_cap() {
    // The cap is 1000 ms. The first check takes 700, so the second gets the 300 that are left, and the third finds
    // none.
    let accept = vec![
        run_check_kind("a", &["make", "a"]),
        run_check_kind("b", &["make", "b"]),
        run_check_kind("c", &["make", "c"]),
    ];
    let outcome = run_workflow(
        workflow(accept, vec![stage("build", &["a", "b", "c"])]),
        World {
            steps: vec![
                Step {
                    takes_ms: 700,
                    ..exits(0)
                },
                Step {
                    takes_ms: 300,
                    ..exits(0)
                },
            ],
            limit_ms: 600,
            total_ms: 1000,
            ..World::default()
        },
    );
    let limits: Vec<u64> = outcome.seen.iter().map(|s| s.limit_ms).collect();
    assert_eq!(limits, [600, 300]);
    assert_eq!(blocked_with(&outcome, 0), Some(Reason::Timeout));
    assert_eq!(outcome.seen.len(), 2);
    assert_eq!(outcome.run.checks["b"], CheckState::Verified);
    assert_eq!(outcome.run.checks["c"], CheckState::Deferred);
}

#[test]
fn the_time_for_checks_is_shared_by_the_stages_of_the_run() {
    let accept = vec![
        run_check_kind("a", &["make", "a"]),
        run_check_kind("b", &["make", "b"]),
    ];
    let outcome = run_workflow(
        workflow(accept, vec![stage("one", &["a"]), stage("two", &["b"])]),
        World {
            steps: vec![Step {
                takes_ms: 1000,
                ..exits(0)
            }],
            total_ms: 1000,
            ..World::default()
        },
    );
    assert_eq!(outcome.run.stages[0].status, StageStatus::Passed);
    assert_eq!(blocked_with(&outcome, 1), Some(Reason::Timeout));
    assert_eq!(outcome.seen.len(), 1);
}

#[test]
fn a_run_check_in_a_run_with_no_way_to_start_a_program_is_check_failed() {
    let clock = FakeClock(Cell::new(T0));
    let workflow = workflow(
        vec![run_check_kind("a", &["make"])],
        vec![stage("build", &["a"])],
    );
    let prepared = prepare(workflow, Some("g"), &BTreeMap::new()).expect("prepared");
    let mut store = MemoryStore::default();
    let owner = Owner {
        pid: 1,
        started: "2026-11-05T12:29:58Z".to_string(),
    };
    let mut launcher = Scripted {
        clock: &clock,
        steps: RefCell::new(Vec::new()),
        seen: Vec::new(),
    };
    let mut run = start(
        &prepared,
        "fake",
        owner,
        &mut store,
        &mut FreeLock,
        &clock,
        &mut launcher,
    )
    .expect("start")
    .run;
    let mut files = Files::default();
    execute(
        &mut run,
        &prepared,
        &mut Succeeds,
        &clock,
        &mut store,
        &mut Project::files_only(&mut files),
        &mut |_, _| {},
    )
    .expect("executed");
    assert_eq!(
        run.stages[0].status,
        StageStatus::Blocked(Reason::CheckFailed)
    );
}

#[test]
fn echoed_output_keeps_the_last_lines_with_no_control_characters_and_no_long_line() {
    let many: String = (1..=30).map(|n| format!("line {n}\n")).collect();
    let shown = echo(&many);
    assert_eq!(shown.len(), ECHO_LINES);
    assert_eq!(shown[0], "line 11");
    assert_eq!(shown[ECHO_LINES - 1], "line 30");

    let wide = "x".repeat(ECHO_WIDTH * 3);
    let shown = echo(&wide);
    assert_eq!(shown[0].chars().count(), ECHO_WIDTH);
    assert!(shown[0].ends_with("..."));

    let rewrites = echo("\u{1b}[2Jhidden\r\u{7}done");
    assert!(
        rewrites[0].chars().all(|c| !c.is_control()),
        "{:?}",
        rewrites[0]
    );
}

/// A launcher that finds one recorded group alive and says which groups it was asked to end.
struct Sweeper {
    ended: Vec<u32>,
}

impl ProcessLauncher for Sweeper {
    fn launch(
        &mut self,
        _: &Launch,
        _: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        unreachable!("the sweep starts no program")
    }
    fn group_state(&mut self, _: &ProcessGroup) -> GroupState {
        GroupState::Matches
    }
    fn end_group(&mut self, group: &ProcessGroup) -> Result<(), String> {
        self.ended.push(group.pgid);
        Ok(())
    }
}

#[test]
fn the_group_of_a_check_is_swept_by_the_next_start_after_a_killed_owner() {
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("a", &["make"])],
            vec![stage("build", &["a"])],
        ),
        World {
            steps: vec![exits(0)],
            ..World::default()
        },
    );
    // The state that was on disk while the check ran is what a killed owner leaves.
    let left = outcome
        .store
        .writes
        .iter()
        .find(|text| Run::from_text(text).is_some_and(|run| run.session_group.is_some()))
        .expect("a state with the group of the check");
    let abandoned = Run::from_text(left).unwrap();
    assert_eq!(abandoned.status, RunStatus::Running);

    let mut store = MemoryStore::default();
    store
        .states
        .insert(abandoned.run_id.clone(), left.to_string());
    // A later day, so the new run's id is not the old one's.
    let clock = FakeClock(Cell::new(T0 + 86_400_000));
    let prepared = prepare(
        workflow(vec![], vec![stage("build", &[])]),
        Some("g"),
        &BTreeMap::new(),
    )
    .expect("prepared");
    let mut sweeper = Sweeper { ended: Vec::new() };
    let started = start(
        &prepared,
        "fake",
        Owner {
            pid: 200,
            started: "2026-11-06T12:00:00Z".to_string(),
        },
        &mut store,
        &mut FreeLock,
        &clock,
        &mut sweeper,
    )
    .expect("start");
    assert_eq!(sweeper.ended, [4242]);
    assert_eq!(started.swept.len(), 1);
    assert_eq!(started.swept[0].run_id, abandoned.run_id);
}

#[test]
fn the_first_line_of_an_output_cut_at_its_front_never_reaches_the_detail() {
    let fragment = "/bPxRfiCYEXAMPLEKEY";
    let long = "x".repeat(workflow_core::limits::MAX_CHECK_OUTPUT_BYTES - fragment.len() - 9);
    let output = format!("{fragment}\n{long}\nFAILED\n");
    let outcome = run_workflow(
        workflow(
            vec![run_check_kind("tests-pass", &["make", "test"])],
            vec![stage("build", &["tests-pass"])],
        ),
        World {
            steps: vec![Step {
                end: LaunchEnd::Exited(1),
                output,
                errors: String::new(),
                takes_ms: 5,
            }],
            ..World::default()
        },
    );
    let detail = outcome.run.stages[0].detail.as_deref().expect("a detail");
    assert!(!detail.contains(fragment), "{detail}");
}
