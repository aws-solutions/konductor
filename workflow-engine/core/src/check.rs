// SPDX-License-Identifier: Apache-2.0
//! The checks of a workflow file: "Rules for every file" and "Keys" of the spec.
//!
//! The loader reads the YAML. This module reads the tree it gives, reports every finding it can in one pass, and
//! builds the resolved workflow when there is none.

use std::collections::{BTreeMap, BTreeSet};

use crate::check_data::{template_of, Pending, Place, StageInfo};
use crate::diagnostic::{Code, Diagnostic};
use crate::json::Json;
use crate::keys::{
    display_path, honored_names, is_stage_kind, status, KeyStatus, Slice, BUILD_SLICE,
    INTENT_STRING_FORM,
};
use crate::limits::{
    MAX_LOOP_ITERATIONS, MAX_LOOP_SESSIONS, MAX_OUTCOME_CHARS, MAX_PROMPT_CHARS, MAX_STAGES,
    MIN_ITERATIONS, MIN_STAGES,
};
use crate::model::{
    Check, CheckKind, GateKind, Intent, LoopRule, OnExhausted, Param, Stage, Workflow,
    DEFAULT_MAX_ITERATIONS,
};
use crate::report::{quote, to_diagnostics, Problem, Seg, Span};
use crate::resolve::Reach;
use crate::rules::{
    code_points, decode_file, is_name, is_reserved_stage_name, is_semver, path_problem, NAME_RULE,
};
use crate::source::WorkflowSource;
use crate::source_map::SourceMap;
use crate::trust::TrustInputs;
use crate::used::{Clean, Shared};
use crate::yaml::{load, Entry, Map, Node, ScalarKind};

/// The result of checking one workflow.
#[derive(Debug)]
pub struct Checked {
    /// The name the workflow was looked up by.
    pub name: String,
    /// The resolved workflow, present exactly when there are no diagnostics.
    pub workflow: Option<Workflow>,
    pub diagnostics: Vec<Diagnostic>,
    /// The number of entries in `stages`, counted even when the file has errors.
    pub stage_count: usize,
    /// The bytes that were parsed, for the trust hash.
    pub trust_inputs: TrustInputs,
}

impl Checked {
    /// The number of errors. Every diagnostic of this release is one.
    pub fn errors(&self) -> usize {
        self.diagnostics.len()
    }

    pub fn is_valid(&self) -> bool {
        self.errors() == 0
    }

    /// The report of `flow check --json`. Keys are sorted.
    pub fn report_json(&self) -> Json {
        let mut root = Json::object();
        root.insert("name", Json::str(&self.name));
        root.insert(
            "diagnostics",
            Json::Array(self.diagnostics.iter().map(Diagnostic::to_json).collect()),
        );
        root.insert("errors", Json::number(self.errors()));
        root.insert("warnings", Json::number(0));
        root.insert("infos", Json::number(0));
        let mut counts = Json::object();
        counts.insert("stages", Json::number(self.stage_count));
        let mut summary = Json::object();
        summary.insert("valid", Json::Bool(self.is_valid()));
        summary.insert("counts", counts);
        root.insert("summary", summary);
        root
    }
}

/// Checks the text of workflow `name` as a build at [`BUILD_SLICE`]. `name` is the file name without `.yml`, and must
/// follow the name pattern. Prompt files are read through `source`, and the workflows that its `uses` stages name
/// through `reach`. With no reach, or one whose resolver reads no files, no target is read.
///
/// A build checks only the slice it is: a key beyond [`BUILD_SLICE`] is not read, so a build that took it would accept
/// a key it ignores. How a build at another slice treats each key is [`crate::keys::status`].
pub fn check_text(
    name: &str,
    text: &str,
    source: &dyn WorkflowSource,
    reach: Option<Reach<'_>>,
) -> Checked {
    let reach = reach.filter(|reach| reach.resolver.reads_files());
    let used = Shared::default();
    if let Some(reach) = reach {
        // The checked file is on every path of the walk, whatever text of it a resolver would find.
        used.borrow_mut().on_path(reach.place, name);
    }
    check_with(name, text, source, reach, used).0
}

/// The check of a used workflow, which reads its own targets through the walk of the file that reaches it, and what
/// the walk keeps of it when it checks clean.
pub(crate) fn check_reached(
    name: &str,
    text: &str,
    source: &dyn WorkflowSource,
    reach: Reach<'_>,
    used: Shared,
) -> (Checked, Clean) {
    check_with(name, text, source, Some(reach), used)
}

fn check_with(
    name: &str,
    text: &str,
    source: &dyn WorkflowSource,
    reach: Option<Reach<'_>>,
    used: Shared,
) -> (Checked, Clean) {
    let build = BUILD_SLICE;
    let map = SourceMap::new(text);
    let loaded = load(text, &map);
    let unreadable = loaded.is_unreadable();
    let mut checker = Checker {
        name,
        text,
        source,
        build,
        problems: loaded.problems,
        stage_names: Vec::new(),
        check_ids: BTreeSet::new(),
        declared_params: BTreeSet::new(),
        stage_infos: Vec::new(),
        loops: Vec::new(),
        gates: BTreeMap::new(),
        uses_values: BTreeMap::new(),
        uses_worst: BTreeMap::new(),
        uses_input: BTreeSet::new(),
        reaches_review: false,
        worst_case: 0,
        reach,
        used,
        file_params: None,
        output_paths: Vec::new(),
        prompt_bytes: BTreeMap::new(),
        prompt_reads: BTreeMap::new(),
    };
    let mut workflow = None;
    if let Some(Node::Map(root)) = &loaded.root {
        checker.stage_names = stage_names(root);
        if !unreadable {
            workflow = checker.read_root(root);
        }
    } else if !unreadable {
        // No document at all (empty text) has no span of its own, so it is reported at the start.
        let span = loaded.root.as_ref().map_or(Span::default(), Node::span);
        checker.report(
            Code::NotAMapping,
            &[],
            span,
            "The workflow must be a mapping.",
        );
    }
    let stage_count = checker.stage_names.len();
    let diagnostics = to_diagnostics(
        checker.problems,
        &format!("{name}.yml"),
        &map,
        &checker.stage_names,
    );
    let workflow = if diagnostics.is_empty() {
        workflow
    } else {
        None
    };
    let checked = Checked {
        name: name.to_string(),
        workflow,
        diagnostics,
        stage_count,
        trust_inputs: TrustInputs::new(text.as_bytes().to_vec(), checker.prompt_bytes),
    };
    let has = |kind: GateKind| checker.gates.values().any(|gate| *gate == kind);
    let clean = Clean {
        params: checked
            .workflow
            .as_ref()
            .map(|workflow| workflow.params.clone())
            .unwrap_or_default(),
        worst_case: checker.worst_case,
        reaches_input: has(GateKind::Input) || !checker.uses_input.is_empty(),
        reaches_review: has(GateKind::Review) || checker.reaches_review,
    };
    (checked, clean)
}

/// The name that addresses each stage in a path: usable (a name that is not reserved) and not used before.
fn stage_names(root: &Map) -> Vec<Option<String>> {
    let stages = root
        .entries
        .iter()
        .find(|e| e.key.text == "stages")
        .map(|e| &e.value);
    let Some(Node::Seq(list)) = stages else {
        return Vec::new();
    };
    let mut used = BTreeSet::new();
    list.items
        .iter()
        .map(|item| {
            let Node::Map(stage) = item else { return None };
            let first = stage.entries.iter().find(|e| e.key.text == "name")?;
            let Node::Scalar(value) = &first.value else {
                return None;
            };
            let usable =
                value.is_string() && is_name(&value.text) && !is_reserved_stage_name(&value.text);
            if usable && used.insert(value.text.clone()) {
                Some(value.text.clone())
            } else {
                None
            }
        })
        .collect()
}

/// An `on_fail` as read, to be checked once every stage is known.
struct LoopInfo {
    /// The index of the tail stage.
    index: usize,
    /// The path and the span of the `on_fail` value, where the loop's diagnostics are reported.
    at: Vec<Seg>,
    span: Span,
    target: String,
    /// `None` when `max_iterations` or `on_exhausted` had a diagnostic, so the loop has no body.
    max_iterations: Option<u32>,
}

/// The body of a loop that has no diagnostic: the stages from the entry to the tail.
struct Body {
    entry: usize,
    tail: usize,
    max_iterations: u32,
    at: Vec<Seg>,
    span: Span,
}

/// How a message names the stage at `index`: its name, or its place in the list when it has no usable name.
fn stage_label(names: &[Option<String>], index: usize) -> String {
    names
        .get(index)
        .and_then(Clone::clone)
        .unwrap_or_else(|| format!("stage {}", index + 1))
}

pub(crate) struct Checker<'a> {
    name: &'a str,
    // The workflow text, to find where a match inside a value lies.
    pub(crate) text: &'a str,
    source: &'a dyn WorkflowSource,
    build: Slice,
    pub(crate) problems: Vec<Problem>,
    stage_names: Vec<Option<String>>,
    pub(crate) check_ids: BTreeSet<String>,
    // The names of the params the file declares, for the references of the prompts.
    pub(crate) declared_params: BTreeSet<String>,
    // What the references of each stage need, to be checked once every stage is read.
    pub(crate) stage_infos: Vec<StageInfo>,
    // The loops the stages declare, to be checked once every stage is read.
    loops: Vec<LoopInfo>,
    // The kind of each stage that is a gate, by the stage's place in the list.
    pub(crate) gates: BTreeMap<usize, GateKind>,
    // The place of each `uses` value by stage index: a `uses` stage that takes the total over the limit reports there.
    pub(crate) uses_values: BTreeMap<usize, (Vec<Seg>, Span)>,
    // The worst case of the used workflow of each `uses` stage whose target checks clean, by stage index.
    pub(crate) uses_worst: BTreeMap<usize, usize>,
    // The `uses` stages whose used workflow checks clean and reaches a `human_input` stage, at any depth.
    pub(crate) uses_input: BTreeSet<usize>,
    // Whether a `uses` stage's used workflow checks clean and reaches a `human_review` stage, at any depth.
    pub(crate) reaches_review: bool,
    // The most sessions a run of this file can start, once its loops are checked.
    worst_case: usize,
    // How the targets of the `uses` stages are reached, when they are read at all.
    pub(crate) reach: Option<Reach<'a>>,
    // The workflows that the check reaches, shared with the checks of the used workflows under it.
    pub(crate) used: Shared,
    // The params this file declares, which pass their values to a used workflow's params of the same name.
    pub(crate) file_params: Option<BTreeMap<String, Param>>,
    // The paths that the stages declare as outputs, for the paths of the gates.
    pub(crate) output_paths: Vec<crate::check_gate::OutputPath>,
    // The bytes of each prompt file as read, for the trust hash.
    prompt_bytes: BTreeMap<String, Vec<u8>>,
    // What the source gave for each prompt file, the first time it was asked. Two stages that name one file get the
    // same text, so the text a stage runs is the text the trust hash covers even if the file changes between reads.
    prompt_reads: BTreeMap<String, Option<String>>,
}

pub(crate) fn child(path: &[Seg], key: &str) -> Vec<Seg> {
    let mut out = path.to_vec();
    out.push(Seg::Key(key.to_string()));
    out
}

pub(crate) fn child_index(path: &[Seg], index: usize) -> Vec<Seg> {
    let mut out = path.to_vec();
    out.push(Seg::Index(index));
    out
}

impl<'a> Checker<'a> {
    pub(crate) fn report(
        &mut self,
        code: Code,
        path: &[Seg],
        span: Span,
        message: impl Into<String>,
    ) {
        self.problems.push(Problem::new(code, path, span, message));
    }

    /// The first entry of each key that this build honors. A repeated key is already a `DUPLICATE_KEY`, and the check
    /// goes on as if it were not there. A key of a later slice and a key that no slice plans are reported here.
    pub(crate) fn entries<'n>(
        &mut self,
        map: &'n Map,
        path: &[Seg],
        prefix: &str,
    ) -> BTreeMap<&'n str, &'n Entry> {
        let mut honored = BTreeMap::new();
        for entry in map.entries.iter().filter(|e| !e.duplicate) {
            let key = entry.key.text.as_str();
            let at = child(path, key);
            match status(prefix, key, self.build) {
                KeyStatus::Honored => {
                    honored.insert(key, entry);
                }
                KeyStatus::Later(slice) => {
                    let message = format!(
                        "`{}` is not supported by this build.",
                        display_path(prefix, key)
                    );
                    let problem =
                        Problem::new(Code::NotSupportedByThisBuild, &at, entry.key.span, message)
                            .with_slice(slice);
                    self.problems.push(problem);
                }
                KeyStatus::Unknown => {
                    let mut message = format!("Unknown key {}.", quote(key));
                    if prefix.is_empty() && key == "description" {
                        message.push_str(
                            " A `description` for a workflow is planned, not supported yet.",
                        );
                    }
                    let mut problem = Problem::new(Code::UnknownKey, &at, entry.key.span, message);
                    if let Some(near) = suggest(key, &honored_names(prefix, self.build)) {
                        problem = problem.with_suggestion(near);
                    }
                    self.problems.push(problem);
                }
            }
        }
        honored
    }

    /// The mapping a list entry must be, or `None` after a `NOT_A_MAPPING`.
    fn mapping_at<'n>(&mut self, node: &'n Node, path: &[Seg], message: &str) -> Option<&'n Map> {
        if let Node::Map(map) = node {
            return Some(map);
        }
        self.report(Code::NotAMapping, path, node.span(), message);
        None
    }

    pub(crate) fn missing(
        &mut self,
        mapping: &Map,
        path: &[Seg],
        key: &str,
        suggestion: Option<&str>,
    ) {
        let message = format!("The mapping needs the key `{key}`.");
        let mut problem = Problem::new(Code::MissingKey, path, mapping.span, message);
        if let Some(text) = suggestion {
            problem = problem.with_suggestion(text);
        }
        self.problems.push(problem);
    }

    /// The string value of an entry, or `None` after a `WRONG_TYPE`.
    pub(crate) fn string_of<'n>(&mut self, entry: &'n Entry, path: &[Seg]) -> Option<&'n str> {
        if let Node::Scalar(scalar) = &entry.value {
            if scalar.is_string() {
                return Some(&scalar.text);
            }
        }
        let message = format!("`{}` must be a string.", entry.key.text);
        self.report(Code::WrongType, path, entry.value_span(), message);
        None
    }

    /// A string that follows the name pattern, or `None` after a report.
    fn name_of<'n>(&mut self, entry: &'n Entry, path: &[Seg]) -> Option<&'n str> {
        let text = self.string_of(entry, path)?;
        if is_name(text) {
            return Some(text);
        }
        let message = format!("`{}` {NAME_RULE}.", entry.key.text);
        self.report(Code::InvalidName, path, entry.value_span(), message);
        None
    }

    /// A string between 1 and `max` code points.
    pub(crate) fn text_of<'n>(
        &mut self,
        entry: &'n Entry,
        path: &[Seg],
        max: usize,
    ) -> Option<&'n str> {
        let text = self.string_of(entry, path)?;
        self.length_ok(text, entry, path, max).then_some(text)
    }

    fn length_ok(&mut self, text: &str, entry: &Entry, path: &[Seg], max: usize) -> bool {
        let length = code_points(text);
        if (1..=max).contains(&length) {
            return true;
        }
        let message = format!("`{}` must have 1 to {max} characters.", entry.key.text);
        self.report(Code::InvalidValue, path, entry.value_span(), message);
        false
    }

    /// A string that follows the path rules, or `None` after a report.
    pub(crate) fn path_of<'n>(&mut self, entry: &'n Entry, path: &[Seg]) -> Option<&'n str> {
        let text = self.string_of(entry, path)?;
        match path_problem(text) {
            None => Some(text),
            Some(problem) => {
                let message = format!(
                    "`{}` {}. A path is relative, uses `/`, has no `..` and is not absolute.",
                    entry.key.text,
                    problem.reason()
                );
                self.report(Code::InvalidValue, path, entry.value_span(), message);
                None
            }
        }
    }

    fn read_root(&mut self, root: &Map) -> Option<Workflow> {
        let top = self.entries(root, &[], "");
        let format = self.read_format(top.get("format").copied(), root);
        let name = self.read_workflow_name(top.get("name").copied());
        let version = self.read_version(top.get("version").copied(), root);
        let intent = self.read_intent(top.get("intent").copied(), root);
        let params = self.read_all_params(top.get("params").copied());
        self.file_params = params.clone();
        let stages = self.read_stages(top.get("stages").copied(), root);
        if !self.problems.is_empty() {
            return None;
        }
        Some(Workflow {
            format: format?,
            name: name?,
            version: version?,
            intent: intent?,
            params: params?,
            stages: stages?,
        })
    }

    fn read_format(&mut self, entry: Option<&Entry>, root: &Map) -> Option<String> {
        let Some(entry) = entry else {
            self.missing(root, &[], "format", Some("format: konductor/1"));
            return None;
        };
        // Any value but `konductor/1` is UNSUPPORTED_FORMAT, whatever its type.
        let text = match &entry.value {
            Node::Scalar(scalar) if scalar.is_string() => Some(scalar.text.as_str()),
            _ => None,
        };
        if text == Some("konductor/1") {
            return text.map(str::to_string);
        }
        let message = match text {
            Some(text) => format!(
                "The format {} is not supported. This build reads `konductor/1`.",
                quote(text)
            ),
            None => "The format is not supported. This build reads `konductor/1`.".to_string(),
        };
        let problem = Problem::new(
            Code::UnsupportedFormat,
            &child(&[], "format"),
            entry.value_span(),
            message,
        );
        self.problems.push(problem);
        None
    }

    fn read_workflow_name(&mut self, entry: Option<&Entry>) -> Option<String> {
        let Some(entry) = entry else {
            return Some(self.name.to_string());
        };
        let at = child(&[], "name");
        let text = self.name_of(entry, &at)?;
        if text != self.name {
            let message = format!("`name` must be `{}`, the name of the file.", self.name);
            self.report(Code::NameMismatch, &at, entry.value_span(), message);
            return None;
        }
        Some(text.to_string())
    }

    fn read_version(&mut self, entry: Option<&Entry>, root: &Map) -> Option<String> {
        let Some(entry) = entry else {
            self.missing(root, &[], "version", None);
            return None;
        };
        let at = child(&[], "version");
        let scalar = match &entry.value {
            Node::Scalar(scalar) if scalar.is_string() => scalar,
            _ => {
                let message = "`version` must be a string such as `0.1.0`.";
                self.report(Code::WrongType, &at, entry.value_span(), message);
                return None;
            }
        };
        if is_semver(&scalar.text) {
            return Some(scalar.text.clone());
        }
        let message = "`version` must be three numbers joined by dots, as in `0.1.0`.";
        let problem = Problem::new(Code::InvalidValue, &at, entry.value_span(), message)
            .with_suggestion("0.1.0");
        self.problems.push(problem);
        None
    }

    fn read_intent(&mut self, entry: Option<&Entry>, root: &Map) -> Option<Intent> {
        let Some(entry) = entry else {
            self.missing(root, &[], "intent", None);
            return None;
        };
        let at = child(&[], "intent");
        match &entry.value {
            Node::Map(map) => self.read_intent_map(map, &at),
            Node::Scalar(scalar) if scalar.is_string() => {
                let message = "The string form of `intent` is not supported yet. Write `intent` as a mapping with an \
                               `outcome`.";
                let problem = Problem::new(
                    Code::NotSupportedByThisBuild,
                    &at,
                    entry.value_span(),
                    message,
                )
                .with_slice(INTENT_STRING_FORM);
                self.problems.push(problem);
                None
            }
            _ => {
                self.report(
                    Code::WrongType,
                    &at,
                    entry.value_span(),
                    "`intent` must be a mapping with an `outcome`.",
                );
                None
            }
        }
    }

    fn read_intent_map(&mut self, map: &Map, at: &[Seg]) -> Option<Intent> {
        let entries = self.entries(map, at, "intent.");
        let outcome = match entries.get("outcome") {
            Some(entry) => self.read_outcome(entry, &child(at, "outcome")),
            None => {
                self.missing(map, at, "outcome", None);
                None
            }
        };
        let accept = match entries.get("accept") {
            Some(entry) => self.read_accept(entry, &child(at, "accept")),
            None => Some(Vec::new()),
        };
        Some(Intent {
            outcome: outcome?,
            accept: accept?,
        })
    }

    pub(crate) fn read_outcome(&mut self, entry: &Entry, at: &[Seg]) -> Option<String> {
        let text = self.string_of(entry, at)?;
        let problem = if text.is_empty() {
            Some("must not be empty".to_string())
        } else if text.contains(['\n', '\r']) {
            Some("must be one line".to_string())
        } else if code_points(text) > MAX_OUTCOME_CHARS {
            Some(format!("must have at most {MAX_OUTCOME_CHARS} characters"))
        } else {
            None
        };
        match problem {
            None => Some(text.to_string()),
            Some(reason) => {
                let message = format!("`outcome` {reason}.");
                self.report(Code::InvalidValue, at, entry.value_span(), message);
                None
            }
        }
    }

    fn read_accept(&mut self, entry: &Entry, at: &[Seg]) -> Option<Vec<Check>> {
        let Node::Seq(list) = &entry.value else {
            self.report(
                Code::WrongType,
                at,
                entry.value_span(),
                "`accept` must be a list of checks.",
            );
            return None;
        };
        let mut checks = Vec::new();
        let mut complete = true;
        for (index, item) in list.items.iter().enumerate() {
            let item_at = child_index(at, index);
            // A check that is not a mapping is a value of the wrong kind. `NOT_A_MAPPING` is for the root and a stage.
            let Node::Map(map) = item else {
                self.report(
                    Code::WrongType,
                    &item_at,
                    item.span(),
                    "A check must be a mapping.",
                );
                complete = false;
                continue;
            };
            match self.read_check(map, &item_at) {
                Some(check) => checks.push(check),
                None => complete = false,
            }
        }
        complete.then_some(checks)
    }

    fn read_check(&mut self, map: &Map, at: &[Seg]) -> Option<Check> {
        let entries = self.entries(map, at, "intent.accept[].");
        let id = match entries.get("id") {
            Some(entry) => self.read_check_id(entry, &child(at, "id")),
            None => {
                self.missing(map, at, "id", None);
                None
            }
        };
        // Both values are read, so a problem in either is reported, and then the count of kinds is.
        let file = entries
            .get("file")
            .map(|entry| self.path_of(entry, &child(at, "file")).map(str::to_string));
        let run = entries
            .get("run")
            .map(|entry| self.read_argv(entry, &child(at, "run")));
        if entries.contains_key("file") == entries.contains_key("run") {
            self.report(
                Code::InvalidValue,
                at,
                map.span,
                "A check needs exactly one of `file` and `run`.",
            );
        }
        let kind = match (file, run) {
            (Some(file), None) => CheckKind::File(file?),
            (None, Some(run)) => CheckKind::Run(run?),
            _ => return None,
        };
        Some(Check { id: id?, kind })
    }

    fn read_check_id(&mut self, entry: &Entry, at: &[Seg]) -> Option<String> {
        let text = self.name_of(entry, at)?;
        if !self.check_ids.insert(text.to_string()) {
            let message = format!("The check id {} is already used.", quote(text));
            self.report(Code::InvalidValue, at, entry.value_span(), message);
            return None;
        }
        Some(text.to_string())
    }

    fn read_stages(&mut self, entry: Option<&Entry>, root: &Map) -> Option<Vec<Stage>> {
        let Some(entry) = entry else {
            self.missing(root, &[], "stages", None);
            return None;
        };
        let at = child(&[], "stages");
        let Node::Seq(list) = &entry.value else {
            self.report(
                Code::WrongType,
                &at,
                entry.value_span(),
                "`stages` must be a list.",
            );
            return None;
        };
        let mut complete = true;
        if !(MIN_STAGES..=MAX_STAGES).contains(&list.items.len()) {
            let message = format!("`stages` must have {MIN_STAGES} to {MAX_STAGES} entries.");
            self.report(Code::InvalidValue, &at, list.span, message);
            complete = false;
        }
        let mut used = BTreeSet::new();
        let mut stages = Vec::new();
        // Past the limit the count is reported once above, and the stages beyond it are not read, so the number of
        // findings stays bounded whatever the size of the list.
        for (index, item) in list.items.iter().enumerate().take(MAX_STAGES) {
            let item_at = child_index(&at, index);
            let Some(map) = self.mapping_at(item, &item_at, "A stage must be a mapping.") else {
                complete = false;
                continue;
            };
            match self.read_stage(map, &item_at, index, &mut used) {
                Some(stage) => stages.push(stage),
                None => complete = false,
            }
        }
        self.check_references();
        self.check_loops();
        self.check_gate_paths();
        complete.then_some(stages)
    }

    fn read_stage(
        &mut self,
        map: &Map,
        at: &[Seg],
        index: usize,
        used: &mut BTreeSet<String>,
    ) -> Option<Stage> {
        let entries = self.entries(map, at, "stages[].");
        let name = match entries.get("name") {
            Some(entry) => self.read_stage_name(entry, &child(at, "name"), used),
            None => {
                self.missing(map, at, "name", None);
                None
            }
        };

        // A stage has exactly one key that says what kind of stage it is. Keys of a later slice count, so a stage
        // that only has `run` is reported for that key and not also as having no kind.
        let kinds = map
            .entries
            .iter()
            .filter(|e| !e.duplicate && is_stage_kind(&e.key.text))
            .count();
        if kinds == 0 {
            let message = "A stage needs a kind. Add `agent` with the id of an installed agent.";
            self.report(Code::StageKindMissing, at, map.span, message);
        } else if kinds > 1 {
            let message = "A stage must have exactly one kind key, and this one has more than one.";
            self.report(Code::StageKindAmbiguous, at, map.span, message);
        }
        // A stage with `agent` is an agent stage whatever other kind keys it has: those are reported as ambiguous and
        // nothing more is said about them.
        let gate_kind = if entries.contains_key("agent") {
            None
        } else if entries.contains_key("human_review") && entries.contains_key("human_input") {
            // Reported as ambiguous and read no further, but the stage still exists for the references to its outputs.
            self.stage_infos.push(StageInfo {
                name,
                outputs: entries
                    .get("outputs")
                    .map(|entry| Self::well_formed_output_names(entry))
                    .unwrap_or_default(),
                references: None,
                with: Vec::new(),
            });
            return None;
        } else if entries.contains_key("human_review") {
            Some(GateKind::Review)
        } else if entries.contains_key("human_input") {
            Some(GateKind::Input)
        } else {
            None
        };
        if let Some(kind) = gate_kind {
            return self.read_gate(kind, map, at, index, &entries, name);
        }
        // As with a gate, `agent` wins: a stage with both is an agent stage reported as ambiguous.
        if let (false, Some(entry)) = (entries.contains_key("agent"), entries.get("uses")) {
            return self.read_uses(entry, map, at, index, &entries, name);
        }
        let agent = entries
            .get("agent")
            .and_then(|entry| self.name_of(entry, &child(at, "agent")).map(str::to_string));
        // Beside `uses` the stage is only ambiguous, so its `with` is not reported.
        let with_refused = entries
            .get("with")
            .filter(|_| !entries.contains_key("uses"))
            .map(|entry| self.refuse_with(entry, at, "an agent"))
            .is_some();

        // The same one-line rule and the same messages as `intent.outcome`.
        let outcome = entries
            .get("outcome")
            .map(|entry| self.read_outcome(entry, &child(at, "outcome")));

        let mut references: Option<Pending> = None;
        let inline = entries.get("prompt").map(|entry| {
            let prompt_at = child(at, "prompt");
            let text = self.text_of(entry, &prompt_at, MAX_PROMPT_CHARS)?;
            if !self.nul_free(text, entry.value_span(), &prompt_at, "`prompt`") {
                return None;
            }
            references = template_of(text).map(|template| Pending {
                template,
                at: prompt_at,
                place: Place::Inline(entry.value_span()),
            });
            Some(text.to_string())
        });
        let file = entries.get("prompt_file").map(|entry| {
            let file_at = child(at, "prompt_file");
            self.path_of(entry, &file_at).and_then(|path| {
                if inline.is_some() {
                    let message = "Use `prompt` or `prompt_file`, not both.";
                    self.report(Code::InvalidValue, &file_at, entry.value_span(), message);
                    return None;
                }
                let text = self.read_prompt_file(path, entry, &file_at)?;
                references = template_of(&text).map(|template| Pending {
                    template,
                    at: file_at.clone(),
                    place: Place::File(entry.value_span()),
                });
                Some((path.to_string(), text))
            })
        });

        let outputs = entries
            .get("outputs")
            .map(|entry| self.read_outputs(entry, at));
        let done_when = entries
            .get("done_when")
            .map(|entry| self.read_done_when(entry, at));
        let typed_input = entries
            .get("typed_input")
            .map(|entry| self.read_typed_input(entry, &child(at, "typed_input")));
        let on_fail = self.read_loop(&entries, map, at, index, None);
        self.note_outputs(entries.get("outputs").copied(), at, index, false);
        let declared: BTreeSet<String> = entries
            .get("outputs")
            .map(|entry| Self::well_formed_output_names(entry))
            .unwrap_or_default();
        let template = references.as_ref().map(|pending| pending.template.clone());
        self.stage_infos.push(StageInfo {
            name: name.clone(),
            outputs: declared,
            references,
            with: Vec::new(),
        });

        let (prompt, prompt_file, prompt_ok) = match (inline, file) {
            (Some(Some(text)), _) => (Some(text), None, true),
            (Some(None), _) => (None, None, false),
            (None, Some(Some((path, text)))) => (Some(text), Some(path), true),
            (None, Some(None)) => (None, None, false),
            (None, None) => (None, None, true),
        };

        if !prompt_ok
            || with_refused
            || matches!(outcome, Some(None))
            || matches!(outputs, Some(None))
            || matches!(done_when, Some(None))
            || matches!(typed_input, Some(None))
        {
            return None;
        }
        Some(Stage {
            name: name?,
            agent: agent?,
            outcome: outcome.flatten(),
            prompt,
            prompt_file,
            template,
            outputs: outputs.flatten().unwrap_or_default(),
            done_when: done_when.flatten().unwrap_or_default(),
            typed_input: typed_input.flatten().unwrap_or(false),
            on_fail: on_fail.flatten(),
            gate: None,
            uses: None,
            with: Vec::new(),
        })
    }

    /// The loop keys of a stage. `None` when the stage has no `on_fail`, and `Some(None)` after a report on one of the
    /// three keys.
    pub(crate) fn read_loop(
        &mut self,
        entries: &BTreeMap<&str, &Entry>,
        map: &Map,
        at: &[Seg],
        index: usize,
        review: Option<&str>,
    ) -> Option<Option<LoopRule>> {
        let Some(on_fail) = entries.get("on_fail") else {
            if entries.contains_key("max_iterations") || entries.contains_key("on_exhausted") {
                self.missing(map, at, "on_fail", Some("on_fail: <stage>"));
            }
            return None;
        };
        let fail_at = child(at, "on_fail");
        let target = self.string_of(on_fail, &fail_at).map(str::to_string);
        let max = entries
            .get("max_iterations")
            .map(|entry| self.read_max_iterations(entry, &child(at, "max_iterations")));
        let exhausted = entries
            .get("on_exhausted")
            .map(|entry| self.read_on_exhausted(entry, &child(at, "on_exhausted")));
        let target = target?;
        let max = max.unwrap_or(Some(DEFAULT_MAX_ITERATIONS));
        let mut exhausted = exhausted.unwrap_or(Some(OnExhausted::Halt));
        // No limit lets a run go on after a person said no. `review` is the message for a stage where one can.
        if let (Some(message), Some(OnExhausted::Continue)) = (review, exhausted) {
            if let Some(entry) = entries.get("on_exhausted") {
                let place = child(at, "on_exhausted");
                self.report(Code::InvalidValue, &place, entry.value_span(), message);
            }
            exhausted = None;
        }
        let rule = match (max, exhausted) {
            (Some(max_iterations), Some(on_exhausted)) => Some(LoopRule {
                target: target.clone(),
                max_iterations,
                on_exhausted,
            }),
            _ => None,
        };
        self.loops.push(LoopInfo {
            index,
            at: fail_at,
            span: on_fail.value_span(),
            target,
            max_iterations: rule.as_ref().map(|r| r.max_iterations),
        });
        Some(rule)
    }

    fn read_max_iterations(&mut self, entry: &Entry, at: &[Seg]) -> Option<u32> {
        let Node::Scalar(scalar) = &entry.value else {
            let message = "`max_iterations` must be a whole number.";
            self.report(Code::WrongType, at, entry.value_span(), message);
            return None;
        };
        if scalar.kind != ScalarKind::Int {
            let message = "`max_iterations` must be a whole number.";
            self.report(Code::WrongType, at, entry.value_span(), message);
            return None;
        }
        // The loader tags the YAML 1.2 int forms `0o7` and `0xF` as ints too, so read those radixes here.
        let text = scalar.text.as_str();
        let value = match (text.strip_prefix("0o"), text.strip_prefix("0x")) {
            (Some(octal), _) => u32::from_str_radix(octal, 8),
            (_, Some(hex)) => u32::from_str_radix(hex, 16),
            _ => text.parse::<u32>(),
        };
        match value {
            Ok(n) if (MIN_ITERATIONS..=MAX_LOOP_ITERATIONS).contains(&n) => Some(n),
            _ => {
                let message = format!(
                    "`max_iterations` must be from {MIN_ITERATIONS} to {MAX_LOOP_ITERATIONS}."
                );
                self.report(Code::InvalidValue, at, entry.value_span(), message);
                None
            }
        }
    }

    fn read_on_exhausted(&mut self, entry: &Entry, at: &[Seg]) -> Option<OnExhausted> {
        match self.string_of(entry, at)? {
            "halt" => Some(OnExhausted::Halt),
            "continue" => Some(OnExhausted::Continue),
            _ => {
                let message = "`on_exhausted` must be `halt` or `continue`.";
                self.report(Code::InvalidValue, at, entry.value_span(), message);
                None
            }
        }
    }

    /// The rules that need every stage: the target of each `on_fail`, bodies that share a stage, and the most sessions a
    /// run can start. A loop that has a diagnostic has no body.
    fn check_loops(&mut self) {
        let loops = std::mem::take(&mut self.loops);
        let names = self.stage_names.clone();
        let mut accepted: Vec<Body> = Vec::new();
        for info in &loops {
            let entry = names
                .iter()
                .position(|name| name.as_deref() == Some(info.target.as_str()))
                .filter(|entry| *entry <= info.index);
            let Some(entry) = entry else {
                let message = format!(
                    "`on_fail` must name this stage or an earlier one, and `{}` is neither.",
                    info.target
                );
                self.report(Code::LoopTargetInvalid, &info.at, info.span, message);
                continue;
            };
            let Some(max_iterations) = info.max_iterations else {
                continue;
            };
            let body = Body {
                entry,
                tail: info.index,
                max_iterations,
                at: info.at.clone(),
                span: info.span,
            };
            if let Some(earlier) = accepted
                .iter()
                .find(|other| other.entry <= body.tail && body.entry <= other.tail)
            {
                let message = format!(
                    "The loop of `{}` shares a stage with the loop of `{}`.",
                    stage_label(&names, body.tail),
                    stage_label(&names, earlier.tail)
                );
                self.report(Code::LoopOverlap, &body.at, body.span, message);
                continue;
            }
            // A repeat would ask the same questions again, so a body holds no `human_input` stage and no `uses` stage
            // whose used workflow reaches one.
            if let Some(input) = (body.entry..=body.tail).find(|i| {
                self.gates.get(i) == Some(&GateKind::Input) || self.uses_input.contains(i)
            }) {
                let message = if self.uses_input.contains(&input) {
                    format!(
                        "The loop of `{}` holds the `uses` stage `{}`, whose used workflow reaches a `human_input` \
                         stage, and a loop body cannot hold one.",
                        stage_label(&names, body.tail),
                        stage_label(&names, input)
                    )
                } else {
                    format!(
                        "The loop of `{}` holds the `human_input` stage `{}`, and a loop body cannot hold one.",
                        stage_label(&names, body.tail),
                        stage_label(&names, input)
                    )
                };
                self.report(Code::InvalidValue, &body.at, body.span, message);
                continue;
            }
            accepted.push(body);
        }
        // Stages past the limit are not read, and `stages` reports their count once.
        self.check_loop_sessions(&accepted, names.len().min(MAX_STAGES));
    }

    /// The most sessions a run can start: each agent stage counts the passes of the body that holds it, or 1, a gate
    /// starts no session, and a `uses` stage whose target checks clean counts the worst case of its used workflow for
    /// each pass (spec: "A run has a worst case, with its children").
    fn check_loop_sessions(&mut self, bodies: &[Body], stages: usize) {
        let gates = self.gates.clone();
        let uses_worst = self.uses_worst.clone();
        let passes = |stage: usize| {
            if gates.contains_key(&stage) {
                return 0;
            }
            let each = uses_worst.get(&stage).copied().unwrap_or(1);
            bodies
                .iter()
                .find(|b| b.entry <= stage && stage <= b.tail)
                .map_or(each, |b| b.max_iterations as usize * each)
        };
        let total: usize = (0..stages).map(passes).sum();
        self.worst_case = total;
        if total <= MAX_LOOP_SESSIONS {
            return;
        }
        let mut running = 0;
        let crossing = (0..stages).find(|stage| {
            running += passes(*stage);
            running > MAX_LOOP_SESSIONS
        });
        let Some(crossing) = crossing else { return };
        let message = format!(
            "A run of this workflow can start {total} sessions, and the most is {MAX_LOOP_SESSIONS}."
        );
        // A `uses` stage that takes the total over the limit is where the author changes it (spec: "Load rules").
        if let Some((at, span)) = self.uses_values.get(&crossing).cloned() {
            self.report(Code::LoopTooLong, &at, span, message);
            return;
        }
        if let Some(body) = bodies
            .iter()
            .find(|b| b.entry <= crossing && crossing <= b.tail)
        {
            self.report(Code::LoopTooLong, &body.at, body.span, message);
            return;
        }
        // In no body, the stage is where the total grew last: the nearest earlier loop, or the nearest earlier `uses`
        // stage whose used workflow counts more than 1, whichever is later in the file.
        let loop_tail = bodies.iter().rev().find(|b| b.tail < crossing);
        let uses_stage = self
            .uses_worst
            .range(..crossing)
            .rev()
            .find(|(_, worst)| **worst > 1)
            .map(|(stage, _)| *stage);
        let place = match (loop_tail, uses_stage) {
            (Some(body), Some(stage)) if stage > body.tail => self.uses_values.get(&stage).cloned(),
            (Some(body), _) => Some((body.at.clone(), body.span)),
            (None, Some(stage)) => self.uses_values.get(&stage).cloned(),
            (None, None) => None,
        };
        if let Some((at, span)) = place {
            self.report(Code::LoopTooLong, &at, span, message);
        }
    }

    fn read_typed_input(&mut self, entry: &Entry, at: &[Seg]) -> Option<bool> {
        match &entry.value {
            Node::Scalar(scalar) if scalar.as_bool().is_some() => scalar.as_bool(),
            _ => {
                let message = "`typed_input` must be `true` or `false`.";
                self.report(Code::WrongType, at, entry.value_span(), message);
                None
            }
        }
    }

    fn read_stage_name(
        &mut self,
        entry: &Entry,
        at: &[Seg],
        used: &mut BTreeSet<String>,
    ) -> Option<String> {
        let name = self.name_of(entry, at)?;
        if is_reserved_stage_name(name) {
            let message = format!("The stage name `{name}` is reserved.");
            self.report(Code::ReservedName, at, entry.value_span(), message);
            return None;
        }
        if !used.insert(name.to_string()) {
            let message = format!("The stage name {} is already used.", quote(name));
            self.report(Code::DuplicateStage, at, entry.value_span(), message);
            return None;
        }
        Some(name.to_string())
    }

    /// Reads the file that `prompt_file` names. A file that is not there, or is not a regular UTF-8 file within the
    /// size limit, is `INVALID_VALUE` at the `prompt_file` value.
    fn read_prompt_file(&mut self, path: &str, entry: &Entry, at: &[Seg]) -> Option<String> {
        let read = match self.prompt_reads.get(path) {
            Some(read) => read.clone(),
            None => {
                let read = self.source.prompt_file_bytes(path).and_then(decode_file);
                self.prompt_reads.insert(path.to_string(), read.clone());
                read
            }
        };
        let Some(text) = read else {
            let message = "The file named by `prompt_file` is not there, or it is not a regular UTF-8 file within the \
                           size limit.";
            self.report(Code::InvalidValue, at, entry.value_span(), message);
            return None;
        };
        self.prompt_bytes
            .insert(path.to_string(), text.as_bytes().to_vec());
        let text = text.strip_prefix('\u{feff}').unwrap_or(&text).to_string();
        if !(1..=MAX_PROMPT_CHARS).contains(&code_points(&text)) {
            let message = format!("The text of the file named by `prompt_file` must have 1 to {MAX_PROMPT_CHARS} characters.");
            self.report(Code::InvalidValue, at, entry.value_span(), message);
            return None;
        }
        if !self.nul_free(
            &text,
            entry.value_span(),
            at,
            "The text of the file named by `prompt_file`",
        ) {
            return None;
        }
        Some(text)
    }
}

/// The key, among those that a build honors, that a mistyped key was most likely meant to be: within an edit distance
/// of 2, and the first of them if two are equally near.
fn suggest<'n>(key: &str, candidates: &[&'n str]) -> Option<&'n str> {
    let mut best: Option<(&str, usize)> = None;
    for candidate in candidates {
        let distance = edit_distance(key, candidate);
        if distance <= 2 && best.is_none_or(|(_, nearest)| distance < nearest) {
            best = Some((candidate, distance));
        }
    }
    best.map(|(candidate, _)| candidate)
}

/// The number of insertions, deletions and substitutions of code points between two texts.
fn edit_distance(a: &str, b: &str) -> usize {
    let left: Vec<char> = a.chars().collect();
    let right: Vec<char> = b.chars().collect();
    let mut previous: Vec<usize> = (0..=right.len()).collect();
    for (i, l) in left.iter().enumerate() {
        let mut row = vec![i + 1];
        for (j, r) in right.iter().enumerate() {
            let substitution = previous[j] + usize::from(l != r);
            row.push(substitution.min(previous[j + 1] + 1).min(row[j] + 1));
        }
        previous = row;
    }
    previous[right.len()]
}
