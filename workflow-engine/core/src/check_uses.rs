// SPDX-License-Identifier: Apache-2.0
//! The checks of a `uses` stage: a stage that runs another workflow (spec: "Reuse keys").

use std::collections::BTreeMap;

use crate::check::{check_text, child, Checker};
use crate::check_data::{template_of, Pending, Place, StageInfo};
use crate::diagnostic::Code;
use crate::limits::MAX_WITH_CHARS;
use crate::model::Stage;
use crate::report::{quote, Seg};
use crate::resolve::{self, Reach};
use crate::rules::{
    code_points, decode_file, is_cc_or_cf, is_name, is_param_name, NAME_RULE, PARAM_NAME,
};
use crate::template::Segment;
use crate::yaml::{Entry, Map, Node};

impl<'a> Checker<'a> {
    /// Reads a stage that has `uses`. The workflow it names is resolved through the reach, when there is one, and checked
    /// once for each distinct `uses` value. `None` after a report.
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
        if let (Some(reach), Some(uses)) = (self.reach, &uses) {
            if !self.targets.contains_key(uses) {
                let problem = target_problem(reach, uses);
                self.targets.insert(uses.clone(), problem);
            }
            if let Some((code, message)) = self.targets[uses].clone() {
                self.report(code, &uses_at, entry.value_span(), message);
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
        let with = entries
            .get("with")
            .map(|entry| self.read_with(entry, &child(at, "with"), &mut with_values));
        complete &= !matches!(with, Some(None));
        let on_fail = self.read_loop(entries, map, at, index, false);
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

    /// Reads `with` in file order. An entry reports the first rule it fails: shape, key pattern, value. A value with a
    /// reference adds its template to `pending`. The params that the used workflow declares are not checked here.
    fn read_with(
        &mut self,
        entry: &Entry,
        at: &[Seg],
        pending: &mut Vec<Pending>,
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

/// The target code of a `uses` value, if any: `USES_TARGET_MISSING` when the stage uses no workflow, and
/// `USES_TARGET_INVALID` when the one it uses has an error. The used workflow is checked with no reach, so none of its
/// own targets is read (spec: "Which file a name finds" and "A used workflow checks clean").
fn target_problem(reach: Reach<'_>, uses: &str) -> Option<(Code, String)> {
    let name = uses.strip_prefix("library/").unwrap_or(uses);
    let resolution = reach.resolver.resolve(reach.place, uses);
    let Some(found) = resolution.target() else {
        let message = match (&resolution.found, resolution.skipped.first()) {
            (Some(_), Some(place)) => format!(
                "The {} file `{name}.yml` is passed over by the file rules, and a built-in workflow has the same name. \
                 Fix the file, or write `library/{name}`.",
                place_name(*place)
            ),
            _ if reach.place == resolve::Place::Shipped && name == uses => format!(
                "A built-in workflow names another one as `library/<name>`, so `{uses}` names no workflow."
            ),
            _ => format!("`uses` names `{uses}`, and this file reaches no workflow of that name."),
        };
        return Some((Code::UsesTargetMissing, message));
    };
    let Some(text) = decode_file(found.bytes.clone()) else {
        let message = format!("The used workflow `{uses}` is passed over by the file rules.");
        return Some((Code::UsesTargetMissing, message));
    };
    let checked = check_text(name, &text, found.source.as_ref(), None);
    let first = checked
        .diagnostics
        .iter()
        .min_by_key(|d| (d.line, d.column))?;
    let message = format!(
        "The used workflow `{uses}` does not check clean: its first error is {} at line {}.",
        first.code.as_str(),
        first.line
    );
    Some((Code::UsesTargetInvalid, message))
}

/// How a message names a place.
fn place_name(place: resolve::Place) -> &'static str {
    match place {
        resolve::Place::Project => "project",
        resolve::Place::User => "user",
        resolve::Place::Shipped => "built-in",
    }
}
