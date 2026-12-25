// SPDX-License-Identifier: Apache-2.0
//! A build with the gate keys runs a gate in a run that `flow view` started: the run waits, the answer route takes the
//! answer of a person, and the gate writes the files that it declares and goes on.
#![cfg(feature = "preview-slice-5")]

use std::fs;

use workflow_core::json::Json;

use crate::helpers::*;
use crate::run_helpers::*;

use workflow_core::run::{RunStatus, StageStatus};

const REVIEW: &str = "format: konductor/1
version: 0.1.0
name: hello
intent:
  outcome: Do it.
stages:
  - name: write
    agent: k-developer
  - name: approve
    outcome: The change is read.
    human_review: Look at it.
    outputs: { note: NOTE.md }
  - name: review
    agent: k-quality-assurance
";

const INPUT: &str = "format: konductor/1
version: 0.1.0
name: hello
intent:
  outcome: Do it.
stages:
  - name: scope
    human_input: Which part should it touch?
    outputs: { area: AREA.md, limit: LIMIT.md }
  - name: review
    agent: k-quality-assurance
";

const SECRET: &str = "CANARY-5j-8c41d2";

/// Starts a run of `text` and waits until its gate waits. Gives the run id.
fn start_at_gate(f: &Fixture, text: &str) -> String {
    write_root(f, text);
    trust(f);
    let started = call(f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(f, &run_id, "waiting");
    run_id
}

fn answer(f: &Fixture, run_id: &str, stage: &str, body: &str) -> Reply {
    call(
        f,
        "POST",
        &format!("/api/runs/{run_id}/stages/{stage}/answer"),
        Some(body),
    )
}

fn run_of(f: &Fixture, run_id: &str) -> Json {
    call(f, "GET", &format!("/api/runs/{run_id}"), None)
        .json()
        .get("run")
        .cloned()
        .unwrap()
}

fn stage_of(run: &Json, stage: &str) -> Json {
    run.get("stages")
        .and_then(|stages| stages.get(stage))
        .cloned()
        .unwrap()
}

fn text_of(value: &Json, key: &str) -> Option<String> {
    value.get(key).and_then(Json::as_str).map(str::to_string)
}

fn code_of(reply: &Reply) -> (u16, String) {
    (reply.status, reply.code())
}

#[test]
fn a_gate_file_is_checked_saved_read_and_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let mut body = Json::object();
    body.insert("text", Json::str(REVIEW));
    let checked = call(&f, "POST", "/api/validate", Some(&body.compact()));
    assert_eq!(checked.status, 200, "{}", checked.body);
    assert_eq!(
        checked
            .json()
            .get("summary")
            .and_then(|summary| summary.get("valid")),
        Some(&Json::Bool(true))
    );
    let hash = hash_of(&f);
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(REVIEW, Some(&hash))),
    );
    assert_eq!(saved.status, 200, "{}", saved.body);
    let read = call(&f, "GET", "/api/workflow", None);
    assert_eq!(read.status, 200, "{}", read.body);
    let stages = read
        .json()
        .get("view")
        .and_then(|view| view.get("stages"))
        .and_then(Json::as_array)
        .unwrap()
        .to_vec();
    assert_eq!(text_of(&stages[1], "kind").as_deref(), Some("human_review"));
    assert_eq!(
        text_of(&stages[1], "human_review").as_deref(),
        Some("Look at it.")
    );
    trust(&f);
    let started = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
}

#[test]
fn a_waiting_gate_shows_what_its_form_draws_from() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    let run = run_of(&f, &run_id);
    assert_eq!(text_of(&run, "status").as_deref(), Some("waiting"));
    assert_eq!(run.get("exit_code"), Some(&Json::Null));
    assert_eq!(
        text_of(&stage_of(&run, "write"), "kind").as_deref(),
        Some("agent")
    );
    let gate = stage_of(&run, "approve");
    assert_eq!(text_of(&gate, "kind").as_deref(), Some("human_review"));
    assert_eq!(text_of(&gate, "status").as_deref(), Some("waiting"));
    assert_eq!(gate.get("answer_open"), Some(&Json::Bool(true)));
    assert_eq!(
        text_of(&gate, "instruction").as_deref(),
        Some("Look at it.")
    );
    assert_eq!(
        text_of(&gate, "outcome").as_deref(),
        Some("The change is read.")
    );
    assert_eq!(text_of(&gate, "note_path").as_deref(), Some("NOTE.md"));
    assert!(text_of(&gate, "wait_ends_at").is_some_and(|at| at.ends_with('Z')));
    let later = stage_of(&run, "review");
    assert_eq!(text_of(&later, "kind").as_deref(), Some("agent"));
    assert_eq!(text_of(&later, "status").as_deref(), Some("pending"));
    // The list, the output of a gate and a typed message read the waiting run as the contract says.
    let list = call(&f, "GET", "/api/runs", None).json();
    let first = list
        .get("runs")
        .and_then(Json::as_array)
        .and_then(|runs| runs.first())
        .cloned()
        .unwrap();
    assert_eq!(text_of(&first, "status").as_deref(), Some("waiting"));
    let output = call(
        &f,
        "GET",
        &format!("/api/runs/{run_id}/stages/approve/output"),
        None,
    );
    assert_eq!(code_of(&output), (404, "no_output".to_string()));
    let typed = call(
        &f,
        "POST",
        &format!("/api/runs/{run_id}/stages/approve/input"),
        Some("{\"text\":\"hello\"}"),
    );
    assert_eq!(code_of(&typed), (409, "not_running".to_string()));
}

#[test]
fn an_input_gate_shows_its_questions_in_file_order() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, INPUT);
    let gate = stage_of(&run_of(&f, &run_id), "scope");
    assert_eq!(text_of(&gate, "kind").as_deref(), Some("human_input"));
    let questions = gate.get("questions").and_then(Json::as_array).unwrap();
    let names: Vec<_> = questions
        .iter()
        .map(|q| (text_of(q, "name").unwrap(), text_of(q, "path").unwrap()))
        .collect();
    assert_eq!(
        names,
        [
            ("area".to_string(), "AREA.md".to_string()),
            ("limit".to_string(), "LIMIT.md".to_string())
        ]
    );
    assert!(gate.get("note_path").is_none());
}

#[test]
fn approve_writes_the_note_passes_the_gate_and_the_run_goes_on() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    let reply = answer(
        &f,
        &run_id,
        "approve",
        &format!("{{\"decision\":\"approve\",\"note\":\"{SECRET}\"}}"),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    let gate = stage_of(&reply.json().get("run").cloned().unwrap(), "approve");
    assert_eq!(text_of(&gate, "status").as_deref(), Some("passed"));
    assert!(gate.get("answer_open").is_none());
    assert_eq!(
        fs::read_to_string(f.project.path().join("NOTE.md")).unwrap(),
        format!("{SECRET}\n")
    );
    let run = wait_for_status(&f, &run_id, "passed");
    // The text is in the file and in no state, event or list of the run.
    let everything = format!(
        "{}{}{}{}",
        run.compact(),
        call(&f, "GET", &format!("/api/runs/{run_id}/events"), None).body,
        call(&f, "GET", "/api/runs", None).body,
        fs::read_to_string(
            f.project
                .path()
                .join(".konductor/runs")
                .join(&run_id)
                .join("state.json")
        )
        .unwrap()
    );
    assert!(!everything.contains(SECRET), "{everything}");
    // The gate took one answer, so a second is late.
    let late = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&late), (409, "not_waiting".to_string()));
}

#[test]
fn reject_blocks_the_gate_with_rejected_and_halts_the_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    let reply = answer(&f, &run_id, "approve", "{\"decision\":\"reject\"}");
    assert_eq!(reply.status, 200, "{}", reply.body);
    let run = wait_for_status(&f, &run_id, "halted");
    let gate = stage_of(&run, "approve");
    assert_eq!(text_of(&gate, "reason").as_deref(), Some("REJECTED"));
    assert_eq!(
        text_of(&gate, "detail").as_deref(),
        Some("Rejected by a person.")
    );
    assert_eq!(
        text_of(&stage_of(&run, "review"), "status").as_deref(),
        Some("pending")
    );
    // The note file is written on reject too, empty when no note was typed.
    assert_eq!(
        fs::read_to_string(f.project.path().join("NOTE.md")).unwrap(),
        ""
    );
}

#[test]
fn an_input_gate_writes_each_answer_to_its_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, INPUT);
    let reply = answer(
        &f,
        &run_id,
        "scope",
        "{\"answers\":{\"area\":\"The command line.\",\"limit\":\"\"}}",
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    wait_for_status(&f, &run_id, "passed");
    assert_eq!(
        fs::read_to_string(f.project.path().join("AREA.md")).unwrap(),
        "The command line.\n"
    );
    // An empty text is an answer, and its file is empty.
    assert_eq!(
        fs::read_to_string(f.project.path().join("LIMIT.md")).unwrap(),
        ""
    );
}

#[test]
fn a_refused_answer_is_422_writes_no_file_and_the_gate_keeps_waiting() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, INPUT);
    let long = "x".repeat(2049);
    for body in [
        "{\"answers\":{\"area\":\"a\"}}".to_string(),
        "{\"answers\":{\"area\":\"a\",\"limit\":\"b\",\"extra\":\"c\"}}".to_string(),
        "{\"answers\":{\"area\":\"a\",\"other\":\"b\"}}".to_string(),
        "{\"answers\":{\"area\":\"a\\u001b[31m\",\"limit\":\"b\"}}".to_string(),
        "{\"answers\":{\"area\":\"a\\u202eb\",\"limit\":\"b\"}}".to_string(),
        format!("{{\"answers\":{{\"area\":\"{long}\",\"limit\":\"b\"}}}}"),
    ] {
        let reply = answer(&f, &run_id, "scope", &body);
        assert_eq!(code_of(&reply), (422, "bad_answer".to_string()), "{body}");
        assert!(!reply.body.contains('\u{1b}'));
    }
    assert!(!f.project.path().join("AREA.md").exists());
    assert!(!f.project.path().join("LIMIT.md").exists());
    assert_eq!(
        text_of(&stage_of(&run_of(&f, &run_id), "scope"), "status").as_deref(),
        Some("waiting")
    );
    // A tab, a line feed and a joiner are fine.
    let good = answer(
        &f,
        &run_id,
        "scope",
        "{\"answers\":{\"area\":\"tab\\tand\\nline\\u200dok\",\"limit\":\"b\"}}",
    );
    assert_eq!(good.status, 200, "{}", good.body);
}

#[test]
fn a_decision_other_than_approve_or_reject_and_a_note_with_no_path_are_422() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let no_note = REVIEW.replace("    outputs: { note: NOTE.md }\n", "");
    let run_id = start_at_gate(&f, &no_note);
    for body in [
        "{\"decision\":\"maybe\"}",
        "{\"decision\":\"approve\",\"note\":\"x\"}",
    ] {
        let reply = answer(&f, &run_id, "approve", body);
        assert_eq!(code_of(&reply), (422, "bad_answer".to_string()), "{body}");
    }
    let good = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
    assert_eq!(good.status, 200, "{}", good.body);
}

#[test]
fn the_checks_come_in_the_order_of_the_contract() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    // The body first: neither shape, both, an unknown key, a value of another type, a note with the input shape.
    for body in [
        "{}",
        "[]",
        "{\"decision\":\"approve\",\"answers\":{\"a\":\"b\"}}",
        "{\"decision\":\"approve\",\"extra\":1}",
        "{\"decision\":1}",
        "{\"answers\":[]}",
        "{\"answers\":{\"a\":1}}",
        "{\"note\":\"x\"}",
        "{\"decision\":\"approve\",\"note\":1}",
        "{\"decision\":\"approve\",\"note\":\"lone \\ud800 surrogate\"}",
    ] {
        let reply = answer(&f, &run_id, "approve", body);
        assert_eq!(code_of(&reply), (400, "bad_request".to_string()), "{body}");
        let missing = answer(&f, "20260101-0000-zzzzz", "approve", body);
        assert_eq!(
            code_of(&missing),
            (400, "bad_request".to_string()),
            "{body}"
        );
    }
    // Then the run and the stage.
    let good = "{\"decision\":\"approve\"}";
    assert_eq!(
        code_of(&answer(&f, "20260101-0000-zzzzz", "approve", good)),
        (404, "not_found".to_string())
    );
    assert_eq!(
        code_of(&answer(&f, "nope", "approve", good)),
        (404, "not_found".to_string())
    );
    assert_eq!(
        code_of(&answer(&f, &run_id, "nope", good)),
        (404, "not_found".to_string())
    );
    // Then whether the stage waits: a stage that is no gate, and one that has not started.
    for stage in ["write", "review"] {
        assert_eq!(
            code_of(&answer(&f, &run_id, stage, good)),
            (409, "not_waiting".to_string()),
            "{stage}"
        );
    }
    // Then the shape of the gate's kind.
    let other = answer(&f, &run_id, "approve", "{\"answers\":{\"area\":\"x\"}}");
    assert_eq!(code_of(&other), (400, "bad_request".to_string()));
    // None of it answered the gate.
    assert_eq!(
        text_of(&stage_of(&run_of(&f, &run_id), "approve"), "status").as_deref(),
        Some("waiting")
    );
}

#[test]
fn a_body_over_the_limit_is_refused_before_it_is_read() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    let body = format!(
        "{{\"decision\":\"approve\",\"note\":\"{}\"}}",
        "x".repeat(300 * 1024)
    );
    let reply = answer(&f, &run_id, "approve", &body);
    assert_eq!(code_of(&reply), (413, "too_large".to_string()));
    assert_eq!(
        text_of(&stage_of(&run_of(&f, &run_id), "approve"), "status").as_deref(),
        Some("waiting")
    );
}

#[test]
fn the_route_asks_for_the_token_its_own_host_and_origin_and_a_post() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    let path = format!("/api/runs/{run_id}/stages/approve/answer");
    let body = "{\"decision\":\"approve\"}";
    let no_token = call_at(f.port, None, "POST", &path, Some(body), &|_, v| Some(v));
    assert_eq!(code_of(&no_token), (401, "unauthorized".to_string()));
    let wrong_token = call_at(
        f.port,
        Some("not-the-token"),
        "POST",
        &path,
        Some(body),
        &|_, v| Some(v),
    );
    assert_eq!(code_of(&wrong_token), (401, "unauthorized".to_string()));
    let wrong_host = call_with(&f, "POST", &path, Some(body), &|name, value| {
        Some(if name == "Host" {
            format!("example.com:{}", f.port)
        } else {
            value
        })
    });
    assert_eq!(code_of(&wrong_host), (403, "forbidden_host".to_string()));
    let wrong_origin = call_with(&f, "POST", &path, Some(body), &|name, value| {
        Some(if name == "Origin" {
            "http://example.com".to_string()
        } else {
            value
        })
    });
    assert_eq!(
        code_of(&wrong_origin),
        (403, "forbidden_origin".to_string())
    );
    let no_origin_site = call_with(&f, "POST", &path, Some(body), &|name, value| {
        if name == "Origin" {
            Some("null".to_string())
        } else {
            Some(value)
        }
    });
    assert_eq!(
        code_of(&no_origin_site),
        (403, "forbidden_origin".to_string())
    );
    let get = call(&f, "GET", &path, None);
    assert_eq!(code_of(&get), (405, "method_not_allowed".to_string()));
    assert_eq!(
        get.headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("allow"))
            .map(|(_, value)| value.as_str()),
        Some("POST")
    );
    // None of the refused calls answered the gate, and the files did not change.
    assert_eq!(
        text_of(&stage_of(&run_of(&f, &run_id), "approve"), "status").as_deref(),
        Some("waiting")
    );
    assert!(!f.project.path().join("NOTE.md").exists());
}

#[test]
fn an_answer_names_no_path_so_none_from_the_body_reaches_the_file_system() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, INPUT);
    // A question name that is a path is no question, and no file is made for it.
    let reply = answer(
        &f,
        &run_id,
        "scope",
        "{\"answers\":{\"../ESCAPE.md\":\"x\",\"area\":\"a\",\"limit\":\"b\"}}",
    );
    assert_eq!(code_of(&reply), (422, "bad_answer".to_string()));
    let parent = f.project.path().parent().unwrap();
    assert!(!parent.join("ESCAPE.md").exists());
    assert!(!f.project.path().join("ESCAPE.md").exists());
    assert!(!f.project.path().join("AREA.md").exists());
}

#[test]
fn a_stop_ends_the_wait_and_a_late_answer_is_409_and_writes_no_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    let stopped = call(&f, "POST", &format!("/api/runs/{run_id}/stop"), Some("{}"));
    assert_eq!(stopped.status, 202, "{}", stopped.body);
    // The stop marker is there before the run has left the gate, so the route leaves no answer for the runner: it is 409.
    // An answer that is left first and met by a stop before the runner takes it is the case of
    // `a_stop_that_lands_while_an_answer_is_in_flight_wins_over_it` in `canvas/answers.rs`.
    let at_once = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&at_once), (409, "not_waiting".to_string()));
    let run = wait_for_status(&f, &run_id, "halted");
    assert_eq!(
        text_of(&stage_of(&run, "approve"), "reason").as_deref(),
        Some("STOPPED")
    );
    let late = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&late), (409, "not_waiting".to_string()));
    assert!(!f.project.path().join("NOTE.md").exists());
}

#[test]
fn a_run_that_another_program_started_is_403_for_an_answer() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Waiting],
        RunStatus::Waiting,
        false,
    );
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let reply = answer(&f, &run_id, "review", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&reply), (403, "not_this_server".to_string()));
    // The 403 comes before the 409 for a stage that does not wait.
    let other = answer(&f, &run_id, "write", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&other), (403, "not_this_server".to_string()));
}

#[test]
fn a_run_that_ended_answers_409_whoever_started_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let reply = answer(&f, &run_id, "review", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&reply), (409, "not_waiting".to_string()));
}

// ---------------------------------------------------------------------------------------------------------------
// A run whose kept copy cannot be used reads its gates from the saved file, when that file is the one the run hashed

fn kept_copy(f: &Fixture, run_id: &str) -> std::path::PathBuf {
    f.project
        .path()
        .join(".konductor/runs")
        .join(run_id)
        .join("workflow.yml")
}

fn saved_file(f: &Fixture) -> std::path::PathBuf {
    f.project.path().join(".konductor/workflows/hello.yml")
}

/// Ends the wait, so the run does not outlive the test.
fn stop(f: &Fixture, run_id: &str) {
    let stopped = call(f, "POST", &format!("/api/runs/{run_id}/stop"), Some("{}"));
    assert_eq!(stopped.status, 202, "{}", stopped.body);
    wait_for_status(f, run_id, "halted");
}

/// What a read gives the waiting gate once the saved file is `saved` (a file that is gone when `None`) and the kept copy
/// is gone: the kind, whether the form is open and the instruction.
fn gate_without_copy(
    saved: Option<&dyn Fn(&Fixture)>,
) -> (
    Fixture,
    String,
    Option<String>,
    Option<bool>,
    Option<String>,
) {
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    fs::remove_file(kept_copy(&f, &run_id)).unwrap();
    match saved {
        Some(change) => change(&f),
        None => fs::remove_file(saved_file(&f)).unwrap(),
    }
    let gate = stage_of(&run_of(&f, &run_id), "approve");
    let open = match gate.get("answer_open") {
        Some(Json::Bool(open)) => Some(*open),
        _ => None,
    };
    (
        f,
        run_id,
        text_of(&gate, "kind"),
        open,
        text_of(&gate, "instruction"),
    )
}

#[test]
fn a_saved_file_that_hashes_to_the_run_gives_the_gate_when_the_copy_is_gone_and_takes_the_answer() {
    let _serial = one_at_a_time();
    let (f, run_id, kind, open, instruction) = gate_without_copy(Some(&|_| {}));
    assert_eq!(kind.as_deref(), Some("human_review"));
    assert_eq!(open, Some(true));
    assert_eq!(instruction.as_deref(), Some("Look at it."));
    let taken = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
    assert_eq!(taken.status, 200, "{}", taken.body);
    wait_for_status(&f, &run_id, "passed");
}

#[test]
fn a_kept_copy_that_does_not_hash_to_the_run_gives_way_to_a_saved_file_that_does() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    fs::write(
        kept_copy(&f, &run_id),
        REVIEW.replace("Look at it.", "Something else."),
    )
    .unwrap();
    let gate = stage_of(&run_of(&f, &run_id), "approve");
    assert_eq!(
        text_of(&gate, "instruction").as_deref(),
        Some("Look at it.")
    );
    stop(&f, &run_id);
}

#[test]
fn a_saved_file_that_does_not_hash_to_the_run_gives_no_gate_and_no_answer_is_taken() {
    let _serial = one_at_a_time();
    let (f, run_id, kind, open, instruction) = gate_without_copy(Some(&|f| {
        fs::write(
            saved_file(f),
            REVIEW.replace("Look at it.", "Look at something else."),
        )
        .unwrap();
    }));
    assert_eq!(kind.as_deref(), Some("unknown"));
    assert_eq!(open, Some(false));
    assert_eq!(instruction, None);
    let refused = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&refused), (409, "gate_unverified".to_string()));
    assert!(!f.project.path().join("NOTE.md").exists());
    // The gate still waits, and the run is still the run it was.
    assert_eq!(
        text_of(&stage_of(&run_of(&f, &run_id), "approve"), "status").as_deref(),
        Some("waiting")
    );
    stop(&f, &run_id);
}

#[test]
fn a_saved_file_that_is_a_link_gives_no_gate_though_what_it_points_at_hashes_to_the_run() {
    let _serial = one_at_a_time();
    let (f, run_id, kind, open, instruction) = gate_without_copy(Some(&|f| {
        let elsewhere = f.project.path().join("elsewhere.yml");
        fs::rename(saved_file(f), &elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, saved_file(f)).unwrap();
    }));
    assert_eq!(kind.as_deref(), Some("unknown"));
    assert_eq!(open, Some(false));
    assert_eq!(instruction, None);
    let refused = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&refused), (409, "gate_unverified".to_string()));
    stop(&f, &run_id);
}

#[test]
fn a_saved_file_that_is_gone_gives_no_gate_and_no_answer_is_taken() {
    let _serial = one_at_a_time();
    let (f, run_id, kind, open, instruction) = gate_without_copy(None);
    assert_eq!(kind.as_deref(), Some("unknown"));
    assert_eq!(open, Some(false));
    assert_eq!(instruction, None);
    let refused = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&refused), (409, "gate_unverified".to_string()));
    // A stage that is not waiting is not made `unknown`: the other stages read as agent stages, as they did.
    assert_eq!(
        text_of(&stage_of(&run_of(&f, &run_id), "review"), "kind").as_deref(),
        Some("agent")
    );
    stop(&f, &run_id);
}

/// Rewrites what the state of the run records, as a state from another build would.
fn record(f: &Fixture, run_id: &str, change: impl FnOnce(&mut workflow_core::run::Run)) {
    let state = f
        .project
        .path()
        .join(".konductor/runs")
        .join(run_id)
        .join("state.json");
    let mut run = workflow_core::run::Run::from_text(&fs::read_to_string(&state).unwrap()).unwrap();
    change(&mut run);
    fs::write(&state, run.to_text()).unwrap();
}

#[test]
fn what_the_state_records_decides_whether_the_saved_file_may_give_the_gate() {
    let _serial = one_at_a_time();
    // The copy is gone in every row. `gate` is whether the saved file, which hashes to the run, gives the gate.
    type Change = fn(&mut workflow_core::run::Run);
    let rows: [(&str, Change, bool); 4] = [
        ("a place of this build", |_| {}, true),
        ("no place, so a bare name", |run| run.scope = None, true),
        ("no hash", |run| run.workflow_hash = None, false),
        (
            "a place a later build wrote",
            |run| run.scope = Some("elsewhere".to_string()),
            false,
        ),
    ];
    for (label, change, gate) in rows {
        let f = signed_in();
        let run_id = start_at_gate(&f, REVIEW);
        fs::remove_file(kept_copy(&f, &run_id)).unwrap();
        record(&f, &run_id, change);
        let seen = stage_of(&run_of(&f, &run_id), "approve");
        assert_eq!(
            text_of(&seen, "kind").as_deref(),
            Some(if gate { "human_review" } else { "unknown" }),
            "{label}"
        );
        let reply = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
        if gate {
            assert_eq!(reply.status, 200, "{label}: {}", reply.body);
            wait_for_status(&f, &run_id, "passed");
        } else {
            assert_eq!(
                code_of(&reply),
                (409, "gate_unverified".to_string()),
                "{label}"
            );
            stop(&f, &run_id);
        }
    }
}

#[test]
fn a_saved_file_that_is_a_folder_gives_no_gate() {
    let _serial = one_at_a_time();
    let (f, run_id, kind, open, _) = gate_without_copy(Some(&|f| {
        fs::remove_file(saved_file(f)).unwrap();
        fs::create_dir(saved_file(f)).unwrap();
    }));
    assert_eq!(kind.as_deref(), Some("unknown"));
    assert_eq!(open, Some(false));
    stop(&f, &run_id);
}

#[test]
fn a_kept_copy_is_used_for_a_run_that_recorded_no_hash() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    record(&f, &run_id, |run| run.workflow_hash = None);
    let gate = stage_of(&run_of(&f, &run_id), "approve");
    assert_eq!(text_of(&gate, "kind").as_deref(), Some("human_review"));
    stop(&f, &run_id);
}

#[test]
fn a_kept_copy_that_does_not_name_the_waiting_stage_a_gate_reads_as_unknown_and_takes_no_answer() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    // The run recorded no hash, so its copy is taken as it is, and this copy has an agent stage where the gate waits.
    record(&f, &run_id, |run| run.workflow_hash = None);
    fs::write(
        kept_copy(&f, &run_id),
        REVIEW.replace(
            "    outcome: The change is read.\n    human_review: Look at it.\n    outputs: { note: NOTE.md }\n",
            "    agent: k-developer\n",
        ),
    )
    .unwrap();
    let gate = stage_of(&run_of(&f, &run_id), "approve");
    assert_eq!(text_of(&gate, "kind").as_deref(), Some("unknown"));
    assert_eq!(gate.get("answer_open"), Some(&Json::Bool(false)));
    assert!(gate.get("instruction").is_none());
    assert!(text_of(&gate, "wait_ends_at").is_some_and(|at| at.ends_with('Z')));
    let refused = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&refused), (409, "gate_unverified".to_string()));
    stop(&f, &run_id);
}

#[test]
fn a_saved_file_that_is_a_pipe_gives_no_gate_and_is_not_waited_on() {
    let _serial = one_at_a_time();
    let (f, run_id, kind, open, _) = gate_without_copy(Some(&|f| {
        fs::remove_file(saved_file(f)).unwrap();
        assert!(std::process::Command::new("mkfifo")
            .arg(saved_file(f))
            .status()
            .unwrap()
            .success());
    }));
    assert_eq!(kind.as_deref(), Some("unknown"));
    assert_eq!(open, Some(false));
    stop(&f, &run_id);
}

#[test]
fn a_state_whose_workflow_is_not_a_name_gives_no_gate_though_a_file_there_hashes_to_the_run() {
    let _serial = one_at_a_time();
    for named in ["sub/hello", "../hello", "hello.yml"] {
        let f = signed_in();
        let run_id = start_at_gate(&f, REVIEW);
        fs::remove_file(kept_copy(&f, &run_id)).unwrap();
        // A file at the place that the name would reach, with the bytes the run hashed, so that only the name stops it.
        let reached = f
            .project
            .path()
            .join(".konductor/workflows")
            .join(match named {
                "sub/hello" => "sub/hello.yml",
                "../hello" => "../hello.yml",
                _ => "hello.yml.yml",
            });
        fs::create_dir_all(reached.parent().unwrap()).unwrap();
        fs::write(&reached, REVIEW).unwrap();
        record(&f, &run_id, |run| run.workflow = named.to_string());
        let gate = stage_of(&run_of(&f, &run_id), "approve");
        assert_eq!(
            text_of(&gate, "kind").as_deref(),
            Some("unknown"),
            "{named}"
        );
        let refused = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
        assert_eq!(
            code_of(&refused),
            (409, "gate_unverified".to_string()),
            "{named}"
        );
        record(&f, &run_id, |run| run.workflow = "hello".to_string());
        stop(&f, &run_id);
    }
}

#[test]
fn a_gate_that_waits_on_a_later_pass_of_a_loop_is_given_by_the_saved_file() {
    let _serial = one_at_a_time();
    const LOOP: &str = "format: konductor/1
version: 0.1.0
name: hello
intent:
  outcome: Do it.
stages:
  - name: write
    agent: k-developer
  - name: approve
    outcome: The change is read.
    human_review: Look at it.
    on_fail: write
    max_iterations: 2
";
    let f = signed_in();
    let run_id = start_at_gate(&f, LOOP);
    let rejected = answer(&f, &run_id, "approve", "{\"decision\":\"reject\"}");
    assert_eq!(rejected.status, 200, "{}", rejected.body);
    // The run goes back to `write` and comes to the gate again, on pass 2.
    let again = (0..600)
        .find_map(|_| {
            let gate = stage_of(&run_of(&f, &run_id), "approve");
            let second = text_of(&gate, "status").as_deref() == Some("waiting")
                && matches!(gate.get("iteration"), Some(Json::Number(2)));
            std::thread::sleep(std::time::Duration::from_millis(100));
            second.then_some(gate)
        })
        .expect("the gate waits again on pass 2");
    assert_eq!(text_of(&again, "kind").as_deref(), Some("human_review"));
    fs::remove_file(kept_copy(&f, &run_id)).unwrap();
    let gate = stage_of(&run_of(&f, &run_id), "approve");
    assert_eq!(text_of(&gate, "kind").as_deref(), Some("human_review"));
    assert_eq!(gate.get("answer_open"), Some(&Json::Bool(true)));
    stop(&f, &run_id);
}

#[test]
fn the_gate_is_checked_after_the_stage_waits_and_before_the_shape_of_the_body() {
    let _serial = one_at_a_time();
    let (f, run_id, kind, _, _) = gate_without_copy(None);
    assert_eq!(kind.as_deref(), Some("unknown"));
    // A stage that does not wait is 409 `not_waiting`, not `gate_unverified`.
    let not_waiting = answer(&f, &run_id, "write", "{\"decision\":\"approve\"}");
    assert_eq!(code_of(&not_waiting), (409, "not_waiting".to_string()));
    // A body of the wrong shape for the gate is `gate_unverified` before it is `bad_request`.
    let wrong_shape = answer(&f, &run_id, "approve", "{\"answers\":{}}");
    assert_eq!(code_of(&wrong_shape), (409, "gate_unverified".to_string()));
    // A body that has neither shape is refused first, as the contract orders it.
    let neither = answer(&f, &run_id, "approve", "{}");
    assert_eq!(code_of(&neither), (400, "bad_request".to_string()));
    stop(&f, &run_id);
}

#[test]
fn the_log_of_a_gate_that_waited_needs_no_workflow_because_the_state_keeps_when_its_wait_ends() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = start_at_gate(&f, REVIEW);
    let rejected = answer(&f, &run_id, "approve", "{\"decision\":\"reject\"}");
    assert_eq!(rejected.status, 200, "{}", rejected.body);
    wait_for_status(&f, &run_id, "halted");
    // The log of the ended run is lost, as a crash between the state and the log leaves it, and so is every workflow
    // that could name the gate: the kept copy is gone, and so is the saved file.
    let folder = f.project.path().join(".konductor/runs").join(&run_id);
    fs::remove_file(folder.join("events.jsonl")).unwrap();
    fs::remove_file(kept_copy(&f, &run_id)).unwrap();
    fs::remove_file(saved_file(&f)).unwrap();
    let events = call(&f, "GET", &format!("/api/runs/{run_id}/events"), None).json();
    let of_gate: Vec<Json> = events
        .get("events")
        .and_then(Json::as_array)
        .unwrap()
        .iter()
        .filter(|event| text_of(event, "stage").as_deref() == Some("approve"))
        .cloned()
        .collect();
    // The `waiting` event comes back, with the end of the wait that the state kept, and the gate logs no `running`.
    let statuses: Vec<_> = of_gate
        .iter()
        .map(|event| text_of(event, "status").unwrap_or_default())
        .collect();
    assert_eq!(statuses, ["waiting", "blocked"], "{of_gate:?}");
    assert!(text_of(&of_gate[0], "wait_ends_at").is_some_and(|at| at.ends_with('Z')));
}

#[test]
fn a_kept_copy_that_does_not_hash_to_the_run_gives_no_gate_when_the_saved_file_is_gone_or_does_not_hash_either(
) {
    let _serial = one_at_a_time();
    type Change = fn(&Fixture);
    let rows: [(&str, Change); 2] = [
        ("the saved file is gone", |f| {
            fs::remove_file(saved_file(f)).unwrap();
        }),
        ("the saved file hashes to nothing the run has", |f| {
            fs::write(saved_file(f), REVIEW.replace("Look at it.", "Another.")).unwrap();
        }),
    ];
    for (label, change) in rows {
        let f = signed_in();
        let run_id = start_at_gate(&f, REVIEW);
        fs::write(
            kept_copy(&f, &run_id),
            REVIEW.replace("Look at it.", "Something else."),
        )
        .unwrap();
        change(&f);
        let gate = stage_of(&run_of(&f, &run_id), "approve");
        assert_eq!(
            text_of(&gate, "kind").as_deref(),
            Some("unknown"),
            "{label}"
        );
        assert_eq!(gate.get("answer_open"), Some(&Json::Bool(false)), "{label}");
        let refused = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
        assert_eq!(
            code_of(&refused),
            (409, "gate_unverified".to_string()),
            "{label}"
        );
        stop(&f, &run_id);
    }
}

#[test]
fn only_the_place_the_run_recorded_may_give_the_gate() {
    let _serial = one_at_a_time();
    // (what the state records, whether a project file hashes to the run, whether a user file does, whether a gate shows)
    let rows: [(&str, &str, bool, bool, bool); 5] = [
        ("a user place and its file", "user", false, true, true),
        (
            "a user place and only a project file",
            "user",
            true,
            false,
            false,
        ),
        (
            "a project place and only a user file",
            "project",
            false,
            true,
            false,
        ),
        (
            "a shipped place and only a project file",
            "shipped",
            true,
            false,
            false,
        ),
        (
            "a shipped place and only a user file",
            "shipped",
            false,
            true,
            false,
        ),
    ];
    for (label, place, project_file, user_file, gate) in rows {
        let f = signed_in();
        let run_id = start_at_gate(&f, REVIEW);
        fs::remove_file(kept_copy(&f, &run_id)).unwrap();
        if !project_file {
            fs::remove_file(saved_file(&f)).unwrap();
        }
        if user_file {
            let folder = f.home.path().join(".konductor/workflows");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("hello.yml"), REVIEW).unwrap();
        }
        record(&f, &run_id, |run| run.scope = Some(place.to_string()));
        let seen = stage_of(&run_of(&f, &run_id), "approve");
        assert_eq!(
            text_of(&seen, "kind").as_deref(),
            Some(if gate { "human_review" } else { "unknown" }),
            "{label}"
        );
        let reply = answer(&f, &run_id, "approve", "{\"decision\":\"approve\"}");
        if gate {
            assert_eq!(reply.status, 200, "{label}: {}", reply.body);
            wait_for_status(&f, &run_id, "passed");
        } else {
            assert_eq!(
                code_of(&reply),
                (409, "gate_unverified".to_string()),
                "{label}"
            );
            stop(&f, &run_id);
        }
    }
}
