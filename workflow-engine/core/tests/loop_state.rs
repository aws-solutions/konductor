// SPDX-License-Identifier: Apache-2.0
//! The parts of a loop that the state, the events and the prompt carry: the two lines of a repeat, `iteration` and
//! `passes` in the run state, the `loop_repeat` event and the catch-up of a log, and the name of a pass's stage record.
//! None of it needs the runner to repeat a stage.

use std::collections::BTreeMap;
use std::path::Path;

use workflow_core::events::{
    from_line, missing, missing_with_loops, to_line, Event, EventBody, LoopSpan, Progress,
};
use workflow_core::json::Json;
use workflow_core::limits::{MAX_LOOP_PROMPT_BYTES, MAX_PROMPT_BYTES};
use workflow_core::model::{
    Check, CheckKind, Intent, LoopRule, OnExhausted, Param, Stage, Workflow,
};
use workflow_core::ports::Owner;
use workflow_core::prompt::{rendered_runner_prompt, RESULT_ENDING};
use workflow_core::prompt::{
    rendered_runner_prompt_in_pass, stage_prompt_in_pass, RepeatContext, REPEAT_LINES_MAX_BYTES,
};
use workflow_core::run::{Pass, Run, RunStatus, StageState, StageStatus};
use workflow_core::runner::{prepare, UsageError};
use workflow_core::template::{parse, Values};
use workflow_core::{stage_prompt, Reason};

fn golden(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/golden")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn stage(name: &str, outputs: &[(&str, &str)], prompt: Option<&str>) -> Stage {
    Stage {
        name: name.to_string(),
        agent: "k-developer".to_string(),
        outcome: None,
        prompt: prompt.map(str::to_string),
        prompt_file: None,
        template: None,
        outputs: outputs
            .iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect(),
        done_when: Vec::new(),
        typed_input: false,
        on_fail: None,
        gate: None,
        uses: None,
        with: Vec::new(),
    }
}

fn context(entry: &str, failed: &[&str]) -> RepeatContext {
    RepeatContext {
        pass: 2,
        max_iterations: 4,
        entry: entry.to_string(),
        tail: "review".to_string(),
        reason: Reason::CheckFailed,
        failed_checks: failed.iter().map(|id| id.to_string()).collect(),
    }
}

fn two_stages() -> Vec<Stage> {
    vec![
        stage("write", &[("code", "src/feature.py")], Some("Write it.")),
        stage("review", &[("review", "REVIEW.md")], Some("Review it.")),
    ]
}

#[test]
fn a_first_pass_and_a_stage_outside_a_body_get_the_prompt_they_always_had() {
    let stages = two_stages();
    for current in 0..2 {
        assert_eq!(
            stage_prompt_in_pass("Goal.", "Done.", &stages, current, None),
            stage_prompt("Goal.", "Done.", &stages, current)
        );
    }
    assert_eq!(
        stage_prompt("Goal.", "Done.", &stages, 0),
        golden("loop-pass-1-write.txt")
    );
}

#[test]
fn a_later_pass_has_the_two_lines_after_the_last_line_of_the_preamble() {
    let stages = two_stages();
    let repeat = context("write", &["review-clean", "tests-pass"]);
    let prompt = stage_prompt_in_pass("Goal.", "Done.", &stages, 0, Some(&repeat));
    assert_eq!(prompt, golden("loop-pass-2-failed-checks.txt"));
    // Without a check that failed, the second line ends after the reason.
    let repeat = context("write", &[]);
    let prompt = stage_prompt_in_pass("Goal.", "Done.", &stages, 1, Some(&repeat));
    assert_eq!(prompt, golden("loop-pass-2-no-failed-checks.txt"));
}

#[test]
fn a_stage_that_is_its_own_entry_reads_of_stage() {
    let stages = two_stages();
    let repeat = context("review", &[]);
    let prompt = stage_prompt_in_pass("Goal.", "Done.", &stages, 1, Some(&repeat));
    assert_eq!(prompt, golden("loop-pass-2-own-entry.txt"));
}

#[test]
fn a_stage_with_no_outputs_gets_the_lines_after_the_line_about_file_paths() {
    let stages = vec![stage("review", &[], Some("Review it."))];
    let repeat = RepeatContext {
        entry: "review".to_string(),
        ..context("review", &[])
    };
    let prompt = stage_prompt_in_pass("Goal.", "Done.", &stages, 0, Some(&repeat));
    let lines: Vec<&str> = prompt.lines().collect();
    let at = lines
        .iter()
        .position(|l| *l == "All file paths are relative to the project root.")
        .unwrap();
    assert!(
        lines[at + 1].starts_with("This is pass 2 of at most 4"),
        "{prompt}"
    );
    assert_eq!(lines[at + 3], "");
}

#[test]
fn the_lines_reach_a_prompt_that_has_references_and_a_value_is_not_read_again() {
    let mut stages = two_stages();
    stages[0].prompt = Some("Work on {run.topic}.".to_string());
    stages[0].template = Some(parse("Work on {run.topic}."));
    let mut params = BTreeMap::new();
    params.insert("topic".to_string(), "the {write.code} cache".to_string());
    let outputs = BTreeMap::new();
    let values = Values {
        params: &params,
        outputs: &outputs,
    };
    let repeat = context("write", &["a"]);
    let prompt =
        rendered_runner_prompt_in_pass("Goal.", "Done.", &stages, 0, &values, Some(&repeat));
    assert_eq!(
        prompt,
        format!("{}\n\n{RESULT_ENDING}", golden("loop-pass-2-reference.txt"))
    );
    assert_eq!(
        rendered_runner_prompt_in_pass("Goal.", "Done.", &stages, 0, &values, None),
        rendered_runner_prompt("Goal.", "Done.", &stages, 0, &values)
    );
}

#[test]
fn the_two_lines_of_the_longest_repeat_fit_in_the_margin() {
    let stages = two_stages();
    let name = "n".repeat(64);
    let ids: Vec<String> = (0..64)
        .map(|n| format!("{n:02}{}", "c".repeat(62)))
        .collect();
    let repeat = RepeatContext {
        pass: 20,
        max_iterations: 20,
        entry: name.clone(),
        tail: name,
        reason: Reason::OutputUnchanged,
        failed_checks: ids,
    };
    let with = stage_prompt_in_pass("g", "o", &stages, 0, Some(&repeat));
    let without = stage_prompt("g", "o", &stages, 0);
    assert!(with.len() - without.len() <= REPEAT_LINES_MAX_BYTES);
    assert_eq!(REPEAT_LINES_MAX_BYTES, 8192);
    assert_eq!(MAX_LOOP_PROMPT_BYTES, MAX_PROMPT_BYTES - 8192);
}

fn workflow_with_a_loop(prompt_bytes: usize) -> Workflow {
    let mut params = BTreeMap::new();
    params.insert(
        "goal".to_string(),
        Param {
            default: Some("Goal.".to_string()),
            ..Param::default()
        },
    );
    let mut stages = two_stages();
    stages[0].prompt = Some("p".repeat(prompt_bytes));
    stages[1].on_fail = Some(LoopRule {
        target: "write".to_string(),
        max_iterations: 3,
        on_exhausted: OnExhausted::Halt,
    });
    stages.push(stage("after", &[], Some(&"p".repeat(prompt_bytes))));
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
        stages,
    }
}

#[test]
fn a_stage_in_a_loop_body_keeps_its_prompt_under_the_limit_less_the_margin() {
    // Between the margin and the limit: fine for a stage outside a body, refused for one in a body.
    let size = MAX_PROMPT_BYTES - 2000;
    let error = prepare(workflow_with_a_loop(size), None, &BTreeMap::new()).unwrap_err();
    let UsageError::LoopPromptTooLarge { stage, bytes } = &error else {
        panic!("{error:?}");
    };
    assert_eq!(stage, "write");
    assert!(*bytes > MAX_LOOP_PROMPT_BYTES && *bytes <= MAX_PROMPT_BYTES);
    assert!(error.message().contains("94208"), "{}", error.message());
    // A prompt over the limit itself is refused with the loop limit too, since the stage is in a body.
    let error = prepare(
        workflow_with_a_loop(MAX_PROMPT_BYTES + 1),
        None,
        &BTreeMap::new(),
    )
    .unwrap_err();
    assert!(
        matches!(error, UsageError::LoopPromptTooLarge { .. }),
        "{error:?}"
    );
    // The stage after the body is held to the limit alone: it passes on its own with the same size.
    let mut outside = workflow_with_a_loop(10);
    outside.stages[2].prompt = Some("p".repeat(size));
    assert!(prepare(outside, None, &BTreeMap::new()).is_ok());
}

#[test]
fn a_workflow_with_a_loop_reports_its_bodies() {
    let mut workflow = workflow_with_a_loop(10);
    assert_eq!(workflow.loop_bodies(), vec![(0, 1)]);
    assert!(workflow.in_loop_body(0) && workflow.in_loop_body(1) && !workflow.in_loop_body(2));
    workflow.stages[1].on_fail = None;
    assert_eq!(workflow.loop_bodies(), vec![]);
}

// --- The run state -------------------------------------------------------------------------------------------------

fn run_with(stages: Vec<StageState>) -> Run {
    Run {
        run_id: "20261105-1230-abcde".to_string(),
        workflow: "t".to_string(),
        harness: "fake".to_string(),
        goal: "g".to_string(),
        status: RunStatus::Running,
        started_at: 1_793_881_800_000,
        finished_at: None,
        exit_code: None,
        stages,
        checks: BTreeMap::new(),
        owner: Owner {
            pid: 1,
            started: "1".to_string(),
        },
        session_group: None,
        scope: None,
        workflow_hash: None,
        output_hashes: BTreeMap::new(),
        resumed_from: None,
    }
}

fn state(name: &str, status: StageStatus, iteration: u32, passes: Vec<Pass>) -> StageState {
    StageState {
        name: name.to_string(),
        status,
        reported_outputs: Vec::new(),
        detail: None,
        iteration,
        passes,
        wait_ends_at: None,
    }
}

fn two_passes_of_a_stage() -> Run {
    let first = Pass {
        iteration: 1,
        status: StageStatus::Blocked(Reason::CheckFailed),
        detail: Some("Check `review-clean` failed.".to_string()),
    };
    run_with(vec![
        state(
            "write",
            StageStatus::Passed,
            2,
            vec![Pass {
                iteration: 1,
                status: StageStatus::Passed,
                detail: None,
            }],
        ),
        state("review", StageStatus::Running, 2, vec![first]),
        state("report", StageStatus::Pending, 1, Vec::new()),
    ])
}

#[test]
fn both_passes_of_a_stage_read_back_from_a_run_state() {
    let run = two_passes_of_a_stage();
    let text = run.to_text();
    let read = Run::from_text(&text).expect("the state reads");
    assert_eq!(read.stages, run.stages);
    let review = &read.stages[1];
    assert_eq!(review.iteration, 2);
    assert_eq!(
        review.passes[0].status,
        StageStatus::Blocked(Reason::CheckFailed)
    );
    assert_eq!(
        review.passes[0].detail.as_deref(),
        Some("Check `review-clean` failed.")
    );
    // A pass that passed has a null reason and a null detail, as the spec writes it.
    let json = run.to_json();
    let write = json.get("stages").unwrap().get("write").unwrap();
    let pass = &write.get("passes").unwrap().as_array().unwrap()[0];
    assert_eq!(pass.get("reason"), Some(&Json::Null));
    assert_eq!(pass.get("detail"), Some(&Json::Null));
    // A stage on its first pass writes neither key.
    let report = json.get("stages").unwrap().get("report").unwrap();
    assert!(report.get("iteration").is_none() && report.get("passes").is_none());
}

#[test]
fn a_state_with_no_iteration_reads_as_pass_one_with_no_passes() {
    let text = Run::to_text(&run_with(vec![state(
        "write",
        StageStatus::Passed,
        1,
        Vec::new(),
    )]));
    assert!(
        !text.contains("iteration") && !text.contains("passes"),
        "{text}"
    );
    let read = Run::from_text(&text).unwrap();
    assert_eq!(read.stages[0].iteration, 1);
    assert!(read.stages[0].passes.is_empty());
}

#[test]
fn a_damaged_iteration_or_pass_list_never_keeps_a_state_from_being_read() {
    let text = two_passes_of_a_stage().to_text();
    let damaged = text
        .replace("\"iteration\": 2", "\"iteration\": \"two\"")
        .replace("\"status\": \"blocked\"", "\"status\": \"odd\"");
    assert_ne!(damaged, text);
    let read = Run::from_text(&damaged).expect("still readable");
    assert_eq!(read.stages[1].iteration, 1);
    // The pass with the odd status is dropped, and the pass of the other stage is kept.
    assert!(read.stages[1].passes.is_empty());
    assert_eq!(read.stages[0].passes.len(), 1);
    // A pass number past what a loop can make reads as none too.
    let past = text
        .replace("\"iteration\": 2", "\"iteration\": 21")
        .replace("\"iteration\": 1,", "\"iteration\": 4294967295,");
    let read = Run::from_text(&past).expect("still readable");
    assert_eq!(read.stages[1].iteration, 1);
    assert!(read.stages.iter().all(|stage| stage.passes.is_empty()));
}

#[test]
fn a_stage_keeps_at_most_nineteen_earlier_passes() {
    let passes: Vec<Pass> = (1..=25)
        .map(|n| Pass {
            iteration: n,
            status: StageStatus::Passed,
            detail: None,
        })
        .collect();
    let run = run_with(vec![state("a", StageStatus::Running, 26, passes)]);
    let read = Run::from_text(&run.to_text()).unwrap();
    assert_eq!(read.stages[0].passes.len(), 19);
}

// --- The events ----------------------------------------------------------------------------------------------------

fn event(seq: u64, body: EventBody) -> Event {
    Event {
        seq,
        at_ms: 1_793_881_800_000,
        body,
    }
}

fn stage_event(name: &str, status: StageStatus, iteration: Option<u32>) -> EventBody {
    EventBody::StageState {
        stage: name.to_string(),
        status,
        iteration,
        wait_ends_at: None,
    }
}

fn repeat_event(iteration: u32) -> EventBody {
    EventBody::LoopRepeat {
        entry: "write".to_string(),
        tail: "review".to_string(),
        iteration,
        reason: Reason::CheckFailed,
    }
}

fn span() -> Vec<LoopSpan> {
    vec![LoopSpan {
        entry: "write".to_string(),
        tail: "review".to_string(),
    }]
}

fn log_of(bodies: Vec<EventBody>) -> Progress {
    let events: Vec<Event> = bodies
        .into_iter()
        .enumerate()
        .map(|(n, body)| event(n as u64 + 1, body))
        .collect();
    Progress::replay(&events)
}

/// The log of a run that has run both stages once and has not repeated: the tail is still running.
fn first_pass_events() -> Vec<EventBody> {
    vec![
        stage_event("write", StageStatus::Running, Some(1)),
        stage_event("write", StageStatus::Passed, Some(1)),
        stage_event("review", StageStatus::Running, Some(1)),
    ]
}

#[test]
fn a_loop_repeat_event_and_the_iteration_of_a_stage_event_round_trip_through_a_line() {
    for body in [
        repeat_event(2),
        stage_event("write", StageStatus::Running, Some(2)),
        stage_event("plain", StageStatus::Running, None),
    ] {
        let line = to_line(&event(7, body.clone()));
        assert_eq!(from_line(&line).unwrap().body, body, "{line}");
    }
    let line = to_line(&event(7, repeat_event(2)));
    assert_eq!(
        line,
        r#"{"at":"2026-11-05T12:30:00Z","entry":"write","iteration":2,"reason":"CHECK_FAILED","seq":7,"tail":"review","type":"loop_repeat"}"#
    );
    // A stage event with no iteration reads as before, and a repeat of pass 1 is no repeat.
    assert!(from_line(&line.replace("\"iteration\":2", "\"iteration\":1")).is_none());
}

#[test]
fn a_loop_repeat_sets_the_stages_of_the_body_back_to_pending_in_a_replay() {
    let mut bodies = first_pass_events();
    bodies.push(stage_event(
        "review",
        StageStatus::Blocked(Reason::CheckFailed),
        Some(1),
    ));
    bodies.push(repeat_event(2));
    let progress = log_of(bodies);
    assert_eq!(progress.status("write"), StageStatus::Pending);
    assert_eq!(progress.status("review"), StageStatus::Pending);
    assert_eq!(progress.iteration("write"), 2);
    assert_eq!(progress.repeats["review"], 1);
}

fn state_after_one_repeat(review: StageStatus) -> Progress {
    let first = Pass {
        iteration: 1,
        status: StageStatus::Blocked(Reason::CheckFailed),
        detail: None,
    };
    Progress::from_run(&run_with(vec![
        state(
            "write",
            StageStatus::Passed,
            2,
            vec![Pass {
                iteration: 1,
                status: StageStatus::Passed,
                detail: None,
            }],
        ),
        state("review", review, 2, vec![first]),
    ]))
}

#[test]
fn a_log_that_lags_the_state_by_one_repeat_is_given_the_blocked_event_the_repeat_and_the_new_pass()
{
    // The log stops after the tail started its first pass. The state has gone round once and the tail runs again.
    let log = log_of(first_pass_events());
    let to = state_after_one_repeat(StageStatus::Running);
    let bodies = missing_with_loops(&log, &to, &span());
    assert_eq!(
        bodies,
        vec![
            stage_event("review", StageStatus::Blocked(Reason::CheckFailed), Some(1)),
            repeat_event(2),
            stage_event("write", StageStatus::Running, Some(2)),
            stage_event("write", StageStatus::Passed, Some(2)),
            stage_event("review", StageStatus::Running, Some(2)),
        ]
    );
    // Applied, the events leave nothing missing.
    let mut caught_up = log;
    for body in &bodies {
        caught_up.apply(body);
    }
    assert_eq!(missing_with_loops(&caught_up, &to, &span()), vec![]);
}

#[test]
fn a_state_written_at_the_repeat_with_no_loop_repeat_logged_is_given_the_repeat_once() {
    // The log holds the blocked event of the tail, and the state holds the repeat with the body still pending.
    let mut bodies = first_pass_events();
    bodies.push(stage_event(
        "review",
        StageStatus::Blocked(Reason::CheckFailed),
        Some(1),
    ));
    let log = log_of(bodies);
    let first = Pass {
        iteration: 1,
        status: StageStatus::Blocked(Reason::CheckFailed),
        detail: None,
    };
    let to = Progress::from_run(&run_with(vec![
        state(
            "write",
            StageStatus::Pending,
            2,
            vec![Pass {
                iteration: 1,
                status: StageStatus::Passed,
                detail: None,
            }],
        ),
        state("review", StageStatus::Pending, 2, vec![first]),
    ]));
    assert_eq!(
        missing_with_loops(&log, &to, &span()),
        vec![repeat_event(2)]
    );
}

#[test]
fn a_log_that_has_the_repeat_is_given_nothing_for_it_again() {
    let mut bodies = first_pass_events();
    bodies.push(stage_event(
        "review",
        StageStatus::Blocked(Reason::CheckFailed),
        Some(1),
    ));
    bodies.push(repeat_event(2));
    bodies.push(stage_event("write", StageStatus::Running, Some(2)));
    let log = log_of(bodies);
    let to = state_after_one_repeat(StageStatus::Running);
    assert_eq!(
        missing_with_loops(&log, &to, &span()),
        vec![
            stage_event("write", StageStatus::Passed, Some(2)),
            stage_event("review", StageStatus::Running, Some(2)),
        ]
    );
}

#[test]
fn a_replay_never_adds_a_repeat_the_state_lacks() {
    let log = log_of(first_pass_events());
    let to = Progress::from_run(&run_with(vec![
        state("write", StageStatus::Passed, 1, Vec::new()),
        state("review", StageStatus::Running, 1, Vec::new()),
    ]));
    assert_eq!(missing_with_loops(&log, &to, &span()), vec![]);
    // `missing` is `missing_with_loops` with no loops, so a workflow with none is as it was.
    assert_eq!(missing(&log, &to), vec![]);
}

#[test]
fn a_stage_the_state_shows_pending_on_a_later_pass_gets_no_event() {
    // The state was written at the repeat, and the log knows no repeat: without the spans, the body is still pending.
    let mut bodies = first_pass_events();
    bodies.push(stage_event(
        "review",
        StageStatus::Blocked(Reason::CheckFailed),
        Some(1),
    ));
    let log = log_of(bodies);
    let first = Pass {
        iteration: 1,
        status: StageStatus::Blocked(Reason::CheckFailed),
        detail: None,
    };
    let to = Progress::from_run(&run_with(vec![
        state(
            "write",
            StageStatus::Pending,
            2,
            vec![Pass {
                iteration: 1,
                status: StageStatus::Passed,
                detail: None,
            }],
        ),
        state("review", StageStatus::Pending, 2, vec![first]),
    ]));
    assert_eq!(missing(&log, &to), vec![]);
}

#[test]
fn a_later_pass_that_no_span_covers_still_gets_its_iteration_and_is_caught_up_once() {
    let log = log_of(vec![
        stage_event("write", StageStatus::Running, Some(1)),
        stage_event("write", StageStatus::Passed, Some(1)),
    ]);
    let to = Progress::from_run(&run_with(vec![state(
        "write",
        StageStatus::Running,
        2,
        vec![Pass {
            iteration: 1,
            status: StageStatus::Passed,
            detail: None,
        }],
    )]));
    let bodies = missing(&log, &to);
    assert_eq!(
        bodies,
        vec![stage_event("write", StageStatus::Running, Some(2))]
    );
    let mut caught_up = log;
    for body in &bodies {
        caught_up.apply(body);
    }
    assert_eq!(missing(&caught_up, &to), vec![]);
}
