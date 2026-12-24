// SPDX-License-Identifier: Apache-2.0
//! The run, stage and check states (spec: "Run, stage and check states"), and the state document a run store keeps.
//!
//! The document has the fields of the canvas contract's `Run` schema, which step 1g serves, and five more:
//! `checks` (the state of each check in `intent.accept`), `owner` (the process that runs it), `reported_outputs`
//! (the files each passed stage said it wrote, which are not proof), `output_hashes` (the SHA-256 of each declared
//! output of a passed stage, taken when it passed) and `session_group` (the process group of the session or check that
//! is running, present only while it runs).

use std::collections::BTreeMap;

use crate::events::stage_detail;
use crate::json::{self, Json};
use crate::limits::MAX_LOOP_ITERATIONS;
use crate::ports::{Owner, ProcessGroup};
use crate::result::Reason;
use crate::time::{format_timestamp, is_run_id, parse_timestamp};

/// The exit code of a run that halted, in this version: a stage was blocked.
pub const HALTED_EXIT_CODE: u8 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunStatus {
    Running,
    /// A gate of the run is asking a person. The run reads as `running` wherever a live run is looked for.
    Waiting,
    Passed,
    Halted,
}

impl RunStatus {
    /// Whether the run is still in progress: `running`, or `waiting` for a person.
    pub const fn is_live(self) -> bool {
        matches!(self, RunStatus::Running | RunStatus::Waiting)
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            RunStatus::Running => "running",
            RunStatus::Waiting => "waiting",
            RunStatus::Passed => "passed",
            RunStatus::Halted => "halted",
        }
    }
}

/// A stage's state. Only a blocked stage has a reason.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageStatus {
    Pending,
    Running,
    /// A gate that is asking a person.
    Waiting,
    Passed,
    Blocked(Reason),
}

impl StageStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            StageStatus::Pending => "pending",
            StageStatus::Running => "running",
            StageStatus::Waiting => "waiting",
            StageStatus::Passed => "passed",
            StageStatus::Blocked(_) => "blocked",
        }
    }
}

/// `verified`: Konductor ran the check and it passed. `deferred`: not checked yet, or run and not passed, and the blocked
/// stage says why.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckState {
    Verified,
    Deferred,
}

impl CheckState {
    pub const fn as_str(self) -> &'static str {
        match self {
            CheckState::Verified => "verified",
            CheckState::Deferred => "deferred",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StageState {
    pub name: String,
    pub status: StageStatus,
    /// The paths the stage's result reported. Empty until it passes.
    pub reported_outputs: Vec<String>,
    /// What blocked the stage, for a person, as [`stage_detail`] cleans it. Only a blocked stage has one, and only
    /// when the runner had a line for it.
    pub detail: Option<String>,
    /// The number of the current or last pass of a stage in a loop body, from 1. A stage outside a body has 1.
    pub iteration: u32,
    /// The earlier passes of the stage, oldest first. Empty for a stage with no earlier pass.
    pub passes: Vec<Pass>,
    /// When the wait of a gate ends, in milliseconds since the Unix epoch to the whole second. Kept once the stage has
    /// waited, until a loop reset clears it. A stage that never waited has none.
    pub wait_ends_at: Option<u64>,
}

/// A pass of a stage that a loop repeated: its number and how it ended. `status` is `Passed` or `Blocked`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pass {
    pub iteration: u32,
    pub status: StageStatus,
    /// What blocked the pass, as [`StageState::detail`] keeps it.
    pub detail: Option<String>,
}

/// The most earlier passes a stage keeps: `max_iterations` is at most 20, and the current pass is not one of them.
pub const MAX_KEPT_PASSES: usize = 19;

impl Pass {
    fn to_json(&self) -> Json {
        let mut object = Json::object();
        object.insert("iteration", Json::Number(u64::from(self.iteration)));
        object.insert("status", Json::str(self.status.as_str()));
        match self.status {
            StageStatus::Blocked(reason) => {
                object.insert("reason", Json::str(reason.as_str()));
                object.insert(
                    "detail",
                    self.detail.as_deref().map_or(Json::Null, Json::str),
                );
            }
            _ => {
                object.insert("reason", Json::Null);
                object.insert("detail", Json::Null);
            }
        }
        object
    }

    /// A pass in a state document, or `None` for one that is not shaped as [`Pass::to_json`] writes it.
    fn from_json(value: &Json) -> Option<Pass> {
        let iteration = u32::try_from(value.get("iteration")?.as_u64()?).ok()?;
        let status = match (value.get("status")?.as_str()?, value.get("reason")?) {
            ("passed", Json::Null) => StageStatus::Passed,
            ("blocked", reason) => StageStatus::Blocked(Reason::from_code(reason.as_str()?)?),
            _ => return None,
        };
        let detail = match status {
            StageStatus::Blocked(_) => value
                .get("detail")
                .and_then(Json::as_str)
                .and_then(stage_detail),
            _ => None,
        };
        // An earlier pass is below the last pass, which is at most the most passes of a loop.
        (1..MAX_LOOP_ITERATIONS)
            .contains(&iteration)
            .then_some(Pass {
                iteration,
                status,
                detail,
            })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Run {
    pub run_id: String,
    pub workflow: String,
    pub harness: String,
    /// The goal the run started with: the one the caller gave, or the workflow's default. It is empty for a document
    /// from before the goal was recorded, and for a workflow whose default goal is empty.
    pub goal: String,
    pub status: RunStatus,
    /// Milliseconds since the Unix epoch, to the whole second, as the document keeps it.
    pub started_at: u64,
    pub finished_at: Option<u64>,
    pub exit_code: Option<u8>,
    /// In run order.
    pub stages: Vec<StageState>,
    /// The checks of `intent.accept`, by id.
    pub checks: BTreeMap<String, CheckState>,
    pub owner: Owner,
    /// The process group of the session that is running, so that a later run can end it if this owner is killed. Set
    /// while a session runs and cleared by the next state write after it ends, and by [`Run::halt`] and
    /// [`Run::pass`].
    pub session_group: Option<ProcessGroup>,
    /// Where the workflow of this run was found: `project`, `user` or `shipped`, or a word of a later build. A document from before it was recorded
    /// has none, and `flow verify` then looks the name up as a bare name.
    pub scope: Option<String>,
    /// The SHA-256 of the bytes of the workflow file the run started with, so `flow verify` can say that the file changed
    /// since. A document from before it was recorded has none.
    pub workflow_hash: Option<String>,
    /// The SHA-256 of each declared output of a passed stage when it passed, by stage name and then by path. A file too
    /// large to hash has none. A resume compares them with the files as they are now.
    pub output_hashes: BTreeMap<String, BTreeMap<String, String>>,
    /// The run this one resumed, when it is a resume.
    pub resumed_from: Option<String>,
}

/// A time in milliseconds, cut to the whole second, which is what the state document keeps.
pub fn whole_second(ms: u64) -> u64 {
    ms - ms % 1000
}

impl Run {
    /// Ends the run as `halted` at `now_ms`, with `stage` (an index into `stages`) blocked for `reason`.
    pub fn halt(&mut self, stage: usize, reason: Reason, now_ms: u64) {
        self.stages[stage].status = StageStatus::Blocked(reason);
        self.status = RunStatus::Halted;
        self.finished_at = Some(whole_second(now_ms));
        self.exit_code = Some(HALTED_EXIT_CODE);
        self.session_group = None;
    }

    /// Ends the run as `halted` at `now_ms` with no stage changed: a stage is already `blocked`.
    pub fn end_halted(&mut self, now_ms: u64) {
        self.status = RunStatus::Halted;
        self.finished_at = Some(whole_second(now_ms));
        self.exit_code = Some(HALTED_EXIT_CODE);
        self.session_group = None;
    }

    /// Ends the run as `passed` at `now_ms`.
    pub fn pass(&mut self, now_ms: u64) {
        self.status = RunStatus::Passed;
        self.finished_at = Some(whole_second(now_ms));
        self.exit_code = Some(0);
        self.session_group = None;
    }

    /// The state document. Keys are sorted.
    pub fn to_json(&self) -> Json {
        let mut root = Json::object();
        root.insert("run_id", Json::str(&self.run_id));
        root.insert("workflow", Json::str(&self.workflow));
        root.insert("harness", Json::str(&self.harness));
        root.insert("goal", Json::str(&self.goal));
        root.insert("status", Json::str(self.status.as_str()));
        root.insert("started_at", Json::str(&format_timestamp(self.started_at)));
        root.insert(
            "finished_at",
            self.finished_at
                .map_or(Json::Null, |ms| Json::str(&format_timestamp(ms))),
        );
        root.insert(
            "exit_code",
            self.exit_code
                .map_or(Json::Null, |code| Json::Number(u64::from(code))),
        );
        let order = self.stages.iter().map(|s| Json::str(&s.name)).collect();
        root.insert("order", Json::Array(order));
        let mut stages = Json::object();
        let mut reported = Json::object();
        for stage in &self.stages {
            let mut object = Json::object();
            object.insert("status", Json::str(stage.status.as_str()));
            if let StageStatus::Blocked(reason) = stage.status {
                object.insert("reason", Json::str(reason.as_str()));
                if let Some(detail) = &stage.detail {
                    object.insert("detail", Json::str(detail));
                }
            }
            // A stage outside a loop body, and a body stage on its first pass, have neither key. A reader takes them as
            // pass 1 and no earlier pass.
            if stage.iteration != 1 {
                object.insert("iteration", Json::Number(u64::from(stage.iteration)));
            }
            if let Some(ends) = stage.wait_ends_at {
                object.insert("wait_ends_at", Json::str(&format_timestamp(ends)));
            }
            if !stage.passes.is_empty() {
                let passes = stage.passes.iter().map(Pass::to_json).collect();
                object.insert("passes", Json::Array(passes));
            }
            stages.insert(&stage.name, object);
            if !stage.reported_outputs.is_empty() {
                let paths = stage
                    .reported_outputs
                    .iter()
                    .map(|p| Json::str(p))
                    .collect();
                reported.insert(&stage.name, Json::Array(paths));
            }
        }
        root.insert("stages", stages);
        root.insert("reported_outputs", reported);
        let mut checks = Json::object();
        for (id, state) in &self.checks {
            checks.insert(id, Json::str(state.as_str()));
        }
        root.insert("checks", checks);
        root.insert("owner", self.owner.to_json());
        if let Some(group) = &self.session_group {
            root.insert("session_group", group.to_json());
        }
        if let Some(scope) = &self.scope {
            root.insert("scope", Json::str(scope));
        }
        if let Some(hash) = &self.workflow_hash {
            root.insert("workflow_hash", Json::str(hash));
        }
        if !self.output_hashes.is_empty() {
            let mut stages = Json::object();
            for (stage, files) in &self.output_hashes {
                let mut paths = Json::object();
                for (path, hash) in files {
                    paths.insert(path, Json::str(hash));
                }
                stages.insert(stage, paths);
            }
            root.insert("output_hashes", stages);
        }
        if let Some(id) = &self.resumed_from {
            root.insert("resumed_from", Json::str(id));
        }
        root
    }

    /// The text a run store keeps: [`Run::to_json`] with a two-space indent and a final newline.
    pub fn to_text(&self) -> String {
        format!("{}\n", self.to_json().pretty())
    }

    /// The run in a state document, or `None` if the text is not one that [`Run::to_text`] could have written.
    pub fn from_text(text: &str) -> Option<Run> {
        let root = json::parse(text).ok()?;
        let run_id = root.get("run_id")?.as_str()?.to_string();
        if !is_run_id(&run_id) {
            return None;
        }
        let status = match root.get("status")?.as_str()? {
            "running" => RunStatus::Running,
            "waiting" => RunStatus::Waiting,
            "passed" => RunStatus::Passed,
            "halted" => RunStatus::Halted,
            _ => return None,
        };
        let finished_at = match root.get("finished_at")? {
            Json::Null => None,
            value => Some(parse_timestamp(value.as_str()?)?),
        };
        let exit_code = match root.get("exit_code")? {
            Json::Null => None,
            value => Some(u8::try_from(value.as_u64()?).ok()?),
        };
        let stage_map = root.get("stages")?;
        // A document from before the paths were kept has no such key, and its stages reported none.
        let reported = root.get("reported_outputs");
        let mut stages = Vec::new();
        for name in root.get("order")?.as_array()? {
            let name = name.as_str()?;
            let entry = stage_map.get(name)?;
            let status = match (entry.get("status")?.as_str()?, entry.get("reason")) {
                ("pending", None) => StageStatus::Pending,
                ("running", None) => StageStatus::Running,
                ("waiting", None) => StageStatus::Waiting,
                ("passed", None) => StageStatus::Passed,
                ("blocked", Some(reason)) => {
                    StageStatus::Blocked(Reason::from_code(reason.as_str()?)?)
                }
                _ => return None,
            };
            let reported_outputs = match reported.and_then(|reported| reported.get(name)) {
                None => Vec::new(),
                Some(paths) => paths
                    .as_array()?
                    .iter()
                    .map(|p| p.as_str().map(str::to_string))
                    .collect::<Option<Vec<_>>>()?,
            };
            // A document from before the detail was kept has none. One that cannot be read counts as none, and one that
            // was edited by hand is cleaned again, so what is served keeps the rules.
            let detail = match status {
                StageStatus::Blocked(_) => entry
                    .get("detail")
                    .and_then(Json::as_str)
                    .and_then(stage_detail),
                _ => None,
            };
            // Both keys are optional. A value that cannot be read counts as none, so a damaged one never keeps its run from
            // being read, and a list longer than a loop can make keeps its first entries.
            let iteration = entry
                .get("iteration")
                .and_then(Json::as_u64)
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| (1..=MAX_LOOP_ITERATIONS).contains(n))
                .unwrap_or(1);
            let passes = entry
                .get("passes")
                .and_then(Json::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(Pass::from_json)
                        .take(MAX_KEPT_PASSES)
                        .collect()
                })
                .unwrap_or_default();
            // A time that cannot be read counts as none, as the two keys above do.
            let wait_ends_at = entry
                .get("wait_ends_at")
                .and_then(Json::as_str)
                .and_then(parse_timestamp);
            stages.push(StageState {
                name: name.to_string(),
                status,
                reported_outputs,
                detail,
                iteration,
                passes,
                wait_ends_at,
            });
        }
        let mut checks = BTreeMap::new();
        let Json::Object(check_map) = root.get("checks")? else {
            return None;
        };
        for (id, state) in check_map {
            let state = match state.as_str()? {
                "verified" => CheckState::Verified,
                "deferred" => CheckState::Deferred,
                _ => return None,
            };
            checks.insert(id.clone(), state);
        }
        Some(Run {
            run_id,
            workflow: root.get("workflow")?.as_str()?.to_string(),
            harness: root.get("harness")?.as_str()?.to_string(),
            // A document from before the goal was recorded has none. A goal that cannot be read counts as none, so a
            // damaged one never keeps its run from being ended or listed.
            goal: root
                .get("goal")
                .and_then(Json::as_str)
                .unwrap_or("")
                .to_string(),
            status,
            started_at: parse_timestamp(root.get("started_at")?.as_str()?)?,
            finished_at,
            exit_code,
            stages,
            checks,
            owner: Owner::from_json(root.get("owner")?)?,
            // A document from before step 1f-1 has no record. A record that cannot be read counts as none, so a damaged
            // one never keeps its run from being ended.
            session_group: root.get("session_group").and_then(ProcessGroup::from_json),
            // Both are optional, and a value that cannot be read counts as none.
            scope: root
                .get("scope")
                .and_then(Json::as_str)
                // A word of a later build is kept, so a verify can refuse it and not look a bare name up.
                .filter(|scope| {
                    (1..=16).contains(&scope.len()) && scope.chars().all(|c| c.is_ascii_lowercase())
                })
                .map(str::to_string),
            workflow_hash: root
                .get("workflow_hash")
                .and_then(Json::as_str)
                .filter(|hash| is_sha256_hex(hash))
                .map(str::to_string),
            output_hashes: root
                .get("output_hashes")
                .map_or_else(BTreeMap::new, output_hashes_of),
            resumed_from: root
                .get("resumed_from")
                .and_then(Json::as_str)
                .filter(|id| is_run_id(id))
                .map(str::to_string),
        })
    }
}

fn is_sha256_hex(text: &str) -> bool {
    text.len() == 64 && text.chars().all(|c| c.is_ascii_hexdigit())
}

/// The kept output hashes. An entry that is not a stage of paths to hashes is dropped, so a damaged one never keeps its
/// run from being read: a resume then finds no hash for that output and refuses.
fn output_hashes_of(value: &Json) -> BTreeMap<String, BTreeMap<String, String>> {
    let Json::Object(stages) = value else {
        return BTreeMap::new();
    };
    stages
        .iter()
        .filter_map(|(stage, files)| {
            let Json::Object(files) = files else {
                return None;
            };
            let files = files
                .iter()
                .filter_map(|(path, hash)| {
                    hash.as_str()
                        .filter(|hash| is_sha256_hex(hash))
                        .map(|hash| (path.clone(), hash.to_string()))
                })
                .collect();
            Some((stage.clone(), files))
        })
        .collect()
}
