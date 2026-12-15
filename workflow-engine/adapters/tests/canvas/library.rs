// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::process::Command;
use std::sync::atomic::Ordering;

use workflow_adapters::{FileSource, FileTrustStore, Library, Row, Status};
use workflow_core::json::Json;
use workflow_core::ports::TrustStore;
use workflow_core::trust::sha256_hex;

use crate::common::TempDir;
use crate::helpers::*;

#[test]
fn listlibrary_gives_the_table_in_name_order_with_the_contract_fields() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let reply = call(&f, "GET", "/api/library", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let json = reply.json();
    let entries = json.get("entries").and_then(Json::as_array).unwrap();
    let names: Vec<&str> = entries
        .iter()
        .map(|e| e.get("name").and_then(Json::as_str).unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "library/apple",
            "library/ready",
            "library/zebra",
            "library/zlater"
        ]
    );
    let planned = &entries[0];
    assert_eq!(
        planned.get("status").and_then(Json::as_str),
        Some("planned")
    );
    assert_eq!(
        planned.get("waits").and_then(Json::as_str),
        Some("apple waits.")
    );
    assert_eq!(
        planned.get("title").and_then(Json::as_str),
        Some("Title of apple")
    );
    for ready in &entries[1..3] {
        assert_eq!(ready.get("status").and_then(Json::as_str), Some("ready"));
        assert!(ready.get("waits").is_none(), "a ready entry has no waits");
        assert!(ready.get("text").is_none(), "the list has no text");
    }
    // A row with a text that this build cannot read yet is planned, with the reason the build gives.
    let later = &entries[3];
    assert_eq!(later.get("status").and_then(Json::as_str), Some("planned"));
    assert_eq!(
        later.get("waits").and_then(Json::as_str),
        Some("This build cannot read every key of this workflow yet.")
    );
}

#[test]
fn list_library_at_its_response_limits() {
    let _serial = one_at_a_time();
    let rows: Vec<Row> = (0..100)
        .map(|n| Row {
            stem: format!("w{n}"),
            title: "t".repeat(120),
            summary: "s".repeat(240),
            waits: Some("w".repeat(240)),
            text: None,
        })
        .collect();
    let f = signed_in_library(Placement::Project, Library::from_rows(rows).unwrap());
    let reply = call(&f, "GET", "/api/library", None);
    assert_eq!(reply.status, 200);
    assert_eq!(
        reply
            .json()
            .get("entries")
            .and_then(Json::as_array)
            .map(<[Json]>::len),
        Some(100)
    );
}

/// A ready text of exactly the byte limit: padded with comment lines, so it still checks clean.
fn text_at_the_limit() -> String {
    let mut text = shipped_text();
    let limit = 262_144;
    while text.len() + 100 < limit {
        text.push_str(&format!("# {}\n", "x".repeat(97)));
    }
    let rest = limit - text.len();
    text.push_str(&format!("#{}", "y".repeat(rest - 1)));
    assert_eq!(text.len(), limit);
    text
}

#[test]
fn a_ready_text_at_the_byte_limit_is_listed_got_and_copied_with_equal_hash() {
    let _serial = one_at_a_time();
    let text = text_at_the_limit();
    let library = Library::from_rows(vec![row("big", Some(text.clone()))]).unwrap();
    assert_eq!(library.get("big").unwrap().status, Status::Ready);
    let f = signed_in_library(Placement::Project, library);
    let listed = call(&f, "GET", "/api/library", None).json();
    assert_eq!(
        listed
            .get("entries")
            .and_then(Json::as_array)
            .map(<[Json]>::len),
        Some(1)
    );
    let got = call(&f, "GET", &entry_path("big"), None);
    assert_eq!(got.status, 200);
    let hash = sha256_hex(text.as_bytes());
    assert_eq!(
        got.json().get("hash").and_then(Json::as_str),
        Some(hash.as_str())
    );
    let copied = call(
        &f,
        "POST",
        &format!("{}/copy", entry_path("big")),
        Some(&copy_body("mine")),
    );
    assert_eq!(
        copied.status,
        200,
        "{}",
        &copied.body[..copied.body.len().min(300)]
    );
    assert_eq!(
        copied.json().get("hash").and_then(Json::as_str),
        Some(hash.as_str())
    );
    assert_eq!(
        fs::read(project_workflows(&f).join("mine.yml")).unwrap(),
        text.as_bytes()
    );
}

#[test]
fn getlibrary_gives_a_ready_entry_read_only_and_refuses_the_rest() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let reply = call(&f, "GET", &entry_path("ready"), None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let doc = reply.json();
    let text = shipped_text();
    assert_eq!(
        doc.get("name").and_then(Json::as_str),
        Some("library/ready")
    );
    assert_eq!(doc.get("read_only"), Some(&Json::Bool(true)));
    assert_eq!(doc.get("text").and_then(Json::as_str), Some(text.as_str()));
    assert_eq!(
        doc.get("hash").and_then(Json::as_str),
        Some(sha256_hex(text.as_bytes()).as_str())
    );
    assert_eq!(
        doc.get("view")
            .and_then(|v| v.get("name"))
            .and_then(Json::as_str),
        Some("ready")
    );
    assert_eq!(
        doc.get("diagnostics")
            .and_then(Json::as_array)
            .map(<[Json]>::len),
        Some(0)
    );
    assert!(doc.get("stage_fields").is_some());
    // Nothing was written, and the root did not move.
    assert_eq!(root_of(&f), "hello");
    assert_eq!(
        (
            call(&f, "GET", &entry_path("apple"), None).status,
            call(&f, "GET", &entry_path("apple"), None).code()
        ),
        (422, "not_available".to_string())
    );
    assert_eq!(
        (
            call(&f, "GET", &entry_path("absent"), None).status,
            call(&f, "GET", &entry_path("absent"), None).code()
        ),
        (404, "not_found".to_string())
    );
    assert_eq!(
        call(&f, "GET", "/api/library/not-library", None).code(),
        "bad_name"
    );
}

#[test]
fn library_names_are_decoded_strictly() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    // The slash as `%2F` (either case) is the name. An unencoded one is another path.
    assert_eq!(
        call(&f, "GET", "/api/library/library%2fready", None).status,
        200
    );
    for path in [
        "/api/library/",
        "/api/library/library/ready",
        "/api/library/a/copy/b",
    ] {
        assert_eq!(call(&f, "GET", path, None).status, 404, "{path}");
    }
    for bad in [
        "library%2Fready%2",
        "library%2Fready%zz",
        "library%2F%ff",
        "library%252Fready",
        "library+ready",
        "library%2FReady",
        "library%2F..",
        "library%2Fready%00",
    ] {
        let reply = call(&f, "GET", &format!("/api/library/{bad}"), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_name"),
            "{bad}"
        );
    }
}

#[test]
fn a_copy_writes_the_shipped_bytes_and_moves_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let entry_hash = call(&f, "GET", &entry_path("ready"), None)
        .json()
        .get("hash")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let reply = call(
        &f,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    let doc = reply.json();
    assert_eq!(doc.get("name").and_then(Json::as_str), Some("mine"));
    assert_eq!(doc.get("read_only"), Some(&Json::Bool(false)));
    assert_eq!(
        doc.get("hash").and_then(Json::as_str),
        Some(entry_hash.as_str())
    );
    assert_eq!(
        fs::read_to_string(project_workflows(&f).join("mine.yml")).unwrap(),
        shipped_text()
    );
    assert_eq!(root_of(&f), "mine");
    // The copy is a project file, so it is not trusted.
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!((run.status, run.code().as_str()), (409, "trust_required"));
}

#[test]
fn copy_refuses_in_the_order_of_the_contract() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let copy = |stem: &str, body: &str| {
        call(
            &f,
            "POST",
            &format!("{}/copy", entry_path(stem)),
            Some(body),
        )
    };
    // The shape of the body before `as`.
    assert_eq!(copy("ready", "{\"as\":5}").code(), "bad_request");
    assert_eq!(
        copy("ready", "{\"as\":\"mine\",\"extra\":1}").code(),
        "bad_request"
    );
    assert_eq!(copy("ready", "{}").code(), "bad_request");
    // `as` before the name of the entry, and before the table: a bad `as` is `bad_name` for an unknown entry, a planned
    // one and a malformed one alike.
    for stem in ["absent", "apple"] {
        assert_eq!(copy(stem, &copy_body("Bad")).code(), "bad_name", "{stem}");
    }
    let malformed = call(
        &f,
        "POST",
        "/api/library/not-library/copy",
        Some(&copy_body("Bad")),
    );
    assert_eq!(malformed.code(), "bad_name");
    // The name of the entry, then the table: unknown is 404, planned is 422.
    let malformed = call(
        &f,
        "POST",
        "/api/library/not-library/copy",
        Some(&copy_body("mine")),
    );
    assert_eq!(malformed.code(), "bad_name");
    assert_eq!(
        (
            copy("absent", &copy_body("mine")).status,
            copy("apple", &copy_body("mine")).status
        ),
        (404, 422)
    );
    assert!(!project_workflows(&f).join("mine.yml").exists());
}

/// The copy half of the create test of the same name: a session with no project folder has nowhere to put the copy.
#[test]
fn with_no_project_folder_create_and_copy_answer_no_project() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::NoProject, small_library());
    let before = listing(&project_workflows(&f));
    let copy = |body: &str| {
        call(
            &f,
            "POST",
            &format!("{}/copy", entry_path("ready")),
            Some(body),
        )
    };
    let reply = copy(&copy_body("mine"));
    assert_eq!((reply.status, reply.code().as_str()), (409, "no_project"));
    assert_eq!(message_of(&reply, "fix"), NO_PROJECT_FIX);
    assert!(message_of(&reply, "error").contains("no project folder to write in"));
    assert_eq!(listing(&project_workflows(&f)), before);
    assert_eq!(root_of(&f), "hello");
    // A bad `as` is refused before the project is looked at, as it is for a create.
    assert_eq!(copy(&copy_body("Bad")).code(), "bad_name");
    // The create of the same session answers the same.
    let created = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(
        (created.status, created.code().as_str()),
        (409, "no_project")
    );
}

#[test]
fn a_copy_of_a_planned_entry_writes_nothing_and_leaves_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let before = listing(&project_workflows(&f));
    // One has no text. The other has a text that this build cannot read, and its text must not be written either.
    for stem in ["apple", "zlater"] {
        let path = entry_path(stem);
        let reply = call(
            &f,
            "POST",
            &format!("{path}/copy"),
            Some(&copy_body("mine")),
        );
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (422, "not_available"),
            "{stem}"
        );
        let read = call(&f, "GET", &path, None);
        assert_eq!(
            (read.status, read.code().as_str()),
            (422, "not_available"),
            "{stem}"
        );
        assert_eq!(listing(&project_workflows(&f)), before, "{stem}");
        assert_eq!(root_of(&f), "hello", "{stem}");
    }
}

#[test]
fn a_copy_during_a_held_run_is_refused() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-copy-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let mut f = build_fixture_placed(
        Some(fifo.clone()),
        None,
        None,
        Placement::Project,
        leaked(small_library()),
    );
    sign_in(&mut f);
    trust(&f);
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(run.status, 202);
    let run_id = message_of(&run, "run_id");
    wait_for_status(&f, &run_id, "running");
    let refused = call(
        &f,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(message_of(&refused, "run_id"), run_id);
    assert!(!project_workflows(&f).join("mine.yml").exists());
    fs::write(&fifo, "go").unwrap();
    wait_for_status(&f, &run_id, "passed");
}

/// A copy has the refusals of a create for a name that is taken, a folder that is a link and a session with no project.
#[cfg(unix)]
#[test]
fn a_copy_shares_the_rules_of_a_create_for_the_name_the_folder_and_no_project() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let folder = project_workflows(&f);
    let outside = f.project.path().join("outside.yml");
    fs::write(&outside, "outside").unwrap();
    std::os::unix::fs::symlink(&outside, folder.join("linked.yml")).unwrap();
    fs::create_dir(folder.join("dir.yml")).unwrap();
    fs::write(folder.join("binary.yml"), [0xff_u8, 0xfe]).unwrap();
    let copy = |target: &str| {
        call(
            &f,
            "POST",
            &format!("{}/copy", entry_path("ready")),
            Some(&copy_body(target)),
        )
    };
    for target in ["hello", "linked", "dir", "binary"] {
        let reply = copy(target);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "conflict"),
            "{target}"
        );
        assert!(reply.json().get("current_hash").is_none());
    }
    assert_eq!(fs::read(&outside).unwrap(), b"outside");
    assert_eq!(root_of(&f), "hello");

    let linked = signed_in_library(Placement::Project, small_library());
    let real = linked.project.path().join(".konductor/real");
    fs::rename(project_workflows(&linked), &real).unwrap();
    std::os::unix::fs::symlink(&real, project_workflows(&linked)).unwrap();
    let before = listing(&real);
    let reply = call(
        &linked,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    assert_eq!(listing(&real), before);

    let none = signed_in_library(Placement::NoProject, small_library());
    let reply = call(
        &none,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!((reply.status, reply.code().as_str()), (409, "no_project"));
    assert_eq!(message_of(&reply, "fix"), NO_PROJECT_FIX);
    assert_eq!(root_of(&none), "hello");
    // A planned entry is refused before the project is looked at.
    let planned = call(
        &none,
        "POST",
        &format!("{}/copy", entry_path("apple")),
        Some(&copy_body("mine")),
    );
    assert_eq!(planned.code(), "not_available");
}

#[test]
fn library_and_create_paths_answer_405_with_allow_and_odd_paths_404() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    for (method, path, allow) in [
        ("POST", "/api/library", "GET"),
        ("PUT", "/api/library", "GET"),
        ("POST", "/api/library/library%2Fready", "GET"),
        ("DELETE", "/api/library/library%2Fready", "GET"),
        ("GET", "/api/library/library%2Fready/copy", "POST"),
        ("PUT", "/api/library/library%2Fready/copy", "POST"),
    ] {
        let reply = call(&f, method, path, Some("{}"));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (405, "method_not_allowed"),
            "{method} {path}"
        );
        assert_eq!(reply.header("allow"), Some(allow), "{method} {path}");
    }
}

fn library_run_body(name: &str) -> String {
    format!("{{\"name\":\"{name}\",\"params\":{{\"goal\":\"Say hello\"}}}}")
}

/// A ready text with a `run` check, which needs trust wherever it is found.
fn text_with_run_check() -> String {
    shipped_text().replace(
        "  outcome: Say hello\n",
        "  outcome: Say hello\n  accept:\n    - id: ok\n      run: [\"true\"]\n",
    )
}

#[test]
fn startrun_runs_a_ready_library_entry_as_it_ships_and_leaves_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let started = call(
        &f,
        "POST",
        "/api/run",
        Some(&library_run_body("library/ready")),
    );
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &run_id, "passed");
    assert_eq!(run.get("workflow").and_then(Json::as_str), Some("ready"));
    let kept = call(&f, "GET", &format!("/api/runs/{run_id}/workflow"), None).json();
    assert_eq!(
        kept.get("text").and_then(Json::as_str),
        Some(shipped_text().as_str())
    );
    assert_eq!(kept.get("changed"), Some(&Json::Bool(false)));
    // The run needed no trust, wrote no workflow file and left the root where it was.
    assert_eq!(root_of(&f), "hello");
    assert_eq!(listing(&project_workflows(&f)), ["hello.yml"]);
}

#[test]
fn startrun_refuses_a_library_name_that_is_not_a_ready_entry_and_starts_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    for (name, status, code) in [
        ("library/apple", 422, "not_available"),
        ("library/zlater", 422, "not_available"),
        ("library/absent", 404, "not_found"),
        ("library/", 400, "bad_name"),
        ("library/Ready", 400, "bad_name"),
        ("library/a/b", 400, "bad_name"),
        ("library%2Fready", 400, "bad_name"),
        ("other", 403, "read_only_workflow"),
        ("ready", 403, "read_only_workflow"),
    ] {
        let reply = call(&f, "POST", "/api/run", Some(&library_run_body(name)));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (status, code),
            "{name}"
        );
    }
    assert_eq!(f.entry.entered.load(Ordering::SeqCst), 0);
}

#[test]
fn a_library_run_with_a_run_check_needs_trust_under_its_library_name() {
    let _serial = one_at_a_time();
    let text = text_with_run_check();
    let library = Library::from_rows(vec![row("checked", Some(text.clone()))]).unwrap();
    assert_eq!(library.get("checked").unwrap().status, Status::Ready);
    let f = signed_in_library(Placement::Project, library);
    let refused = call(
        &f,
        "POST",
        "/api/run",
        Some(&library_run_body("library/checked")),
    );
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "trust_required"),
        "{}",
        refused.body
    );
    assert_eq!(
        refused.json().get("fix").and_then(Json::as_str),
        Some("Run `konductor flow trust library/checked` in a terminal, then try again.")
    );
    // A record under the bare name is another workflow's, so it does not count.
    let hash = workflow_core::check_text("checked", &text, &FileSource::empty())
        .trust_inputs
        .hash(&[]);
    let mut trusts = FileTrustStore::new(Some(f.home.path()));
    trusts
        .record(&f.entry.repo_key(), "checked", &hash)
        .unwrap();
    let again = call(
        &f,
        "POST",
        "/api/run",
        Some(&library_run_body("library/checked")),
    );
    assert_eq!(again.code(), "trust_required");
    trusts
        .record(&f.entry.repo_key(), "library/checked", &hash)
        .unwrap();
    let started = call(
        &f,
        "POST",
        "/api/run",
        Some(&library_run_body("library/checked")),
    );
    assert_eq!(started.status, 202, "{}", started.body);
}

/// With nothing open a Library run is refused too: the format of the name first, then `no_workflow_open`, before the
/// entry is looked up.
#[test]
fn with_nothing_open_a_library_run_is_no_workflow_open_after_the_name_format() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::NothingOpen, small_library());
    for (name, status, code) in [
        ("library/ready", 409, "no_workflow_open"),
        ("library/absent", 409, "no_workflow_open"),
        ("library/apple", 409, "no_workflow_open"),
        ("library/Ready", 400, "bad_name"),
    ] {
        let reply = call(&f, "POST", "/api/run", Some(&library_run_body(name)));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (status, code),
            "{name}"
        );
    }
    assert_eq!(f.entry.entered.load(Ordering::SeqCst), 0);
}
