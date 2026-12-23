// SPDX-License-Identifier: Apache-2.0
//! The answers of a gate at the terminal of `flow run`: one question at a time, one line for each answer.
//!
//! What is typed is untrusted text. An answer that is longer than the limit or holds a character that typed text refuses
//! is refused where it is typed, and the question is asked again. The terminal echoes what a person types by itself, so
//! nothing typed is written back: a refusal says that the answer was refused and never what it held. The names, the
//! outcome and the instruction that are shown come from the workflow, and they pass the same rule, so a control
//! character that one holds is left out of what is written to the screen.
//!
//! Each question is shown, the input that had already arrived is dropped, and what arrives in the next 500
//! milliseconds is ignored, as the trust question does. A line is read in slices of [`GATE_LOOK_MS`], so the runner
//! looks for a stop request and for the end of the hour between two of them, and a signal that is set while the
//! question is open ends the wait.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use workflow_core::limits::GATE_LOOK_MS;
use workflow_core::model::GateKind;
use workflow_core::ports::{GateAnswer, GateAnswers, GateAsk, GateOpen, GatePoll, Reply, Terminal};
use workflow_core::rules::{is_good_typed_text, is_refused_char};

use crate::fake_harness::ScriptAnswers;

/// What the person is told when an answer is refused. It says nothing of the answer.
const REFUSED: &str =
    "That answer is too long or holds a character that cannot be used. Answer again.";
const WRONG_DECISION: &str = "Answer approve or reject.";

/// One thing that the person is asked, in the order that it is asked.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Question {
    /// `approve` or `reject`.
    Decision,
    /// The note of a review, which goes to the file at `path`.
    Note { path: String },
    /// The answer to the question `name` of a `human_input` stage, which goes to the file at `path`.
    Answer { name: String, path: String },
}

/// The gate that is being asked, and what the person has answered so far. Nothing is written until the last answer.
struct Asking {
    kind: GateKind,
    questions: Vec<Question>,
    /// The place of the next question to answer.
    next: usize,
    /// Whether the question at `next` is on the screen and the input before it was dropped.
    shown: bool,
    intro: Option<String>,
    approve: Option<bool>,
    note: Option<String>,
    answers: std::collections::BTreeMap<String, String>,
}

/// The source of answers of a run that was started at a terminal. With a script (the fake harness), an entry that is not
/// a deferral answers its gate, and a gate with no usable entry is blocked as `NEEDS_PERSON`.
pub struct TerminalAnswers<'a> {
    terminal: &'a mut dyn Terminal,
    script: Option<ScriptAnswers>,
    interrupt: Arc<AtomicBool>,
    asking: Option<Asking>,
}

impl<'a> TerminalAnswers<'a> {
    /// `interrupt` is the flag that a signal sets while the run waits.
    pub fn new(
        terminal: &'a mut dyn Terminal,
        script: Option<ScriptAnswers>,
        interrupt: Arc<AtomicBool>,
    ) -> TerminalAnswers<'a> {
        TerminalAnswers {
            terminal,
            script,
            interrupt,
            asking: None,
        }
    }
}

/// `text` with the characters that typed text refuses left out, for a line that is written to the terminal.
fn plain(text: &str) -> String {
    text.chars().filter(|c| !is_refused_char(*c)).collect()
}

fn intro_of(ask: &GateAsk<'_>) -> String {
    let mut lines = vec![format!(
        "The stage {} waits for you ({}{}).",
        ask.stage,
        ask.gate.kind.key(),
        if ask.iteration > 1 {
            format!(", pass {}", ask.iteration)
        } else {
            String::new()
        }
    )];
    if let Some(outcome) = ask.outcome {
        lines.push(format!("Outcome: {}", plain(outcome)));
    }
    lines.push(plain(&ask.gate.instruction));
    lines.join("\n")
}

impl GateAnswers for TerminalAnswers<'_> {
    fn open(&mut self, ask: &GateAsk<'_>) -> GateOpen {
        // The script answers a gate that it does not defer, and a gate that it has no entry for has no usable answer.
        if let Some(script) = self.script.as_mut() {
            if !script.defers(ask.stage, ask.iteration) {
                return script.open(ask);
            }
        }
        // A prompt that opens where nobody can be asked blocks the stage.
        if !self.terminal.is_available() {
            return GateOpen::Unusable;
        }
        let mut questions = Vec::new();
        match ask.gate.kind {
            GateKind::Review => {
                questions.push(Question::Decision);
                if let Some((_, path)) = ask.outputs.first() {
                    questions.push(Question::Note { path: path.clone() });
                }
            }
            GateKind::Input => {
                for (name, path) in ask.outputs {
                    questions.push(Question::Answer {
                        name: name.clone(),
                        path: path.clone(),
                    });
                }
            }
        }
        self.asking = Some(Asking {
            kind: ask.gate.kind,
            questions,
            next: 0,
            shown: false,
            intro: Some(intro_of(ask)),
            approve: None,
            note: None,
            answers: std::collections::BTreeMap::new(),
        });
        GateOpen::Wait
    }

    fn poll(&mut self, _: &GateAsk<'_>) -> GatePoll {
        let Some(asking) = self.asking.as_mut() else {
            return GatePoll::Closed;
        };
        loop {
            let Some(question) = asking.questions.get(asking.next).cloned() else {
                return GatePoll::Answer(finished(asking));
            };
            if !asking.shown {
                if let Some(intro) = asking.intro.take() {
                    for line in intro.lines() {
                        self.terminal.say(line);
                    }
                }
                let (summary, prompt) = match &question {
                    Question::Decision => ("approve or reject?".to_string(), "> ".to_string()),
                    Question::Note { path } => (
                        format!("Note, written to {path} (press Enter for none)"),
                        "> ".to_string(),
                    ),
                    Question::Answer { name, path } => {
                        (format!("{name}, written to {path}"), "> ".to_string())
                    }
                };
                self.terminal.show(&summary, &prompt);
                // What was typed before the question was on the screen cannot answer it.
                self.terminal.discard_pending_input();
                asking.shown = true;
            }
            let limit = Duration::from_millis(GATE_LOOK_MS);
            match self.terminal.read_answer_within(limit, &self.interrupt) {
                Reply::Line(line) => {
                    if take(asking, &question, &line, &mut *self.terminal) {
                        asking.next += 1;
                    }
                    // A refused answer asks the same question again, with the input dropped again.
                    asking.shown = false;
                }
                Reply::TooLong => {
                    self.terminal.say(REFUSED);
                    asking.shown = false;
                }
                Reply::TimedOut => return GatePoll::Pending,
                Reply::Cancelled => return GatePoll::Interrupted,
                Reply::End => return GatePoll::Closed,
            }
        }
    }
}

/// Takes the line as the answer to `question`. `false` after the person was told why it was refused.
fn take(asking: &mut Asking, question: &Question, line: &str, terminal: &mut dyn Terminal) -> bool {
    if !is_good_typed_text(line) {
        terminal.say(REFUSED);
        return false;
    }
    match question {
        Question::Decision => match line.trim().to_ascii_lowercase().as_str() {
            "approve" => asking.approve = Some(true),
            "reject" => asking.approve = Some(false),
            _ => {
                terminal.say(WRONG_DECISION);
                return false;
            }
        },
        Question::Note { .. } => {
            asking.note = (!line.is_empty()).then(|| line.to_string());
        }
        Question::Answer { name, .. } => {
            asking.answers.insert(name.clone(), line.to_string());
        }
    }
    true
}

fn finished(asking: &mut Asking) -> GateAnswer {
    match asking.kind {
        GateKind::Review => GateAnswer::Review {
            approve: asking.approve.unwrap_or(false),
            note: asking.note.take(),
        },
        GateKind::Input => GateAnswer::Input {
            answers: std::mem::take(&mut asking.answers),
        },
    }
}
