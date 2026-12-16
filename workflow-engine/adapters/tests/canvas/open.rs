// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use workflow_adapters::canvas::TrustAnswer;
use workflow_adapters::Library;
use workflow_core::json::Json;
use workflow_core::trust::sha256_hex;

use crate::helpers::*;
use crate::run_helpers::*;

// ---------------------------------------------------------------------------------------------------------------
// The project root, listWorkflows and openWorkflow

pub(crate) const OPEN: &str = "/api/workflow/open";

pub(crate) fn open_body(name: &str) -> String {
    let mut body = Json::object();
    body.insert("name", Json::str(name));
    body.compact()
}

fn user_workflows(f: &Fixture) -> PathBuf {
    f.home.path().join(".konductor/workflows")
}

/// The `(name, scope, path)` of each entry that `listWorkflows` answers, in its order.
fn listed_workflows(f: &Fixture) -> Vec<(String, String, String)> {
    let reply = call(f, "GET", "/api/workflows", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let field =
        |entry: &Json, key: &str| entry.get(key).and_then(Json::as_str).unwrap().to_string();
    reply
        .json()
        .get("workflows")
        .and_then(Json::as_array)
        .expect("workflows")
        .iter()
        .map(|entry| {
            (
                field(entry, "name"),
                field(entry, "scope"),
                field(entry, "path"),
            )
        })
        .collect()
}

#[test]
fn the_session_names_the_project_root_and_a_session_with_no_project_names_none() {
    let _serial = one_at_a_time();
    let mut f = fixture(None);
    let session = session_of(&mut f);
    assert_eq!(
        session.get("project_root").and_then(Json::as_str),
        Some(f.project.path().display().to_string().as_str())
    );
    let mut none = build_fixture_placed(
        None,
        None,
        None,
        Placement::NoProject,
        leaked(Library::none()),
    );
    assert_eq!(session_of(&mut none).get("project_root"), None);
}

#[test]
fn listworkflows_lists_each_project_and_user_workflow_once_and_the_project_file_wins() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(user_workflows(&f).join("alpha.yml"), text_named("alpha")).unwrap();
    fs::write(user_workflows(&f).join("hello.yml"), text_named("hello")).unwrap();
    fs::write(project_workflows(&f).join("notes.md"), "not a workflow").unwrap();
    let project_file = project_workflows(&f).join("hello.yml");
    assert_eq!(
        listed_workflows(&f),
        [
            (
                "alpha".to_string(),
                "user".to_string(),
                "~/.konductor/workflows/alpha.yml".to_string()
            ),
            (
                "hello".to_string(),
                "project".to_string(),
                project_file.display().to_string()
            ),
        ]
    );
}

#[test]
fn listworkflows_without_a_project_lists_only_the_user_folder() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NoProject);
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(user_workflows(&f).join("mine.yml"), text_named("mine")).unwrap();
    let names: Vec<(String, String)> = listed_workflows(&f)
        .into_iter()
        .map(|(name, scope, _)| (name, scope))
        .collect();
    assert_eq!(names, [("mine".to_string(), "user".to_string())]);
}

#[test]
fn openworkflow_without_a_project_opens_only_from_the_user_folder() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NoProject);
    fs::write(project_workflows(&f).join("other.yml"), text_named("other")).unwrap();
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(user_workflows(&f).join("mine.yml"), text_named("mine")).unwrap();
    let refused = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (404, "not_found")
    );
    assert_eq!(root_of(&f), "hello");
    let opened = call(&f, "POST", OPEN, Some(&open_body("mine")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(root_of(&f), "mine");
}

#[test]
fn listworkflows_leaves_out_the_built_in_workflows() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let names: Vec<String> = listed_workflows(&f)
        .into_iter()
        .map(|(name, _, _)| name)
        .collect();
    assert_eq!(names, ["hello"]);
}

#[test]
fn openworkflow_moves_the_root_to_a_user_file_writes_nothing_and_a_save_goes_to_that_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(user_workflows(&f).join("alpha.yml"), text_named("alpha")).unwrap();
    let project_before = listing(&project_workflows(&f));
    let opened = call(&f, "POST", OPEN, Some(&open_body("alpha")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(message_of(&opened, "name"), "alpha");
    assert_eq!(message_of(&opened, "text"), text_named("alpha"));
    assert_eq!(
        message_of(&opened, "hash"),
        sha256_hex(text_named("alpha").as_bytes())
    );
    assert_eq!(root_of(&f), "alpha");
    assert_eq!(listing(&project_workflows(&f)), project_before);
    assert_eq!(listing(&user_workflows(&f)), ["alpha.yml"]);
    let edited = text_named("alpha").replace("Say hello", "Say hi");
    let mut save = Json::object();
    save.insert("text", Json::str(&edited));
    save.insert(
        "base_hash",
        Json::str(&sha256_hex(text_named("alpha").as_bytes())),
    );
    let saved = call(&f, "PUT", "/api/workflow", Some(&save.compact()));
    assert_eq!(saved.status, 200, "{}", saved.body);
    assert_eq!(
        fs::read_to_string(user_workflows(&f).join("alpha.yml")).unwrap(),
        edited
    );
    assert!(!project_workflows(&f).join("alpha.yml").exists());
}

#[test]
fn openworkflow_opens_the_project_file_when_both_folders_have_the_name() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::create_dir_all(user_workflows(&f)).unwrap();
    fs::write(project_workflows(&f).join("both.yml"), text_named("both")).unwrap();
    let user_text = text_named("both").replace("Say hello", "Say it from home");
    fs::write(user_workflows(&f).join("both.yml"), &user_text).unwrap();
    let opened = call(&f, "POST", OPEN, Some(&open_body("both")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(message_of(&opened, "text"), text_named("both"));
}

#[test]
fn openworkflow_refuses_a_bad_body_a_path_an_unknown_name_and_a_built_in_name() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let cases = [
        ("{}".to_string(), (400, "bad_request")),
        (
            "{\"name\":\"hello\",\"text\":\"x\"}".to_string(),
            (400, "bad_request"),
        ),
        ("{\"name\":7}".to_string(), (400, "bad_request")),
        (open_body("library/zebra"), (400, "bad_name")),
        (open_body("../hello"), (400, "bad_name")),
        (open_body("sub/hello"), (400, "bad_name")),
        (open_body("absent"), (404, "not_found")),
        (open_body("zebra"), (404, "not_found")),
    ];
    for (body, want) in cases {
        let reply = call(&f, "POST", OPEN, Some(&body));
        assert_eq!((reply.status, reply.code().as_str()), want, "{body}");
        assert_eq!(root_of(&f), "hello", "{body}");
    }
}

#[test]
fn openworkflow_while_another_process_holds_the_workspace_is_refused_and_keeps_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::write(project_workflows(&f).join("other.yml"), text_named("other")).unwrap();
    let owner = OtherOwner::start(f.project.path(), "20261024-0412-a7b3c");
    let refused = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(message_of(&refused, "run_id"), "20261024-0412-a7b3c");
    assert_eq!(root_of(&f), "hello");
    let absent = call(&f, "POST", OPEN, Some(&open_body("absent")));
    assert_eq!((absent.status, absent.code().as_str()), (404, "not_found"));
    drop(owner);
    let opened = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(root_of(&f), "other");
}

#[test]
fn the_open_path_answers_405_with_allow_post() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for method in ["GET", "PUT", "DELETE"] {
        let reply = call(&f, method, OPEN, None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (405, "method_not_allowed"),
            "{method}"
        );
        assert_eq!(reply.header("allow"), Some("POST"), "{method}");
    }
}

// ---------------------------------------------------------------------------------------------------------------
// A session with no workflow open (`flow view` with no name)

/// The body of a save (`with_hash`) or a check, with the name of the workflow when there is one.
fn named_body(name: Option<&str>, with_hash: bool) -> String {
    let mut body = Json::object();
    if let Some(name) = name {
        body.insert("name", Json::str(name));
    }
    body.insert("text", Json::str(HELLO));
    if with_hash {
        body.insert("base_hash", Json::Null);
    }
    body.compact()
}

#[test]
fn a_session_with_nothing_open_has_no_root_field_and_keeps_the_project_root() {
    let _serial = one_at_a_time();
    let mut f = build_fixture_placed(
        None,
        None,
        None,
        Placement::NothingOpen,
        leaked(Library::none()),
    );
    let json = session_of(&mut f);
    assert!(json.get("root").is_none(), "{json:?}");
    assert!(json.get("project_root").is_some(), "{json:?}");
    assert!(json.get("token").is_some(), "{json:?}");
}

#[test]
fn with_nothing_open_the_four_operations_on_the_root_are_409_no_workflow_open() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let before = listing(&project_workflows(&f));
    let calls = [
        ("GET", "/api/workflow", None),
        ("PUT", "/api/workflow", Some(save_body(HELLO, None))),
        ("POST", "/api/validate", Some(named_body(None, false))),
        ("POST", "/api/run", Some(run_body().to_string())),
    ];
    for (method, path, body) in calls {
        let reply = call(&f, method, path, body.as_deref());
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "no_workflow_open"),
            "{method} {path}: {}",
            reply.body
        );
        assert!(
            !message_of(&reply, "fix").is_empty(),
            "{method} {path} has a fix"
        );
    }
    // A name does not make a root of a workflow that is not open, even one that is in the folder.
    let mut run = Json::object();
    run.insert("name", Json::str("hello"));
    let mut params = Json::object();
    params.insert("goal", Json::str("Say hello"));
    run.insert("params", params);
    for (method, path, body) in [
        ("PUT", "/api/workflow", named_body(Some("hello"), true)),
        ("POST", "/api/validate", named_body(Some("hello"), false)),
        ("POST", "/api/run", run.compact()),
    ] {
        let reply = call(&f, method, path, Some(&body));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "no_workflow_open"),
            "{method} {path} named: {}",
            reply.body
        );
    }
    assert_eq!(
        listing(&project_workflows(&f)),
        before,
        "nothing was written"
    );
}

/// With nothing open there is nothing to trust: `no_workflow_open` is answered before the trust refusals, the person at
/// the terminal is not asked, and nothing is recorded as trusted, whatever the answer would have been.
#[test]
fn with_nothing_open_a_run_is_no_workflow_open_before_any_trust_check_and_nothing_is_asked() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let asked = Arc::new(AtomicUsize::new(0));
    let counted = asked.clone();
    play(
        &f,
        Arc::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            TrustAnswer::Yes
        }),
    );
    for body in [run_body().to_string(), {
        let mut named = Json::object();
        named.insert("name", Json::str("hello"));
        let mut params = Json::object();
        params.insert("goal", Json::str("Say hello"));
        named.insert("params", params);
        named.compact()
    }] {
        let reply = call(&f, "POST", "/api/run", Some(&body));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "no_workflow_open"),
            "{}",
            reply.body
        );
    }
    assert_eq!(asked.load(Ordering::SeqCst), 0, "nothing was asked");
    assert_eq!(
        f.entry.entered.load(Ordering::SeqCst),
        0,
        "no start was tried"
    );
    assert!(!f.project.path().join(".konductor/runs").exists());
}

/// A Run on a workflow opened from the page after a start with no name asks about that workflow: the question carries
/// its name and its bytes, and the run keeps those bytes.
#[test]
fn a_run_on_a_workflow_opened_after_nothing_was_open_asks_about_that_workflow_with_its_name_and_bytes(
) {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    // `other`, not the default `hello`, so a stale or default name cannot pass.
    let other = text_named("other");
    fs::write(project_workflows(&f).join("other.yml"), &other).unwrap();
    let opened = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    let shown = Arc::new(Mutex::new((String::new(), String::new())));
    let (into, record) = (
        shown.clone(),
        trusting(f.home.path().to_path_buf(), f.entry.repo_key()),
    );
    play(
        &f,
        Arc::new(move |request| {
            *into.lock().unwrap() = (
                request.name.to_string(),
                sha256_hex(request.found.text.as_bytes()),
            );
            record(request)
        }),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let (name, hash) = shown.lock().unwrap().clone();
    assert_eq!(name, "other");
    assert_eq!(hash, sha256_hex(other.as_bytes()));
    let seen = f.entry.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].workflow_hash(), Some(hash.as_str()));
    assert_eq!(seen[0].workflow_text(), Some(other.as_str()));
}

/// The same move as `the_root_moving_during_the_question_starts_nothing`, by an `open` and on a session that began
/// with nothing open: the answer was for `hello`, so nothing starts and nothing is recorded for `other`.
#[test]
fn opening_another_workflow_during_the_question_starts_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    fs::write(project_workflows(&f).join("other.yml"), text_named("other")).unwrap();
    let opened = call(&f, "POST", OPEN, Some(&open_body("hello")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    let (open, release) = open_question(&f, TrustAnswer::Yes);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    let moved = call(&f, "POST", OPEN, Some(&open_body("other")));
    assert_eq!(moved.status, 200, "{}", moved.body);
    release.send(()).unwrap();
    let reply = run.join().unwrap();
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (403, "read_only_workflow"),
        "{}",
        reply.body
    );
    assert!(f.entry.seen.lock().unwrap().is_empty());
    assert!(!f.project.path().join(".konductor/runs").exists());
}

#[test]
fn with_nothing_open_a_body_or_a_name_that_is_malformed_is_still_a_400_or_422_first() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let bad_name = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&named_body(Some("Not A Name"), true)),
    );
    assert_eq!(
        (bad_name.status, bad_name.code().as_str()),
        (400, "bad_name")
    );
    let bad_body = call(&f, "PUT", "/api/workflow", Some("[]"));
    assert_eq!(
        (bad_body.status, bad_body.code().as_str()),
        (400, "bad_request")
    );
    let no_goal = call(&f, "POST", "/api/run", Some("{\"params\":{}}"));
    assert_eq!(
        (no_goal.status, no_goal.code().as_str()),
        (422, "bad_params")
    );
}

#[test]
fn with_nothing_open_listruns_is_an_empty_list_and_not_a_refusal() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let reply = call(&f, "GET", "/api/runs", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.body, "{\"runs\":[]}");
}

#[test]
fn an_open_or_a_create_with_nothing_open_sets_the_root_and_the_four_operations_work() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let opened = call(&f, "POST", OPEN, Some(&open_body("hello")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    assert_eq!(root_of(&f), "hello");
    let hash = hash_of(&f);
    let changed = format!("{HELLO}# saved with nothing open at the start\n");
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&changed, Some(&hash))),
    );
    assert_eq!(saved.status, 200, "{}", saved.body);
    // The save went to the file that was opened.
    assert_eq!(
        fs::read_to_string(project_workflows(&f).join("hello.yml")).unwrap(),
        changed
    );
    let other = signed_in_placed(Placement::NothingOpen);
    let created = call(
        &other,
        "POST",
        CREATE,
        Some(&create_body("fresh", &text_named("fresh"))),
    );
    assert_eq!(created.status, 200, "{}", created.body);
    assert_eq!(root_of(&other), "fresh");
    assert_eq!(
        fs::read_to_string(project_workflows(&other).join("fresh.yml")).unwrap(),
        text_named("fresh")
    );
}

#[test]
fn a_copy_from_the_library_with_nothing_open_sets_the_root_and_the_old_name_is_then_read_only() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::NothingOpen, small_library());
    let copied = call(
        &f,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!(copied.status, 200, "{}", copied.body);
    assert_eq!(root_of(&f), "mine");
    assert_eq!(
        fs::read_to_string(project_workflows(&f).join("mine.yml")).unwrap(),
        shipped_text()
    );
    // The root moved from nothing to `mine`, so a page that still names another workflow is refused as a stale page.
    let stale = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&named_body(Some("hello"), true)),
    );
    assert_eq!(
        (stale.status, stale.code().as_str()),
        (403, "read_only_workflow"),
        "{}",
        stale.body
    );
    // After a second move (an open) the name of the copy is no longer the root, so it is stale too. This checks the
    // names the root answers to; the generation counter itself is pinned in the unit tests of `new_file.rs`.
    let opened = call(&f, "POST", OPEN, Some(&open_body("hello")));
    assert_eq!(opened.status, 200, "{}", opened.body);
    let stale = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&named_body(Some("mine"), true)),
    );
    assert_eq!(
        (stale.status, stale.code().as_str()),
        (403, "read_only_workflow"),
        "{}",
        stale.body
    );
}

/// The body of a check, which has a text and no `base_hash`.
fn check_body(text: &str) -> String {
    let mut body = Json::object();
    body.insert("text", Json::str(text));
    body.compact()
}

#[test]
fn with_nothing_open_the_409_comes_before_the_hash_the_text_and_the_name_checks() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NothingOpen);
    let too_large = "a".repeat(262_145);
    let mut bad_hash = Json::object();
    bad_hash.insert("text", Json::str(HELLO));
    bad_hash.insert("base_hash", Json::str("zz"));
    let mut other = Json::object();
    other.insert("name", Json::str("other"));
    other.insert("text", Json::str(HELLO));
    other.insert("base_hash", Json::Null);
    let calls = [
        ("a bad base_hash", "PUT", bad_hash.compact()),
        ("a text over the limit", "PUT", save_body(&too_large, None)),
        ("a text with errors", "PUT", save_body("a: [", None)),
        ("another name", "PUT", other.compact()),
        ("a text over the limit", "POST", check_body(&too_large)),
        ("a text with errors", "POST", check_body("a: [")),
    ];
    for (what, method, body) in calls {
        let path = if method == "PUT" {
            "/api/workflow"
        } else {
            "/api/validate"
        };
        let reply = call(&f, method, path, Some(&body));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "no_workflow_open"),
            "{method} {path} with {what}: {}",
            reply.body
        );
    }
    let other_read = call(&f, "GET", "/api/workflow?name=other", None);
    assert_eq!(
        (other_read.status, other_read.code().as_str()),
        (409, "no_workflow_open"),
        "a read of another name is not a 404: {}",
        other_read.body
    );
    // A `name` that is malformed, or given twice, is the 400 of the name format, before the 409.
    for query in ["?name=Not%20A%20Name", "?name=hello&name=hello"] {
        let reply = call(&f, "GET", &format!("/api/workflow{query}"), None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_name"),
            "{query}: {}",
            reply.body
        );
    }
}

#[test]
fn with_nothing_open_the_library_the_runs_and_the_workflows_of_the_project_answer_as_before() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::NothingOpen, small_library());
    let library = call(&f, "GET", "/api/library", None);
    assert_eq!(library.status, 200, "{}", library.body);
    let entry = call(&f, "GET", &entry_path("ready"), None);
    assert_eq!(entry.status, 200, "{}", entry.body);
    let workflows = call(&f, "GET", "/api/workflows", None);
    assert_eq!(workflows.status, 200, "{}", workflows.body);
    assert!(workflows.body.contains("\"hello\""), "{}", workflows.body);
    // A run that does not exist is 404 whether or not a workflow is open.
    let stop = call(&f, "POST", "/api/runs/20261024-0412-a7b3c/stop", Some("{}"));
    assert_eq!(
        (stop.status, stop.code().as_str()),
        (404, "not_found"),
        "{}",
        stop.body
    );
    let run = call(&f, "GET", "/api/runs/20261024-0412-a7b3c", None);
    assert_eq!(
        (run.status, run.code().as_str()),
        (404, "not_found"),
        "{}",
        run.body
    );
    let run_workflow = call(&f, "GET", "/api/runs/20261024-0412-a7b3c/workflow", None);
    assert_eq!(
        (run_workflow.status, run_workflow.code().as_str()),
        (404, "not_found"),
        "{}",
        run_workflow.body
    );
}
