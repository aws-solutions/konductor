// SPDX-License-Identifier: Apache-2.0
//! Checks that gate a stage: the `file` and `run` checks that a stage names in `done_when`, run in order after its
//! outputs are judged.
//!
//! A `file` check passes when its path is a regular file inside the project. A `run` check starts the program with the
//! arguments as written, with no shell, in the project folder, and passes when it exits 0. The launcher gives it its own
//! process group, a time limit and, where `timeout` exists, the guard of that program. All the checks of one run share
//! [`MAX_CHECK_RUN_MS`], so a run never spends more than that on checks.
//!
//! What goes to the state is the check's word, `verified` or `deferred`. What a failed check printed goes to a person
//! as part of the detail line, which the blocked stage keeps cleaned and cut.

use crate::limits::{ECHO_LINES, ECHO_WIDTH, MAX_CHECK_RUN_MS};
use crate::model::{Check, CheckKind, Stage, Workflow};
use crate::ports::{
    Clock, LaunchEnd, PortError, Probe, ProcessGroup, ProcessLauncher, ProjectFiles, RunStore,
};
use crate::result::Reason;
use crate::run::{CheckState, Run};
use crate::trust::plain_long;

/// How a check ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckEnd {
    Passed,
    /// The check did not pass. The text says why, and for a program it holds the last lines of its output.
    Failed(String),
    /// The program ran past its limit, or the time for checks was spent.
    TimedOut(String),
    /// The program could not be started: it was not found, the guard refused it, or the launcher could not start it.
    NotStarted(String),
    /// The owner was interrupted while the program ran.
    Interrupted,
    /// A stop was requested for the run while the program ran, or before it started.
    Stopped,
}

/// What a `run` check needs from the world: a launcher, a way to find a program, and the guard that runs before a
/// program starts.
pub struct CheckPorts<'a> {
    pub launcher: &'a mut dyn ProcessLauncher,
    /// The absolute path of a program that is named by a bare word, looked up as the launcher's owner would, and
    /// `None` when there is none. A word with a `/` is not looked up.
    pub find_program: &'a dyn Fn(&str) -> Option<String>,
    /// `Err` with the cause when the repo tool configuration files are not the ones the user confirmed. No program starts
    /// then.
    pub unchanged: &'a dyn Fn() -> Result<(), String>,
    /// The time that the total of the checks is counted in. The adapters give a monotonic clock that starts with the run,
    /// so that neither a step of the wall clock nor the time a harness adds to the run's own clock changes it.
    pub clock: Box<dyn Clock + 'a>,
    /// The project folder, where every program starts.
    pub root: &'a str,
    /// How long one check may run.
    pub limit_ms: u64,
    /// How long all the checks of the run may take together.
    pub total_ms: u64,
}

/// What a stage's evidence is read from: the files of the project, and the world a check runs in. A run with no
/// `run` check needs only the files.
pub struct Project<'a> {
    pub files: &'a mut dyn ProjectFiles,
    pub checks: Option<CheckPorts<'a>>,
}

impl<'a> Project<'a> {
    pub fn files_only(files: &'a mut dyn ProjectFiles) -> Project<'a> {
        Project {
            files,
            checks: None,
        }
    }
}

/// The time that is left for the checks of one run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CheckBudget {
    left_ms: u64,
}

impl CheckBudget {
    pub fn new(total_ms: u64) -> CheckBudget {
        CheckBudget { left_ms: total_ms }
    }

    /// The budget of a run whose limit is the standard one.
    pub fn standard() -> CheckBudget {
        CheckBudget::new(MAX_CHECK_RUN_MS)
    }

    pub fn left_ms(&self) -> u64 {
        self.left_ms
    }

    /// Takes `ms` out of what is left.
    pub fn spend(&mut self, ms: u64) {
        self.left_ms = self.left_ms.saturating_sub(ms);
    }
}

/// The ids to run for a stage: its `done_when` ids in order, each once.
pub fn ids_to_run(stage: &Stage) -> Vec<&str> {
    let mut ids: Vec<&str> = Vec::new();
    for id in &stage.done_when {
        if !ids.contains(&id.as_str()) {
            ids.push(id);
        }
    }
    ids
}

/// The last [`ECHO_LINES`] lines of `text`, each cleaned as a console line is, cut to [`ECHO_WIDTH`] characters and made
/// safe to print. A program of the repo wrote them, so a control character in one must not reach the terminal.
pub fn echo(text: &str) -> Vec<String> {
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(ECHO_LINES);
    lines[start..]
        .iter()
        .map(|line| {
            // Cleaned before the cut, so a cut cannot leave part of a secret too short to judge.
            let line = crate::events::redact_line(line);
            let cut: String = if line.chars().count() > ECHO_WIDTH {
                let head: String = line.chars().take(ECHO_WIDTH - 3).collect();
                format!("{head}...")
            } else {
                line
            };
            plain_long(&cut)
        })
        .collect()
}

/// The path of the program to start: a word with a `/` is a path (relative to the project folder when it is not
/// absolute), and a bare word is looked up with `find_program`.
fn resolve_program(
    word: &str,
    root: &str,
    find_program: &dyn Fn(&str) -> Option<String>,
) -> Option<String> {
    if word.contains('/') {
        return Some(if word.starts_with('/') {
            word.to_string()
        } else {
            format!("{}/{word}", root.trim_end_matches('/'))
        });
    }
    find_program(word)
}

/// Runs one check. `limit_ms` is how long a program may run. `started` is told about the process group of a program
/// as soon as it exists.
pub fn run_check(
    check: &Check,
    project: &mut Project,
    limit_ms: u64,
    started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
) -> CheckEnd {
    match &check.kind {
        CheckKind::File(path) => match project.files.probe(path, 0) {
            Probe::File { .. } => CheckEnd::Passed,
            Probe::Absent => CheckEnd::Failed(format!("{path}: not there")),
            Probe::Unusable(why) => CheckEnd::Failed(format!("{path}: {why}")),
        },
        CheckKind::Run(argv) => {
            let Some(ports) = project.checks.as_mut() else {
                return CheckEnd::NotStarted("this run has no way to start a program".to_string());
            };
            let Some((word, args)) = argv.split_first() else {
                return CheckEnd::NotStarted("the check has no program to run".to_string());
            };
            let Some(program) = resolve_program(word, ports.root, ports.find_program) else {
                return CheckEnd::NotStarted(format!("{word}: program not found"));
            };
            if let Err(cause) = (ports.unchanged)() {
                return CheckEnd::NotStarted(cause);
            }
            let launched = ports.launcher.launch(
                &crate::ports::Launch {
                    program: &program,
                    args,
                    cwd: ports.root,
                    time_limit_ms: limit_ms,
                    keep_output_bytes: crate::limits::MAX_CHECK_OUTPUT_BYTES,
                    keep_head_bytes: 0,
                    merge_errors: true,
                    input: None,
                },
                started,
            );
            // The launcher merges the two streams in the order they were written, so `errors` is empty. A launcher that
            // keeps them apart gives standard output first, and its last line must not run into the first of the other.
            let mut both = launched.output.clone();
            // A full output was cut at its front, so its first line may start inside a secret too short to judge.
            if both.len() + 3 >= crate::limits::MAX_CHECK_OUTPUT_BYTES {
                both = both
                    .split_once('\n')
                    .map_or_else(String::new, |(_, rest)| rest.to_string());
            }
            if !both.is_empty() && !both.ends_with('\n') {
                both.push('\n');
            }
            both.push_str(&launched.errors);
            let mut shown = echo(&both);
            let with_output = |first: String, shown: &mut Vec<String>| {
                let mut text = first;
                for line in shown.drain(..) {
                    text.push_str("\n  ");
                    text.push_str(&line);
                }
                text
            };
            match launched.end {
                LaunchEnd::Exited(0) => CheckEnd::Passed,
                LaunchEnd::Exited(code) => {
                    CheckEnd::Failed(with_output(format!("exit {code}"), &mut shown))
                }
                LaunchEnd::TimedOut => {
                    CheckEnd::TimedOut(with_output("timed out".to_string(), &mut shown))
                }
                LaunchEnd::NotStarted(why) => CheckEnd::NotStarted(why),
                LaunchEnd::Interrupted => CheckEnd::Interrupted,
                LaunchEnd::Stopped => CheckEnd::Stopped,
            }
        }
    }
}

/// The time on the clock of the checks, or 0 when the run has no way to run a check.
pub(crate) fn now_ms(project: &Project) -> u64 {
    project
        .checks
        .as_ref()
        .map_or(0, |ports| ports.clock.now_ms())
}

/// Why a stage is blocked by a check: the code, and a line for a person that names the check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blocked {
    pub reason: Reason,
    pub detail: String,
    /// The ids of the checks that ran and failed, in the order of `done_when`.
    pub failed: Vec<String>,
    /// Whether a loop may repeat the stage for this: only checks that ran and failed, and nothing that ended the checks.
    pub repeats: bool,
}

/// Runs the checks of `stage` in order and stops at the first that does not pass, as the gate of the stage (spec: "Run,
/// stage and check states"). Each check that passes is `verified` and the state is written at once. A check that ran and
/// failed is `deferred`. The outer `Err` is a state that could not be written.
pub fn gate_stage(
    stage: &Stage,
    workflow: &Workflow,
    run: &mut Run,
    project: &mut Project,
    store: &mut dyn RunStore,
    budget: &mut CheckBudget,
) -> Result<Result<(), Blocked>, PortError> {
    gate_checks(stage, workflow, run, project, store, budget, false)
}

/// [`gate_stage`] for the tail of a loop: a check that fails does not stop the others, so the ids of every failed check
/// are known. A check that cannot start or hits its limit, a stop and a session failure still end the remaining checks,
/// and the stage then does not repeat (spec: "What a failure does").
pub fn gate_tail(
    stage: &Stage,
    workflow: &Workflow,
    run: &mut Run,
    project: &mut Project,
    store: &mut dyn RunStore,
    budget: &mut CheckBudget,
) -> Result<Result<(), Blocked>, PortError> {
    gate_checks(stage, workflow, run, project, store, budget, true)
}

fn gate_checks(
    stage: &Stage,
    workflow: &Workflow,
    run: &mut Run,
    project: &mut Project,
    store: &mut dyn RunStore,
    budget: &mut CheckBudget,
    every: bool,
) -> Result<Result<(), Blocked>, PortError> {
    let mut failed: Vec<(String, String)> = Vec::new();
    // The checks that failed before the one that ended them are named too, so a person sees every failure.
    let ended = |reason, detail: String, failed: &[(String, String)]| Blocked {
        reason,
        detail: failed
            .iter()
            .map(|(_, line)| line.clone())
            .chain([detail])
            .collect::<Vec<_>>()
            .join("\n"),
        failed: failed.iter().map(|(id, _)| id.clone()).collect(),
        repeats: false,
    };
    for id in ids_to_run(stage) {
        let Some(check) = workflow.intent.accept.iter().find(|c| c.id == id) else {
            return Ok(Err(ended(
                Reason::CheckFailed,
                format!("check {id}: the workflow has no such check"),
                &failed,
            )));
        };
        // Only a `run` check spends the time of the run, so a `file` check is still judged when it is gone.
        if budget.left_ms == 0 && matches!(check.kind, CheckKind::Run(_)) {
            return Ok(Err(ended(
                Reason::Timeout,
                format!("check {id}: not started, the checks of this run used their time"),
                &failed,
            )));
        }
        let per_check = project
            .checks
            .as_ref()
            .map_or(crate::limits::CHECK_TIME_LIMIT_MS, |ports| ports.limit_ms);
        let limit_ms = per_check.min(budget.left_ms);
        let begun = now_ms(project);
        let mut record = |group: &ProcessGroup| {
            run.session_group = Some(group.clone());
            store
                .write_state(&run.run_id, &run.to_text())
                .map_err(|error| {
                    run.session_group = None;
                    error.0
                })
        };
        let end = run_check(check, project, limit_ms, &mut record);
        run.session_group = None;
        budget.left_ms = budget
            .left_ms
            .saturating_sub(now_ms(project).saturating_sub(begun));
        let detail = |what: &str| format!("check {id}: {what}");
        match end {
            CheckEnd::Passed => {
                run.checks.insert(id.to_string(), CheckState::Verified);
                store.write_state(&run.run_id, &run.to_text())?;
            }
            CheckEnd::Failed(why) => {
                // The state of a check is that of the last time it ran, so a check that passed on an earlier pass and
                // fails now is `deferred` again.
                run.checks.insert(id.to_string(), CheckState::Deferred);
                failed.push((id.to_string(), detail(&why)));
                if !every {
                    break;
                }
            }
            CheckEnd::NotStarted(why) => {
                return Ok(Err(ended(Reason::CheckFailed, detail(&why), &failed)));
            }
            CheckEnd::TimedOut(why) => {
                // The check ran and did not pass, so it is `deferred` even if an earlier pass made it `verified`.
                run.checks.insert(id.to_string(), CheckState::Deferred);
                return Ok(Err(ended(Reason::Timeout, detail(&why), &failed)));
            }
            CheckEnd::Interrupted => {
                return Ok(Err(ended(
                    Reason::SessionFailed,
                    detail("interrupted"),
                    &failed,
                )));
            }
            CheckEnd::Stopped => {
                return Ok(Err(ended(Reason::Stopped, detail("stopped"), &failed)));
            }
        }
    }
    if failed.is_empty() {
        return Ok(Ok(()));
    }
    let detail = failed
        .iter()
        .map(|(_, line)| line.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Err(Blocked {
        reason: Reason::CheckFailed,
        detail,
        failed: failed.into_iter().map(|(id, _)| id).collect(),
        // Only the tail gate runs every check, and only its result can send a loop back.
        repeats: every,
    }))
}
