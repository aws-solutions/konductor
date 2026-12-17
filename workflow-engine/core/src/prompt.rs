// SPDX-License-Identifier: Apache-2.0
//! The stage prompt (D10): the one function that builds the text an agent stage is given.
//!
//! The spec's "Stage prompts" section fixes the text byte for byte, and the golden files in `tests/golden/` hold it.

use crate::model::Stage;
use crate::template::{Segment, Template, Values};

/// The line a stage with no authored prompt gets.
pub const FALLBACK_PROMPT: &str = "Do the part of this work that fits your role.";

/// The ending the runner adds after the shared text and a blank line: the stage result block of the spec's "Stage
/// result" section. `PLAN.md` in it is an example, and nothing in it is replaced.
pub const RESULT_ENDING: &str = "End your final message with one line, and put nothing after it:
KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}
Use \"failure\" as the status if you could not do the work. List each file you wrote in \"outputs\", or use [].";

/// The shared text of stage `current` (an index into `stages`): the fixed preamble, then the authored prompt or the
/// fallback line. Line ends become `\n`, surrounding white space is trimmed, and there is no final newline.
///
/// A stage that declares `outcome` gets the line `Stage outcome: <outcome>` right after the workflow outcome, and a stage
/// that declares `outputs` gets the line `Files this stage must write: <paths>.` after the line about file paths, with
/// each path once.
///
/// # Panics
///
/// If `current` is not an index into `stages`.
pub fn stage_prompt(goal: &str, outcome: &str, stages: &[Stage], current: usize) -> String {
    let authored = stages[current]
        .prompt
        .as_deref()
        .map(normalize)
        .filter(|text| !text.is_empty());
    shared_text(goal, outcome, stages, current, authored)
}

/// The shared text with `authored` as the stage's own text, or the fallback line when it is `None`.
fn shared_text(
    goal: &str,
    outcome: &str,
    stages: &[Stage],
    current: usize,
    authored: Option<String>,
) -> String {
    let stage = &stages[current];
    let authored = authored.unwrap_or_else(|| FALLBACK_PROMPT.to_string());
    let mut lines = vec![
        format!("Goal: {}", normalize(goal)),
        format!("Workflow outcome: {}", normalize(outcome)),
    ];
    // The line comes with the `outcome` key: a stage that declares one gets it, and a stage that does not gets the
    // preamble without it, byte for byte.
    if let Some(stage_outcome) = &stage.outcome {
        lines.push(format!("Stage outcome: {}", normalize(stage_outcome)));
    }
    lines.extend([
        String::new(),
        format!(
            "You are stage {} of {}: {}.",
            current + 1,
            stages.len(),
            stage.name
        ),
        format!("Earlier stages: {}.", stage_list(&stages[..current])),
        format!("Later stages: {}.", stage_list(&stages[current + 1..])),
        "Anything earlier stages produced is in the workspace files.".to_string(),
        "All file paths are relative to the project root.".to_string(),
    ]);
    if !stage.outputs.is_empty() {
        // A path that two names declare is one file, so it is listed once.
        let mut paths: Vec<&str> = Vec::new();
        for (_, path) in &stage.outputs {
            if !paths.contains(&path.as_str()) {
                paths.push(path);
            }
        }
        lines.push(format!(
            "Files this stage must write: {}.",
            paths.join(", ")
        ));
    }
    lines.extend([String::new(), authored]);
    lines.join("\n")
}

/// The full text the runner sends for stage `current`: the shared text, a blank line and [`RESULT_ENDING`].
pub fn runner_prompt(goal: &str, outcome: &str, stages: &[Stage], current: usize) -> String {
    format!(
        "{}\n\n{RESULT_ENDING}",
        stage_prompt(goal, outcome, stages, current)
    )
}

/// The full text the runner sends for stage `current` when the stage's prompt has references: the references are
/// filled from `values`. Only the literal parts of the authored text are normalized (line ends become `\n`, and the
/// two ends of the whole text are trimmed), and a value goes in as it is, so a diff keeps its line ends and a param
/// at the start of a prompt keeps its spaces.
pub fn rendered_runner_prompt(
    goal: &str,
    outcome: &str,
    stages: &[Stage],
    current: usize,
    values: &Values<'_>,
) -> String {
    let stage = &stages[current];
    let authored = match &stage.template {
        Some(template) => Some(render_authored(template, values)),
        None => stage.prompt.as_deref().map(normalize),
    }
    .filter(|text| !text.is_empty());
    format!(
        "{}\n\n{RESULT_ENDING}",
        shared_text(goal, outcome, stages, current, authored)
    )
}

fn render_authored(template: &Template, values: &Values<'_>) -> String {
    let last = template.segments.len().saturating_sub(1);
    let mut out = String::new();
    for (index, segment) in template.segments.iter().enumerate() {
        match segment {
            Segment::Literal(text) => {
                let mut text = text.replace("\r\n", "\n").replace('\r', "\n");
                if index == 0 {
                    text = text.trim_start().to_string();
                }
                if index == last {
                    text = text.trim_end().to_string();
                }
                out.push_str(&text);
            }
            Segment::Reference(reference) => out.push_str(values.resolve(reference)),
        }
    }
    out
}

/// `name (agent-id)` for each stage, separated by `, `, or `none`.
fn stage_list(stages: &[Stage]) -> String {
    if stages.is_empty() {
        return "none".to_string();
    }
    stages
        .iter()
        .map(|stage| format!("{} ({})", stage.name, stage.agent))
        .collect::<Vec<_>>()
        .join(", ")
}

/// `\r\n` and a lone `\r` become `\n`, and white space around the text is removed.
fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim()
        .to_string()
}
