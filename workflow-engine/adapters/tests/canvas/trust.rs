// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use workflow_adapters::canvas::TrustAnswer;
use workflow_adapters::{FileSource, FileTrustStore};
use workflow_core::json::Json;
use workflow_core::ports::TrustStore;
use workflow_core::trust::sha256_hex;

use crate::helpers::*;
use crate::open::{open_body, OPEN};
use crate::run_helpers::*;

// ---------------------------------------------------------------------------------------------------------------
// Runs

/// The `name` of a run is optional and must be the root: after the body, a malformed one is `bad_name` and another one is
/// `read_only_workflow`, and both come before anything about the file or the trust is looked at.
#[test]
fn a_run_may_name_the_root_and_any_other_name_is_refused_before_anything_starts() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let with_name = |name: &str, params: &str| format!("{{\"name\":{name},\"params\":{params}}}");
    let goal = "{\"goal\":\"Say hello\"}";
    // The root passes the name check and meets the next one, the trust of the untrusted fixture.
    let root = call(&f, "POST", "/api/run", Some(&with_name("\"hello\"", goal)));
    assert_eq!(root.code(), "trust_required", "{}", root.body);
    let other = call(&f, "POST", "/api/run", Some(&with_name("\"other\"", goal)));
    assert_eq!(
        (other.status, other.code().as_str()),
        (403, "read_only_workflow")
    );
    assert!(other.body.contains("Reload the page"), "{}", other.body);
    let bad = call(
        &f,
        "POST",
        "/api/run",
        Some(&with_name("\"Not A Name\"", goal)),
    );
    assert_eq!((bad.status, bad.code().as_str()), (400, "bad_name"));
    // The body comes first: a missing goal is refused whatever the name is.
    let no_goal = call(&f, "POST", "/api/run", Some(&with_name("\"other\"", "{}")));
    assert_eq!(no_goal.code(), "bad_params");
    // A name that is not a string is a bad request.
    let number = call(&f, "POST", "/api/run", Some(&with_name("5", goal)));
    assert_eq!(number.code(), "bad_request");
}

#[test]
fn a_run_of_an_untrusted_workflow_is_refused_with_the_command_to_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_required")
    );
    let json = reply.json();
    let fix = json.get("fix").and_then(Json::as_str).unwrap();
    assert!(fix.contains("`konductor flow trust hello`"), "{fix}");
    assert_eq!(
        fix.matches('`').count(),
        2,
        "the command is the only text in backticks"
    );
    // Nothing was started: the runs folder was not even made.
    assert!(!f.project.path().join(".konductor/runs").exists());
}

fn hello_path(f: &Fixture) -> PathBuf {
    f.project.path().join(".konductor/workflows/hello.yml")
}

#[test]
fn each_answer_of_the_terminal_maps_to_its_code() {
    let _serial = one_at_a_time();
    const UNTRUSTED: &str =
        "This recipe is not trusted yet, and flow view cannot ask in its terminal.";
    let table = [
        (
            TrustAnswer::No,
            "trust_declined",
            Some("declined"),
            "You answered no in the flow view terminal, so it will not ask about this version of the recipe again until \
             flow view restarts.",
        ),
        (
            TrustAnswer::Busy,
            "trust_pending",
            None,
            "A trust question is already open in the terminal of flow view.",
        ),
        (
            TrustAnswer::TimedOut,
            "trust_required",
            Some("timed_out"),
            "The question in the flow view terminal timed out.",
        ),
        (
            TrustAnswer::Cancelled,
            "trust_required",
            Some("ended"),
            "The question in the flow view terminal ended before an answer, so nothing was trusted.",
        ),
        (
            TrustAnswer::TooLong,
            "trust_required",
            Some("cannot_ask"),
            UNTRUSTED,
        ),
        (
            TrustAnswer::Cooldown,
            "trust_required",
            Some("cooldown"),
            "A trust question ended moments ago, so flow view waits 10 seconds before it asks again.",
        ),
        (
            TrustAnswer::Capped,
            "trust_required",
            Some("capped"),
            "flow view stopped asking after three questions went unanswered or were refused. It asks again after it \
             restarts.",
        ),
        (
            TrustAnswer::Locked,
            "trust_required",
            Some("locked"),
            "A run is using this project right now, so flow view cannot ask. Wait for it to end, then press Run again.",
        ),
        (
            TrustAnswer::Unavailable,
            "trust_required",
            Some("cannot_ask"),
            UNTRUSTED,
        ),
    ];
    for (answer, code, reason, text) in table {
        // Every refusal for trust has a `fix` and a `reason`; the other answers have neither.
        let has_fix = reason.is_some();
        let f = signed_in();
        play(&f, Arc::new(move |_| answer));
        let reply = call(&f, "POST", "/api/run", Some(run_body()));
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (409, code),
            "{answer:?}"
        );
        assert_eq!(reply.json().get("fix").is_some(), has_fix, "{answer:?}");
        assert_eq!(
            reply.json().get("reason").and_then(Json::as_str),
            reason,
            "{answer:?}"
        );
        // The command that trusts the workflow is the `fix`, never part of the sentence.
        if has_fix {
            assert_eq!(
                reply.json().get("fix").and_then(Json::as_str),
                Some(
                    "Run `konductor flow trust hello` in a terminal in the project folder, then press Run again."
                ),
                "{answer:?}"
            );
        }
        let said = reply
            .json()
            .get("error")
            .and_then(Json::as_str)
            .unwrap_or("")
            .to_string();
        assert_eq!(said, text, "{answer:?}");
        // The question is asked once and the start is not tried again, and nothing began.
        assert_eq!(f.entry.entered.load(Ordering::SeqCst), 1, "{answer:?}");
        assert!(!f.project.path().join(".konductor/runs").exists());
    }
    let f = signed_in();
    play(
        &f,
        trusting(f.home.path().to_path_buf(), f.entry.repo_key()),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    assert_eq!(f.entry.entered.load(Ordering::SeqCst), 2);
}

#[test]
fn no_question_is_put_when_the_workflow_is_already_trusted() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let asked = Arc::new(AtomicUsize::new(0));
    let counted = asked.clone();
    play(
        &f,
        Arc::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            TrustAnswer::No
        }),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    assert_eq!(asked.load(Ordering::SeqCst), 0);
}

#[test]
fn a_save_during_the_question_does_not_change_what_runs() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = hello_path(&f);
    let shown = Arc::new(Mutex::new(String::new()));
    let (seen_hash, rewrite) = (shown.clone(), path.clone());
    let record = trusting(f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            *seen_hash.lock().unwrap() = sha256_hex(request.found.text.as_bytes());
            let answer = record(request);
            // The page saves other bytes while the person reads.
            fs::write(&rewrite, HELLO.replace("Say hello", "Say something else")).unwrap();
            answer
        }),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let shown = shown.lock().unwrap().clone();
    let seen = f.entry.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].workflow_hash(), Some(shown.as_str()));
    assert_eq!(seen[0].workflow_text(), Some(HELLO));
    // The file on disk is the new one: the run did not read it.
    drop(seen);
    assert!(fs::read_to_string(&path)
        .unwrap()
        .contains("Say something else"));
}

#[test]
fn a_workflow_that_is_still_untrusted_after_a_yes_is_asked_once_and_refused() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let asked = Arc::new(AtomicUsize::new(0));
    let counted = asked.clone();
    // A yes that records nothing, as a record that could not be written.
    play(
        &f,
        Arc::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            TrustAnswer::Yes
        }),
    );
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_required")
    );
    assert!(reply.json().get("fix").is_some());
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    assert_eq!(f.entry.entered.load(Ordering::SeqCst), 2);
}

/// The root moves by a `create` here. An `open` takes the same two locks and bumps the same `generation`, and
/// `opening_another_workflow_during_the_question_starts_nothing` runs it with an `open` on a session that began with
/// nothing open.
#[test]
fn the_root_moving_during_the_question_starts_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (open, release) = open_question(&f, TrustAnswer::Yes);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    // The server is not held while the question is open: a create answers, and it moves the root.
    let created = create(&f, "other", &text_named("other"));
    assert_eq!(created.status, 200, "{}", created.body);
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
fn stop_during_the_question_answers_trust_required_and_starts_nothing() {
    let _serial = one_at_a_time();
    let mut f = signed_in();
    let (open, release) = open_question(&f, TrustAnswer::Yes);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    // The stop is not held up by the question, which holds no lock of the server.
    f.server.take().unwrap().stop(Duration::from_secs(5));
    release.send(()).unwrap();
    let reply = run.join().unwrap();
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_required"),
        "{}",
        reply.body
    );
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("flow view is stopping, so nothing was trusted.")
    );
    assert_eq!(
        reply.json().get("reason").and_then(Json::as_str),
        Some("stopping")
    );
    assert!(f.entry.seen.lock().unwrap().is_empty());
}

#[test]
fn other_calls_are_answered_while_a_question_is_open() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (open, release) = open_question(&f, TrustAnswer::No);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    let listed = call(&f, "GET", "/api/workflows", None);
    assert_eq!(listed.status, 200, "{}", listed.body);
    let created = create(&f, "second", &text_named("second"));
    assert_eq!(created.status, 200, "{}", created.body);
    release.send(()).unwrap();
    assert_eq!(run.join().unwrap().code(), "trust_declined");
}

/// While a question is open no other Run starts, whatever its workflow: it would write to the terminal that the person
/// is reading. Here the workflow is trusted by a record made elsewhere while the question is open, so only the open
/// question can be the reason for the refusal.
#[test]
fn a_run_of_a_trusted_workflow_is_refused_while_a_question_is_open() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (open_tx, open_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let (open_tx, release_rx) = (Mutex::new(open_tx), Mutex::new(release_rx));
    let entry = f.entry.clone();
    play(
        &f,
        Arc::new(move |_| {
            entry.question_open.store(true, Ordering::SeqCst);
            let _ = open_tx.lock().unwrap().send(());
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(20));
            entry.question_open.store(false, Ordering::SeqCst);
            TrustAnswer::No
        }),
    );
    let _open = OpenOnDrop(release_tx.clone());
    let run = post_run_in_a_thread(&f);
    open_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_pending"),
        "{}",
        reply.body
    );
    assert!(reply.json().get("fix").is_none());
    assert!(f.entry.seen.lock().unwrap().is_empty());
    assert!(!f.project.path().join(".konductor/runs").exists());
    release_tx.send(()).unwrap();
    assert_eq!(run.join().unwrap().code(), "trust_declined");
    // The question is over, so a Run of the trusted workflow starts.
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
}

/// The place for the question is taken when the start is refused for trust, under the lock for starts, and not when the
/// entry begins to show the question. Here the asker never takes the place itself, so a start that is refused as
/// pending between the refusal and the question can only be refused because of that first step.
#[test]
fn a_start_between_the_reservation_and_the_question_is_refused_as_pending() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (reached_tx, reached_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let (reached_tx, release_rx) = (Mutex::new(reached_tx), Mutex::new(release_rx));
    play(
        &f,
        Arc::new(move |_| {
            // The entry is asked, which is after the place was taken and before anything is shown.
            let _ = reached_tx.lock().unwrap().send(());
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(20));
            TrustAnswer::No
        }),
    );
    let _open = OpenOnDrop(release_tx.clone());
    let run = post_run_in_a_thread(&f);
    reached_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the entry was asked");
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_pending"),
        "{}",
        reply.body
    );
    assert!(f.entry.seen.lock().unwrap().is_empty());
    release_tx.send(()).unwrap();
    assert_eq!(run.join().unwrap().code(), "trust_declined");
    // The place is let go with the answer, so a start now goes through.
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
}

/// The place for the question is taken while the server holds the lock for starts: a second start that arrives before
/// the entry takes the place waits on that lock, and it finds the place taken when it gets it. Taken after the lock is
/// let go, the second start would run its checks and be refused for trust, not as pending.
#[test]
fn the_place_for_the_question_is_taken_under_the_lock_for_starts() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (reached_tx, reached_rx) = mpsc::channel::<()>();
    let (go_tx, go_rx) = mpsc::channel::<()>();
    let (reached_tx, go_rx) = (Mutex::new(reached_tx), Mutex::new(go_rx));
    *f.entry.on_reservation.lock().unwrap() = Some(Arc::new(move || {
        let _ = reached_tx.lock().unwrap().send(());
        let _ = go_rx.lock().unwrap().recv_timeout(Duration::from_secs(20));
    }));
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let release_rx = Mutex::new(release_rx);
    play(
        &f,
        Arc::new(move |_| {
            let _ = release_rx
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(20));
            TrustAnswer::No
        }),
    );
    let _open = OpenOnDrop(release_tx.clone());
    let _go = OpenOnDrop(go_tx.clone());
    let first = post_run_in_a_thread(&f);
    reached_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the server reached the reservation");
    // The first start has been counted; a second one that got past the lock would count at once, and the wait is the
    // time that it is given to do so.
    let counted = f.entry.entered.load(Ordering::SeqCst);
    let second = post_run_in_a_thread(&f);
    let deadline = Instant::now() + Duration::from_millis(300);
    while Instant::now() < deadline && f.entry.entered.load(Ordering::SeqCst) == counted {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        f.entry.entered.load(Ordering::SeqCst),
        counted,
        "a second start ran its checks before the place was taken"
    );
    go_tx.send(()).unwrap();
    let reply = second.join().unwrap();
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_pending"),
        "{}",
        reply.body
    );
    release_tx.send(()).unwrap();
    assert_eq!(first.join().unwrap().code(), "trust_declined");
}

/// A refusal that comes before anything is asked lets the place go too: the entry has no terminal here, so the Run is
/// refused for trust, and a Run after a trust made elsewhere starts.
#[test]
fn the_place_for_the_question_is_let_go_when_nothing_was_asked() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(
        (reply.status, reply.code().as_str()),
        (409, "trust_required"),
        "{}",
        reply.body
    );
    assert!(!f.entry.question_open.load(Ordering::SeqCst));
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
}

/// A yes trusts the text of the workflow and not the goal of the Run that asked. The next Run of the same bytes with
/// another goal starts with no question. This is the trust model, as `flow trust` has it, and the question says so.
#[test]
fn a_yes_does_not_cover_the_goal_so_a_run_with_another_goal_asks_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let asked = Arc::new(AtomicUsize::new(0));
    let counted = asked.clone();
    let record = trusting(f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            counted.fetch_add(1, Ordering::SeqCst);
            record(request)
        }),
    );
    let first = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(first.status, 202, "{}", first.body);
    let run_id = first
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &run_id, "passed");
    wait_for_free_lock(f.project.path());
    let other = "{\"params\":{\"goal\":\"Say something else\"}}";
    let second = call(&f, "POST", "/api/run", Some(other));
    assert_eq!(second.status, 202, "{}", second.body);
    assert_eq!(asked.load(Ordering::SeqCst), 1, "only the first Run asked");
    let seen = f.entry.seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].goal, "Say hello");
    assert_eq!(seen[1].goal, "Say something else");
}

/// The page cannot answer the question: a `trust` or `yes` key in the run body is refused as a bad request, asks
/// nothing and leaves the open question open.
#[test]
fn an_extra_key_in_the_run_body_does_not_answer_the_question() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let (open, release) = open_question(&f, TrustAnswer::No);
    let _open = OpenOnDrop(release.clone());
    let run = post_run_in_a_thread(&f);
    open.recv_timeout(Duration::from_secs(10))
        .expect("the question is open");
    for body in [
        "{\"params\":{\"goal\":\"Say hello\"},\"trust\":true}",
        "{\"params\":{\"goal\":\"Say hello\"},\"yes\":true}",
    ] {
        let request = run_request(&f).replace(run_body(), body).replace(
            &format!("Content-Length: {}", run_body().len()),
            &format!("Content-Length: {}", body.len()),
        );
        let reply = raw(f.port, request.as_bytes());
        assert_eq!(
            (reply.status, reply.code().as_str()),
            (400, "bad_request"),
            "{}",
            reply.body
        );
    }
    assert!(f.entry.seen.lock().unwrap().is_empty());
    release.send(()).unwrap();
    assert_eq!(run.join().unwrap().code(), "trust_declined");
    assert!(f.entry.seen.lock().unwrap().is_empty());
}

#[test]
fn a_trusted_run_goes_through_the_fake_harness_and_passes() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let reply = call(&f, "POST", "/api/run", Some(run_body()));
    assert_eq!(reply.status, 202, "{}", reply.body);
    let run_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &run_id, "passed");
    assert_eq!(run.get("harness").and_then(Json::as_str), Some("fake"));
    assert_eq!(run.get("exit_code").and_then(Json::as_u64), Some(0));
    assert!(run.get("owner").is_none(), "the owner stays on disk");
    assert!(f.project.path().join(".konductor/.gitignore").exists());
    assert_eq!(
        call(&f, "GET", "/api/runs/20200101-0000-aaaaa", None).code(),
        "not_found"
    );
    assert_eq!(
        call(&f, "GET", "/api/runs/not-an-id", None).code(),
        "not_found"
    );
}

#[test]
fn a_save_that_changes_the_bytes_leaves_the_trust_record_and_the_next_run_needs_trust() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let record = FileTrustStore::new(Some(f.home.path())).path().unwrap();
    let before = fs::read(&record).unwrap();
    let changed = HELLO.replace("Say hello", "Say goodbye");
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some(&save_body(&changed, Some(&hash_of(&f))))
        )
        .status,
        200
    );
    assert_eq!(
        fs::read(&record).unwrap(),
        before,
        "the server never writes the trust record"
    );
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "trust_required"
    );
    // Saving the original bytes back matches the record again.
    assert_eq!(
        call(
            &f,
            "PUT",
            "/api/workflow",
            Some(&save_body(HELLO, Some(&hash_of(&f))))
        )
        .status,
        200
    );
    assert_eq!(call(&f, "POST", "/api/run", Some(run_body())).status, 202);
}

#[test]
fn a_run_body_is_checked_before_anything_about_the_run() {
    let _serial = one_at_a_time();
    let f = signed_in();
    for (body, code) in [
        ("{\"params\":{}}", "bad_params"),
        ("{\"params\":{\"goal\":\"\"}}", "bad_params"),
        (
            "{\"params\":{\"goal\":\"a\",\"other\":\"b\"}}",
            "bad_params",
        ),
        ("{}", "bad_request"),
        ("{\"params\":[]}", "bad_request"),
        ("{\"params\":{\"goal\":1}}", "bad_request"),
        // A value that is not a string is a malformed body, whatever its key, before anything about the run.
        ("{\"params\":{\"goal\":\"a\",\"other\":5}}", "bad_request"),
        ("{\"params\":{\"other\":true}}", "bad_request"),
        // A NUL cannot be an argument of a program, so it is refused here and not at the start of the session.
        ("{\"params\":{\"goal\":\"a\\u0000b\"}}", "bad_params"),
    ] {
        assert_eq!(
            call(&f, "POST", "/api/run", Some(body)).code(),
            code,
            "{body}"
        );
    }
    let long = format!("{{\"params\":{{\"goal\":\"{}\"}}}}", "é".repeat(2049));
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&long)).code(),
        "bad_params"
    );
    let exact = format!("{{\"params\":{{\"goal\":\"{}\"}}}}", "é".repeat(2048));
    // 2048 characters are 4096 bytes, and the limit counts characters, so only trust stops this one.
    assert_eq!(
        call(&f, "POST", "/api/run", Some(&exact)).code(),
        "trust_required"
    );
}

// ---------------------------------------------------------------------------------------------------------------
// What a workflow document says about trust

fn bool_of(doc: &Json, key: &str) -> bool {
    match doc.get(key) {
        Some(Json::Bool(value)) => *value,
        other => panic!("{key} must be a boolean, got {other:?}"),
    }
}

fn trust_of_workflow(f: &Fixture) -> (bool, bool) {
    let doc = call(f, "GET", "/api/workflow", None).json();
    (bool_of(&doc, "trusted"), bool_of(&doc, "can_ask_trust"))
}

#[test]
fn getworkflow_says_trusted_exactly_when_a_run_of_the_same_bytes_needs_no_question() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // Not trusted: the document and the run agree.
    assert_eq!(trust_of_workflow(&f), (false, true));
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "trust_required"
    );
    // Trusted: both the document and the run say so.
    trust(&f);
    assert_eq!(trust_of_workflow(&f), (true, true));
    assert_eq!(call(&f, "POST", "/api/run", Some(run_body())).status, 202);
}

#[test]
fn bytes_that_changed_on_disk_are_not_trusted_even_though_the_record_is_kept() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    assert!(trust_of_workflow(&f).0);
    // An editor or git changes one byte after the record was made.
    fs::write(hello_path(&f), HELLO.replace("Say hello", "Say hellp")).unwrap();
    assert!(!trust_of_workflow(&f).0);
    // The bytes the record describes are trusted again.
    fs::write(hello_path(&f), HELLO).unwrap();
    assert!(trust_of_workflow(&f).0);
}

#[test]
fn a_save_that_changes_the_bytes_ends_trust_with_a_new_hash_and_the_save_answer_carries_no_trust() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let before = call(&f, "GET", "/api/workflow", None).json();
    assert!(bool_of(&before, "trusted"));
    let changed = HELLO.replace("Say hello", "Say goodbye");
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&changed, Some(&hash_of(&f)))),
    );
    assert_eq!(saved.status, 200, "{}", saved.body);
    let saved = saved.json();
    assert!(saved.get("trusted").is_none());
    assert!(saved.get("can_ask_trust").is_none());
    let after = call(&f, "GET", "/api/workflow", None).json();
    assert!(!bool_of(&after, "trusted"));
    assert_ne!(after.get("hash"), before.get("hash"));
}

#[test]
fn unsaved_text_is_never_described_as_trusted() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    let body = format!(
        "{{\"text\":{}}}",
        Json::str(&HELLO.replace("Say hello", "Say goodbye")).compact()
    );
    let reply = call(&f, "POST", "/api/validate", Some(&body));
    assert_eq!(reply.status, 200, "{}", reply.body);
    let answer = reply.json();
    assert!(answer.get("trusted").is_none());
    assert!(answer.get("can_ask_trust").is_none());
}

#[test]
fn can_ask_trust_follows_the_entry_and_does_not_change_trusted() {
    let _serial = one_at_a_time();
    let f = signed_in();
    // No terminal, a cooldown or the cap of refusals all read as an entry that cannot ask now.
    f.entry.can_ask.store(false, Ordering::SeqCst);
    assert_eq!(trust_of_workflow(&f), (false, false));
    trust(&f);
    assert_eq!(trust_of_workflow(&f), (true, false));
    f.entry.can_ask.store(true, Ordering::SeqCst);
    assert_eq!(trust_of_workflow(&f), (true, true));
}

#[test]
fn an_entry_without_a_trust_state_never_says_trusted() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    f.entry.knows_trust.store(false, Ordering::SeqCst);
    assert_eq!(trust_of_workflow(&f), (false, false));
    let created = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(created.status, 200, "{}", created.body);
    let created = created.json();
    assert_eq!(
        (
            bool_of(&created, "trusted"),
            bool_of(&created, "can_ask_trust")
        ),
        (false, false)
    );
}

#[test]
fn a_workflow_file_that_does_not_exist_yet_has_both_false() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    fs::remove_file(hello_path(&f)).unwrap();
    let doc = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(doc.get("text"), Some(&Json::Null));
    assert_eq!(
        (bool_of(&doc, "trusted"), bool_of(&doc, "can_ask_trust")),
        (false, false)
    );
}

#[test]
fn a_document_that_does_not_check_is_not_trusted() {
    let _serial = one_at_a_time();
    let f = signed_in();
    trust(&f);
    fs::write(hello_path(&f), "format: konductor/1\nname: hello\n").unwrap();
    let doc = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(doc.get("view"), Some(&Json::Null));
    assert!(!bool_of(&doc, "trusted"));
}

#[test]
fn created_opened_and_copied_documents_say_whether_they_are_trusted() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    // A new file has no record.
    let created = create(&f, "fresh", &text_named("fresh"));
    assert_eq!(created.status, 200, "{}", created.body);
    let created = created.json();
    assert_eq!(
        (
            bool_of(&created, "trusted"),
            bool_of(&created, "can_ask_trust")
        ),
        (false, true)
    );
    // A copy of a Library entry is a project file, so it has no record either.
    let copied = call(
        &f,
        "POST",
        &format!("{}/copy", entry_path("ready")),
        Some(&copy_body("mine")),
    );
    assert_eq!(copied.status, 200, "{}", copied.body);
    let copied = copied.json();
    assert_eq!(
        (
            bool_of(&copied, "trusted"),
            bool_of(&copied, "can_ask_trust")
        ),
        (false, true)
    );
    // Opening a project file says what its record says.
    let other = text_named("other");
    fs::write(project_workflows(&f).join("other.yml"), &other).unwrap();
    let opened = call(&f, "POST", OPEN, Some(&open_body("other"))).json();
    assert!(!bool_of(&opened, "trusted"));
    let source = FileSource::under(f.project.path());
    let hash = workflow_core::check_text("other", &other, &source, None)
        .trust_inputs
        .hash(&[]);
    FileTrustStore::new(Some(f.home.path()))
        .record(&f.entry.repo_key(), "other", &hash)
        .unwrap();
    let opened = call(&f, "POST", OPEN, Some(&open_body("other"))).json();
    assert!(bool_of(&opened, "trusted"));
    // A Library entry is read-only and answers like the other documents.
    let library = call(&f, "GET", &entry_path("ready"), None).json();
    assert!(matches!(library.get("trusted"), Some(Json::Bool(_))));
    assert!(matches!(library.get("can_ask_trust"), Some(Json::Bool(_))));
}
