// SPDX-License-Identifier: Apache-2.0
//! The checks of a gate: a stage that waits for a person, `human_review` or `human_input` (spec: "Human gates").

use std::collections::BTreeMap;

use crate::check::{child, Checker};
use crate::diagnostic::Code;
use crate::limits::{MAX_GATE_TEXT_CHARS, MAX_QUESTIONS};
use crate::model::{Gate, GateKind, Stage};
use crate::report::{Seg, Span};
use crate::rules::{gate_path_problem, is_refused_char, path_problem};
use crate::yaml::{Entry, Map, Node};

/// One declared output path of a stage, to be compared with the paths of the others once every stage is read.
pub(crate) struct OutputPath {
    stage: usize,
    gate: bool,
    /// The path in lower case, which is how two paths are compared.
    lower: String,
    at: Vec<Seg>,
    span: Span,
}

impl<'a> Checker<'a> {
    /// Reads a stage that has `human_review` or `human_input`. `None` after a report.
    pub(crate) fn read_gate(
        &mut self,
        kind: GateKind,
        map: &Map,
        at: &[Seg],
        index: usize,
        entries: &BTreeMap<&str, &Entry>,
        name: Option<String>,
    ) -> Option<Stage> {
        self.gates.insert(index, kind);
        let mut complete = true;
        let key = kind.key();
        let instruction = entries
            .get(key)
            .and_then(|entry| self.read_instruction(entry, &child(at, key)));
        complete &= instruction.is_some();
        let outcome = entries
            .get("outcome")
            .map(|entry| self.read_outcome(entry, &child(at, "outcome")));
        complete &= !matches!(outcome, Some(None));

        // A gate starts no session, so it takes no prompt, checks or typed input, and only a review takes loop keys.
        for (found, entry) in entries {
            let loop_key = matches!(*found, "on_fail" | "max_iterations" | "on_exhausted");
            let allowed = matches!(*found, "name" | "outcome" | "outputs")
                || crate::keys::is_stage_kind(found)
                || (loop_key && kind == GateKind::Review);
            if *found == "with" && entries.contains_key("uses") {
                continue;
            } else if *found == "with" {
                self.refuse_with(entry, at, &format!("a `{key}`"));
                complete = false;
            } else if !allowed {
                let why = if loop_key {
                    "an answer is not a failure, so a `human_input` stage has no loop keys"
                } else {
                    "a gate starts no session"
                };
                let message = format!("`{found}` cannot be used in a `{key}` stage: {why}.");
                self.report(
                    Code::InvalidValue,
                    &child(at, found),
                    entry.value_span(),
                    message,
                );
                complete = false;
            }
        }

        let outputs = self.read_gate_outputs(kind, map, at, entries.get("outputs").copied(), &name);
        complete &= outputs.is_some();
        if outputs.is_some() {
            self.note_outputs(entries.get("outputs").copied(), at, index, true);
        }

        let on_fail = if kind == GateKind::Review {
            self.read_loop(
                entries,
                map,
                at,
                index,
                Some("`on_exhausted` of a `human_review` stage must be `halt`."),
            )
        } else {
            None
        };
        complete &= !matches!(on_fail, Some(None));
        let declared = entries
            .get("outputs")
            .map(|entry| Self::well_formed_output_names(entry))
            .unwrap_or_default();
        self.stage_infos.push(crate::check_data::StageInfo {
            name: name.clone(),
            outputs: declared,
            references: None,
            with: Vec::new(),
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
            outputs: outputs?,
            done_when: Vec::new(),
            typed_input: false,
            on_fail: on_fail.flatten(),
            gate: Some(Gate {
                kind,
                instruction: instruction?,
            }),
            uses: None,
            with: Vec::new(),
        })
    }

    /// The instruction of a gate: 1 to 2048 characters, and none that typed text cannot hold.
    fn read_instruction(&mut self, entry: &Entry, at: &[Seg]) -> Option<String> {
        let text = self.text_of(entry, at, MAX_GATE_TEXT_CHARS)?;
        if text.chars().any(is_refused_char) {
            let message = format!(
                "`{}` holds a character that typed text cannot hold.",
                entry.key.text
            );
            self.report(Code::InvalidValue, at, entry.value_span(), message);
            return None;
        }
        Some(text.to_string())
    }

    /// The `outputs` of a gate: the questions of a `human_input`, 1 to 8, or the one note file of a `human_review`.
    fn read_gate_outputs(
        &mut self,
        kind: GateKind,
        map: &Map,
        at: &[Seg],
        entry: Option<&Entry>,
        name: &Option<String>,
    ) -> Option<Vec<(String, String)>> {
        let Some(entry) = entry else {
            if kind == GateKind::Input {
                let stem = name.as_deref().unwrap_or("answer");
                let suggestion = format!("outputs: {{ answer: {stem}.md }}");
                self.missing(map, at, "outputs", Some(&suggestion));
                return None;
            }
            return Some(Vec::new());
        };
        let found = self.read_outputs(entry, at)?;
        let outputs_at = child(at, "outputs");
        let Node::Map(node) = &entry.value else {
            return Some(found);
        };
        let limit = match kind {
            GateKind::Input => MAX_QUESTIONS,
            GateKind::Review => 1,
        };
        if kind == GateKind::Input && found.is_empty() {
            let message =
                format!("`outputs` of a `human_input` stage needs 1 to {MAX_QUESTIONS} entries.");
            self.report(Code::InvalidValue, &outputs_at, entry.value_span(), message);
            return None;
        }
        if found.len() > limit {
            let over = node.entries.iter().filter(|e| !e.duplicate).nth(limit)?;
            let message = match kind {
                GateKind::Input => {
                    format!("A `human_input` stage asks at most {MAX_QUESTIONS} questions.")
                }
                GateKind::Review => {
                    "A `human_review` stage has at most one output, the note file.".to_string()
                }
            };
            self.report(
                Code::InvalidValue,
                &child(&outputs_at, &over.key.text),
                over.value_span(),
                message,
            );
            return None;
        }
        // Each path is a file the runner writes a person's text to.
        let mut complete = true;
        for output in node.entries.iter().filter(|e| !e.duplicate) {
            let Node::Scalar(path) = &output.value else {
                continue;
            };
            if let Some(problem) = gate_path_problem(&path.text) {
                let message = format!("The output path `{}` {problem}.", path.text);
                let place = child(&outputs_at, &output.key.text);
                self.report(Code::InvalidValue, &place, output.value_span(), message);
                complete = false;
            }
        }
        complete.then_some(found)
    }

    /// Records the paths that a stage declares, so a gate's path can be compared with the others once every stage is read.
    pub(crate) fn note_outputs(
        &mut self,
        entry: Option<&Entry>,
        at: &[Seg],
        stage: usize,
        gate: bool,
    ) {
        let Some(Entry {
            value: Node::Map(node),
            ..
        }) = entry
        else {
            return;
        };
        let outputs_at = child(at, "outputs");
        for output in node.entries.iter().filter(|e| !e.duplicate) {
            let Node::Scalar(path) = &output.value else {
                continue;
            };
            if !path.is_string() || path_problem(&path.text).is_some() {
                continue;
            }
            self.output_paths.push(OutputPath {
                stage,
                gate,
                lower: path.text.to_lowercase(),
                at: child(&outputs_at, &output.key.text),
                span: output.value_span(),
            });
        }
    }

    /// A gate's path is a path of no other output of its stage and of no other stage. Two gates that share a path are
    /// reported at the later one, and a gate and an agent stage at the gate.
    pub(crate) fn check_gate_paths(&mut self) {
        let paths = std::mem::take(&mut self.output_paths);
        for (place, found) in paths.iter().enumerate().filter(|(_, p)| p.gate) {
            let clash = paths.iter().enumerate().find(|(other_place, other)| {
                *other_place != place
                    && other.lower == found.lower
                    && if other.stage == found.stage {
                        *other_place < place
                    } else {
                        !other.gate || other.stage < found.stage
                    }
            });
            if clash.is_some() {
                let message = "The output path of a gate is the output path of another stage or of another entry of this one.";
                self.report(Code::InvalidValue, &found.at, found.span, message);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::rules::{gate_path_problem, is_refused_char};

    #[test]
    fn a_refused_character_is_a_control_or_format_character_but_not_tab_line_feed_or_the_joiners() {
        for c in [
            '\u{0}',
            '\r',
            '\u{1b}',
            '\u{9b}',
            '\u{202e}',
            '\u{200b}',
            '\u{feff}',
            '\u{e0041}',
            '\u{ad}',
        ] {
            assert!(is_refused_char(c), "{c:?}");
        }
        for c in ['\t', '\n', 'a', ' ', '\u{200c}', '\u{200d}', 'é', '😀'] {
            assert!(!is_refused_char(c), "{c:?}");
        }
    }

    #[test]
    fn a_gate_path_may_not_reach_git_the_konductor_folder_or_a_tool_configuration_file() {
        for path in [
            ".git/config",
            "vendor/x/.git/hooks/pre-commit",
            "a/.GIT/b",
            ".Konductor/runs/lock",
            ".claude/settings.json",
            ".CLAUDE/Settings.Local.json",
            ".mcp.json",
            ".kiro/settings/mcp.json",
            ".kiro/agents/x.json",
            ".claude/hooks/pre.sh",
            "a\u{202e}b.md",
        ] {
            assert!(gate_path_problem(path).is_some(), "{path}");
        }
        for path in [
            "ANSWER.md",
            "docs/notes.md",
            "src/.gitignore",
            "x/.konductor/y.md",
            ".claude/notes.md",
        ] {
            assert!(gate_path_problem(path).is_none(), "{path}");
        }
    }
}
