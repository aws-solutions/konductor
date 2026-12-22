// SPDX-License-Identifier: Apache-2.0

use std::collections::BTreeMap;
use std::fs;

use workflow_adapters::FileRunStore;
use workflow_core::json::Json;
use workflow_core::ports::{Owner, RunStore};
use workflow_core::run::{Run, RunStatus, StageState, StageStatus};

use crate::helpers::*;
use crate::run_helpers::*;

/// The `outputs` of each stage of a run, in the order of the run, as `getRun` serves them.
fn outputs_by_stage(f: &Fixture, run_id: &str) -> Vec<(String, String, Vec<String>)> {
    let reply = call(f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let run = reply.json().get("run").cloned().unwrap();
    let stages = run.get("stages").cloned().unwrap();
    run.get("order")
        .and_then(Json::as_array)
        .unwrap()
        .iter()
        .map(|name| {
            let name = name.as_str().unwrap();
            let stage = stages.get(name).unwrap();
            let paths = stage
                .get("outputs")
                .and_then(Json::as_array)
                .unwrap_or_else(|| panic!("{name} has no outputs: {}", reply.body))
                .iter()
                .map(|p| p.as_str().unwrap().to_string())
                .collect();
            (
                name.to_string(),
                stage
                    .get("status")
                    .and_then(Json::as_str)
                    .unwrap()
                    .to_string(),
                paths,
            )
        })
        .collect()
}

fn paths(list: &[&str]) -> Vec<String> {
    list.iter().map(|p| p.to_string()).collect()
}

fn reply_reporting(list: &[&str]) -> String {
    let quoted: Vec<String> = list.iter().map(|p| format!("\"{p}\"")).collect();
    format!(
        "KONDUCTOR_RESULT {{\"status\": \"success\", \"outputs\": [{}]}}",
        quoted.join(", ")
    )
}

#[test]
fn a_run_shows_the_paths_a_stage_reported_once_it_passed_and_none_before() {
    let _serial = one_at_a_time();
    let held = held_after(|f| {
        f.entry.replies.lock().unwrap().insert(
            "write".to_string(),
            reply_reporting(&["DRAFT.md", "docs/NOTES.md"]),
        );
    });
    let started = vec![
        ("write".to_string(), "running".to_string(), Vec::new()),
        ("review".to_string(), "pending".to_string(), Vec::new()),
    ];
    assert_eq!(outputs_by_stage(&held.f, &held.run_id), started);
    held.release();
    let events = follow(held.f.port, &held.token(), &held.run_id);
    let done = wait_for_status(&held.f, &held.run_id, "passed");
    assert_eq!(done.get("exit_code").and_then(Json::as_u64), Some(0));
    assert_eq!(
        outputs_by_stage(&held.f, &held.run_id),
        vec![
            (
                "write".to_string(),
                "passed".to_string(),
                paths(&["DRAFT.md", "docs/NOTES.md"])
            ),
            ("review".to_string(), "passed".to_string(), Vec::new()),
        ]
    );
    // A `passed` event carries the same list. No other stage event has one.
    let carried: Vec<(String, Option<Vec<String>>)> = events
        .iter()
        .filter(|e| e.get("type").and_then(Json::as_str) == Some("stage_state"))
        .map(|e| {
            let list = e.get("outputs").map(|list| {
                list.as_array()
                    .unwrap()
                    .iter()
                    .map(|p| p.as_str().unwrap().to_string())
                    .collect()
            });
            (kind_of(e), list)
        })
        .collect();
    assert_eq!(
        carried,
        vec![
            ("write running".to_string(), None),
            (
                "write passed".to_string(),
                Some(paths(&["DRAFT.md", "docs/NOTES.md"]))
            ),
            ("review running".to_string(), None),
            ("review passed".to_string(), Some(Vec::new())),
        ]
    );
}

#[test]
fn a_blocked_stage_has_no_outputs_and_the_stage_before_it_keeps_its_own() {
    let _serial = one_at_a_time();
    let held = held_after(|f| {
        let mut replies = f.entry.replies.lock().unwrap();
        replies.insert("write".to_string(), reply_reporting(&["DRAFT.md"]));
        replies.insert("review".to_string(), "I forgot to report.".to_string());
    });
    held.release();
    let events = follow(held.f.port, &held.token(), &held.run_id);
    wait_for_status(&held.f, &held.run_id, "halted");
    assert_eq!(
        outputs_by_stage(&held.f, &held.run_id),
        vec![
            (
                "write".to_string(),
                "passed".to_string(),
                paths(&["DRAFT.md"])
            ),
            ("review".to_string(), "blocked".to_string(), Vec::new()),
        ]
    );
    let blocked = events
        .iter()
        .find(|e| kind_of(e) == "review blocked")
        .expect("the blocked event");
    assert!(blocked.get("outputs").is_none(), "{}", blocked.compact());
}

#[test]
fn a_state_from_before_outputs_were_kept_reads_with_none_for_every_stage() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-aaaaa";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let mut run = Run {
        run_id: id.to_string(),
        workflow: "hello".to_string(),
        harness: "fake".to_string(),
        goal: "Say hello".to_string(),
        status: RunStatus::Passed,
        started_at: 1_700_000_000_000,
        finished_at: Some(1_700_000_001_000),
        exit_code: Some(0),
        stages: vec![StageState {
            name: "write".to_string(),
            status: StageStatus::Passed,
            reported_outputs: paths(&["DRAFT.md"]),
            detail: None,
            iteration: 1,
            passes: Vec::new(),
            wait_ends_at: None,
        }],
        checks: BTreeMap::new(),
        owner: Owner {
            pid: 4_000_000,
            started: "2026-01-01T00:00:00Z".to_string(),
        },
        session_group: None,
        scope: None,
        workflow_hash: None,
        output_hashes: Default::default(),
        resumed_from: None,
    };
    store.write_state(id, &run.to_text()).unwrap();
    assert_eq!(
        outputs_by_stage(&f, id),
        vec![(
            "write".to_string(),
            "passed".to_string(),
            paths(&["DRAFT.md"])
        )]
    );
    // The same document with no `reported_outputs` key, as an older server wrote it.
    run.stages[0].reported_outputs.clear();
    let text = run.to_text();
    let old = text.replace("  \"reported_outputs\": {},\n", "");
    assert_ne!(old, text);
    store.write_state(id, &old).unwrap();
    assert_eq!(
        outputs_by_stage(&f, id),
        vec![("write".to_string(), "passed".to_string(), Vec::new())]
    );
}

#[test]
fn a_blocked_stage_serves_its_detail_on_the_run_and_its_event_and_a_passed_one_serves_none() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-ddddd";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let mut run = state_with_reported(
        id,
        StageStatus::Blocked(workflow_core::Reason::OutputMissing),
        &[],
    );
    run.stages[0].detail = Some("DESIGN.md: not there".to_string());
    run.stages.insert(
        0,
        StageState {
            name: "plan".to_string(),
            status: StageStatus::Passed,
            reported_outputs: Vec::new(),
            detail: Some("a passed stage keeps none".to_string()),
            iteration: 1,
            passes: Vec::new(),
            wait_ends_at: None,
        },
    );
    store.write_state(id, &run.to_text()).unwrap();
    let reply = call(&f, "GET", &format!("/api/runs/{id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let stages = reply
        .json()
        .get("run")
        .and_then(|r| r.get("stages"))
        .cloned()
        .unwrap();
    let detail_of = |stage: &Json| {
        stage
            .get("detail")
            .and_then(Json::as_str)
            .map(str::to_string)
    };
    assert_eq!(
        detail_of(stages.get("write").unwrap()).as_deref(),
        Some("DESIGN.md: not there"),
        "{}",
        reply.body
    );
    assert_eq!(
        detail_of(stages.get("plan").unwrap()),
        None,
        "{}",
        reply.body
    );
    let events = follow(f.port, f.token.as_ref().unwrap(), id);
    for event in &events {
        let want = (kind_of(event) == "write blocked").then_some("DESIGN.md: not there");
        assert_eq!(detail_of(event).as_deref(), want, "{}", event.compact());
    }
    assert!(events.iter().any(|e| kind_of(e) == "write blocked"));
}

fn state_with_reported(id: &str, status: StageStatus, reported: &[&str]) -> Run {
    let ended = status != StageStatus::Running;
    Run {
        run_id: id.to_string(),
        workflow: "hello".to_string(),
        harness: "fake".to_string(),
        goal: "Say hello".to_string(),
        status: if status == StageStatus::Passed {
            RunStatus::Passed
        } else {
            RunStatus::Halted
        },
        started_at: 1_700_000_000_000,
        finished_at: ended.then_some(1_700_000_001_000),
        exit_code: ended.then_some(if status == StageStatus::Passed { 0 } else { 1 }),
        stages: vec![StageState {
            name: "write".to_string(),
            status,
            reported_outputs: paths(reported),
            detail: None,
            iteration: 1,
            passes: Vec::new(),
            wait_ends_at: None,
        }],
        checks: BTreeMap::new(),
        owner: Owner {
            pid: 4_000_000,
            started: "2026-01-01T00:00:00Z".to_string(),
        },
        session_group: None,
        scope: None,
        workflow_hash: None,
        output_hashes: Default::default(),
        resumed_from: None,
    }
}

#[test]
fn a_state_with_paths_that_leave_the_project_serves_only_the_ones_that_stay() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-bbbbb";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let run = state_with_reported(
        id,
        StageStatus::Passed,
        &["../x", "/abs", "ok.md", "a/../b"],
    );
    store.write_state(id, &run.to_text()).unwrap();
    assert_eq!(
        outputs_by_stage(&f, id),
        vec![("write".to_string(), "passed".to_string(), paths(&["ok.md"]))]
    );
}

#[test]
fn a_state_with_too_many_or_too_long_paths_serves_the_first_256_and_none_over_1024_bytes() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-ddddd";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let long = "x".repeat(2000);
    let many: Vec<String> = std::iter::once("first.md".to_string())
        .chain(std::iter::once(long))
        .chain((1..300).map(|n| format!("f{n}.md")))
        .collect();
    let reported: Vec<&str> = many.iter().map(String::as_str).collect();
    let run = state_with_reported(id, StageStatus::Passed, &reported);
    store.write_state(id, &run.to_text()).unwrap();
    let served = outputs_by_stage(&f, id);
    let (_, _, got) = &served[0];
    assert_eq!(got.len(), 256, "the cap is on the count served");
    assert_eq!(got[0], "first.md");
    assert_eq!(
        got[1], "f1.md",
        "the long path is dropped, its neighbours are not"
    );
    assert_eq!(got[255], "f255.md");
}

#[test]
fn a_stage_that_did_not_pass_serves_no_outputs_even_when_its_state_holds_some() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let id = "20261024-0412-ccccc";
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    fs::create_dir(store.runs_dir().join(id)).unwrap();
    let run = state_with_reported(id, StageStatus::Pending, &["ok.md"]);
    store.write_state(id, &run.to_text()).unwrap();
    assert_eq!(
        outputs_by_stage(&f, id),
        vec![("write".to_string(), "pending".to_string(), Vec::new())]
    );
}
