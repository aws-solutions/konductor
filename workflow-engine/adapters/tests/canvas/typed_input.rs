// SPDX-License-Identifier: Apache-2.0

use std::io::{Read, Write};
use std::net::TcpStream;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use workflow_core::json::{self, Json};
use workflow_core::run::{RunStatus, StageStatus};

use crate::common::TempDir;
use crate::helpers::*;
use crate::run_helpers::*;

// ---------------------------------------------------------------------------------------------------------------
// sendStageInput

fn input_path(run_id: &str, stage: &str) -> String {
    format!("/api/runs/{run_id}/stages/{stage}/input")
}

fn input_body(text: &str) -> String {
    let mut body = Json::object();
    body.insert("text", Json::str(text));
    body.compact()
}

fn send_input(f: &Fixture, run_id: &str, stage: &str, text: &str) -> Reply {
    call(
        f,
        "POST",
        &input_path(run_id, stage),
        Some(&input_body(text)),
    )
}

fn assert_code(reply: &Reply, status: u16, code: &str) {
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (status, code),
        "{}",
        reply.body
    );
}

/// The text of the one text block of a user line the stage got.
fn sent_text(line: &str) -> String {
    let value = json::parse(line).unwrap();
    value
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(Json::as_array)
        .and_then(|blocks| blocks.first())
        .and_then(|block| block.get("text"))
        .and_then(Json::as_str)
        .unwrap()
        .to_string()
}

/// A run whose first stage takes typed input and is held on a pipe.
fn typed_held(typed: Typed) -> Held {
    held_after(move |f| *f.entry.typed.lock().unwrap() = Some(typed))
}

fn typed(accepting: bool) -> Typed {
    Typed {
        accepting,
        lines: Arc::new(Mutex::new(Vec::new())),
        after_end: None,
    }
}

/// Waits until the stage `write` of the held run takes input.
fn wait_for_input_open(held: &Held) -> Json {
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        let reply = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
        let stage = reply
            .json()
            .get("run")
            .and_then(|run| run.get("stages"))
            .and_then(|stages| stages.get("write"))
            .cloned()
            .unwrap();
        if stage.get("input_open").is_some() {
            return stage;
        }
        assert!(Instant::now() < until, "input never opened: {}", reply.body);
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn typed_messages_reach_the_running_stage_in_order_as_one_turn() {
    let _serial = one_at_a_time();
    let shape = typed(true);
    let lines = Arc::clone(&shape.lines);
    let held = typed_held(shape);
    let log = held.f.server.as_ref().unwrap().capture_log();
    let stage = wait_for_input_open(&held);
    assert_eq!(stage.get("input_open"), Some(&Json::Bool(true)));
    assert_eq!(
        stage.get("input_ends_at").and_then(Json::as_str),
        Some("2100-01-01T00:00:00Z")
    );
    let reply = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    let review = reply
        .json()
        .get("run")
        .and_then(|run| run.get("stages"))
        .and_then(|stages| stages.get("review"))
        .cloned()
        .unwrap();
    assert!(review.get("input_open").is_none(), "{}", reply.body);
    let first = send_input(&held.f, &held.run_id, "write", "TYPED-MARKER-31 first");
    assert_eq!(first.status, 202, "{}", first.body);
    assert_eq!(first.body, "{\"queued\":0}");
    let second = send_input(&held.f, &held.run_id, "write", "second\nline");
    assert_eq!(second.body, "{\"queued\":1}");
    held.release();
    let run = wait_for_status(&held.f, &held.run_id, "passed");
    let write = run.get("stages").and_then(|s| s.get("write")).unwrap();
    assert!(write.get("input_open").is_none(), "{}", run.compact());
    let lines = lines.lock().unwrap().clone();
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert_eq!(sent_text(&lines[0]), "the prompt");
    assert!(
        sent_text(&lines[1]).starts_with("TYPED-MARKER-31 first\n\nsecond\nline\n\n"),
        "{}",
        lines[1]
    );
    assert!(
        !log.lock()
            .unwrap()
            .iter()
            .any(|line| line.contains("TYPED-MARKER-31")),
        "the log holds the text"
    );
    // After the stage ended, a message is refused as not running, and the answer never holds the text.
    let late = send_input(&held.f, &held.run_id, "write", "TYPED-MARKER-31 late");
    assert_code(&late, 409, "not_running");
    assert!(!late.body.contains("TYPED-MARKER-31"));
}

#[test]
fn a_stage_that_takes_no_input_is_input_off_and_shows_no_input_open() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(false));
    // The stage opens as off, so the refusal changes from not running to input off once it runs.
    let until = Instant::now() + Duration::from_secs(10);
    let reply = loop {
        let reply = send_input(&held.f, &held.run_id, "write", "hello");
        if reply.code() != "not_running" {
            break reply;
        }
        assert!(Instant::now() < until, "{}", reply.body);
        std::thread::sleep(Duration::from_millis(10));
    };
    assert_code(&reply, 409, "input_off");
    let run = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    assert!(!run.body.contains("input_open"), "{}", run.body);
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn a_message_to_a_stage_that_chose_to_end_is_stage_ending() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-input-end");
    let after_end = dir.path().join("after-end");
    assert!(Command::new("mkfifo")
        .arg(&after_end)
        .status()
        .unwrap()
        .success());
    let mut shape = typed(true);
    shape.after_end = Some(after_end.clone());
    let held = typed_held(shape);
    wait_for_input_open(&held);
    held.release();
    let until = Instant::now() + Duration::from_secs(10);
    let reply = loop {
        let reply = send_input(&held.f, &held.run_id, "write", "too late");
        if reply.status != 202 {
            break reply;
        }
        assert!(Instant::now() < until, "{}", reply.body);
    };
    assert_code(&reply, 409, "stage_ending");
    let run = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    assert!(!run.body.contains("input_open"), "{}", run.body);
    release_pipe(&after_end);
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn the_twenty_first_message_for_one_turn_is_input_limit() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(true));
    wait_for_input_open(&held);
    for n in 0..20 {
        let reply = send_input(&held.f, &held.run_id, "write", "m");
        assert_eq!(reply.body, format!("{{\"queued\":{n}}}"));
    }
    assert_code(
        &send_input(&held.f, &held.run_id, "write", "m"),
        409,
        "input_limit",
    );
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn the_body_is_checked_before_the_run_and_a_command_like_text_is_input_command() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(true));
    wait_for_input_open(&held);
    let unknown = "20261024-0412-zzzzz";
    let at_limit = "a".repeat(16 * 1024);
    let over = "a".repeat(16 * 1024 + 1);
    for id in [held.run_id.as_str(), unknown, "not-a-run"] {
        for body in [
            "{}".to_string(),
            "[]".to_string(),
            "{\"text\":1}".to_string(),
            "{\"text\":\"a\",\"more\":1}".to_string(),
            input_body(&over),
            input_body(&"é".repeat(8 * 1024 + 1)),
            input_body("a\u{0}b"),
            input_body(""),
            input_body("  \n\t"),
            input_body("\u{200b}\u{feff}"),
        ] {
            let reply = call(&held.f, "POST", &input_path(id, "write"), Some(&body));
            assert_code(&reply, 400, "bad_request");
        }
        for text in [
            "/compact",
            "  @prompt",
            "\u{feff}/x",
            "see @ONE.txt",
            "(@x)",
        ] {
            let reply = send_input(&held.f, id, "write", text);
            assert_code(&reply, 400, "input_command");
            assert_eq!(
                reply.json().get("error").and_then(Json::as_str),
                Some("A typed message may not start with `/` or hold an `@` that does not follow a letter or digit.")
            );
        }
    }
    // A body that is right is looked at no further than its run.
    for id in [unknown, "not-a-run"] {
        let reply = send_input(&held.f, id, "write", "x");
        assert_code(&reply, 404, "not_found");
        assert_eq!(
            reply.json().get("error").and_then(Json::as_str),
            Some("There is no run with this id.")
        );
    }
    let reply = send_input(&held.f, &held.run_id, "nothing", "x");
    assert_code(&reply, 404, "not_found");
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The run has no stage with this name.")
    );
    // A text of exactly 16 KiB, a mid-text slash and an `@` after a letter are messages.
    assert_eq!(
        send_input(&held.f, &held.run_id, "write", &at_limit).body,
        "{\"queued\":0}"
    );
    assert_eq!(
        send_input(&held.f, &held.run_id, "write", "a /b c@d").body,
        "{\"queued\":1}"
    );
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}

#[test]
fn an_earlier_run_never_shows_input_open_for_the_stage_of_the_run_that_runs_now() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(true));
    wait_for_input_open(&held);
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
    wait_for_free_lock(held.f.project.path());
    let next = call(&held.f, "POST", "/api/run", Some(run_body()));
    assert_eq!(next.status, 202, "{}", next.body);
    let next_id = next
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let until = Instant::now() + Duration::from_secs(10);
    while !call(&held.f, "GET", &format!("/api/runs/{next_id}"), None)
        .body
        .contains("input_open")
    {
        assert!(Instant::now() < until, "input never opened");
        std::thread::sleep(Duration::from_millis(10));
    }
    let earlier = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    assert_eq!(earlier.status, 200, "{}", earlier.body);
    assert!(!earlier.body.contains("input_open"), "{}", earlier.body);
    held.release();
    wait_for_status(&held.f, &next_id, "passed");
}

#[test]
fn a_run_that_ended_is_not_running_and_one_another_program_runs_is_not_this_server() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let passed = put_run(
        project,
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let reply = send_input(&f, &passed, "write", "x");
    assert_code(&reply, 409, "not_running");
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The stage is not running, so it takes no message.")
    );
    let (foreign, _owner) = foreign_run(&f);
    let reply = send_input(&f, &foreign, "write", "x");
    assert_code(&reply, 403, "not_this_server");
    let run = call(&f, "GET", &format!("/api/runs/{foreign}"), None);
    assert!(!run.body.contains("input_open"), "{}", run.body);
}

#[test]
fn a_stage_on_the_fake_harness_opens_no_input_and_is_not_running() {
    let _serial = one_at_a_time();
    let held = held();
    let reply = send_input(&held.f, &held.run_id, "write", "x");
    assert_code(&reply, 409, "not_running");
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("The stage is not running, so it takes no message.")
    );
    let run = call(&held.f, "GET", &format!("/api/runs/{}", held.run_id), None);
    assert!(!run.body.contains("input_open"), "{}", run.body);
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}

/// Sends `head` with no body bytes and gives the answer, or `None` when the server is still waiting for the body.
fn answer_to_head(port: u16, head: &str) -> Option<Reply> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_millis(1500)))
        .unwrap();
    stream.write_all(head.as_bytes()).unwrap();
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => bytes.extend_from_slice(&chunk[..n]),
            Err(_) if bytes.is_empty() => return None,
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head
        .split(' ')
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    Some(Reply {
        status,
        headers: Vec::new(),
        body: body.to_string(),
    })
}

#[test]
fn every_guard_refuses_an_input_before_its_body_is_read() {
    let _serial = one_at_a_time();
    let held = typed_held(typed(true));
    wait_for_input_open(&held);
    let port = held.f.port;
    let token = held.token();
    let path = input_path(&held.run_id, "write");
    let head = |host: &str, origin: Option<&str>, auth: bool, kind: &str, length: usize| {
        let mut head = format!("POST {path} HTTP/1.1\r\nHost: {host}\r\n");
        if let Some(origin) = origin {
            head.push_str(&format!("Origin: {origin}\r\n"));
        }
        if auth {
            head.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
        head.push_str(&format!(
            "Content-Type: {kind}\r\nContent-Length: {length}\r\n\r\n"
        ));
        head
    };
    let own_host = format!("127.0.0.1:{port}");
    let own_origin = format!("http://127.0.0.1:{port}");
    let json_type = "application/json";
    // A head that passes every guard waits for its body, so an answer to the others came before any body was read.
    assert!(
        answer_to_head(
            port,
            &head(&own_host, Some(&own_origin), true, json_type, 20)
        )
        .is_none(),
        "the server answered a good head before its body"
    );
    let rebound = format!("evil.example:{port}");
    let cases = [
        (
            head(&rebound, Some(&own_origin), true, json_type, 20),
            403,
            "forbidden_host",
        ),
        (
            head(&own_host, None, true, json_type, 20),
            403,
            "forbidden_origin",
        ),
        (
            head(&own_host, Some("http://evil.example"), true, json_type, 20),
            403,
            "forbidden_origin",
        ),
        (
            head(&own_host, Some(&own_origin), false, json_type, 20),
            401,
            "unauthorized",
        ),
        (
            head(&own_host, Some(&own_origin), true, "text/plain", 20),
            400,
            "bad_request",
        ),
        (
            head(&own_host, Some(&own_origin), true, json_type, 1_048_577),
            413,
            "too_large",
        ),
    ];
    for (head, status, code) in cases {
        let reply = answer_to_head(port, &head)
            .unwrap_or_else(|| panic!("no answer before the body: {head}"));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (status, code),
            "{head}"
        );
    }
    let get = call(&held.f, "GET", &path, None);
    assert_eq!(get.status, 405);
    assert_eq!(get.header("allow"), Some("POST"));
    // Nothing reached the stage.
    assert_eq!(
        send_input(&held.f, &held.run_id, "write", "x").body,
        "{\"queued\":0}"
    );
    held.release();
    wait_for_status(&held.f, &held.run_id, "passed");
}
