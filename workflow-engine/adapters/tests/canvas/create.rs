// SPDX-License-Identifier: Apache-2.0

use std::collections::BTreeMap;
use std::fs;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicUsize};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use workflow_adapters::canvas::{
    CanvasConfig, CanvasServer, OpenRoot, MAX_WAITS_IN_ALL, MAX_WAITS_PER_RUN,
};
use workflow_adapters::run_lock::Peek;
use workflow_adapters::{FileRunLock, FileSource, Library, Scope, SystemClock};
use workflow_core::json::Json;
use workflow_core::trust::sha256_hex;

use crate::common::TempDir;
use crate::helpers::*;

#[test]
fn a_create_writes_the_bytes_as_sent_and_moves_the_root() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // No final newline, a CRLF and a byte order mark are kept as they are.
    let text = format!("\u{feff}{}\r\n# no final newline", text_named("fresh"));
    let reply = create(&f, "fresh", &text);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let doc = reply.json();
    assert_eq!(doc.get("name").and_then(Json::as_str), Some("fresh"));
    assert_eq!(doc.get("text").and_then(Json::as_str), Some(text.as_str()));
    assert_eq!(
        doc.get("hash").and_then(Json::as_str),
        Some(sha256_hex(text.as_bytes()).as_str())
    );
    assert_eq!(doc.get("read_only"), Some(&Json::Bool(false)));
    assert_eq!(
        fs::read(project_workflows(&f).join("fresh.yml")).unwrap(),
        text.as_bytes()
    );
    // The root is the new file, and the old name is not the root any more.
    let now = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(now.get("name").and_then(Json::as_str), Some("fresh"));
    assert_eq!(now.get("text"), doc.get("text"));
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=hello", None).status,
        404
    );
}

#[test]
fn a_create_from_a_user_file_root_writes_to_the_project_and_needs_trust() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::UserFile);
    let reply = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert!(project_workflows(&f).join("fresh.yml").is_file());
    assert!(!f
        .home
        .path()
        .join(".konductor/workflows/fresh.yml")
        .exists());
    // The new file is a project file, so it asks for trust where a user file would not.
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!((run.status, run.code().as_str()), (409, "trust_required"));
}

#[test]
fn create_refuses_in_the_order_of_the_contract() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let big = "a".repeat(262_145);
    let reply = |body: &str| call(&f, "POST", CREATE, Some(body));
    let code = |body: &str| reply(body).code();
    // The shape before the name, the name before the size, the size before the check.
    assert_eq!(code("{\"name\":\"Bad\",\"text\":5}"), "bad_request");
    assert_eq!(code(&create_body("Bad", &big)), "bad_name");
    assert_eq!(code(&create_body("fresh", &big)), "too_large");
    assert_eq!(
        code(&create_body("hello", "not: [valid")),
        "invalid_workflow"
    );
    // The check before the state of the folder, and a taken name before a run that is active.
    let no_project = signed_in_placed(Placement::NoProject);
    assert_eq!(
        call(
            &no_project,
            "POST",
            CREATE,
            Some(&create_body("fresh", "not: [valid"))
        )
        .code(),
        "invalid_workflow"
    );
    let dir = TempDir::new("canvas-create-order");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let busy = signed_in_with(Some(fifo.clone()));
    trust(&busy);
    let run = call(&busy, "POST", "/api/run", Some(run_body()));
    assert_eq!(run.status, 202);
    let run_id = message_of(&run, "run_id");
    let taken = create(&busy, "hello", &text_named("hello"));
    assert_eq!((taken.status, taken.code().as_str()), (409, "conflict"));
    fs::write(&fifo, "go").unwrap();
    wait_for_status(&busy, &run_id, "passed");
}

#[test]
fn a_create_of_a_taken_name_is_a_conflict_with_no_hash_and_leaves_the_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let before = fs::read(project_workflows(&f).join("hello.yml")).unwrap();
    let reply = create(
        &f,
        "hello",
        &text_named("hello").replace("Say hello", "Changed"),
    );
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    assert!(reply.json().get("current_hash").is_none());
    assert_eq!(
        fs::read(project_workflows(&f).join("hello.yml")).unwrap(),
        before
    );
    assert_eq!(root_of(&f), "hello");
}

#[cfg(unix)]
#[test]
fn a_create_never_follows_a_link_in_the_way() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let folder = project_workflows(&f);
    let outside = f.project.path().join("outside.yml");
    fs::write(&outside, "outside").unwrap();
    std::os::unix::fs::symlink(&outside, folder.join("linked.yml")).unwrap();
    fs::create_dir(folder.join("dir.yml")).unwrap();
    fs::write(folder.join("binary.yml"), [0xff_u8, 0xfe]).unwrap();
    fs::write(folder.join("big.yml"), vec![b'#'; 262_145]).unwrap();
    for name in ["linked", "dir", "binary", "big"] {
        let reply = create(&f, name, &text_named(name));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, "conflict"),
            "{name}"
        );
    }
    assert_eq!(fs::read(&outside).unwrap(), b"outside");
    assert!(folder.join("dir.yml").is_dir());
    assert_eq!(
        fs::read(folder.join("binary.yml")).unwrap(),
        [0xff_u8, 0xfe]
    );
    assert_eq!(root_of(&f), "hello");
}

/// A file that the server cannot read has the name, so it is a conflict. A folder that it cannot list says nothing
/// about the name, so that is a failure of its own storage. Mode 000 stops no one who is root, so a run as root fails.
#[cfg(unix)]
#[test]
fn a_create_over_an_unreadable_file_is_a_conflict_and_in_an_unreadable_folder_a_storage_error() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let f = signed_in();
    let folder = project_workflows(&f);
    let locked = folder.join("locked.yml");
    fs::write(&locked, "x").unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    // The CI runners are not root (`runs-on: ubuntu-latest`, no container), so this holds there. A run as root would
    // check nothing here, so it fails and says why instead of passing.
    assert!(
        fs::File::open(&locked).is_err(),
        "mode 000 is still readable here (running as root), so this test would check nothing: run it as another user"
    );
    let reply = create(&f, "locked", &text_named("locked"));
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o644)).unwrap();

    fs::set_permissions(&folder, fs::Permissions::from_mode(0o000)).unwrap();
    let reply = create(&f, "fresh", &text_named("fresh"));
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!((reply.status, reply.code().as_str()), (500, "io_error"));
    assert!(!folder.join("fresh.yml").exists());
}

#[cfg(unix)]
#[test]
fn a_create_into_a_linked_workflow_folder_is_refused() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let folder = project_workflows(&f);
    let real = f.project.path().join(".konductor/real");
    fs::rename(&folder, &real).unwrap();
    std::os::unix::fs::symlink(&real, &folder).unwrap();
    let before = listing(&real);
    let reply = create(&f, "fresh", &text_named("fresh"));
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    assert_eq!(
        listing(&real),
        before,
        "nothing was written through the link"
    );
}

#[test]
fn with_no_project_folder_create_answers_no_project() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::NoProject);
    let before = listing(&project_workflows(&f));
    let reply = create(&f, "fresh", &text_named("fresh"));
    assert_eq!((reply.status, reply.code().as_str()), (409, "no_project"));
    assert_eq!(message_of(&reply, "fix"), NO_PROJECT_FIX);
    assert!(message_of(&reply, "error").contains("no project folder to write in"));
    assert_eq!(listing(&project_workflows(&f)), before);
    assert_eq!(root_of(&f), "hello");
}

#[test]
fn create_and_save_answer_the_same_for_the_same_text() {
    let _serial = one_at_a_time();
    let saver = signed_in();
    let creator = signed_in();
    let hello_hash = hash_of(&saver);
    let no_name = |extra: &str| {
        HELLO
            .replace("name: hello\n", "")
            .replace("Say hello", &format!("Say hello{extra}"))
    };
    let cases: Vec<(&str, String)> = vec![
        ("empty", String::new()),
        ("nul", no_name("\u{0}")),
        ("over the limit", "a".repeat(262_145)),
        ("name mismatch", text_named("other")),
        ("unknown key", format!("{}extra: 1\n", no_name(""))),
        ("missing key", no_name("").replace("version: 0.1.0\n", "")),
        (
            "key of a later slice",
            format!("{}    outputs: [a.md]\n", no_name("")),
        ),
        (
            "missing prompt file",
            format!("{}    prompt_file: absent.md\n", no_name("")),
        ),
        ("valid", no_name("")),
    ];
    let shape = |reply: &Reply| {
        let diagnostics: Vec<String> = reply
            .json()
            .get("diagnostics")
            .and_then(Json::as_array)
            .map(|list| {
                list.iter()
                    .map(|d| {
                        ["code", "path", "line", "column"]
                            .iter()
                            .map(|k| format!("{:?}", d.get(k)))
                            .collect::<Vec<_>>()
                            .join(" ")
                    })
                    .collect()
            })
            .unwrap_or_default();
        (reply.status, reply.code(), diagnostics)
    };
    for (label, text) in cases {
        let saved = call(
            &saver,
            "PUT",
            "/api/workflow",
            Some(&save_body(&text, Some(&hello_hash))),
        );
        let created = create(&creator, "fresh", &text);
        let (save_status, save_code, save_diagnostics) = shape(&saved);
        let (create_status, create_code, create_diagnostics) = shape(&created);
        assert_eq!(
            create_status, save_status,
            "{label}: {} {}",
            created.body, saved.body
        );
        assert_eq!(create_code, save_code, "{label}");
        assert_eq!(create_diagnostics, save_diagnostics, "{label}");
    }
}

#[test]
fn create_reads_prompt_files_from_the_destination_folder() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::UserFile);
    let text = format!("{}    prompt_file: p.md\n", text_named("fresh"));
    // The prompt file is beside the root, in the user's folder, and not where the new file will be.
    fs::write(f.home.path().join(".konductor/workflows/p.md"), "Say it.").unwrap();
    let refused = create(&f, "fresh", &text);
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (422, "invalid_workflow")
    );
    fs::create_dir_all(project_workflows(&f)).unwrap();
    fs::write(project_workflows(&f).join("p.md"), "Say it.").unwrap();
    assert_eq!(create(&f, "fresh", &text).status, 200);
}

#[test]
fn after_a_create_the_old_name_is_read_only_and_not_found() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let hash = hash_of(&f);
    assert_eq!(create(&f, "fresh", &text_named("fresh")).status, 200);
    let named = |text: &str| format!("{{\"name\":\"hello\",\"text\":{:?}}}", text);
    let save = format!(
        "{{\"name\":\"hello\",\"text\":{:?},\"base_hash\":\"{hash}\"}}",
        HELLO
    );
    for (method, path, body) in [
        ("PUT", "/api/workflow", save),
        ("POST", "/api/validate", named(HELLO)),
        (
            "POST",
            "/api/run",
            "{\"name\":\"hello\",\"params\":{\"goal\":\"x\"}}".to_string(),
        ),
    ] {
        let reply = call(&f, method, path, Some(&body));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (403, "read_only_workflow"),
            "{method} {path}"
        );
    }
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=hello", None).status,
        404
    );
}

#[test]
fn a_same_name_create_from_a_user_root_is_safe_for_the_old_page() {
    let _serial = one_at_a_time();
    let f = signed_in_placed(Placement::UserFile);
    let user_hash = hash_of(&f);
    let text = format!("{}# the project's own\n", text_named("hello"));
    let created = create(&f, "hello", &text);
    assert_eq!(created.status, 200, "{}", created.body);
    let project_file = project_workflows(&f).join("hello.yml");
    assert_eq!(fs::read_to_string(&project_file).unwrap(), text);
    // The page that still shows the user's file sends the hash it holds, and writes nothing.
    let save = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&format!("{HELLO}# edited\n"), Some(&user_hash))),
    );
    assert_eq!((save.status, save.code().as_str()), (409, "conflict"));
    assert_eq!(fs::read_to_string(&project_file).unwrap(), text);
    let user_file = f.home.path().join(".konductor/workflows/hello.yml");
    assert_eq!(fs::read_to_string(user_file).unwrap(), HELLO);
    // A run of the new file is a project file's run, which asks for trust.
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!((run.status, run.code().as_str()), (409, "trust_required"));
    // A read gives the new document, whose hash is not the one the old page holds.
    let read = call(&f, "GET", "/api/workflow", None).json();
    assert_ne!(
        read.get("hash").and_then(Json::as_str),
        Some(user_hash.as_str())
    );
}

#[test]
fn every_refusal_leaves_the_root_and_the_folder() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let before = listing(&project_workflows(&f));
    let big = "a".repeat(262_145);
    for body in [
        "{\"name\":\"fresh\"}".to_string(),
        create_body("Bad", &text_named("fresh")),
        create_body("fresh", &big),
        create_body("fresh", "not: [valid"),
        create_body("hello", &text_named("hello")),
    ] {
        let reply = call(&f, "POST", CREATE, Some(&body));
        assert!(reply.status >= 400, "{}", reply.body);
        assert_eq!(root_of(&f), "hello");
        assert_eq!(listing(&project_workflows(&f)), before);
    }
}

#[test]
fn a_create_during_a_held_run_is_refused_and_works_after_it_ends() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("canvas-create-hold");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let f = signed_in_with(Some(fifo.clone()));
    trust(&f);
    let run = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(run.status, 202);
    let run_id = message_of(&run, "run_id");
    wait_for_status(&f, &run_id, "running");
    let refused = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "already_running")
    );
    assert_eq!(message_of(&refused, "run_id"), run_id);
    assert!(!project_workflows(&f).join("fresh.yml").exists());
    assert_eq!(root_of(&f), "hello");
    fs::write(&fifo, "go").unwrap();
    wait_for_status(&f, &run_id, "passed");
    // The run's state says `passed` a moment before its thread gives the workspace lock back. That window is real, so
    // the test waits for the lock itself to be free, for a bounded time, and only then asks for the create.
    let until = Instant::now() + Duration::from_secs(10);
    while FileRunLock::peek(f.project.path()).unwrap() != Peek::Free {
        assert!(
            Instant::now() < until,
            "the workspace lock was still held 10 seconds after run {run_id} read passed"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(create(&f, "fresh", &text_named("fresh")).status, 200);
}

#[test]
fn eight_creates_of_one_name_through_two_servers_give_one_success() {
    let _serial = one_at_a_time();
    let first = signed_in();
    // A second server on the same project, as a second `flow view` would be.
    let entry = Arc::new(TestEntry {
        project: first.project.path().to_path_buf(),
        home: first.home.path().to_path_buf(),
        hold: None,
        live: None,
        harness_missing: AtomicBool::new(false),
        start_gate: None,
        start_entered: Mutex::new(None),
        console: Mutex::new(None),
        replies: Mutex::new(BTreeMap::new()),
        seen: Mutex::new(Vec::new()),
        check_script: Mutex::new(None),
        entered: AtomicUsize::new(0),
        typed: Mutex::new(None),
        asker: Mutex::new(None),
        question_open: Arc::new(AtomicBool::new(false)),
        on_reservation: Mutex::new(None),
        can_ask: AtomicBool::new(true),
        knows_trust: AtomicBool::new(true),
    });
    let second = CanvasServer::start(CanvasConfig {
        root: Some(OpenRoot {
            name: "hello".to_string(),
            source: FileSource::under(first.project.path()),
            scope: Scope::Project,
        }),
        new_files: Ok(FileSource::under(first.project.path())),
        library: leaked(Library::none()),
        project_root: first.project.path().to_path_buf(),
        home: Some(first.home.path().to_path_buf()),
        harness: "fake".to_string(),
        konductor_version: "1.2.3-test".to_string(),
        page_dir: first._page.path().to_path_buf(),
        port: None,
        launch_code: CODE.to_string(),
        entry,
        clock: Arc::new(SystemClock),
        wait_tick: Duration::from_millis(10),
        owner_check: OWNER_CHECK,
        max_waits_per_run: MAX_WAITS_PER_RUN,
        max_waits_in_all: MAX_WAITS_IN_ALL,
    })
    .expect("the second server starts");
    let second_port = second.port();
    let token_of = |port: u16| {
        let reply = call_at(
            port,
            None,
            "POST",
            "/api/session",
            Some(&format!("{{\"code\":\"{CODE}\"}}")),
            &|_, v| Some(v),
        );
        message_of(&reply, "token")
    };
    let second_token = token_of(second_port);
    let first_token = first.token.clone().unwrap();
    let barrier = Arc::new(std::sync::Barrier::new(8));
    let workers: Vec<_> = (0..8)
        .map(|n| {
            let barrier = Arc::clone(&barrier);
            let (port, token) = if n % 2 == 0 {
                (first.port, first_token.clone())
            } else {
                (second_port, second_token.clone())
            };
            std::thread::spawn(move || {
                let text = format!("{}# writer {n}\n", text_named("fresh"));
                barrier.wait();
                let reply = call_at(
                    port,
                    Some(&token),
                    "POST",
                    CREATE,
                    Some(&create_body("fresh", &text)),
                    &|_, v| Some(v),
                );
                (reply.status, text)
            })
        })
        .collect();
    let outcomes: Vec<(u16, String)> = workers.into_iter().map(|w| w.join().unwrap()).collect();
    let winners: Vec<_> = outcomes
        .iter()
        .filter(|(status, _)| *status == 200)
        .collect();
    assert_eq!(winners.len(), 1, "{outcomes:?}");
    assert!(outcomes
        .iter()
        .all(|(status, _)| *status == 200 || *status == 409));
    assert_eq!(
        fs::read_to_string(project_workflows(&first).join("fresh.yml")).unwrap(),
        winners[0].1
    );
    second.stop(Duration::from_secs(5));
}

#[test]
fn the_create_path_answers_405_with_allow_and_no_other_method() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for method in ["PUT", "DELETE"] {
        let reply = call(&f, method, CREATE, None);
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (405, "method_not_allowed"),
            "{method}"
        );
        assert_eq!(reply.header("allow"), Some("GET, POST"), "{method}");
    }
    // The path of the root is another path, and `/api/workflows/x` is no path.
    assert_eq!(call(&f, "GET", "/api/workflows/x", None).status, 404);
}
