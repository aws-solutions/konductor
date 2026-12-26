// SPDX-License-Identifier: Apache-2.0
//! Loops run through the real run store and lock on the fake harness: a failed tail sends the run back to its entry, a
//! loop ends when its tail passes or its passes run out, and only a failure of the agent's work repeats.

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::rc::Rc;

use common::TempDir;
use workflow_adapters::fake_harness::{Entry, FileWrite};
use workflow_adapters::process::current_owner;
use workflow_adapters::stop::StopCheck;
use workflow_adapters::{
    check_ports, FakeHarness, FileRunLock, FileRunStore, ProjectDir, Script, SimulatedClock,
    SystemLauncher,
};
use workflow_core::checks::Project;
use workflow_core::events::EventBody;
use workflow_core::model::{
    Check, CheckKind, Intent, LoopRule, OnExhausted, Param, Stage, Workflow,
};
use workflow_core::ports::{Clock, RunLock};
use workflow_core::run::{CheckState, Run, RunStatus, StageStatus};
use workflow_core::runner::{end_abandoned, execute, plan_resume, prepare, start};
use workflow_core::Reason;

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";
const FAILURE: &str = "KONDUCTOR_RESULT {\"status\": \"failure\", \"outputs\": []}";

fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn stage(name: &str) -> Stage {
    Stage {
        name: name.to_string(),
        agent: "k-developer".to_string(),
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

/// `write`, then `review` that sends a failure back to `write`, then any `later` stages.
fn workflow(max: u32, on_exhausted: OnExhausted, later: &[&str], accept: Vec<Check>) -> Workflow {
    let mut params = BTreeMap::new();
    params.insert("goal".to_string(), Param::default());
    let mut review = stage("review");
    review.done_when = accept.iter().map(|c| c.id.clone()).collect();
    review.on_fail = Some(LoopRule {
        target: "write".to_string(),
        max_iterations: max,
        on_exhausted,
    });
    let mut stages = vec![stage("write"), review];
    stages.extend(later.iter().map(|name| stage(name)));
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

fn run_check(id: &str, argv: &[&str]) -> Check {
    Check {
        id: id.to_string(),
        kind: CheckKind::Run(argv.iter().map(|w| w.to_string()).collect()),
    }
}

fn entry(reply: &str) -> Entry {
    Entry {
        duration_ms: 1,
        ..Entry::new(reply)
    }
}

/// A script where each stage has the replies of its passes in order.
fn script(stages: &[(&str, Vec<Entry>)]) -> Script {
    let mut script = Script::default();
    for (name, entries) in stages {
        let mut entries = entries.clone();
        script.stages.insert(name.to_string(), entries.remove(0));
        if !entries.is_empty() {
            script.later.insert(name.to_string(), entries);
        }
    }
    script
}

/// The most stage ends a run of `workflow` can have: the passes of its loop for each body stage, 1 for any other.
fn worst_case(workflow: &Workflow) -> usize {
    let bodies = workflow.loop_bodies();
    (0..workflow.stages.len())
        .map(|index| {
            bodies
                .iter()
                .find(|(entry, tail)| (*entry..=*tail).contains(&index))
                .and_then(|(_, tail)| workflow.stages[*tail].on_fail.as_ref())
                .map_or(1, |rule| rule.max_iterations as usize)
        })
        .sum()
}

/// The stages of `workflow` and their loops as workflow text: what the log reads from the kept copy.
fn yaml_of(workflow: &Workflow) -> String {
    let mut text = String::from("stages:\n");
    for stage in &workflow.stages {
        text.push_str(&format!(
            "  - name: {}\n    agent: {}\n",
            stage.name, stage.agent
        ));
        if let Some(rule) = &stage.on_fail {
            text.push_str(&format!("    on_fail: {}\n", rule.target));
        }
    }
    text
}

struct Ended {
    run: Run,
    /// The number of stage ends that were reported, one per session that ended or stage that was stopped.
    reports: usize,
    project_root: std::path::PathBuf,
}

/// Runs `workflow` in `project`. `script` gets the run id, so a reply can name a file in the run folder.
fn run_in(project: &Path, workflow: Workflow, script: impl FnOnce(&str) -> Script) -> Ended {
    run_resumed(project, workflow, None, None, None, None, script)
}

/// [`run_in`] as a resume of `old` when one is given.
fn run_resumed(
    project: &Path,
    workflow: Workflow,
    old: Option<&Run>,
    check_clock: Option<Box<dyn Clock>>,
    stop: Option<StopCheck>,
    check_limit_ms: Option<u64>,
    script: impl FnOnce(&str) -> Script,
) -> Ended {
    let text = yaml_of(&workflow);
    let worst = worst_case(&workflow);
    let mut prepared = prepare(workflow, Some("Ship it."), &BTreeMap::new()).expect("prepared");
    // The run keeps a copy of its workflow, as `flow run` does, and the log reads its loops from it.
    prepared.keep_workflow(&text);
    if let Some(old) = old {
        let mut files = ProjectDir::new(project);
        let resume = plan_resume(old, &prepared.workflow, None, &mut files).expect("resume");
        prepared.resume_from(resume);
    }
    let mut store = FileRunStore::open(project).expect("store");
    let mut lock = FileRunLock::new(project);
    let clock = Rc::new(SimulatedClock::default());
    let mut start_launcher = SystemLauncher::new();
    let started = start(
        &prepared,
        "fake",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut start_launcher,
    )
    .expect("start");
    let mut run = started.run;
    let mut harness = FakeHarness::new(script(&run.run_id), Rc::clone(&clock)).with_root(project);
    if let Some(stop) = stop {
        harness = harness.with_stop_check(stop);
    }
    let mut files = ProjectDir::new(project);
    let root = project.to_string_lossy().into_owned();
    let mut launcher = SystemLauncher::with_grace_ms(200);
    let guard = || Ok(());
    let mut ports = check_ports(&mut launcher, &guard, &root);
    if let Some(clock) = check_clock {
        ports.clock = clock;
    }
    if let Some(limit_ms) = check_limit_ms {
        ports.limit_ms = limit_ms;
    }
    let mut world = Project {
        files: &mut files,
        checks: Some(ports),
    };
    let mut reports = 0;
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &*clock,
        &mut store,
        &mut world,
        &mut |_, _| reports += 1,
    )
    .expect("execute");
    lock.release();
    // Every run of a loop stays within the most sessions its file allows.
    assert!(
        reports <= worst,
        "{reports} stage ends, and the worst case is {worst}"
    );
    Ended {
        run,
        reports,
        project_root: project.to_path_buf(),
    }
}

impl Ended {
    fn run_dir(&self) -> std::path::PathBuf {
        self.project_root
            .join(".konductor/runs")
            .join(&self.run.run_id)
    }

    fn stage_file(&self, name: &str) -> Option<String> {
        fs::read_to_string(self.run_dir().join("stages").join(name)).ok()
    }

    fn events(&self) -> Vec<EventBody> {
        let store = FileRunStore::open(&self.project_root).unwrap();
        store
            .read_events(&self.run.run_id)
            .unwrap()
            .into_iter()
            .map(|e| e.body)
            .collect()
    }
}

fn status(run: &Run, index: usize) -> StageStatus {
    run.stages[index].status
}

#[test]
fn a_loop_that_passes_on_its_second_pass_runs_both_stages_twice() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-second-pass");
    let ended = run_in(
        project.path(),
        workflow(3, OnExhausted::Halt, &[], Vec::new()),
        |_| {
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![entry(FAILURE), entry(SUCCESS)]),
            ])
        },
    );
    let run = &ended.run;
    assert_eq!(run.status, RunStatus::Passed, "{:#?}", run.stages);
    for index in 0..2 {
        assert_eq!(status(run, index), StageStatus::Passed);
        assert_eq!(run.stages[index].iteration, 2);
        assert_eq!(run.stages[index].passes.len(), 1);
    }
    assert_eq!(
        run.stages[1].passes[0].status,
        StageStatus::Blocked(Reason::ResultFailure)
    );
    assert_eq!(run.stages[0].passes[0].status, StageStatus::Passed);
    // Each pass keeps its own stage record, and the second pass was told about the first.
    let second = ended
        .stage_file("0-write.2.jsonl")
        .expect("pass 2 of write");
    assert!(ended.stage_file("0-write.jsonl").is_some());
    assert!(
        second.contains("This is pass 2 of at most 3 through stages write to review.")
            && second.contains("The last pass ended at stage review with RESULT_FAILURE."),
        "{second}"
    );
    // The log has the tail blocked, the repeat, and the second pass.
    let events = ended.events();
    let at = events
        .iter()
        .position(|e| matches!(e, EventBody::LoopRepeat { iteration: 2, .. }))
        .expect("a loop_repeat event");
    assert!(matches!(
        &events[at - 1],
        EventBody::StageState { stage, status: StageStatus::Blocked(Reason::ResultFailure), iteration: Some(1), .. } if stage == "review"
    ));
    assert!(matches!(
        &events[at + 1],
        EventBody::StageState { stage, status: StageStatus::Running, iteration: Some(2), .. } if stage == "write"
    ));
}

#[test]
fn an_exhausted_loop_with_halt_ends_the_run_at_the_tail() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-exhausted-halt");
    let ended = run_in(
        project.path(),
        workflow(2, OnExhausted::Halt, &["after"], Vec::new()),
        |_| {
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![entry(FAILURE)]),
                ("after", vec![entry(SUCCESS)]),
            ])
        },
    );
    let run = &ended.run;
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(run.exit_code, Some(1));
    assert_eq!(status(run, 1), StageStatus::Blocked(Reason::LoopExhausted));
    assert_eq!(run.stages[1].iteration, 2);
    let detail = run.stages[1].detail.as_deref().unwrap_or_default();
    assert!(
        detail.starts_with("Last pass ended with RESULT_FAILURE."),
        "{detail}"
    );
    assert_eq!(status(run, 2), StageStatus::Pending);
    assert_eq!(ended.reports, 4);
}

#[test]
fn an_exhausted_loop_with_continue_runs_the_later_stages_and_ends_halted() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-exhausted-continue");
    let ended = run_in(
        project.path(),
        workflow(2, OnExhausted::Continue, &["after"], Vec::new()),
        |_| {
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![entry(FAILURE)]),
                ("after", vec![entry(SUCCESS)]),
            ])
        },
    );
    let run = &ended.run;
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(run.exit_code, Some(1));
    assert_eq!(status(run, 1), StageStatus::Blocked(Reason::LoopExhausted));
    assert_eq!(status(run, 2), StageStatus::Passed);
}

#[test]
fn a_stage_of_a_body_that_is_not_the_tail_halts_the_run_when_it_fails() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-middle-fails");
    let mut flow = workflow(3, OnExhausted::Halt, &[], Vec::new());
    flow.stages.insert(1, stage("middle"));
    let ended = run_in(project.path(), flow, |_| {
        script(&[
            ("write", vec![entry(SUCCESS)]),
            ("middle", vec![entry(FAILURE)]),
            ("review", vec![entry(SUCCESS)]),
        ])
    });
    let run = &ended.run;
    assert_eq!(run.status, RunStatus::Halted, "{:#?}", run.stages);
    assert_eq!(status(run, 0), StageStatus::Passed);
    assert_eq!(status(run, 1), StageStatus::Blocked(Reason::ResultFailure));
    assert_eq!(status(run, 2), StageStatus::Pending);
    assert!(run
        .stages
        .iter()
        .all(|s| s.iteration == 1 && s.passes.is_empty()));
    assert_eq!(ended.reports, 2);
    let events = ended.events();
    assert!(
        !events
            .iter()
            .any(|e| matches!(e, EventBody::LoopRepeat { .. })),
        "{events:#?}"
    );
}

#[test]
fn a_session_that_fails_and_a_timeout_never_repeat() {
    let _serial = one_at_a_time();
    for (label, review, reason) in [
        (
            "session-failed",
            Entry {
                exit_status: 1,
                ..entry(SUCCESS)
            },
            Reason::SessionFailed,
        ),
        (
            "timeout",
            Entry {
                duration_ms: workflow_core::limits::STAGE_TIME_LIMIT_MS + 1,
                ..entry(SUCCESS)
            },
            Reason::Timeout,
        ),
    ] {
        let project = TempDir::new(&format!("loop-no-repeat-{label}"));
        let ended = run_in(
            project.path(),
            workflow(3, OnExhausted::Halt, &[], Vec::new()),
            |_| {
                script(&[
                    ("write", vec![entry(SUCCESS)]),
                    ("review", vec![review.clone(), entry(SUCCESS)]),
                ])
            },
        );
        let run = &ended.run;
        assert_eq!(run.status, RunStatus::Halted, "{label}");
        assert_eq!(status(run, 1), StageStatus::Blocked(reason), "{label}");
        assert_eq!(run.stages[0].iteration, 1, "{label}");
        assert!(run.stages[0].passes.is_empty(), "{label}");
    }
}

#[test]
fn a_stop_while_the_tail_runs_blocks_it_with_stopped_and_does_not_repeat() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-stop-in-tail");
    // The harness looks for a stop once per session: not for `write`, and then for `review`.
    let looks = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let seen = std::sync::Arc::clone(&looks);
    let stop = StopCheck::new(move || seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst) >= 1);
    let ended = run_resumed(
        project.path(),
        workflow(3, OnExhausted::Halt, &[], Vec::new()),
        None,
        None,
        Some(stop),
        None,
        |_| {
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![entry(SUCCESS)]),
            ])
        },
    );
    let run = &ended.run;
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(status(run, 1), StageStatus::Blocked(Reason::Stopped));
    assert_eq!(run.stages[0].iteration, 1);
    assert!(!ended
        .events()
        .iter()
        .any(|e| matches!(e, EventBody::LoopRepeat { .. })));
}

#[test]
fn a_stop_after_a_failed_tail_records_the_repeat_and_blocks_the_entry() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-stop-between");
    let ended = run_in(
        project.path(),
        workflow(3, OnExhausted::Halt, &[], Vec::new()),
        |run_id| {
            let stop = Entry {
                writes: vec![FileWrite {
                    path: format!(".konductor/runs/{run_id}/stop"),
                    content: String::new(),
                    mtime_secs: None,
                }],
                ..entry(FAILURE)
            };
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![stop, entry(SUCCESS)]),
            ])
        },
    );
    let run = &ended.run;
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(status(run, 0), StageStatus::Blocked(Reason::Stopped));
    assert_eq!(run.stages[0].iteration, 2);
    assert_eq!(run.stages[1].passes.len(), 1);
    assert!(ended
        .events()
        .iter()
        .any(|e| matches!(e, EventBody::LoopRepeat { .. })));
}

#[test]
fn a_tail_runs_every_check_and_names_the_failed_ones_on_the_next_pass() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-every-check");
    let accept = vec![
        run_check("first", &["test", "-f", "FIRST"]),
        run_check("second", &["test", "-f", "SECOND"]),
    ];
    let both = Entry {
        writes: vec![
            FileWrite {
                path: "FIRST".to_string(),
                content: String::new(),
                mtime_secs: None,
            },
            FileWrite {
                path: "SECOND".to_string(),
                content: String::new(),
                mtime_secs: None,
            },
        ],
        ..entry(SUCCESS)
    };
    let ended = run_in(
        project.path(),
        workflow(3, OnExhausted::Halt, &[], accept),
        |_| {
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![entry(SUCCESS), both]),
            ])
        },
    );
    assert_eq!(
        ended.run.status,
        RunStatus::Passed,
        "{:#?}",
        ended.run.stages
    );
    let second = ended
        .stage_file("0-write.2.jsonl")
        .expect("pass 2 of write");
    assert!(
        second.contains("with CHECK_FAILED. Failed checks: first, second."),
        "{second}"
    );
}

#[test]
fn a_tail_with_a_check_that_cannot_start_halts_and_does_not_repeat() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-check-not-started");
    let accept = vec![
        run_check("fails", &["false"]),
        run_check("missing", &["konductor-no-such-program"]),
    ];
    let ended = run_in(
        project.path(),
        workflow(3, OnExhausted::Halt, &[], accept),
        |_| {
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![entry(SUCCESS)]),
            ])
        },
    );
    let run = &ended.run;
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(status(run, 1), StageStatus::Blocked(Reason::CheckFailed));
    assert_eq!(run.stages[0].iteration, 1);
}

#[test]
fn an_entry_that_leaves_its_output_unchanged_on_a_repeat_halts_the_run() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-output-unchanged");
    let mut flow = workflow(3, OnExhausted::Halt, &[], Vec::new());
    flow.stages[0].outputs = vec![("code".to_string(), "CODE.md".to_string())];
    let writes = Entry {
        writes: vec![FileWrite {
            path: "CODE.md".to_string(),
            content: "code".to_string(),
            mtime_secs: Some(1_000_000),
        }],
        ..entry(SUCCESS)
    };
    let ended = run_in(project.path(), flow, |_| {
        script(&[
            ("write", vec![writes, entry(SUCCESS)]),
            ("review", vec![entry(FAILURE)]),
        ])
    });
    let run = &ended.run;
    assert_eq!(run.status, RunStatus::Halted);
    // The entry wrote nothing on its second pass, so its output is the file of the first pass.
    assert_eq!(
        status(run, 0),
        StageStatus::Blocked(Reason::OutputUnchanged)
    );
    assert_eq!(run.stages[0].iteration, 2);
}

// --- A run whose owner is gone ---------------------------------------------------------------------------------------

fn abandoned(statuses: &[StageStatus]) -> Run {
    abandoned_in(
        workflow(3, OnExhausted::Continue, &["after"], Vec::new()),
        statuses,
    )
}

/// A run of `flow` whose owner is gone, with its stages in `statuses`.
fn abandoned_in(flow: Workflow, statuses: &[StageStatus]) -> Run {
    let project = TempDir::new("loop-abandoned");
    let names: Vec<String> = flow.stages.iter().map(|s| s.name.clone()).collect();
    let ended = run_in(project.path(), flow, |_| {
        let entries: Vec<(&str, Vec<Entry>)> = names
            .iter()
            .map(|name| (name.as_str(), vec![entry(SUCCESS)]))
            .collect();
        script(&entries)
    });
    let mut run = ended.run;
    run.status = RunStatus::Running;
    run.finished_at = None;
    run.exit_code = None;
    for (state, status) in run.stages.iter_mut().zip(statuses) {
        state.status = *status;
    }
    run
}

#[test]
fn the_sweep_leaves_a_tail_blocked_between_the_two_writes_of_a_repeat() {
    let _serial = one_at_a_time();
    // The owner stopped after step 1: the tail is blocked with its own reason, and no stage changes.
    let mut run = abandoned(&[
        StageStatus::Passed,
        StageStatus::Blocked(Reason::ResultFailure),
        StageStatus::Pending,
    ]);
    end_abandoned(&mut run, 1_793_881_800_000);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(status(&run, 1), StageStatus::Blocked(Reason::ResultFailure));
    assert_eq!(status(&run, 2), StageStatus::Pending);
    // The owner stopped after step 2: the body is pending on pass 2 with the tail's pass kept, and the entry is blocked.
    let mut run = abandoned(&[
        StageStatus::Pending,
        StageStatus::Pending,
        StageStatus::Pending,
    ]);
    for state in &mut run.stages[..2] {
        state.iteration = 2;
    }
    run.stages[1].passes.push(workflow_core::run::Pass {
        iteration: 1,
        status: StageStatus::Blocked(Reason::ResultFailure),
        detail: None,
    });
    end_abandoned(&mut run, 1_793_881_800_000);
    assert_eq!(status(&run, 0), StageStatus::Blocked(Reason::SessionFailed));
}

#[test]
fn the_sweep_after_an_exhausted_continue_blocks_the_next_stage_and_never_passes_the_run() {
    let _serial = one_at_a_time();
    // A plain stage after an exhausted tail is pending: it is blocked as usual.
    let mut run = abandoned(&[
        StageStatus::Passed,
        StageStatus::Blocked(Reason::LoopExhausted),
        StageStatus::Pending,
    ]);
    end_abandoned(&mut run, 1_793_881_800_000);
    assert_eq!(status(&run, 2), StageStatus::Blocked(Reason::SessionFailed));
    // Every later stage passed: no stage changes, and the run is halted.
    let mut run = abandoned(&[
        StageStatus::Passed,
        StageStatus::Blocked(Reason::LoopExhausted),
        StageStatus::Passed,
    ]);
    end_abandoned(&mut run, 1_793_881_800_000);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(run.exit_code, Some(1));
    assert_eq!(status(&run, 2), StageStatus::Passed);
}

// --- The fake script ----------------------------------------------------------------------------------------------

#[test]
fn a_stage_entry_may_be_a_list_of_replies_used_in_pass_order_with_the_last_repeating() {
    let script = Script::parse(
        r#"{"stages": {"plan": {"reply": "one"}, "review": [{"reply": "a"}, {"reply": "b"}, {"reply": "c"}]}}"#,
    )
    .unwrap();
    assert_eq!(script.stages["plan"].reply, "one");
    assert!(!script.later.contains_key("plan"));
    assert_eq!(script.stages["review"].reply, "a");
    let later: Vec<&str> = script.later["review"]
        .iter()
        .map(|e| e.reply.as_str())
        .collect();
    assert_eq!(later, ["b", "c"]);
    let error = Script::parse(r#"{"stages": {"review": []}}"#).unwrap_err();
    assert!(error.contains("empty list"), "{error}");
}

#[test]
fn the_fake_harness_gives_each_session_of_a_stage_the_next_reply_and_then_the_last_again() {
    use workflow_core::ports::{Harness, Session};
    let script =
        Script::parse(r#"{"stages": {"review": [{"reply": "a"}, {"reply": "b"}]}}"#).unwrap();
    let mut harness = FakeHarness::new(script, Rc::new(SimulatedClock::default()));
    let session = Session {
        stage: "review",
        agent: "k-developer",
        prompt: "p",
        time_limit_ms: 1000,
        typed_input: false,
    };
    let replies: Vec<String> = (0..4)
        .map(|_| harness.run_session(&session).final_message)
        .collect();
    assert_eq!(replies, ["a", "b", "b", "b"]);
}

#[test]
fn a_resume_inside_a_body_starts_every_count_at_one_and_keeps_the_kept_pass_when_the_body_repeats()
{
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-resume");
    let flow = || workflow(2, OnExhausted::Halt, &[], Vec::new());
    let old = run_in(project.path(), flow(), |_| {
        script(&[
            ("write", vec![entry(SUCCESS)]),
            ("review", vec![entry(FAILURE)]),
        ])
    })
    .run;
    assert_eq!(status(&old, 1), StageStatus::Blocked(Reason::LoopExhausted));
    assert_eq!(old.stages[0].iteration, 2);
    // The resume starts at the tail. Its first pass fails, so the body repeats and the kept stage runs again.
    let ended = run_resumed(project.path(), flow(), Some(&old), None, None, None, |_| {
        script(&[
            ("write", vec![entry(SUCCESS)]),
            ("review", vec![entry(FAILURE), entry(SUCCESS)]),
        ])
    });
    let run = &ended.run;
    assert_eq!(run.status, RunStatus::Passed, "{:#?}", run.stages);
    assert_eq!(run.stages[0].iteration, 2);
    assert_eq!(run.stages[0].passes.len(), 1);
    assert_eq!(run.stages[0].passes[0].iteration, 1);
    assert_eq!(run.stages[0].passes[0].status, StageStatus::Passed);
}

/// A clock of the checks that moves on 20 minutes each time it is read, so each check spends 20 minutes of the hour.
struct TwentyMinutes(std::cell::Cell<u64>);

impl Clock for TwentyMinutes {
    fn now_ms(&self) -> u64 {
        let now = self.0.get();
        self.0.set(now + 20 * 60 * 1000);
        now
    }

    fn pause(&self, _ms: u64) {
        unreachable!("no gate waits in this test");
    }
}

#[test]
fn the_checks_of_every_pass_share_the_one_hour_of_the_run() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-check-hour");
    let accept = vec![run_check("fails", &["false"])];
    let ended = run_resumed(
        project.path(),
        workflow(5, OnExhausted::Halt, &[], accept),
        None,
        Some(Box::new(TwentyMinutes(std::cell::Cell::new(0)))),
        None,
        None,
        |_| {
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![entry(SUCCESS)]),
            ])
        },
    );
    let run = &ended.run;
    // Three passes spend the hour, and the check of the fourth cannot start: a timeout, which does not repeat.
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(status(run, 1), StageStatus::Blocked(Reason::Timeout));
    assert_eq!(run.stages[1].iteration, 4);
}

#[test]
fn a_check_that_passed_on_one_pass_and_fails_on_the_next_is_deferred_again() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-check-deferred");
    // `ready` fails on pass 1 and passes on pass 2. `clean` passes on pass 1, and pass 2 writes the file it looks for.
    let accept = vec![
        run_check("ready", &["test", "-f", "READY"]),
        run_check("clean", &["test", "!", "-f", "DIRTY"]),
    ];
    let file = |path: &str| FileWrite {
        path: path.to_string(),
        content: String::new(),
        mtime_secs: None,
    };
    let second = Entry {
        writes: vec![file("READY"), file("DIRTY")],
        ..entry(SUCCESS)
    };
    let ended = run_in(
        project.path(),
        workflow(2, OnExhausted::Halt, &[], accept),
        |_| {
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![entry(SUCCESS), second]),
            ])
        },
    );
    let run = &ended.run;
    assert_eq!(status(run, 1), StageStatus::Blocked(Reason::LoopExhausted));
    assert_eq!(run.checks["ready"], CheckState::Verified);
    assert_eq!(run.checks["clean"], CheckState::Deferred);
    let detail = run.stages[1].detail.as_deref().unwrap_or_default();
    assert!(
        detail.starts_with("Last pass ended with CHECK_FAILED. Failed checks: clean."),
        "{detail}"
    );
}

#[test]
fn the_sweep_after_an_exhausted_continue_leaves_a_later_tail_between_its_two_writes() {
    let _serial = one_at_a_time();
    // `review` loops to `write` with `continue`, and `check` loops to `fix`.
    let mut flow = workflow(2, OnExhausted::Continue, &["fix", "check"], Vec::new());
    flow.stages[3].on_fail = Some(LoopRule {
        target: "fix".to_string(),
        max_iterations: 2,
        on_exhausted: OnExhausted::Halt,
    });
    // The later tail is blocked with its own reason: no stage changes.
    let mut run = abandoned_in(
        flow.clone(),
        &[
            StageStatus::Passed,
            StageStatus::Blocked(Reason::LoopExhausted),
            StageStatus::Passed,
            StageStatus::Blocked(Reason::CheckFailed),
        ],
    );
    end_abandoned(&mut run, 1_793_881_800_000);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(run.exit_code, Some(1));
    assert_eq!(status(&run, 2), StageStatus::Passed);
    assert_eq!(status(&run, 3), StageStatus::Blocked(Reason::CheckFailed));
    // The later loop's body is pending after its reset: its entry is blocked.
    let mut run = abandoned_in(
        flow,
        &[
            StageStatus::Passed,
            StageStatus::Blocked(Reason::LoopExhausted),
            StageStatus::Pending,
            StageStatus::Pending,
        ],
    );
    end_abandoned(&mut run, 1_793_881_800_000);
    assert_eq!(status(&run, 2), StageStatus::Blocked(Reason::SessionFailed));
}

#[test]
fn a_check_that_passed_on_one_pass_and_times_out_on_the_next_is_deferred_again() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loop-check-timeout");
    // `ready` fails on pass 1. `quick` passes on pass 1, and on pass 2 the file it looks for makes it run past its limit.
    let accept = vec![
        run_check("ready", &["test", "-f", "READY"]),
        run_check("quick", &["sh", "-c", "test ! -f SLOW || sleep 5"]),
    ];
    let file = |path: &str| FileWrite {
        path: path.to_string(),
        content: String::new(),
        mtime_secs: None,
    };
    let second = Entry {
        writes: vec![file("READY"), file("SLOW")],
        ..entry(SUCCESS)
    };
    let ended = run_resumed(
        project.path(),
        workflow(3, OnExhausted::Halt, &[], accept),
        None,
        None,
        None,
        Some(500),
        |_| {
            script(&[
                ("write", vec![entry(SUCCESS)]),
                ("review", vec![entry(SUCCESS), second]),
            ])
        },
    );
    let run = &ended.run;
    assert_eq!(status(run, 1), StageStatus::Blocked(Reason::Timeout));
    assert_eq!(run.stages[1].iteration, 2);
    assert_eq!(run.checks["quick"], CheckState::Deferred);
}
