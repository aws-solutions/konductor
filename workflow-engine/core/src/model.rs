// SPDX-License-Identifier: Apache-2.0
//! The resolved workflow: what a file that passes every check means, with defaults applied and prompt files read.

use std::collections::BTreeMap;

use crate::json::Json;
use crate::template::Template;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Workflow {
    pub format: String,
    pub name: String,
    pub version: String,
    pub intent: Intent,
    /// The declared params. `goal` is always present, declared or not.
    pub params: BTreeMap<String, Param>,
    pub stages: Vec<Stage>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Intent {
    pub outcome: String,
    pub accept: Vec<Check>,
}

/// A check in `intent.accept`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Check {
    pub id: String,
    pub kind: CheckKind,
}

/// What a check does: look for a file, or run a program.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckKind {
    /// Passes when this path is a regular file inside the project.
    File(String),
    /// Passes when the program exits 0. The first word is the program and the others are its arguments, with no shell.
    Run(Vec<String>),
}

impl Check {
    /// The check as JSON: its id and the one key that names its kind.
    pub fn to_json(&self) -> Json {
        let mut object = Json::object();
        object.insert("id", Json::str(&self.id));
        match &self.kind {
            CheckKind::File(path) => object.insert("file", Json::str(path)),
            CheckKind::Run(argv) => object.insert(
                "run",
                Json::Array(argv.iter().map(|w| Json::str(w)).collect()),
            ),
        }
        object
    }
}

impl Workflow {
    /// Whether any stage takes typed messages while it runs.
    pub fn has_typed_input(&self) -> bool {
        self.stages.iter().any(|stage| stage.typed_input)
    }

    /// Whether any stage waits for a person.
    pub fn has_gate(&self) -> bool {
        self.stages.iter().any(|stage| stage.gate.is_some())
    }

    /// Whether any stage runs another workflow.
    pub fn has_uses(&self) -> bool {
        self.stages.iter().any(|stage| stage.uses.is_some())
    }

    /// Whether any check of `intent.accept` runs a program.
    pub fn has_run_check(&self) -> bool {
        self.intent
            .accept
            .iter()
            .any(|check| matches!(check.kind, CheckKind::Run(_)))
    }
}

/// The type of a param. Only `string` exists in this release.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParamType {
    String,
}

/// A param as the file wrote it: a key the file leaves out is `None`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Param {
    pub description: Option<String>,
    pub default: Option<String>,
    pub required: Option<bool>,
    pub kind: Option<ParamType>,
}

/// An agent stage. `outcome` is the optional line saying what the stage should produce. `prompt` is the authored prompt text, from `prompt` or read from `prompt_file`. A stage with
/// neither has none, and the runner then uses its fallback line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stage {
    pub name: String,
    pub agent: String,
    pub outcome: Option<String>,
    pub prompt: Option<String>,
    pub prompt_file: Option<String>,
    /// The files this stage must leave behind, as output name and path, in the order the file declares them.
    pub outputs: Vec<(String, String)>,
    /// The ids of the checks that must pass before this stage does, in the order the file lists them.
    pub done_when: Vec<String>,
    /// Whether a person may type messages to the stage's agent while it runs (`typed_input`). Off unless the file
    /// turns it on.
    pub typed_input: bool,
    /// `prompt` parsed for references, when it holds any. The runner renders it with the params of the run.
    pub template: Option<Template>,
    /// The loop this stage ends, when the file gives it `on_fail`. The stage is the tail of the loop.
    pub on_fail: Option<LoopRule>,
    /// Set for a stage that waits for a person. A gate has no agent, so `agent` is empty, and it has no prompt, checks or
    /// typed input.
    pub gate: Option<Gate>,
    /// Set for a stage that runs another workflow, to the `uses` value as written. Such a stage has no agent, so
    /// `agent` is empty, and it has no prompt or typed input.
    pub uses: Option<String>,
    /// The `with` values of a `uses` stage, as param name and value as written, in the order of the file. Empty for
    /// every other stage.
    pub with: Vec<(String, String)>,
}

/// The params of the child run of a `uses` stage (spec: "The child's params"). The goal is the parent's. Each `with`
/// value renders as a prompt does, from the parent's params and the declared paths of the earlier stages' outputs, and
/// wins. Each other param of the child that the parent also has takes the parent's value, given or by its default. A
/// param with neither is left out, so the child's own default applies. `parent` holds the parent's params that have a
/// value, the goal included, with each default already applied, as [`crate::runner::Prepared::params`] holds them.
pub fn child_params(
    stage: &Stage,
    child: &Workflow,
    parent: &BTreeMap<String, String>,
    outputs: &BTreeMap<(String, String), String>,
) -> BTreeMap<String, String> {
    let values = crate::template::Values {
        params: parent,
        outputs,
    };
    let mut params: BTreeMap<String, String> = child
        .params
        .keys()
        .filter_map(|name| Some((name.clone(), parent.get(name)?.clone())))
        .collect();
    for (name, value) in &stage.with {
        params.insert(name.clone(), crate::template::parse(value).render(&values));
    }
    params
}

/// The `with` values of a stage as a mapping of param name to value, as written and in the order of the file.
pub fn with_json(with: &[(String, String)]) -> Json {
    let mut object = Json::ordered();
    for (name, value) in with {
        object.insert(name, Json::str(value));
    }
    object
}

/// What a refusal says while no step runs a `uses` stage. Steps 7e and 7e9 of the plan lift it.
pub const USES_NOT_RUN: &str = "This build does not run used workflows here.";

/// The kind of a gate, the stage-kind key that names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateKind {
    /// `human_review`: a person approves or rejects.
    Review,
    /// `human_input`: a person types the answers to the questions in `outputs`.
    Input,
}

impl GateKind {
    /// The key of the file that names the kind.
    pub const fn key(self) -> &'static str {
        match self {
            GateKind::Review => "human_review",
            GateKind::Input => "human_input",
        }
    }
}

/// A stage that waits for a person: its kind and the instruction the person reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Gate {
    pub kind: GateKind,
    pub instruction: String,
}

/// What a failed tail does: where the run goes back to, how many passes the body may have, and what happens when the
/// last pass fails. A key the file leaves out has its default.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoopRule {
    /// The name of the entry stage: the tail itself or an earlier stage.
    pub target: String,
    pub max_iterations: u32,
    pub on_exhausted: OnExhausted,
}

/// The default of `max_iterations`.
pub const DEFAULT_MAX_ITERATIONS: u32 = 3;

/// What an exhausted loop does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OnExhausted {
    Halt,
    Continue,
}

impl OnExhausted {
    pub const fn as_str(self) -> &'static str {
        match self {
            OnExhausted::Halt => "halt",
            OnExhausted::Continue => "continue",
        }
    }
}

impl Workflow {
    /// The bodies of the loops, each as the index of its entry and of its tail, in the order of the tails. A target that
    /// names no stage at or before its tail is not a body: a checked workflow has none.
    pub fn loop_bodies(&self) -> Vec<(usize, usize)> {
        self.stages
            .iter()
            .enumerate()
            .filter_map(|(tail, stage)| {
                let rule = stage.on_fail.as_ref()?;
                let entry = self.stages[..=tail]
                    .iter()
                    .position(|other| other.name == rule.target)?;
                Some((entry, tail))
            })
            .collect()
    }

    /// Whether the stage at `index` is in the body of a loop.
    pub fn in_loop_body(&self, index: usize) -> bool {
        self.loop_bodies()
            .iter()
            .any(|(entry, tail)| (*entry..=*tail).contains(&index))
    }

    /// The resolved workflow as JSON. Keys are sorted, except that the `outputs` of a stage keep the order of the
    /// file, as the stage prompt lists them, and so do its `with` values. Nothing in it names a machine path, and the
    /// same workflow always gives the same bytes whatever order its other keys had in the file.
    pub fn to_json(&self) -> Json {
        let mut root = Json::object();
        root.insert("format", Json::str(&self.format));
        root.insert("name", Json::str(&self.name));
        root.insert("version", Json::str(&self.version));

        let mut intent = Json::object();
        intent.insert("outcome", Json::str(&self.intent.outcome));
        let accept = self.intent.accept.iter().map(Check::to_json).collect();
        intent.insert("accept", Json::Array(accept));
        root.insert("intent", intent);

        let mut params = Json::object();
        for (name, param) in &self.params {
            let mut object = Json::object();
            if let Some(description) = &param.description {
                object.insert("description", Json::str(description));
            }
            if let Some(default) = &param.default {
                object.insert("default", Json::str(default));
            }
            if let Some(ParamType::String) = param.kind {
                object.insert("type", Json::str("string"));
            }
            if let Some(required) = param.required {
                object.insert("required", Json::Bool(required));
            }
            params.insert(name, object);
        }
        root.insert("params", params);

        let stages = self
            .stages
            .iter()
            .map(|stage| {
                let mut object = Json::object();
                object.insert("name", Json::str(&stage.name));
                // A `uses` stage shows its value as written, and the workflow it names is not expanded.
                match (&stage.gate, &stage.uses) {
                    (Some(gate), _) => object.insert(gate.kind.key(), Json::str(&gate.instruction)),
                    (None, Some(uses)) => object.insert("uses", Json::str(uses)),
                    (None, None) => object.insert("agent", Json::str(&stage.agent)),
                }
                if !stage.with.is_empty() {
                    object.insert("with", with_json(&stage.with));
                }
                if let Some(outcome) = &stage.outcome {
                    object.insert("outcome", Json::str(outcome));
                }
                if let Some(prompt) = &stage.prompt {
                    object.insert("prompt", Json::str(prompt));
                }
                if let Some(path) = &stage.prompt_file {
                    object.insert("prompt_file", Json::str(path));
                }
                if !stage.outputs.is_empty() {
                    let mut outputs = Json::ordered();
                    for (name, path) in &stage.outputs {
                        outputs.insert(name, Json::str(path));
                    }
                    object.insert("outputs", outputs);
                }
                if !stage.done_when.is_empty() {
                    object.insert(
                        "done_when",
                        Json::Array(stage.done_when.iter().map(|id| Json::str(id)).collect()),
                    );
                }
                if stage.typed_input {
                    object.insert("typed_input", Json::Bool(true));
                }
                if let Some(rule) = &stage.on_fail {
                    object.insert("on_fail", Json::str(&rule.target));
                    object.insert("max_iterations", Json::number(rule.max_iterations as usize));
                    object.insert("on_exhausted", Json::str(rule.on_exhausted.as_str()));
                }
                object
            })
            .collect();
        root.insert("stages", Json::Array(stages));
        root
    }
}
