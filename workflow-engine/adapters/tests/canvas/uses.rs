// SPDX-License-Identifier: Apache-2.0
//! The real server refuses a `uses` file that checks clean where it would open, check, save or run it, and a resume of
//! a run whose kept copy holds a `uses` stage, with 422 `not_available` and the message of `flow run`. `getWorkflow`
//! reads the file.

use std::fs;

use workflow_core::json::Json;
use workflow_core::trust::sha256_hex;

use crate::helpers::*;
use crate::resume::{halted_at_review, resume, state_path};

/// `hello` with its `review` stage made a `uses` stage. Its target is not read, so it checks clean.
const USES: &str = "format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Say hello\nstages:\n  - name: write\n    agent: k-developer\n  - name: review\n    uses: other\n";

fn assert_refused(reply: &Reply, route: &str) {
    assert_eq!(
        (reply.status, reply.code(), message_of(reply, "error")),
        (
            422,
            "not_available".to_string(),
            workflow_core::USES_NOT_RUN.to_string()
        ),
        "{route}: {}",
        reply.body
    );
}

fn text_body(text: &str) -> String {
    let mut body = Json::object();
    body.insert("text", Json::str(text));
    body.compact()
}

#[test]
fn the_workflow_routes_refuse_a_uses_file_that_checks_clean_and_getworkflow_reads_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let hash = hash_of(&f);

    let checked = call(&f, "POST", "/api/validate", Some(&text_body(USES)));
    assert_refused(&checked, "checkWorkflow");
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(USES, Some(&hash))),
    );
    assert_refused(&saved, "saveWorkflow");
    assert_eq!(hash_of(&f), hash, "the refused save wrote nothing");
    let created = create(&f, "fresh", &USES.replace("name: hello", "name: fresh"));
    assert_refused(&created, "createWorkflow");
    assert!(
        !project_file(&f, "fresh").exists(),
        "the refused create wrote nothing"
    );
    fs::write(
        project_file(&f, "other"),
        USES.replace("name: hello", "name: other"),
    )
    .unwrap();
    let opened = call(
        &f,
        "POST",
        crate::open::OPEN,
        Some(&crate::open::open_body("other")),
    );
    assert_refused(&opened, "openWorkflow");
    assert_eq!(
        root_of(&f),
        "hello",
        "the refused open left the root where it was"
    );

    write_root(&f, USES);
    let started = call(&f, "POST", "/api/run", Some(run_body()));
    assert_refused(&started, "startRun");
    assert!(
        f.entry.seen.lock().unwrap().is_empty(),
        "no run was started"
    );
    let read = call(&f, "GET", "/api/workflow", None);
    assert_eq!(read.status, 200, "{}", read.body);
    assert_eq!(read.json().get("text").and_then(Json::as_str), Some(USES));
}

#[test]
fn a_uses_file_with_an_error_gets_its_diagnostics_before_the_refusal() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let broken = USES.replace("version: 0.1.0\n", "");
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&broken, Some(&hash_of(&f)))),
    );
    assert_eq!(
        (saved.status, saved.code()),
        (422, "invalid_workflow".to_string()),
        "{}",
        saved.body
    );
    let checked = call(&f, "POST", "/api/validate", Some(&text_body(&broken)));
    assert_eq!(checked.status, 200, "{}", checked.body);
}

#[test]
fn resumerun_refuses_a_run_whose_kept_copy_holds_a_uses_stage() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    // The kept copy and the file in its place become the `uses` text, and the recorded hash becomes its hash, so the
    // copy is the one the run kept.
    fs::write(state_path(&f, &old, "workflow.yml"), USES).unwrap();
    write_root(&f, USES);
    let state = state_path(&f, &old, "state.json");
    let text = fs::read_to_string(&state).unwrap();
    let kept = sha256_hex(HELLO.as_bytes());
    assert!(
        text.contains(&kept),
        "the state records the hash of the kept copy"
    );
    fs::write(&state, text.replace(&kept, &sha256_hex(USES.as_bytes()))).unwrap();
    assert_refused(&resume(&f, &old, "{}"), "resumeRun");
    assert_eq!(f.entry.seen.lock().unwrap().len(), 1, "no run was started");
}
