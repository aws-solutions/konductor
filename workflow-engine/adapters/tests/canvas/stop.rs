// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use workflow_adapters::run_lock::{Peek, CLAIM_FILE};
use workflow_adapters::stop::StopMarker;
use workflow_adapters::{FileRunLock, FileRunStore, SystemLauncher};
use workflow_core::json::Json;
use workflow_core::ports::{
    GroupState, LockRecord, Owner, ProcessGroup, ProcessLauncher, RunStore,
};
use workflow_core::run::{CheckState, Run, RunStatus, StageStatus};

use crate::common;
use crate::common::TempDir;
use crate::helpers::*;
use crate::run_helpers::*;

/// Waits until the run has recorded the process group of a session, and gives the group.
fn wait_for_group(project: &Path, run_id: &str) -> ProcessGroup {
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(group) = run_state(project, run_id).session_group {
            return group;
        }
        assert!(Instant::now() < until, "no session group was recorded");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn stage_status(run: &Run, name: &str) -> StageStatus {
    run.stages.iter().find(|s| s.name == name).unwrap().status
}

#[test]
fn stopping_the_server_ends_the_live_session_and_the_run_reads_halted() {
    let _serial = one_at_a_time();
    let mut f = signed_in_with_live(Live { gate: None });
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let group = wait_for_group(f.project.path(), &run_id);
    f.server.take().unwrap().stop(Duration::from_secs(30));
    let run = run_state(f.project.path(), &run_id);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(
        stage_status(&run, "write"),
        StageStatus::Blocked(workflow_core::Reason::SessionFailed)
    );
    assert_eq!(
        FileRunLock::peek(f.project.path()).unwrap(),
        Peek::Free,
        "the lock is given back"
    );
    assert_eq!(
        SystemLauncher::new().group_state(&group),
        GroupState::Gone,
        "no session is left"
    );
}

/// A run that says `running` with a dead owner, whose session lost its leader and has a member that ignores `TERM`, is
/// settled by a read of the run: the member is ended through the marker, the run reads halted, and the read returns within
/// the grace period (1 second here) and some slack (it is the one wait of the sweep, because the group step has
/// nothing to wait for when the leader is gone).
#[cfg(target_os = "linux")]
#[test]
fn the_canvas_settles_a_run_whose_session_lost_its_leader() {
    let _serial = one_at_a_time();
    let session = common::leaderless::Leaderless::start("canvas-leaderless");
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    let mut run = run_state(f.project.path(), &run_id);
    run.session_group = Some(session.group.clone());
    store.write_state(&run_id, &run.to_text()).unwrap();
    assert!(session.member_runs());
    // A server that nobody set gives the settle grace period, which is shorter than the one of a start.
    assert_eq!(
        f.server.as_ref().unwrap().settle_grace_ms(),
        workflow_adapters::canvas::SETTLE_GRACE_MS
    );
    f.server.as_ref().unwrap().set_settle_grace_ms(1000);
    let log = f.server.as_ref().unwrap().capture_log();

    let asked = Instant::now();
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    let took = asked.elapsed();
    assert_eq!(reply.status, 200, "{}", reply.body);
    let answered = reply.json().get("run").cloned().unwrap();
    assert_eq!(
        answered.get("status").and_then(Json::as_str),
        Some("halted")
    );
    assert!(!session.member_runs(), "the member was left running");
    // The member ignores `TERM`, so the sweep could not end it before the grace period (1 second) was over. No upper
    // bound on the time is asserted: how long a busy host takes is not what this test is about.
    assert!(took >= Duration::from_millis(900), "{took:?}");
    // What the sweep did is in the log of the server, not only in the run that reads halted.
    let lines = log.lock().unwrap().clone();
    assert!(
        lines.iter().any(|line| line.contains(&format!(
            "left 1 process(es) that still carried the session marker (process group {})",
            session.group.pgid
        ))),
        "{lines:?}"
    );
    assert_eq!(run_state(f.project.path(), &run_id).session_group, None);
}

#[test]
fn a_session_that_starts_in_the_gap_between_two_stages_is_ended_too() {
    let _serial = one_at_a_time();
    let (release, gate) = mpsc::channel();
    let mut f = signed_in_with_live(Live {
        gate: Some(Arc::new(Mutex::new(gate))),
    });
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    // The first stage holds no session group, so a stop now finds nothing to end.
    let server = f.server.take().unwrap();
    let stopper = std::thread::spawn(move || server.stop(Duration::from_secs(30)));
    // Real time, because the stop loop runs on its own clock: it has to look and find nothing at least once.
    std::thread::sleep(Duration::from_millis(400));
    assert!(!stopper.is_finished());
    // The first stage ends, and the second one starts its session after the stop began.
    release.send(()).unwrap();
    stopper.join().unwrap();
    let run = run_state(f.project.path(), &run_id);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(stage_status(&run, "write"), StageStatus::Passed);
    assert_eq!(
        stage_status(&run, "review"),
        StageStatus::Blocked(workflow_core::Reason::SessionFailed)
    );
    assert_eq!(FileRunLock::peek(f.project.path()).unwrap(), Peek::Free);
}

/// Waits until `path` exists.
fn wait_for_file(path: &Path) {
    let until = Instant::now() + Duration::from_secs(20);
    while !path.exists() {
        assert!(Instant::now() < until, "{} was not made", path.display());
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Writes to a named pipe that a program reads, and fails the test if no reader takes it within 20 seconds. A plain
/// write waits for a reader for ever, so a check that never reached its read would hang the whole test binary.
fn release_fifo(path: &Path) {
    let target = path.to_path_buf();
    let writer = std::thread::spawn(move || fs::write(target, "go").unwrap());
    let until = Instant::now() + Duration::from_secs(20);
    while !writer.is_finished() {
        assert!(Instant::now() < until, "nothing read the pipe");
        std::thread::sleep(Duration::from_millis(20));
    }
    writer.join().unwrap();
}

/// Starts a run whose first stage has a `run` check that runs `script`, and gives its id once the check has begun,
/// which the script says by making `check-started` in the project.
fn start_run_held_in_a_check(f: &Fixture, script: &str) -> String {
    *f.entry.check_script.lock().unwrap() = Some(script.to_string());
    trust(f);
    let reply = call(f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_file(&f.project.path().join("check-started"));
    run_id
}

#[test]
fn getrun_shows_the_stage_running_and_the_check_deferred_while_the_check_runs() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let fifo = f.project.path().join("check-fifo");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let run_id = start_run_held_in_a_check(&f, "echo here > check-started; cat check-fifo");
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    let run = reply.json().get("run").cloned().unwrap();
    assert_eq!(run.get("status").and_then(Json::as_str), Some("running"));
    let first = run.get("stages").and_then(|s| s.get("write")).unwrap();
    assert_eq!(first.get("status").and_then(Json::as_str), Some("running"));
    assert_eq!(
        run.get("checks")
            .and_then(|c| c.get("gate"))
            .and_then(Json::as_str),
        Some("deferred")
    );
    // The check ends and passes, and the run goes on to its end with the check verified.
    release_fifo(&fifo);
    let done = wait_for_status(&f, &run_id, "passed");
    assert_eq!(
        done.get("checks")
            .and_then(|c| c.get("gate"))
            .and_then(Json::as_str),
        Some("verified")
    );
}

#[test]
fn stopping_the_server_ends_a_check_that_is_running() {
    let _serial = one_at_a_time();
    let mut f = signed_in();
    let run_id = start_run_held_in_a_check(&f, "echo here > check-started; sleep 300 & wait");
    let group = wait_for_group(f.project.path(), &run_id);
    f.server.take().unwrap().stop(Duration::from_secs(30));
    let run = run_state(f.project.path(), &run_id);
    assert_eq!(run.status, RunStatus::Halted);
    // The check ends with a signal, which is a status that is not 0, so the stage reads `CHECK_FAILED`.
    assert_eq!(
        stage_status(&run, "write"),
        StageStatus::Blocked(workflow_core::Reason::CheckFailed)
    );
    assert_eq!(run.checks["gate"], CheckState::Deferred);
    assert_eq!(FileRunLock::peek(f.project.path()).unwrap(), Peek::Free);
    assert_eq!(
        SystemLauncher::new().group_state(&group),
        GroupState::Gone,
        "the check is left running"
    );
}

fn signed_in_with_live(live: Live) -> Fixture {
    let mut f = fixture_with(None, Some(live));
    let reply = call(
        &f,
        "POST",
        "/api/session",
        Some(&format!("{{\"code\":\"{CODE}\"}}")),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    f.token = reply
        .json()
        .get("token")
        .and_then(Json::as_str)
        .map(str::to_string);
    f
}

// ---------------------------------------------------------------------------------------------------------------
// A stop request, as an owner that looks for the marker sees it

/// Waits for the workspace lock to be free, which is a moment after the state of the run reads its end.
fn wait_for_free_lock(project: &Path) {
    let until = Instant::now() + Duration::from_secs(10);
    while FileRunLock::peek(project).unwrap() != Peek::Free {
        assert!(Instant::now() < until, "the workspace lock stayed held");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_marker_ends_a_held_run_with_the_stage_blocked_stopped() {
    let _serial = one_at_a_time();
    let held = held();
    StopMarker::request(held.f.project.path(), &held.run_id).unwrap();
    let run = wait_for_status(&held.f, &held.run_id, "halted");
    assert_eq!(run.get("exit_code").and_then(Json::as_u64), Some(1));
    let state = run_state(held.f.project.path(), &held.run_id);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::Stopped)
    );
    assert_eq!(stage_status(&state, "review"), StageStatus::Pending);
    wait_for_free_lock(held.f.project.path());
    // The events end with the stage blocked for the stop, then the end of the run.
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let kinds: Vec<String> = all.iter().map(kind_of).collect();
    assert_eq!(
        kinds[kinds.len() - 2..],
        ["write blocked", "run_finished halted"],
        "{kinds:?}"
    );
    let blocked = &all[all.len() - 2];
    assert_eq!(
        blocked.get("reason").and_then(Json::as_str),
        Some("STOPPED")
    );
    // A new run starts and goes to its end: the stop belonged to the run it was made for.
    let second = call(&held.f, "POST", "/api/run", Some(run_body()));
    assert_eq!(second.status, 202, "{}", second.body);
    let second_id = second
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    // The session of the stopped run left a reader on the pipe, and it takes a write too. A write that the new run
    // does not see is tried again, so the pipe is written until the new run has read one.
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        let reply = call(&held.f, "GET", &format!("/api/runs/{second_id}"), None);
        let run = reply.json().get("run").cloned().unwrap();
        if run.get("status").and_then(Json::as_str) == Some("passed") {
            break;
        }
        assert!(Instant::now() < until, "the new run never passed");
        use std::os::unix::fs::OpenOptionsExt;
        if let Ok(mut pipe) = fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(&held.fifo)
        {
            let _ = pipe.write_all(b"go");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_marker_ends_a_check_that_is_running_and_its_program() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_run_held_in_a_check(&f, "echo here > check-started; sleep 300 & wait");
    let group = wait_for_group(f.project.path(), &run_id);
    StopMarker::request(f.project.path(), &run_id).unwrap();
    wait_for_status(&f, &run_id, "halted");
    let state = run_state(f.project.path(), &run_id);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::Stopped)
    );
    assert_eq!(state.checks["gate"], CheckState::Deferred);
    assert_eq!(state.exit_code, Some(1));
    wait_for_free_lock(f.project.path());
    assert_eq!(SystemLauncher::new().group_state(&group), GroupState::Gone);
}

/// The owner ends the group of the child it started. The group that the state names is not read for a stop: a state
/// file is text that anything with the folder can edit, and a stop must not signal a process because a file said so.
#[test]
fn the_owner_ends_the_group_it_started_not_the_one_in_the_state() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_run_held_in_a_check(&f, "echo here > check-started; sleep 300 & wait");
    let group = wait_for_group(f.project.path(), &run_id);
    // A process of its own, in a group of its own, that is no part of the run. It is reaped when it ends, so a signal
    // that reached it would show as a group that is gone and not as a zombie that still leads it.
    let bystander = common::leaderless::Decoy::sleeping_and_reaped(&[]);
    let named = SystemLauncher::identify(bystander.pid()).expect("the bystander's group");
    assert_eq!(
        SystemLauncher::new().group_state(&named),
        GroupState::Matches
    );
    // The state now names the bystander's group in place of the check's.
    let mut store = FileRunStore::existing(f.project.path())
        .unwrap()
        .expect("a runs folder");
    let mut state = run_state(f.project.path(), &run_id);
    state.session_group = Some(named.clone());
    store.write_state(&run_id, &state.to_text()).unwrap();
    StopMarker::request(f.project.path(), &run_id).unwrap();
    wait_for_status(&f, &run_id, "halted");
    wait_for_free_lock(f.project.path());
    assert_eq!(SystemLauncher::new().group_state(&group), GroupState::Gone);
    assert_eq!(
        SystemLauncher::new().group_state(&named),
        GroupState::Matches,
        "the group that the state named was signalled"
    );
}

#[test]
fn a_marker_ends_a_live_session_with_its_whole_group() {
    let _serial = one_at_a_time();
    let f = signed_in_with_live(Live { gate: None });
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let group = wait_for_group(f.project.path(), &run_id);
    StopMarker::request(f.project.path(), &run_id).unwrap();
    wait_for_status(&f, &run_id, "halted");
    let state = run_state(f.project.path(), &run_id);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::Stopped)
    );
    assert_eq!(state.exit_code, Some(1));
    wait_for_free_lock(f.project.path());
    assert_eq!(SystemLauncher::new().group_state(&group), GroupState::Gone);
}

#[test]
fn a_marker_in_a_finished_run_folder_changes_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(first.status, 202, "{}", first.body);
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &run_id, "passed");
    wait_for_free_lock(f.project.path());
    let before = call(&f, "GET", &format!("/api/runs/{run_id}"), None).body;
    let events_before = call(&f, "GET", &events_path(&run_id, ""), None).body;
    StopMarker::request(f.project.path(), &run_id).unwrap();
    assert_eq!(
        call(&f, "GET", &format!("/api/runs/{run_id}"), None).body,
        before
    );
    assert_eq!(
        call(&f, "GET", &events_path(&run_id, ""), None).body,
        events_before
    );
    // The next run does not read the marker of the folder before it.
    let second = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(second.status, 202, "{}", second.body);
    let second_id = second
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &second_id, "passed");
}

// ---------------------------------------------------------------------------------------------------------------
// stopRun

fn stop_path(run_id: &str) -> String {
    format!("/api/runs/{run_id}/stop")
}

fn stop(f: &Fixture, run_id: &str) -> Reply {
    call(f, "POST", &stop_path(run_id), Some("{}"))
}

fn marker_of(project: &Path, run_id: &str) -> PathBuf {
    project.join(".konductor/runs").join(run_id).join("stop")
}

/// Whether anything at all is named `stop` in the run folder: a link counts, so a marker that was written is found.
fn has_marker(project: &Path, run_id: &str) -> bool {
    fs::symlink_metadata(marker_of(project, run_id)).is_ok()
}

fn assert_not_running(reply: &Reply) {
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "not_running"),
        "{}",
        reply.body
    );
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The run is not running, so there is nothing to stop.")
    );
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
fn stop_ends_a_held_run_with_the_stage_blocked_stopped() {
    let _serial = one_at_a_time();
    let held = held();
    let reply = stop(&held.f, &held.run_id);
    assert_eq!(reply.status, 202, "{}", reply.body);
    // The answer says the request is saved, and the run it shows is the one that was running.
    assert_eq!(status_of(&reply).as_deref(), Some("running"));
    assert_eq!(
        reply
            .json()
            .get("run")
            .and_then(|run| run.get("run_id"))
            .and_then(Json::as_str),
        Some(held.run_id.as_str())
    );
    let run = wait_for_status(&held.f, &held.run_id, "halted");
    assert_eq!(run.get("exit_code").and_then(Json::as_u64), Some(1));
    let state = run_state(held.f.project.path(), &held.run_id);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::Stopped)
    );
    assert_eq!(stage_status(&state, "review"), StageStatus::Pending);
    wait_for_free_lock(held.f.project.path());
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let kinds: Vec<String> = all.iter().map(kind_of).collect();
    assert_eq!(
        kinds[kinds.len() - 2..],
        ["write blocked", "run_finished halted"],
        "{kinds:?}"
    );
    assert_eq!(
        all[all.len() - 2].get("reason").and_then(Json::as_str),
        Some("STOPPED")
    );
}

#[test]
fn stop_of_a_run_that_ended_is_409_and_makes_no_marker() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let passed = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let halted = put_run(
        project,
        [
            StageStatus::Blocked(workflow_core::Reason::SessionFailed),
            StageStatus::Pending,
        ],
        RunStatus::Halted,
        false,
    );
    for run_id in [&passed, &halted] {
        assert_not_running(&stop(&f, run_id));
        assert!(!has_marker(project, run_id), "{run_id}");
    }
}

#[test]
fn a_second_stop_is_202_and_there_is_one_marker() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let first = stop(&f, &run_id);
    assert_eq!(first.status, 202, "{}", first.body);
    let second = stop(&f, &run_id);
    assert_eq!(second.status, 202, "{}", second.body);
    assert_eq!(status_of(&second).as_deref(), Some("running"));
    // A request that another program made is the same request.
    StopMarker::request(project, &run_id).unwrap();
    assert_eq!(stop(&f, &run_id).status, 202);
    let folder = project.join(".konductor/runs").join(&run_id);
    let mut names: Vec<String> = fs::read_dir(&folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(names, ["state.json", "stop"]);
    let meta = fs::symlink_metadata(marker_of(project, &run_id)).unwrap();
    assert!(meta.is_file());
    assert_eq!(meta.len(), 0);
}

#[test]
fn stop_of_a_run_whose_owner_is_gone_settles_it_and_answers_409() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = dead_run(project);
    assert_not_running(&stop(&f, &run_id));
    // The state is read from the file and not through `getRun`, which would settle the run too.
    let state = run_state(project, &run_id);
    assert_eq!(state.status, RunStatus::Halted);
    assert_eq!(
        stage_status(&state, "write"),
        StageStatus::Blocked(workflow_core::Reason::SessionFailed)
    );
    assert!(!has_marker(project, &run_id));
}

#[test]
fn stop_checks_the_body_then_the_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let unknown = "20261024-0412-zzzzz";
    for body in ["{\"a\":1}", "[]", "null", "\"x\""] {
        for id in [run_id.as_str(), unknown, "not-a-run"] {
            let reply = call(&f, "POST", &stop_path(id), Some(body));
            assert_eq!(
                (reply.status, reply.code().as_str()),
                (400, "bad_request"),
                "{body} for {id}: {}",
                reply.body
            );
        }
    }
    // With a body that is right, the run is looked at: a malformed id and one that is not a run are the same 404.
    for id in [unknown, "not-a-run", "20261024-0412-ABCDE"] {
        let reply = stop(&f, id);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (404, "not_found"),
            "{id}: {}",
            reply.body
        );
        assert_eq!(
            reply.json().get("error").and_then(Json::as_str),
            Some("There is no run with this id.")
        );
    }
    let over = call(
        &f,
        "POST",
        &stop_path(&run_id),
        Some(&"x".repeat(1_048_577)),
    );
    assert_eq!((over.status, over.code().as_str()), (413, "too_large"));
    assert!(!has_marker(project, &run_id));
}

#[test]
fn stop_needs_the_token_the_host_the_origin_a_post_and_json() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let path = stop_path(&run_id);
    let code = |reply: Reply| (reply.status, reply.code());
    let changed = |header: &'static str, value: Option<&'static str>| {
        call_with(&f, "POST", &path, Some("{}"), &move |name, v| {
            if name == header {
                value.map(str::to_string)
            } else {
                Some(v)
            }
        })
    };
    assert_eq!(
        code(changed("Host", Some("evil.example"))),
        (403, "forbidden_host".to_string())
    );
    let get = call(&f, "GET", &path, None);
    assert_eq!(get.status, 405);
    assert_eq!(get.header("allow"), Some("POST"));
    assert_eq!(
        code(changed("Origin", Some("http://evil.example"))),
        (403, "forbidden_origin".to_string())
    );
    assert_eq!(
        code(changed("Authorization", None)),
        (401, "unauthorized".to_string())
    );
    assert_eq!(
        code(changed("Content-Type", Some("text/plain"))),
        (400, "bad_request".to_string())
    );
    assert!(!has_marker(project, &run_id));
}

#[test]
fn stop_does_not_write_through_a_link() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let target = project.join("target.txt");
    fs::write(&target, "kept").unwrap();
    std::os::unix::fs::symlink(&target, marker_of(project, &run_id)).unwrap();
    let reply = stop(&f, &run_id);
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (500, "io_error"),
        "{}",
        reply.body
    );
    // The path is told from the project root, and the machine's own folders stay with the server.
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some(
            format!("Could not write the stop request at `.konductor/runs/{run_id}/stop`.")
                .as_str()
        )
    );
    assert!(
        !reply.body.contains(&*project.to_string_lossy()),
        "{}",
        reply.body
    );
    assert_eq!(fs::read_to_string(&target).unwrap(), "kept");
}

/// What the store says about a folder that it cannot read names the whole path, and none of it reaches a client.
#[test]
fn stop_answers_a_failing_store_with_the_fixed_sentence_and_no_path() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let state = project
        .join(".konductor/runs")
        .join(&run_id)
        .join("state.json");
    let elsewhere = project.join("elsewhere.json");
    fs::rename(&state, &elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &state).unwrap();
    let reply = stop(&f, &run_id);
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (500, "io_error"),
        "{}",
        reply.body
    );
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The server could not read or write its files.")
    );
    assert!(
        !reply.body.contains(&*project.to_string_lossy()),
        "{}",
        reply.body
    );
    assert!(!has_marker(project, &run_id));
}

/// A program that leads a group of its own and writes a file when it is sent `TERM`, so a test can see whether a signal
/// reached the group. Given a lock file, it holds the lock too, as the owner of a run does.
struct TermTrap {
    child: Child,
    termed: PathBuf,
    group: ProcessGroup,
}

impl TermTrap {
    fn start(dir: &Path, lock: Option<&Path>) -> TermTrap {
        use std::os::unix::process::CommandExt;
        let termed = dir.join("termed");
        let ready = dir.join("ready");
        // The sleeps give up the lock file, so that a program that outlives the shell does not keep the lock.
        let script = r#"trap 'echo termed > "$1"' TERM
if [ -n "$3" ]; then exec 9<>"$3"; flock --exclusive 9 || exit 1; fi
: > "$2"
while :; do sleep 300 9>&- & wait; done"#;
        let child = Command::new("sh")
            .arg("-c")
            .arg(script)
            .arg("sh")
            .arg(&termed)
            .arg(&ready)
            .arg(lock.map_or_else(String::new, |path| path.to_string_lossy().into_owned()))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .expect("the trap starts");
        wait_for_file(&ready);
        let group = SystemLauncher::identify(child.id()).expect("the trap leads its group");
        TermTrap {
            child,
            termed,
            group,
        }
    }

    /// Whether the group was sent `TERM` and said so, looking for `window` before it answers no.
    fn was_termed_within(&self, window: Duration) -> bool {
        let until = Instant::now() + window;
        loop {
            if self.termed.exists() {
                return true;
            }
            if Instant::now() >= until {
                return false;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for TermTrap {
    fn drop(&mut self) {
        common::leaderless::kill(self.child.id(), true);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Writes `group` as the session group in the state of the run, as a state file that names a group would.
fn name_group(project: &Path, run_id: &str, group: ProcessGroup) {
    let mut store = FileRunStore::existing(project)
        .unwrap()
        .expect("a runs folder");
    let mut state = run_state(project, run_id);
    state.session_group = Some(group);
    store.write_state(run_id, &state.to_text()).unwrap();
}

/// How long a test looks for a signal that must not come. A signal that does come is sent before the route answers.
const QUIET_WINDOW: Duration = Duration::from_millis(300);

#[test]
fn stop_never_signals_a_run_whose_lock_is_held() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let record = LockRecord {
        owner: Owner {
            pid: 1,
            started: "2026-01-01T00:00:00Z".to_string(),
        },
        run_id: run_id.clone(),
    };
    let lock = FileRunLock::new(project);
    fs::write(lock.path(), record.to_text()).unwrap();
    let scratch = TempDir::new("canvas-trap");
    let trap = TermTrap::start(scratch.path(), Some(lock.path()));
    assert!(matches!(
        FileRunLock::peek(project).unwrap(),
        Peek::Held(Some(_))
    ));
    name_group(project, &run_id, trap.group.clone());
    let launcher = || SystemLauncher::new();
    for round in 1..=2 {
        let reply = stop(&f, &run_id);
        assert_eq!(reply.status, 202, "round {round}: {}", reply.body);
        assert!(!trap.was_termed_within(QUIET_WINDOW), "round {round}");
        assert_eq!(launcher().group_state(&trap.group), GroupState::Matches);
    }
    assert!(has_marker(project, &run_id));
    assert_eq!(run_state(project, &run_id).status, RunStatus::Running);
}

#[test]
fn stop_signals_only_through_the_settle_and_its_start_time_check() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let scratch = TempDir::new("canvas-trap");
    let trap = TermTrap::start(scratch.path(), None);
    // The state names the group with another start time: the number now belongs to another process.
    let mut named = trap.group.clone();
    named.started = "linux:another".to_string();
    name_group(project, &run_id, named);
    assert_not_running(&stop(&f, &run_id));
    assert_eq!(run_state(project, &run_id).status, RunStatus::Halted);
    assert!(!trap.was_termed_within(QUIET_WINDOW));
    assert_eq!(
        SystemLauncher::new().group_state(&trap.group),
        GroupState::Matches
    );
    assert!(!has_marker(project, &run_id));
}

#[test]
fn stop_of_a_run_whose_lock_another_run_holds_is_409() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let other = OtherOwner::start(project, "20261024-0412-zzzzz");
    assert_not_running(&stop(&f, &run_id));
    drop(other);
    // A check of a finished run holds the lock too, and its record names no run.
    let verify = OtherOwner::start_with_text(
        project,
        &LockRecord::verify(Owner {
            pid: 1,
            started: "2026-01-01T00:00:00Z".to_string(),
        })
        .to_text(),
    );
    assert_not_running(&stop(&f, &run_id));
    // Neither refusal ended the run or made a marker: that run is for whoever looks at it once the lock is free.
    assert_eq!(run_state(project, &run_id).status, RunStatus::Running);
    assert!(!has_marker(project, &run_id));
    drop(verify);
}

/// A process that holds the claim file of the lock, as a start does for a moment: a peek finds the owner unknown.
fn hold_claim(project: &Path) -> OtherOwner {
    let claim = project.join(".konductor/runs").join(CLAIM_FILE);
    let child = Command::new("sh")
        .arg("-c")
        .arg("exec 9<>\"$0\"; flock --exclusive 9 && exec sleep 60")
        .arg(&claim)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("flock is installed");
    let until = Instant::now() + Duration::from_secs(10);
    while FileRunLock::peek(project).unwrap() != Peek::Held(None) {
        assert!(Instant::now() < until, "the child never took the claim");
        std::thread::sleep(Duration::from_millis(10));
    }
    OtherOwner(child)
}

#[test]
fn stop_while_the_claim_is_busy_answers_202_and_a_retry_names_the_holder() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = running_run(project);
    let busy = hold_claim(project);
    // Someone lives while the claim is taken, and a marker for a run that is gone does no harm.
    let first = stop(&f, &run_id);
    assert_eq!(first.status, 202, "{}", first.body);
    assert!(has_marker(project, &run_id));
    assert_eq!(run_state(project, &run_id).status, RunStatus::Running);
    drop(busy);
    // The claim is free and nobody holds the lock, so the run is the dead run of an owner that is gone.
    assert_not_running(&stop(&f, &run_id));
    assert_eq!(run_state(project, &run_id).status, RunStatus::Halted);
}

/// The peek that a stop makes takes the claim file for a moment, and a start in the same server that met it would be
/// refused with no run named. A start that is at work holds the lock for starts, so a stop waits for it and the two
/// never meet. The start is held at its gate while the stop is sent, and the stop is not answered until the start has
/// ended.
#[test]
fn a_stop_never_makes_a_start_fail_on_the_lock() {
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    trust(&f);
    let project = f.project.path();
    let (run_id, _owner) = foreign_run(&f);
    let (answered, answers) = mpsc::channel();
    let (started, stopped) = std::thread::scope(|scope| {
        let start = scope.spawn(|| call(&f, "POST", "/api/run", Some(run_body())));
        wait_until("the start to be at work", || {
            f.entry.entered.load(Ordering::SeqCst) == 1
        });
        let stop_while_it_works = scope.spawn(|| {
            let reply = stop(&f, &run_id);
            let _ = answered.send(());
            reply
        });
        // A stop that does not wait for the start answers within a moment, and a stop that waits is never answered
        // before the start is let go.
        assert!(
            answers.recv_timeout(Duration::from_millis(300)).is_err(),
            "the stop was answered while a start was at work"
        );
        release.send(()).unwrap();
        (start.join().unwrap(), stop_while_it_works.join().unwrap())
    });
    // The start met the lock of the run, and read its record: it was never refused with the owner unknown.
    assert_eq!(
        (started.status, started.code().as_str()),
        (409, "already_running"),
        "{}",
        started.body
    );
    assert_eq!(
        started.json().get("run_id").and_then(Json::as_str),
        Some(run_id.as_str())
    );
    assert_eq!(stopped.status, 202, "{}", stopped.body);
    assert!(has_marker(project, &run_id));
}
