// SPDX-License-Identifier: Apache-2.0
//! The checks of the keys that carry data between stages (slice 2): `params`, `stages[].outputs`, and the template
//! references in a prompt. They are part of [`Checker`], in a file of their own so that `check.rs` stays readable.

use std::collections::{BTreeMap, BTreeSet};

use crate::check::{child, child_index, Checker};
use crate::diagnostic::Code;
use crate::keys::PARAM_TYPE_SLICE;
use crate::limits::{
    MAX_DONE_WHEN_IDS, MAX_GOAL_CHARS, MAX_PARAM_CHARS, MAX_RUN_CHARS, MAX_RUN_WORDS,
    MAX_RUN_WORD_CHARS, MIN_RUN_WORDS,
};
use crate::model::{Param, ParamType};
use crate::report::{is_shown, quote, Problem, Seg, Span};
use crate::rules::{
    code_points, is_name, is_output_name, is_param_name, template_references, NAME_RULE,
    OUTPUT_NAME, PARAM_NAME,
};
use crate::template::{parse, Reference, Template};
use crate::yaml::{Entry, Node};

/// The most template-reference findings given for one inline prompt. A prompt can hold thousands, and the first few
/// say it. A prompt file gets one finding with the count, because its text has no positions in the report.
const MAX_REFERENCE_FINDINGS: usize = 20;

/// What a stage lets the references of every prompt know: its name, the outputs it declares, and the template of its
/// prompt, to be read once all stages are.
pub(crate) struct StageInfo {
    pub name: Option<String>,
    pub outputs: BTreeSet<String>,
    pub references: Option<Pending>,
    /// The template of each `with` value of a `uses` stage that holds a reference or an escape.
    pub with: Vec<Pending>,
}

/// The template of one prompt and where its text lies in the file.
pub(crate) struct Pending {
    pub template: Template,
    pub at: Vec<Seg>,
    pub place: Place,
}

pub(crate) enum Place {
    /// The inline `prompt`, with the span of its value.
    Inline(Span),
    /// The text of a `prompt_file`, which has no positions of its own: the span is the `prompt_file` value.
    File(Span),
}

/// The template of a prompt, if it holds a reference or an escape. A text with neither is its own meaning, and the
/// runner uses it as it is.
pub(crate) fn template_of(text: &str) -> Option<Template> {
    let template = parse(text);
    (template.escaped > 0 || template.references().next().is_some()).then_some(template)
}

impl Checker<'_> {
    /// Reads `params`: the `goal`, which every workflow has, and the params the file declares.
    pub(crate) fn read_all_params(
        &mut self,
        entry: Option<&Entry>,
    ) -> Option<BTreeMap<String, Param>> {
        let Some(entry) = entry else {
            return Some(BTreeMap::from([("goal".to_string(), Param::default())]));
        };
        let at = child(&[], "params");
        let Node::Map(map) = &entry.value else {
            let message = if matches!(entry.value, Node::Seq(_)) {
                "`params` must be a mapping of names to params. A list of names is planned, not supported yet."
            } else {
                "`params` must be a mapping of names to params."
            };
            self.report(Code::WrongType, &at, entry.value_span(), message);
            return None;
        };
        let entries = self.entries(map, &at, "params.");
        let mut params = BTreeMap::new();
        let mut complete = true;
        let mut goal = Param::default();
        // The file order, so that a finding comes where the author wrote it.
        for entry in map.entries.iter().filter(|e| !e.duplicate) {
            let name = entry.key.text.as_str();
            if !entries.contains_key(name) {
                // A key that is later or unknown is already reported.
                complete = false;
                continue;
            }
            if name == "goal" {
                match self.read_goal(entry, &at) {
                    Some(param) => goal = param,
                    None => complete = false,
                }
                continue;
            }
            // A name that is wrong is reported once, here. It still counts as declared, so a reference to it adds no
            // second finding.
            self.declared_params.insert(name.to_string());
            if !is_param_name(name) {
                let message = format!("The param name {} {}.", quote(name), PARAM_NAME.rule);
                let span = entry.key.span;
                self.report(Code::InvalidName, &child(&at, name), span, message);
                complete = false;
                continue;
            }
            match self.read_param(entry, name, &at) {
                Some(param) => {
                    params.insert(name.to_string(), param);
                }
                None => complete = false,
            }
        }
        params.insert("goal".to_string(), goal);
        complete.then_some(params)
    }

    fn read_goal(&mut self, entry: &Entry, params_at: &[Seg]) -> Option<Param> {
        let goal_at = child(params_at, "goal");
        let Node::Map(goal_map) = &entry.value else {
            self.report(
                Code::WrongType,
                &goal_at,
                entry.value_span(),
                "`goal` must be a mapping.",
            );
            return None;
        };
        let fields = self.entries(goal_map, &goal_at, "params.goal.");
        let mut param = Param::default();
        let mut complete = true;
        for (key, slot) in [
            ("description", &mut param.description),
            ("default", &mut param.default),
        ] {
            let Some(field) = fields.get(key) else {
                continue;
            };
            let at = child(&goal_at, key);
            match self.string_of(field, &at) {
                Some(text)
                    if key == "default" && !self.default_ok(text, field, &at, MAX_GOAL_CHARS) =>
                {
                    complete = false;
                }
                Some(text) => *slot = Some(text.to_string()),
                None => complete = false,
            }
        }
        complete.then_some(param)
    }

    fn read_param(&mut self, entry: &Entry, name: &str, params_at: &[Seg]) -> Option<Param> {
        let at = child(params_at, name);
        let Node::Map(map) = &entry.value else {
            let message = format!("{} must be a mapping.", quote(name));
            self.report(Code::WrongType, &at, entry.value_span(), message);
            return None;
        };
        let fields = self.entries(map, &at, "params.<name>.");
        let mut param = Param::default();
        let mut complete = true;
        if let Some(field) = fields.get("type") {
            match self.read_param_type(field, &child(&at, "type")) {
                Some(kind) => param.kind = Some(kind),
                None => complete = false,
            }
        }
        for (key, slot) in [
            ("description", &mut param.description),
            ("default", &mut param.default),
        ] {
            let Some(field) = fields.get(key) else {
                continue;
            };
            let field_at = child(&at, key);
            match self.string_of(field, &field_at) {
                Some(text)
                    if key == "default"
                        && !self.default_ok(text, field, &field_at, MAX_PARAM_CHARS) =>
                {
                    complete = false;
                }
                Some(text) => *slot = Some(text.to_string()),
                None => complete = false,
            }
        }
        if let Some(field) = fields.get("required") {
            match &field.value {
                Node::Scalar(scalar) if scalar.as_bool().is_some() => {
                    param.required = scalar.as_bool();
                }
                _ => {
                    let message = "`required` must be `true` or `false`.";
                    self.report(
                        Code::WrongType,
                        &child(&at, "required"),
                        field.value_span(),
                        message,
                    );
                    complete = false;
                }
            }
        }
        complete.then_some(param)
    }

    /// Every value is a string in this release. The other types are planned.
    fn read_param_type(&mut self, entry: &Entry, at: &[Seg]) -> Option<ParamType> {
        let text = self.string_of(entry, at)?;
        if text == "string" {
            return Some(ParamType::String);
        }
        let message = format!(
            "The param type {} is not supported by this build.",
            quote(text)
        );
        let problem = Problem::new(
            Code::NotSupportedByThisBuild,
            at,
            entry.value_span(),
            message,
        )
        .with_slice(PARAM_TYPE_SLICE);
        self.problems.push(problem);
        None
    }

    /// A default is a value the run takes, so it is held to the limit of the value it stands for: `limit` is
    /// `MAX_GOAL_CHARS` for the goal and `MAX_PARAM_CHARS` for any other param. A run cannot pass a NUL character to a
    /// program either.
    fn default_ok(&mut self, text: &str, entry: &Entry, at: &[Seg], limit: usize) -> bool {
        if code_points(text) > limit {
            let message = format!("`default` must have at most {limit} characters.");
            self.report(Code::InvalidValue, at, entry.value_span(), message);
            return false;
        }
        self.nul_free(text, entry.value_span(), at, "`default`")
    }

    /// Whether the text holds no NUL character. A program cannot be given one as an argument, so a prompt or a default
    /// that holds one could never run.
    pub(crate) fn nul_free(&mut self, text: &str, span: Span, at: &[Seg], what: &str) -> bool {
        if !text.contains('\0') {
            return true;
        }
        let message = format!("{what} cannot hold a NUL character.");
        self.report(Code::InvalidValue, at, span, message);
        false
    }

    /// Reads `outputs`: a mapping of output names to paths, in the order of the file.
    pub(crate) fn read_outputs(
        &mut self,
        entry: &Entry,
        at: &[Seg],
    ) -> Option<Vec<(String, String)>> {
        let outputs_at = child(at, "outputs");
        let Node::Map(map) = &entry.value else {
            let message = "`outputs` must be a mapping of names to paths.";
            self.report(Code::WrongType, &outputs_at, entry.value_span(), message);
            return None;
        };
        let mut outputs = Vec::new();
        let mut complete = true;
        for found in map.entries.iter().filter(|e| !e.duplicate) {
            let name = found.key.text.as_str();
            let name_at = child(&outputs_at, name);
            if !is_output_name(name) {
                let message = format!("The output name {} {}.", quote(name), OUTPUT_NAME.rule);
                self.report(Code::InvalidName, &name_at, found.key.span, message);
                complete = false;
                continue;
            }
            match self.path_of(found, &name_at) {
                Some(path) => outputs.push((name.to_string(), path.to_string())),
                None => complete = false,
            }
        }
        complete.then_some(outputs)
    }

    /// The output names that are well formed in an `outputs` node, whether or not another entry of it is wrong. A
    /// reference to one of them is judged on its own, so a mistake beside it adds no second finding.
    pub(crate) fn well_formed_output_names(entry: &Entry) -> BTreeSet<String> {
        let Node::Map(map) = &entry.value else {
            return BTreeSet::new();
        };
        map.entries
            .iter()
            .filter(|e| !e.duplicate && is_output_name(&e.key.text))
            .map(|e| e.key.text.clone())
            .collect()
    }

    /// Reads the `run` of a check: a command and its arguments, as a list of strings. The program is the first word.
    pub(crate) fn read_argv(&mut self, entry: &Entry, at: &[Seg]) -> Option<Vec<String>> {
        let Node::Seq(list) = &entry.value else {
            let message = "`run` must be a list of strings.";
            self.report(Code::WrongType, at, entry.value_span(), message);
            return None;
        };
        if list.items.len() < MIN_RUN_WORDS {
            let message = format!("`run` must have at least {MIN_RUN_WORDS} entry.");
            self.report(Code::InvalidValue, at, list.span, message);
            return None;
        }
        if list.items.len() > MAX_RUN_WORDS {
            let message = format!("`run` must have at most {MAX_RUN_WORDS} entries.");
            self.report(Code::InvalidValue, at, list.span, message);
            return None;
        }
        let mut words = Vec::new();
        let mut complete = true;
        let mut total = 0;
        for (index, item) in list.items.iter().enumerate() {
            let item_at = child_index(at, index);
            let word = match item {
                Node::Scalar(scalar) if scalar.is_string() => scalar.text.as_str(),
                _ => {
                    let message = "Every entry of `run` must be a string.";
                    self.report(Code::WrongType, &item_at, item.span(), message);
                    complete = false;
                    continue;
                }
            };
            let length = code_points(word);
            total += length;
            let problem = if word.contains('\0') {
                Some("A word of `run` cannot hold a NUL character.".to_string())
            } else if word.chars().any(char::is_control) {
                Some(
                    "A word of `run` cannot hold a control character, such as a line break."
                        .to_string(),
                )
            } else if index == 0 && word.is_empty() {
                Some("The program of `run` cannot be empty.".to_string())
            } else if length > MAX_RUN_WORD_CHARS {
                Some(format!(
                    "A word of `run` must have at most {MAX_RUN_WORD_CHARS} characters."
                ))
            } else if index == 0 && word.split('/').any(|part| part == "..") {
                Some(
                    "The program of `run` cannot have a `..` part: it would leave the project."
                        .to_string(),
                )
            } else {
                None
            };
            if let Some(message) = problem {
                self.report(Code::InvalidValue, &item_at, item.span(), message);
                complete = false;
            }
            words.push(word.to_string());
        }
        if complete && total > MAX_RUN_CHARS {
            let message =
                format!("The words of `run` must have at most {MAX_RUN_CHARS} characters in all.");
            self.report(Code::InvalidValue, at, list.span, message);
            return None;
        }
        complete.then_some(words)
    }

    /// Reads `done_when`: the ids of the checks that must pass before the stage does. An id may repeat, and it runs once.
    pub(crate) fn read_done_when(&mut self, entry: &Entry, at: &[Seg]) -> Option<Vec<String>> {
        let done_at = child(at, "done_when");
        let Node::Seq(list) = &entry.value else {
            let message = "`done_when` must be a list of check ids.";
            self.report(Code::WrongType, &done_at, entry.value_span(), message);
            return None;
        };
        if list.items.len() > MAX_DONE_WHEN_IDS {
            let message = format!("`done_when` must have at most {MAX_DONE_WHEN_IDS} ids.");
            self.report(Code::InvalidValue, &done_at, list.span, message);
            return None;
        }
        let mut ids = Vec::new();
        let mut complete = true;
        for (index, item) in list.items.iter().enumerate() {
            let item_at = child_index(&done_at, index);
            let scalar = match item {
                Node::Scalar(scalar) if scalar.is_string() => scalar,
                _ => {
                    let message = "Every entry of `done_when` must be a string.";
                    self.report(Code::WrongType, &item_at, item.span(), message);
                    complete = false;
                    continue;
                }
            };
            let id = scalar.text.as_str();
            if !is_name(id) {
                let message = format!("A check id {NAME_RULE}.");
                self.report(Code::InvalidName, &item_at, item.span(), message);
                complete = false;
            } else if !self.check_ids.contains(id) {
                let message = format!(
                    "There is no check with the id {} in `intent.accept`.",
                    quote(id)
                );
                self.report(Code::InvalidValue, &item_at, item.span(), message);
                complete = false;
            } else {
                ids.push(id.to_string());
            }
        }
        complete.then_some(ids)
    }

    /// Checks every reference of every prompt, in the order of the stages: `{run.<param>}` names a param of the run,
    /// and `{<stage>.<output>}` an output of that stage or of an earlier one. A reference that does not resolve is
    /// `INVALID_VALUE` at the reference.
    pub(crate) fn check_references(&mut self) {
        let infos = std::mem::take(&mut self.stage_infos);
        let mut ahead: BTreeSet<&str> = infos.iter().filter_map(|i| i.name.as_deref()).collect();
        let mut earlier: BTreeMap<&str, &BTreeSet<String>> = BTreeMap::new();
        for info in &infos {
            // A `with` value names an earlier stage or the run: its own stage has not run when the child starts.
            for value in &info.with {
                for reference in value.template.references() {
                    let scope = reference.scope.as_str();
                    let message = if info.name.as_deref() == Some(scope) || ahead.contains(scope) {
                        Some(format!(
                            "{} names this stage or a later one. A `with` value can name only the outputs of an \
                             earlier stage.",
                            Self::shown(reference)
                        ))
                    } else {
                        self.reference_problem(reference, &earlier, &ahead)
                    };
                    if let (Some(message), Place::Inline(span)) = (message, &value.place) {
                        let span = self.reference_span(*span, reference.ordinal, 1);
                        self.report(Code::InvalidValue, &value.at, span, message);
                    }
                }
            }
            if let Some(name) = info.name.as_deref() {
                earlier.insert(name, &info.outputs);
                ahead.remove(name);
            }
            let Some(pending) = &info.references else {
                continue;
            };
            let mut found = Vec::new();
            for reference in pending.template.references() {
                if let Some(message) = self.reference_problem(reference, &earlier, &ahead) {
                    found.push((reference.ordinal, message));
                }
            }
            if found.is_empty() {
                continue;
            }
            match pending.place {
                Place::Inline(value) => {
                    let total = pending.template.escaped + pending.template.references().count();
                    for (ordinal, message) in found.into_iter().take(MAX_REFERENCE_FINDINGS) {
                        let span = self.reference_span(value, ordinal, total);
                        self.report(Code::InvalidValue, &pending.at, span, message);
                    }
                }
                Place::File(value) => {
                    let count = found.len();
                    let first = &found[0].1;
                    let message = match count {
                        1 => format!(
                            "The text of the file named by `prompt_file` has a template reference that does not \
                             resolve. {first}"
                        ),
                        n => format!(
                            "The text of the file named by `prompt_file` has {n} template references that do not \
                             resolve. The first: {first}"
                        ),
                    };
                    self.report(Code::InvalidValue, &pending.at, value, message);
                }
            }
        }
        self.stage_infos = infos;
    }

    fn reference_problem(
        &self,
        reference: &Reference,
        earlier: &BTreeMap<&str, &BTreeSet<String>>,
        ahead: &BTreeSet<&str>,
    ) -> Option<String> {
        let (scope, name) = (reference.scope.as_str(), reference.name.as_str());
        let shown = Self::shown(reference);
        if reference.is_param() {
            let declared = name == "goal" || self.declared_params.contains(name);
            return (!declared)
                .then(|| format!("{shown} names a param that the file does not declare."));
        }
        if ahead.contains(scope) {
            return Some(format!(
                "{shown} names a stage that runs later. A stage can name only its own outputs and those of an earlier \
                 stage."
            ));
        }
        let Some(outputs) = earlier.get(scope) else {
            return Some(format!(
                "{shown} is neither a param of the run nor an output of a stage of this workflow, so it is text that \
                 matches the reference pattern. To write it as text, put a backslash before the brace. In a \
                 double-quoted YAML string write two backslashes."
            ));
        };
        (!outputs.contains(name)).then(|| {
            format!(
                "{shown} names an output that the stage {} does not declare.",
                quote(scope)
            )
        })
    }

    /// How a message names a reference: as written, or as not shown when a part of it might be a credential.
    fn shown(reference: &Reference) -> String {
        let (scope, name) = (reference.scope.as_str(), reference.name.as_str());
        if is_shown(scope) && is_shown(name) {
            format!("`{{{scope}.{name}}}`")
        } else {
            "The reference (not shown)".to_string()
        }
    }

    /// Where the reference with this place among all reference-shaped matches lies in the source of the value. When the
    /// source does not spell the matches out as the text does (a double-quoted scalar may escape characters), the
    /// finding is at the whole value.
    fn reference_span(&self, value: Span, ordinal: usize, total: usize) -> Span {
        let raw = self.text.get(value.start..value.end).unwrap_or("");
        let spans = template_references(raw);
        match spans.get(ordinal) {
            Some(found) if spans.len() == total => {
                Span::new(value.start + found.start, value.start + found.end)
            }
            _ => value,
        }
    }
}
