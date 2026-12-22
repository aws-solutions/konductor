// SPDX-License-Identifier: Apache-2.0
//! A build with the gate keys reads a gate file but runs no gate, so the canvas refuses it where it would show or run it.
#![cfg(feature = "preview-slice-5")]

use std::fs;

use workflow_core::json::Json;

use crate::helpers::*;

const GATE: &str = "format: konductor/1
version: 0.1.0
name: hello
intent:
  outcome: Do it.
stages:
  - name: ask
    human_review: Look.
";

fn refused(reply: &Reply) {
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (422, "not_available"),
        "{}",
        reply.body
    );
}

#[test]
fn a_gate_file_is_refused_by_check_save_and_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let mut body = Json::object();
    body.insert("text", Json::str(GATE));
    refused(&call(&f, "POST", "/api/validate", Some(&body.compact())));
    let hash = hash_of(&f);
    refused(&call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(GATE, Some(&hash))),
    ));
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    fs::write(&path, GATE).unwrap();
    refused(&call(&f, "GET", "/api/workflow", None));
    refused(&call(
        &f,
        "POST",
        "/api/run",
        Some("{\"params\":{\"goal\":\"g\"}}"),
    ));
}
