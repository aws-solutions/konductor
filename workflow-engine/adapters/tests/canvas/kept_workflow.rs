// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use workflow_adapters::Library;
use workflow_core::json::Json;
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::trust::sha256_hex;

use crate::common::TempDir;
use crate::helpers::*;
use crate::run_helpers::*;

// ---------------------------------------------------------------------------------------------------------------
// The workflow a run used

fn workflow_path(run_id: &str) -> String {
    format!("/api/runs/{run_id}/workflow")
}

fn run_copy(project: &Path, run_id: &str) -> PathBuf {
    project
        .join(".konductor/runs")
        .join(run_id)
        .join("workflow.yml")
}

/// A run that has a state and no copy of its workflow, as a run of a version before copies were kept.
fn run_without_copy(f: &Fixture) -> String {
    put_run(
        f.project.path(),
        [StageStatus::Passed, StageStatus::Passed],
        RunStatus::Passed,
        false,
    )
}

/// What a read of the workflow of a run gives: the status, the code of an error, and the body.
fn read_workflow_of(f: &Fixture, run_id: &str) -> (u16, String, Json) {
    let reply = call(f, "GET", &workflow_path(run_id), None);
    (reply.status, reply.code(), reply.json())
}

#[test]
fn a_run_keeps_the_text_it_started_from_and_the_read_says_whether_the_file_changed() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-workflow-copy-hold");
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
    // The first stage waits on the pipe, so the run is open while the file is edited.
    wait_for_status(&f, &run_id, "running");
    // The copy is the bytes that were hashed, kept where only the owner reads them.
    let copy = fs::read(run_copy(f.project.path(), &run_id)).unwrap();
    assert_eq!(copy, HELLO.as_bytes());
    assert_eq!(sha256_hex(&copy), hash_of(&f));
    use std::os::unix::fs::PermissionsExt;
    let mode = fs::metadata(run_copy(f.project.path(), &run_id))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    // The file is as it was: the text, and `changed` false.
    let (status, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(status, 200, "{body:?}");
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(false)));
    // The reply holds those two fields and no other.
    let Json::Object(fields) = &body else {
        panic!("the reply is not an object");
    };
    assert_eq!(
        fields.keys().map(String::as_str).collect::<Vec<_>>(),
        ["changed", "text"]
    );
    // After an edit the read gives the old text and says the file changed.
    let edited = HELLO.replace("Say hello", "Say goodbye");
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&edited, Some(&hash_of(&f)))),
    );
    assert_eq!(saved.status, 200, "{}", saved.body);
    let (status, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(status, 200, "{body:?}");
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(true)));
    // Putting the text back makes the file the one the run used again.
    let restored = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(HELLO, Some(&hash_of(&f)))),
    );
    assert_eq!(restored.status, 200, "{}", restored.body);
    let (_, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(body.get("changed"), Some(&Json::Bool(false)));
    // A saved file that is gone no longer matches either.
    fs::remove_file(f.project.path().join(".konductor/workflows/hello.yml")).unwrap();
    let (status, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(status, 200, "{body:?}");
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(true)));
    // A copy whose bytes are not the ones the run hashed is refused, and its text is not shown.
    let swapped = HELLO.replace("Say hello", "swapped-marker-text");
    fs::write(run_copy(f.project.path(), &run_id), &swapped).unwrap();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(
        !reply.body.contains("swapped-marker-text"),
        "{}",
        reply.body
    );
    fs::write(run_copy(f.project.path(), &run_id), HELLO).unwrap();
    release_pipe(&fifo);
    wait_for_status(&f, &run_id, "passed");
}

/// A finished run of `workflow` that started from `scope` (`None` for a state from before the place was kept), whose
/// state records the hash of `copy` and whose folder holds `copy`.
fn run_of(f: &Fixture, workflow: &str, scope: Option<&str>, copy: &str) -> String {
    let run_id = run_without_copy(f);
    let state = f
        .project
        .path()
        .join(".konductor/runs")
        .join(&run_id)
        .join("state.json");
    let mut run = Run::from_text(&fs::read_to_string(&state).unwrap()).unwrap();
    run.workflow = workflow.to_string();
    run.scope = scope.map(str::to_string);
    run.workflow_hash = Some(sha256_hex(copy.as_bytes()));
    fs::write(&state, run.to_text()).unwrap();
    fs::write(run_copy(f.project.path(), &run_id), copy).unwrap();
    run_id
}

fn changed_of(f: &Fixture, run_id: &str) -> bool {
    let (status, code, body) = read_workflow_of(f, run_id);
    assert_eq!(status, 200, "{code} {body:?}");
    match body.get("changed") {
        Some(Json::Bool(changed)) => *changed,
        other => panic!("changed is {other:?}"),
    }
}

#[test]
fn a_run_of_a_user_workflow_is_compared_with_the_user_file_even_with_no_project_file_of_that_name()
{
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::write(user_file(&f, "mine"), HELLO).unwrap();
    assert!(!project_file(&f, "mine").exists());
    let run_id = run_of(&f, "mine", Some("user"), HELLO);
    assert!(!changed_of(&f, &run_id));
    // A project file of the same name does not stand in for it, whatever it holds.
    fs::write(project_file(&f, "mine"), "name: other\n").unwrap();
    assert!(!changed_of(&f, &run_id));
    // An edit of the user file does.
    fs::write(user_file(&f, "mine"), format!("{HELLO}# edited\n")).unwrap();
    assert!(changed_of(&f, &run_id));
}

#[test]
fn a_run_of_a_project_workflow_is_not_compared_with_a_user_file_of_that_name() {
    let _serial = one_at_a_time();
    let f = signed_in();
    fs::write(user_file(&f, "hello"), HELLO).unwrap();
    fs::write(project_file(&f, "hello"), format!("{HELLO}# edited\n")).unwrap();
    let run_id = run_of(&f, "hello", Some("project"), HELLO);
    assert!(changed_of(&f, &run_id));
    fs::write(project_file(&f, "hello"), HELLO).unwrap();
    assert!(!changed_of(&f, &run_id));
}

#[test]
fn a_run_of_a_shipped_workflow_is_compared_with_the_built_in_text() {
    let _serial = one_at_a_time();
    let shipped = shipped_text();
    let table = Library::from_rows(vec![row("built-in", Some(shipped.clone()))]).unwrap();
    let f = signed_in_library(Placement::Project, table);
    // A project file of the same name does not stand in for the built-in one.
    fs::write(project_file(&f, "built-in"), "name: other\n").unwrap();
    let same = run_of(&f, "built-in", Some("shipped"), &shipped);
    assert!(!changed_of(&f, &same));
    // A run of an earlier build's text reads as changed.
    let earlier = run_of(&f, "built-in", Some("shipped"), "name: earlier\n");
    assert!(changed_of(&f, &earlier));
}

#[test]
fn a_state_with_no_place_is_looked_up_as_a_bare_name() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_of(&f, "hello", None, HELLO);
    assert!(!changed_of(&f, &run_id));
    fs::write(project_file(&f, "hello"), format!("{HELLO}# edited\n")).unwrap();
    assert!(changed_of(&f, &run_id));
    fs::remove_file(project_file(&f, "hello")).unwrap();
    assert!(changed_of(&f, &run_id));
}

#[test]
fn a_run_from_a_place_this_build_does_not_know_reads_changed() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // The project file holds exactly the copy, so only the unknown place makes it read as changed.
    let run_id = run_of(&f, "hello", Some("future"), HELLO);
    assert_eq!(
        fs::read_to_string(project_file(&f, "hello")).unwrap(),
        HELLO
    );
    assert!(changed_of(&f, &run_id));
}

#[cfg(unix)]
#[test]
fn a_user_file_that_is_a_link_or_over_the_size_limit_reads_as_changed() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_of(&f, "mine", Some("user"), HELLO);
    fs::write(user_file(&f, "mine"), HELLO).unwrap();
    assert!(!changed_of(&f, &run_id));
    // A link to a file with the same text is not read.
    let real = f.home.path().join("real.yml");
    fs::write(&real, HELLO).unwrap();
    fs::remove_file(user_file(&f, "mine")).unwrap();
    std::os::unix::fs::symlink(&real, user_file(&f, "mine")).unwrap();
    assert!(changed_of(&f, &run_id));
    // A file over the size limit is not read, whatever its start holds.
    fs::remove_file(user_file(&f, "mine")).unwrap();
    let limit = workflow_core::limits::MAX_FILE_BYTES;
    fs::write(
        user_file(&f, "mine"),
        format!("{HELLO}{}", "#".repeat(limit)),
    )
    .unwrap();
    assert!(changed_of(&f, &run_id));
}

#[test]
fn a_state_that_records_no_hash_reads_changed_even_when_the_saved_file_has_the_text_of_the_copy() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // `put_run` writes a state with no `workflow_hash`, and the saved `hello.yml` holds exactly the copy.
    let run_id = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &run_id), HELLO).unwrap();
    assert_eq!(
        fs::read_to_string(f.project.path().join(".konductor/workflows/hello.yml")).unwrap(),
        HELLO
    );
    let (status, _, body) = read_workflow_of(&f, &run_id);
    assert_eq!(status, 200, "{body:?}");
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(true)));
}

/// A saved file that the server cannot open (mode 000) reads as changed, like one that is gone. Mode 000 stops no one
/// who is root, so a run as root fails and says why.
#[cfg(unix)]
#[test]
fn a_saved_file_the_server_cannot_open_reads_changed_and_the_copy_is_still_given() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &run_id), HELLO).unwrap();
    let saved = f.project.path().join(".konductor/workflows/hello.yml");
    fs::set_permissions(&saved, fs::Permissions::from_mode(0o000)).unwrap();
    let unreadable = fs::File::open(&saved).is_err();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    fs::set_permissions(&saved, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(
        unreadable,
        "mode 000 is still readable here (running as root), so this test would check nothing: run it as another user"
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    let body = reply.json();
    assert_eq!(body.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(body.get("changed"), Some(&Json::Bool(true)));
}

#[test]
fn a_run_with_no_copy_is_404_workflow_not_kept_and_an_unknown_run_is_404_not_found() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    let (status, code, body) = read_workflow_of(&f, &run_id);
    assert_eq!(
        (status, code.as_str()),
        (404, "workflow_not_kept"),
        "{body:?}"
    );
    assert!(body.get("text").is_none());
    for id in [
        "20261024-0412-zzzzz",
        "not-a-run-id",
        "..",
        "20261024-0412-a7b3c%2F..",
    ] {
        let (status, code, _) = read_workflow_of(&f, id);
        assert_eq!((status, code.as_str()), (404, "not_found"), "{id}");
    }
    // A project that never ran anything has no run folder to look in.
    let fresh = signed_in();
    let (status, code, _) = read_workflow_of(&fresh, "20261024-0412-a7b3c");
    assert_eq!((status, code.as_str()), (404, "not_found"));
}

#[test]
fn a_copy_that_is_a_link_is_refused_and_nothing_is_read_through_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    let outside = f.project.path().join("outside.yml");
    fs::write(&outside, "name: secret-text-outside\n").unwrap();
    std::os::unix::fs::symlink(&outside, run_copy(f.project.path(), &run_id)).unwrap();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(
        !reply.body.contains("secret-text-outside")
            && !reply.body.contains(f.project.path().to_str().unwrap()),
        "{}",
        reply.body
    );
}

#[test]
fn a_copy_that_is_not_a_file_is_refused() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    fs::create_dir(run_copy(f.project.path(), &run_id)).unwrap();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    // A pipe is not a file either, and is not opened, so the read does not wait for a writer.
    let piped = run_without_copy(&f);
    assert!(Command::new("mkfifo")
        .arg(run_copy(f.project.path(), &piped))
        .status()
        .unwrap()
        .success());
    let reply = call(&f, "GET", &workflow_path(&piped), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
}

#[test]
fn a_copy_over_the_size_limit_of_a_workflow_is_refused_and_one_at_the_limit_is_read() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let limit = workflow_core::limits::MAX_FILE_BYTES;
    let fits = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &fits), "#".repeat(limit)).unwrap();
    let (status, _, body) = read_workflow_of(&f, &fits);
    assert_eq!(status, 200);
    assert_eq!(
        body.get("text").and_then(Json::as_str).map(str::len),
        Some(limit)
    );
    let over = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &over), "#".repeat(limit + 1)).unwrap();
    let reply = call(&f, "GET", &workflow_path(&over), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(!reply.body.contains('#'), "{}", reply.body);
}

#[test]
fn a_copy_that_is_not_utf8_is_refused() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    fs::write(run_copy(f.project.path(), &run_id), [0x66, 0xff, 0xfe]).unwrap();
    let reply = call(&f, "GET", &workflow_path(&run_id), None);
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
}

#[test]
fn the_workflow_of_a_run_is_guarded_like_the_other_reads_and_listed_as_served() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let run_id = run_without_copy(&f);
    assert_list_is_guarded(&f, &workflow_path(&run_id));
    // A trailing slash, or another suffix, is another path.
    for path in [
        format!("/api/runs/{run_id}/workflow/"),
        format!("/api/runs/{run_id}/workflows"),
        "/api/runs//workflow".to_string(),
    ] {
        assert_eq!(call(&f, "GET", &path, None).code(), "not_found", "{path}");
    }
}
