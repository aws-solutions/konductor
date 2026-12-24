// SPDX-License-Identifier: Apache-2.0
//! The events of a run: one for each stage change and one for the end of the run, in the order a follower reads them.
//!
//! The run state is the truth and the events are shown from it. [`missing`] is the one rule that ties them together: it
//! gives the events that take what a log already says to what a state says, so the same code writes the events of a
//! normal state write and completes a log that a crash cut short. A console event, a line that a session printed, is
//! shown to clients with the others but never stored, and this module holds the rules that clean such a line and the
//! tap that a session gives its lines to. The same rules clean the records of a stage's output file
//! ([`stage_file`]). It does no IO.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::json::{self, Json};
use crate::limits::{MAX_KEPT_FINAL_BYTES, MAX_SESSION_OUTPUT_BYTES, MAX_SESSION_STDERR_BYTES};
use crate::ports::SessionOutcome;
use crate::report::{is_key_char, looks_like_secret, NOT_SHOWN};
use crate::result::Reason;
use crate::run::{Pass, Run, RunStatus, StageStatus, HALTED_EXIT_CODE};
use crate::runner::keep_tail;
use crate::time::{format_timestamp, parse_timestamp};

/// The highest event number: the largest integer a JSON number carries exactly in a browser. A line above it is not an
/// event, so a hostile number cannot overflow the next one.
pub const MAX_SEQ: u64 = (1 << 53) - 1;

/// What happened. The stored form of each is one line of `events.jsonl` (see [`to_line`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EventBody {
    /// A stage changed. `status` is `Running`, `Waiting`, `Passed` or `Blocked`, never `Pending`. `iteration` is the
    /// pass of a stage in a loop body, from 1, and `None` for any other stage. `wait_ends_at` is when the wait of a
    /// gate ends, in milliseconds since the Unix epoch cut to the whole second, and is only on `Waiting`.
    StageState {
        stage: String,
        status: StageStatus,
        iteration: Option<u32>,
        wait_ends_at: Option<u64>,
    },
    /// A loop sent the run back from `tail` to `entry`. `iteration` is the number of the pass that starts, and `reason`
    /// is why the last pass of the tail failed. The stages from `entry` to `tail` are `pending` until each runs again.
    LoopRepeat {
        entry: String,
        tail: String,
        iteration: u32,
        reason: Reason,
    },
    /// The run ended. `status` is `Passed` or `Halted`.
    RunFinished { status: RunStatus, exit_code: u8 },
    /// A line a session printed. `n` counts the lines kept for the stage from 1. The log never holds one: [`to_line`]
    /// writes the form a client is served, and [`from_line`] refuses it.
    Console { stage: String, n: u64, text: String },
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
    /// The pass of each stage that is not on its first, by name. A stage that is not here is on pass 1.
    pub iterations: BTreeMap<String, u32>,
    /// The earlier passes of each stage that has any, by name. Only a state has them.
    pub passes: BTreeMap<String, Vec<Pass>>,
    /// How many `loop_repeat` events a log holds for each tail, by name. Only a log has them.
    pub repeats: BTreeMap<String, u32>,
    /// When the wait of each gate that has waited ends, by name, for its current pass, in milliseconds since the Unix
    /// epoch. A state keeps it once the gate has waited, and a log has it from the `waiting` event, until a
    /// `loop_repeat` resets the stage.
    pub waits: BTreeMap<String, u64>,
    /// The names of the gates of the workflow, which log `waiting`, `passed` or `blocked` and never `running`. Only a
    /// caller that has the workflow's text can give them: see [`gate_names`] and [`Progress::with_gates`].
    pub gates: std::collections::BTreeSet<String>,
}

impl Progress {
    /// Every stage of the run, pending ones included, and the end of the run if it has ended.
    pub fn from_run(run: &Run) -> Progress {
        let finished = match run.status {
            RunStatus::Running | RunStatus::Waiting => None,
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
            iterations: run
                .stages
                .iter()
                .filter(|stage| stage.iteration != 1)
                .map(|stage| (stage.name.clone(), stage.iteration))
                .collect(),
            passes: run
                .stages
                .iter()
                .filter(|stage| !stage.passes.is_empty())
                .map(|stage| (stage.name.clone(), stage.passes.clone()))
                .collect(),
            repeats: BTreeMap::new(),
            gates: Default::default(),
            waits: run
                .stages
                .iter()
                .filter_map(|stage| Some((stage.name.clone(), stage.wait_ends_at?)))
                .collect(),
        }
    }

    /// The progress with the names of the gates of the workflow, so a catch-up gives them no `running` event.
    pub fn with_gates(mut self, gates: std::collections::BTreeSet<String>) -> Progress {
        self.gates = gates;
        self
    }

    /// What the events say, applied in the order given. A map of stage names keeps the cost linear in the number of
    /// events, however many distinct names a log holds.
    pub fn replay<'a>(events: impl IntoIterator<Item = &'a Event>) -> Progress {
        let mut progress = Progress::default();
        let mut index: BTreeMap<&str, usize> = BTreeMap::new();
        for event in events {
            match &event.body {
                EventBody::StageState {
                    stage,
                    status,
                    iteration,
                    wait_ends_at,
                } => {
                    progress.set_wait(stage, *wait_ends_at);
                    match index.get(stage.as_str()) {
                        Some(&at) => progress.stages[at].1 = *status,
                        None => {
                            index.insert(stage, progress.stages.len());
                            progress.stages.push((stage.clone(), *status));
                        }
                    }
                    progress.set_iteration(stage, *iteration);
                }
                body => progress.apply(body),
            }
        }
        progress
    }

    pub fn apply(&mut self, body: &EventBody) {
        match body {
            EventBody::StageState {
                stage,
                status,
                iteration,
                wait_ends_at,
            } => {
                self.set_wait(stage, *wait_ends_at);
                match self.stages.iter_mut().find(|(name, _)| name == stage) {
                    Some(entry) => entry.1 = *status,
                    None => self.stages.push((stage.clone(), *status)),
                }
                self.set_iteration(stage, *iteration);
            }
            EventBody::LoopRepeat {
                entry,
                tail,
                iteration,
                ..
            } => {
                let at = |name: &str| self.stages.iter().position(|(stage, _)| stage == name);
                if let (Some(first), Some(last)) = (at(entry), at(tail)) {
                    for index in first..=last {
                        self.stages[index].1 = StageStatus::Pending;
                        let name = self.stages[index].0.clone();
                        self.waits.remove(&name);
                        self.set_iteration(&name, Some(*iteration));
                    }
                }
                *self.repeats.entry(tail.clone()).or_default() += 1;
            }
            EventBody::RunFinished { status, exit_code } => {
                self.finished = Some((*status, *exit_code));
            }
            // A line says nothing about the state of a stage.
            EventBody::Console { .. } => {}
        }
    }

    fn set_wait(&mut self, stage: &str, wait_ends_at: Option<u64>) {
        if let Some(ends) = wait_ends_at {
            self.waits.insert(stage.to_string(), ends);
        }
    }

    fn set_iteration(&mut self, stage: &str, iteration: Option<u32>) {
        match iteration {
            Some(n) if n != 1 => {
                self.iterations.insert(stage.to_string(), n);
            }
            Some(_) => {
                self.iterations.remove(stage);
            }
            None => {}
        }
    }

    /// The pass of a stage, 1 for one that is not known or has no other.
    pub fn iteration(&self, stage: &str) -> u32 {
        self.iterations.get(stage).copied().unwrap_or(1)
    }

    /// How far a stage has come, by pass and then by state: the order in which a log catches up with a state.
    fn position(&self, stage: &str) -> (u32, u8) {
        (self.iteration(stage), rank(self.status(stage)))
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

/// How far a stage has come: not started, started, waiting for a person, ended.
fn rank(status: StageStatus) -> u8 {
    match status {
        StageStatus::Pending => 0,
        StageStatus::Running => 1,
        StageStatus::Waiting => 2,
        StageStatus::Passed | StageStatus::Blocked(_) => 3,
    }
}

/// The first and last stage of a loop body, by name, in run order. A replay needs it because the state does not say
/// where a loop starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoopSpan {
    pub entry: String,
    pub tail: String,
}

/// The loops of a workflow text, read from its stages: each stage with a string `on_fail` that names itself or an
/// earlier stage is a tail, and the named stage its entry. A text that does not load gives none. It reads only the two
/// keys, so a kept copy of a workflow gives its loops without its prompt files. For a checked workflow it gives the
/// loops of [`crate::model::Workflow::loop_bodies`], by name, and the two must agree.
pub fn loop_spans(text: &str) -> Vec<LoopSpan> {
    use crate::yaml::{load, Node};
    let map = crate::source_map::SourceMap::new(text);
    let Some(Node::Map(root)) = load(text, &map).root else {
        return Vec::new();
    };
    let Some(Node::Seq(stages)) = root
        .entries
        .iter()
        .find(|e| e.key.text == "stages")
        .map(|e| &e.value)
    else {
        return Vec::new();
    };
    let field = |node: &Node, key: &str| match node {
        Node::Map(stage) => stage
            .entries
            .iter()
            .find(|e| e.key.text == key)
            .and_then(|e| match &e.value {
                Node::Scalar(value) if value.is_string() => Some(value.text.clone()),
                _ => None,
            }),
        _ => None,
    };
    let names: Vec<Option<String>> = stages
        .items
        .iter()
        .map(|node| field(node, "name"))
        .collect();
    let mut spans = Vec::new();
    for (index, node) in stages.items.iter().enumerate() {
        let (Some(tail), Some(target)) = (&names[index], field(node, "on_fail")) else {
            continue;
        };
        if names[..=index]
            .iter()
            .any(|name| name.as_deref() == Some(target.as_str()))
        {
            spans.push(LoopSpan {
                entry: target,
                tail: tail.clone(),
            });
        }
    }
    spans
}

/// The names of the gates of a workflow text: each stage with a string `human_review` or `human_input` and no `agent`.
/// A text that does not load gives none. Like [`loop_spans`], it reads a kept copy without its prompt files.
pub fn gate_names(text: &str) -> std::collections::BTreeSet<String> {
    use crate::yaml::{load, Node};
    let map = crate::source_map::SourceMap::new(text);
    let Some(Node::Map(root)) = load(text, &map).root else {
        return Default::default();
    };
    let Some(Node::Seq(stages)) = root
        .entries
        .iter()
        .find(|e| e.key.text == "stages")
        .map(|e| &e.value)
    else {
        return Default::default();
    };
    let mut names = std::collections::BTreeSet::new();
    for node in &stages.items {
        let Node::Map(stage) = node else { continue };
        let has = |key: &str| stage.entries.iter().any(|e| e.key.text == key);
        let has_text = |key: &str| {
            stage.entries.iter().any(|e| {
                e.key.text == key && matches!(&e.value, Node::Scalar(value) if value.is_string())
            })
        };
        let name = stage
            .entries
            .iter()
            .find(|e| e.key.text == "name")
            .and_then(|e| match &e.value {
                Node::Scalar(value) if value.is_string() => Some(value.text.clone()),
                _ => None,
            });
        if let (Some(name), false) = (name, has("agent")) {
            if has_text("human_review") || has_text("human_input") {
                names.insert(name);
            }
        }
    }
    names
}

/// A gate of a kept workflow, as a waiting stage of a run shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeptGate {
    pub kind: crate::model::GateKind,
    pub instruction: String,
    pub outcome: Option<String>,
    /// The questions of a `human_input`, or the one note file of a `human_review`, as output name and path in file order.
    pub outputs: Vec<(String, String)>,
}

/// The gates of a workflow text by stage name, read from the stages as [`gate_names`] reads them. A kept copy passed the
/// checks when the run started, so this reads the keys it needs and no more, and it needs no prompt file.
pub fn kept_gates(text: &str) -> BTreeMap<String, KeptGate> {
    use crate::model::GateKind;
    use crate::yaml::{load, Node};
    let map = crate::source_map::SourceMap::new(text);
    let mut found = BTreeMap::new();
    let Some(Node::Map(root)) = load(text, &map).root else {
        return found;
    };
    let Some(Node::Seq(stages)) = root
        .entries
        .iter()
        .find(|e| e.key.text == "stages")
        .map(|e| &e.value)
    else {
        return found;
    };
    for node in &stages.items {
        let Node::Map(stage) = node else { continue };
        let text_of = |key: &str| {
            stage
                .entries
                .iter()
                .find(|e| e.key.text == key)
                .and_then(|e| match &e.value {
                    Node::Scalar(value) if value.is_string() => Some(value.text.clone()),
                    _ => None,
                })
        };
        if stage.entries.iter().any(|e| e.key.text == "agent") {
            continue;
        }
        let Some(name) = text_of("name") else {
            continue;
        };
        let (kind, instruction) = match (text_of("human_review"), text_of("human_input")) {
            (Some(text), None) => (GateKind::Review, text),
            (None, Some(text)) => (GateKind::Input, text),
            _ => continue,
        };
        let outputs = stage
            .entries
            .iter()
            .find(|e| e.key.text == "outputs")
            .and_then(|e| match &e.value {
                Node::Map(outputs) => Some(
                    outputs
                        .entries
                        .iter()
                        .filter(|e| !e.duplicate)
                        .filter_map(|e| match &e.value {
                            Node::Scalar(path) if path.is_string() => {
                                Some((e.key.text.clone(), path.text.clone()))
                            }
                            _ => None,
                        })
                        .collect(),
                ),
                _ => None,
            })
            .unwrap_or_default();
        found.insert(
            name,
            KeptGate {
                kind,
                instruction,
                outcome: text_of("outcome"),
                outputs,
            },
        );
    }
    found
}

/// The events that take `from` to `to`, in order: for each stage of `to` in run order, `running` (a gate has none) and
/// then its end, then the end of the run. A stage that `to` has not started has no event. Nothing is given for a stage that `from`
/// has already taken as far or further than `to`, so a log that is ahead of the state is left as it is and never
/// corrected.
pub fn missing(from: &Progress, to: &Progress) -> Vec<EventBody> {
    missing_with_loops(from, to, &[])
}

/// [`missing`] for a workflow with loops, whose spans are `loops`. A stage is compared by pass and then by state. For
/// each repeat of a tail that `to` holds in the passes of the tail and `from` has no `loop_repeat` for, in order, it
/// gives the `blocked` event of the pass (with its `running` event when the log lacks it), then the `loop_repeat`
/// event. The events of the pass that `to` is in follow, as for any stage. A repeat that `to` lacks is never given.
///
/// shortcut: the log is taken to hold the events of every stage up to the tail's pass that closes, because the runner
/// appends after each state write, so it lags by one write. A log that lags by more is not rebuilt in order: the
/// earlier passes of the other stages are not given. Rebuild the whole history from the passes if a log can lag more.
pub fn missing_with_loops(from: &Progress, to: &Progress, loops: &[LoopSpan]) -> Vec<EventBody> {
    let mut bodies = Vec::new();
    let mut known = from.clone();
    let in_body = |stage: &str| {
        loops.iter().any(|span| {
            let at = |name: &str| to.stages.iter().position(|(stage, _)| stage == name);
            matches!((at(&span.entry), at(&span.tail), at(stage)),
                (Some(first), Some(last), Some(index)) if (first..=last).contains(&index))
        })
    };
    for span in loops {
        let logged = known.repeats.get(&span.tail).copied().unwrap_or(0) as usize;
        for pass in to.passes.get(&span.tail).into_iter().flatten().skip(logged) {
            let StageStatus::Blocked(reason) = pass.status else {
                continue;
            };
            let iteration = Some(pass.iteration);
            let position = known.position(&span.tail);
            let mut push = |known: &mut Progress, body: EventBody| {
                known.apply(&body);
                bodies.push(body);
            };
            if position < (pass.iteration, 1) && !to.gates.contains(&span.tail) {
                let running = EventBody::StageState {
                    stage: span.tail.clone(),
                    status: StageStatus::Running,
                    iteration,
                    wait_ends_at: None,
                };
                push(&mut known, running);
            }
            if known.position(&span.tail) < (pass.iteration, 3) {
                let blocked = EventBody::StageState {
                    stage: span.tail.clone(),
                    status: StageStatus::Blocked(reason),
                    iteration,
                    wait_ends_at: None,
                };
                push(&mut known, blocked);
            }
            let repeat = EventBody::LoopRepeat {
                entry: span.entry.clone(),
                tail: span.tail.clone(),
                iteration: pass.iteration + 1,
                reason,
            };
            push(&mut known, repeat);
        }
    }
    for (stage, target) in &to.stages {
        let at = known.position(stage);
        let wanted = (to.iteration(stage), rank(*target));
        // A stage that the state has not started on its pass has no event: no `pending` event is ever given.
        if wanted <= at || wanted.1 == 0 {
            continue;
        }
        // A pass past the first has its number even when no span names its loop, so the log can catch up to it.
        let iteration = (in_body(stage) || to.iteration(stage) != 1).then(|| to.iteration(stage));
        // A gate logs no `running`. One that waited logs `waiting`, and only the pass that the state is in gets it.
        let gate = to.gates.contains(stage);
        let waited = to.waits.get(stage).copied();
        let waiting = waited.is_some();
        // A stage that the state shows `pending` has not started its pass, so it has no event.
        if wanted.1 >= 1 && !gate && !waiting && at < (wanted.0, 1) {
            bodies.push(EventBody::StageState {
                stage: stage.clone(),
                status: StageStatus::Running,
                iteration,
                wait_ends_at: None,
            });
        }
        if waiting && at < (wanted.0, 2) {
            bodies.push(EventBody::StageState {
                stage: stage.clone(),
                status: StageStatus::Waiting,
                iteration,
                wait_ends_at: waited,
            });
        }
        if wanted.1 == 3 {
            bodies.push(EventBody::StageState {
                stage: stage.clone(),
                status: *target,
                iteration,
                wait_ends_at: None,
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
        EventBody::StageState {
            stage,
            status,
            iteration,
            wait_ends_at,
        } => {
            object.insert("type", Json::str("stage_state"));
            object.insert("stage", Json::str(stage));
            object.insert("status", Json::str(status.as_str()));
            if let Some(ends) = wait_ends_at {
                object.insert("wait_ends_at", Json::str(&format_timestamp(*ends)));
            }
            if let StageStatus::Blocked(reason) = status {
                object.insert("reason", Json::str(reason.as_str()));
            }
            if let Some(iteration) = iteration {
                object.insert("iteration", Json::Number(u64::from(*iteration)));
            }
        }
        EventBody::LoopRepeat {
            entry,
            tail,
            iteration,
            reason,
        } => {
            object.insert("type", Json::str("loop_repeat"));
            object.insert("entry", Json::str(entry));
            object.insert("tail", Json::str(tail));
            object.insert("iteration", Json::Number(u64::from(*iteration)));
            object.insert("reason", Json::str(reason.as_str()));
        }
        EventBody::RunFinished { status, exit_code } => {
            object.insert("type", Json::str("run_finished"));
            object.insert("status", Json::str(status.as_str()));
            object.insert("exit_code", Json::Number(u64::from(*exit_code)));
        }
        EventBody::Console { stage, n, text } => {
            object.insert("type", Json::str("console"));
            object.insert("stage", Json::str(stage));
            object.insert("n", Json::Number(*n));
            object.insert("text", Json::str(text));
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
    let body = match root.get("type")?.as_str()? {
        "stage_state" => {
            let stage = root.get("stage")?.as_str().filter(|s| !s.is_empty())?;
            let status = match (root.get("status")?.as_str()?, root.get("reason")) {
                ("running", None) => StageStatus::Running,
                ("waiting", None) => StageStatus::Waiting,
                ("passed", None) => StageStatus::Passed,
                ("blocked", Some(reason)) => {
                    StageStatus::Blocked(Reason::from_code(reason.as_str()?)?)
                }
                _ => return None,
            };
            // The end of a wait is on a `waiting` event only, and a time that cannot be read counts as none.
            let wait_ends_at = match status {
                StageStatus::Waiting => root
                    .get("wait_ends_at")
                    .and_then(Json::as_str)
                    .and_then(parse_timestamp),
                _ => None,
            };
            let iteration = root
                .get("iteration")
                .and_then(Json::as_u64)
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| *n >= 1);
            EventBody::StageState {
                stage: stage.to_string(),
                status,
                iteration,
                wait_ends_at,
            }
        }
        "loop_repeat" => {
            let name = |key: &str| {
                root.get(key)
                    .and_then(Json::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            };
            EventBody::LoopRepeat {
                entry: name("entry")?,
                tail: name("tail")?,
                iteration: u32::try_from(root.get("iteration")?.as_u64()?)
                    .ok()
                    .filter(|n| *n >= 2)?,
                reason: Reason::from_code(root.get("reason")?.as_str()?)?,
            }
        }
        "run_finished" => {
            let status = match root.get("status")?.as_str()? {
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

/// The most bytes of one console line, as UTF-8.
pub const MAX_CONSOLE_BYTES: usize = 8192;
/// The most console lines kept for a run.
pub const MAX_CONSOLE_LINES: usize = 1000;
/// How long the lines of a finished run are kept, from the time the keeper saw the run end.
pub const CONSOLE_KEEP_MS: u64 = 60_000;

/// The characters, besides white space, that end a token of console text: quote marks, `, ; ( ) [ ] { } < > = : |`, and
/// the characters that glue a secret to what is around it in a URL or an escaped string, `\ & @ # ~ ? % * $ ^`.
const TOKEN_ENDS: &str = "\"'`,;()[]{}<>=:|\\&@#~?%*$^";

/// The line a client may be shown: colour sequences gone, other control characters turned into spaces, each token that
/// may be a credential replaced by `(not shown)`, and at most [`MAX_CONSOLE_BYTES`] bytes. `None` for a line with
/// nothing left in it. The value of a secret is gone before the line is kept anywhere.
pub fn console_text(raw: &str) -> Option<String> {
    let text = redact_line(raw);
    let text = cut_line(&text, MAX_CONSOLE_BYTES).trim_end();
    (!text.trim().is_empty()).then(|| text.to_string())
}

/// The most bytes of the detail a blocked stage keeps, as UTF-8.
pub const MAX_DETAIL_BYTES: usize = 4096;

/// The detail a blocked stage keeps: each line cleaned as a console line is, the lines still apart, and at most
/// [`MAX_DETAIL_BYTES`] bytes. A format character or a line or paragraph separator reads `?`, so the text shows as it
/// is stored. `None` when nothing is left.
pub fn stage_detail(raw: &str) -> Option<String> {
    let lines: Vec<String> = raw
        .lines()
        .map(|line| {
            let clean: String = redact_line(line)
                .chars()
                .map(|c| {
                    if is_format(c) || matches!(c, '\u{2028}' | '\u{2029}') {
                        '?'
                    } else {
                        c
                    }
                })
                .collect();
            clean.trim_end().to_string()
        })
        .collect();
    let text = lines.join("\n");
    let text = cut_line(text.trim(), MAX_DETAIL_BYTES).trim_end();
    (!text.is_empty()).then(|| text.to_string())
}

/// Removes the escape sequences that start with `ESC [` (colour, cursor) or `ESC ]` (title, link), and a lone `ESC`.
fn strip_escapes(raw: &str) -> String {
    let mut clean = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.peek() {
                Some('[') => {
                    chars.next();
                    // A sequence ends with a character from `@` to `~`.
                    for end in chars.by_ref() {
                        if ('\u{40}'..='\u{7e}').contains(&end) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    // A title or a link ends with BEL or ESC and a backslash.
                    while let Some(end) = chars.next() {
                        if end == '\u{7}' {
                            break;
                        }
                        if end == '\u{1b}' {
                            chars.next_if_eq(&'\\');
                            break;
                        }
                    }
                }
                _ => {}
            },
            c => clean.push(c),
        }
    }
    clean
}

/// A Unicode format character (category Cf), such as a zero width space, which shows nothing and so can sit inside a
/// secret without changing how it reads.
fn is_format(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{600}'..='\u{605}' | '\u{61c}' | '\u{6dd}' | '\u{70f}' | '\u{180e}'
        | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2064}'
        | '\u{2066}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0001}'
        | '\u{e0020}'..='\u{e007f}')
}

/// Writes one token of console text to `out`, with the part that may be a credential replaced by `(not shown)`. The
/// part is what lies between the first and the last key character, so punctuation at either end stays. Control and
/// format characters inside it are left out of the test, so a NUL or a zero width space cannot hide a secret. With
/// `dotted`, a part with a full stop inside is hidden when any piece between its full stops looks like a secret, as in
/// `ya29.a0Af...` or the path of a webhook URL.
fn push_token(token: &str, dotted: bool, out: &mut String) {
    let first = token.char_indices().find(|(_, c)| is_key_char(*c));
    let last = token.char_indices().rev().find(|(_, c)| is_key_char(*c));
    let (Some((start, _)), Some((end, last_char))) = (first, last) else {
        out.push_str(token);
        return;
    };
    let end = end + last_char.len_utf8();
    let judged: String = token[start..end]
        .chars()
        .filter(|c| !c.is_control() && !is_format(*c))
        .collect();
    let secret = looks_like_secret(&judged)
        || (dotted && judged.contains('.') && judged.split('.').any(looks_like_secret));
    if secret {
        out.push_str(&token[..start]);
        out.push_str(NOT_SHOWN);
        out.push_str(&token[end..]);
    } else if token.chars().any(char::is_control) {
        // A control character is shown as a space, so each side of it is judged as the token it then reads as.
        for (at, piece) in token.split(char::is_control).enumerate() {
            if at > 0 {
                out.push(' ');
            }
            push_token(piece, dotted, out);
        }
    } else {
        out.push_str(token);
    }
}

/// Strips colour and other escape sequences, replaces each part of the text that may be a credential by `(not shown)`,
/// and turns the control characters that are left (a tab stays) into spaces.
///
/// A token ends at white space, a quote mark, or one of `, ; ( ) [ ] { } < > = : |` and `\ & @ # ~ ? % * $ ^`, so each
/// side of `key=value`, of `?key=value&other=1` and of `user:secret@host` is judged alone. A token is judged from its
/// first to its last key character, so a full stop or a bang after a secret does not hide it. A token with a full stop
/// inside, such as a file name, is never judged as a secret, and neither is a secret that is split over two lines. A
/// token of 20 or more letters, digits and `+ / _ -` that holds a digit and a letter is hidden even when it is an id or
/// a git hash, and a token with a `/` is hidden when it also mixes upper case, lower case and a digit: a line with
/// `/Users/jsmith/Documents/MyProject2/src` shows `(not shown)` for that path.
pub fn redact_line(raw: &str) -> String {
    redact(raw, false)
}

/// [`redact_line`], and with `dotted` also the rule of [`push_token`] for a token with a full stop inside.
fn redact(raw: &str, dotted: bool) -> String {
    let text = strip_escapes(raw);
    let mut out = String::with_capacity(text.len());
    let mut token = String::new();
    for c in text.chars() {
        if c.is_whitespace() || TOKEN_ENDS.contains(c) {
            push_token(&token, dotted, &mut out);
            token.clear();
            out.push(c);
        } else {
            token.push(c);
        }
    }
    push_token(&token, dotted, &mut out);
    out.chars()
        .map(|c| if c.is_control() && c != '\t' { ' ' } else { c })
        .collect()
}

/// The first `max` bytes of `text`, cut so that no character is split.
pub fn cut_line(text: &str, max: usize) -> &str {
    let mut end = max.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// [`redact_line`] for each line of `raw`, with its line ends kept, made stricter for text that is written to disk: the
/// value after a key name such as `password=` or `token:` is hidden ([`SECRET_KEYS`]), and so are the value of a
/// `NAME=value` whose name holds one (`PGPASSWORD=`), the user part and query values of a URL, a token with a full stop
/// inside when a piece of it looks like a key, and each line of a PEM block: the base64, blank and header lines after
/// a `-----BEGIN ` line, up to the first other line. Unlike
/// [`console_text`] it cuts nothing, so a token is judged whole however long its line is.
///
/// It is best effort. A short secret with no key name before it, a secret split over two lines, and a PEM body whose
/// `BEGIN` line is not in the text are judged by shape alone and may be kept.
pub fn clean_kept_text(raw: &str) -> String {
    let mut in_pem = false;
    raw.split('\n')
        .map(|line| {
            let (body, end) = match line.strip_suffix('\r') {
                Some(body) => (body, "\r"),
                None => (line, ""),
            };
            let marker = body.trim();
            in_pem &= is_pem_body(marker);
            let clean = if marker.starts_with("-----END ") {
                redact_line(body)
            } else if in_pem {
                if marker.is_empty() {
                    redact_line(body)
                } else {
                    NOT_SHOWN.to_string()
                }
            } else {
                in_pem = marker.starts_with("-----BEGIN ")
                    && marker.ends_with("-----")
                    && !marker.contains("-----END ");
                redact(
                    &hide_named_secrets(&hide_secret_assignments(&hide_url_secrets(body)), false),
                    true,
                )
            };
            clean + end
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// A line that can sit inside a PEM block: base64, blank, or a `Proc-Type:` or `DEK-Info:` header. Any other line ends
/// the block, so a `BEGIN` line with no `END` does not hide the rest of the text.
fn is_pem_body(line: &str) -> bool {
    line.starts_with("Proc-Type:")
        || line.starts_with("DEK-Info:")
        || line
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
}

/// Key names whose value [`hide_named_secrets`] hides when `=`, `:` or a space follows them.
const SECRET_KEYS: [&str; 10] = [
    "private_key",
    "password",
    "passwd",
    "token",
    "secret",
    "authorization",
    "api_key",
    "api-key",
    "apikey",
    "bearer",
];

/// Words that name how a credential is sent, so the word after them is the credential.
const AUTH_SCHEMES: [&str; 2] = ["basic", "bearer"];

/// Programs whose `-p` flag holds a password written right after it, as in `mysql -pHunter2`.
const ATTACHED_PASSWORD_PROGRAMS: [&str; 4] = ["mysql", "mysqldump", "mysqladmin", "mariadb"];

/// One line of what a tool was called on, with the secrets it names hidden and then [`clean_kept_text`] applied. A
/// value after a key name such as `password` or `token`, a `NAME=value` whose name holds one (`PGPASSWORD=`), the
/// user part of a URL and its query values are hidden, and for a `command` also the password of `-u user:password`
/// and of `mysql -pPassword`.
/// The shapes [`redact_line`] hides cannot catch these: a password reads like any word.
// shortcut: in a command a key name followed by a space hides the next word even in `grep token src`, and a value
// split by an unquoted `,`, `&` or `;` shows its tail; a parser per tool would not.
pub fn clean_tool_summary(text: &str, is_command: bool) -> String {
    let text = if is_command {
        hide_password_flags(text)
    } else {
        text.to_string()
    };
    clean_kept_text(&hide_named_secrets(
        &hide_secret_assignments(&hide_url_secrets(&text)),
        is_command,
    ))
}

/// Parts of a variable name that mark its value as a secret, as in `PGPASSWORD`, `MYSQL_PWD` or `GH_TOKEN`.
const SECRET_NAME_PARTS: [&str; 8] = [
    "password",
    "passwd",
    "_pwd",
    "token",
    "secret",
    "apikey",
    "api_key",
    "credential",
];

/// Hides the value of each `NAME=value` word whose name holds a part in [`SECRET_NAME_PARTS`], which a key name glued
/// to a prefix (`PGPASSWORD=`) never matches as a word of its own.
fn hide_secret_assignments(text: &str) -> String {
    text.split(' ')
        .map(|word| match word.split_once('=') {
            Some((name, value))
                if !value.is_empty()
                    && !NOT_SHOWN.starts_with(value)
                    && name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
                    && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    && SECRET_NAME_PARTS
                        .iter()
                        .any(|part| name.to_ascii_lowercase().contains(part)) =>
            {
                format!("{name}={NOT_SHOWN}")
            }
            _ => word.to_string(),
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_value_end(byte: u8) -> bool {
    byte.is_ascii_whitespace() || b"\"'&,;)]}".contains(&byte)
}

/// Hides the value after each key name in [`SECRET_KEYS`] (a space counts as `=` only when `space_counts`), a quoted
/// value up to its closing quote, and an `Authorization:` value up to the next quote.
fn hide_named_secrets(text: &str, space_counts: bool) -> String {
    let separators: &[u8] = if space_counts { b"=: " } else { b"=:" };
    let quote_end = |from: usize, quotes: &[u8]| {
        (from..text.len())
            .find(|&i| quotes.contains(&text.as_bytes()[i]))
            .unwrap_or(text.len())
    };
    let bytes = text.as_bytes();
    let lower = text.to_ascii_lowercase().into_bytes();
    let value_end = |from: usize| {
        (from..bytes.len())
            .find(|&i| is_value_end(bytes[i]))
            .unwrap_or(bytes.len())
    };
    let mut out = String::with_capacity(text.len());
    let (mut copied, mut at) = (0, 0);
    while at < bytes.len() {
        let starts_word = at == 0 || !bytes[at - 1].is_ascii_alphanumeric();
        let key = SECRET_KEYS.iter().find(|key| {
            lower[at..].starts_with(key.as_bytes())
                && !lower
                    .get(at + key.len())
                    .is_some_and(u8::is_ascii_alphanumeric)
        });
        let Some(key) = key.filter(|_| starts_word) else {
            at += 1;
            continue;
        };
        let after_key = at + key.len();
        let mut start = after_key;
        while start < bytes.len() && b"=: \"'".contains(&bytes[start]) {
            start += 1;
        }
        let separator = &bytes[after_key..start];
        if !separator.iter().any(|b| separators.contains(b)) || text[start..].starts_with(NOT_SHOWN)
        {
            at = start.max(at + 1);
            continue;
        }
        let quote = separator.last().filter(|b| b"\"'".contains(b)).copied();
        let mut end = match quote {
            Some(quote) => quote_end(start, &[quote]),
            None => value_end(start),
        };
        if *key == "authorization" && separator.iter().any(|b| b"=:".contains(b)) {
            // Any scheme (Bearer, token, Digest, AWS4-HMAC-SHA256) may follow, so the whole header value goes.
            let scheme_end = value_end(start);
            if bytes[start..scheme_end].iter().all(u8::is_ascii_alphabetic)
                && bytes.get(scheme_end) == Some(&b' ')
            {
                start = scheme_end + 1;
            }
            end = quote_end(start, b"\"'");
        } else if AUTH_SCHEMES
            .iter()
            .any(|scheme| lower[start..end] == *scheme.as_bytes())
        {
            start = end;
            while start < bytes.len() && bytes[start] == b' ' {
                start += 1;
            }
            end = value_end(start);
        }
        if end > start {
            out.push_str(&text[copied..start]);
            out.push_str(NOT_SHOWN);
            copied = end;
        }
        at = end.max(at + 1);
    }
    out.push_str(&text[copied..]);
    out
}

/// Hides the user part (`user:password@`) and each query value of every `scheme://` URL in `text`.
fn hide_url_secrets(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(scheme_end) = rest.find("://") {
        let host_start = scheme_end + 3;
        out.push_str(&rest[..host_start]);
        rest = &rest[host_start..];
        let url_end = rest
            .bytes()
            .position(|b| b.is_ascii_whitespace() || b"\"'".contains(&b))
            .unwrap_or(rest.len());
        let (url, after) = rest.split_at(url_end);
        // A password may hold an unencoded `/` or `#`, so a `user:` part may end at a later `@` before any query.
        let userinfo_end = url[..url.find('?').unwrap_or(url.len())]
            .rfind('@')
            .filter(|&at| url[..at].contains(':'));
        let host_end = userinfo_end
            .map(|at| at + url[at..].find(['/', '?', '#']).unwrap_or(url.len() - at))
            .unwrap_or_else(|| url.find(['/', '?', '#']).unwrap_or(url.len()));
        let (authority, path) = url.split_at(host_end);
        match authority.rfind('@') {
            Some(at) => {
                out.push_str(NOT_SHOWN);
                out.push_str(&authority[at..]);
            }
            None => out.push_str(authority),
        }
        match path.split_once('?') {
            Some((before, query)) => {
                let (query, fragment) = query
                    .split_once('#')
                    .map_or((query, None), |(q, f)| (q, Some(f)));
                out.push_str(before);
                out.push('?');
                let pairs: Vec<String> = query
                    .split('&')
                    .map(|pair| match pair.split_once('=') {
                        Some((key, value))
                            if !value.is_empty() && !NOT_SHOWN.starts_with(value) =>
                        {
                            format!("{key}={NOT_SHOWN}")
                        }
                        _ => pair.to_string(),
                    })
                    .collect();
                out.push_str(&pairs.join("&"));
                if let Some(fragment) = fragment {
                    out.push('#');
                    out.push_str(fragment);
                }
            }
            None => out.push_str(path),
        }
        rest = after;
    }
    out.push_str(rest);
    out
}

/// Hides the password of `-u user:password` and `--user user:password`, and of `-pPassword` for the programs in
/// [`ATTACHED_PASSWORD_PROGRAMS`]. `text` is one line whose words are split by single spaces.
fn hide_password_flags(text: &str) -> String {
    const USER_FLAGS: [&str; 4] = ["-u", "--user", "-U", "--proxy-user"];
    let mut attached = false;
    let mut words: Vec<String> = text.split(' ').map(str::to_string).collect();
    for at in 0..words.len() {
        // The program may come after `sudo`, `docker exec db` or `cd app &&`.
        let program = words[at].rsplit('/').next().unwrap_or("");
        attached |= ATTACHED_PASSWORD_PROGRAMS.contains(&program);
        if attached
            && words[at].len() > 2
            && words[at].starts_with("-p")
            && !words[at].starts_with("--")
        {
            words[at] = format!("-p{NOT_SHOWN}");
        }
        let after_flag = at > 0 && USER_FLAGS.contains(&words[at - 1].as_str());
        let (flag, value) = match USER_FLAGS
            .iter()
            .find_map(|flag| words[at].strip_prefix(flag).map(|value| (*flag, value)))
        {
            _ if after_flag => ("", words[at].as_str()),
            Some((flag, value)) if !flag.starts_with("--") => (flag, value),
            Some((flag, value)) => match value.strip_prefix('=') {
                Some(value) => (flag, value),
                None => continue,
            },
            None => continue,
        };
        if let Some((user, password)) = value.split_once(':') {
            let close = password.chars().last().filter(|c| user.starts_with(*c));
            let close = close.map(String::from).unwrap_or_default();
            let eq = if flag.starts_with("--") && !after_flag {
                "="
            } else {
                ""
            };
            words[at] = format!("{flag}{eq}{user}:{NOT_SHOWN}{close}");
        }
    }
    words.join(" ")
}

/// `text` from its first whole line on when the launcher `cut` its start, which may then lie inside a token that would
/// be judged in part. A cut text with no line end keeps nothing. A text that was not cut is kept as it is.
fn whole_lines(text: &str, cut: bool) -> &str {
    if !cut {
        return text;
    }
    text.split_once('\n').map_or("", |(_, rest)| rest)
}

/// The most bytes of the text of one record of a stage's output file.
pub const MAX_RECORD_BYTES: usize = MAX_CONSOLE_BYTES;

/// The records a session gave back, as JSON Lines of `{"kind": ..., "text": ...}`: what the session printed as it
/// ran (`out`, `tool`, `note`, `cut`, in order), then the final message (`final`), the tail of standard error
/// (`stderr`) and each harness note (`note`). Each text is cleaned with [`clean_kept_text`], which is best effort and
/// says what it may miss, and
/// then split into records of at most [`MAX_RECORD_BYTES`], so a split never breaks a token before it is judged. Only
/// the last [`MAX_KEPT_FINAL_BYTES`] of the cleaned final message are kept, after a `cut` record that says how many
/// bytes went. A final message or stderr tail whose start the launcher dropped loses its first line too
/// ([`whole_lines`]), after a `cut` record that says so. An empty text gives no record.
pub fn stage_records(outcome: &SessionOutcome) -> String {
    let mut lines = String::new();
    for record in &outcome.stream {
        push_records(
            &mut lines,
            record.kind.as_str(),
            &clean_kept_text(&record.text),
        );
    }
    if outcome.final_cut {
        push_records(
            &mut lines,
            "cut",
            &launcher_cut("final message", MAX_SESSION_OUTPUT_BYTES),
        );
    }
    let message = clean_kept_text(whole_lines(&outcome.final_message, outcome.final_cut));
    let kept = keep_tail(&message, MAX_KEPT_FINAL_BYTES);
    if kept.len() < message.len() {
        let dropped = message.len() - kept.len();
        push_records(
            &mut lines,
            "cut",
            &format!("The first {dropped} bytes of the final message were not kept."),
        );
    }
    push_records(&mut lines, "final", kept);
    if outcome.errors_cut {
        push_records(
            &mut lines,
            "cut",
            &launcher_cut("standard error", MAX_SESSION_STDERR_BYTES),
        );
    }
    push_records(
        &mut lines,
        "stderr",
        &clean_kept_text(whole_lines(&outcome.errors_tail, outcome.errors_cut)),
    );
    for note in &outcome.notes {
        push_records(&mut lines, "note", &clean_kept_text(note));
    }
    lines
}

/// A stage's output file: the rendered `prompt` the session was given (`prompt`), cleaned and split as the other
/// texts, then the [`stage_records`] of the session. Empty when the session gave back nothing, so such a stage keeps
/// no file.
pub fn stage_file(prompt: &str, outcome: &SessionOutcome) -> String {
    let session = stage_records(outcome);
    if session.is_empty() {
        return session;
    }
    let mut lines = String::new();
    push_records(&mut lines, "prompt", &clean_kept_text(prompt));
    lines + &session
}

/// Appends `text` to `lines` as records of `kind`, each of at most [`MAX_RECORD_BYTES`].
fn push_records(lines: &mut String, kind: &str, text: &str) {
    let mut rest = text;
    while !rest.is_empty() {
        let part = cut_line(rest, MAX_RECORD_BYTES);
        let mut record = Json::object();
        record.insert("kind", Json::str(kind));
        record.insert("text", Json::str(part));
        lines.push_str(&record.compact());
        lines.push('\n');
        rest = &rest[part.len()..];
    }
}

/// The text of the `cut` record for a `what` whose start the launcher dropped at about `cap` bytes.
fn launcher_cut(what: &str, cap: usize) -> String {
    format!(
        "The session wrote more {what} than the last {cap} bytes that were read, so its first line, or all of it, \
         was left out."
    )
}

/// Where the lines of one session go. It is made for one launch: the session's stage is fixed in it, and it is closed
/// when the launch returns, so a process that outlives its session and goes on printing gives no line to the stage
/// that follows.
#[derive(Clone)]
pub struct ConsoleTap {
    give: Arc<dyn Fn(&str) + Send + Sync>,
    closed: Arc<AtomicBool>,
}

impl ConsoleTap {
    pub fn new(give: Arc<dyn Fn(&str) + Send + Sync>) -> ConsoleTap {
        ConsoleTap {
            give,
            closed: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Gives one line, unless the tap is closed.
    pub fn line(&self, text: &str) {
        if !self.is_closed() {
            (self.give)(text);
        }
    }

    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
}

impl fmt::Debug for ConsoleTap {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ConsoleTap(closed: {})", self.is_closed())
    }
}

/// What a harness takes to hand the lines of its sessions on: it makes the tap of one stage's session. A harness that
/// has none gives its lines to no one.
#[derive(Clone)]
pub struct ConsoleTaps(Arc<dyn Fn(&str) -> ConsoleTap + Send + Sync>);

impl ConsoleTaps {
    pub fn new(make: Arc<dyn Fn(&str) -> ConsoleTap + Send + Sync>) -> ConsoleTaps {
        ConsoleTaps(make)
    }

    /// The tap for a session of `stage`.
    pub fn tap(&self, stage: &str) -> ConsoleTap {
        (self.0)(stage)
    }
}

impl fmt::Debug for ConsoleTaps {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ConsoleTaps")
    }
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
                    detail: None,
                    iteration: 1,
                    passes: Vec::new(),
                    wait_ends_at: None,
                })
                .collect(),
            checks: BTreeMap::new(),
            owner: Owner {
                pid: 1,
                started: "s".to_string(),
            },
            session_group: None,
            scope: None,
            workflow_hash: None,
            output_hashes: Default::default(),
            resumed_from: None,
        }
    }

    fn stage(name: &str, status: StageStatus) -> EventBody {
        EventBody::StageState {
            stage: name.to_string(),
            status,
            iteration: None,
            wait_ends_at: None,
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
    fn the_events_of_a_stop_name_the_reason() {
        use StageStatus::*;
        let stopped = Blocked(Reason::Stopped);
        let finished = EventBody::RunFinished {
            status: RunStatus::Halted,
            exit_code: 1,
        };
        // A stage that was running gives its end and the end of the run.
        let open = Progress::from_run(&run(
            &[("plan", Passed), ("implement", stopped)],
            RunStatus::Halted,
            Some(1),
        ));
        let from = Progress::replay(&numbered(vec![
            stage("plan", Running),
            stage("plan", Passed),
            stage("implement", Running),
        ]));
        assert_eq!(
            missing(&from, &open),
            [stage("implement", stopped), finished.clone()]
        );
        // A stage that was only next gives its start and its end together.
        let next = Progress::from_run(&run(
            &[("plan", Passed), ("implement", stopped)],
            RunStatus::Halted,
            Some(1),
        ));
        let from = Progress::replay(&numbered(vec![
            stage("plan", Running),
            stage("plan", Passed),
        ]));
        assert_eq!(
            missing(&from, &next),
            [
                stage("implement", Running),
                stage("implement", stopped),
                finished
            ]
        );
        // The stored line of the blocked stage carries the code, and reads back as the same event.
        let event = Event {
            seq: 3,
            at_ms: 1_792_815_125_000,
            body: stage("implement", stopped),
        };
        let line = to_line(&event);
        assert!(line.contains(r#""reason":"STOPPED""#), "{line}");
        assert_eq!(from_line(&line), Some(event));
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

    const HIDDEN: &str = "(not shown)";
    const AWS_KEY: &str = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

    #[test]
    fn a_stage_detail_keeps_its_lines_hides_secrets_and_drops_colour() {
        let raw = format!("check t: exit 1\r\n  \u{1b}[31mkey={AWS_KEY}\u{1b}[0m  \n  done\n\n");
        assert_eq!(
            stage_detail(&raw).as_deref(),
            Some("check t: exit 1\n  key=(not shown)\n  done")
        );
        assert_eq!(stage_detail(" \n\u{1b}[0m\n"), None);
    }

    #[test]
    fn a_stage_detail_shows_format_characters_and_separators_as_question_marks() {
        let raw = "a.md:\u{202e}gnp.exe\u{200b} not\u{2028}there\u{2029}";
        assert_eq!(
            stage_detail(raw).as_deref(),
            Some("a.md:?gnp.exe? not?there?")
        );
    }

    #[test]
    fn a_stage_detail_hides_a_secret_with_a_format_character_inside() {
        let raw = "key wJalrXUtnFEMI/K7MDE\u{200b}NG/bPxRfiCYEXAMPLEKEY";
        assert_eq!(stage_detail(raw).as_deref(), Some("key (not shown)"));
    }

    #[test]
    fn a_stage_detail_is_cut_to_its_cap_on_a_character_boundary() {
        let raw = format!("a{}", "é".repeat(3000));
        let kept = stage_detail(&raw).expect("a detail");
        assert_eq!(kept, format!("a{}", "é".repeat(2047)));
        assert!(kept.len() <= MAX_DETAIL_BYTES);
        assert_eq!(
            stage_detail(&"b".repeat(5000)).map(|d| d.len()),
            Some(MAX_DETAIL_BYTES)
        );
    }

    #[test]
    fn a_token_with_a_known_prefix_is_not_shown() {
        for (i, token) in [
            "AKIAIOSFODNN7EXAMPLE",
            "ASIAIOSFODNN7EXAMPLE",
            "asia1234567890abcdef",
            "ghp_x",
            "gho_x",
            "ghs_x",
            "github_pat_x",
            "xoxb-1",
            "xoxp-abc",
            "sk-abcdefghijklmnopqrst",
            "eyJhbGciOi",
        ]
        .into_iter()
        .enumerate()
        {
            assert_eq!(
                redact_line(token),
                HIDDEN,
                "token sample {i} should be redacted"
            );
            assert_eq!(
                redact_line(&format!("key {token}, ok")),
                format!("key {HIDDEN}, ok")
            );
        }
    }

    #[test]
    fn a_word_that_only_starts_like_a_credential_prefix_is_kept() {
        for line in [
            "Asia Pacific region, asiatic, xoxo, xox, xoxb, sk-learn, sk-, akia, AKIAsmall, sk-abcdefghijklmnopqr",
            "the asia-short name and xox-1 and Xoxo!",
            // The services write their prefixes in one letter case, so a word in another case is a word.
            "eyjafjallajokull and Eyjafjalla and EYJ and GHP_x and Gho_x and akiaxxxxxxxxxxxxxxxx",
        ] {
            assert_eq!(redact_line(line), line);
        }
    }

    #[test]
    fn a_secret_glued_to_other_characters_is_still_not_shown() {
        const SECRET: &str = "AbC123dEf456GhI789jKl012mNo";
        // Each character on either side, which is how a secret sits in a URL, a path or an escaped string.
        for glue in [
            '\\', '&', '@', '#', '~', '!', '?', '%', '*', '$', '^', '.', ',', ')', '/',
        ] {
            for line in [format!("{SECRET}{glue}"), format!("{glue}{SECRET}")] {
                let shown = redact_line(&line);
                assert!(!shown.contains("AbC123"), "{line}: {shown}");
                assert!(shown.contains(HIDDEN), "{line}: {shown}");
            }
        }
        for glue in ['\\', '&', '@', '#', '~', '?', '%', '*', '$', '^'] {
            let line = format!("a{glue}{SECRET}{glue}b");
            assert_eq!(redact_line(&line), format!("a{glue}{HIDDEN}{glue}b"));
        }
        for (line, shown) in [
            (
                format!(r#"{{\"token\":\"{SECRET}\"}}"#),
                format!(r#"{{\"token\":\"{HIDDEN}\"}}"#),
            ),
            (
                format!("https://h/p?key={SECRET}&x=1"),
                format!("https://h/p?key={HIDDEN}&x=1"),
            ),
            (
                format!("https://user:{SECRET}@host.example.com/repo.git"),
                format!("https://user:{HIDDEN}@host.example.com/repo.git"),
            ),
            (
                format!("the token is {SECRET}."),
                format!("the token is {HIDDEN}."),
            ),
            (format!("token {SECRET}!"), format!("token {HIDDEN}!")),
            (format!("tok={SECRET}#frag"), format!("tok={HIDDEN}#frag")),
            (
                r"-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj\n-----END PRIVATE KEY-----"
                    .to_string(),
                // The `n` of the literal `\n` before the key is glued to it and goes with it.
                format!(r"-----BEGIN PRIVATE KEY-----\{HIDDEN}\n-----END PRIVATE KEY-----"),
            ),
        ] {
            assert_eq!(redact_line(&line), shown);
        }
    }

    #[test]
    fn control_and_format_characters_inside_a_token_do_not_hide_it() {
        let wide = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b";
        for line in [
            "ghp_abc\0defghijklmnopqrstuvwxyz0123456789".to_string(),
            "g\u{200b}hp_abcdefghijklmnopqrstuvwxyz0123456789".to_string(),
            format!("{}\u{feff}{}", &wide[..20], &wide[20..]),
            format!("{}\u{7}{}", &wide[..20], &wide[20..]),
            "AKIA\u{202e}1234567890ABCDEF".to_string(),
        ] {
            let shown = redact_line(&line);
            assert_eq!(shown, HIDDEN, "{line:?}");
        }
        // The control characters that are not part of a secret are still spaces.
        assert_eq!(redact_line("a\0b\u{7}c"), "a b c");
    }

    #[test]
    fn cleaning_a_cleaned_line_changes_nothing() {
        for line in [
            "AKIA1234567890ABCDEF\u{1}.x",
            "a.\u{1}eyJ tail",
            "a\0b\u{7}c",
            "ghp_abc\0defghijklmnopqrstuvwxyz0123456789",
        ] {
            let once = redact_line(line);
            assert_eq!(redact_line(&once), once, "{line:?}");
            assert!(
                !once.contains("AKIA1234") && !once.contains("eyJ"),
                "{once:?}"
            );
        }
    }

    #[test]
    fn each_character_that_ends_a_token_ends_it() {
        const SECRET: &str = "AbC123dEf456GhI789jKl012mNo";
        // Written out, so that a character taken from the constant fails here.
        for end in "\"'`,;()[]{}<>=:|\\&@#~?%*$^".chars() {
            let line = format!("a{end}{SECRET}{end}b");
            assert_eq!(redact_line(&line), format!("a{end}{HIDDEN}{end}b"), "{end}");
        }
        for end in [' ', '\t', '\n', '\u{a0}', '\u{2003}'] {
            let line = format!("a{end}{SECRET}{end}b");
            assert_eq!(
                redact_line(&line),
                format!("a{}{HIDDEN}{}b", fix(end), fix(end)),
                "{end:?}"
            );
        }
        fn fix(c: char) -> char {
            if c.is_control() && c != '\t' {
                ' '
            } else {
                c
            }
        }
    }

    #[test]
    fn a_key_needs_a_digit_a_letter_and_its_own_characters() {
        // The plus, the underscore, the dash and the slash are key characters, so each can be the one that makes 20.
        for (i, key) in [
            "aaaaaaaaaa+bbbbbbbbb1",
            "aaaaaaaaaa_bbbbbbbbb1",
            "aaaaaaaaaa-bbbbbbbbb1",
            "aB1/aB1/aB1/aB1/aB1/",
        ]
        .into_iter()
        .enumerate()
        {
            assert_eq!(
                redact_line(key),
                HIDDEN,
                "key sample {i} should be redacted"
            );
        }
        // A base64 padding ends the token and is kept.
        assert_eq!(
            redact_line("aB3+aB3+aB3+aB3+aB3+aB3+=="),
            format!("{HIDDEN}==")
        );
        // Twenty digits are a number, and twenty letters are a word.
        for plain in [
            "12345678901234567890",
            "abcdefghijklmnopqrst",
            "a/b/c/d/e/f/g/h/i/j/1",
        ] {
            assert_eq!(redact_line(plain), plain, "{plain}");
        }
        // Any other character in the token makes it a name, a host or a sentence.
        assert_eq!(
            redact_line("aaaaaaaaaa.bbbbbbbbb1"),
            "aaaaaaaaaa.bbbbbbbbb1"
        );
        assert_eq!(
            redact_line("aaaaaaaaaa~bbbbbbbbb1"),
            "aaaaaaaaaa~bbbbbbbbb1"
        );
    }

    #[test]
    fn a_secret_that_straddles_the_cut_is_hidden_whole() {
        let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
        let line = format!("{}{key} after", " ".repeat(MAX_CONSOLE_BYTES - 12));
        let shown = console_text(&line).unwrap();
        assert!(shown.len() <= MAX_CONSOLE_BYTES);
        assert!(shown.contains(HIDDEN), "{shown}");
        assert!(!shown.contains(&key[..8]), "{shown}");
    }

    #[test]
    fn a_token_of_twenty_or_forty_key_characters_is_not_shown_and_one_less_is() {
        let twenty = format!("a1{}", "b".repeat(18));
        let nineteen = format!("a1{}", "b".repeat(17));
        assert_eq!(redact_line(&twenty), HIDDEN);
        assert_eq!(redact_line(&nineteen), nineteen);
        let forty = format!("a1{}", "b".repeat(38));
        assert_eq!(redact_line(&forty), HIDDEN);
        // Without a digit, 39 letters are a word and not a key.
        let letters = "b".repeat(39);
        assert_eq!(redact_line(&letters), letters);
        // The key alphabet is letters, digits and `+/=_-`: one more character outside it keeps the token.
        let dotted = format!("a1.{}", "b".repeat(30));
        assert_eq!(redact_line(&dotted), dotted);
    }

    #[test]
    fn a_sentence_and_a_short_path_are_kept() {
        for line in [
            "Writing the plan to PLAN.md now",
            "see src/lib.rs line 12",
            "Wrote 3 files in 12ms to src/lib.rs",
            "  indented\tand tabbed",
        ] {
            assert_eq!(redact_line(line), line);
        }
    }

    #[test]
    fn a_line_with_a_path_a_url_and_done_passes_unchanged() {
        let words = vec!["word"; 20].join(" ");
        let line = format!("{words} src/lib.rs https://x.y/z Done! **bold**");
        assert_eq!(redact_line(&line), line);
        let secrets = format!(
            "{AWS_KEY} ghp_abcdefghijklmnopqrstuvwxyz0123456789 {}",
            "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b"
        );
        assert_eq!(redact_line(&secrets), format!("{HIDDEN} {HIDDEN} {HIDDEN}"));
    }

    #[test]
    fn a_corpus_of_secrets_is_replaced_and_a_corpus_of_plain_text_is_kept() {
        let secrets = [
            AWS_KEY,
            "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
            "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
            "4f9a8c7d6e5b4a3f2e1d0c9b8a7f6e5d",
            "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj",
        ];
        for (i, secret) in secrets.iter().enumerate() {
            assert_eq!(
                redact_line(secret),
                HIDDEN,
                "secret sample {i} should be redacted"
            );
        }
        assert_eq!(
            redact_line("Authorization: Bearer 4f9a8c7d6e5b4a3f2e1d0c9b8a7f6e5d"),
            format!("Authorization: Bearer {HIDDEN}")
        );
        let plain = [
            "src/lib.rs",
            "https://x.y/z",
            "Done!",
            "20261024-0412-a7b3c",
            "workflows-1c-decisions.md",
            "/home/smkrol/workspaces/Konductor/worktrees/workflow-prototype",
            "workflow-engine/adapters/src/canvas/events",
            "/tmp/run-20261024/stage1",
            "docs/design/workflows-1c-decisions",
            "----------------------------------------",
        ];
        for line in plain {
            assert_eq!(redact_line(line), line, "{line}");
        }
        // A dotless word of 20 characters with a digit and a letter is hidden: the known cost of the rule.
        assert_eq!(redact_line("workflows-1c-decisions"), HIDDEN);
    }

    /// The documented cost of the rule: an id with no dot that is 20 or more key characters with a digit and a letter
    /// is hidden like a key, and so is a path with a `/` that also mixes upper case, lower case and a digit, because a
    /// real secret has the same shape. A path in one case, or with a dot, is kept.
    #[test]
    fn a_long_path_or_id_that_mixes_case_and_digits_is_hidden_like_a_key() {
        assert_eq!(
            redact_line("Reading /Users/jsmith/Documents/MyProject2/src"),
            format!("Reading {HIDDEN}")
        );
        assert_eq!(
            redact_line("id 123e4567-e89b-12d3-a456-426614174000 done"),
            format!("id {HIDDEN} done")
        );
        assert_eq!(
            redact_line("Reading /users/jsmith/documents/myproject2/src.rs"),
            "Reading /users/jsmith/documents/myproject2/src.rs"
        );
    }

    #[test]
    fn each_token_of_a_key_value_pair_is_judged_alone() {
        assert_eq!(
            redact_line("AWS_KEY=AKIA1234567890ABCDEF"),
            format!("AWS_KEY={HIDDEN}")
        );
        assert_eq!(
            redact_line(r#"{"token":"ghp_abc","user":"me"}"#),
            format!(r#"{{"token":"{HIDDEN}","user":"me"}}"#)
        );
        assert_eq!(redact_line("a|b;c(d)"), "a|b;c(d)");
    }

    #[test]
    fn a_line_is_cut_at_8192_bytes_on_a_character_boundary() {
        let text = "a".repeat(8191) + "\u{1F600}";
        let cut = cut_line(&text, MAX_CONSOLE_BYTES);
        assert_eq!(cut.len(), 8191);
        let exact = "a".repeat(8192);
        assert_eq!(cut_line(&exact, MAX_CONSOLE_BYTES).len(), 8192);
        let over = "a".repeat(8193);
        assert_eq!(cut_line(&over, MAX_CONSOLE_BYTES).len(), 8192);
        assert_eq!(cut_line("\u{1F600}", 3), "");
        assert_eq!(cut_line("short", MAX_CONSOLE_BYTES), "short");
        // The cut comes after redaction, so a line of 9000 plain characters is 8192 bytes of the line.
        let long = format!("{} tail", "word ".repeat(2000));
        assert_eq!(console_text(&long).unwrap().len(), 8192);
    }

    #[test]
    fn a_secret_in_a_stream_record_reads_not_shown_in_the_stage_file() {
        let key = "sk9f8e7d6c5b4a3f2e1d0c9b8a7z6y5x4w3v2u1";
        let mut kept = outcome("", "", &[]);
        kept.stream = vec![crate::ports::StreamRecord {
            kind: crate::ports::StreamKind::Out,
            text: format!("the key is {key}"),
        }];
        let file = stage_records(&kept);
        assert!(
            !file.contains(&key[..6]) && file.contains("the key is (not shown)"),
            "{file}"
        );
    }

    #[test]
    fn kept_text_hides_a_token_with_a_full_stop_and_a_webhook_url_path() {
        let token = "ya29.a0AfH6SMBxQ7kLm2nPq9rStUvWx3YzAbCdEfGhIjKl0123456789";
        assert_eq!(
            clean_kept_text(&format!("use {token} now")),
            format!("use {HIDDEN} now")
        );
        let hook = concat!(
            "https://hooks.sl",
            "ack.com/services/T01234567/B0456789A/abcdEFGH1234ijklMNOP5678"
        );
        let kept = clean_kept_text(&format!("post to {hook}"));
        assert!(!kept.contains("abcdEFGH1234"), "{kept}");
        assert!(kept.starts_with("post to https:"), "{kept}");
        // The console keeps a dotted token as it is.
        assert_eq!(
            redact_line(&format!("use {token} now")),
            format!("use {token} now")
        );
    }

    #[test]
    fn kept_text_keeps_a_file_name_a_version_and_a_host() {
        let line = "see workflow-engine/core/src/events.rs in 1.100.0 on hooks.slack.com";
        assert_eq!(clean_kept_text(line), line);
    }

    #[test]
    fn kept_text_hides_the_value_after_a_key_name() {
        assert_eq!(
            clean_kept_text("password=hunter2 api_key: s3cr3t DB_PASSWORD=abc"),
            format!("password={HIDDEN} api_key: {HIDDEN} DB_PASSWORD={HIDDEN}")
        );
        assert_eq!(
            clean_kept_text("Authorization: Bearer xyz"),
            format!("Authorization: Bearer {HIDDEN}")
        );
        // Without `=` or `:` after it, a key name is a word like any other.
        assert_eq!(clean_kept_text("the token expired"), "the token expired");
    }

    #[test]
    fn kept_text_hides_url_userinfo_and_glued_names_and_is_stable() {
        for (raw, want) in [
            (
                "connect to postgres://admin:hunter2@db:5432/app",
                "connect to postgres://(not shown)@db:5432/app",
            ),
            (
                "PGPASSWORD=hunter2 psql -h db",
                "PGPASSWORD=(not shown) psql -h db",
            ),
            ("MYSQL_PWD=hunter2 mysql", "MYSQL_PWD=(not shown) mysql"),
            (
                "https://x.test/a?token=abc123",
                "https://x.test/a?token=(not shown)",
            ),
        ] {
            let once = clean_kept_text(raw);
            assert_eq!(once, want, "{raw}");
            assert_eq!(clean_kept_text(&once), once, "twice: {raw}");
        }
    }

    #[test]
    fn kept_text_hides_a_private_key_json_value_whole() {
        let key_file = r#"{"private_key": "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\nagpfmJ\n-----END PRIVATE KEY-----\n", "type": "service_account"}"#;
        let kept = clean_kept_text(key_file);
        assert!(!kept.contains("agpfmJ"), "{kept}");
        assert!(kept.contains(r#""type": "service_account""#), "{kept}");
    }

    #[test]
    fn kept_text_hides_each_line_of_a_pem_body() {
        let pem = "before\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\nagpfmJ\r\n\n-----END PRIVATE KEY-----\nafter";
        assert_eq!(
            clean_kept_text(pem),
            format!(
                "before\n-----BEGIN PRIVATE KEY-----\n{HIDDEN}\n{HIDDEN}\r\n\n-----END PRIVATE KEY-----\nafter"
            )
        );
    }

    #[test]
    fn a_pem_begin_line_hides_only_base64_lines_after_it() {
        let one_line = "-----BEGIN PRIVATE KEY----- MIIEvQ agpfmJ -----END PRIVATE KEY-----\nnext line is fine";
        assert!(clean_kept_text(one_line).ends_with("\nnext line is fine"));
        let no_end = "-----BEGIN CERTIFICATE-----\nand then the base64 body.";
        assert_eq!(clean_kept_text(no_end), no_end);
        let pem = "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n\nMIIEvQIBADANBgkq\nagpfmJ\n-----END RSA PRIVATE KEY-----\nafter";
        assert!(!clean_kept_text(pem).contains("agpfmJ"));
        assert!(clean_kept_text(pem).ends_with("-----END RSA PRIVATE KEY-----\nafter"));
    }

    #[test]
    fn the_end_line_ends_a_pem_block_so_a_word_after_it_is_kept() {
        let pem =
            "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\n-----END PRIVATE KEY-----\nabcdef";
        assert_eq!(
            clean_kept_text(pem),
            format!("-----BEGIN PRIVATE KEY-----\n{HIDDEN}\n-----END PRIVATE KEY-----\nabcdef")
        );
        // A BEGIN and an END on one line start no block, so a base64-like word after them is kept.
        let one_line = "-----BEGIN PRIVATE KEY----- MIIEvQ -----END PRIVATE KEY-----\nabcdef";
        assert!(clean_kept_text(one_line).ends_with("\nabcdef"));
    }

    fn outcome(final_message: &str, errors_tail: &str, notes: &[&str]) -> SessionOutcome {
        SessionOutcome {
            end: crate::ports::SessionEnd::Exited(0),
            final_message: final_message.to_string(),
            errors_tail: errors_tail.to_string(),
            notes: notes.iter().map(|n| n.to_string()).collect(),
            stream: Vec::new(),
            turn_outputs: Vec::new(),
            final_cut: false,
            errors_cut: false,
        }
    }

    #[test]
    fn a_final_message_near_the_cap_keeps_its_first_line_unless_the_launcher_cut_it() {
        let cap = MAX_SESSION_OUTPUT_BYTES;
        // A whole text near the cap, such as a Claude result, is not taken for a cut one.
        for len in [cap - 4, cap - 3, cap - 2, cap, cap + 1] {
            let message = format!("first\n{}", "x".repeat(len - 6));
            assert_eq!(message.len(), len);
            let whole = records(&stage_records(&outcome(&message, "", &[])));
            let expected = &message[len.saturating_sub(MAX_KEPT_FINAL_BYTES)..];
            assert_eq!(text_of(&whole, "final"), expected, "{len}");
            let cut = records(&stage_records(&cut_by_launcher(&message, "")));
            assert!(text_of(&cut, "final").starts_with("xxx"), "{len}");
            assert!(
                text_of(&cut, "cut").contains("so its first line, or all of it, was left out"),
                "{len}"
            );
        }
    }

    #[test]
    fn a_character_across_byte_8192_stays_whole_in_its_record() {
        let message = format!(
            "{}\u{1f600}{}",
            "a".repeat(MAX_RECORD_BYTES - 2),
            "b".repeat(10)
        );
        let kept = records(&stage_records(&outcome(&message, "", &[])));
        assert_eq!(kept.len(), 2, "{kept:?}");
        assert_eq!(kept[0].1.len(), MAX_RECORD_BYTES - 2);
        assert!(kept[1].1.starts_with('\u{1f600}'));
        assert_eq!(text_of(&kept, "final"), message);
    }

    #[test]
    fn a_character_across_the_mebibyte_cut_is_dropped_whole_and_counted() {
        // The cut falls 2 bytes into the 4-byte character.
        let message = format!(
            "{}\u{1f600}{}",
            "a".repeat(8),
            "b".repeat(MAX_KEPT_FINAL_BYTES - 2)
        );
        let kept = records(&stage_records(&outcome(&message, "", &[])));
        let final_text = text_of(&kept, "final");
        assert!(final_text.starts_with('b'));
        assert_eq!(final_text.len(), MAX_KEPT_FINAL_BYTES - 2);
        let dropped = message.len() - final_text.len();
        assert_eq!(
            text_of(&kept, "cut"),
            format!("The first {dropped} bytes of the final message were not kept.")
        );
    }

    #[test]
    fn a_one_line_final_message_of_a_mebibyte_is_kept_whole_unless_the_launcher_cut_it() {
        let message = "x".repeat(MAX_KEPT_FINAL_BYTES);
        let whole = records(&stage_records(&outcome(&message, "", &[])));
        assert_eq!(whole.len(), MAX_KEPT_FINAL_BYTES / MAX_RECORD_BYTES);
        assert_eq!(text_of(&whole, "final"), message);
        assert_eq!(text_of(&whole, "cut"), "");
        let cut = records(&stage_records(&cut_by_launcher(&message, "")));
        assert_eq!(text_of(&cut, "final"), "");
        assert_eq!(
            text_of(&cut, "cut"),
            launcher_cut("final message", MAX_SESSION_OUTPUT_BYTES)
        );
    }

    /// An outcome whose final message and stderr tail, each when not empty, the launcher cut at their start.
    fn cut_by_launcher(final_message: &str, errors_tail: &str) -> SessionOutcome {
        SessionOutcome {
            final_cut: !final_message.is_empty(),
            errors_cut: !errors_tail.is_empty(),
            ..outcome(final_message, errors_tail, &[])
        }
    }

    /// The records of a stage file, as (kind, text) pairs.
    fn records(lines: &str) -> Vec<(String, String)> {
        lines
            .lines()
            .map(|line| {
                let record = json::parse(line).unwrap();
                let field = |key| record.get(key).unwrap().as_str().unwrap().to_string();
                (field("kind"), field("text"))
            })
            .collect()
    }

    /// The text of every record of `kind`, joined.
    fn text_of(records: &[(String, String)], kind: &str) -> String {
        records
            .iter()
            .filter(|(k, _)| k == kind)
            .map(|(_, t)| t.as_str())
            .collect()
    }

    #[test]
    fn kept_text_keeps_its_lines_and_hides_a_secret_past_byte_8192_of_a_line() {
        assert_eq!(clean_kept_text("one\ntwo\r\nthree"), "one\ntwo\r\nthree");
        let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
        let line = format!("{}{key} after", " ".repeat(MAX_RECORD_BYTES - 12));
        let kept = records(&stage_records(&outcome(&format!("{line}\nend"), "", &[])));
        assert!(kept.len() > 1, "{kept:?}");
        assert!(kept.iter().all(|(_, t)| t.len() <= MAX_RECORD_BYTES));
        let text = text_of(&kept, "final");
        assert!(text.contains(HIDDEN), "{text}");
        assert!(!text.contains(&key[..8]) && !text.contains(&key[30..]));
        assert!(text.ends_with(" after\nend"));
    }

    #[test]
    fn a_stage_file_has_the_final_message_the_stderr_tail_and_each_note() {
        let kept = records(&stage_records(&outcome(
            "first\nsecond\nthird",
            "token=ab12cd34ef56gh78ij90kl12mn34op56qr78st90\n",
            &["stage `a`: the session ended with exit status 2."],
        )));
        assert_eq!(
            kept,
            [
                ("final".to_string(), "first\nsecond\nthird".to_string()),
                ("stderr".to_string(), format!("token={HIDDEN}\n")),
                (
                    "note".to_string(),
                    "stage `a`: the session ended with exit status 2.".to_string()
                ),
            ]
        );
        assert_eq!(stage_records(&outcome("", "", &[])), "");
    }

    #[test]
    fn a_stage_file_starts_with_its_prompt_cleaned_before_it_is_split() {
        let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
        let prompt = format!("{}{key} after", " ".repeat(MAX_RECORD_BYTES - 12));
        let session = outcome("Done.", "", &[]);
        let file = stage_file(&prompt, &session);
        let kept = records(&file);
        let kinds: Vec<&str> = kept.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(kinds, ["prompt", "prompt", "final"]);
        assert!(kept.iter().all(|(_, t)| t.len() <= MAX_RECORD_BYTES));
        assert_eq!(
            text_of(&kept, "prompt"),
            format!("{}{HIDDEN} after", " ".repeat(MAX_RECORD_BYTES - 12))
        );
        assert!(file.ends_with(&stage_records(&session)), "{file}");
    }

    #[test]
    fn a_session_that_gave_back_nothing_keeps_no_prompt_either() {
        assert_eq!(stage_file("Goal: ship it.", &outcome("", "", &[])), "");
    }

    #[test]
    fn a_final_message_over_a_mebibyte_keeps_its_last_mebibyte_after_one_cut_record() {
        let message = format!("{}{}", "a".repeat(10), "b".repeat(MAX_KEPT_FINAL_BYTES));
        let kept = records(&stage_records(&outcome(&message, "", &[])));
        assert_eq!(
            kept[0],
            (
                "cut".to_string(),
                "The first 10 bytes of the final message were not kept.".to_string()
            )
        );
        assert_eq!(kept.iter().filter(|(k, _)| k == "cut").count(), 1);
        assert_eq!(text_of(&kept, "final"), "b".repeat(MAX_KEPT_FINAL_BYTES));
        let exact = records(&stage_records(&outcome(
            &"c".repeat(MAX_KEPT_FINAL_BYTES),
            "",
            &[],
        )));
        assert!(exact.iter().all(|(k, _)| k == "final"));
    }

    #[test]
    fn a_token_that_the_mebibyte_cut_would_halve_is_judged_whole_first() {
        let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
        let message = format!("{key} {}", "b".repeat(MAX_KEPT_FINAL_BYTES - 16));
        let text = text_of(
            &records(&stage_records(&outcome(&message, "", &[]))),
            "final",
        );
        assert!(text.starts_with(&format!("{HIDDEN} b")), "{}", &text[..40]);
        assert!(!text.contains(&key[25..]));
    }

    #[test]
    fn a_secret_in_a_note_is_kept_as_not_shown() {
        let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
        let note = format!("stage `a`: the session reported an error: bad key {key}");
        let kept = records(&stage_records(&outcome("", "", &[&note])));
        assert_eq!(
            text_of(&kept, "note"),
            format!("stage `a`: the session reported an error: bad key {HIDDEN}")
        );
    }

    #[test]
    fn a_final_message_that_starts_inside_a_secret_keeps_no_part_of_it() {
        let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
        // The last 1 MiB of a Kiro CLI session's standard output, whose cut fell inside the key.
        let started_inside = format!(
            "{} rest\n{}",
            &key[26..],
            "x".repeat(MAX_SESSION_OUTPUT_BYTES - 20)
        );
        assert_eq!(started_inside.len(), MAX_SESSION_OUTPUT_BYTES);
        let kept = text_of(
            &records(&stage_records(&cut_by_launcher(&started_inside, ""))),
            "final",
        );
        assert!(!kept.contains(&key[26..]), "{}", &kept[..30]);
        assert!(kept.starts_with("xxx"), "{}", &kept[..30]);
    }

    #[test]
    fn a_stderr_tail_that_starts_inside_a_secret_keeps_no_part_of_it() {
        let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
        // A 4 KiB tail of standard error whose cut fell inside the key.
        let started_inside = format!("{} rest\n{}", &key[26..], "x ".repeat(2038));
        assert_eq!(
            started_inside.len(),
            crate::limits::MAX_SESSION_STDERR_BYTES
        );
        let kept = text_of(
            &records(&stage_records(&cut_by_launcher("", &started_inside))),
            "stderr",
        );
        assert!(!kept.contains(&key[26..]), "{}", &kept[..30]);
    }

    #[test]
    fn a_tail_the_launcher_cut_loses_its_first_line_whatever_its_length_and_says_so() {
        let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
        // keep_tail can leave a few bytes less than the cap, and a lossy read can change the length, so only the flag
        // tells a cut tail.
        let started_inside = format!("{} rest\nend", &key[26..]);
        let kept = records(&stage_records(&cut_by_launcher("", &started_inside)));
        assert_eq!(text_of(&kept, "stderr"), "end");
        assert_eq!(
            text_of(&kept, "cut"),
            launcher_cut("standard error", MAX_SESSION_STDERR_BYTES)
        );
    }

    #[test]
    fn a_cut_tail_with_no_line_end_keeps_none_of_it() {
        let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
        let one_line = format!(
            "{} {}",
            &key[26..],
            "x".repeat(MAX_SESSION_STDERR_BYTES - 15)
        );
        assert_eq!(one_line.len(), MAX_SESSION_STDERR_BYTES);
        let kept = stage_records(&cut_by_launcher("", &one_line));
        assert!(
            !kept.contains(&key[26..]),
            "{}",
            &kept[..kept.len().min(60)]
        );
    }

    #[test]
    fn colour_codes_are_removed_and_other_control_characters_become_spaces() {
        let raw = "\u{1b}[1;31mred\u{1b}[0m\u{7}\r\n\tx\u{0}\u{1b}]0;title\u{7}y\u{1b}z";
        assert_eq!(redact_line(raw), "red   \tx yz");
        assert!(!redact_line(raw)
            .chars()
            .any(|c| c.is_control() && c != '\t'));
    }

    #[test]
    fn a_blank_line_is_not_a_line() {
        for raw in ["", "   ", "\t \r", "\u{1b}[0m", "\u{7}"] {
            assert_eq!(console_text(raw), None, "{raw:?}");
        }
        assert_eq!(console_text("a ").as_deref(), Some("a"));
    }

    #[test]
    fn a_closed_tap_gives_no_line_and_a_console_line_is_never_read_back() {
        use std::sync::Mutex;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&seen);
        let tap = ConsoleTap::new(Arc::new(move |line: &str| {
            sink.lock().unwrap().push(line.to_string());
        }));
        tap.line("one");
        tap.close();
        tap.line("two");
        assert!(tap.is_closed());
        assert_eq!(*seen.lock().unwrap(), ["one"]);

        let event = Event {
            seq: 3,
            at_ms: parse_timestamp("2026-10-24T04:12:05Z").unwrap(),
            body: EventBody::Console {
                stage: "write".to_string(),
                n: 2,
                text: "hi".to_string(),
            },
        };
        let line = to_line(&event);
        assert_eq!(
            line,
            r#"{"at":"2026-10-24T04:12:05Z","n":2,"seq":3,"stage":"write","text":"hi","type":"console"}"#
        );
        assert_eq!(from_line(&line), None);
    }

    #[test]
    fn a_tool_summary_hides_the_secrets_a_command_or_url_names() {
        for (text, command, shown) in [
            (
                "curl -u admin:Hunter2 https://x.test",
                true,
                "curl -u admin:(not shown) https://x.test",
            ),
            ("mysql -pHunter2 shop", true, "mysql -p(not shown) shop"),
            (
                "curl -H 'Authorization: Bearer abc123def' https://x.test",
                true,
                "curl -H 'Authorization: Bearer (not shown)' https://x.test",
            ),
            (
                "https://x.test/a?token=abc123",
                false,
                "https://x.test/a?token=(not shown)",
            ),
            ("load ?token=abc123", true, "load ?token=(not shown)"),
            (
                "DB_PASSWORD=Hunter2 ./run",
                true,
                "DB_PASSWORD=(not shown) ./run",
            ),
            (
                "https://admin:Hunter2@x.test/a",
                false,
                "https://(not shown)@x.test/a",
            ),
            (
                "https://x.test/find?q=hunter2&page=2",
                false,
                "https://x.test/find?q=(not shown)&page=(not shown)",
            ),
        ] {
            assert_eq!(clean_tool_summary(text, command), shown, "{text}");
        }
    }

    #[test]
    fn a_tool_summary_keeps_a_plain_path_and_an_email_address() {
        for text in [
            "cat /src/a.txt",
            "mail a@b.com",
            "mkdir -p out",
            "tar -pxf a.tar",
            "mysql -u root shop",
        ] {
            assert_eq!(clean_tool_summary(text, true), text);
        }
    }

    #[test]
    fn a_tool_summary_hides_secrets_named_in_other_common_ways() {
        for (text, command, shown) in [
            (
                "PGPASSWORD=Hunter2 psql -h db",
                true,
                "PGPASSWORD=(not shown) psql -h db",
            ),
            (
                "MYSQL_PWD=Hunter2 mysql shop",
                true,
                "MYSQL_PWD=(not shown) mysql shop",
            ),
            (
                "AWS_SECRET_ACCESS_KEY=Hunter2 aws s3 ls",
                true,
                "AWS_SECRET_ACCESS_KEY=(not shown) aws s3 ls",
            ),
            (
                "sudo mysql -pHunter2 shop",
                true,
                "sudo mysql -p(not shown) shop",
            ),
            (
                "docker exec db mysql -uroot -pHunter2",
                true,
                "docker exec db mysql -uroot -p(not shown)",
            ),
            ("curl -uadmin:Hunter2 x", true, "curl -uadmin:(not shown) x"),
            (
                "curl --user=admin:Hunter2 x",
                true,
                "curl --user=admin:(not shown) x",
            ),
            (
                "curl -u 'admin:Hunter2' x",
                true,
                "curl -u 'admin:(not shown)' x",
            ),
            (
                "curl --proxy-user p:Hunter2 x",
                true,
                "curl --proxy-user p:(not shown) x",
            ),
            (
                "curl -H 'Authorization: token Hunter2' x",
                true,
                "curl -H 'Authorization: token (not shown)' x",
            ),
            (
                "curl -H 'Authorization: Digest a=b, response=Hunter2' x",
                true,
                "curl -H 'Authorization: Digest (not shown)' x",
            ),
            (
                "{\"authorization\":\"Bearer Hunter2\"}",
                false,
                "{\"authorization\":\"Bearer (not shown)\"}",
            ),
            (
                "cmd --password \"Hunter 2\"",
                true,
                "cmd --password \"(not shown)\"",
            ),
            (
                "https://admin:Hun/ter2@x.test/a",
                false,
                "https://(not shown)@x.test/a",
            ),
            (
                "https://admin:Hun#ter2@x.test/a",
                false,
                "https://(not shown)@x.test/a",
            ),
        ] {
            assert_eq!(clean_tool_summary(text, command), shown, "{text}");
        }
    }

    #[test]
    fn a_tool_summary_hides_no_word_after_a_key_name_outside_a_command() {
        for text in [
            "Read the authorization flow docs",
            "token bucket rate limit",
            "a@b.com wrote x",
        ] {
            assert_eq!(clean_tool_summary(text, false), text);
        }
        for text in [
            "PWD=/x ls",
            "cd $(pwd) && ls",
            "https://x.test/@me/a",
            "docs:x@y",
        ] {
            assert_eq!(clean_tool_summary(text, true), text);
        }
    }
}
