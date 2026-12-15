// SPDX-License-Identifier: Apache-2.0

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::process::Command;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use workflow_core::json::Json;
use workflow_core::run::{RunStatus, StageStatus};

use crate::common::TempDir;
use crate::helpers::*;
use crate::run_helpers::*;

#[test]
fn events_are_listed_in_capabilities_and_answer_on_their_path() {
    let _serial = one_at_a_time();
    let mut f = fixture(None);
    let json = session_of(&mut f);
    let listed: Vec<&str> = json
        .get("capabilities")
        .and_then(Json::as_array)
        .unwrap()
        .iter()
        .filter_map(Json::as_str)
        .collect();
    assert!(listed.contains(&"getRunEvents"), "{listed:?}");
    let reply = call(&f, "GET", &events_path("20261024-0412-a7b3c", ""), None);
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (404, "not_found"),
        "{}",
        reply.body
    );
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("There is no run with this id.")
    );
}

#[test]
fn events_check_the_guards_in_the_order_of_the_contract() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = events_path("20261024-0412-a7b3c", "?after=x");
    let code = |reply: Reply| (reply.status, reply.code());
    // Host, then the method, then Origin, then the token, and the query last of these.
    let bad_host = call_with(&f, "GET", &path, None, &|name, v| {
        (name != "Host")
            .then_some(v)
            .or(Some("evil.example".to_string()))
    });
    assert_eq!(code(bad_host), (403, "forbidden_host".to_string()));
    let post = call(&f, "POST", &path, Some("{}"));
    assert_eq!(post.status, 405);
    assert_eq!(post.header("allow"), Some("GET"));
    let cross_site = {
        let head = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: http://evil.example\r\nAuthorization: Bearer {}\r\n\r\n",
            f.port,
            f.token.clone().unwrap()
        );
        raw(f.port, head.as_bytes())
    };
    assert_eq!(code(cross_site), (403, "forbidden_origin".to_string()));
    let no_token = call_with(&f, "GET", &path, None, &|name, v| {
        (name != "Authorization").then_some(v)
    });
    assert_eq!(code(no_token), (401, "unauthorized".to_string()));
    // With everything right, the query is checked next.
    assert_eq!(
        code(call(&f, "GET", &path, None)),
        (400, "bad_request".to_string())
    );
}

#[test]
fn events_check_the_query_then_the_run_then_after() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let unknown = "20261024-0412-a7b3c";
    // The query comes before the run.
    let reply = call(&f, "GET", &events_path(unknown, "?wait=26"), None);
    assert_eq!((reply.status, reply.code().as_str()), (400, "bad_request"));
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("`wait` is not valid.")
    );
    // Then the run, for a run that is not there and for an id that is no id.
    for id in [unknown, "not-a-run-id", "20261024-0412-A7B3C"] {
        let reply = call(&f, "GET", &events_path(id, "?after=99"), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (404, "not_found"),
            "{id}"
        );
    }
    // Then `after` against the run.
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
    );
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let past = call(&f, "GET", &events_path(&run_id, "?after=2"), None);
    assert_eq!((past.status, past.code().as_str()), (400, "bad_request"));
    assert_eq!(
        past.json().get("error").and_then(Json::as_str),
        Some("`after` is past the last event of the run.")
    );
    assert_eq!(
        call(&f, "GET", &events_path(&run_id, "?after=1"), None).status,
        200
    );
}

#[test]
fn events_refuse_an_after_or_a_wait_that_is_not_a_whole_number_in_range_or_is_given_twice() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-a7b3c";
    for query in [
        "?after=01",
        "?after=-1",
        "?after=%2B1",
        "?after=1.5",
        "?after=abc",
        "?after=",
        "?after=1e3",
        "?after=99999999999999999",
        "?after=9007199254740992",
        "?after=1&after=2",
        "?wait=26",
        "?wait=01",
        "?wait=-1",
        "?wait=x",
        "?wait=1&wait=2",
    ] {
        let reply = call(&f, "GET", &events_path(id, query), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_request"),
            "{query}"
        );
    }
    // The edges of what is valid reach the run, which is not there.
    for query in [
        "",
        "?after=0&wait=0",
        "?after=9007199254740991&wait=25&other=1",
    ] {
        let reply = call(&f, "GET", &events_path(id, query), None);
        assert_eq!(reply.status, 404, "{query}");
    }
}

#[test]
fn a_held_run_answers_at_once_with_its_running_event_and_no_more() {
    let _serial = one_at_a_time();
    let held = held();
    let reply = held.poll("");
    assert_eq!(reply.status, 200);
    let events = events_in(&reply);
    assert_eq!(events.len(), 1, "{}", reply.body);
    assert_eq!(kind_of(&events[0]), "write running");
    assert_eq!(
        events[0].get("run_id").and_then(Json::as_str),
        Some(held.run_id.as_str())
    );
    assert_eq!(
        (seq_of(&events[0]), next_of(&reply), finished_of(&reply)),
        (1, 1, false)
    );
    held.release();
}

#[test]
fn a_poll_that_waits_is_answered_when_the_held_stage_is_released() {
    let _serial = one_at_a_time();
    let held = held();
    let (port, token, id) = (held.f.port, held.token(), held.run_id.clone());
    let poll =
        std::thread::spawn(move || get_at(port, &token, &events_path(&id, "?after=1&wait=5")));
    await_waiting(&held.f, 1);
    held.release();
    let reply = poll.join().unwrap();
    let events = events_in(&reply);
    assert!(!events.is_empty(), "{}", reply.body);
    assert_eq!(seq_of(&events[0]), 2);
    assert_eq!(kind_of(&events[0]), "console write 1");
}

/// The only thing that changes while the poll waits is the hub: a console line is numbered and the log does not grow,
/// and the owner check is a minute away. A poll that does not watch the hub would answer when its wait ran out.
#[test]
fn a_waiting_poll_is_woken_by_a_new_console_line_alone() {
    let _serial = one_at_a_time();
    let held = held();
    let hub = held.f.server.as_ref().unwrap().events();
    let log = events_file(held.f.project.path(), &held.run_id);
    let length_before = fs::metadata(&log).unwrap().len();
    let (sender, receiver) = mpsc::channel();
    let (port, token, id) = (held.f.port, held.token(), held.run_id.clone());
    let poll = std::thread::spawn(move || {
        let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
    });
    await_waiting(&held.f, 1);
    hub.taps(
        &held.run_id,
        vec!["write".to_string(), "review".to_string()],
    )
    .tap("write")
    .line("a live line");
    let reply = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("the poll woke for the line");
    assert_eq!(kinds_of(&reply), ["console write 1"], "{}", reply.body);
    assert_eq!(next_of(&reply), 2);
    assert_eq!(
        fs::metadata(&log).unwrap().len(),
        length_before,
        "the log did not grow, so only the hub can have woken the poll"
    );
    held.release();
    poll.join().unwrap();
}

#[test]
fn a_wait_that_runs_out_answers_with_no_events_and_the_same_next() {
    let _serial = one_at_a_time();
    let held = held();
    let started = Instant::now();
    let reply = held.poll("?after=1&wait=1");
    assert!(
        started.elapsed() >= Duration::from_millis(900),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(
        (
            events_in(&reply).len(),
            next_of(&reply),
            finished_of(&reply)
        ),
        (0, 1, false)
    );
    held.release();
}

#[test]
fn a_poll_on_a_finished_run_answers_at_once_whatever_its_wait() {
    let _serial = one_at_a_time();
    let held = held();
    held.release();
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let last = seq_of(all.last().unwrap());
    let started = Instant::now();
    let reply = held.poll(&format!("?after={last}&wait=25"));
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(
        (
            events_in(&reply).len(),
            next_of(&reply),
            finished_of(&reply)
        ),
        (0, last, true)
    );
}

#[test]
fn a_follower_that_follows_to_the_end_reads_every_event_in_order() {
    let _serial = one_at_a_time();
    let held = held();
    held.release();
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let kinds: Vec<String> = all.iter().map(kind_of).collect();
    assert_eq!(
        kinds,
        [
            "write running",
            "console write 1",
            "console write 2",
            "write passed",
            "review running",
            "console review 1",
            "console review 2",
            "review passed",
            "run_finished passed"
        ]
    );
    // With no line dropped, the numbers are one run of the whole numbers from 1.
    let numbers: Vec<u64> = all.iter().map(seq_of).collect();
    assert_eq!(numbers, (1..=9).collect::<Vec<u64>>());
}

#[test]
fn a_follower_reads_the_lines_of_a_stage_before_run_finished() {
    let _serial = one_at_a_time();
    let held = held();
    held.release();
    let all = follow(held.f.port, &held.token(), &held.run_id);
    let text = |e: &Json| {
        e.get("text")
            .and_then(Json::as_str)
            .unwrap_or("")
            .to_string()
    };
    let lines: Vec<(String, String)> = all
        .iter()
        .filter(|e| e.get("type").and_then(Json::as_str) == Some("console"))
        .map(|e| (kind_of(e), text(e)))
        .collect();
    assert_eq!(
        lines,
        [
            (
                "console write 1".to_string(),
                "Working on the write stage.".to_string()
            ),
            (
                "console write 2".to_string(),
                "Writing the result of the write stage.".to_string()
            ),
            (
                "console review 1".to_string(),
                "Working on the review stage.".to_string()
            ),
            (
                "console review 2".to_string(),
                "Writing the result of the review stage.".to_string()
            ),
        ]
    );
    let finished_at = all
        .iter()
        .position(|e| kind_of(e).starts_with("run_finished"))
        .unwrap();
    let last_line = all
        .iter()
        .rposition(|e| kind_of(e).starts_with("console"))
        .unwrap();
    assert!(last_line < finished_at);
}

#[test]
fn the_events_of_a_run_replay_to_what_getrun_says_at_each_step() {
    let _serial = one_at_a_time();
    let held = held();
    let status_of = |held: &Held| -> BTreeMap<String, String> {
        let run = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None)
            .json()
            .get("run")
            .cloned()
            .unwrap();
        let stages = run.get("stages").cloned().unwrap();
        run.get("order")
            .and_then(Json::as_array)
            .unwrap()
            .iter()
            .filter_map(Json::as_str)
            .map(|name| {
                let status = stages
                    .get(name)
                    .and_then(|s| s.get("status"))
                    .and_then(Json::as_str);
                (name.to_string(), status.unwrap_or("").to_string())
            })
            .collect()
    };
    let replayed = |events: &[Json]| -> BTreeMap<String, String> {
        let mut map: BTreeMap<String, String> = ["write", "review"]
            .iter()
            .map(|n| (n.to_string(), "pending".to_string()))
            .collect();
        for e in events {
            if e.get("type").and_then(Json::as_str) == Some("stage_state") {
                map.insert(
                    e.get("stage").and_then(Json::as_str).unwrap().to_string(),
                    e.get("status").and_then(Json::as_str).unwrap().to_string(),
                );
            }
        }
        map
    };
    let first = events_in(&held.poll(""));
    assert_eq!(replayed(&first), status_of(&held));
    held.release();
    let all = follow(held.f.port, &held.token(), &held.run_id);
    wait_for_status(&held.f, &held.run_id, "passed");
    assert_eq!(replayed(&all), status_of(&held));
}

#[test]
fn two_polls_wait_and_the_others_are_answered_at_once() {
    let _serial = one_at_a_time();
    let held = held();
    let (sender, receiver) = mpsc::channel();
    let polls: Vec<_> = (0..5)
        .map(|_| {
            let (port, token, id, sender) = (
                held.f.port,
                held.token(),
                held.run_id.clone(),
                sender.clone(),
            );
            std::thread::spawn(move || {
                let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
            })
        })
        .collect();
    for _ in 0..3 {
        let reply = receiver
            .recv_timeout(Duration::from_secs(10))
            .expect("three answer at once");
        assert_eq!(
            (
                events_in(&reply).len(),
                next_of(&reply),
                finished_of(&reply)
            ),
            (0, 1, false)
        );
    }
    assert_eq!(held.f.server.as_ref().unwrap().waiting_polls(), 2);
    assert!(receiver.try_recv().is_err(), "a fourth poll answered");
    held.release();
    for _ in 0..2 {
        let reply = receiver
            .recv_timeout(Duration::from_secs(10))
            .expect("the two that waited");
        assert!(!events_in(&reply).is_empty());
    }
    for poll in polls {
        poll.join().unwrap();
    }
}

#[test]
fn an_honest_call_is_answered_while_two_polls_wait() {
    let _serial = one_at_a_time();
    let held = held();
    let (sender, receiver) = mpsc::channel();
    let polls: Vec<_> = (0..32)
        .map(|_| {
            let (port, token, id, sender) = (
                held.f.port,
                held.token(),
                held.run_id.clone(),
                sender.clone(),
            );
            std::thread::spawn(move || {
                let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
            })
        })
        .collect();
    for _ in 0..30 {
        let reply = receiver
            .recv_timeout(Duration::from_secs(20))
            .expect("thirty answer at once");
        assert_eq!(reply.status, 200);
    }
    assert_eq!(held.f.server.as_ref().unwrap().waiting_polls(), 2);
    let started = Instant::now();
    assert_eq!(call(&held.f, "GET", "/api/workflow", None).status, 200);
    assert_eq!(
        call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None).status,
        200
    );
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
    assert!(TcpStream::connect(("127.0.0.1", held.f.port)).is_ok());
    held.release();
    for poll in polls {
        poll.join().unwrap();
    }
}

#[test]
fn a_poll_gives_its_place_back_when_it_ends_by_answer_by_time_or_by_the_client_leaving() {
    let _serial = one_at_a_time();
    let held = held();
    // By time.
    held.poll("?after=1&wait=1");
    assert_eq!(held.f.server.as_ref().unwrap().waiting_polls(), 0);
    // By the client leaving: its socket is closed after the poll began to wait.
    let mut stream = TcpStream::connect(("127.0.0.1", held.f.port)).unwrap();
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\r\n",
        events_path(&held.run_id, "?after=1&wait=25"),
        held.f.port,
        held.token()
    );
    stream.write_all(request.as_bytes()).unwrap();
    await_waiting(&held.f, 1);
    drop(stream);
    await_waiting(&held.f, 0);
    // By an answer.
    let (port, token, id) = (held.f.port, held.token(), held.run_id.clone());
    let poll =
        std::thread::spawn(move || get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
    await_waiting(&held.f, 1);
    held.release();
    poll.join().unwrap();
    assert_eq!(held.f.server.as_ref().unwrap().waiting_polls(), 0);
    // Each place came back: two polls wait again on a new run once this one ends.
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn a_client_that_half_closes_after_its_request_still_gets_its_answer() {
    let _serial = one_at_a_time();
    let held = held();
    let mut stream = TcpStream::connect(("127.0.0.1", held.f.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\r\n",
        events_path(&held.run_id, "?after=1&wait=25"),
        held.f.port,
        held.token()
    );
    stream.write_all(request.as_bytes()).unwrap();
    stream.shutdown(std::net::Shutdown::Write).unwrap();
    let mut bytes = Vec::new();
    let _ = stream.read_to_end(&mut bytes);
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.starts_with("HTTP/1.1 200"), "{text}");
    assert!(text.contains("\"events\":[]"), "{text}");
    held.release();
}

#[test]
fn a_poll_over_a_wait_limit_is_answered_at_once_with_no_extra_header() {
    let _serial = one_at_a_time();
    let held = held();
    let polls: Vec<_> = (0..2)
        .map(|_| {
            let (port, token, id) = (held.f.port, held.token(), held.run_id.clone());
            std::thread::spawn(move || get_at(port, &token, &events_path(&id, "?after=1&wait=25")))
        })
        .collect();
    await_waiting(&held.f, 2);
    let third = held.poll("?after=1&wait=25");
    assert_eq!(third.status, 200);
    assert_eq!(
        (
            events_in(&third).len(),
            next_of(&third),
            finished_of(&third)
        ),
        (0, 1, false)
    );
    assert!(third.header("retry-after").is_none());
    held.release();
    for poll in polls {
        poll.join().unwrap();
    }
}

#[test]
fn a_poll_ends_when_the_server_stops() {
    let _serial = one_at_a_time();
    let mut held = held();
    let (sender, receiver) = mpsc::channel();
    let polls: Vec<_> = (0..2)
        .map(|_| {
            let (port, token, id, sender) = (
                held.f.port,
                held.token(),
                held.run_id.clone(),
                sender.clone(),
            );
            std::thread::spawn(move || {
                let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
            })
        })
        .collect();
    await_waiting(&held.f, 2);
    held.f.server.take().unwrap().stop(Duration::from_secs(1));
    for _ in 0..2 {
        let reply = receiver
            .recv_timeout(Duration::from_secs(10))
            .expect("a poll ended with the server");
        assert_eq!(reply.status, 200);
    }
    held.release();
    for poll in polls {
        poll.join().unwrap();
    }
}

#[test]
fn the_last_thousand_lines_are_kept_and_the_answer_skips_the_seq_of_the_rest() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-events-many");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    *f.entry.console.lock().unwrap() = Some((0..1200).map(|n| format!("line {n}")).collect());
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    release_pipe(&fifo);
    // Read from the start after the run has ended, so no line was read before the ring dropped it.
    wait_for_status(&f, &run_id, "passed");
    let all = follow(f.port, f.token.as_ref().unwrap(), &run_id);
    let lines: Vec<&Json> = all
        .iter()
        .filter(|e| kind_of(e).starts_with("console write"))
        .collect();
    // The ring holds the last 1000 lines of the run: 1200 of `write` and 2 of `review` are 1202, and 202 are gone.
    assert_eq!(lines.len(), 998);
    let all_lines = all
        .iter()
        .filter(|e| kind_of(e).starts_with("console"))
        .count();
    assert_eq!(all_lines, 1000);
    // Number 1 is `write running`, and the first 202 lines took 2 to 203.
    assert_eq!(seq_of(lines[0]), 204);
    assert_eq!(lines[0].get("n").and_then(Json::as_u64), Some(203));
    assert_eq!(
        lines[0].get("text").and_then(Json::as_str),
        Some("line 202")
    );
}

#[test]
fn a_secret_looking_value_in_a_line_is_removed_and_a_long_line_is_cut() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-events-secret");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    *f.entry.console.lock().unwrap() = Some(vec![
        "key ghp_abcdefghijklmnopqrstuvwxyz0123456789 end".to_string(),
        "word ".repeat(1900),
    ]);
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
    let all = follow(f.port, f.token.as_ref().unwrap(), &run_id);
    let text = |kind: &str| {
        all.iter()
            .find(|e| kind_of(e) == kind)
            .and_then(|e| e.get("text").and_then(Json::as_str))
            .map(str::to_string)
            .unwrap_or_else(|| panic!("no {kind}"))
    };
    assert_eq!(text("console write 1"), "key (not shown) end");
    assert_eq!(text("console write 2").len(), 8192);
}

#[test]
fn console_lines_are_gone_sixty_seconds_after_run_finished() {
    let _serial = one_at_a_time();
    let held = held();
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
    let with_lines = follow(held.f.port, &held.token(), &held.run_id);
    assert_eq!(with_lines.len(), 9);
    // At 59 seconds the lines are still kept, and at 61 they are gone and their numbers are skipped.
    held.f.clock.advance(59_000);
    assert_eq!(follow(held.f.port, &held.token(), &held.run_id).len(), 9);
    held.f.clock.advance(2_000);
    let after = follow(held.f.port, &held.token(), &held.run_id);
    let kinds: Vec<String> = after.iter().map(kind_of).collect();
    assert_eq!(
        kinds,
        [
            "write running",
            "write passed",
            "review running",
            "review passed",
            "run_finished passed"
        ]
    );
    let numbers: Vec<u64> = after.iter().map(seq_of).collect();
    assert_eq!(numbers, [1, 4, 5, 8, 9]);
}

#[test]
fn a_follower_whose_lines_are_gone_gets_an_empty_finished_answer_and_not_a_400() {
    let _serial = one_at_a_time();
    let held = held();
    // For a run that is still active, a number the run has not given out is a mistake.
    let ahead = held.poll("?after=5");
    assert_eq!((ahead.status, ahead.code().as_str()), (400, "bad_request"));
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
    follow(held.f.port, &held.token(), &held.run_id);
    held.f.clock.advance(61_000);
    // A follower that read lines which are gone is above the last stored number.
    let reply = held.poll("?after=12&wait=25");
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(
        (
            events_in(&reply).len(),
            next_of(&reply),
            finished_of(&reply)
        ),
        (0, 12, true)
    );
}

#[test]
fn an_answer_holds_at_most_one_mebibyte_of_events_and_the_rest_follows() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-events-big");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    *f.entry.console.lock().unwrap() = Some((0..200).map(|_| "word ".repeat(1600)).collect());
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
    let (mut after, mut answers, mut biggest, mut lines) = (0, 0, 0, 0);
    loop {
        let reply = get_at(
            f.port,
            f.token.as_ref().unwrap(),
            &events_path(&run_id, &format!("?after={after}&wait=5")),
        );
        answers += 1;
        biggest = biggest.max(reply.body.len());
        let events = events_in(&reply);
        lines += events
            .iter()
            .filter(|e| kind_of(e).starts_with("console write"))
            .count();
        if answers == 1 {
            assert!(!finished_of(&reply), "the first answer is only a part");
        }
        after = next_of(&reply);
        if finished_of(&reply) {
            break;
        }
    }
    assert_eq!(lines, 200);
    assert!(answers >= 2, "{answers}");
    assert!(biggest <= 1_048_576 + 16_384, "{biggest}");
}

#[test]
fn a_run_that_another_process_owns_has_stage_events_and_no_console() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let run_id = put_run(
        project,
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Running,
        true,
    );
    let _owner = OtherOwner::start(project, &run_id);
    let first = call(&f, "GET", &events_path(&run_id, ""), None);
    assert_eq!(kinds_of(&first), ["write running"]);
    // The owner goes on, writing through a store that knows no hub.
    rewrite_run(
        project,
        &run_id,
        [StageStatus::Passed, StageStatus::Running],
        RunStatus::Running,
        None,
        true,
    );
    let next = call(&f, "GET", &events_path(&run_id, "?after=1&wait=5"), None);
    assert_eq!(kinds_of(&next), ["write passed", "review running"]);
    assert!(!next.body.contains("\"console\""));
}

#[test]
fn a_run_whose_owner_died_reads_halted_with_one_blocked_and_one_run_finished() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    for _ in 0..2 {
        let reply = call(&f, "GET", &events_path(&run_id, ""), None);
        assert_eq!(
            kinds_of(&reply),
            ["write running", "write blocked", "run_finished halted"],
            "{}",
            reply.body
        );
        assert!(finished_of(&reply));
        let numbers: Vec<u64> = events_in(&reply).iter().map(seq_of).collect();
        assert_eq!(numbers, [1, 2, 3]);
    }
}

#[test]
fn a_poll_on_a_run_whose_owner_dies_ends_with_the_halt_events_before_its_wait_runs_out() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    // The lock is held by a live process, so the run reads as running.
    let owner = OtherOwner::start(f.project.path(), &run_id);
    let (sender, receiver) = mpsc::channel();
    let (port, token, id) = (f.port, f.token.clone().unwrap(), run_id.clone());
    let poll = std::thread::spawn(move || {
        let _ = sender.send(get_at(port, &token, &events_path(&id, "?after=1&wait=25")));
    });
    await_waiting(&f, 1);
    drop(owner);
    let started = Instant::now();
    let reply = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("the poll ended");
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(
        kinds_of(&reply),
        ["write blocked", "run_finished halted"],
        "{}",
        reply.body
    );
    assert!(finished_of(&reply));
    poll.join().unwrap();
}
