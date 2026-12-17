// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::process::Command;
use std::sync::atomic::Ordering;

use workflow_core::json::Json;

use crate::common::TempDir;
use crate::helpers::*;
use crate::run_helpers::*;

/// The shape of the params is part of the body, so it is checked before the file is read: with no file, a param that is
/// not a string is still `bad_request` and not `not_found`.
#[test]
fn a_param_that_is_not_a_string_is_refused_before_the_file_is_read() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::remove_file(f.project.path().join(".konductor/workflows/hello.yml")).unwrap();
    let body = "{\"params\":{\"goal\":\"a\",\"other\":5}}";
    assert_eq!(
        call(&f, "POST", "/api/run", Some(body)).code(),
        "bad_request"
    );
}

fn run_params(params: &str) -> String {
    format!("{{\"params\":{{{params}}}}}")
}

#[test]
fn startrun_does_not_echo_an_undeclared_param_name_that_may_be_a_secret() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let secret = "abcdefghijkl1mnop";
    let reply = call(
        &f,
        "POST",
        "/api/run",
        Some(&run_params(&format!("\"goal\":\"g\",\"{secret}\":\"v\""))),
    );
    assert_eq!((reply.status, reply.code().as_str()), (422, "bad_params"));
    assert!(!reply.body.contains(secret), "{}", reply.body);
    assert!(reply.body.contains("(not shown)"), "{}", reply.body);
    // A plain name is shown, and a value never is.
    let reply = call(
        &f,
        "POST",
        "/api/run",
        Some(&run_params("\"goal\":\"g\",\"topic\":\"the-value\"")),
    );
    assert!(reply.body.contains("`topic`"), "{}", reply.body);
    assert!(!reply.body.contains("the-value"), "{}", reply.body);
}

#[test]
fn startrun_checks_the_params_in_the_order_of_the_contract() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    let long = "y".repeat(65_537);
    let undeclared = run_params("\"goal\":\"g\",\"topic\":\"v\"");
    let too_long = run_params(&format!("\"goal\":\"g\",\"topic\":\"{long}\""));
    let bad_name = run_params("\"goal\":\"g\",\"Topic\":\"v\"");
    let nul = run_params("\"goal\":\"g\",\"topic\":\"a\\u0000b\"");
    let goal_nul = run_params("\"goal\":\"a\\u0000b\"");
    let at_limit = run_params(&format!(
        "\"goal\":\"g\",\"topic\":\"{}\"",
        "😀".repeat(65_536)
    ));
    // Each value is judged on its own before the file is read: with no file these are still `bad_params`.
    fs::remove_file(&path).unwrap();
    for body in [&too_long, &bad_name, &nul, &goal_nul] {
        let reply = call(&f, "POST", "/api/run", Some(body));
        assert_eq!(reply.code(), "bad_params", "{}", &body[..40]);
    }
    // The declaration needs the file, so with no file the answer is `not_found`, and with a bad file it is
    // `invalid_workflow`.
    for body in [&undeclared, &at_limit] {
        assert_eq!(call(&f, "POST", "/api/run", Some(body)).code(), "not_found");
    }
    fs::write(&path, "not: [valid").unwrap();
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&undeclared)).code(),
        "invalid_workflow"
    );
    // With a good file the declaration comes before trust.
    fs::write(&path, HELLO).unwrap();
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&undeclared)).code(),
        "bad_params"
    );
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "trust_required"
    );
}

#[test]
fn startrun_takes_the_declared_params_and_refuses_the_rest_in_the_contract_order() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-params-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    write_root(&f, NEEDS_TOPIC);
    let goal = "\"goal\":\"g\"";
    // The declaration comes before trust, and nothing is trusted yet.
    let missing = call(&f, "POST", "/api/run", Some(&run_params(goal)));
    assert_eq!(
        (missing.status, missing.code().as_str()),
        (422, "bad_params")
    );
    assert!(
        missing.body.contains("`topic` is required"),
        "{}",
        missing.body
    );
    let undeclared = call(
        &f,
        "POST",
        "/api/run",
        Some(&run_params(&format!(
            "{goal},\"topic\":\"t\",\"other\":\"x\""
        ))),
    );
    assert!(undeclared
        .body
        .contains("does not declare the param `other`"));
    let good = run_params(&format!("{goal},\"topic\":\"the CHANGELOG\""));
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&good)).code(),
        "trust_required"
    );
    // An empty string is a value, and satisfies `required`.
    let empty = run_params(&format!("{goal},\"topic\":\"\""));
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&empty)).code(),
        "trust_required"
    );
    trust(&f);
    let started = call(&f, "POST", "/api/run", Some(&good));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &run_id, "running");
    {
        let seen = f.entry.seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        // The value that was sent, and the default of the param that was left out.
        assert_eq!(seen[0].params["topic"], "the CHANGELOG");
        assert_eq!(seen[0].params["note"], "none");
        assert!(seen[0].prompts[0].contains("Write about the CHANGELOG, noting none."));
    }
    fs::write(&fifo, "go").unwrap();
    wait_for_status(&f, &run_id, "passed");
}

#[test]
fn a_prompt_over_the_cap_is_bad_params_before_trust_and_before_the_harness() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // 30000 four-byte characters are under the prompt rule of 32768 characters and over 100 KiB.
    let big = HELLO.replace(
        "    agent: k-developer\n",
        &format!(
            "    agent: k-developer\n    prompt: \"{}\"\n",
            "😀".repeat(30_000)
        ),
    );
    fs::write(f.project.path().join(".konductor/workflows/hello.yml"), big).unwrap();
    f.entry.harness_missing.store(true, Ordering::SeqCst);
    // Not trusted and no harness: the prompt is still the first thing refused.
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!((reply.status, reply.code().as_str()), (422, "bad_params"));
    assert!(reply.body.contains("`write`"), "{}", reply.body);
    assert!(f.entry.seen.lock().unwrap().is_empty());
}

#[test]
fn the_entry_is_handed_the_inputs_the_server_prepared() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let reply = call(
        &f,
        "POST",
        "/api/run",
        Some(&run_params("\"goal\":\"Ship it.\"")),
    );
    assert_eq!(reply.status, 202, "{}", reply.body);
    let seen = f.entry.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].goal, "Ship it.");
    assert_eq!(seen[0].prompts.len(), 2);
    assert!(seen[0].prompts[0].starts_with("Goal: Ship it."));
}

#[test]
fn startrun_checks_the_file_the_workflow_trust_the_active_run_and_the_harness_in_that_order() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    f.entry.harness_missing.store(true, Ordering::SeqCst);
    let _other = OtherOwner::start(f.project.path(), "20261024-0412-a7b3c");
    // The file, then the workflow.
    fs::remove_file(&path).unwrap();
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "not_found"
    );
    fs::write(&path, "not: [valid").unwrap();
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "invalid_workflow"
    );
    // Untrusted comes before the lock, which another process holds.
    fs::write(&path, HELLO).unwrap();
    let busy_untrusted = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(busy_untrusted.code(), "trust_required");
    assert!(
        !busy_untrusted.body.contains("20261024"),
        "a refused call does not reveal the run"
    );
    // Trusted: the active run comes before the harness.
    trust(&f);
    let busy = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (busy.status, busy.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(
        busy.json().get("run_id").and_then(Json::as_str),
        Some("20261024-0412-a7b3c")
    );
    drop(_other);
    let missing = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (missing.status, missing.code().as_str()),
        (409, "harness_unavailable")
    );
    assert!(missing.json().get("fix").and_then(Json::as_str).is_some());
}

#[test]
fn a_second_run_is_refused_while_the_first_holds_the_lock() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(first.status, 202);
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let running = wait_for_status(&f, &run_id, "running");
    assert!(running.get("finished_at") == Some(&Json::Null));
    let second = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (second.status, second.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(
        second.json().get("run_id").and_then(Json::as_str),
        Some(run_id.as_str())
    );
    // Release the session, and the run ends.
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
}
