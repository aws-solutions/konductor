// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use workflow_adapters::{FileRunStore, HarnessChoice};
use workflow_core::json::Json;
use workflow_core::ports::RunStore;
use workflow_core::run::{CheckState, Run, RunStatus};
use workflow_core::time::parse_timestamp;

use crate::common::TempDir;
use crate::helpers::*;
use crate::run_helpers::*;

fn rows_of(reply: &Reply) -> Vec<Json> {
    assert_eq!(reply.status, 200, "{}", reply.body);
    reply
        .json()
        .get("runs")
        .and_then(Json::as_array)
        .expect("runs")
        .to_vec()
}

fn field(row: &Json, key: &str) -> String {
    row.get(key).and_then(Json::as_str).unwrap().to_string()
}

#[test]
fn listruns_is_empty_before_the_first_run_and_leaves_no_folder_behind() {
    let _serial = one_at_a_time();
    let f = signed_in();
    assert!(rows_of(&call(&f, "GET", "/api/runs", None)).is_empty());
    assert!(!f.project.path().join(".konductor/runs").exists());
}

#[test]
fn listruns_gives_the_runs_of_the_root_newest_first_each_with_its_goal() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "Add a greeting",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0430-bbbbb",
        "hello",
        "Add a changelog line",
        "2026-10-24T04:30:11Z",
        RunStatus::Halted,
    );
    write_run(
        project,
        "20261024-0501-ccccc",
        "other",
        "Not mine",
        "2026-10-24T05:01:00Z",
        RunStatus::Passed,
    );
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    let got: Vec<(String, String, String, String)> = rows
        .iter()
        .map(|r| {
            (
                field(r, "run_id"),
                field(r, "started_at"),
                field(r, "status"),
                field(r, "goal"),
            )
        })
        .collect();
    let want = [
        (
            "20261024-0430-bbbbb",
            "2026-10-24T04:30:11Z",
            "halted",
            "Add a changelog line",
        ),
        (
            "20261024-0412-aaaaa",
            "2026-10-24T04:12:05Z",
            "passed",
            "Add a greeting",
        ),
    ]
    .map(|(a, b, c, d)| (a.to_string(), b.to_string(), c.to_string(), d.to_string()));
    assert_eq!(got, want, "a run of another workflow is not listed");
    assert!(rows
        .iter()
        .all(|r| r.get("goal_truncated") == Some(&Json::Bool(false))));
    // The listed run can be read, and the one that is not listed can be read too.
    assert_eq!(
        call(&f, "GET", "/api/runs/20261024-0430-bbbbb", None).status,
        200
    );
    assert_eq!(
        call(&f, "GET", "/api/runs/20261024-0501-ccccc", None).status,
        200
    );
}

#[test]
fn listruns_returns_at_most_limit_runs_and_refuses_a_limit_that_is_not_valid() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "One",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0430-bbbbb",
        "hello",
        "Two",
        "2026-10-24T04:30:11Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0431-ccccc",
        "hello",
        "Three",
        "2026-10-24T04:31:00Z",
        RunStatus::Passed,
    );
    let goals = |query: &str| -> Vec<String> {
        rows_of(&call(&f, "GET", &format!("/api/runs{query}"), None))
            .iter()
            .map(|r| field(r, "goal"))
            .collect()
    };
    assert_eq!(goals("?limit=1"), ["Three"]);
    assert_eq!(goals("?limit=2"), ["Three", "Two"]);
    assert_eq!(goals("?limit=200").len(), 3);
    assert_eq!(goals("").len(), 3);
    for query in [
        "?limit=0",
        "?limit=201",
        "?limit=all",
        "?limit=",
        "?limit=-1",
        "?limit=%2B1",
        "?limit=01",
        "?limit=1.0",
        "?limit=99999999999999999999",
        "?limit=1&limit=1",
    ] {
        let reply = call(&f, "GET", &format!("/api/runs{query}"), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_request"),
            "{query}"
        );
    }
}

#[test]
fn listruns_orders_the_runs_of_one_second_by_when_they_started() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    // Made in this order, which is the order they started in. Their ids say nothing about it.
    let made = [
        "20261024-0412-bbbbb",
        "20261024-0412-aaaaa",
        "20261024-0412-ccccc",
    ];
    for id in made {
        write_run(
            project,
            id,
            "hello",
            id,
            "2026-10-24T04:12:05Z",
            RunStatus::Passed,
        );
        // The file system stamps a folder with a clock that ticks every few milliseconds.
        std::thread::sleep(Duration::from_millis(30));
    }
    write_run(
        project,
        "20261024-0412-ddddd",
        "hello",
        "later",
        "2026-10-24T04:12:06Z",
        RunStatus::Passed,
    );
    let ids = |query: &str| -> Vec<String> {
        rows_of(&call(&f, "GET", &format!("/api/runs{query}"), None))
            .iter()
            .map(|r| field(r, "run_id"))
            .collect()
    };
    // A file system that keeps no creation time leaves the order of the ids.
    let has_creation_time = fs::metadata(project.join(".konductor/runs/20261024-0412-bbbbb"))
        .and_then(|meta| meta.created())
        .is_ok();
    let want_one_second = if has_creation_time {
        made.iter().rev().copied().collect::<Vec<_>>()
    } else {
        vec![
            "20261024-0412-ccccc",
            "20261024-0412-bbbbb",
            "20261024-0412-aaaaa",
        ]
    };
    let mut want = vec!["20261024-0412-ddddd"];
    want.extend(want_one_second.iter().copied());
    assert_eq!(ids(""), want);
    // With a limit, a second that is cut in the middle still keeps the newest of its runs.
    assert_eq!(ids("?limit=2"), want[..2]);
}

#[test]
fn listruns_cuts_a_goal_over_the_limit_at_a_character_and_keeps_one_at_the_limit_whole() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let at_limit = "😀".repeat(2048);
    let over = "é".repeat(2049);
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        &at_limit,
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0413-bbbbb",
        "hello",
        &over,
        "2026-10-24T04:13:05Z",
        RunStatus::Passed,
    );
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(field(&rows[0], "goal"), "é".repeat(2048));
    assert_eq!(rows[0].get("goal_truncated"), Some(&Json::Bool(true)));
    assert_eq!(field(&rows[1], "goal"), at_limit);
    assert_eq!(rows[1].get("goal_truncated"), Some(&Json::Bool(false)));
}

#[test]
fn listruns_lists_a_run_from_before_goals_were_kept_with_an_empty_goal() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "gone",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    let state = project.join(".konductor/runs/20261024-0412-aaaaa/state.json");
    let text = fs::read_to_string(&state)
        .unwrap()
        .replace("  \"goal\": \"gone\",\n", "");
    assert!(!text.contains("goal"));
    fs::write(&state, text).unwrap();
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(field(&rows[0], "goal"), "");
    assert_eq!(rows[0].get("goal_truncated"), Some(&Json::Bool(false)));
}

fn goal_of_run(f: &Fixture, id: &str) -> Option<Json> {
    let reply = call(f, "GET", &format!("/api/runs/{id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    reply
        .json()
        .get("run")
        .and_then(|run| run.get("goal"))
        .cloned()
}

#[test]
fn getrun_gives_the_whole_goal_where_the_list_gives_it_cut() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let over = format!("{}😀", "é".repeat(2048));
    write_run(
        f.project.path(),
        "20261024-0412-aaaaa",
        "hello",
        &over,
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    assert_eq!(
        goal_of_run(&f, "20261024-0412-aaaaa"),
        Some(Json::Str(over))
    );
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(field(&rows[0], "goal"), "é".repeat(2048));
}

#[test]
fn getrun_gives_an_empty_goal_as_empty() {
    let _serial = one_at_a_time();
    let f = signed_in();
    write_run(
        f.project.path(),
        "20261024-0412-aaaaa",
        "hello",
        "",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    assert_eq!(
        goal_of_run(&f, "20261024-0412-aaaaa"),
        Some(Json::Str(String::new()))
    );
}

#[test]
fn getrun_reads_a_run_from_before_goals_were_kept_with_an_empty_goal() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "gone",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    let state = project.join(".konductor/runs/20261024-0412-aaaaa/state.json");
    let text = fs::read_to_string(&state)
        .unwrap()
        .replace("  \"goal\": \"gone\",\n", "");
    assert!(!text.contains("goal"));
    fs::write(&state, text).unwrap();
    assert_eq!(
        goal_of_run(&f, "20261024-0412-aaaaa"),
        Some(Json::Str(String::new()))
    );
}

/// The values of the contract's `Harness` enum, read from `workflow-canvas/api/openapi.yaml`.
fn contract_harnesses() -> Vec<String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/openapi.yaml");
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let mut lines = text.lines().skip_while(|line| *line != "    Harness:");
    let enum_line = lines
        .find(|line| line.trim_start().starts_with("enum:"))
        .expect("the Harness schema has an enum");
    enum_line
        .trim_start()
        .trim_start_matches("enum:")
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .split(',')
        .map(|name| name.trim().to_string())
        .collect()
}

/// A run that `flow run` recorded on any harness, the ACP ones included, is listed and read with that harness name, and
/// the contract's `Harness` enum names it, so a client that checks the answer against the contract accepts it.
#[test]
fn a_run_recorded_on_an_acp_harness_is_listed_and_read_with_a_name_the_contract_allows() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let contract = contract_harnesses();
    let every_choice = [
        HarnessChoice::KiroCli,
        HarnessChoice::Claude,
        HarnessChoice::KiroCliAcp,
        HarnessChoice::ClaudeAcp,
        HarnessChoice::Fake {
            script: PathBuf::from("script"),
        },
    ];
    for (n, choice) in every_choice.iter().enumerate() {
        let id = format!("20261024-040{n}-aaaaa");
        let started = format!("2026-10-24T04:0{n}:00Z");
        write_run_on(
            project,
            &id,
            "hello",
            "Over a harness",
            &started,
            RunStatus::Passed,
            choice.name(),
        );
        let listed = rows_of(&call(&f, "GET", "/api/runs", None));
        let row = listed
            .iter()
            .find(|row| field(row, "run_id") == id)
            .expect("the run is listed");
        assert_eq!(field(row, "harness"), choice.name());
        let read = call(&f, "GET", &format!("/api/runs/{id}"), None);
        assert_eq!(read.status, 200, "{}", read.body);
        let run = read.json().get("run").cloned().expect("the run");
        assert_eq!(field(&run, "harness"), choice.name());
        assert!(
            contract.iter().any(|name| name == choice.name()),
            "the contract's Harness enum {contract:?} does not name {}",
            choice.name()
        );
    }
}

/// The ids and start times of `count` runs, one to a minute, from midnight of 24 October 2026.
fn runs_one_to_a_minute(count: usize) -> Vec<(String, String)> {
    (0..count)
        .map(|n| {
            let (hour, minute) = (n / 60, n % 60);
            (
                format!("20261024-{hour:02}{minute:02}-aaaaa"),
                format!("2026-10-24T{hour:02}:{minute:02}:00Z"),
            )
        })
        .collect()
}

/// A list settles the runs it returns, and only those: the many others that say `running` with no owner are not
/// rewritten, so a store left with thousands of crashed runs costs a request no more than a store with a few.
#[test]
fn listruns_settles_only_the_rows_it_returns() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let runs = runs_one_to_a_minute(120);
    for (id, at) in &runs {
        write_run(project, id, "hello", "Say hello", at, RunStatus::Running);
    }
    let asked = Instant::now();
    let rows = rows_of(&call(&f, "GET", "/api/runs?limit=5", None));
    assert!(
        asked.elapsed() < Duration::from_secs(3),
        "{:?}",
        asked.elapsed()
    );
    // The five newest, each read as halted.
    let listed: Vec<String> = rows.iter().map(|r| field(r, "run_id")).collect();
    let expected: Vec<String> = runs
        .iter()
        .rev()
        .take(5)
        .map(|(id, _)| id.clone())
        .collect();
    assert_eq!(listed, expected);
    assert!(rows.iter().all(|r| field(r, "status") == "halted"));
    // On disk only those five were ended.
    let halted: Vec<&String> = runs
        .iter()
        .map(|(id, _)| id)
        .filter(|id| run_state(project, id).status == RunStatus::Halted)
        .collect();
    assert_eq!(halted.len(), 5, "{halted:?}");
}

/// A run whose folder cannot be written is left as it is and reads `running`, in the list and in `getRun`: it does not
/// make the whole history fail, and the other runs are still ended.
#[test]
fn a_run_in_a_folder_that_cannot_be_written_reads_running_and_does_not_fail_the_list() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    let runs = runs_one_to_a_minute(5);
    for (id, at) in &runs {
        write_run(project, id, "hello", "Say hello", at, RunStatus::Running);
    }
    let store = FileRunStore::existing(project).unwrap().unwrap();
    let locked_id = &runs[2].0;
    let locked = store.runs_dir().join(locked_id);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o500)).unwrap();
    // A user who can write anyway (root) cannot make the folder unwritable: nothing to test then.
    let probe = locked.join("probe");
    if fs::write(&probe, "x").is_ok() {
        fs::remove_file(&probe).unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();
        return;
    }
    let listed = call(&f, "GET", "/api/runs?limit=5", None);
    let single = call(&f, "GET", &format!("/api/runs/{locked_id}"), None);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();
    let rows = rows_of(&listed);
    assert_eq!(rows.len(), 5);
    for row in &rows {
        let expected = if field(row, "run_id") == *locked_id {
            "running"
        } else {
            "halted"
        };
        assert_eq!(field(row, "status"), expected, "{row:?}");
    }
    assert_eq!(single.status, 200, "{}", single.body);
    let status = single
        .json()
        .get("run")
        .and_then(|run| run.get("status"))
        .and_then(Json::as_str)
        .map(str::to_string);
    assert_eq!(status.as_deref(), Some("running"));
    assert_eq!(run_state(project, locked_id).status, RunStatus::Running);
}

/// A folder that is a link to another run's folder is not a run: `getRun` does not follow it and the list leaves it
/// out. A name that is no run id and a run that does not exist are refused the same way.
#[test]
fn getrun_and_listruns_do_not_follow_a_link_in_the_place_of_a_run_folder() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0100-aaaaa",
        "hello",
        "Say hello",
        "2026-10-24T01:00:00Z",
        RunStatus::Passed,
    );
    let store = FileRunStore::existing(project).unwrap().unwrap();
    let linked = "20261024-0200-bbbbb";
    std::os::unix::fs::symlink(
        store.runs_dir().join("20261024-0100-aaaaa"),
        store.runs_dir().join(linked),
    )
    .unwrap();
    for id in [linked, "20261024-0300-ccccc", "20261024-0100-AAAAA", ".."] {
        let reply = call(&f, "GET", &format!("/api/runs/{id}"), None);
        assert_eq!(reply.status, 404, "{id}: {}", reply.body);
    }
    let ok = call(&f, "GET", "/api/runs/20261024-0100-aaaaa", None);
    assert_eq!(ok.status, 200, "{}", ok.body);
    let ids: Vec<String> = rows_of(&call(&f, "GET", "/api/runs", None))
        .iter()
        .map(|r| field(r, "run_id"))
        .collect();
    assert_eq!(ids, vec!["20261024-0100-aaaaa".to_string()]);
}

/// A start is not kept waiting by a list of a store full of crashed runs.
#[test]
fn a_start_is_not_held_up_by_a_list_of_many_abandoned_runs() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let project = f.project.path();
    for (id, at) in &runs_one_to_a_minute(120) {
        write_run(project, id, "hello", "Say hello", at, RunStatus::Running);
    }
    std::thread::scope(|scope| {
        let listing = scope.spawn(|| call(&f, "GET", "/api/runs?limit=5", None));
        std::thread::sleep(Duration::from_millis(20));
        let asked = Instant::now();
        let started = call(&f, "POST", "/api/run", Some(run_body()));
        assert_eq!(started.status, 202, "{}", started.body);
        assert!(
            asked.elapsed() < Duration::from_secs(5),
            "{:?}",
            asked.elapsed()
        );
        assert_eq!(rows_of(&listing.join().unwrap()).len(), 5);
    });
}

/// A goal that is not a string reads as no goal, so a state with one is still listed, and a run that says `running`
/// with no owner is still ended.
#[test]
fn listruns_reads_a_goal_that_is_not_a_string_as_empty_and_still_ends_the_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "gone",
        "2026-10-24T04:12:05Z",
        RunStatus::Running,
    );
    let state = project.join(".konductor/runs/20261024-0412-aaaaa/state.json");
    let text = fs::read_to_string(&state)
        .unwrap()
        .replace("\"goal\": \"gone\"", "\"goal\": null");
    assert!(text.contains("\"goal\": null"));
    fs::write(&state, text).unwrap();
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "goal"), "");
    assert_eq!(field(&rows[0], "status"), "halted");
    assert_eq!(
        run_state(project, "20261024-0412-aaaaa").status,
        RunStatus::Halted
    );
}

/// With no `limit` a list has 50 rows, and with 200 it has all 51.
#[test]
fn listruns_gives_fifty_rows_without_a_limit() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for (id, at) in &runs_one_to_a_minute(51) {
        write_run(
            f.project.path(),
            id,
            "hello",
            "Say hello",
            at,
            RunStatus::Passed,
        );
    }
    assert_eq!(rows_of(&call(&f, "GET", "/api/runs", None)).len(), 50);
    assert_eq!(
        rows_of(&call(&f, "GET", "/api/runs?limit=200", None)).len(),
        51
    );
}

/// A minute is read whole: two runs whose ids are in one minute, and whose order by id is against their order by the
/// second they started in, give the later one for `limit=1`.
#[test]
fn listruns_reads_a_minute_whole_before_it_cuts_to_the_limit() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-zzzzz",
        "hello",
        "Early",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "Late",
        "2026-10-24T04:12:50Z",
        RunStatus::Passed,
    );
    let rows = rows_of(&call(&f, "GET", "/api/runs?limit=1", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "goal"), "Late");
}

#[test]
fn listruns_skips_a_run_folder_that_has_no_readable_state() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "Fine",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    fs::create_dir(project.join(".konductor/runs/20261024-0413-bbbbb")).unwrap();
    fs::create_dir(project.join(".konductor/runs/20261024-0414-ccccc")).unwrap();
    fs::write(
        project.join(".konductor/runs/20261024-0414-ccccc/state.json"),
        "not json",
    )
    .unwrap();
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "run_id"), "20261024-0412-aaaaa");
}

#[test]
fn a_folder_whose_state_names_another_run_is_neither_listed_nor_read() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let project = f.project.path();
    write_run(
        project,
        "20261024-0412-aaaaa",
        "hello",
        "Fine",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    // A copy of the folder under another run id: its state still says `20261024-0412-aaaaa`.
    let runs = project.join(".konductor/runs");
    fs::create_dir(runs.join("20261024-0413-bbbbb")).unwrap();
    fs::copy(
        runs.join("20261024-0412-aaaaa/state.json"),
        runs.join("20261024-0413-bbbbb/state.json"),
    )
    .unwrap();
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "run_id"), "20261024-0412-aaaaa");
    let copy = call(&f, "GET", "/api/runs/20261024-0413-bbbbb", None);
    assert_eq!(copy.status, 404, "{}", copy.body);
    let own = call(&f, "GET", "/api/runs/20261024-0412-aaaaa", None);
    assert_eq!(own.status, 200, "{}", own.body);
}

#[test]
fn listruns_reads_a_run_whose_owner_is_gone_as_halted_like_getrun() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "run_id"), run_id);
    assert_eq!(field(&rows[0], "status"), "halted");
    assert_eq!(field(&rows[0], "goal"), "Say hello");
}

#[test]
fn listruns_shows_the_run_that_is_active_as_running_and_a_run_started_by_the_api_with_its_goal() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-list-live");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let started = call(
        &f,
        "POST",
        "/api/run",
        Some("{\"params\":{\"goal\":\"Say it twice\"}}"),
    );
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = field(&started.json(), "run_id");
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 1);
    assert_eq!(field(&rows[0], "run_id"), run_id);
    assert_eq!(field(&rows[0], "status"), "running");
    assert_eq!(field(&rows[0], "goal"), "Say it twice");
    // Let the run end, so the server can stop.
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
}

#[test]
fn listruns_gives_each_run_the_finished_at_and_harness_that_getrun_gives() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-list-ends");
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
    let running = field(&started.json(), "run_id");
    write_run(
        f.project.path(),
        "20261024-0412-aaaaa",
        "hello",
        "Add a greeting",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    write_run(
        f.project.path(),
        "20261024-0430-bbbbb",
        "hello",
        "Add a changelog line",
        "2026-10-24T04:30:11Z",
        RunStatus::Halted,
    );
    // `write_run` ends a run at its start. This one ends later, so a row that took `started_at` for `finished_at`
    // would differ from the exact value below.
    {
        let mut store = FileRunStore::open(f.project.path()).unwrap();
        let text = store.read_state("20261024-0430-bbbbb").unwrap().unwrap();
        let mut later = Run::from_text(&text).unwrap();
        later.finished_at = Some(parse_timestamp("2026-10-24T04:41:37Z").unwrap());
        store
            .write_state("20261024-0430-bbbbb", &later.to_text())
            .unwrap();
    }
    let rows = rows_of(&call(&f, "GET", "/api/runs", None));
    assert_eq!(rows.len(), 3);
    for row in &rows {
        let id = field(row, "run_id");
        let reply = call(&f, "GET", &format!("/api/runs/{id}"), None);
        let run = reply.json().get("run").cloned().unwrap();
        assert_eq!(row.get("finished_at"), run.get("finished_at"), "{id}");
        assert_eq!(row.get("harness"), run.get("harness"), "{id}");
    }
    let row_of = |id: &str| rows.iter().find(|r| field(r, "run_id") == id).unwrap();
    assert_eq!(row_of(&running).get("finished_at"), Some(&Json::Null));
    assert_eq!(field(row_of(&running), "status"), "running");
    assert_eq!(
        field(row_of("20261024-0412-aaaaa"), "finished_at"),
        "2026-10-24T04:12:05Z"
    );
    assert_eq!(
        field(row_of("20261024-0430-bbbbb"), "finished_at"),
        "2026-10-24T04:41:37Z"
    );
    assert_eq!(field(row_of("20261024-0430-bbbbb"), "harness"), "fake");
    assert!(!field(row_of(&running), "harness").is_empty());
    // Let the run end, so the server can stop.
    release_pipe(&fifo);
    wait_for_status(&f, &running, "passed");
}

#[test]
fn getrun_of_a_run_whose_owner_is_gone_reads_halted_and_the_state_is_written() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let run = reply.json().get("run").cloned().unwrap();
    assert_eq!(run.get("status").and_then(Json::as_str), Some("halted"));
    assert_eq!(run.get("exit_code").and_then(Json::as_u64), Some(1));
    let stages = run.get("stages").unwrap();
    assert_eq!(
        stages
            .get("write")
            .and_then(|s| s.get("status"))
            .and_then(Json::as_str),
        Some("blocked")
    );
    assert_eq!(
        stages
            .get("write")
            .and_then(|s| s.get("reason"))
            .and_then(Json::as_str),
        Some("SESSION_FAILED")
    );
    assert_eq!(
        stages
            .get("review")
            .and_then(|s| s.get("status"))
            .and_then(Json::as_str),
        Some("pending")
    );
    let on_disk = FileRunStore::open(f.project.path())
        .unwrap()
        .read_state(&run_id)
        .unwrap()
        .unwrap();
    assert_eq!(Run::from_text(&on_disk).unwrap().status, RunStatus::Halted);
}

/// There is no JSON schema validator in these tests, so this asserts the keys that the contract's `Run` requires and the
/// shape of `checks`: one state for each check the state document holds, whatever kind the check is.
#[test]
fn a_run_answer_holds_one_check_state_for_each_check() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let mut store = FileRunStore::open(f.project.path()).unwrap();
    let mut held = Run::from_text(&store.read_state(&run_id).unwrap().unwrap()).unwrap();
    held.checks
        .insert("tests-pass".to_string(), CheckState::Verified);
    held.checks
        .insert("plan-exists".to_string(), CheckState::Deferred);
    store.write_state(&run_id, &held.to_text()).unwrap();
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let run = reply.json().get("run").cloned().unwrap();
    let Json::Object(fields) = &run else {
        panic!("the run is not an object");
    };
    let keys: Vec<&str> = fields.keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        [
            "checks",
            "exit_code",
            "finished_at",
            "goal",
            "harness",
            "order",
            "run_id",
            "stages",
            "started_at",
            "status",
            "workflow",
        ]
    );
    let checks = run.get("checks").expect("checks");
    assert_eq!(
        checks.get("tests-pass").and_then(Json::as_str),
        Some("verified")
    );
    assert_eq!(
        checks.get("plan-exists").and_then(Json::as_str),
        Some("deferred")
    );
    let Json::Object(entries) = checks else {
        panic!("checks is not an object");
    };
    assert_eq!(entries.len(), 2);
}

#[test]
fn getrun_while_another_process_holds_the_lock_only_reads() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = dead_run(f.project.path());
    let _owner = OtherOwner::start(f.project.path(), &run_id);
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    let run = reply.json().get("run").cloned().unwrap();
    assert_eq!(run.get("status").and_then(Json::as_str), Some("running"));
    let on_disk = FileRunStore::open(f.project.path())
        .unwrap()
        .read_state(&run_id)
        .unwrap()
        .unwrap();
    assert_eq!(Run::from_text(&on_disk).unwrap().status, RunStatus::Running);
}

#[test]
fn getrun_in_a_project_that_never_ran_anything_makes_no_folder() {
    let _serial = one_at_a_time();
    let f = signed_in();
    assert_eq!(
        call(&f, "GET", "/api/runs/20261024-0412-a7b3c", None).code(),
        "not_found"
    );
    assert!(!f.project.path().join(".konductor/runs").exists());
}

/// Starts a trusted run of `NEEDS_TOPIC` with `topic` and waits until it has passed.
fn passed_run_with_topic(f: &Fixture, topic: &str) -> String {
    write_root(f, NEEDS_TOPIC);
    trust(f);
    let mut params = Json::object();
    params.insert("goal", Json::str("g"));
    params.insert("topic", Json::str(topic));
    let mut body = Json::object();
    body.insert("params", params);
    let started = call(f, "POST", "/api/run", Some(&body.compact()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(f, &run_id, "passed");
    run_id
}

#[test]
fn getrun_gives_every_param_value_the_run_started_with_and_the_list_gives_none() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let topic = format!("SECRET-k9 \"quoted\"\n{}", "é".repeat(40_000));
    let run_id = passed_run_with_topic(&f, &topic);
    let run = wait_for_status(&f, &run_id, "passed");
    let mut want = Json::object();
    want.insert("goal", Json::str("g"));
    want.insert("topic", Json::str(&topic));
    want.insert("note", Json::str("none"));
    assert_eq!(run.get("params"), Some(&want));
    let list = call(&f, "GET", "/api/runs", None);
    assert_eq!(list.status, 200, "{}", list.body);
    assert!(!list.body.contains("SECRET-k9"), "{}", list.body);
    assert!(!list.body.contains("\"params\""), "{}", list.body);
    let state = fs::read_to_string(
        f.project
            .path()
            .join(format!(".konductor/runs/{run_id}/state.json")),
    )
    .unwrap();
    assert!(!state.contains("SECRET-k9"), "{state}");
}

#[test]
fn getrun_reads_a_run_from_before_params_were_kept_with_no_params() {
    let _serial = one_at_a_time();
    let f = signed_in();
    write_run(
        f.project.path(),
        "20261024-0412-aaaaa",
        "hello",
        "g",
        "2026-10-24T04:12:05Z",
        RunStatus::Passed,
    );
    let reply = call(&f, "GET", "/api/runs/20261024-0412-aaaaa", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.json().get("run").unwrap().get("params"), None);
}

/// A params file that cannot be read leaves the run readable, with no params.
#[test]
fn getrun_serves_a_run_whose_params_cannot_be_read_with_no_params() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = passed_run_with_topic(&f, "t");
    let path = f
        .project
        .path()
        .join(format!(".konductor/runs/{run_id}/params.json"));
    fs::write(&path, "{\"topic\":5}").unwrap();
    let reply = call(&f, "GET", &format!("/api/runs/{run_id}"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.json().get("run").unwrap().get("params"), None);
}
