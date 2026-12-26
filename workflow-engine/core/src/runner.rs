// SPDX-License-Identifier: Apache-2.0
//! The runner: checks the inputs of a run, takes the workspace lock, runs each agent stage in a fresh session and
//! records the states (D8, D21).
//!
//! A stage passes on a valid result that reports success and on its evidence: each file it declares in `outputs` must
//! be new or changed since before its session, and each check it names in `done_when` must pass, in order. A check
//! that passes is `verified`, and one that no stage named stays `deferred`. A blocked stage halts the run, and the
//! stages after it stay `pending`.

use std::collections::BTreeMap;

use crate::checks::{gate_stage, gate_tail, CheckBudget, Project};
use crate::events::{stage_detail, stage_file};
use crate::evidence;
use crate::limits::{
    GATE_WAIT_MS, KEPT_STAGE_OUTPUT_RUNS, MAX_GOAL_CHARS, MAX_LOOP_PROMPT_BYTES, MAX_PARAM_CHARS,
    MAX_PROMPT_BYTES, MAX_SESSION_OUTPUT_BYTES, OUTPUT_HASH_FILE_BYTES, STAGE_TIME_LIMIT_MS,
};
use crate::model::{Gate, GateKind, OnExhausted, Stage, Workflow, USES_NOT_RUN};
use crate::ports::{
    is_marker, Claim, Clock, GateAnswer, GateAnswers, GateAsk, GateOpen, GatePoll, GroupState,
    Harness, LockRecord, MemberEnd, NoAnswers, Owner, PortError, Probe, ProcessGroup,
    ProcessLauncher, ProjectFiles, RunLock, RunStore, Session, SessionEnd, SessionOutcome,
};
use crate::prompt::{rendered_runner_prompt, rendered_runner_prompt_in_pass, RepeatContext};
use crate::report::quote;
use crate::result::{parse_result, Reason, StageResult};
use crate::rules::{code_points, is_good_typed_text, is_param_name};
use crate::run::{
    whole_second, CheckState, Pass, Run, RunStatus, StageState, StageStatus, MAX_KEPT_PASSES,
};
use crate::template::Values;
use crate::time::{is_run_id, run_id_prefix};

/// A run's inputs, checked, with the prompt of each stage rendered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prepared {
    pub workflow: Workflow,
    pub goal: String,
    /// The value of each declared param that has one, `goal` included. A param with no value is not in the map, and
    /// renders as nothing. The run state does not keep them: [`start`] keeps them once, apart from it, through
    /// [`RunStore::write_params`].
    pub params: BTreeMap<String, String>,
    /// The full text each stage's session is given, in stage order.
    pub prompts: Vec<String>,
    /// Where the workflow was found (`project`, `user` or `shipped`), which the caller sets. [`prepare`] leaves it
    /// unset.
    pub scope: Option<String>,
    /// The SHA-256 of the workflow file and the text that was hashed, set only by [`Prepared::keep_workflow`]. The run
    /// state keeps the hash for `flow verify`, and the run folder keeps the text. [`prepare`] leaves it unset.
    kept: Option<(String, String)>,
    /// What the run carries from the run it resumes, set only by [`Prepared::resume_from`].
    resume: Option<Resume>,
}

impl Prepared {
    /// Records the text of the workflow file the run starts from: its SHA-256 and the text itself, together. This is
    /// the only way to set either, so a run never has a hash without the copy that the hash is of.
    pub fn keep_workflow(&mut self, text: &str) {
        self.kept = Some((crate::trust::sha256_hex(text.as_bytes()), text.to_string()));
    }

    /// The SHA-256 of the workflow file, once [`Prepared::keep_workflow`] has recorded it.
    pub fn workflow_hash(&self) -> Option<&str> {
        self.kept.as_ref().map(|(hash, _)| hash.as_str())
    }

    /// The text of the workflow file that was hashed, once [`Prepared::keep_workflow`] has recorded it.
    pub fn workflow_text(&self) -> Option<&str> {
        self.kept.as_ref().map(|(_, text)| text.as_str())
    }

    /// Makes the run a resume: [`start`] writes the carried stages as `passed` and [`execute`] runs the rest.
    pub fn resume_from(&mut self, resume: Resume) {
        self.resume = Some(resume);
    }

    pub fn resume(&self) -> Option<&Resume> {
        self.resume.as_ref()
    }
}

/// What a resumed run takes from the run it resumes, as [`plan_resume`] found it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resume {
    pub resumed_from: String,
    /// The index of the first stage the new run runs. Every stage before it is carried.
    pub from: usize,
    /// The stages before `from`, each `passed`, as the old run kept them.
    pub carried: Vec<StageState>,
    /// The output hashes of the carried stages, as the old run kept them.
    pub output_hashes: BTreeMap<String, BTreeMap<String, String>>,
}

/// Why a run cannot be resumed. The server answers [`ResumeRefusal::UnknownStage`] with `bad_request` and every other
/// one with `cannot_resume` and [`ResumeRefusal::code`] as its reason.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResumeRefusal {
    /// The run is `running` or `passed`.
    NotHalted,
    /// The stages of the run are not the stages of the workflow.
    StagesDiffer,
    /// `from_stage` names no stage of the workflow.
    UnknownStage,
    /// `from_stage` comes after `first`, the first stage that did not pass.
    FromStageLater { first: String },
    /// The last stage before the start that declares an output kept no hash of it: the run is from before hashes were
    /// kept, or the file was too large to hash.
    OutputsNotKept { stage: String, path: String },
    /// A declared output of a passed stage before the start is gone or has other bytes than when the stage passed.
    OutputsChanged { stage: String, path: String },
}

impl ResumeRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            ResumeRefusal::NotHalted => "not_halted",
            ResumeRefusal::StagesDiffer => "workflow_changed",
            ResumeRefusal::UnknownStage => "unknown_stage",
            ResumeRefusal::FromStageLater { .. } => "from_stage_later",
            ResumeRefusal::OutputsNotKept { .. } => "outputs_not_kept",
            ResumeRefusal::OutputsChanged { .. } => "outputs_changed",
        }
    }

    pub fn message(&self) -> String {
        match self {
            ResumeRefusal::NotHalted => {
                "Only a halted run can be resumed.".to_string()
            }
            ResumeRefusal::StagesDiffer => {
                "The workflow has other stages than the run.".to_string()
            }
            ResumeRefusal::UnknownStage => {
                "`from_stage` is not a stage of the workflow.".to_string()
            }
            ResumeRefusal::FromStageLater { first } => format!(
                "The run can resume from `{first}` or an earlier stage, the first stage that did not pass."
            ),
            ResumeRefusal::OutputsNotKept { stage, path } => format!(
                "Stage `{stage}` kept no hash of its output {}, so the run cannot tell that it is unchanged.",
                quote(path)
            ),
            ResumeRefusal::OutputsChanged { stage, path } => format!(
                "The output {} of stage `{stage}` changed since the stage passed.",
                quote(path)
            ),
        }
    }
}

/// Whether `run` has the stages of `workflow`, by name and in order.
pub fn same_stages(run: &Run, workflow: &Workflow) -> bool {
    run.stages.len() == workflow.stages.len()
        && run
            .stages
            .iter()
            .zip(&workflow.stages)
            .all(|(kept, stage)| kept.name == stage.name)
}

/// The rules of a resume of `old`, a run of `workflow`. The new run starts at `from_stage`, or at the first stage that
/// did not pass, and never after it. Each declared output of a stage before the start must still hash to what was kept
/// when the last stage before the start that declares it passed, as `files` shows it now.
pub fn plan_resume(
    old: &Run,
    workflow: &Workflow,
    from_stage: Option<&str>,
    files: &mut dyn ProjectFiles,
) -> Result<Resume, ResumeRefusal> {
    if old.status != RunStatus::Halted {
        return Err(ResumeRefusal::NotHalted);
    }
    if !same_stages(old, workflow) {
        return Err(ResumeRefusal::StagesDiffer);
    }
    let first = old
        .stages
        .iter()
        .position(|stage| stage.status != StageStatus::Passed)
        .ok_or(ResumeRefusal::NotHalted)?;
    let from = match from_stage {
        None => first,
        Some(name) => {
            let at = workflow
                .stages
                .iter()
                .position(|stage| stage.name == name)
                .ok_or(ResumeRefusal::UnknownStage)?;
            if at > first {
                return Err(ResumeRefusal::FromStageLater {
                    first: old.stages[first].name.clone(),
                });
            }
            at
        }
    };
    let mut output_hashes = BTreeMap::new();
    // A path that a later carried stage declares again was rewritten by it, so only that stage's hash counts.
    let mut expected: Vec<(&str, &str, Option<&str>)> = Vec::new();
    for stage in &workflow.stages[..from] {
        let kept = old.output_hashes.get(&stage.name);
        for (_, path) in &stage.outputs {
            let recorded = kept.and_then(|kept| kept.get(path)).map(String::as_str);
            let entry = (path.as_str(), stage.name.as_str(), recorded);
            match expected.iter_mut().find(|(seen, ..)| *seen == path) {
                Some(seen) => *seen = entry,
                None => expected.push(entry),
            }
        }
        if let Some(kept) = kept {
            output_hashes.insert(stage.name.clone(), kept.clone());
        }
    }
    if let Some((path, stage, _)) = expected.iter().find(|(.., recorded)| recorded.is_none()) {
        return Err(ResumeRefusal::OutputsNotKept {
            stage: stage.to_string(),
            path: path.to_string(),
        });
    }
    for (path, stage, recorded) in expected {
        match files.probe(path, OUTPUT_HASH_FILE_BYTES) {
            Probe::File {
                hash: Some(hash), ..
            } if Some(hash.as_str()) == recorded => {}
            _ => {
                return Err(ResumeRefusal::OutputsChanged {
                    stage: stage.to_string(),
                    path: path.to_string(),
                })
            }
        }
    }
    Ok(Resume {
        resumed_from: old.run_id.clone(),
        from,
        // A kept stage starts the new run on pass 1 with no earlier pass, since every count of a run starts at 1.
        carried: old.stages[..from]
            .iter()
            .map(|stage| StageState {
                iteration: 1,
                passes: Vec::new(),
                // A gate that a resume keeps has no wait in the new run.
                wait_ends_at: None,
                ..stage.clone()
            })
            .collect(),
        output_hashes,
    })
}

/// An input of a run that breaks a rule. Each one is a usage error (exit 64) before anything runs, and a `bad_params`
/// answer on the canvas. No message holds a value, and a name goes through [`quote`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsageError {
    /// No `--goal`, and the workflow declares no default.
    GoalMissing,
    /// `--goal` is empty or only white space.
    GoalBlank,
    GoalTooLong {
        chars: usize,
    },
    GoalHasNul,
    /// The key of a param is not a param name.
    BadParamName {
        name: String,
    },
    /// The workflow does not declare the param.
    UnknownParam {
        name: String,
    },
    /// The param is `required`, and it has neither a value nor a default.
    MissingParam {
        name: String,
    },
    ParamTooLong {
        name: String,
        chars: usize,
    },
    ParamHasNul {
        name: String,
    },
    PromptTooLarge {
        stage: String,
        bytes: usize,
    },
    /// The prompt of a stage in a loop body is over the limit that leaves room for the lines of a repeat.
    LoopPromptTooLarge {
        stage: String,
        bytes: usize,
    },
    PromptHasNul {
        stage: String,
    },
}

impl UsageError {
    pub fn message(&self) -> String {
        match self {
            UsageError::GoalMissing => {
                "The workflow has no default goal, so `--goal` is required.".to_string()
            }
            UsageError::GoalBlank => {
                "`--goal` is blank. Give a goal, or leave `--goal` out to use the workflow's default."
                    .to_string()
            }
            UsageError::GoalTooLong { chars } => format!(
                "The goal has {chars} characters, and the limit is {MAX_GOAL_CHARS}."
            ),
            UsageError::GoalHasNul => "The goal cannot hold a NUL character.".to_string(),
            UsageError::BadParamName { name } => {
                format!("{} is not a param name.", quote(name))
            }
            UsageError::UnknownParam { name } => {
                format!("The workflow does not declare the param {}.", quote(name))
            }
            UsageError::MissingParam { name } => format!(
                "The param {} is required and has no default, so the run needs a value for it.",
                quote(name)
            ),
            UsageError::ParamTooLong { name, chars } => format!(
                "The param {} has {chars} characters, and the limit is {MAX_PARAM_CHARS}.",
                quote(name)
            ),
            UsageError::ParamHasNul { name } => {
                format!("The param {} cannot hold a NUL character.", quote(name))
            }
            UsageError::PromptTooLarge { stage, bytes } => format!(
                "The prompt of stage `{stage}` has {bytes} bytes, and the limit is {MAX_PROMPT_BYTES}."
            ),
            UsageError::LoopPromptTooLarge { stage, bytes } => format!(
                "The prompt of stage `{stage}` has {bytes} bytes, and the limit for a stage in a loop is {MAX_LOOP_PROMPT_BYTES}."
            ),
            UsageError::PromptHasNul { stage } => {
                format!("The prompt of stage `{stage}` would hold a NUL character.")
            }
        }
    }
}

/// The checks of one param that need no workflow: its name, its length in code points, and no NUL. An empty value is a
/// value.
pub fn check_param(name: &str, value: &str) -> Result<(), UsageError> {
    if !is_param_name(name) {
        return Err(UsageError::BadParamName {
            name: name.to_string(),
        });
    }
    let chars = code_points(value);
    if chars > MAX_PARAM_CHARS {
        return Err(UsageError::ParamTooLong {
            name: name.to_string(),
            chars,
        });
    }
    if value.contains('\0') {
        return Err(UsageError::ParamHasNul {
            name: name.to_string(),
        });
    }
    Ok(())
}

/// Checks the goal and the params and renders the prompt of every stage, so that a bad input is refused before the
/// first stage starts. `goal` is the `--goal` text; without it the workflow's default is used. `params` are the params
/// other than `goal`.
///
/// The order is the canvas contract's: the goal, then each param on its own (name, length, NUL), then the params
/// against the workflow's declaration (an undeclared one, then a `required` one with no value), then the rendered
/// prompts.
pub fn prepare(
    workflow: Workflow,
    goal: Option<&str>,
    params: &BTreeMap<String, String>,
) -> Result<Prepared, UsageError> {
    if goal.is_some_and(|text| text.trim().is_empty()) {
        return Err(UsageError::GoalBlank);
    }
    let goal = goal
        .map(str::to_string)
        .or_else(|| workflow.params.get("goal").and_then(|p| p.default.clone()))
        .ok_or(UsageError::GoalMissing)?;
    let chars = code_points(&goal);
    if chars > MAX_GOAL_CHARS {
        return Err(UsageError::GoalTooLong { chars });
    }
    if goal.contains('\0') {
        return Err(UsageError::GoalHasNul);
    }
    for (name, value) in params {
        check_param(name, value)?;
    }
    if let Some(name) = params
        .keys()
        .find(|name| *name == "goal" || !workflow.params.contains_key(*name))
    {
        return Err(UsageError::UnknownParam { name: name.clone() });
    }
    let mut values = BTreeMap::from([("goal".to_string(), goal.clone())]);
    for (name, param) in workflow.params.iter().filter(|(name, _)| *name != "goal") {
        match params.get(name).or(param.default.as_ref()) {
            Some(value) => {
                values.insert(name.clone(), value.clone());
            }
            None if param.required == Some(true) => {
                return Err(UsageError::MissingParam { name: name.clone() })
            }
            None => {}
        }
    }
    let outputs = declared_outputs(&workflow);
    let rendering = Values {
        params: &values,
        outputs: &outputs,
    };
    let mut prompts = Vec::with_capacity(workflow.stages.len());
    for (index, stage) in workflow.stages.iter().enumerate() {
        let prompt = rendered_runner_prompt(
            &goal,
            &workflow.intent.outcome,
            &workflow.stages,
            index,
            &rendering,
        );
        if prompt.contains('\0') {
            return Err(UsageError::PromptHasNul {
                stage: stage.name.clone(),
            });
        }
        // A stage in a loop body keeps room for the two lines of a repeat, so its limit is the lower one.
        if workflow.in_loop_body(index) && prompt.len() > MAX_LOOP_PROMPT_BYTES {
            return Err(UsageError::LoopPromptTooLarge {
                stage: stage.name.clone(),
                bytes: prompt.len(),
            });
        }
        if prompt.len() > MAX_PROMPT_BYTES {
            return Err(UsageError::PromptTooLarge {
                stage: stage.name.clone(),
                bytes: prompt.len(),
            });
        }
        prompts.push(prompt);
    }
    Ok(Prepared {
        workflow,
        goal,
        params: values,
        prompts,
        scope: None,
        kept: None,
        resume: None,
    })
}

/// A reference to an output renders as the path the stage declares for it, never as the file's content.
fn declared_outputs(workflow: &Workflow) -> BTreeMap<(String, String), String> {
    workflow
        .stages
        .iter()
        .flat_map(|stage| {
            stage
                .outputs
                .iter()
                .map(|(name, path)| ((stage.name.clone(), name.clone()), path.clone()))
        })
        .collect()
}

/// The prompt of each stage as [`prepare`] renders it, with the goal and every param left as the reference that names
/// it: `{run.goal}` stays `{run.goal}` and `{run.topic}` stays `{run.topic}`. This is the text that a person can
/// approve for the workflow itself, because no goal and no param value of a run is in it. A reference to an output is
/// filled as in [`prepare`], since its path is declared in the file.
pub fn unfilled_prompts(workflow: &Workflow) -> Vec<String> {
    let mut values: BTreeMap<String, String> = workflow
        .params
        .keys()
        .map(|name| (name.clone(), format!("{{run.{name}}}")))
        .collect();
    values.insert("goal".to_string(), "{run.goal}".to_string());
    let outputs = declared_outputs(workflow);
    let rendering = Values {
        params: &values,
        outputs: &outputs,
    };
    (0..workflow.stages.len())
        .map(|index| {
            rendered_runner_prompt(
                "{run.goal}",
                &workflow.intent.outcome,
                &workflow.stages,
                index,
                &rendering,
            )
        })
        .collect()
}

/// Why a run did not start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartError {
    /// Another process holds the workspace lock, and this is its record.
    AlreadyRunning(LockRecord),
    /// Another process holds the workspace lock or is taking it, and which run it owns is not known.
    UnreadableLock,
    Port(PortError),
}

impl From<PortError> for StartError {
    fn from(error: PortError) -> StartError {
        StartError::Port(error)
    }
}

/// Takes the workspace lock for `record`. A lock that another process holds refuses the run. A lock whose owner died
/// is free, because the lock ends with its owner.
pub fn acquire(lock: &mut dyn RunLock, record: &LockRecord) -> Result<(), StartError> {
    match lock.try_claim(record)? {
        Claim::Acquired => Ok(()),
        Claim::Held(Some(holder)) => Err(StartError::AlreadyRunning(holder)),
        Claim::Held(None) => Err(StartError::UnreadableLock),
    }
}

/// Ends a run that was left `running` or `waiting` (spec: a run reads as `halted` only if its owner is gone, which
/// holding the lock proves). The stage that was running or waiting is `blocked` with `SESSION_FAILED`. With none
/// running, a stage already `blocked` with a reason other than `LOOP_EXHAUSTED` is the tail of a loop between its two
/// state writes, and no stage changes.
/// Otherwise the next `pending` stage is `blocked`. A run with a `blocked` stage never reads as `passed`, and a run
/// whose stages all passed reads as `passed`. This is the rule of the canvas contract's "One run per workspace".
pub fn end_abandoned(run: &mut Run, now_ms: u64) {
    let at = |wanted: fn(StageStatus) -> bool| run.stages.iter().position(|s| wanted(s.status));
    // A gate that is `waiting` is the stage that was running: its owner is gone, and nothing will answer.
    let running = at(|s| matches!(s, StageStatus::Running | StageStatus::Waiting));
    let between = at(|s| matches!(s, StageStatus::Blocked(r) if r != Reason::LoopExhausted));
    let pending = at(|s| s == StageStatus::Pending);
    let blocked = at(|s| matches!(s, StageStatus::Blocked(_)));
    match (running, between, pending, blocked) {
        (Some(stage), ..) => run.halt(stage, Reason::SessionFailed, now_ms),
        (None, Some(_), ..) => run.end_halted(now_ms),
        (None, None, Some(stage), _) => run.halt(stage, Reason::SessionFailed, now_ms),
        (None, None, None, Some(_)) => run.end_halted(now_ms),
        (None, None, None, None) => run.pass(now_ms),
    }
}

/// An abandoned run that could not be ended because its state could not be written. It still reads as `running`, and
/// the next start tries again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unrecovered {
    pub run_id: String,
    pub error: PortError,
}

/// What became of a process group that an abandoned run recorded (D24).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SweepResult {
    /// The group existed with the recorded start time, and it was ended.
    Ended,
    /// No process was left in it.
    Gone,
    /// The group number is in use again by another process, so the group was left alone.
    Differs,
    /// The group could not be checked or ended. The text says why.
    Failed(String),
}

/// A recorded process group of an abandoned run, and what the sweep did to it. `members` is what the search by marker
/// did, or `None` when it did not run (the record has no marker, or the group could not be ended). No caller reads
/// `members` in this change, because the launcher does not search by marker yet; the change that adds the search reads
/// it and reports a `Failed` answer or an unreadable process, which are otherwise dropped with the record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SweptGroup {
    pub run_id: String,
    pub group: ProcessGroup,
    pub result: SweepResult,
    pub members: Option<MemberEnd>,
}

/// Ends the process group of a session. A group is signalled only while it exists and its leader has the recorded
/// start time, so a group number that the system gave to another process since is never signalled. This is the call for
/// a run that may still be live (a stop, a shutdown), and it never looks for members by marker. For a run whose owner
/// is dead use [`sweep_abandoned`].
pub fn sweep_session(group: &ProcessGroup, launcher: &mut dyn ProcessLauncher) -> SweepResult {
    match launcher.group_state(group) {
        GroupState::Gone => SweepResult::Gone,
        GroupState::Differs => SweepResult::Differs,
        GroupState::Unknown(why) => SweepResult::Failed(why),
        GroupState::Matches => match launcher.end_group(group) {
            Ok(()) => SweepResult::Ended,
            Err(why) => SweepResult::Failed(why),
        },
    }
}

/// What [`sweep_abandoned`] did: the step on the group, and the step on the members that carry its marker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AbandonedSweep {
    pub group: SweepResult,
    pub members: Option<MemberEnd>,
}

/// Ends the session of a run whose owner is dead. The group step is [`sweep_session`]. After it, when the record has a
/// marker, the launcher ends the processes of this user that carry it and are still in the recorded group, so the members
/// of a group whose leader has ended are found. A process that carries it and left the group is listed in the answer,
/// and is ended only when the launcher was told to.
///
/// 1. The member step does not run when the group step failed in `end_group`, or when the record has no marker.
/// 2. A marker that is not valid ([`is_marker`]) makes the member step `Failed` and reads nothing. The group step is
///    as it was.
/// 3. When the group was `Unknown` and the member step ended something, the group is asked about again, and is
///    reported `Gone` if it is empty now, so the warning that its leader had ended is not printed for an empty group.
/// 4. In every other state of the group the member step runs, and its answer is kept beside the group's.
///
/// A member that survives the kill is reported once. The caller drops the record with the run, as it does for any group.
pub fn sweep_abandoned(group: &ProcessGroup, launcher: &mut dyn ProcessLauncher) -> AbandonedSweep {
    let first = match launcher.group_state(group) {
        GroupState::Gone => SweepResult::Gone,
        GroupState::Differs => SweepResult::Differs,
        GroupState::Unknown(why) => SweepResult::Failed(why),
        GroupState::Matches => match launcher.end_group(group) {
            Ok(()) => SweepResult::Ended,
            Err(why) => {
                return AbandonedSweep {
                    group: SweepResult::Failed(why),
                    members: None,
                }
            }
        },
    };
    let Some(marker) = &group.marker else {
        return AbandonedSweep {
            group: first,
            members: None,
        };
    };
    if !is_marker(marker) {
        return AbandonedSweep {
            group: first,
            members: Some(MemberEnd::Failed(
                "the recorded marker is not valid".to_string(),
            )),
        };
    }
    let members = launcher.end_members(marker, group.pgid);
    let ended_some = matches!(&members, MemberEnd::Ended { ended, .. } if !ended.is_empty());
    let group_result = match first {
        SweepResult::Failed(_) if ended_some && launcher.group_state(group) == GroupState::Gone => {
            SweepResult::Gone
        }
        other => other,
    };
    AbandonedSweep {
        group: group_result,
        members: Some(members),
    }
}

/// What [`recover`] did: the runs it ended, the ones it could not, and the process groups it found recorded.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Recovery {
    pub ended: Vec<Run>,
    pub failed: Vec<Unrecovered>,
    pub swept: Vec<SweptGroup>,
}

/// Ends every run in the store other than `current` that is `running`, and saves it. The caller holds the workspace
/// lock, so no process is running any of them: each was left by an owner that ended. The process group that such a run
/// recorded for its session is ended first ([`sweep_abandoned`], which also ends the members that carry its marker), so
/// no session runs on after its run reads `halted`. The record is dropped with the run even when a member survived. A
/// state document that cannot be read, or does not hold a run, is left as it is. A run whose state cannot be written is
/// reported in [`Recovery::failed`] and skipped, so one bad folder does not stop every start.
pub fn recover(
    store: &mut dyn RunStore,
    current: &str,
    now_ms: u64,
    launcher: &mut dyn ProcessLauncher,
) -> Result<Recovery, PortError> {
    let mut recovery = Recovery::default();
    for run_id in store.list()? {
        if run_id == current {
            continue;
        }
        let Ok(Some(text)) = store.read_state(&run_id) else {
            continue;
        };
        let Some(mut run) = Run::from_text(&text) else {
            continue;
        };
        if run.run_id != run_id || !run.status.is_live() {
            continue;
        }
        if let Some(group) = run.session_group.clone() {
            let swept = sweep_abandoned(&group, launcher);
            recovery.swept.push(SweptGroup {
                run_id: run_id.clone(),
                group,
                result: swept.group,
                members: swept.members,
            });
        }
        end_abandoned(&mut run, now_ms);
        match store.write_state(&run_id, &run.to_text()) {
            Ok(()) => recovery.ended.push(run),
            Err(error) => recovery.failed.push(Unrecovered { run_id, error }),
        }
    }
    Ok(recovery)
}

/// A run that started: its state, the lock it holds, the runs that were found abandoned and ended, the abandoned runs
/// that could not be ended, and the process groups that those runs had recorded.
#[derive(Debug)]
pub struct Started {
    pub run: Run,
    pub record: LockRecord,
    pub recovered: Vec<Run>,
    pub unrecovered: Vec<Unrecovered>,
    pub swept: Vec<SweptGroup>,
}

/// Starts a run: makes its folder, takes the workspace lock, ends abandoned runs (and the session groups they left
/// running, through `launcher`), removes the stage outputs of all but the newest [`KEPT_STAGE_OUTPUT_RUNS`] runs, and
/// saves the new run with every stage `pending`. The caller runs it with [`execute`] and then gives the lock back.
pub fn start(
    prepared: &Prepared,
    harness: &str,
    owner: Owner,
    store: &mut dyn RunStore,
    lock: &mut dyn RunLock,
    clock: &dyn Clock,
    launcher: &mut dyn ProcessLauncher,
) -> Result<Started, StartError> {
    let now = clock.now_ms();
    let run_id = store.reserve(&run_id_prefix(now))?;
    if !is_run_id(&run_id) {
        return Err(StartError::Port(PortError(format!(
            "the run store made the id `{run_id}`, which is not a run id"
        ))));
    }
    let record = LockRecord {
        owner: owner.clone(),
        run_id: run_id.clone(),
    };
    if let Err(error) = acquire(lock, &record) {
        // The folder is empty, and leaving it would list a run that never existed.
        let _ = store.discard(&run_id);
        return Err(error);
    }
    match begin(prepared, harness, &record, now, store, launcher) {
        Ok(run) => Ok(run),
        Err(error) => {
            // The new run's state was not written, so its folder is still empty.
            let _ = store.discard(&run_id);
            lock.release();
            Err(StartError::Port(error))
        }
    }
}

/// The part of [`start`] after the lock is taken.
fn begin(
    prepared: &Prepared,
    harness: &str,
    record: &LockRecord,
    now: u64,
    store: &mut dyn RunStore,
    launcher: &mut dyn ProcessLauncher,
) -> Result<Started, PortError> {
    let run_id = &record.run_id;
    let recovery = recover(store, run_id, now, launcher)?;
    store.prune_stage_outputs(KEPT_STAGE_OUTPUT_RUNS);
    let workflow = &prepared.workflow;
    let resume = prepared.resume();
    let carried = resume.map_or(&[][..], |resume| resume.carried.as_slice());
    let run = Run {
        run_id: run_id.clone(),
        workflow: workflow.name.clone(),
        harness: harness.to_string(),
        goal: prepared.goal.clone(),
        status: RunStatus::Running,
        started_at: whole_second(now),
        finished_at: None,
        exit_code: None,
        stages: workflow
            .stages
            .iter()
            .enumerate()
            .map(|(index, stage)| {
                carried.get(index).cloned().unwrap_or_else(|| StageState {
                    name: stage.name.clone(),
                    status: StageStatus::Pending,
                    reported_outputs: Vec::new(),
                    detail: None,
                    iteration: 1,
                    passes: Vec::new(),
                    wait_ends_at: None,
                })
            })
            .collect(),
        checks: workflow
            .intent
            .accept
            .iter()
            .map(|check| (check.id.clone(), CheckState::Deferred))
            .collect(),
        owner: record.owner.clone(),
        session_group: None,
        scope: prepared.scope.clone(),
        workflow_hash: prepared.workflow_hash().map(str::to_string),
        output_hashes: resume.map_or_else(BTreeMap::new, |resume| resume.output_hashes.clone()),
        resumed_from: resume.map(|resume| resume.resumed_from.clone()),
    };
    // The copy and the params are written just before the first state, so a run that has a state has both. A run whose
    // state is not written is discarded by the caller, copy, params and all.
    if let Some(text) = prepared.workflow_text() {
        store.write_workflow(run_id, text)?;
    }
    store.write_params(run_id, &prepared.params)?;
    store.write_state(run_id, &run.to_text())?;
    Ok(Started {
        run,
        record: record.clone(),
        recovered: recovery.ended,
        unrecovered: recovery.failed,
        swept: recovery.swept,
    })
}

/// Runs each stage of a started run in order and saves the state after each change. A session's process group is
/// saved the moment the harness reports it, and removed by the next write after the session ends, so a kill at any
/// moment in between leaves the record for the next run to find (D24).
///
/// A stage passes on a valid result that reports success and on the evidence: each file it declares in `outputs` is
/// new or changed since before its session, as `project` shows, and then each check in its `done_when` passes, in order.
/// It is written `passed` once, after all of that is judged, so a stage that is `passed` in the state never turns
/// `blocked`, and the hashes of its declared outputs are kept with it. A stage that is `passed` when the run starts, a
/// stage a resume carried, is not run again.
///
/// When a stage's session ends, what it gave back is kept with [`RunStore::write_stage_output`], after the prompt it
/// was given, whether the stage passed or blocked. A stage blocked by a stop before its session starts, or whose
/// session gave back nothing, has none.
///
/// `report` is told about each stage when it ends, with a line for a person that names what blocked it, when the
/// runner has one. The stage keeps that line as its `detail`, cleaned and cut. Returns when the run has `passed` or
/// `halted`. A store error stops the run and is returned; the run then reads as `halted` on the next start, which takes
/// the lock this run gave back.
pub fn execute(
    run: &mut Run,
    prepared: &Prepared,
    harness: &mut dyn Harness,
    clock: &dyn Clock,
    store: &mut dyn RunStore,
    project: &mut Project,
    report: &mut dyn FnMut(&StageState, Option<&str>),
) -> Result<(), PortError> {
    execute_with_answers(
        run,
        prepared,
        harness,
        clock,
        store,
        project,
        &mut NoAnswers,
        report,
    )
}

/// [`execute`] with a source for the answers of the gates of the run. A gate starts no session: it takes its answer from
/// `answers`, waits for it up to [`GATE_WAIT_MS`], and passes or is blocked.
#[allow(clippy::too_many_arguments)]
pub fn execute_with_answers(
    run: &mut Run,
    prepared: &Prepared,
    harness: &mut dyn Harness,
    clock: &dyn Clock,
    store: &mut dyn RunStore,
    project: &mut Project,
    answers: &mut dyn GateAnswers,
    report: &mut dyn FnMut(&StageState, Option<&str>),
) -> Result<(), PortError> {
    let mut budget = project
        .checks
        .as_ref()
        .map_or_else(CheckBudget::standard, |ports| {
            CheckBudget::new(ports.total_ms)
        });
    let workflow = &prepared.workflow;
    let bodies = workflow.loop_bodies();
    // What the stages of the body being repeated are told: the body, and the repeat context.
    let mut repeat: Option<(usize, usize, RepeatContext)> = None;
    // A loop exhausted with `continue` lets the later stages run and ends the run `halted`.
    let mut exhausted = false;
    let mut index = 0;
    while index < workflow.stages.len() {
        let stage = &workflow.stages[index];
        // A resumed run starts with the stages it carries already passed.
        if run.stages[index].status == StageStatus::Passed {
            index += 1;
            continue;
        }
        // A stop that came between two stages, or before the first, blocks the stage that was next. No session starts.
        // The entry of a loop repeat is such a stage.
        if store.stop_requested(&run.run_id) {
            run.halt(index, Reason::Stopped, clock.now_ms());
            store.write_state(&run.run_id, &run.to_text())?;
            report(&run.stages[index], None);
            return Ok(());
        }
        let iteration = run.stages[index].iteration;
        let failure = if stage.uses.is_some() {
            // shortcut: a `uses` stage is blocked with no session and no repeat, for every caller below `flow run`,
            // until step 7e of the plan runs the child run here.
            Failure {
                reason: Reason::SessionFailed,
                detail: Some(USES_NOT_RUN.to_string()),
                failed_checks: Vec::new(),
                repeats: false,
            }
        } else if let Some(gate) = &stage.gate {
            // A gate starts no session: it asks a person, or reads a script, and its answer is the verdict.
            match ask_gate(
                run,
                index,
                stage,
                gate,
                clock,
                store,
                &mut *project.files,
                answers,
            )? {
                Ok(()) => {
                    run.stages[index].status = StageStatus::Passed;
                    // The runner wrote the files of the gate itself, so it records their hashes as for any stage with
                    // outputs, and a resume can keep the gate.
                    if !stage.outputs.is_empty() {
                        let paths: Vec<&str> = stage
                            .outputs
                            .iter()
                            .map(|(_, path)| path.as_str())
                            .collect();
                        run.output_hashes.insert(
                            stage.name.clone(),
                            evidence::hashes(&mut *project.files, &paths),
                        );
                    }
                    if repeat.as_ref().is_some_and(|(_, tail, _)| *tail == index) {
                        repeat = None;
                    }
                    store.write_state(&run.run_id, &run.to_text())?;
                    report(&run.stages[index], None);
                    index += 1;
                    continue;
                }
                Err(failure) => failure,
            }
        } else {
            run.stages[index].status = StageStatus::Running;
            store.write_state(&run.run_id, &run.to_text())?;
            let context = repeat
                .as_ref()
                .filter(|(entry, tail, _)| (*entry..=*tail).contains(&index) && iteration > 1)
                .map(|(_, _, context)| context);
            // A pass after the first is told about the pass before, so its prompt is built at this point.
            let built;
            let prompt = match context {
                Some(context) => {
                    built = pass_prompt(prepared, index, context);
                    built.as_str()
                }
                None => prepared.prompts[index].as_str(),
            };
            let paths: Vec<&str> = stage
                .outputs
                .iter()
                .map(|(_, path)| path.as_str())
                .collect();
            // The baseline of the outputs is taken before every pass, so a pass must write them again.
            let before = evidence::snapshot(&mut *project.files, &paths);
            let outcome = harness.run_session_recorded(
                &Session {
                    stage: &stage.name,
                    agent: &stage.agent,
                    prompt,
                    time_limit_ms: STAGE_TIME_LIMIT_MS,
                    typed_input: stage.typed_input,
                },
                // A group that cannot be recorded is reported back, so the harness stops the session instead of letting
                // it run where the next run could not find it.
                &mut |group| {
                    run.session_group = Some(group.clone());
                    store
                        .write_state(&run.run_id, &run.to_text())
                        .map_err(|error| {
                            run.session_group = None;
                            error.0
                        })
                },
            );
            run.session_group = None;
            let verdict = judge(&outcome)
                .map_err(|reason| Failure::of(reason, None))
                .and_then(|result| {
                    evidence::judge(&before, &mut *project.files)
                        .map(|()| result)
                        .map_err(|failure| Failure::of(failure.reason, Some(failure.detail)))
                });
            let verdict = match verdict {
                Ok(result) => {
                    let gate = if stage.on_fail.is_some() {
                        gate_tail
                    } else {
                        gate_stage
                    };
                    gate(stage, workflow, run, project, store, &mut budget)?
                        .map(|()| result)
                        .map_err(|blocked| Failure {
                            reason: blocked.reason,
                            detail: Some(blocked.detail),
                            failed_checks: blocked.failed,
                            repeats: blocked.repeats,
                        })
                }
                Err(failure) => Err(failure),
            };
            let records = stage_file(prompt, &outcome);
            if !records.is_empty() {
                // A kept output is for a person to read later. Losing it is not worth a run, so the store's own warning is
                // all a failed write gives.
                let _ = store.write_stage_pass_output(
                    &run.run_id,
                    index,
                    &stage.name,
                    iteration,
                    &records,
                );
            }
            match verdict {
                Ok(result) => {
                    run.stages[index].status = StageStatus::Passed;
                    run.stages[index].reported_outputs =
                        all_outputs(&outcome.turn_outputs, result.outputs);
                    if !paths.is_empty() {
                        run.output_hashes.insert(
                            stage.name.clone(),
                            evidence::hashes(&mut *project.files, &paths),
                        );
                    }
                    if repeat.as_ref().is_some_and(|(_, tail, _)| *tail == index) {
                        repeat = None;
                    }
                    store.write_state(&run.run_id, &run.to_text())?;
                    report(&run.stages[index], None);
                    index += 1;
                    continue;
                }
                Err(failure) => failure,
            }
        };
        let body = bodies.iter().find(|(_, tail)| *tail == index).copied();
        let rule = stage.on_fail.as_ref();
        match (body, rule) {
            (Some((entry, tail)), Some(rule)) if failure.repeats => {
                if iteration < rule.max_iterations {
                    // Step 1: the tail is blocked with its reason, and the run goes on.
                    run.stages[index].status = StageStatus::Blocked(failure.reason);
                    run.stages[index].detail = failure.detail.as_deref().and_then(stage_detail);
                    store.write_state(&run.run_id, &run.to_text())?;
                    report(&run.stages[index], failure.detail.as_deref());
                    // Step 2: each stage of the body keeps its pass and is reset for the next one.
                    reset_body(run, workflow, entry, tail, iteration + 1);
                    store.write_state(&run.run_id, &run.to_text())?;
                    repeat = Some((
                        entry,
                        tail,
                        RepeatContext {
                            pass: iteration + 1,
                            max_iterations: rule.max_iterations,
                            entry: workflow.stages[entry].name.clone(),
                            tail: stage.name.clone(),
                            reason: failure.reason,
                            failed_checks: failure.failed_checks,
                        },
                    ));
                    index = entry;
                    continue;
                }
                let mut detail = format!("Last pass ended with {}.", failure.reason.as_str());
                if !failure.failed_checks.is_empty() {
                    detail.push_str(&format!(
                        " Failed checks: {}.",
                        failure.failed_checks.join(", ")
                    ));
                }
                if let Some(more) = &failure.detail {
                    detail.push('\n');
                    detail.push_str(more);
                }
                repeat = None;
                match rule.on_exhausted {
                    OnExhausted::Halt => {
                        run.halt(index, Reason::LoopExhausted, clock.now_ms());
                        run.stages[index].detail = stage_detail(&detail);
                        store.write_state(&run.run_id, &run.to_text())?;
                        report(&run.stages[index], Some(&detail));
                        return Ok(());
                    }
                    OnExhausted::Continue => {
                        run.stages[index].status = StageStatus::Blocked(Reason::LoopExhausted);
                        run.stages[index].detail = stage_detail(&detail);
                        exhausted = true;
                        store.write_state(&run.run_id, &run.to_text())?;
                        report(&run.stages[index], Some(&detail));
                        index += 1;
                        continue;
                    }
                }
            }
            _ => {
                run.halt(index, failure.reason, clock.now_ms());
                run.stages[index].detail = failure.detail.as_deref().and_then(stage_detail);
                store.write_state(&run.run_id, &run.to_text())?;
                report(&run.stages[index], failure.detail.as_deref());
                return Ok(());
            }
        }
    }
    if exhausted {
        // The exhausted tail stays `blocked`, so the run is `halted` whatever the later stages did.
        run.end_halted(clock.now_ms());
        return store.write_state(&run.run_id, &run.to_text());
    }
    run.pass(clock.now_ms());
    store.write_state(&run.run_id, &run.to_text())
}

/// Whether an answer passes the checks of the body of the canvas route: a review takes a note only when it declares a
/// note path, and an input takes one text for each of its questions and no other. Every text is within the limit and
/// holds no character that typed text refuses.
pub fn answer_is_good(ask: &GateAsk<'_>, answer: &GateAnswer) -> bool {
    match (ask.gate.kind, answer) {
        (GateKind::Review, GateAnswer::Review { note, .. }) => match note {
            None => true,
            Some(note) => !ask.outputs.is_empty() && is_good_typed_text(note),
        },
        (GateKind::Input, GateAnswer::Input { answers }) => {
            answers.len() == ask.outputs.len()
                && ask
                    .outputs
                    .iter()
                    .all(|(name, _)| answers.contains_key(name))
                && answers.values().all(|text| is_good_typed_text(text))
        }
        _ => false,
    }
}

/// What the person is told when a review is rejected.
pub const REJECTED_DETAIL: &str = "Rejected by a person.";
/// What a gate says when a signal ended its wait. It never repeats, as a session that a signal ended does not.
pub const GATE_INTERRUPTED_DETAIL: &str = "A signal ended the wait for an answer.";
/// What a stage blocked by the end of the wait of a gate says.
pub const GATE_TIMEOUT_DETAIL: &str = "No answer in 60 minutes.";

/// The text of a file that a gate writes: the typed text and, when it is not empty, one line feed.
fn file_text(text: &str) -> String {
    if text.is_empty() {
        String::new()
    } else {
        format!("{text}\n")
    }
}

/// A file that a gate could not write or may not write. The sentence names the path of the workflow and no text of a
/// person, and the stage is blocked with `SESSION_FAILED`, which never repeats.
fn file_failure(path: &str, why: &str) -> Failure {
    Failure::of(
        Reason::SessionFailed,
        Some(format!("The file {path} cannot be written: {why}.")),
    )
}

/// Asks the gate of stage `index`, which starts no session. `Ok(Ok(()))` is a pass, and `Ok(Err(..))` is why the stage
/// did not pass: a rejection, the end of the wait, a stop, no usable answer, or a file that could not be written. A
/// gate decides, in this order, a stop seen at its start, a declared path that may not be written, and a script entry that is
/// unusable, before it writes `waiting`, so each logs `blocked` only. A gate whose answer is known at once (a script's)
/// logs `passed` or `blocked` and never `waiting`. One that waits is `waiting` with the end of its wait until an answer
/// comes, a stop is seen, the source of answers closes, or [`GATE_WAIT_MS`] pass on the monotonic clock. A stop wins
/// over an answer that has not been taken, and the wait is not part of the stage limit or of the hour that the checks of
/// a run share. Nothing is written until the whole answer is good, and the files are written in the order of the file.
#[allow(clippy::too_many_arguments)]
fn ask_gate(
    run: &mut Run,
    index: usize,
    stage: &Stage,
    gate: &Gate,
    clock: &dyn Clock,
    store: &mut dyn RunStore,
    files: &mut dyn ProjectFiles,
    answers: &mut dyn GateAnswers,
) -> Result<Result<(), Failure>, PortError> {
    let needs_person = || Failure::of(Reason::NeedsPerson, None);
    let ask = GateAsk {
        stage: &stage.name,
        gate,
        outcome: stage.outcome.as_deref(),
        outputs: &stage.outputs,
        iteration: run.stages[index].iteration,
    };
    for (_, path) in &stage.outputs {
        if let Err(why) = files.check_gate_file(path) {
            return Ok(Err(file_failure(path, &why)));
        }
    }
    let answer = match answers.open(&ask) {
        GateOpen::Unusable => return Ok(Err(needs_person())),
        GateOpen::Answered(answer) => answer,
        GateOpen::Wait => {
            let started = clock.monotonic_ms();
            run.status = RunStatus::Waiting;
            run.stages[index].status = StageStatus::Waiting;
            run.stages[index].wait_ends_at =
                Some(whole_second(clock.now_ms().saturating_add(GATE_WAIT_MS)));
            store.write_state(&run.run_id, &run.to_text())?;
            let answer = loop {
                if store.stop_requested(&run.run_id) {
                    return Ok(Err(Failure::of(Reason::Stopped, None)));
                }
                // A bad answer is refused where it is typed: the stage keeps waiting, and the first good one wins.
                match answers.poll(&ask) {
                    GatePoll::Answer(answer) if answer_is_good(&ask, &answer) => break answer,
                    GatePoll::Closed => return Ok(Err(needs_person())),
                    GatePoll::Interrupted => {
                        let detail = Some(GATE_INTERRUPTED_DETAIL.to_string());
                        return Ok(Err(Failure::of(Reason::SessionFailed, detail)));
                    }
                    GatePoll::Answer(_) | GatePoll::Pending => {}
                }
                if clock.monotonic_ms().saturating_sub(started) >= GATE_WAIT_MS {
                    let detail = Some(GATE_TIMEOUT_DETAIL.to_string());
                    return Ok(Err(Failure::of(Reason::Timeout, detail)));
                }
                clock.pause(answers.pause_ms());
            };
            // The run reads `running` again once the wait has ended, whatever the answer was.
            run.status = RunStatus::Running;
            answer
        }
    };
    // An answer that a script gives is checked the same way, and one that is refused is not usable.
    if !answer_is_good(&ask, &answer) {
        return Ok(Err(needs_person()));
    }
    // The files are written here, with the whole answer in hand. A write that fails after others were written leaves
    // those files in place.
    let (approve, texts): (bool, Vec<(&str, String)>) = match &answer {
        GateAnswer::Review { approve, note } => (
            *approve,
            stage
                .outputs
                .iter()
                .map(|(_, path)| (path.as_str(), note.clone().unwrap_or_default()))
                .collect(),
        ),
        GateAnswer::Input { answers } => (
            true,
            stage
                .outputs
                .iter()
                .map(|(name, path)| (path.as_str(), answers[name].clone()))
                .collect(),
        ),
    };
    for (path, text) in texts {
        if let Err(why) = files.write_gate_file(path, &file_text(&text)) {
            return Ok(Err(file_failure(path, &why)));
        }
    }
    if approve {
        return Ok(Ok(()));
    }
    let detail = Some(REJECTED_DETAIL.to_string());
    Ok(Err(Failure {
        reason: Reason::Rejected,
        detail,
        failed_checks: Vec::new(),
        repeats: Reason::Rejected.repeats(),
    }))
}

/// Why a stage did not pass: the reason, a line for a person, and for a check the ids that failed and whether a loop
/// may repeat the stage.
struct Failure {
    reason: Reason,
    detail: Option<String>,
    failed_checks: Vec<String>,
    repeats: bool,
}

impl Failure {
    fn of(reason: Reason, detail: Option<String>) -> Failure {
        Failure {
            reason,
            detail,
            failed_checks: Vec::new(),
            repeats: reason.repeats(),
        }
    }
}

/// Step 2 of a repeat: each stage of the body from `entry` to `tail` keeps the pass that ended in `passes` and is set to
/// `pending` on pass `next`, with no reason, detail, reported outputs, end of a wait or kept output hashes.
fn reset_body(run: &mut Run, workflow: &Workflow, entry: usize, tail: usize, next: u32) {
    for index in entry..=tail {
        let state = &mut run.stages[index];
        let ended = match state.status {
            StageStatus::Passed | StageStatus::Blocked(_) => Some(state.status),
            // A kept stage of a resume that is not passed, or a stage the body did not reach, has no pass to keep.
            _ => None,
        };
        if let Some(status) = ended {
            state.passes.push(Pass {
                iteration: state.iteration,
                status,
                detail: match status {
                    StageStatus::Blocked(_) => state.detail.clone(),
                    _ => None,
                },
            });
            if state.passes.len() > MAX_KEPT_PASSES {
                state.passes.remove(0);
            }
        }
        state.iteration = next;
        state.status = StageStatus::Pending;
        state.detail = None;
        state.wait_ends_at = None;
        state.reported_outputs.clear();
        run.output_hashes.remove(&workflow.stages[index].name);
    }
}

/// The prompt of a pass after the first: the stage's rendered prompt with the two lines of the repeat.
fn pass_prompt(prepared: &Prepared, index: usize, context: &RepeatContext) -> String {
    let outputs = declared_outputs(&prepared.workflow);
    let values = Values {
        params: &prepared.params,
        outputs: &outputs,
    };
    rendered_runner_prompt_in_pass(
        &prepared.goal,
        &prepared.workflow.intent.outcome,
        &prepared.workflow.stages,
        index,
        &values,
        Some(context),
    )
}

/// The outputs every turn of a session reported, then those of the last turn, each once in first-seen order.
fn all_outputs(turns: &[String], last: Vec<String>) -> Vec<String> {
    let mut all = turns.to_vec();
    for path in last {
        if !all.contains(&path) {
            all.push(path);
        }
    }
    all
}

/// A harness that starts a session only while `unchanged` holds, so every harness gets the same check. The runner puts
/// it in front of the harness port for a trusted run: `unchanged` reads the repo tool configuration files again and
/// compares them with the ones the user confirmed (spec: "Checked again before each session"). It gives `Ok` while
/// they match, and otherwise `Err` with the first path that differs or cannot be read, and why.
///
/// A session that is refused does not start. It ends as [`SessionEnd::NotStarted`], so its stage is `blocked` with
/// `SESSION_FAILED` and the run halts, and every session after it is refused too without a second check. The workflow
/// and prompt files need no second read, because the run uses the bytes that were hashed.
pub struct GuardedHarness<'a> {
    inner: &'a mut dyn Harness,
    unchanged: &'a dyn Fn() -> Result<(), String>,
    refused: Option<Refusal>,
}

/// The first refused session: its stage, and what the check found.
struct Refusal {
    stage: String,
    cause: String,
}

impl<'a> GuardedHarness<'a> {
    pub fn new(
        inner: &'a mut dyn Harness,
        unchanged: &'a dyn Fn() -> Result<(), String>,
    ) -> GuardedHarness<'a> {
        GuardedHarness {
            inner,
            unchanged,
            refused: None,
        }
    }

    /// The stage whose session was the first to be refused, if any.
    pub fn refused_stage(&self) -> Option<&str> {
        self.refused.as_ref().map(|r| r.stage.as_str())
    }

    /// What the check found when it refused the first session: the path and the reason.
    pub fn refused_cause(&self) -> Option<&str> {
        self.refused.as_ref().map(|r| r.cause.as_str())
    }
}

impl GuardedHarness<'_> {
    /// Whether the session may start. The first check that fails refuses this session and every one after it.
    fn allows(&mut self, session: &Session) -> bool {
        if self.refused.is_none() {
            if let Err(cause) = (self.unchanged)() {
                self.refused = Some(Refusal {
                    stage: session.stage.to_string(),
                    cause,
                });
            }
        }
        self.refused.is_none()
    }
}

fn not_started() -> SessionOutcome {
    SessionOutcome {
        end: SessionEnd::NotStarted,
        final_message: String::new(),
        errors_tail: String::new(),
        notes: Vec::new(),
        stream: Vec::new(),
        final_cut: false,
        errors_cut: false,
        turn_outputs: Vec::new(),
    }
}

impl Harness for GuardedHarness<'_> {
    fn run_session(&mut self, session: &Session) -> SessionOutcome {
        if !self.allows(session) {
            return not_started();
        }
        self.inner.run_session(session)
    }

    fn run_session_recorded(
        &mut self,
        session: &Session,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> SessionOutcome {
        if !self.allows(session) {
            return not_started();
        }
        self.inner.run_session_recorded(session, started)
    }
}

/// Whether a session passes its stage. A time-out comes first, then the exit status, then the result line, which is
/// read from the last [`MAX_SESSION_OUTPUT_BYTES`] of the final message. Only the harness says a session timed out. The
/// runner does not compare readings of its own clock with the limit, because a clock that jumps would block a stage
/// that finished.
pub fn judge(outcome: &SessionOutcome) -> Result<StageResult, Reason> {
    if outcome.end == SessionEnd::TimedOut {
        return Err(Reason::Timeout);
    }
    if outcome.end == SessionEnd::Stopped {
        return Err(Reason::Stopped);
    }
    if outcome.end != SessionEnd::Exited(0) {
        return Err(Reason::SessionFailed);
    }
    parse_result(keep_tail(&outcome.final_message, MAX_SESSION_OUTPUT_BYTES))
}

/// The last `max` bytes of `text` at most, starting on a character boundary.
pub fn keep_tail(text: &str, max: usize) -> &str {
    let mut start = text.len().saturating_sub(max);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run::StageState;

    /// A loop repeat clears the end of a wait with the rest of what a stage's pass left.
    #[test]
    fn a_loop_reset_clears_the_end_of_a_wait() {
        struct NoFiles;
        impl crate::WorkflowSource for NoFiles {
            fn workflow_bytes(&self, _: &str) -> Option<Vec<u8>> {
                None
            }
            fn prompt_file_bytes(&self, _: &str) -> Option<Vec<u8>> {
                None
            }
        }
        let text = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: write\n    agent: k-developer\n  - name: review\n    agent: k-developer\n    on_fail: write\n";
        let workflow = crate::check_text("t", text, &NoFiles, None)
            .workflow
            .expect("valid");
        let stage = |name: &str, status| StageState {
            name: name.to_string(),
            status,
            reported_outputs: Vec::new(),
            detail: None,
            iteration: 1,
            passes: Vec::new(),
            wait_ends_at: Some(1_793_885_400_000),
        };
        let mut run = start_state(vec![
            stage("write", StageStatus::Passed),
            stage("review", StageStatus::Blocked(Reason::Rejected)),
        ]);
        reset_body(&mut run, &workflow, 0, 1, 2);
        assert!(run.stages.iter().all(|s| s.wait_ends_at.is_none()));
        assert!(run.stages.iter().all(|s| s.status == StageStatus::Pending));
    }

    fn start_state(stages: Vec<StageState>) -> Run {
        Run {
            run_id: "20261105-1230-abcde".to_string(),
            workflow: "t".to_string(),
            harness: "fake".to_string(),
            goal: "g".to_string(),
            status: RunStatus::Running,
            started_at: 0,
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
}
