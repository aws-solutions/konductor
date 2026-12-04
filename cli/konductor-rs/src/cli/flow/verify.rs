// SPDX-License-Identifier: Apache-2.0
//
// verify.rs: `konductor flow verify <run-id>`.
//
// It runs every check of `intent.accept` of the workflow that a run used, once, with the limits of a run's checks, and
// says `passed`, `failed` or `unverified`. It uses the workflow file as it is now, after the same trust gate as `flow
// run`, and it holds the workspace lock while it works, so no run and no other verify is at work in the folder. It
// changes nothing in the run but the state of the checks the run already holds, and only when it was not interrupted.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use workflow_adapters::process::current_owner;
use workflow_core::limits::MAX_CHECK_RUN_MS;
use workflow_core::ports::{Clock, LockRecord, RunStore};
use workflow_core::run::{Run, RunStatus};
use workflow_core::runner::{acquire, recover};
use workflow_core::time::is_run_id;
use workflow_core::verify::{apply, verify_checks, Outcome, VerifyResult};

use super::*;

/// The first line of what a check's detail says, such as `exit 2`: the rest is the end of its output.
fn first_line(detail: &str) -> &str {
    detail.lines().next().unwrap_or_default()
}

/// The word or phrase that the text output gives for one check.
fn check_phrase(outcome: &Outcome) -> String {
    match outcome {
        Outcome::Verified => "verified".to_string(),
        Outcome::Failed(detail) => format!(
            "failed ({})",
            workflow_core::trust::plain_long(first_line(detail))
        ),
        Outcome::TimedOut(_) => "timed out".to_string(),
        Outcome::NotStarted(_) => "could not start".to_string(),
        Outcome::Interrupted => "interrupted".to_string(),
    }
}

/// The detail of a check that did not pass, for standard error: its first line and then the last lines of its output.
fn check_detail(id: &str, outcome: &Outcome) -> Option<String> {
    let detail = match outcome {
        Outcome::Verified | Outcome::Interrupted => return None,
        Outcome::Failed(detail) | Outcome::TimedOut(detail) | Outcome::NotStarted(detail) => detail,
    };
    // Each line is made safe on its own, as for a blocked stage.
    Some(blocked_detail_line(&format!("check {id}"), detail).replacen("stage ", "", 1))
}

/// Reads the state of a run, or says why there is none. A run folder that was never made is a usage error too.
fn read_run(context: &Context, run_id: &str) -> Result<Run, String> {
    let missing = || format!("There is no run with the id `{run_id}` in this project.");
    let store = match FileRunStore::existing(context.project_root) {
        Ok(Some(store)) => store,
        Ok(None) => return Err(missing()),
        Err(error) => return Err(error.0),
    };
    // A folder that is not there is a missing run. The store answers it with an error that names a path.
    match store.list() {
        Ok(ids) if !ids.iter().any(|id| id == run_id) => return Err(missing()),
        Ok(_) => {}
        Err(error) => return Err(error.0),
    }
    match store.read_state(run_id) {
        Ok(Some(text)) => Run::from_text(&text)
            .filter(|run| run.run_id == run_id)
            .ok_or_else(missing),
        Ok(None) => Err(missing()),
        Err(error) => Err(error.0),
    }
}

/// Runs `flow verify`. The refusals come in the order of the spec, and nothing is written before the checks have run.
pub(super) fn verify(
    context: &Context,
    run_id: &str,
    offered: Option<&str>,
    ports: &mut TrustPorts,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    if !is_run_id(run_id) {
        let message = "A run id looks like `20261105-1200-a7b3c`.";
        return usage_error(message, context, out, err);
    }
    let run = match read_run(context, run_id) {
        Ok(run) => run,
        Err(message) => return usage_error(&message, context, out, err),
    };
    // The workflow that the run used: in the folder where it was found, when the run says which. A run from before the
    // scope was kept is looked up as a bare name.
    let only = match run.scope.as_deref() {
        Some("project") => Some(Scope::Project),
        Some("user") => Some(Scope::User),
        Some("shipped") => Some(Scope::Shipped),
        Some(other) => {
            let message = format!(
                "Run {run_id} used a workflow from a place this build does not know ({}), so `flow verify` cannot look it up.",
                workflow_core::trust::plain(other)
            );
            return usage_error(&message, context, out, err);
        }
        None => None,
    };
    let located = Lookup::new(context.project_root, context.home)
        .with_shipped(context.library)
        .find_in(&run.workflow, only);
    let Some(found) = located.found else {
        let message = format!(
            "The workflow `{}` of this run is not in the place it was found in. Looked for `.konductor/workflows/{}.yml`.",
            workflow_core::trust::plain(&run.workflow),
            workflow_core::trust::plain(&run.workflow)
        );
        return usage_error(&message, context, out, err);
    };
    let checked = check_text(&run.workflow, &found.text, &found.source);
    let Some(workflow) = checked.workflow.clone() else {
        print_show(
            &checked,
            found.scope,
            &located.skipped,
            context.json,
            out,
            err,
        );
        return EXIT_WORKFLOW_ERRORS;
    };
    // The file may have changed since the run. Verify checks it as it is now, and says so before it runs anything.
    let hash = workflow_core::trust::sha256_hex(found.text.as_bytes());
    if run
        .workflow_hash
        .as_deref()
        .is_some_and(|before| before != hash)
    {
        let _ = writeln!(
            err,
            "note: The workflow `{}` changed since run {run_id}. The checks are the ones of the file as it is now.",
            run.workflow
        );
    }
    // The gate is the hash and the tool configuration scan. Verify starts no agent, so an agent file that is wrong
    // does not stop it, and the summary leaves the agents out.
    let mut assessment = assess(context, &checked, &found, &agent_catalog(context));
    assessment.ambiguous_agents.clear();
    assessment.show_agents = false;
    assessment.for_verify = true;
    let subject = Subject {
        name: &run.workflow,
        checked: &checked,
        found: &found,
        assessment: &assessment,
    };
    if let Err(code) = gate(context, &subject, offered, ports, out, err) {
        return code;
    }
    let Some(root_text) = context.project_root.to_str() else {
        let message = "The project root is not valid UTF-8, so a check cannot start in it.";
        return usage_error(message, context, out, err);
    };
    let interrupt = Arc::new(AtomicBool::new(false));
    let mut launcher = SystemLauncher::new().with_interrupt(Arc::clone(&interrupt));
    // A program that is started here must end after a kill of this process, which only `timeout` gives.
    if workflow.has_run_check() && !launcher.guards_limit() {
        let message = format!(
            "`flow verify` does not run a `run` check without the `timeout` program. {NO_TIMEOUT_WARNING}"
        );
        return usage_error(&message, context, out, err);
    }
    let mut store = match FileRunStore::open(context.project_root) {
        Ok(store) => store,
        Err(error) => return runtime_error(&error.0, context, out, err),
    };
    let mut lock = FileRunLock::new(context.project_root);
    if let Err(error) = acquire(&mut lock, &LockRecord::verify(current_owner())) {
        return refused(&error, &lock, context, out, err);
    }
    let code = verify_held(
        context,
        &run,
        (&checked, &assessment),
        &workflow,
        (&mut store, &mut launcher, &interrupt),
        root_text,
        out,
        err,
    );
    lock.release();
    code
}

/// The part of `flow verify` that runs with the workspace lock held.
#[allow(clippy::too_many_arguments)]
fn verify_held(
    context: &Context,
    run: &Run,
    (checked, assessment): (&Checked, &Assessment),
    workflow: &workflow_core::Workflow,
    (store, launcher, interrupt): (&mut FileRunStore, &mut SystemLauncher, &Arc<AtomicBool>),
    root_text: &str,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    // Holding the lock proves that no process runs any run, so a run that still says `running` was left by an owner that
    // ended. Ending it first means the run this verify is about reads as it is.
    let now = workflow_adapters::SystemClock.now_ms();
    if let Err(error) = recover(store, "", now, launcher) {
        return runtime_error(&error.0, context, out, err);
    }
    let mut run = match store.read_state(&run.run_id) {
        Ok(Some(text)) => match Run::from_text(&text) {
            Some(run) if run.status != RunStatus::Running => run,
            _ => {
                let message = format!(
                    "Run {} could not be settled, so it was not verified.",
                    run.run_id
                );
                return runtime_error(&message, context, out, err);
            }
        },
        Ok(None) => {
            let message = format!("Run {} is gone.", run.run_id);
            return runtime_error(&message, context, out, err);
        }
        Err(error) => return runtime_error(&error.0, context, out, err),
    };
    // The confirmation covers what was on disk when it was given, as it does for a run.
    if flow_interrupt::watch(interrupt).is_err() {
        let message = "Interrupts cannot be handled, so nothing was verified.";
        return runtime_error(message, context, out, err);
    }
    let confirmed = assessment.hash.clone().unwrap_or_default();
    let unchanged = || {
        config_unchanged(
            context,
            &assessment.installed,
            &checked.trust_inputs,
            &assessment.config,
            &confirmed,
        )
    };
    let mut files = ProjectDir::new(context.project_root);
    let mut project = Project {
        files: &mut files,
        checks: Some(check_ports(launcher, &unchanged, root_text)),
    };
    let verification = verify_checks(workflow, &mut project, MAX_CHECK_RUN_MS);
    drop(project);
    let result = verification.result();
    let mut unknown = Vec::new();
    let mut written = Ok(());
    // An interrupt writes nothing: what was found is not the whole of it.
    if !verification.interrupted {
        unknown = apply(&mut run, &verification);
        written = store.write_state(&run.run_id, &run.to_text());
    }
    // What the checks found is printed whether or not it could be kept, because it may have taken up to an hour.
    print_verification(
        context,
        &run,
        workflow,
        &verification,
        result,
        &unknown,
        out,
        err,
    );
    if let Err(error) = written {
        let message = format!("The result could not be kept in the run: {}", error.0);
        return runtime_error(&message, context, out, err);
    }
    match result {
        VerifyResult::Failed => EXIT_HALTED,
        _ => 0,
    }
}

#[allow(clippy::too_many_arguments)]
fn print_verification(
    context: &Context,
    run: &Run,
    workflow: &workflow_core::Workflow,
    verification: &workflow_core::verify::Verification,
    result: VerifyResult,
    unknown: &[String],
    out: &mut dyn Write,
    err: &mut dyn Write,
) {
    let prefix = output::error_prefix(context.color, "konductor flow:");
    for id in unknown {
        let _ = writeln!(
            err,
            "note: The check `{id}` is not one of run {}, so its state was not recorded.",
            run.run_id
        );
    }
    if context.json {
        let mut checks = Json::object();
        for (id, outcome) in &verification.checks {
            checks.insert(id, Json::str(outcome.word()));
        }
        let mut object = Json::object();
        object.insert("run_id", Json::str(&run.run_id));
        object.insert("workflow", Json::str(&run.workflow));
        object.insert("result", Json::str(result.as_str()));
        object.insert("checks", checks);
        let _ = writeln!(out, "{}", object.compact());
    } else {
        for (id, outcome) in &verification.checks {
            let _ = writeln!(out, "check {id}: {}", check_phrase(outcome));
        }
        let _ = writeln!(out, "run {}: {}", run.run_id, result.as_str());
    }
    for (id, outcome) in &verification.checks {
        if let Some(detail) = check_detail(id, outcome) {
            let _ = writeln!(err, "{prefix} {detail}");
        }
    }
    if verification.interrupted {
        let _ = writeln!(
            err,
            "{prefix} The verify was interrupted, so nothing was recorded."
        );
    }
    if result == VerifyResult::Unverified && workflow.intent.accept.is_empty() {
        let _ = writeln!(
            err,
            "note: The workflow of run {} declares no check.",
            run.run_id
        );
    }
}
