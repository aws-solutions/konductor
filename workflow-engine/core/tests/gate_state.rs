// SPDX-License-Identifier: Apache-2.0
//! What a run that waits for a person is in the state, the events and the dead-owner rule. Nothing makes a run wait
//! in this build, so each test builds the state of one.

use std::collections::BTreeMap;

use workflow_core::events::{
    from_line, gate_names, missing, missing_with_loops, to_line, Event, EventBody, LoopSpan,
    Progress,
};
use workflow_core::ports::Owner;
use workflow_core::run::{Pass, Run, RunStatus, StageState, StageStatus};
use workflow_core::runner::end_abandoned;
use workflow_core::Reason;

/// When the wait of the gate ends: 2026-11-05T13:30:00Z, an hour after `START`.
const ENDS: u64 = 1_793_885_400_000;
const START: u64 = 1_793_881_800_000;

fn stage(name: &str, status: StageStatus, wait_ends_at: Option<u64>) -> StageState {
    StageState {
        name: name.to_string(),
        status,
        reported_outputs: Vec::new(),
        detail: None,
        iteration: 1,
        passes: Vec::new(),
        wait_ends_at,
    }
}

fn run_with(status: RunStatus, stages: Vec<StageState>) -> Run {
    Run {
        run_id: "20261105-1230-abcde".to_string(),
        workflow: "t".to_string(),
        harness: "fake".to_string(),
        goal: "g".to_string(),
        status,
        started_at: START,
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

fn waiting_run() -> Run {
    run_with(
        RunStatus::Waiting,
        vec![
            stage("write", StageStatus::Passed, None),
            stage("approve", StageStatus::Waiting, Some(ENDS)),
        ],
    )
}

fn event(seq: u64, body: EventBody) -> Event {
    Event {
        seq,
        at_ms: START,
        body,
    }
}

fn body(name: &str, status: StageStatus, wait_ends_at: Option<u64>) -> EventBody {
    EventBody::StageState {
        stage: name.to_string(),
        status,
        iteration: None,
        wait_ends_at,
    }
}

fn log_of(bodies: Vec<EventBody>) -> Progress {
    let events: Vec<Event> = bodies
        .into_iter()
        .enumerate()
        .map(|(n, body)| event(n as u64 + 1, body))
        .collect();
    Progress::replay(&events)
}

// --- The state -----------------------------------------------------------------------------------------------------

#[test]
fn a_state_with_a_waiting_stage_reads_back() {
    let run = waiting_run();
    let text = run.to_text();
    assert!(text.contains("\"status\": \"waiting\""), "{text}");
    assert!(
        text.contains("\"wait_ends_at\": \"2026-11-05T13:30:00Z\""),
        "{text}"
    );
    let read = Run::from_text(&text).unwrap();
    assert_eq!(read, run);
    assert_eq!(read.status, RunStatus::Waiting);
    assert!(read.status.is_live());
    assert_eq!(read.stages[1].wait_ends_at, Some(ENDS));
}

#[test]
fn a_stage_that_waited_keeps_the_end_of_its_wait_after_it_passes() {
    let mut run = waiting_run();
    run.stages[1].status = StageStatus::Passed;
    run.status = RunStatus::Running;
    let read = Run::from_text(&run.to_text()).unwrap();
    assert_eq!(read.stages[1].wait_ends_at, Some(ENDS));
    assert!(!RunStatus::Passed.is_live() && !RunStatus::Halted.is_live());
}

#[test]
fn a_wait_time_that_cannot_be_read_counts_as_none_and_a_waiting_stage_has_no_reason() {
    let text = waiting_run().to_text();
    let damaged = text.replace("2026-11-05T13:30:00Z", "tomorrow");
    let read = Run::from_text(&damaged).expect("still readable");
    assert_eq!(read.stages[1].wait_ends_at, None);
    // A `waiting` stage has no reason, so a state that gives one is not a state this build wrote.
    let altered = text.replacen(
        "\"wait_ends_at\"",
        "\"reason\": \"TIMEOUT\",\n      \"wait_ends_at\"",
        1,
    );
    assert!(Run::from_text(&altered).is_none());
}

#[test]
fn the_two_new_reasons_have_their_codes_and_only_a_rejection_repeats() {
    assert_eq!(Reason::from_code("REJECTED"), Some(Reason::Rejected));
    assert_eq!(Reason::from_code("NEEDS_PERSON"), Some(Reason::NeedsPerson));
    assert_eq!(Reason::Rejected.as_str(), "REJECTED");
    assert_eq!(Reason::NeedsPerson.as_str(), "NEEDS_PERSON");
    assert!(Reason::Rejected.repeats());
    assert!(!Reason::NeedsPerson.repeats());
    assert!(!Reason::Timeout.repeats() && !Reason::Stopped.repeats());
    let mut run = waiting_run();
    run.stages[1].status = StageStatus::Blocked(Reason::NeedsPerson);
    run.status = RunStatus::Halted;
    let read = Run::from_text(&run.to_text()).unwrap();
    assert_eq!(
        read.stages[1].status,
        StageStatus::Blocked(Reason::NeedsPerson)
    );
}

// --- The events ----------------------------------------------------------------------------------------------------

#[test]
fn a_waiting_event_round_trips_through_a_line_with_the_end_of_the_wait() {
    let waiting = body("approve", StageStatus::Waiting, Some(ENDS));
    let line = to_line(&event(3, waiting.clone()));
    assert_eq!(
        line,
        r#"{"at":"2026-11-05T12:30:00Z","seq":3,"stage":"approve","status":"waiting","type":"stage_state","wait_ends_at":"2026-11-05T13:30:00Z"}"#
    );
    assert_eq!(from_line(&line).unwrap().body, waiting);
    // Another status has no end of a wait, even in a line that gives one.
    let running = line.replace("\"waiting\"", "\"running\"");
    assert_eq!(
        from_line(&running).unwrap().body,
        body("approve", StageStatus::Running, None)
    );
}

#[test]
fn a_log_that_lags_by_one_event_is_given_the_waiting_event_with_no_running_event() {
    let to = Progress::from_run(&waiting_run());
    let log = log_of(vec![
        body("write", StageStatus::Running, None),
        body("write", StageStatus::Passed, None),
    ]);
    assert_eq!(
        missing(&log, &to),
        vec![body("approve", StageStatus::Waiting, Some(ENDS))]
    );
    // A log that has the event is not given it again.
    let caught_up = log_of(vec![
        body("write", StageStatus::Running, None),
        body("write", StageStatus::Passed, None),
        body("approve", StageStatus::Waiting, Some(ENDS)),
    ]);
    assert_eq!(missing(&caught_up, &to), vec![]);
}

#[test]
fn a_stage_that_waited_and_passed_is_given_waiting_then_passed() {
    let mut run = waiting_run();
    run.status = RunStatus::Running;
    run.stages[1].status = StageStatus::Passed;
    let to = Progress::from_run(&run);
    let from_waiting = log_of(vec![
        body("write", StageStatus::Running, None),
        body("write", StageStatus::Passed, None),
        body("approve", StageStatus::Waiting, Some(ENDS)),
    ]);
    assert_eq!(
        missing(&from_waiting, &to),
        vec![body("approve", StageStatus::Passed, None)]
    );
    let from_passed_write = log_of(vec![
        body("write", StageStatus::Running, None),
        body("write", StageStatus::Passed, None),
    ]);
    assert_eq!(
        missing(&from_passed_write, &to),
        vec![
            body("approve", StageStatus::Waiting, Some(ENDS)),
            body("approve", StageStatus::Passed, None),
        ]
    );
}

#[test]
fn a_stage_with_no_wait_is_given_running_and_passed_as_before() {
    let run = run_with(
        RunStatus::Running,
        vec![stage("write", StageStatus::Passed, None)],
    );
    assert_eq!(
        missing(&Progress::default(), &Progress::from_run(&run)),
        vec![
            body("write", StageStatus::Running, None),
            body("write", StageStatus::Passed, None),
        ]
    );
}

#[test]
fn a_replay_keeps_the_end_of_a_wait_until_a_loop_repeat_resets_the_stage() {
    let waited = log_of(vec![
        body("write", StageStatus::Passed, None),
        body("approve", StageStatus::Waiting, Some(ENDS)),
    ]);
    assert_eq!(waited.waits.get("approve"), Some(&ENDS));
    let repeated = log_of(vec![
        body("write", StageStatus::Passed, None),
        body("approve", StageStatus::Waiting, Some(ENDS)),
        body("approve", StageStatus::Blocked(Reason::Rejected), None),
        EventBody::LoopRepeat {
            entry: "write".to_string(),
            tail: "approve".to_string(),
            iteration: 2,
            reason: Reason::Rejected,
        },
    ]);
    assert!(repeated.waits.is_empty());
}

const GATE_TAIL: &str = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: write\n    agent: k-developer\n  - name: approve\n    human_review: Look.\n    on_fail: write\n";

#[test]
fn an_earlier_pass_of_a_gate_is_given_no_waiting_event() {
    let mut approve = stage("approve", StageStatus::Waiting, Some(ENDS));
    approve.iteration = 2;
    approve.passes = vec![Pass {
        iteration: 1,
        status: StageStatus::Blocked(Reason::Rejected),
        detail: None,
    }];
    let mut write = stage("write", StageStatus::Passed, None);
    write.iteration = 2;
    let to = Progress::from_run(&run_with(RunStatus::Waiting, vec![write, approve]))
        .with_gates(gate_names(GATE_TAIL));
    let spans = vec![LoopSpan {
        entry: "write".to_string(),
        tail: "approve".to_string(),
    }];
    let events = missing_with_loops(&Progress::default(), &to, &spans);
    let waits: Vec<_> = events
        .iter()
        .filter_map(|body| match body {
            EventBody::StageState {
                status: StageStatus::Waiting,
                iteration,
                ..
            } => Some(*iteration),
            _ => None,
        })
        .collect();
    assert_eq!(waits, vec![Some(2)], "{events:?}");
    // A gate logs no `running` event for any pass.
    assert!(
        !events.iter().any(|body| matches!(body,
            EventBody::StageState { stage, status: StageStatus::Running, .. } if stage == "approve")),
        "{events:?}"
    );
}

// --- A dead owner --------------------------------------------------------------------------------------------------

#[test]
fn the_sweep_blocks_the_waiting_stage_as_the_stage_that_was_running() {
    let mut run = waiting_run();
    end_abandoned(&mut run, START + 5_000);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(run.exit_code, Some(1));
    assert_eq!(
        run.stages[1].status,
        StageStatus::Blocked(Reason::SessionFailed)
    );
    assert_eq!(run.stages[0].status, StageStatus::Passed);
    // The end of the wait stays on the stage, as it does for any stage that has waited.
    assert_eq!(run.stages[1].wait_ends_at, Some(ENDS));
}

#[test]
fn a_gate_gets_no_running_event_whether_or_not_it_waited() {
    let text = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: write\n    agent: k-developer\n  - name: scripted\n    human_review: Look.\n  - name: both\n    human_review: Look.\n    human_input: What?\n  - name: ask\n    human_input: What?\n    agent: k-developer\n";
    assert_eq!(
        gate_names(text).into_iter().collect::<Vec<_>>(),
        ["both", "scripted"]
    );
    let run = run_with(
        RunStatus::Running,
        vec![
            stage("write", StageStatus::Passed, None),
            stage("scripted", StageStatus::Passed, None),
        ],
    );
    let to = Progress::from_run(&run).with_gates(gate_names(text));
    assert_eq!(
        missing(&Progress::default(), &to),
        vec![
            body("write", StageStatus::Running, None),
            body("write", StageStatus::Passed, None),
            body("scripted", StageStatus::Passed, None),
        ]
    );
}

#[test]
fn a_waiting_stage_with_no_end_of_a_wait_is_given_no_waiting_event() {
    // A state this build did not write: the stage waits and has no `wait_ends_at`. The log is left as it is.
    let mut run = waiting_run();
    run.stages[1].wait_ends_at = None;
    let to = Progress::from_run(&run).with_gates(["approve".to_string()].into());
    let log = log_of(vec![
        body("write", StageStatus::Running, None),
        body("write", StageStatus::Passed, None),
    ]);
    assert_eq!(missing(&log, &to), vec![]);
}

#[test]
fn a_gate_key_with_no_string_value_does_not_name_a_gate() {
    let text = "format: konductor/1\nstages:\n  - name: a\n    human_review: [x]\n  - name: b\n    human_input: 5\n";
    assert!(gate_names(text).is_empty());
}
