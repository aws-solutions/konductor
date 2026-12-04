// SPDX-License-Identifier: Apache-2.0
//! The events of a run: one for each stage change and one for the end of the run, in the order a follower reads them.
//!
//! The run state is the truth and the events are shown from it. [`missing`] is the one rule that ties them together: it
//! gives the events that take what a log already says to what a state says, so the same code writes the events of a
//! normal state write and completes a log that a crash cut short. This module does no IO.

use std::collections::BTreeMap;

use crate::json::{self, Json};
use crate::result::Reason;
use crate::run::{Run, RunStatus, StageStatus, HALTED_EXIT_CODE};
use crate::time::{format_timestamp, parse_timestamp};

/// The highest event number: the largest integer a JSON number carries exactly in a browser. A line above it is not an
/// event, so a hostile number cannot overflow the next one.
pub const MAX_SEQ: u64 = (1 << 53) - 1;

/// What happened. The stored form of each is one line of `events.jsonl` (see [`to_line`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EventBody {
    /// A stage changed. `status` is `Running`, `Passed` or `Blocked`, never `Pending`.
    StageState { stage: String, status: StageStatus },
    /// The run ended. `status` is `Passed` or `Halted`.
    RunFinished { status: RunStatus, exit_code: u8 },
}

/// An event with its number and time. `at_ms` is in whole seconds, as the stored line keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub seq: u64,
    pub at_ms: u64,
    pub body: EventBody,
}

/// What a log or a state says about a run: the last known status of each stage, and how the run ended.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Progress {
    /// A stage appears once, in the order it is first known. A replayed log has only the stages it names.
    pub stages: Vec<(String, StageStatus)>,
    pub finished: Option<(RunStatus, u8)>,
}

impl Progress {
    /// Every stage of the run, pending ones included, and the end of the run if it has ended.
    pub fn from_run(run: &Run) -> Progress {
        let finished = match run.status {
            RunStatus::Running => None,
            status => {
                let default = if status == RunStatus::Passed {
                    0
                } else {
                    HALTED_EXIT_CODE
                };
                Some((status, run.exit_code.unwrap_or(default)))
            }
        };
        Progress {
            stages: run
                .stages
                .iter()
                .map(|stage| (stage.name.clone(), stage.status))
                .collect(),
            finished,
        }
    }

    /// What the events say, applied in the order given. A map of stage names keeps the cost linear in the number of
    /// events, however many distinct names a log holds.
    pub fn replay<'a>(events: impl IntoIterator<Item = &'a Event>) -> Progress {
        let mut progress = Progress::default();
        let mut index: BTreeMap<&str, usize> = BTreeMap::new();
        for event in events {
            match &event.body {
                EventBody::StageState { stage, status } => match index.get(stage.as_str()) {
                    Some(&at) => progress.stages[at].1 = *status,
                    None => {
                        index.insert(stage, progress.stages.len());
                        progress.stages.push((stage.clone(), *status));
                    }
                },
                body => progress.apply(body),
            }
        }
        progress
    }

    pub fn apply(&mut self, body: &EventBody) {
        match body {
            EventBody::StageState { stage, status } => {
                match self.stages.iter_mut().find(|(name, _)| name == stage) {
                    Some(entry) => entry.1 = *status,
                    None => self.stages.push((stage.clone(), *status)),
                }
            }
            EventBody::RunFinished { status, exit_code } => {
                self.finished = Some((*status, *exit_code));
            }
        }
    }

    /// The status of a stage, `Pending` for one that is not known.
    pub fn status(&self, stage: &str) -> StageStatus {
        self.stages
            .iter()
            .find(|(name, _)| name == stage)
            .map_or(StageStatus::Pending, |(_, status)| *status)
    }

    /// The name of the stage that runs, if one does.
    pub fn running_stage(&self) -> Option<&str> {
        self.stages
            .iter()
            .find(|(_, status)| *status == StageStatus::Running)
            .map(|(name, _)| name.as_str())
    }
}

/// How far a stage has come: not started, started, ended.
fn rank(status: StageStatus) -> u8 {
    match status {
        StageStatus::Pending => 0,
        StageStatus::Running => 1,
        StageStatus::Passed | StageStatus::Blocked(_) => 2,
    }
}

/// The events that take `from` to `to`, in order: for each stage of `to` in run order, `running` and then its end,
/// then the end of the run. A stage that `to` has not started has no event. Nothing is given for a stage that `from`
/// has already taken as far or further than `to`, so a log that is ahead of the state is left as it is and never
/// corrected.
pub fn missing(from: &Progress, to: &Progress) -> Vec<EventBody> {
    let mut bodies = Vec::new();
    for (stage, target) in &to.stages {
        let known = rank(from.status(stage));
        let wanted = rank(*target);
        if wanted <= known {
            continue;
        }
        if known == 0 {
            bodies.push(EventBody::StageState {
                stage: stage.clone(),
                status: StageStatus::Running,
            });
        }
        if wanted == 2 {
            bodies.push(EventBody::StageState {
                stage: stage.clone(),
                status: *target,
            });
        }
    }
    if let (None, Some((status, exit_code))) = (from.finished, to.finished) {
        bodies.push(EventBody::RunFinished { status, exit_code });
    }
    bodies
}

/// The stored form of an event: one JSON object on one line, keys sorted, no trailing newline. The run id is not in it,
/// because the folder of the log is named after the run.
pub fn to_line(event: &Event) -> String {
    let mut object = Json::object();
    object.insert("at", Json::str(&format_timestamp(event.at_ms)));
    object.insert("seq", Json::Number(event.seq));
    match &event.body {
        EventBody::StageState { stage, status } => {
            object.insert("type", Json::str("stage_state"));
            object.insert("stage", Json::str(stage));
            object.insert("status", Json::str(status.as_str()));
            if let StageStatus::Blocked(reason) = status {
                object.insert("reason", Json::str(reason.as_str()));
            }
        }
        EventBody::RunFinished { status, exit_code } => {
            object.insert("type", Json::str("run_finished"));
            object.insert("status", Json::str(status.as_str()));
            object.insert("exit_code", Json::Number(u64::from(*exit_code)));
        }
    }
    object.compact()
}

/// The event in a stored line, or `None` for a line that is torn, of an unknown type or not shaped as [`to_line`]
/// writes it.
pub fn from_line(line: &str) -> Option<Event> {
    let root = json::parse(line).ok()?;
    let seq = root
        .get("seq")?
        .as_u64()
        .filter(|seq| (1..=MAX_SEQ).contains(seq))?;
    let at_ms = parse_timestamp(root.get("at")?.as_str()?)?;
    let status = root.get("status")?.as_str()?;
    let body = match root.get("type")?.as_str()? {
        "stage_state" => {
            let stage = root.get("stage")?.as_str().filter(|s| !s.is_empty())?;
            let status = match (status, root.get("reason")) {
                ("running", None) => StageStatus::Running,
                ("passed", None) => StageStatus::Passed,
                ("blocked", Some(reason)) => {
                    StageStatus::Blocked(Reason::from_code(reason.as_str()?)?)
                }
                _ => return None,
            };
            EventBody::StageState {
                stage: stage.to_string(),
                status,
            }
        }
        "run_finished" => {
            let status = match status {
                "passed" => RunStatus::Passed,
                "halted" => RunStatus::Halted,
                _ => return None,
            };
            let exit_code = u8::try_from(root.get("exit_code")?.as_u64()?).ok()?;
            EventBody::RunFinished { status, exit_code }
        }
        _ => return None,
    };
    Some(Event { seq, at_ms, body })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ports::Owner;
    use std::collections::BTreeMap;

    fn run(stages: &[(&str, StageStatus)], status: RunStatus, exit_code: Option<u8>) -> Run {
        Run {
            run_id: "20261024-0412-a7b3c".to_string(),
            workflow: "hello-plan".to_string(),
            harness: "fake".to_string(),
            goal: String::new(),
            status,
            started_at: 1_792_815_120_000,
            finished_at: exit_code.map(|_| 1_792_815_169_000),
            exit_code,
            stages: stages
                .iter()
                .map(|(name, status)| crate::run::StageState {
                    name: name.to_string(),
                    status: *status,
                    reported_outputs: Vec::new(),
                })
                .collect(),
            checks: BTreeMap::new(),
            owner: Owner {
                pid: 1,
                started: "s".to_string(),
            },
            session_group: None,
        }
    }

    fn stage(name: &str, status: StageStatus) -> EventBody {
        EventBody::StageState {
            stage: name.to_string(),
            status,
        }
    }

    fn numbered(bodies: Vec<EventBody>) -> Vec<Event> {
        bodies
            .into_iter()
            .zip(1u64..)
            .map(|(body, seq)| Event {
                seq,
                at_ms: 1_792_815_125_000,
                body,
            })
            .collect()
    }

    /// Run states that cover every stage status, a blocked stage with later pending ones, and both ends.
    fn states() -> Vec<Run> {
        use StageStatus::*;
        vec![
            run(
                &[("plan", Pending), ("implement", Pending)],
                RunStatus::Running,
                None,
            ),
            run(
                &[("plan", Running), ("implement", Pending)],
                RunStatus::Running,
                None,
            ),
            run(
                &[("plan", Passed), ("implement", Running)],
                RunStatus::Running,
                None,
            ),
            run(
                &[("plan", Passed), ("implement", Passed)],
                RunStatus::Passed,
                Some(0),
            ),
            run(
                &[
                    ("plan", Blocked(Reason::ResultMissing)),
                    ("implement", Pending),
                ],
                RunStatus::Halted,
                Some(1),
            ),
            run(
                &[("plan", Passed), ("implement", Blocked(Reason::Timeout))],
                RunStatus::Halted,
                Some(1),
            ),
        ]
    }

    #[test]
    fn missing_is_empty_when_the_log_and_the_state_agree() {
        for state in states() {
            let to = Progress::from_run(&state);
            let log = numbered(missing(&Progress::default(), &to));
            let from = Progress::replay(&log);
            assert_eq!(missing(&from, &to), Vec::<EventBody>::new(), "{state:?}");
        }
    }

    #[test]
    fn missing_gives_running_then_passed_for_a_stage_the_log_never_saw() {
        use StageStatus::*;
        let to = Progress::from_run(&run(
            &[("plan", Passed), ("implement", Pending)],
            RunStatus::Running,
            None,
        ));
        assert_eq!(
            missing(&Progress::default(), &to),
            [stage("plan", Running), stage("plan", Passed)]
        );
        // A stage the log saw running only needs its end.
        let from = Progress::replay(&numbered(vec![stage("plan", Running)]));
        assert_eq!(missing(&from, &to), [stage("plan", Passed)]);
    }

    #[test]
    fn missing_gives_blocked_with_its_reason_then_run_finished() {
        use StageStatus::*;
        let blocked = Blocked(Reason::ResultMissing);
        let to = Progress::from_run(&run(
            &[("plan", Passed), ("implement", blocked)],
            RunStatus::Halted,
            Some(1),
        ));
        let from = Progress::replay(&numbered(vec![
            stage("plan", Running),
            stage("plan", Passed),
            stage("implement", Running),
        ]));
        assert_eq!(
            missing(&from, &to),
            [
                stage("implement", blocked),
                EventBody::RunFinished {
                    status: RunStatus::Halted,
                    exit_code: 1
                }
            ]
        );
    }

    #[test]
    fn a_log_that_is_ahead_of_the_state_gives_nothing() {
        use StageStatus::*;
        let log = numbered(vec![
            stage("plan", Running),
            stage("plan", Passed),
            stage("implement", Running),
            stage("implement", Blocked(Reason::Timeout)),
            EventBody::RunFinished {
                status: RunStatus::Halted,
                exit_code: 1,
            },
        ]);
        let from = Progress::replay(&log);
        for behind in [
            run(
                &[("plan", Running), ("implement", Pending)],
                RunStatus::Running,
                None,
            ),
            run(
                &[("plan", Passed), ("implement", Running)],
                RunStatus::Running,
                None,
            ),
            // A state that disagrees on how a stage ended is not corrected either.
            run(
                &[("plan", Passed), ("implement", Passed)],
                RunStatus::Passed,
                Some(0),
            ),
        ] {
            assert_eq!(
                missing(&from, &Progress::from_run(&behind)),
                Vec::<EventBody>::new()
            );
        }
    }

    #[test]
    fn a_pending_stage_has_no_event() {
        use StageStatus::*;
        let to = Progress::from_run(&run(
            &[("plan", Pending), ("implement", Pending)],
            RunStatus::Running,
            None,
        ));
        assert_eq!(missing(&Progress::default(), &to), Vec::<EventBody>::new());
    }

    #[test]
    fn a_stored_line_reads_back_the_same() {
        let bodies = [
            stage("write", StageStatus::Running),
            stage("write", StageStatus::Passed),
            stage("write", StageStatus::Blocked(Reason::ResultMissing)),
            EventBody::RunFinished {
                status: RunStatus::Passed,
                exit_code: 0,
            },
            EventBody::RunFinished {
                status: RunStatus::Halted,
                exit_code: 1,
            },
        ];
        for body in bodies {
            let event = Event {
                seq: 7,
                at_ms: 1_792_815_125_000,
                body,
            };
            assert_eq!(from_line(&to_line(&event)), Some(event));
        }
        let blocked = Event {
            seq: 4,
            at_ms: parse_timestamp("2026-10-24T04:12:49Z").unwrap(),
            body: stage("write", StageStatus::Blocked(Reason::ResultMissing)),
        };
        assert_eq!(
            to_line(&blocked),
            r#"{"at":"2026-10-24T04:12:49Z","reason":"RESULT_MISSING","seq":4,"stage":"write","status":"blocked","type":"stage_state"}"#
        );
        let finished = Event {
            seq: 5,
            at_ms: blocked.at_ms,
            body: EventBody::RunFinished {
                status: RunStatus::Halted,
                exit_code: 1,
            },
        };
        assert_eq!(
            to_line(&finished),
            r#"{"at":"2026-10-24T04:12:49Z","exit_code":1,"seq":5,"status":"halted","type":"run_finished"}"#
        );
    }

    #[test]
    fn a_torn_unknown_or_malformed_line_is_not_an_event() {
        let good = r#"{"at":"2026-10-24T04:12:05Z","seq":1,"stage":"write","status":"running","type":"stage_state"}"#;
        assert!(from_line(good).is_some());
        let highest = good.replace(r#""seq":1"#, r#""seq":9007199254740991"#);
        assert_eq!(from_line(&highest).map(|e| e.seq), Some(MAX_SEQ));
        let bad = [
            &good[..good.len() - 9],
            "",
            "not json",
            r#"{"at":"2026-10-24T04:12:05Z","seq":1,"stage":"write","status":"running","type":"console"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","seq":1,"stage":"write","status":"pending","type":"stage_state"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","seq":1,"stage":"write","status":"blocked","type":"stage_state"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","reason":"TIMEOUT","seq":1,"stage":"write","status":"passed","type":"stage_state"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","reason":"NOPE","seq":1,"stage":"write","status":"blocked","type":"stage_state"}"#,
            r#"{"at":"2026-10-24 04:12:05","seq":1,"stage":"write","status":"running","type":"stage_state"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","seq":0,"stage":"write","status":"running","type":"stage_state"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","seq":9007199254740992,"stage":"write","status":"running","type":"stage_state"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","seq":18446744073709551615,"stage":"write","status":"running","type":"stage_state"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","seq":1,"stage":"","status":"running","type":"stage_state"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","seq":1,"status":"running","type":"stage_state"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","exit_code":1,"seq":5,"status":"running","type":"run_finished"}"#,
            r#"{"at":"2026-10-24T04:12:05Z","exit_code":300,"seq":5,"status":"halted","type":"run_finished"}"#,
        ];
        for line in bad {
            assert_eq!(from_line(line), None, "{line}");
        }
    }

    #[test]
    fn the_events_of_each_run_state_replay_to_that_state() {
        for state in states() {
            let to = Progress::from_run(&state);
            let replayed = Progress::replay(&numbered(missing(&Progress::default(), &to)));
            assert_eq!(replayed.finished, to.finished, "{state:?}");
            for (name, status) in &to.stages {
                assert_eq!(replayed.status(name), *status, "{name} of {state:?}");
            }
            // A pending stage has no event, so a replay does not know it.
            assert!(replayed
                .stages
                .iter()
                .all(|(_, s)| *s != StageStatus::Pending));
        }
    }
}
