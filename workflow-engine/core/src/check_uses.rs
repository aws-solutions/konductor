// SPDX-License-Identifier: Apache-2.0
//! The checks of a `uses` stage: a stage that runs another workflow (spec: "Reuse keys").

use std::collections::BTreeMap;

use crate::check::{child, Checker};
use crate::check_data::StageInfo;
use crate::diagnostic::Code;
use crate::model::Stage;
use crate::report::Seg;
use crate::rules::{is_name, NAME_RULE};
use crate::yaml::{Entry, Map};

impl<'a> Checker<'a> {
    /// Reads a stage that has `uses`. The workflow it names is not read here. `None` after a report.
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
        let uses = self.read_uses_value(entry, &child(at, "uses"));
        complete &= uses.is_some();

        // The stage starts no session of its own, so it takes no key that only a session reads.
        for (found, entry) in entries {
            let allowed = matches!(
                *found,
                "name"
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
        })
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
