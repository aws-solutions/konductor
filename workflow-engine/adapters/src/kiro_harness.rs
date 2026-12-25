// SPDX-License-Identifier: Apache-2.0
//! The `kiro-cli` harness: one headless Kiro CLI session for each agent stage (spec: "Harness invocation").
//!
//! The session is `kiro-cli chat --no-interactive --agent <id> <engine flag> "<prompt>"`, started
//! in the project root through the [`ProcessLauncher`] port. Its final message is its standard output.
//!
//! **Engine (D16).** The agent file's shape decides it: `--v2` for a file with `allowedTools`, `--v3` for one with
//! `permissions.rules`. A file with neither or both is refused, and the run fails before its first stage.
//!
//! **Permissions.** The runner passes no `--trust-tools` and never `--trust-all-tools`, on V2 or V3. What the session
//! may run without asking is what the agent file says: its `allowedTools` on V2, and its `allow` rules on V3. That is
//! the same list the trust summary shows, read from the same file, so nothing is approved that the user was not shown.
//!
//! **Standard error.** When a session fails, the last 4 KiB of its standard error are printed under the failure line,
//! through `note`, so the user can tell a login problem from a bad flag. They are cut to printable text, with no
//! redaction of secret-looking values: a program that prints a secret to its standard error shows it on this terminal,
//! as it would if it had been run there. The tail and each note are also in the outcome, for the stage's output file,
//! where the runner cleans them. They never reach the run state.
//!
//! **Typed input.** Not supported yet. A stage with `typed_input: true` runs as any other, with one note that says so,
//! and a message typed to it is refused as input off.
//!
//! The trust re-check is not here. The runner puts `GuardedHarness` in front of this harness, so a session starts only
//! while the repo tool configuration is unchanged.

use workflow_core::events::ConsoleTaps;
use workflow_core::input::StageInputs;
use workflow_core::limits::MAX_SESSION_OUTPUT_BYTES;
use workflow_core::ports::{
    Harness, Launch, LaunchEnd, ProcessGroup, ProcessLauncher, Session, SessionEnd, SessionOutcome,
};
use workflow_core::trust::plain;

use crate::agent_catalog::{FileAgentCatalog, KiroEngine};

/// The arguments of `kiro-cli` for one stage. There is no `--trust-tools`: the agent file is the one place that says
/// what the session may run without asking.
pub fn kiro_args(agent: &str, engine: KiroEngine, prompt: &str) -> Vec<String> {
    vec![
        "chat".to_string(),
        "--no-interactive".to_string(),
        "--agent".to_string(),
        agent.to_string(),
        engine.flag().to_string(),
        prompt.to_string(),
    ]
}

/// `line` followed by the tail of the session's standard error, each of its lines indented and cut to printable text.
/// The tail starts wherever the 4 KiB cut fell, so its first line can be partial.
pub(crate) fn with_stderr(line: String, errors: &str) -> String {
    let shown: Vec<String> = errors
        .lines()
        .map(|l| plain(l.trim_end()))
        .filter(|l| !l.trim().is_empty())
        .collect();
    if shown.is_empty() {
        return line;
    }
    let mut text = format!("{line}\n  The session wrote this to its standard error:");
    for l in shown {
        text.push_str("\n    ");
        text.push_str(&l);
    }
    text
}

/// Tells `note` the line, with the tail of standard error under it when `errors` is given, and keeps the line alone in
/// `notes`. The stage's output file holds the tail in a record of its own.
pub(crate) fn tell(
    note: &mut dyn FnMut(&str),
    notes: &mut Vec<String>,
    line: String,
    errors: Option<&str>,
) {
    match errors {
        Some(errors) => note(&with_stderr(line.clone(), errors)),
        None => note(&line),
    }
    notes.push(line);
}

/// Runs each agent stage in a headless Kiro CLI session.
pub struct KiroHarness<'a> {
    launcher: &'a mut dyn ProcessLauncher,
    catalog: &'a FileAgentCatalog,
    program: String,
    /// The folder a session starts in: the project root (D25).
    cwd: String,
    /// Told when a session does not end well: one line with the stage and why, and under it the tail of the session's
    /// standard error, if it printed any. It is for the terminal. The outcome keeps the same line for the stage's
    /// output file.
    note: Box<dyn FnMut(&str) + 'a>,
    /// Where the lines a session prints go as it prints them. `None` keeps them for the final message only.
    console: Option<ConsoleTaps>,
    /// The typed input of the run, which this harness opens as off for each stage.
    input: Option<StageInputs>,
}

impl<'a> KiroHarness<'a> {
    /// `program` is `kiro-cli`, or the path of another program in a test. `catalog` must look where Kiro does: the
    /// project root and then the home folder.
    pub fn new(
        launcher: &'a mut dyn ProcessLauncher,
        catalog: &'a FileAgentCatalog,
        program: &str,
        cwd: &str,
        note: Box<dyn FnMut(&str) + 'a>,
    ) -> KiroHarness<'a> {
        KiroHarness {
            launcher,
            catalog,
            program: program.to_string(),
            cwd: cwd.to_string(),
            note,
            console: None,
            input: None,
        }
    }

    /// The harness gives each line a session prints to the tap that `console` makes for the stage.
    pub fn with_console(mut self, console: Option<ConsoleTaps>) -> KiroHarness<'a> {
        self.console = console;
        self
    }

    /// Each stage is opened in `input` as one that takes no typed input.
    pub fn with_input(mut self, input: Option<StageInputs>) -> KiroHarness<'a> {
        self.input = input;
        self
    }

    fn refuse(&mut self, stage: &str, why: &str) -> SessionOutcome {
        let mut notes = Vec::new();
        tell(
            &mut *self.note,
            &mut notes,
            format!("stage `{stage}` did not start: {why}"),
            None,
        );
        SessionOutcome {
            end: SessionEnd::NotStarted,
            final_message: String::new(),
            errors_tail: String::new(),
            notes,
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: Vec::new(),
        }
    }
}

impl Harness for KiroHarness<'_> {
    fn run_session(&mut self, session: &Session) -> SessionOutcome {
        self.run_session_recorded(session, &mut |_| Ok(()))
    }

    fn run_session_recorded(
        &mut self,
        session: &Session,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> SessionOutcome {
        let Some(agent) = self.catalog.kiro_agent(session.agent) else {
            return self.refuse(
                session.stage,
                &format!("Kiro CLI cannot see the agent `{}`.", session.agent),
            );
        };
        let engine = match agent.engine {
            Ok(engine) => engine,
            Err(why) => return self.refuse(session.stage, &why),
        };
        let stage = session.stage;
        let mut notes = Vec::new();
        if session.typed_input {
            tell(
                &mut *self.note,
                &mut notes,
                format!(
                    "stage `{stage}`: typed messages are not supported on Kiro CLI yet, so this stage runs without them."
                ),
                None,
            );
        }
        let _input = self.input.as_ref().map(|input| input.open(stage, false));
        let args = kiro_args(session.agent, engine, session.prompt);
        let launch = Launch {
            program: &self.program,
            args: &args,
            cwd: &self.cwd,
            time_limit_ms: session.time_limit_ms,
            keep_output_bytes: MAX_SESSION_OUTPUT_BYTES,
            keep_head_bytes: 0,
            merge_errors: false,
            input: None,
        };
        let launched = match &self.console {
            Some(taps) => self
                .launcher
                .launch_tapped(&launch, &taps.tap(session.stage), started),
            None => self.launcher.launch(&launch, started),
        };
        let errors = Some(launched.errors.as_str());
        let mut say =
            |line: String, errors: Option<&str>| tell(&mut *self.note, &mut notes, line, errors);
        let end = match launched.end {
            LaunchEnd::Exited(0) => SessionEnd::Exited(0),
            LaunchEnd::Exited(code) => {
                say(
                    format!("stage `{stage}`: the Kiro CLI session ended with exit status {code}."),
                    errors,
                );
                SessionEnd::Exited(code)
            }
            LaunchEnd::TimedOut => {
                say(
                    format!(
                        "stage `{stage}`: the Kiro CLI session passed its time limit and was stopped."
                    ),
                    errors,
                );
                SessionEnd::TimedOut
            }
            LaunchEnd::Interrupted => {
                say(
                    format!(
                        "stage `{stage}`: the Kiro CLI session was stopped because the run was interrupted."
                    ),
                    None,
                );
                SessionEnd::Interrupted
            }
            LaunchEnd::Stopped => {
                say(
                    format!(
                        "stage `{stage}`: the Kiro CLI session was stopped because a stop was requested for the run."
                    ),
                    None,
                );
                SessionEnd::Stopped
            }
            LaunchEnd::NotStarted(ref why) => {
                say(
                    format!("stage `{stage}`: the Kiro CLI session could not start: {why}"),
                    errors,
                );
                SessionEnd::NotStarted
            }
        };
        SessionOutcome {
            end,
            final_message: launched.output,
            errors_tail: launched.errors,
            final_cut: launched.output_cut,
            errors_cut: launched.errors_cut,
            notes,
            stream: Vec::new(),
            turn_outputs: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_note_is_kept_whether_or_not_a_stderr_tail_is_shown_under_it() {
        let mut shown = Vec::new();
        let mut notes = Vec::new();
        let mut note = |line: &str| shown.push(line.to_string());
        tell(&mut note, &mut notes, "stopped".to_string(), None);
        tell(&mut note, &mut notes, "failed".to_string(), Some("err\n"));
        assert_eq!(notes, ["stopped", "failed"]);
    }

    #[test]
    fn v2_gets_the_engine_flag_and_no_trust_flag() {
        let args = kiro_args("k-architect", KiroEngine::V2, "Goal: x");
        assert_eq!(
            args,
            [
                "chat",
                "--no-interactive",
                "--agent",
                "k-architect",
                "--v2",
                "Goal: x"
            ]
        );
    }

    #[test]
    fn v3_gets_the_engine_flag_and_no_trust_flag() {
        let args = kiro_args("k-architect", KiroEngine::V3, "Goal: x");
        assert_eq!(
            args,
            [
                "chat",
                "--no-interactive",
                "--agent",
                "k-architect",
                "--v3",
                "Goal: x"
            ]
        );
    }

    #[test]
    fn the_prompt_is_one_argument_whatever_it_holds() {
        let prompt = "Goal: a b\n--trust-all-tools \"quoted\" $HOME";
        let args = kiro_args("a", KiroEngine::V3, prompt);
        assert_eq!(args.last().map(String::as_str), Some(prompt));
        assert_eq!(args.iter().filter(|a| a.contains("trust-all")).count(), 1);
    }
}
