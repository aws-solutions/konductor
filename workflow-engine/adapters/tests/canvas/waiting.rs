// SPDX-License-Identifier: Apache-2.0
//! A run that waits for a person reads as `running` wherever a live run is looked for, and as `halted` once its owner
//! is gone. Nothing makes a run wait in this build, so each test writes the state of one.

use std::fs;
use std::path::Path;

use workflow_adapters::FileRunStore;
use workflow_core::json::Json;
use workflow_core::ports::RunStore;
use workflow_core::run::{RunStatus, StageStatus};
use workflow_core::Reason;

use crate::helpers::*;
use crate::run_helpers::*;

/// A run whose `review` stage waits, written as the state of a gate that has waited.
fn waiting_run(project: &Path) -> String {
    let run_id = put_run(
        project,
        [StageStatus::Passed, StageStatus::Waiting],
        RunStatus::Waiting,
        false,
    );
    let mut run = run_state(project, &run_id);
    run.stages[1].wait_ends_at = Some(1_700_003_600_000);
    let path = project
        .join(".konductor/runs")
        .join(&run_id)
        .join("state.json");
    fs::write(path, run.to_text()).unwrap();
    run_id
}

fn status_of(reply: &Reply) -> Option<String> {
    reply
        .json()
        .get("run")
        .and_then(|run| run.get("status"))
        .and_then(Json::as_str)
        .map(str::to_string)
}

#[test]
fn getrun_of_a_waiting_run_with_a_live_owner_reads_waiting_and_writes_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = waiting_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let before = fs::read(
        f.project
            .path()
            .join(".konductor/runs")
            .join(&run_id)
            .join("state.json"),
    )
    .unwrap();
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(status_of(&reply).as_deref(), Some("waiting"));
    let after = fs::read(
        f.project
            .path()
            .join(".konductor/runs")
            .join(&run_id)
            .join("state.json"),
    )
    .unwrap();
    assert_eq!(before, after);
}

#[test]
fn getrun_of_a_waiting_run_whose_owner_is_gone_reads_halted_with_the_gate_blocked() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = waiting_run(f.project.path());
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(status_of(&reply).as_deref(), Some("halted"));
    let state = run_state(f.project.path(), &run_id);
    assert_eq!(state.status, RunStatus::Halted);
    assert_eq!(state.exit_code, Some(1));
    assert_eq!(
        state.stages[1].status,
        StageStatus::Blocked(Reason::SessionFailed)
    );
    assert_eq!(state.stages[0].status, StageStatus::Passed);
}

#[test]
fn stop_of_a_waiting_run_with_a_live_owner_is_accepted_like_a_running_one() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = waiting_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let reply = call(&f, "POST", &format!("/api/runs/{run_id}/stop"), Some("{}"));
    assert_eq!(reply.status, 202, "{}", reply.body);
    assert_eq!(status_of(&reply).as_deref(), Some("waiting"));
    assert!(f
        .project
        .path()
        .join(".konductor/runs")
        .join(&run_id)
        .join("stop")
        .is_file());
}

#[test]
fn the_runs_list_settles_a_waiting_run_whose_owner_is_gone() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = waiting_run(f.project.path());
    let reply = call(&f, "GET", "/api/runs", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let state = run_state(f.project.path(), &run_id);
    assert_eq!(state.status, RunStatus::Halted);
    let store = FileRunStore::open(f.project.path()).unwrap();
    assert!(store.read_state(&run_id).unwrap().is_some());
}
