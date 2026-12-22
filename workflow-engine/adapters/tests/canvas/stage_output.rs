// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::process::Command;

use workflow_adapters::FileRunStore;
use workflow_core::json::{self, Json};
use workflow_core::ports::RunStore;
use workflow_core::run::{Pass, Run, RunStatus, StageStatus};
use workflow_core::Reason;

use crate::common::TempDir;
use crate::helpers::*;
use crate::run_helpers::*;

// ---------------------------------------------------------------------------------------------------------------
// A stage's output

/// Three records of 30, 31 and 33 bytes, newlines included.
const STAGE_RECORDS: &str = "{\"kind\":\"final\",\"text\":\"one\"}\n{\"kind\":\"stderr\",\"text\":\"two\"}\n{\"kind\":\"later-kind\",\"text\":\"3\"}\n";

fn output_path(run_id: &str, stage: &str, query: &str) -> String {
    format!("/api/runs/{run_id}/stages/{stage}/output{query}")
}

/// A halted run whose `write` passed and kept [`STAGE_RECORDS`], and whose `review` is pending.
fn run_with_output(f: &Fixture) -> String {
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Pending],
        RunStatus::Halted,
        false,
    );
    FileRunStore::open(f.project.path())
        .unwrap()
        .write_stage_output(&run_id, 0, "write", STAGE_RECORDS)
        .unwrap();
    run_id
}

/// The kinds of the records of an answer, and its `next_offset`.
fn kinds_and_next(reply: &Reply) -> (Vec<String>, u64) {
    let body = reply.json();
    let kinds = body
        .get("records")
        .and_then(Json::as_array)
        .expect("records")
        .iter()
        .map(|r| r.get("kind").and_then(Json::as_str).unwrap().to_string())
        .collect();
    (
        kinds,
        body.get("next_offset").and_then(Json::as_u64).unwrap(),
    )
}

#[test]
fn a_stage_output_is_read_whole_with_its_size_and_whether_the_stage_ended() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let body = reply.json();
    assert_eq!(body.get("size").and_then(Json::as_u64), Some(94));
    assert_eq!(body.get("finished"), Some(&Json::Bool(true)));
    let records = body.get("records").and_then(Json::as_array).unwrap();
    assert_eq!(
        records[1],
        json::parse("{\"kind\":\"stderr\",\"text\":\"two\"}").unwrap()
    );
    assert_eq!(
        kinds_and_next(&reply),
        (
            vec!["final".into(), "stderr".into(), "later-kind".into()],
            94
        )
    );
    // The run reports the same size, and nothing for the stage that kept no file.
    let run = call(&f, "GET", &format!("/api/runs/{run_id}"), None).json();
    let stages = run.get("run").and_then(|r| r.get("stages")).unwrap();
    let bytes = |stage: &str| {
        stages
            .get(stage)
            .and_then(|s| s.get("output_bytes"))
            .cloned()
    };
    assert_eq!(bytes("write"), Some(Json::Number(94)));
    assert_eq!(bytes("review"), None);
}

#[test]
fn a_stage_output_is_read_from_an_offset_up_to_a_limit_in_whole_records() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let read = |query: &str| {
        let reply = call(&f, "GET", &output_path(&run_id, "write", query), None);
        assert_eq!(reply.status, 200, "{query}: {}", reply.body);
        kinds_and_next(&reply)
    };
    assert_eq!(
        read("?limit=61"),
        (vec!["final".into(), "stderr".into()], 61)
    );
    assert_eq!(read("?limit=60"), (vec!["final".into()], 30));
    // The first record is read even when it alone is over the limit, so every read moves on.
    assert_eq!(read("?limit=1"), (vec!["final".into()], 30));
    assert_eq!(read("?offset=30&limit=1"), (vec!["stderr".into()], 61));
    // An offset inside a record moves to the start of the next one.
    assert_eq!(read("?offset=1&limit=1"), (vec!["stderr".into()], 61));
    assert_eq!(read("?offset=60"), (vec!["later-kind".into()], 94));
    assert_eq!(read("?offset=93"), (vec![], 94));
    assert_eq!(read("?offset=5000"), (vec![], 94));
    // The largest offset a JSON client reads exactly is taken, and one above it is not.
    assert_eq!(read("?offset=9007199254740991"), (vec![], 94));
    for bad in [
        "?offset=9007199254740992",
        "?offset=-1",
        "?offset=01",
        "?offset=1&offset=1",
        "?limit=0",
        "?limit=262145",
        "?limit=x",
    ] {
        let reply = call(&f, "GET", &output_path(&run_id, "write", bad), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_request"),
            "{bad}"
        );
    }
}

#[test]
fn a_stage_that_kept_no_file_is_no_output_and_an_unknown_stage_or_run_is_not_found() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let answer = |path: &str| {
        let reply = call(&f, "GET", path, None);
        (reply.status, reply.code())
    };
    assert_eq!(
        answer(&output_path(&run_id, "review", "")),
        (404, "no_output".into())
    );
    for path in [
        output_path(&run_id, "deploy", ""),
        output_path(&run_id, "Write", ""),
        output_path("20261024-0412-zzzzz", "write", ""),
        output_path("not-a-run", "write", ""),
        format!("/api/runs/{run_id}/stages/write/x/output"),
        format!("/api/runs/{run_id}/stages//output"),
    ] {
        assert_eq!(answer(&path), (404, "not_found".into()), "{path}");
    }
    // A run from before the stage files were kept has no `stages` folder at all.
    let old = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    assert_eq!(
        answer(&output_path(&old, "write", "")),
        (404, "no_output".into())
    );
}

#[test]
fn a_stage_name_with_dots_or_an_encoded_slash_is_not_found_and_reads_no_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let run_dir = f.project.path().join(".konductor/runs").join(&run_id);
    let decoy = "{\"kind\":\"final\",\"text\":\"decoy-marker\"}\n";
    // Files where a path made from the request text would land.
    fs::write(run_dir.join("stages/0-...jsonl"), decoy).unwrap();
    fs::write(run_dir.join("stages/0-..%2Fstate.jsonl"), decoy).unwrap();
    fs::write(run_dir.join("0-write.jsonl"), decoy).unwrap();
    // A state edited by hand to hold such names is no help: a name that breaks the name rules is never made a file name.
    let edited = put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    );
    let edited_dir = f.project.path().join(".konductor/runs").join(&edited);
    let mut other =
        Run::from_text(&fs::read_to_string(edited_dir.join("state.json")).unwrap()).unwrap();
    other.stages[0].name = "..%2Fstate".to_string();
    other.stages[1].name = "..".to_string();
    fs::write(edited_dir.join("state.json"), other.to_text()).unwrap();
    fs::create_dir(edited_dir.join("stages")).unwrap();
    fs::write(edited_dir.join("stages/0-..%2Fstate.jsonl"), decoy).unwrap();
    fs::write(edited_dir.join("stages/1-...jsonl"), decoy).unwrap();
    for (run, stage) in [
        (&run_id, ".."),
        (&run_id, "%2E%2E"),
        (&run_id, "..%2Fstate"),
        (&run_id, "write%2F..%2F..%2F0-write"),
        (&run_id, "%2Fwrite"),
        (&edited, ".."),
        (&edited, "..%2Fstate"),
    ] {
        let reply = call(&f, "GET", &output_path(run, stage, ""), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (404, "not_found"),
            "{stage}"
        );
        assert!(
            !reply.body.contains("decoy-marker"),
            "{stage}: {}",
            reply.body
        );
    }
    let run = call(&f, "GET", &format!("/api/runs/{edited}"), None);
    assert!(!run.body.contains("output_bytes"), "{}", run.body);
}

#[test]
fn a_stage_output_behind_a_link_is_a_storage_failure_and_is_not_read() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let file = f
        .project
        .path()
        .join(".konductor/runs")
        .join(&run_id)
        .join("stages/0-write.jsonl");
    let outside = f.project.path().join("outside.jsonl");
    fs::write(
        &outside,
        "{\"kind\":\"final\",\"text\":\"outside-marker\"}\n",
    )
    .unwrap();
    fs::remove_file(&file).unwrap();
    std::os::unix::fs::symlink(&outside, &file).unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(!reply.body.contains("outside-marker"), "{}", reply.body);
    let run = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert!(!run.body.contains("output_bytes"), "{}", run.body);
    // A line that is not a record of a kind and a text is not passed on either.
    fs::remove_file(&file).unwrap();
    for bad in [
        "{\"kind\":1,\"text\":\"x\"}",
        "{\"kind\":\"final\"}",
        "not json",
    ] {
        fs::write(
            &file,
            format!("{{\"kind\":\"final\",\"text\":\"ok\"}}\n{bad}\n"),
        )
        .unwrap();
        let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (500, "io_error"),
            "{bad}"
        );
    }
}

#[test]
fn a_stage_output_record_gives_only_its_kind_and_text() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let file = f
        .project
        .path()
        .join(".konductor/runs")
        .join(&run_id)
        .join("stages/0-write.jsonl");
    fs::write(
        &file,
        "{\"kind\":\"final\",\"text\":\"ok\",\"extra\":\"extra-marker\"}\n",
    )
    .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(!reply.body.contains("extra-marker"), "{}", reply.body);
    // A text longer than the contract's 8192 bytes is not a record either.
    let long = format!("{{\"kind\":\"final\",\"text\":\"{}\"}}\n", "y".repeat(8193));
    fs::write(&file, long).unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
}

#[test]
fn a_stage_output_is_finished_once_the_run_has_ended_whatever_the_stage_says() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = put_run(
        f.project.path(),
        [StageStatus::Running, StageStatus::Pending],
        RunStatus::Halted,
        false,
    );
    FileRunStore::open(f.project.path())
        .unwrap()
        .write_stage_output(&run_id, 0, "write", STAGE_RECORDS)
        .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(reply.body.contains("\"finished\":true"), "{}", reply.body);
}

#[test]
fn a_finished_stage_gives_its_last_line_even_with_no_newline() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let file = f
        .project
        .path()
        .join(".konductor/runs")
        .join(&run_id)
        .join("stages/0-write.jsonl");
    fs::write(
        &file,
        "{\"kind\":\"final\",\"text\":\"one\"}\n{\"kind\":\"note\",\"text\":\"tail\"}",
    )
    .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.json().get("finished"), Some(&Json::Bool(true)));
    assert_eq!(
        kinds_and_next(&reply),
        (vec!["final".into(), "note".into()], 59)
    );
    // A cut tail that is not a record is a storage failure, not a line left behind.
    fs::write(
        &file,
        "{\"kind\":\"final\",\"text\":\"one\"}\n{\"kind\":\"no",
    )
    .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
}

#[test]
fn a_stage_output_read_needs_the_token_the_host_the_origin_and_a_get() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_output(&f);
    let path = output_path(&run_id, "write", "");
    let code = |reply: Reply| (reply.status, reply.code());
    let changed = |header: &'static str, value: Option<&'static str>| {
        call_with(&f, "GET", &path, None, &move |name, v| {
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
    // A GET sends no Origin of its own, so a foreign one and a cross-site fetch are written out here.
    let token = f.token.clone().unwrap();
    for foreign in ["Origin: http://evil.example", "Sec-Fetch-Site: cross-site"] {
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{foreign}\r\nAuthorization: Bearer {token}\r\n\r\n",
            f.port
        );
        let reply = raw(f.port, request.as_bytes());
        assert_eq!(
            code(reply),
            (403, "forbidden_origin".to_string()),
            "{foreign}"
        );
    }
    assert_eq!(
        code(changed("Authorization", None)),
        (401, "unauthorized".to_string())
    );
    let post = call(&f, "POST", &path, Some("{}"));
    assert_eq!(post.status, 405);
    assert_eq!(post.header("allow"), Some("GET"));
}

#[test]
fn a_stage_output_read_says_the_stage_has_not_ended_while_it_runs() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-stage-output-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let started = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &run_id, "running");
    // A file of a stage that is still running, as a later engine that writes while the session runs leaves one. Its
    // last line has no newline yet, so it is held back.
    FileRunStore::open(f.project.path())
        .unwrap()
        .write_stage_output(
            &run_id,
            0,
            "write",
            &format!("{STAGE_RECORDS}{{\"kind\":\"final\""),
        )
        .unwrap();
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.json().get("finished"), Some(&Json::Bool(false)));
    assert_eq!(
        kinds_and_next(&reply),
        (
            vec!["final".into(), "stderr".into(), "later-kind".into()],
            94
        )
    );
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
    let reply = call(&f, "GET", &output_path(&run_id, "write", ""), None);
    assert_eq!(reply.json().get("finished"), Some(&Json::Bool(true)));
}

#[test]
fn a_run_keeps_the_output_of_each_stage_and_the_read_gives_it_back() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let started = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &run_id, "passed");
    for stage in ["write", "review"] {
        let kept = run
            .get("stages")
            .and_then(|s| s.get(stage))
            .and_then(|s| s.get("output_bytes"))
            .and_then(Json::as_u64)
            .expect("output_bytes");
        let reply = call(&f, "GET", &output_path(&run_id, stage, ""), None);
        assert_eq!(reply.status, 200, "{}", reply.body);
        let body = reply.json();
        assert_eq!(body.get("size").and_then(Json::as_u64), Some(kept));
        assert_eq!(kinds_and_next(&reply).0[..2], ["prompt", "final"]);
    }
}

/// A halted run whose `write` is on its second pass, with a record kept for each pass, and whose `review` is pending.
fn run_with_two_passes(f: &Fixture) -> String {
    let run_id = run_with_output(f);
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    let mut run = Run::from_text(&store.read_state(&run_id).unwrap().unwrap()).unwrap();
    run.stages[0].iteration = 2;
    run.stages[0].passes = vec![Pass {
        iteration: 1,
        status: StageStatus::Blocked(Reason::ResultFailure),
        detail: None,
    }];
    store.write_state(&run_id, &run.to_text()).unwrap();
    store
        .write_stage_pass_output(
            &run_id,
            0,
            "write",
            2,
            "{\"kind\":\"final\",\"text\":\"2\"}\n",
        )
        .unwrap();
    run_id
}

#[test]
fn a_stage_output_is_the_newest_pass_unless_iteration_names_another() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_with_two_passes(&f);
    let size = |query: &str| {
        let reply = call(&f, "GET", &output_path(&run_id, "write", query), None);
        assert_eq!(reply.status, 200, "{query}: {}", reply.body);
        reply.json().get("size").and_then(Json::as_u64).unwrap()
    };
    assert_eq!(size(""), 28);
    assert_eq!(size("?iteration=2"), 28);
    assert_eq!(size("?iteration=1"), 94);
    // A pass with no record, as one that has not run, is `no_output`.
    let reply = call(
        &f,
        "GET",
        &output_path(&run_id, "write", "?iteration=3"),
        None,
    );
    assert_eq!((reply.status, reply.code().as_str()), (404, "no_output"));
    for bad in [
        "?iteration=0",
        "?iteration=21",
        "?iteration=01",
        "?iteration=x",
        "?iteration=1&iteration=1",
    ] {
        let reply = call(&f, "GET", &output_path(&run_id, "write", bad), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_request"),
            "{bad}"
        );
    }
    // The run gives the size of the newest pass, and the passes the state keeps.
    let run = call(&f, "GET", &format!("/api/runs/{run_id}"), None).json();
    let write = run
        .get("run")
        .and_then(|r| r.get("stages"))
        .and_then(|s| s.get("write"))
        .unwrap();
    assert_eq!(write.get("output_bytes"), Some(&Json::Number(28)));
    assert_eq!(write.get("iteration"), Some(&Json::Number(2)));
    assert_eq!(
        write.get("passes").map(Json::compact).as_deref(),
        Some(r#"[{"detail":null,"iteration":1,"reason":"RESULT_FAILURE","status":"blocked"}]"#)
    );
}
