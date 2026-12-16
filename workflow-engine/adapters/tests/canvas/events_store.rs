// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use workflow_adapters::run_events::test_hooks;
use workflow_adapters::EventSink;
use workflow_adapters::FileRunStore;
use workflow_core::json::Json;
use workflow_core::ports::{LockRecord, Owner, RunStore};
use workflow_core::run::{Run, RunStatus, StageStatus};

use crate::common::TempDir;
use crate::helpers::*;
use crate::run_helpers::*;

#[test]
fn a_poll_does_not_block_on_a_slow_sweep() {
    let _serial = one_at_a_time();
    let (gate, gate_rx) = mpsc::channel();
    let mut f = build_fixture(None, None, Some(Arc::new(Mutex::new(gate_rx))));
    let _open = OpenOnDrop(gate.clone());
    sign_in(&mut f);
    let (entered_tx, entered_rx) = mpsc::channel();
    *f.entry.start_entered.lock().unwrap() = Some(entered_tx);
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let (sender, receiver) = mpsc::channel();
    let (port, token, id) = (f.port, f.token.clone().unwrap(), run_id.clone());
    let poll = std::thread::spawn(move || {
        let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=1")));
    });
    await_waiting(&f, 1);
    // A start is at its gate, holding the lock that a sweep holds.
    let (port, token) = (f.port, f.token.clone().unwrap());
    let start = std::thread::spawn(move || {
        let head = format!(
            "POST /api/run HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nContent-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{}",
            run_body().len(),
            run_body()
        );
        raw(port, head.as_bytes())
    });
    entered_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the start reached its gate");
    // The poll still ends at its own deadline while the start is held.
    let reply = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("the poll ended at its deadline");
    assert_eq!(reply.status, 200);
    assert_eq!(events_in(&reply).len(), 0);
    gate.send(()).unwrap();
    start.join().unwrap();
    poll.join().unwrap();
}

/// A start sits at its gate holding the lock `starts`, and a poll that looks for the first time still answers: it is not
/// held up by a start or a sweep, for a run that is running and for a finished run whose log is behind its state.
#[test]
fn the_first_look_of_a_poll_does_not_wait_for_a_start() {
    let _serial = one_at_a_time();
    let (gate, gate_rx) = mpsc::channel();
    let mut f = build_fixture(None, None, Some(Arc::new(Mutex::new(gate_rx))));
    let _open = OpenOnDrop(gate.clone());
    sign_in(&mut f);
    let (entered_tx, entered_rx) = mpsc::channel();
    *f.entry.start_entered.lock().unwrap() = Some(entered_tx);
    let live = dead_run(f.project.path());
    let behind = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let owner = OtherOwner::start(f.project.path(), &live);
    let (port, token) = (f.port, f.token.clone().unwrap());
    let start = std::thread::spawn(move || {
        let head = format!(
            "POST /api/run HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nContent-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n{}",
            run_body().len(),
            run_body()
        );
        raw(port, head.as_bytes())
    });
    entered_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the start reached its gate");
    // The run is running, and its state is served as it is. A call that waits for the start ends with no answer.
    let running = call(&f, "GET", &events_path(&live, "?after=1"), None);
    assert_eq!(running.status, 200, "{}", running.body);
    assert_eq!(
        (events_in(&running).len(), finished_of(&running)),
        (0, false)
    );
    // The log is behind the state and cannot be completed now: what is there is served, and the run is not finished.
    let late = call(&f, "GET", &events_path(&behind, ""), None);
    assert_eq!(late.status, 200, "{}", late.body);
    assert_eq!((events_in(&late).len(), finished_of(&late)), (0, false));
    gate.send(()).unwrap();
    start.join().unwrap();
    drop(owner);
}

/// A poll that waits for a run that another process owns still wakes when that process appends to the log. Nothing else
/// wakes it here: the hub has heard of nothing and the check of the owner is an hour away.
#[test]
fn a_poll_is_woken_by_the_log_growing_and_by_nothing_else() {
    let _serial = one_at_a_time();
    let mut f = build_fixture_checking(None, None, None, Duration::from_secs(3600));
    sign_in(&mut f);
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let (sender, receiver) = mpsc::channel();
    let (port, token, id) = (f.port, f.token.clone().unwrap(), run_id.clone());
    let poll = std::thread::spawn(move || {
        let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
    });
    await_waiting(&f, 1);
    rewrite_run(
        f.project.path(),
        &run_id,
        [StageStatus::Passed, StageStatus::Running],
        RunStatus::Running,
        None,
        true,
    );
    let reply = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("the poll woke when the log grew");
    assert_eq!(
        kinds_of(&reply),
        ["write passed", "review running"],
        "{}",
        reply.body
    );
    poll.join().unwrap();
}

/// A line that follows a number that is not yet in the log is held back with all that follows it. A stored event is
/// reserved its number before it is appended, so a line takes the number after it, and a reader must not answer past
/// the event that is still on its way.
#[test]
fn a_line_that_follows_a_number_not_yet_in_the_log_is_held_back() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let hub = f.server.as_ref().unwrap().events();
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    hub.published(&run_id, 1, Some(0));
    let taps = hub.taps(&run_id, vec!["write".to_string(), "review".to_string()]);
    taps.tap("write").line("one");
    // The store has the number 3 and has not appended the event yet, and a line comes after it.
    assert_eq!(hub.reserve(&run_id, 1), 3);
    taps.tap("write").line("two");
    let reply = call(&f, "GET", &events_path(&run_id, "?after=1"), None);
    assert_eq!(kinds_of(&reply), ["console write 1"], "{}", reply.body);
    assert_eq!(next_of(&reply), 2);
    // A number just below the oldest line is held back the same way: the event 2 is chosen, not written, and the
    // first line of the run takes 3, so a follower must not be given 3 and miss 2.
    let other = dead_run(f.project.path());
    hub.published(&other, 1, Some(0));
    assert_eq!(hub.reserve(&other, 1), 2);
    hub.taps(&other, vec!["write".to_string(), "review".to_string()])
        .tap("write")
        .line("late");
    let reply = call(&f, "GET", &events_path(&other, "?after=1"), None);
    assert_eq!(events_in(&reply).len(), 0, "{}", reply.body);
    assert_eq!(next_of(&reply), 1);
}

/// A poll that waits looks at the hub on every tick and must not copy the ring of lines to do it, and a reader that has
/// all that the hub gave out does not copy it either.
#[test]
fn a_poll_that_waits_does_not_copy_the_ring() {
    let _serial = one_at_a_time();
    let held = held();
    let hub = held.f.server.as_ref().unwrap().events();
    let before = test_hooks::ring_copies(&hub);
    // A full second of ticks, at ten milliseconds each.
    let reply = held.poll("?after=1&wait=1");
    assert_eq!((events_in(&reply).len(), next_of(&reply)), (0, 1));
    assert_eq!(test_hooks::ring_copies(&hub), before);
    held.release();
}

/// A poll over a wait limit that has nothing new is answered from the counters of the hub and the waits: a log that
/// cannot be read does not change that, so the answer takes no read of the log, no lock of `starts` and no copy.
#[test]
fn a_poll_over_a_wait_limit_is_answered_from_counters_alone() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let mut f = build_fixture_checking(None, None, None, Duration::from_secs(3600));
    sign_in(&mut f);
    let hub = f.server.as_ref().unwrap().events();
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    hub.published(&run_id, 1, Some(0));
    let (sender, receiver) = mpsc::channel();
    let polls: Vec<_> = (0..2)
        .map(|_| {
            let (port, token, id, sender) = (
                f.port,
                f.token.clone().unwrap(),
                run_id.clone(),
                sender.clone(),
            );
            std::thread::spawn(move || {
                let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
            })
        })
        .collect();
    await_waiting(&f, 2);
    let log = events_file(f.project.path(), &run_id);
    fs::set_permissions(&log, fs::Permissions::from_mode(0o000)).unwrap();
    // A user who can read anyway (root) cannot make the log unreadable: nothing to test then.
    if fs::read(&log).is_ok() {
        fs::set_permissions(&log, fs::Permissions::from_mode(0o600)).unwrap();
        f.server.take().unwrap().stop(Duration::from_secs(1));
        for poll in polls {
            poll.join().unwrap();
        }
        return;
    }
    let copies = test_hooks::ring_copies(&hub);
    let third = call(&f, "GET", &events_path(&run_id, "?after=1&wait=25"), None);
    fs::set_permissions(&log, fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(third.status, 200, "{}", third.body);
    assert_eq!(
        (
            events_in(&third).len(),
            next_of(&third),
            finished_of(&third)
        ),
        (0, 1, false)
    );
    assert_eq!(test_hooks::ring_copies(&hub), copies);
    f.server.take().unwrap().stop(Duration::from_secs(1));
    for poll in polls {
        poll.join().unwrap();
    }
    drop(receiver);
}

/// The over-limit answer for a run that the hub knows nothing of, as one of another process, takes the full look and is
/// still answered at once.
#[test]
fn a_poll_over_a_wait_limit_for_a_run_of_another_process_is_answered_at_once() {
    let _serial = one_at_a_time();
    let mut f = build_fixture_checking(None, None, None, Duration::from_secs(3600));
    sign_in(&mut f);
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let polls: Vec<_> = (0..2)
        .map(|_| {
            let (port, token, id) = (f.port, f.token.clone().unwrap(), run_id.clone());
            std::thread::spawn(move || get_at(port, &token, &events_path(&id, "?after=1&wait=25")))
        })
        .collect();
    await_waiting(&f, 2);
    let asked = Instant::now();
    let third = call(&f, "GET", &events_path(&run_id, "?after=1&wait=25"), None);
    assert!(
        asked.elapsed() < Duration::from_secs(5),
        "{:?}",
        asked.elapsed()
    );
    assert_eq!(third.status, 200, "{}", third.body);
    assert_eq!((events_in(&third).len(), next_of(&third)), (0, 1));
    assert_eq!(f.server.as_ref().unwrap().waiting_polls(), 2);
    f.server.take().unwrap().stop(Duration::from_secs(1));
    for poll in polls {
        poll.join().unwrap();
    }
}

/// A finished run whose log cannot be completed because its folder cannot be written is served as it is, as `getRun`
/// serves it: 200, what the log holds, and not finished.
#[test]
fn a_run_folder_that_cannot_be_written_serves_what_is_there_and_not_finished() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let folder = project.join(".konductor/runs").join(&run_id);
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
    // A user who can write anyway (root) cannot make the folder unwritable: nothing to test then.
    let probe = folder.join("probe");
    if fs::write(&probe, "x").is_ok() {
        fs::remove_file(&probe).unwrap();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        return;
    }
    let events = call(&f, "GET", &events_path(&run_id, ""), None);
    let run = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(run.status, 200, "{}", run.body);
    assert_eq!(events.status, 200, "{}", events.body);
    assert_eq!((events_in(&events).len(), finished_of(&events)), (0, false));
}

#[test]
fn a_finished_run_with_no_events_file_gets_its_events_back_from_its_state() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let reply = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(
        kinds_of(&reply),
        [
            "write running",
            "write passed",
            "review running",
            "review passed",
            "run_finished passed"
        ]
    );
    assert!(finished_of(&reply));
}

#[test]
fn a_finished_run_is_healed_only_when_the_workspace_lock_is_free() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    // Another run holds the lock: this one is served as it is and is not written to.
    let other = OtherOwner::start(project, "20261024-0412-yyyyy");
    let held_by_other = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(kinds_of(&held_by_other), Vec::<String>::new());
    assert!(!finished_of(&held_by_other));
    assert!(!events_file(project, &run_id).exists());
    drop(other);
    // The lock of the run itself is skipped too: its owner is finishing.
    let own = OtherOwner::start(project, &run_id);
    assert!(!finished_of(&call(
        &f,
        "GET",
        &events_path(&run_id, ""),
        None
    )));
    assert!(!events_file(project, &run_id).exists());
    drop(own);
    let free = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(kinds_of(&free).len(), 5);
    assert!(finished_of(&free));
}

#[test]
fn a_finished_run_answers_not_finished_until_the_server_can_complete_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
    );
    // The run ended, and the log was not completed: a crash between the two writes.
    rewrite_run(
        project,
        &run_id,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        None,
        false,
    );
    let other = OtherOwner::start(project, "20261024-0412-yyyyy");
    // The run is not running, so a poll has nothing to wait for, whatever its `wait`: it is answered at once with
    // `finished` false, and a client that sees that asks again after its back-off.
    let behind = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(kinds_of(&behind), ["write running"]);
    assert!(!finished_of(&behind));
    // A poll that has read all there is: nothing in the log is above its `after`, and it must not wait for 25 seconds.
    let asked = Instant::now();
    let caught_up = call(&f, "GET", &events_path(&run_id, "?after=1&wait=25"), None);
    assert!(
        asked.elapsed() < Duration::from_secs(5),
        "{:?}",
        asked.elapsed()
    );
    assert_eq!((events_in(&caught_up).len(), next_of(&caught_up)), (0, 1));
    assert!(!finished_of(&caught_up));
    drop(other);
    let done = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(
        kinds_of(&done).last().map(String::as_str),
        Some("run_finished passed")
    );
    assert!(finished_of(&done));
}

#[test]
fn the_events_of_a_run_are_the_same_after_the_server_restarts_and_the_numbers_go_on() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-events-restart");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let mut f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
    let before = follow(f.port, f.token.as_ref().unwrap(), &run_id);
    restart(&mut f);
    let after = follow(f.port, f.token.as_ref().unwrap(), &run_id);
    let stored = |events: &[Json]| -> Vec<(u64, String)> {
        events
            .iter()
            .filter(|e| !kind_of(e).starts_with("console"))
            .map(|e| (seq_of(e), kind_of(e)))
            .collect()
    };
    assert_eq!(stored(&after), stored(&before));
    assert!(after.iter().all(|e| !kind_of(e).starts_with("console")));
    // A run that was left running is ended after the restart, and its numbers follow the file.
    let left = dead_run(f.project.path());
    let reply = call(&f, "GET", &events_path(&left, ""), None);
    let numbers: Vec<u64> = events_in(&reply).iter().map(seq_of).collect();
    assert_eq!(numbers, [1, 2, 3]);
    assert_eq!(
        kinds_of(&reply),
        ["write running", "write blocked", "run_finished halted"]
    );
}

/// A check of what a run owns holds the workspace lock for a moment, and says so with `"kind":"verify"` in the record,
/// and an empty `run_id`, as `flow verify` writes it: the text here is the one `LockRecord::verify` gives. A reader
/// must not read it as the owner of a run: it ends no run, completes no log and writes no event while the lock is
/// held, and does both once it is free.
#[test]
fn a_verify_lock_is_not_the_owner_of_a_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let dead = dead_run(project);
    let finished = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let record = LockRecord::verify(Owner {
        pid: 1,
        started: "2026-01-01T00:00:00Z".to_string(),
    })
    .to_text();
    assert!(record.contains("\"kind\":\"verify\""), "{record}");
    let verify = OtherOwner::start_with_text(project, &record);
    // The run that was left running keeps what it has, and is not ended by a reader.
    let still = call(&f, "GET", &events_path(&dead, ""), None);
    assert_eq!(kinds_of(&still), ["write running"]);
    assert!(!finished_of(&still));
    let state = call(&f, "GET", &format!("/api/runs/{dead}"), None);
    assert_eq!(
        state
            .json()
            .get("run")
            .and_then(|r| r.get("status"))
            .and_then(Json::as_str),
        Some("running")
    );
    // The run that ended is served from its log, which is not completed.
    let behind = call(&f, "GET", &events_path(&finished, ""), None);
    assert_eq!(kinds_of(&behind), Vec::<String>::new());
    assert!(!events_file(project, &finished).exists());
    // Nothing was written for either run.
    assert_eq!(
        fs::read_to_string(events_file(project, &dead))
            .unwrap()
            .lines()
            .count(),
        1
    );
    drop(verify);
    let ended = call(&f, "GET", &events_path(&dead, ""), None);
    assert_eq!(
        kinds_of(&ended),
        ["write running", "write blocked", "run_finished halted"]
    );
    assert_eq!(
        kinds_of(&call(&f, "GET", &events_path(&finished, ""), None)).len(),
        5
    );
}

/// A start is refused while a verify holds the lock, in words with no `run_id`, and so is a new file: a verify record has
/// no id, and an empty one would not be a run id.
#[test]
fn a_new_file_is_refused_while_a_verify_holds_the_lock_with_no_run_id() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let record = LockRecord::verify(Owner {
        pid: 1,
        started: "2026-01-01T00:00:00Z".to_string(),
    })
    .to_text();
    let verify = OtherOwner::start_with_text(project, &record);
    let refused = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "already_running")
    );
    assert!(refused.json().get("run_id").is_none(), "{}", refused.body);
    assert!(!project_workflows(&f).join("fresh.yml").exists());
    drop(verify);
    assert_eq!(create(&f, "fresh", &text_named("fresh")).status, 200);
}

#[test]
fn events_are_not_given_for_a_run_whose_folder_is_a_link() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = dead_run(project);
    let runs = project.join(".konductor/runs");
    fs::rename(runs.join(&run_id), runs.join("elsewhere")).unwrap();
    std::os::unix::fs::symlink(runs.join("elsewhere"), runs.join(&run_id)).unwrap();
    let reply = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (404, "not_found"));
}

#[test]
fn an_unreadable_events_file_is_a_500_io_error_without_a_path() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    fs::create_dir(events_file(project, &run_id)).unwrap();
    let reply = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(
        !reply.body.contains(project.to_str().unwrap()),
        "{}",
        reply.body
    );
}

#[test]
fn a_reader_never_skips_a_stored_event_appended_between_its_two_reads() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let hub = f.server.as_ref().unwrap().events();
    let run_id = put_run_with(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
        Some(hub.clone()),
    );
    let _owner = OtherOwner::start(project, &run_id);
    // The store stops after it has appended an event and before it tells the hub.
    let (entered_tx, entered_rx) = mpsc::channel();
    let (proceed_tx, proceed_rx) = mpsc::channel::<()>();
    let (entered_tx, proceed_rx) = (Mutex::new(entered_tx), Mutex::new(proceed_rx));
    let first = AtomicBool::new(true);
    test_hooks::set_publish_hook(
        &hub,
        Some(Arc::new(move || {
            if first.swap(false, Ordering::SeqCst) {
                let _ = entered_tx.lock().unwrap().send(());
                let _ = proceed_rx.lock().unwrap().recv();
            }
        })),
    );
    let (project_path, hub_for_writer, id) = (project.to_path_buf(), hub.clone(), run_id.clone());
    let writer = std::thread::spawn(move || {
        rewrite_run(
            &project_path,
            &id,
            [StageStatus::Passed, StageStatus::Running],
            RunStatus::Running,
            Some(hub_for_writer),
            true,
        );
    });
    entered_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the store reached the hook");
    // The file holds event 2 and the hub has not heard of it, so a reader answers up to what the hub covers.
    let during = call(&f, "GET", &events_path(&run_id, "?after=1"), None);
    assert_eq!(
        (events_in(&during).len(), next_of(&during)),
        (0, 1),
        "{}",
        during.body
    );
    proceed_tx.send(()).unwrap();
    writer.join().unwrap();
    let after = call(&f, "GET", &events_path(&run_id, "?after=1"), None);
    assert_eq!(kinds_of(&after), ["write passed", "review running"]);
}

/// A line that arrives while a stored event is appended and not yet published is numbered above that event. The hub's
/// highest number then jumps past the event, and a reader that read in that window must still give the event, the line
/// and the event that follows, each once and in order, with a cursor that never passes one it has not given.
#[test]
fn a_line_that_arrives_before_a_stored_event_is_published_does_not_make_a_reader_skip_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let hub = f.server.as_ref().unwrap().events();
    let run_id = put_run_with(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
        Some(hub.clone()),
    );
    let _owner = OtherOwner::start(project, &run_id);
    let (entered_tx, entered_rx) = mpsc::channel();
    let (proceed_tx, proceed_rx) = mpsc::channel::<()>();
    let (entered_tx, proceed_rx) = (Mutex::new(entered_tx), Mutex::new(proceed_rx));
    let first = AtomicBool::new(true);
    test_hooks::set_publish_hook(
        &hub,
        Some(Arc::new(move || {
            if first.swap(false, Ordering::SeqCst) {
                let _ = entered_tx.lock().unwrap().send(());
                let _ = proceed_rx.lock().unwrap().recv();
            }
        })),
    );
    let (project_path, hub_for_writer, id) = (project.to_path_buf(), hub.clone(), run_id.clone());
    let writer = std::thread::spawn(move || {
        rewrite_run(
            &project_path,
            &id,
            [StageStatus::Passed, StageStatus::Running],
            RunStatus::Running,
            Some(hub_for_writer),
            true,
        );
    });
    entered_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the store reached the hook");
    // The file holds event 2 and the hub has not published it. A line of the running stage takes the number 3.
    hub.taps(&run_id, vec!["write".to_string(), "review".to_string()])
        .tap("write")
        .line("a line in the window");
    assert_eq!(hub.snapshot(&run_id).high_water, 3);
    let during = call(&f, "GET", &events_path(&run_id, "?after=1"), None);
    assert_eq!(
        kinds_of(&during),
        ["write passed", "console write 1"],
        "{}",
        during.body
    );
    assert_eq!(next_of(&during), 3);
    proceed_tx.send(()).unwrap();
    writer.join().unwrap();
    // Asking from the cursor it was given, a follower gets the event that came after the line, and nothing twice.
    let after = call(&f, "GET", &events_path(&run_id, "?after=3"), None);
    assert_eq!(kinds_of(&after), ["review running"], "{}", after.body);
    assert_eq!(next_of(&after), 4);
}

#[test]
fn a_store_with_the_hub_numbers_a_halt_above_the_lines_and_one_without_does_not() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let hub = f.server.as_ref().unwrap().events();
    let run_id = dead_run(project);
    // The run was started by this server: the hub heard of its first event and was given two lines.
    hub.published(&run_id, 1, Some(0));
    let taps = hub.taps(&run_id, vec!["write".to_string(), "review".to_string()]);
    taps.tap("write").line("one");
    taps.tap("write").line("two");
    // The owner is gone, and the read that ends the run writes through the store of the server.
    assert_eq!(
        call(&f, "GET", &format!("/api/runs/{run_id}"), None).status,
        200
    );
    let numbers: Vec<u64> = FileRunStore::existing(project)
        .unwrap()
        .unwrap()
        .read_events(&run_id)
        .unwrap()
        .iter()
        .map(|e| e.seq)
        .collect();
    assert_eq!(numbers, [1, 4, 5]);
    // A store with no hub numbers from the file alone.
    let other = dead_run(project);
    let mut bare = FileRunStore::existing(project).unwrap().unwrap();
    let mut state = Run::from_text(&bare.read_state(&other).unwrap().unwrap()).unwrap();
    state.stages[0].status = StageStatus::Passed;
    bare.write_state(&other, &state.to_text()).unwrap();
    let numbers: Vec<u64> = bare
        .read_events(&other)
        .unwrap()
        .iter()
        .map(|e| e.seq)
        .collect();
    assert_eq!(numbers, [1, 2]);
}
