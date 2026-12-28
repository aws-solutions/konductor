// SPDX-License-Identifier: Apache-2.0
//! The checks of a `uses` stage: a stage that runs another workflow (spec: "Reuse keys").

use std::collections::{BTreeMap, BTreeSet};

use crate::check::{child, Checker};
use crate::check_data::{template_of, Pending, Place, StageInfo};
use crate::diagnostic::Code;
use crate::limits::MAX_WITH_CHARS;
use crate::model::{Param, Stage};
use crate::report::{quote, Seg};
use crate::rules::{code_points, is_cc_or_cf, is_name, is_param_name, NAME_RULE, PARAM_NAME};
use crate::template::Segment;
use crate::yaml::{Entry, Map, Node};

impl<'a> Checker<'a> {
    /// Reads a stage that has `uses`. The workflow it names is resolved through the reach, when there is one, once from each
    /// place, and checked once by its place and name across the tree (`crate::used`). `None` after a report.
    pub(crate) fn read_uses(
        &mut self,
        entry: &Entry,
        map: &Map,
        at: &[Seg],
        index: usize,
        entries: &BTreeMap<&str, &Entry>,
        name: Option<String>,
    ) -> Option<Stage> {
        let mut complete = true;
        let uses_at = child(at, "uses");
        self.uses_values
            .insert(index, (uses_at.clone(), entry.value_span()));
        let uses = self.read_uses_value(entry, &uses_at);
        complete &= uses.is_some();
        // The params of a target that checks clean. Beside a `USES_` code, or a target that is not read, none.
        let mut params = None;
        let mut reaches_review = false;
        if let (Some(reach), Some(uses)) = (self.reach, &uses) {
            match crate::used::target(&self.used, reach, uses) {
                Ok(found) => {
                    self.uses_worst.insert(index, found.worst_case);
                    if found.reaches_input {
                        self.uses_input.insert(index);
                    }
                    reaches_review = found.reaches_review;
                    self.reaches_review |= reaches_review;
                    params = Some(found.params);
                }
                Err((code, message)) => self.report(code, &uses_at, entry.value_span(), message),
            }
        }

        // The stage starts no session of its own, so it takes no key that only a session reads.
        for (found, entry) in entries {
            let allowed = matches!(
                *found,
                "name"
                    | "with"
                    | "outcome"
                    | "outputs"
                    | "done_when"
                    | "on_fail"
                    | "max_iterations"
                    | "on_exhausted"
            ) || crate::keys::is_stage_kind(found);
            if !allowed {
                let message = format!(
                    "`{found}` cannot be used in a `uses` stage: it starts no session of its own."
                );
                self.report(
                    Code::InvalidValue,
                    &child(at, found),
                    entry.value_span(),
                    message,
                );
                complete = false;
            }
        }

        let outcome = entries
            .get("outcome")
            .map(|entry| self.read_outcome(entry, &child(at, "outcome")));
        complete &= !matches!(outcome, Some(None));
        let outputs = entries
            .get("outputs")
            .map(|entry| self.read_outputs(entry, at));
        complete &= !matches!(outputs, Some(None));
        let done_when = entries
            .get("done_when")
            .map(|entry| self.read_done_when(entry, at));
        complete &= !matches!(done_when, Some(None));
        let mut with_values = Vec::new();
        let with = entries.get("with").map(|entry| {
            self.read_with(entry, &child(at, "with"), &mut with_values, params.as_ref())
        });
        complete &= !matches!(with, Some(None));
        if let (Some(params), Some(uses)) = (&params, &uses) {
            let given = entries
                .get("with")
                .map(|entry| Self::with_keys(entry))
                .unwrap_or_default();
            complete &=
                self.every_required_param_has_a_source(params, &given, uses, &uses_at, entry);
        }
        let review = "`on_exhausted` of a `uses` stage whose used workflow reaches a `human_review` stage must be `halt`.";
        let on_fail = self.read_loop(entries, map, at, index, reaches_review.then_some(review));
        complete &= !matches!(on_fail, Some(None));
        self.note_outputs(entries.get("outputs").copied(), at, index, false);
        let declared = entries
            .get("outputs")
            .map(|entry| Self::well_formed_output_names(entry))
            .unwrap_or_default();
        self.stage_infos.push(StageInfo {
            name: name.clone(),
            outputs: declared,
            references: None,
            with: with_values,
        });
        if !complete {
            return None;
        }
        Some(Stage {
            name: name?,
            agent: String::new(),
            outcome: outcome.flatten(),
            prompt: None,
            prompt_file: None,
            template: None,
            outputs: outputs.flatten().unwrap_or_default(),
            done_when: done_when.flatten().unwrap_or_default(),
            typed_input: false,
            on_fail: on_fail.flatten(),
            gate: None,
            uses,
            with: with.flatten().unwrap_or_default(),
        })
    }

    /// Reads `with` in file order. An entry reports the first rule it fails: shape, key pattern, a param that `params`
    /// declares and that is not `goal`, then value. A value with a reference adds its template to `pending`. With no
    /// `params`, as beside a `USES_` code, the declared params are not checked.
    fn read_with(
        &mut self,
        entry: &Entry,
        at: &[Seg],
        pending: &mut Vec<Pending>,
        params: Option<&BTreeMap<String, Param>>,
    ) -> Option<Vec<(String, String)>> {
        let Node::Map(map) = &entry.value else {
            let message = "`with` must be a mapping of param names to strings.";
            self.report(Code::WrongType, at, entry.value_span(), message);
            return None;
        };
        let mut values = Vec::new();
        let mut complete = true;
        for found in map.entries.iter().filter(|e| !e.duplicate) {
            let key = found.key.text.as_str();
            let key_at = child(at, key);
            let text = match &found.value {
                Node::Scalar(scalar) if scalar.is_string() => scalar.text.as_str(),
                _ => {
                    let message = format!("The `with` value of {} must be a string.", quote(key));
                    self.report(Code::WrongType, &key_at, found.value_span(), message);
                    complete = false;
                    continue;
                }
            };
            if !is_param_name(key) {
                let message = format!("The param name {} {}.", quote(key), PARAM_NAME.rule);
                self.report(Code::InvalidName, &key_at, found.key.span, message);
                complete = false;
                continue;
            }
            // The child's goal is always this run's goal.
            if params.is_some_and(|params| key == "goal" || !params.contains_key(key)) {
                let message = if key == "goal" {
                    "`with` cannot set `goal`: the goal of a child is always the goal of its parent.".to_string()
                } else {
                    format!(
                        "{} is not a param that the used workflow declares.",
                        quote(key)
                    )
                };
                self.report(Code::InvalidValue, &key_at, found.key.span, message);
                complete = false;
                continue;
            }
            match Self::with_value_problem(text) {
                Some(message) => {
                    self.report(Code::InvalidValue, &key_at, found.value_span(), message);
                    complete = false;
                }
                None => {
                    if let Some(template) = template_of(text) {
                        pending.push(Pending {
                            template,
                            at: key_at,
                            place: Place::Inline(found.value_span()),
                        });
                    }
                    values.push((key.to_string(), text.to_string()));
                }
            }
        }
        complete.then_some(values)
    }

    /// The keys of `with`, whatever their values.
    fn with_keys(entry: &Entry) -> BTreeSet<String> {
        match &entry.value {
            Node::Map(map) => map.entries.iter().map(|e| e.key.text.clone()).collect(),
            _ => BTreeSet::new(),
        }
    }

    /// Whether each param that the used workflow requires, with no default, gets a value: from a `with` entry, or from
    /// a same-name param of this file that is required or has a default. Each one that does not is `INVALID_VALUE` at
    /// the `uses` value (spec: "The child's params").
    fn every_required_param_has_a_source(
        &mut self,
        params: &BTreeMap<String, Param>,
        given: &BTreeSet<String>,
        uses: &str,
        uses_at: &[Seg],
        entry: &Entry,
    ) -> bool {
        // When this file's `params` have an error, every param it declares counts as a source, so that error is the
        // one reported.
        let passes = |name: &str| match &self.file_params {
            Some(own) => own
                .get(name)
                .is_some_and(|own| own.required == Some(true) || own.default.is_some()),
            None => self.declared_params.contains(name),
        };
        let unmet: Vec<String> = params
            .iter()
            .filter(|(name, param)| {
                *name != "goal" && param.required == Some(true) && param.default.is_none()
            })
            .filter(|(name, _)| !given.contains(*name) && !passes(name))
            .map(|(name, _)| name.clone())
            .collect();
        for name in &unmet {
            let message = format!(
                "The used workflow `{uses}` requires the param {}, and this stage gives it no value: set it in `with`, \
                 or declare it in this file as required or with a default.",
                quote(name)
            );
            self.report(Code::InvalidValue, uses_at, entry.value_span(), message);
        }
        unmet.is_empty()
    }

    /// What is wrong with a `with` value as a whole: a character of Cc or Cf, more than the limit, or text around a
    /// reference. A value is text, or one reference that renders as a param's value or an output's path.
    fn with_value_problem(text: &str) -> Option<String> {
        if text.chars().any(is_cc_or_cf) {
            return Some(
                "A `with` value must be one line with no control or format character.".to_string(),
            );
        }
        if code_points(text) > MAX_WITH_CHARS {
            return Some(format!(
                "A `with` value must have at most {MAX_WITH_CHARS} characters. A longer text is a file that the \
                 child reads."
            ));
        }
        let template = template_of(text)?;
        let lone = matches!(template.segments.as_slice(), [Segment::Reference(_)]);
        let referenced = template.references().next().is_some();
        (referenced && !lone).then(|| {
            "A `with` value is text with no reference or exactly one reference, with no text around it.".to_string()
        })
    }

    /// Reports `with` on a stage that has no `uses`: it sets params of a used workflow, and the stage names none.
    pub(crate) fn refuse_with(&mut self, entry: &Entry, at: &[Seg], kind: &str) {
        let message =
            format!("`with` cannot be used in {kind} stage: it sets the params of a `uses` stage.");
        let at = child(at, "with");
        self.report(Code::InvalidValue, &at, entry.value_span(), message);
    }

    /// The `uses` value: a workflow name, or `library/` and a workflow name, as written.
    fn read_uses_value(&mut self, entry: &Entry, at: &[Seg]) -> Option<String> {
        let text = self.string_of(entry, at)?;
        if is_name(text.strip_prefix("library/").unwrap_or(text)) {
            return Some(text.to_string());
        }
        let message = format!(
            "`uses` must be a workflow name, or `library/` and a workflow name. A name {NAME_RULE}."
        );
        self.report(Code::InvalidName, at, entry.value_span(), message);
        None
    }
}
