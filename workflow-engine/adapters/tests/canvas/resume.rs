// SPDX-License-Identifier: Apache-2.0

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use workflow_adapters::canvas::TrustAnswer;
use workflow_adapters::{FileSource, FileTrustStore, Library};
use workflow_core::json::Json;
use workflow_core::ports::{Owner, TrustStore};
use workflow_core::run::{RunStatus, StageStatus};
use workflow_core::trust::sha256_hex;

use crate::helpers::*;
use crate::run_helpers::*;

/// `hello` with an output on `write`, so a resume from `review` has an output to compare.
const HELLO_WRITES: &str = "format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Say hello\nstages:\n  - name: write\n    agent: k-developer\n    outputs:\n      out: OUT.md\n  - name: review\n    agent: k-quality-assurance\n";

/// A trusted run of the root `text` whose `review` stage gives no result, so the run halts there. Every stage after
/// this one succeeds again.
pub(crate) fn halted_at_review(f: &Fixture, text: &str) -> String {
    write_root(f, text);
    trust(f);
    f.entry
        .replies
        .lock()
        .unwrap()
        .insert("review".to_string(), "no result here".to_string());
    let started = call(f, "POST", "/api/run", Some(run_body()));
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(f, &run_id, "halted");
    wait_for_free_lock(f.project.path());
    f.entry.replies.lock().unwrap().clear();
    run_id
}

pub(crate) fn resume(f: &Fixture, run_id: &str, body: &str) -> Reply {
    call(f, "POST", &format!("/api/runs/{run_id}/resume"), Some(body))
}

fn refused_for(reply: &Reply) -> (u16, String, String) {
    let reason = reply
        .json()
        .get("reason")
        .and_then(Json::as_str)
        .unwrap_or("")
        .to_string();
    (reply.status, reply.code(), reason)
}

pub(crate) fn state_path(f: &Fixture, run_id: &str, file: &str) -> PathBuf {
    f.project
        .path()
        .join(format!(".konductor/runs/{run_id}/{file}"))
}

/// Makes `write` of a halted run of `HELLO_WRITES` read as passed with `OUT.md` hashed as `text`, as a run whose
/// harness wrote the file would have left it.
fn passed_write_with_output(f: &Fixture, run_id: &str, text: &str) {
    let path = state_path(f, run_id, "state.json");
    let mut run = run_state(f.project.path(), run_id);
    run.stages[0].status = StageStatus::Passed;
    run.stages[1].status = StageStatus::Blocked(workflow_core::Reason::SessionFailed);
    run.output_hashes = BTreeMap::from([(
        "write".to_string(),
        BTreeMap::from([("OUT.md".to_string(), sha256_hex(text.as_bytes()))]),
    )]);
    fs::write(&path, run.to_text()).unwrap();
}

#[test]
fn resumerun_starts_a_new_run_at_the_stage_that_did_not_pass_and_leaves_the_old_one() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let before = fs::read(state_path(&f, &old, "state.json")).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let body = reply.json();
    let new_id = body
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    assert_ne!(new_id, old);
    assert_eq!(
        body.get("resumed_from").and_then(Json::as_str),
        Some(old.as_str())
    );
    let run = wait_for_status(&f, &new_id, "passed");
    assert_eq!(
        run.get("resumed_from").and_then(Json::as_str),
        Some(old.as_str())
    );
    let seen = f.entry.seen.lock().unwrap().last().cloned().unwrap();
    let carried = seen.resume().expect("a resume");
    assert_eq!(
        (carried.from, carried.resumed_from.as_str()),
        (1, old.as_str())
    );
    assert_eq!(
        seen.params.get("goal").map(String::as_str),
        Some("Say hello")
    );
    assert_eq!(
        fs::read(state_path(&f, &old, "state.json")).unwrap(),
        before
    );
    let old_run = call(&f, "GET", &format!("/api/runs/{old}"), None).json();
    let old_run = old_run.get("run").unwrap();
    assert_eq!(old_run.get("status").and_then(Json::as_str), Some("halted"));
    assert_eq!(old_run.get("resumed_from"), None);
}

#[test]
fn resumerun_refuses_a_bad_body_an_unknown_run_and_a_run_that_did_not_halt() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    assert_eq!(resume(&f, &old, "{\"from\":\"write\"}").status, 400);
    assert_eq!(resume(&f, &old, "{\"from_stage\":1}").status, 400);
    assert_eq!(resume(&f, "20261024-0412-zzzzz", "{}").status, 404);
    assert_eq!(resume(&f, "not-a-run", "{}").status, 404);
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &new_id, "passed");
    assert_eq!(
        refused_for(&resume(&f, &new_id, "{}")),
        (409, "cannot_resume".to_string(), "not_halted".to_string())
    );
}

#[test]
fn resumerun_takes_from_stage_up_to_the_first_stage_that_did_not_pass() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let unknown = resume(&f, &old, "{\"from_stage\":\"deploy\"}");
    assert_eq!(
        (unknown.status, unknown.code()),
        (400, "bad_request".to_string())
    );
    let reply = resume(&f, &old, "{\"from_stage\":\"write\"}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(&f, &new_id, "passed");
    let seen = f.entry.seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(seen.resume().map(|r| r.from), Some(0));
}

#[test]
fn resumerun_refuses_a_workflow_that_changed_or_was_not_kept_and_params_that_were_not_kept() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    write_root(&f, &HELLO.replace("Say hello", "Say hi"));
    assert_eq!(
        refused_for(&resume(&f, &old, "{}")).2,
        "workflow_changed".to_string()
    );
    // The copy and the file in its place both changed, so they agree with each other but not with the recorded hash.
    let copy = state_path(&f, &old, "workflow.yml");
    let edited = HELLO.replace("Say hello", "Say hi");
    fs::write(&copy, &edited).unwrap();
    write_root(&f, &edited);
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "workflow_changed");
    fs::write(&copy, HELLO).unwrap();
    write_root(&f, HELLO);
    fs::remove_file(state_path(&f, &old, "params.json")).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(
        refused_for(&reply),
        (
            409,
            "cannot_resume".to_string(),
            "params_not_kept".to_string()
        )
    );
    assert_eq!(
        reply.json().get("error").and_then(Json::as_str),
        Some("This run did not keep its params.")
    );
    fs::write(state_path(&f, &old, "params.json"), "{\"goal\":5}").unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "params_not_kept");
    fs::remove_file(state_path(&f, &old, "workflow.yml")).unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "workflow_not_kept");
    assert!(
        f.entry.seen.lock().unwrap().len() == 1,
        "no run was started"
    );
}

#[test]
fn resumerun_refuses_when_a_carried_output_changed_or_kept_no_hash() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO_WRITES);
    passed_write_with_output(&f, &old, "v1");
    fs::write(f.project.path().join("OUT.md"), "v2").unwrap();
    assert_eq!(
        refused_for(&resume(&f, &old, "{}")),
        (
            409,
            "cannot_resume".to_string(),
            "outputs_changed".to_string()
        )
    );
    fs::remove_file(f.project.path().join("OUT.md")).unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "outputs_changed");
    // A link to a file with the kept bytes is not the output either.
    fs::write(f.project.path().join("OUT-copy.md"), "v1").unwrap();
    std::os::unix::fs::symlink("OUT-copy.md", f.project.path().join("OUT.md")).unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "outputs_changed");
    fs::remove_file(f.project.path().join("OUT.md")).unwrap();
    fs::write(f.project.path().join("OUT.md"), "v1").unwrap();
    let state = state_path(&f, &old, "state.json");
    let mut run = run_state(f.project.path(), &old);
    let hashes = std::mem::take(&mut run.output_hashes);
    fs::write(&state, run.to_text()).unwrap();
    assert_eq!(refused_for(&resume(&f, &old, "{}")).2, "outputs_not_kept");
    run.output_hashes = hashes;
    fs::write(&state, run.to_text()).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &new_id, "passed");
    let stages = run.get("stages").unwrap();
    assert_eq!(
        stages
            .get("write")
            .and_then(|s| s.get("status"))
            .and_then(Json::as_str),
        Some("passed")
    );
}

#[test]
fn resumerun_reads_trust_again_and_refuses_a_workflow_that_is_no_longer_trusted() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    fs::remove_file(f.home.path().join(".konductor/trust.json")).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(
        (reply.status, reply.code()),
        (409, "trust_required".to_string())
    );
    assert!(
        reply.body.contains("konductor flow trust hello"),
        "{}",
        reply.body
    );
}

#[test]
fn resumerun_reads_the_workflow_from_the_place_the_run_started_from() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let state = state_path(&f, &old, "state.json");
    let mut run = run_state(f.project.path(), &old);
    run.scope = Some("user".to_string());
    fs::write(&state, run.to_text()).unwrap();
    fs::write(user_file(&f, &run.workflow), HELLO).unwrap();
    // A nearer project file of the same name does not stand in for the user file, whatever it holds.
    fs::write(
        project_file(&f, &run.workflow),
        format!("{HELLO}# edited\n"),
    )
    .unwrap();
    let reply = resume(&f, &old, "{}");
    assert_ne!(refused_for(&reply).2, "workflow_changed", "{}", reply.body);
}

/// A carried output that changes while the resume waits for `starts` is seen: the plan is made again once the other start
/// has let go.
#[test]
fn resumerun_plans_again_once_no_other_start_runs_and_sees_an_output_changed_in_the_wait() {
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    release.send(()).unwrap();
    let old = halted_at_review(&f, HELLO_WRITES);
    passed_write_with_output(&f, &old, "v1");
    fs::write(f.project.path().join("OUT.md"), "v1").unwrap();
    f.entry.harness_missing.store(true, Ordering::SeqCst);
    let entered = f.entry.entered.load(Ordering::SeqCst);
    std::thread::scope(|scope| {
        // This start holds `starts` inside the entry until the gate opens, and is then refused.
        let holder = scope.spawn(|| call(&f, "POST", "/api/run", Some(run_body())));
        wait_until("the other start to be in the entry", || {
            f.entry.entered.load(Ordering::SeqCst) == entered + 1
        });
        let resumed = scope.spawn(|| resume(&f, &old, "{}"));
        // The resume has made its first plan by now and waits for `starts`.
        std::thread::sleep(Duration::from_millis(500));
        fs::write(f.project.path().join("OUT.md"), "v2").unwrap();
        release.send(()).unwrap();
        assert_eq!(holder.join().unwrap().code(), "harness_unavailable");
        // A resume that reached the entry would need the gate again.
        let _ = release.send(());
        assert_eq!(
            refused_for(&resumed.join().unwrap()),
            (
                409,
                "cannot_resume".to_string(),
                "outputs_changed".to_string()
            )
        );
    });
}

/// A run whose stages are not the workflow's and whose params are gone is refused for the workflow, which the contract
/// checks first.
#[test]
fn resumerun_refuses_a_changed_stage_list_before_it_reads_the_params() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let mut run = run_state(f.project.path(), &old);
    run.stages[1].name = "check".to_string();
    fs::write(state_path(&f, &old, "state.json"), run.to_text()).unwrap();
    fs::remove_file(state_path(&f, &old, "params.json")).unwrap();
    assert_eq!(
        refused_for(&resume(&f, &old, "{}")),
        (
            409,
            "cannot_resume".to_string(),
            "workflow_changed".to_string()
        )
    );
}

#[test]
fn resumerun_gives_the_carried_stage_its_events_first_and_then_runs_the_rest() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    // A carried stage starts no session, so a `write` that ran again would block on this reply.
    f.entry
        .replies
        .lock()
        .unwrap()
        .insert("write".to_string(), "no result".to_string());
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let kinds: Vec<String> = follow(f.port, f.token.as_deref().unwrap(), &new_id)
        .iter()
        .map(kind_of)
        .filter(|kind| !kind.starts_with("console"))
        .collect();
    assert_eq!(
        kinds,
        [
            "write running",
            "write passed",
            "review running",
            "review passed",
            "run_finished passed"
        ]
    );
}

#[test]
fn resumerun_is_refused_as_a_start_is_while_another_run_holds_the_workspace_or_the_harness_is_missing(
) {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    f.entry.harness_missing.store(true, Ordering::SeqCst);
    let reply = resume(&f, &old, "{}");
    assert_eq!(
        (reply.status, reply.code()),
        (409, "harness_unavailable".to_string()),
        "{}",
        reply.body
    );
    let other = OtherOwner::start(f.project.path(), "20261024-0412-a7b3c");
    let reply = resume(&f, &old, "{}");
    assert_eq!(
        (reply.status, reply.code()),
        (409, "already_running".to_string()),
        "{}",
        reply.body
    );
    drop(other);
    assert_eq!(f.entry.seen.lock().unwrap().len(), 1, "no run was started");
}

/// A run that still reads `running` but whose owner is gone is ended by the resume's read, as by any read, and then
/// resumed.
#[test]
fn resumerun_ends_a_running_run_whose_owner_is_gone_and_resumes_it() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let mut run = run_state(f.project.path(), &old);
    run.status = RunStatus::Running;
    run.finished_at = None;
    run.exit_code = None;
    run.stages[1].status = StageStatus::Running;
    run.owner = Owner {
        pid: 4_000_000,
        started: "2026-01-01T00:00:00Z".to_string(),
    };
    fs::write(state_path(&f, &old, "state.json"), run.to_text()).unwrap();
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let ended = run_state(f.project.path(), &old);
    assert_eq!(ended.status, RunStatus::Halted);
    assert_eq!(
        ended.stages[1].status,
        StageStatus::Blocked(workflow_core::Reason::SessionFailed)
    );
}

/// A run that holds the workspace while the resume plans again can still write a carried output and end before the
/// entry looks at the lock. The resume must not start on the old plan.
#[test]
fn resumerun_is_refused_while_another_run_holds_the_workspace_as_it_plans_again() {
    let _serial = one_at_a_time();
    let (f, release) = gated_fixture();
    release.send(()).unwrap();
    let old = halted_at_review(&f, HELLO_WRITES);
    passed_write_with_output(&f, &old, "v1");
    fs::write(f.project.path().join("OUT.md"), "v1").unwrap();
    let mut other = Some(OtherOwner::start(f.project.path(), "20261024-0412-a7b3c"));
    let entered = f.entry.entered.load(Ordering::SeqCst);
    let reply = std::thread::scope(|scope| {
        let resumed = scope.spawn(|| resume(&f, &old, "{}"));
        wait_until("the resume to answer or reach the entry", || {
            resumed.is_finished() || f.entry.entered.load(Ordering::SeqCst) > entered
        });
        if !resumed.is_finished() {
            // The other run writes the carried output as its last act and lets go of the workspace.
            fs::write(f.project.path().join("OUT.md"), "v2").unwrap();
            drop(other.take());
            release.send(()).unwrap();
        }
        resumed.join().unwrap()
    });
    drop(other);
    assert_ne!(reply.status, 202, "{}", reply.body);
    assert_eq!(reply.code(), "already_running", "{}", reply.body);
}

/// A resume asks the trust question as a start does, and each answer maps as it does for a start.
#[test]
fn resumerun_asks_the_trust_question_as_a_start_does() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    fs::remove_file(f.home.path().join(".konductor/trust.json")).unwrap();
    play(&f, Arc::new(|_| TrustAnswer::No));
    assert_eq!(resume(&f, &old, "{}").code(), "trust_declined");
    play(&f, Arc::new(|_| TrustAnswer::Busy));
    assert_eq!(resume(&f, &old, "{}").code(), "trust_pending");
    let asked = Arc::new(Mutex::new(Vec::new()));
    let seen = asked.clone();
    let trust = trusting(f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            seen.lock().unwrap().push(request.name.to_string());
            trust(request)
        }),
    );
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    assert_eq!(*asked.lock().unwrap(), ["hello"]);
}

/// A carried output that changes while the trust question is open is seen when the start is tried again after the Yes,
/// and no run starts.
#[test]
fn resumerun_refuses_a_carried_output_that_changed_while_the_trust_question_was_open() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO_WRITES);
    passed_write_with_output(&f, &old, "v1");
    fs::write(f.project.path().join("OUT.md"), "v1").unwrap();
    fs::remove_file(f.home.path().join(".konductor/trust.json")).unwrap();
    let started = f.entry.seen.lock().unwrap().len();
    let out = f.project.path().join("OUT.md");
    let trust = trusting(f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            fs::write(&out, "v2").unwrap();
            trust(request)
        }),
    );
    assert_eq!(
        refused_for(&resume(&f, &old, "{}")),
        (
            409,
            "cannot_resume".to_string(),
            "outputs_changed".to_string()
        )
    );
    assert_eq!(
        f.entry.seen.lock().unwrap().len(),
        started,
        "no run was started"
    );
}

/// A Library run of `stem` from `library` whose `review` stage gives no result, so it halts there.
fn halted_library_run(f: &Fixture, stem: &str) -> String {
    f.entry
        .replies
        .lock()
        .unwrap()
        .insert("review".to_string(), "no result here".to_string());
    let started = call(
        f,
        "POST",
        "/api/run",
        Some(&library_run_body(&format!("library/{stem}"))),
    );
    assert_eq!(started.status, 202, "{}", started.body);
    let run_id = started
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    wait_for_status(f, &run_id, "halted");
    wait_for_free_lock(f.project.path());
    f.entry.replies.lock().unwrap().clear();
    // `flow view` records where a run started from; the test entry does not.
    let state = state_path(f, &run_id, "state.json");
    let mut run = run_state(f.project.path(), &run_id);
    run.scope = Some("shipped".to_string());
    fs::write(&state, run.to_text()).unwrap();
    run_id
}

/// A resumed Library run with a `run` check needs trust under `library/<name>`: the refusal's fix and the question both
/// name it.
#[test]
fn resumerun_of_a_library_run_with_a_run_check_asks_trust_under_its_library_name() {
    let _serial = one_at_a_time();
    let text = text_with_run_check();
    let library = Library::from_rows(vec![row("checked", Some(text.clone()))]).unwrap();
    let f = signed_in_library(Placement::Project, library);
    let hash = workflow_core::check_text("checked", &text, &FileSource::empty(), None)
        .trust_inputs
        .hash(&[]);
    let mut trusts = FileTrustStore::new(Some(f.home.path()));
    trusts
        .record(&f.entry.repo_key(), "library/checked", &hash)
        .unwrap();
    let old = halted_library_run(&f, "checked");
    fs::remove_file(f.home.path().join(".konductor/trust.json")).unwrap();
    let refused = resume(&f, &old, "{}");
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (409, "trust_required"),
        "{}",
        refused.body
    );
    assert_eq!(
        refused.json().get("fix").and_then(Json::as_str),
        Some("Run `konductor flow trust library/checked` in a terminal in the project folder, then press Run again.")
    );
    let asked = Arc::new(Mutex::new(Vec::new()));
    let seen = asked.clone();
    let (home, key) = (f.home.path().to_path_buf(), f.entry.repo_key());
    play(
        &f,
        Arc::new(move |request| {
            let reference = request.found.reference(request.name);
            let hash = request.checked.trust_inputs.hash(&[]);
            FileTrustStore::new(Some(&home))
                .record(&key, &reference, &hash)
                .unwrap();
            seen.lock().unwrap().push(reference);
            TrustAnswer::Yes
        }),
    );
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    assert_eq!(*asked.lock().unwrap(), ["library/checked"]);
}

/// A resumed Library run with no `run` check needs no trust, as its start does.
#[test]
fn resumerun_of_a_library_run_without_a_run_check_needs_no_trust() {
    let _serial = one_at_a_time();
    let f = signed_in_library(Placement::Project, small_library());
    let old = halted_library_run(&f, "ready");
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &new_id, "passed");
    assert_eq!(run.get("workflow").and_then(Json::as_str), Some("ready"));
    assert_eq!(
        run.get("resumed_from").and_then(Json::as_str),
        Some(old.as_str())
    );
}

/// A kept copy that holds a gate is resumed as a start of it is: the stages before the start are kept, and the gate
/// waits for an answer again.
#[test]
fn resumerun_of_a_kept_copy_that_holds_a_gate_asks_the_gate_again() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let old = halted_at_review(&f, HELLO);
    let gate = HELLO.replace(
        "    agent: k-quality-assurance\n",
        "    human_review: Look at it.\n",
    );
    // The copy, the file in its place and the recorded hash all agree on the gate text.
    let state = state_path(&f, &old, "state.json");
    let mut run = run_state(f.project.path(), &old);
    run.workflow_hash = Some(sha256_hex(gate.as_bytes()));
    fs::write(&state, run.to_text()).unwrap();
    fs::write(state_path(&f, &old, "workflow.yml"), &gate).unwrap();
    write_root(&f, &gate);
    trust(&f);
    let reply = resume(&f, &old, "{}");
    assert_eq!(reply.status, 202, "{}", reply.body);
    let new_id = reply
        .json()
        .get("run_id")
        .and_then(Json::as_str)
        .unwrap()
        .to_string();
    let run = wait_for_status(&f, &new_id, "waiting");
    let stage = |name: &str| {
        run.get("stages")
            .and_then(|s| s.get(name))
            .cloned()
            .unwrap()
    };
    assert_eq!(
        stage("write").get("status").and_then(Json::as_str),
        Some("passed")
    );
    assert_eq!(
        stage("review").get("status").and_then(Json::as_str),
        Some("waiting")
    );
    assert_eq!(
        stage("review").get("kind").and_then(Json::as_str),
        Some("human_review")
    );
}
