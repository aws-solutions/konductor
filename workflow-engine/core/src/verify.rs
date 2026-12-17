// SPDX-License-Identifier: Apache-2.0
//! `flow verify`: runs every check of `intent.accept` once, in the order of the file, and none is skipped after one
//! that does not pass. The checks are the ones of [`crate::checks`], with the same limits and the same total time.
//!
//! Verify records no process group: it writes once, at the end, and a group that a finished run recorded would never be
//! swept. A program started here relies on `timeout` to end after a kill of the owner, so the command refuses a `run`
//! check where there is none.

use crate::checks::{now_ms, run_check, CheckBudget, CheckEnd, Project};
use crate::limits::CHECK_TIME_LIMIT_MS;
use crate::model::Workflow;
use crate::run::{CheckState, Run};

/// How one check of a verify ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Verified,
    /// The check did not pass. The text says how, and holds the last lines of the output of a program.
    Failed(String),
    /// The program ran past its limit, or the time for checks was spent.
    TimedOut(String),
    /// The program could not be started, or the check was never run because the verify was interrupted before it.
    NotStarted(String),
    /// The verify was interrupted while this check ran.
    Interrupted,
}

impl Outcome {
    /// The word that the JSON answer uses.
    pub fn word(&self) -> &'static str {
        match self {
            Outcome::Verified => "verified",
            Outcome::Failed(_) => "failed",
            Outcome::TimedOut(_) => "timed_out",
            Outcome::NotStarted(_) => "not_started",
            Outcome::Interrupted => "interrupted",
        }
    }
}

/// What `flow verify` says about the run as a whole.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerifyResult {
    /// At least one check, and every one verified.
    Passed,
    /// A check did not pass, or the command was interrupted.
    Failed,
    /// The workflow declares no check.
    Unverified,
}

impl VerifyResult {
    pub const fn as_str(self) -> &'static str {
        match self {
            VerifyResult::Passed => "passed",
            VerifyResult::Failed => "failed",
            VerifyResult::Unverified => "unverified",
        }
    }
}

/// What a verify found: the outcome of each check in the order of the file, and whether it was interrupted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verification {
    pub checks: Vec<(String, Outcome)>,
    pub interrupted: bool,
}

impl Verification {
    pub fn result(&self) -> VerifyResult {
        if self.checks.is_empty() {
            return VerifyResult::Unverified;
        }
        let all = self.checks.iter().all(|(_, o)| *o == Outcome::Verified);
        if all && !self.interrupted {
            VerifyResult::Passed
        } else {
            VerifyResult::Failed
        }
    }
}

/// Runs every check of the workflow. An interrupt ends the check that was running and starts no other: the rest are
/// `NotStarted`, and the result is `Failed`.
pub fn verify_checks(workflow: &Workflow, project: &mut Project, total_ms: u64) -> Verification {
    let mut budget = CheckBudget::new(total_ms);
    let mut checks = Vec::new();
    let mut interrupted = false;
    for check in &workflow.intent.accept {
        if interrupted {
            checks.push((
                check.id.clone(),
                Outcome::NotStarted("the verify was interrupted".to_string()),
            ));
            continue;
        }
        if budget.left_ms() == 0 {
            let why = "the checks of this verify used their time".to_string();
            checks.push((check.id.clone(), Outcome::TimedOut(why)));
            continue;
        }
        let per_check = project
            .checks
            .as_ref()
            .map_or(CHECK_TIME_LIMIT_MS, |ports| ports.limit_ms);
        let begun = now_ms(project);
        let end = run_check(check, project, per_check.min(budget.left_ms()), &mut |_| {
            Ok(())
        });
        budget.spend(now_ms(project).saturating_sub(begun));
        let outcome = match end {
            CheckEnd::Passed => Outcome::Verified,
            CheckEnd::Failed(why) => Outcome::Failed(why),
            CheckEnd::TimedOut(why) => Outcome::TimedOut(why),
            CheckEnd::NotStarted(why) => Outcome::NotStarted(why),
            // Nothing sets a stop check for a verify, so a stop cannot end a check here. It reads as an interrupt.
            CheckEnd::Interrupted | CheckEnd::Stopped => {
                interrupted = true;
                Outcome::Interrupted
            }
        };
        checks.push((check.id.clone(), outcome));
    }
    Verification {
        checks,
        interrupted,
    }
}

/// Writes what a verify found into the run: a check that passed is `verified` and one that did not is `deferred`. Only
/// ids that the run already holds change, and the ids that it does not hold are given back, for the terminal. The run's
/// status, stages and times never change.
pub fn apply(run: &mut Run, verification: &Verification) -> Vec<String> {
    let mut unknown = Vec::new();
    for (id, outcome) in &verification.checks {
        match run.checks.get_mut(id) {
            Some(state) => {
                *state = if *outcome == Outcome::Verified {
                    CheckState::Verified
                } else {
                    CheckState::Deferred
                };
            }
            None => unknown.push(id.clone()),
        }
    }
    unknown
}
