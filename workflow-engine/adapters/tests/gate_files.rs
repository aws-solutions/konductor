// SPDX-License-Identifier: Apache-2.0
//! The answers of a gate and the files it writes, through the real run store and project folder: the limits of an answer,
//! the check of each declared path before the gate asks, the files written in the order of the file, and the guarantee
//! that the text of a person is in the declared files and nowhere else.

mod common;

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use common::TempDir;
use workflow_adapters::fake_harness::Entry;
use workflow_adapters::process::current_owner;
use workflow_adapters::{
    FakeHarness, FileRunLock, FileRunStore, GateEntry, ProjectDir, Script, ScriptAnswers,
    SimulatedClock, SystemLauncher,
};
use workflow_core::checks::Project;
use workflow_core::events::EventBody;
use workflow_core::model::{Gate, GateKind, Intent, Param, Stage, Workflow};
use workflow_core::ports::{
    GateAnswer, GateAnswers, GateAsk, GateOpen, GatePoll, Probe, ProjectFiles, RunLock,
};
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{execute_with_answers, prepare, start};
use workflow_core::trust::sha256_hex;
use workflow_core::Reason;

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";

fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn gate(name: &str, kind: GateKind, outputs: &[(&str, &str)]) -> Stage {
    Stage {
        name: name.to_string(),
        agent: String::new(),
        outcome: None,
        prompt: None,
        prompt_file: None,
        template: None,
        outputs: outputs
            .iter()
            .map(|(name, path)| (name.to_string(), path.to_string()))
            .collect(),
        done_when: Vec::new(),
        typed_input: false,
        on_fail: None,
        gate: Some(Gate {
            kind,
            instruction: "Tell me.".to_string(),
        }),
        uses: None,
        with: Vec::new(),
    }
}

fn agent(name: &str) -> Stage {
    Stage {
        agent: "k-developer".to_string(),
        prompt: Some(format!("Do {name}.")),
        gate: None,
        uses: None,
        with: Vec::new(),
        ..gate(name, GateKind::Review, &[])
    }
}

fn workflow(stages: Vec<Stage>) -> Workflow {
    let mut params = BTreeMap::new();
    params.insert("goal".to_string(), Param::default());
    Workflow {
        format: "konductor/1".to_string(),
        name: "t".to_string(),
        version: "0.1.0".to_string(),
        intent: Intent {
            outcome: "Done.".to_string(),
            accept: Vec::new(),
        },
        params,
        stages,
    }
}

/// The workflow text that the log reads the gate names from.
fn yaml_of(workflow: &Workflow) -> String {
    let mut text = String::from("stages:\n");
    for stage in &workflow.stages {
        text.push_str(&format!("  - name: {}\n", stage.name));
        match &stage.gate {
            Some(gate) => text.push_str(&format!("    {}: Tell me.\n", gate.kind.key())),
            None => text.push_str("    agent: k-developer\n"),
        }
    }
    text
}

/// The project files of a test: the real folder, and a record of what was written, in order. A write to `fail_on` fails.
struct Files {
    inner: ProjectDir,
    written: Vec<String>,
    checked: Vec<String>,
    fail_on: Option<String>,
}

impl Files {
    fn new(root: &Path) -> Files {
        Files {
            inner: ProjectDir::new(root),
            written: Vec::new(),
            checked: Vec::new(),
            fail_on: None,
        }
    }
}

impl ProjectFiles for Files {
    fn probe(&mut self, path: &str, max_hash_bytes: u64) -> Probe {
        self.inner.probe(path, max_hash_bytes)
    }

    fn check_gate_file(&mut self, path: &str) -> Result<(), String> {
        self.checked.push(path.to_string());
        self.inner.check_gate_file(path)
    }

    fn write_gate_file(&mut self, path: &str, text: &str) -> Result<(), String> {
        if self.fail_on.as_deref() == Some(path) {
            return Err("the disk is full".to_string());
        }
        self.inner.write_gate_file(path, text)?;
        self.written.push(path.to_string());
        Ok(())
    }
}

/// A source of answers that gives the looks in order, and `Pending` after them. It counts how it was asked.
#[derive(Default)]
struct Queue {
    looks: VecDeque<GatePoll>,
    opens: u32,
    polls: u32,
    /// Called with the number of each look, before the look is answered: what happens in the project while a person waits.
    hook: Option<Box<dyn FnMut(u32)>>,
}

impl Queue {
    fn of(looks: Vec<GatePoll>) -> Queue {
        Queue {
            looks: looks.into(),
            ..Queue::default()
        }
    }
}

impl GateAnswers for Queue {
    fn open(&mut self, _: &GateAsk<'_>) -> GateOpen {
        self.opens += 1;
        GateOpen::Wait
    }

    fn poll(&mut self, _: &GateAsk<'_>) -> GatePoll {
        self.polls += 1;
        if let Some(hook) = self.hook.as_mut() {
            hook(self.polls);
        }
        self.looks.pop_front().unwrap_or(GatePoll::Pending)
    }
}

struct Ended {
    run: Run,
    root: PathBuf,
}

impl Ended {
    fn events(&self) -> Vec<EventBody> {
        FileRunStore::open(&self.root)
            .unwrap()
            .read_events(&self.run.run_id)
            .unwrap()
            .into_iter()
            .map(|e| e.body)
            .collect()
    }

    fn waited(&self) -> bool {
        self.events().iter().any(|e| {
            matches!(
                e,
                EventBody::StageState {
                    status: StageStatus::Waiting,
                    ..
                }
            )
        })
    }
}

fn run_gate(
    root: &Path,
    workflow: Workflow,
    answers: &mut dyn GateAnswers,
    files: &mut Files,
) -> Ended {
    let text = yaml_of(&workflow);
    let mut prepared = prepare(workflow, Some("Ship it."), &BTreeMap::new()).expect("prepared");
    prepared.keep_workflow(&text);
    let mut store = FileRunStore::open(root).expect("store");
    let mut lock = FileRunLock::new(root);
    let clock = Rc::new(SimulatedClock::default());
    let started = start(
        &prepared,
        "fake",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut SystemLauncher::new(),
    )
    .expect("start");
    let mut run = started.run;
    let mut script = Script::default();
    script.stages.insert(
        "ship".to_string(),
        Entry {
            duration_ms: 1,
            ..Entry::new(SUCCESS)
        },
    );
    let mut harness = FakeHarness::new(script, Rc::clone(&clock)).with_root(root);
    let mut world = Project::files_only(files);
    execute_with_answers(
        &mut run,
        &prepared,
        &mut harness,
        &*clock,
        &mut store,
        &mut world,
        answers,
        &mut |_, _| {},
    )
    .expect("execute");
    lock.release();
    Ended {
        run,
        root: root.to_path_buf(),
    }
}

/// A script that answers the gate `ask` with `entry`.
fn scripted(entry: GateEntry) -> ScriptAnswers {
    let mut script = Script::default();
    script.gates.insert("ask".to_string(), entry);
    ScriptAnswers::new(&script)
}

fn input(pairs: &[(&str, &str)]) -> GateEntry {
    GateEntry::Input {
        answers: pairs
            .iter()
            .map(|(name, text)| (name.to_string(), text.to_string()))
            .collect(),
    }
}

fn review(decision: &str, note: Option<&str>) -> GateEntry {
    GateEntry::Review {
        decision: decision.to_string(),
        note: note.map(str::to_string),
    }
}

fn answer(pairs: &[(&str, &str)]) -> GatePoll {
    GatePoll::Answer(GateAnswer::Input {
        answers: pairs
            .iter()
            .map(|(name, text)| (name.to_string(), text.to_string()))
            .collect(),
    })
}

fn read(root: &Path, path: &str) -> Option<String> {
    fs::read_to_string(root.join(path)).ok()
}

fn scope() -> Workflow {
    workflow(vec![gate("ask", GateKind::Input, &[("area", "SCOPE.md")])])
}

fn status(run: &Run, index: usize) -> StageStatus {
    run.stages[index].status
}

// --- The demo ------------------------------------------------------------------------------------------------------

#[test]
fn a_file_whose_only_gate_is_the_scope_stage_leaves_scope_md_with_the_answer() {
    let _serial = one_at_a_time();
    let project = TempDir::new("files-scope");
    let mut files = Files::new(project.path());
    let mut answers = scripted(input(&[("area", "the loader")]));
    let ended = run_gate(project.path(), scope(), &mut answers, &mut files);
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(
        read(project.path(), "SCOPE.md").as_deref(),
        Some("the loader\n")
    );
    // The hash of the file the runner wrote is kept, as for any stage with outputs.
    assert_eq!(
        ended.run.output_hashes["ask"]["SCOPE.md"],
        sha256_hex(b"the loader\n")
    );
    // A scripted answer logs `passed` only.
    assert!(!ended.waited());
}

// --- The text of an answer -----------------------------------------------------------------------------------------

#[test]
fn an_empty_answer_is_an_answer_and_empties_a_file_that_is_there() {
    let _serial = one_at_a_time();
    let project = TempDir::new("files-empty");
    fs::write(project.path().join("SCOPE.md"), "old text\n").unwrap();
    let mut files = Files::new(project.path());
    let mut answers = scripted(input(&[("area", "")]));
    let ended = run_gate(project.path(), scope(), &mut answers, &mut files);
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(read(project.path(), "SCOPE.md").as_deref(), Some(""));
}

#[test]
fn a_text_over_the_limit_or_with_a_refused_character_is_not_usable_and_writes_nothing() {
    let _serial = one_at_a_time();
    let long = "x".repeat(2049);
    for (label, text) in [
        ("long", long.as_str()),
        ("bell", "a\u{7}b"),
        ("escape", "a\u{1b}[31m"),
        ("override", "a\u{202e}b"),
        ("carriage return", "a\rb"),
        ("next line", "a\u{85}b"),
    ] {
        let project = TempDir::new("files-refused-text");
        let mut files = Files::new(project.path());
        let mut answers = scripted(input(&[("area", text)]));
        let ended = run_gate(project.path(), scope(), &mut answers, &mut files);
        assert_eq!(
            status(&ended.run, 0),
            StageStatus::Blocked(Reason::NeedsPerson),
            "{label}"
        );
        assert!(files.written.is_empty(), "{label}");
        assert!(read(project.path(), "SCOPE.md").is_none(), "{label}");
    }
}

#[test]
fn a_text_at_the_limit_with_a_tab_a_line_feed_or_a_joiner_is_usable() {
    let _serial = one_at_a_time();
    let text = format!("{}\t\n\u{200d}", "x".repeat(2045));
    assert_eq!(text.chars().count(), 2048);
    let project = TempDir::new("files-limit");
    let mut files = Files::new(project.path());
    let mut answers = scripted(input(&[("area", &text)]));
    let ended = run_gate(project.path(), scope(), &mut answers, &mut files);
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(read(project.path(), "SCOPE.md"), Some(format!("{text}\n")));
}

#[test]
fn an_answer_with_a_missing_or_an_unknown_question_is_not_usable() {
    let _serial = one_at_a_time();
    let two = workflow(vec![gate(
        "ask",
        GateKind::Input,
        &[("first", "A.md"), ("second", "B.md")],
    )]);
    for (label, pairs) in [
        ("missing", vec![("first", "a")]),
        (
            "unknown",
            vec![("first", "a"), ("second", "b"), ("third", "c")],
        ),
        ("other", vec![("first", "a"), ("third", "c")]),
    ] {
        let project = TempDir::new("files-questions");
        let mut files = Files::new(project.path());
        let mut answers = scripted(input(&pairs));
        let ended = run_gate(project.path(), two.clone(), &mut answers, &mut files);
        assert_eq!(
            status(&ended.run, 0),
            StageStatus::Blocked(Reason::NeedsPerson),
            "{label}"
        );
        assert!(files.written.is_empty(), "{label}");
    }
}

#[test]
fn a_refused_answer_from_a_person_keeps_the_gate_waiting_and_the_first_good_one_wins() {
    let _serial = one_at_a_time();
    let project = TempDir::new("files-first-wins");
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![
        answer(&[("area", &"x".repeat(2049))]),
        answer(&[("area", "bad\u{7}")]),
        answer(&[("area", "first good")]),
        answer(&[("area", "second good")]),
    ]);
    let ended = run_gate(project.path(), scope(), &mut queue, &mut files);
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(queue.polls, 3);
    assert_eq!(
        read(project.path(), "SCOPE.md").as_deref(),
        Some("first good\n")
    );
    assert!(ended.waited());
}

// --- Several questions ---------------------------------------------------------------------------------------------

#[test]
fn several_questions_are_written_in_the_order_of_the_file_with_a_hash_for_each() {
    let _serial = one_at_a_time();
    let project = TempDir::new("files-order");
    fs::create_dir(project.path().join("docs")).unwrap();
    let three = workflow(vec![gate(
        "ask",
        GateKind::Input,
        &[("zeta", "docs/Z.md"), ("alpha", "A.md"), ("mid", "M.md")],
    )]);
    let mut files = Files::new(project.path());
    let mut answers = scripted(input(&[
        ("alpha", "one"),
        ("mid", ""),
        ("zeta", "two\nlines"),
    ]));
    let ended = run_gate(project.path(), three, &mut answers, &mut files);
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(files.written, ["docs/Z.md", "A.md", "M.md"]);
    assert_eq!(
        read(project.path(), "docs/Z.md").as_deref(),
        Some("two\nlines\n")
    );
    assert_eq!(read(project.path(), "A.md").as_deref(), Some("one\n"));
    assert_eq!(read(project.path(), "M.md").as_deref(), Some(""));
    let hashes = &ended.run.output_hashes["ask"];
    assert_eq!(hashes.len(), 3);
    assert_eq!(hashes["A.md"], sha256_hex(b"one\n"));
}

// --- A review and its note -----------------------------------------------------------------------------------------

fn noted() -> Workflow {
    workflow(vec![gate("ask", GateKind::Review, &[("note", "NOTE.md")])])
}

#[test]
fn a_note_is_written_on_approve_and_on_reject() {
    let _serial = one_at_a_time();
    for (decision, note, want, kind) in [
        ("approve", "looks good", StageStatus::Passed, "approve"),
        (
            "reject",
            "fix the tests",
            StageStatus::Blocked(Reason::Rejected),
            "reject",
        ),
    ] {
        let project = TempDir::new("files-note");
        let mut files = Files::new(project.path());
        let mut answers = scripted(review(decision, Some(note)));
        let ended = run_gate(project.path(), noted(), &mut answers, &mut files);
        assert_eq!(status(&ended.run, 0), want, "{kind}");
        assert_eq!(
            read(project.path(), "NOTE.md"),
            Some(format!("{note}\n")),
            "{kind}"
        );
        // The hash is kept when the gate passes, and a rejected one has none.
        assert_eq!(
            ended.run.output_hashes.contains_key("ask"),
            decision == "approve",
            "{kind}"
        );
    }
}

#[test]
fn an_approve_or_a_reject_with_no_note_empties_a_note_file_that_is_there() {
    let _serial = one_at_a_time();
    for decision in ["approve", "reject"] {
        let project = TempDir::new("files-no-note");
        fs::write(project.path().join("NOTE.md"), "an old note\n").unwrap();
        let mut files = Files::new(project.path());
        let mut answers = scripted(review(decision, None));
        run_gate(project.path(), noted(), &mut answers, &mut files);
        assert_eq!(
            read(project.path(), "NOTE.md").as_deref(),
            Some(""),
            "{decision}"
        );
    }
}

#[test]
fn a_note_is_refused_when_the_stage_declares_no_note_path() {
    let _serial = one_at_a_time();
    let project = TempDir::new("files-note-refused");
    let plain = workflow(vec![gate("ask", GateKind::Review, &[])]);
    let mut files = Files::new(project.path());
    let mut answers = scripted(review("approve", Some("a note")));
    let ended = run_gate(project.path(), plain, &mut answers, &mut files);
    assert_eq!(
        status(&ended.run, 0),
        StageStatus::Blocked(Reason::NeedsPerson)
    );
    assert!(files.written.is_empty());
}

#[test]
fn a_note_with_a_refused_character_or_over_the_limit_is_not_usable() {
    let _serial = one_at_a_time();
    let long = "n".repeat(2049);
    for note in [long.as_str(), "bad\u{7}note"] {
        let project = TempDir::new("files-note-text");
        let mut files = Files::new(project.path());
        let mut answers = scripted(review("approve", Some(note)));
        let ended = run_gate(project.path(), noted(), &mut answers, &mut files);
        assert_eq!(
            status(&ended.run, 0),
            StageStatus::Blocked(Reason::NeedsPerson)
        );
        assert!(read(project.path(), "NOTE.md").is_none());
    }
}

// --- The check of each path before the gate asks -------------------------------------------------------------------

/// The gate is blocked with `SESSION_FAILED` before it asked: nobody was asked, nothing was waiting and nothing was written.
fn assert_blocked_before_asking(ended: &Ended, queue: &Queue, files: &Files, why: &str) {
    assert_eq!(
        status(&ended.run, 0),
        StageStatus::Blocked(Reason::SessionFailed),
        "{why}"
    );
    assert_eq!(ended.run.status, RunStatus::Halted, "{why}");
    assert_eq!(queue.opens, 0, "{why}");
    assert!(files.written.is_empty(), "{why}");
    assert!(!ended.waited(), "{why}");
    assert!(ended.run.stages[0].wait_ends_at.is_none(), "{why}");
    let detail = ended.run.stages[0].detail.clone().unwrap_or_default();
    assert!(detail.contains("cannot be written"), "{why}: {detail}");
}

#[cfg(unix)]
#[test]
fn a_link_at_the_path_blocks_the_gate_before_it_asks_and_writes_through_nothing() {
    use std::os::unix::fs::symlink;
    let _serial = one_at_a_time();
    let project = TempDir::new("files-link");
    let elsewhere = TempDir::new("files-link-target");
    fs::write(elsewhere.path().join("target.md"), "untouched").unwrap();
    symlink(
        elsewhere.path().join("target.md"),
        project.path().join("SCOPE.md"),
    )
    .unwrap();
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![answer(&[("area", "x")])]);
    let ended = run_gate(project.path(), scope(), &mut queue, &mut files);
    assert_blocked_before_asking(&ended, &queue, &files, "a link at the file");
    assert_eq!(
        read(elsewhere.path(), "target.md").as_deref(),
        Some("untouched")
    );
    // A link on a folder of the path is the same.
    let project = TempDir::new("files-link-folder");
    symlink(elsewhere.path(), project.path().join("docs")).unwrap();
    let nested = workflow(vec![gate(
        "ask",
        GateKind::Input,
        &[("area", "docs/SCOPE.md")],
    )]);
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![answer(&[("area", "x")])]);
    let ended = run_gate(project.path(), nested, &mut queue, &mut files);
    assert_blocked_before_asking(&ended, &queue, &files, "a link on a folder");
    assert!(read(elsewhere.path(), "SCOPE.md").is_none());
}

#[test]
fn a_path_that_is_a_folder_or_has_no_parent_folder_blocks_the_gate_before_it_asks() {
    let _serial = one_at_a_time();
    let project = TempDir::new("files-directory");
    fs::create_dir(project.path().join("SCOPE.md")).unwrap();
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![answer(&[("area", "x")])]);
    let ended = run_gate(project.path(), scope(), &mut queue, &mut files);
    assert_blocked_before_asking(&ended, &queue, &files, "a folder at the path");
    // A folder that is not there is not made.
    let project = TempDir::new("files-no-parent");
    let nested = workflow(vec![gate(
        "ask",
        GateKind::Input,
        &[("area", "missing/SCOPE.md")],
    )]);
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![answer(&[("area", "x")])]);
    let ended = run_gate(project.path(), nested, &mut queue, &mut files);
    assert_blocked_before_asking(&ended, &queue, &files, "no parent folder");
    assert!(!project.path().join("missing").exists());
}

/// The gate waited, and then the write was refused as the early check refuses: `SESSION_FAILED`, with nothing written.
#[cfg(unix)]
fn assert_refused_at_the_write(ended: &Ended, files: &Files, why: &str) {
    assert_eq!(
        status(&ended.run, 0),
        StageStatus::Blocked(Reason::SessionFailed),
        "{why}"
    );
    assert_eq!(ended.run.status, RunStatus::Halted, "{why}");
    assert!(ended.waited(), "{why}");
    assert!(files.written.is_empty(), "{why}");
    let detail = ended.run.stages[0].detail.clone().unwrap_or_default();
    assert!(detail.contains("cannot be written"), "{why}: {detail}");
    assert!(!detail.contains("CANARY"), "{why}: {detail}");
}

#[cfg(unix)]
#[test]
fn a_link_that_appears_while_the_gate_waits_blocks_the_write_and_nothing_is_written_outside() {
    use std::os::unix::fs::symlink;
    let _serial = one_at_a_time();
    let project = TempDir::new("files-late-link");
    let elsewhere = TempDir::new("files-late-link-target");
    fs::write(elsewhere.path().join("target.md"), "untouched").unwrap();
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![GatePoll::Pending, answer(&[("area", "CANARY-late")])]);
    let (link, target) = (
        project.path().join("SCOPE.md"),
        elsewhere.path().join("target.md"),
    );
    // The check before the question passes, because there is no file. A person then waits, and a link takes its place.
    queue.hook = Some(Box::new(move |look| {
        if look == 1 {
            symlink(&target, &link).unwrap();
        }
    }));
    let ended = run_gate(project.path(), scope(), &mut queue, &mut files);
    assert_refused_at_the_write(&ended, &files, "a link at the file");
    assert_eq!(files.checked, ["SCOPE.md"]);
    assert_eq!(
        read(elsewhere.path(), "target.md").as_deref(),
        Some("untouched")
    );
    let outside: Vec<_> = fs::read_dir(elsewhere.path()).unwrap().collect();
    assert_eq!(outside.len(), 1);
    // The link is still a link, and the project holds no other file.
    assert!(fs::symlink_metadata(project.path().join("SCOPE.md"))
        .unwrap()
        .file_type()
        .is_symlink());
}

#[cfg(unix)]
#[test]
fn a_folder_swapped_for_a_link_while_the_gate_waits_blocks_the_write_and_nothing_is_written_outside(
) {
    use std::os::unix::fs::symlink;
    let _serial = one_at_a_time();
    let project = TempDir::new("files-late-folder");
    let elsewhere = TempDir::new("files-late-folder-target");
    fs::create_dir(project.path().join("docs")).unwrap();
    let nested = workflow(vec![gate(
        "ask",
        GateKind::Input,
        &[("area", "docs/SCOPE.md")],
    )]);
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![GatePoll::Pending, answer(&[("area", "CANARY-late")])]);
    let (folder, target) = (project.path().join("docs"), elsewhere.path().to_path_buf());
    queue.hook = Some(Box::new(move |look| {
        if look == 1 {
            fs::remove_dir(&folder).unwrap();
            symlink(&target, &folder).unwrap();
        }
    }));
    let ended = run_gate(project.path(), nested, &mut queue, &mut files);
    assert_refused_at_the_write(&ended, &files, "a folder swapped for a link");
    assert_eq!(fs::read_dir(elsewhere.path()).unwrap().count(), 0);
}

#[cfg(unix)]
#[test]
fn a_parent_folder_that_this_process_cannot_write_blocks_the_gate_before_it_asks() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let project = TempDir::new("files-unwritable");
    let locked = project.path().join("locked");
    fs::create_dir(&locked).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
    // A process with the privilege to write anywhere can write here, and the check must say so.
    let can_write_anyway = fs::write(locked.join("probe"), "x").is_ok();
    let _ = fs::remove_file(locked.join("probe"));
    let nested = workflow(vec![gate(
        "ask",
        GateKind::Input,
        &[("area", "locked/SCOPE.md")],
    )]);
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![answer(&[("area", "x")])]);
    let ended = run_gate(project.path(), nested, &mut queue, &mut files);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    if can_write_anyway {
        assert_eq!(ended.run.status, RunStatus::Passed);
        assert_eq!(read(&locked, "SCOPE.md").as_deref(), Some("x\n"));
        return;
    }
    assert_blocked_before_asking(&ended, &queue, &files, "an unwritable folder");
}

/// A folder that its mode lets another user write, and not this one, is refused before the gate asks, as the mode alone
/// would pass it.
#[cfg(unix)]
#[test]
fn a_parent_folder_with_a_write_bit_for_others_only_is_refused_before_the_gate_asks() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let project = TempDir::new("files-others-only");
    let others = project.path().join("others");
    fs::create_dir(&others).unwrap();
    fs::set_permissions(&others, fs::Permissions::from_mode(0o557)).unwrap();
    let can_write_anyway = fs::write(others.join("probe"), "x").is_ok();
    let _ = fs::remove_file(others.join("probe"));
    let nested = workflow(vec![gate(
        "ask",
        GateKind::Input,
        &[("area", "others/SCOPE.md")],
    )]);
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![answer(&[("area", "x")])]);
    let ended = run_gate(project.path(), nested, &mut queue, &mut files);
    fs::set_permissions(&others, fs::Permissions::from_mode(0o755)).unwrap();
    if can_write_anyway {
        return;
    }
    assert_blocked_before_asking(&ended, &queue, &files, "a folder only others may write");
}

#[test]
fn a_file_that_cannot_be_written_later_blocks_the_gate_and_leaves_the_earlier_files() {
    let _serial = one_at_a_time();
    let project = TempDir::new("files-write-fails");
    let two = workflow(vec![gate(
        "ask",
        GateKind::Input,
        &[("first", "A.md"), ("second", "B.md")],
    )]);
    let mut files = Files::new(project.path());
    files.fail_on = Some("B.md".to_string());
    let mut answers = scripted(input(&[("first", "kept"), ("second", "CANARY-lost")]));
    let ended = run_gate(project.path(), two, &mut answers, &mut files);
    assert_eq!(
        status(&ended.run, 0),
        StageStatus::Blocked(Reason::SessionFailed)
    );
    assert_eq!(read(project.path(), "A.md").as_deref(), Some("kept\n"));
    assert!(read(project.path(), "B.md").is_none());
    let detail = ended.run.stages[0].detail.clone().unwrap_or_default();
    assert!(
        detail.contains("B.md") && !detail.contains("CANARY"),
        "{detail}"
    );
    assert!(ended.run.output_hashes.is_empty());
}

// --- The answer port closes ----------------------------------------------------------------------------------------

#[test]
fn no_file_is_written_when_the_source_closes_after_the_first_of_two_answers() {
    let _serial = one_at_a_time();
    let project = TempDir::new("files-closed");
    let two = workflow(vec![gate(
        "ask",
        GateKind::Input,
        &[("first", "A.md"), ("second", "B.md")],
    )]);
    let mut files = Files::new(project.path());
    // The first answer was given at the prompt, and the input ended before the second.
    let mut queue = Queue::of(vec![GatePoll::Pending, GatePoll::Closed]);
    let ended = run_gate(project.path(), two, &mut queue, &mut files);
    assert_eq!(
        status(&ended.run, 0),
        StageStatus::Blocked(Reason::NeedsPerson)
    );
    assert!(files.written.is_empty());
    assert!(read(project.path(), "A.md").is_none() && read(project.path(), "B.md").is_none());
    assert!(ended.waited());
}

// --- Where the text of a person is --------------------------------------------------------------------------------

/// Every file under `dir`, with its text, so a search can say where a text is.
fn files_under(dir: &Path, found: &mut Vec<(PathBuf, String)>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files_under(&path, found);
        } else if let Ok(text) = fs::read_to_string(&path) {
            found.push((path, text));
        }
    }
}

#[test]
fn a_canary_answer_is_in_the_declared_file_only_and_not_in_the_state_the_events_or_the_next_prompt()
{
    let _serial = one_at_a_time();
    let project = TempDir::new("files-canary");
    let canary = "CANARY-5b1e0f";
    let flow = workflow(vec![
        gate("ask", GateKind::Input, &[("area", "SCOPE.md")]),
        gate("approve", GateKind::Review, &[("note", "NOTE.md")]),
        agent("ship"),
    ]);
    let mut script = Script::default();
    script.gates.insert(
        "ask".to_string(),
        input(&[("area", &format!("{canary}-answer"))]),
    );
    script.gates.insert(
        "approve".to_string(),
        review("approve", Some(&format!("{canary}-note"))),
    );
    let mut answers = ScriptAnswers::new(&script);
    let mut files = Files::new(project.path());
    let ended = run_gate(project.path(), flow, &mut answers, &mut files);
    assert_eq!(ended.run.status, RunStatus::Passed);
    let mut found = Vec::new();
    files_under(project.path(), &mut found);
    let mut holders: Vec<String> = found
        .iter()
        .filter(|(_, text)| text.contains(canary))
        .map(|(path, _)| {
            path.strip_prefix(project.path())
                .unwrap()
                .display()
                .to_string()
        })
        .collect();
    holders.sort();
    assert_eq!(holders, ["NOTE.md", "SCOPE.md"], "{holders:?}");
    // The run folder holds the state, the events and the record of the session of `ship`, whose prompt is the next one.
    assert!(found.iter().any(|(path, _)| path.ends_with("events.jsonl")));
    assert!(found.iter().any(|(path, _)| path.ends_with("2-ship.jsonl")));
}

// --- The first answer wins ----------------------------------------------------------------------------------------

#[test]
fn a_gate_that_waits_takes_the_first_good_answer_for_a_review_with_a_note_too() {
    let _serial = one_at_a_time();
    let project = TempDir::new("files-review-wait");
    let mut files = Files::new(project.path());
    let mut queue = Queue::of(vec![
        GatePoll::Pending,
        GatePoll::Answer(GateAnswer::Review {
            approve: false,
            note: Some("first".to_string()),
        }),
        GatePoll::Answer(GateAnswer::Review {
            approve: true,
            note: Some("second".to_string()),
        }),
    ]);
    let ended = run_gate(project.path(), noted(), &mut queue, &mut files);
    assert_eq!(
        status(&ended.run, 0),
        StageStatus::Blocked(Reason::Rejected)
    );
    assert_eq!(read(project.path(), "NOTE.md").as_deref(), Some("first\n"));
    assert_eq!(queue.polls, 2);
}

#[test]
fn a_script_entry_of_the_other_kind_or_that_the_rules_refuse_blocks_the_stage_with_needs_person() {
    let _serial = one_at_a_time();
    for (label, entry, flow) in [
        (
            "review entry for an input",
            review("approve", None),
            scope(),
        ),
        ("input entry for a review", input(&[("area", "x")]), noted()),
        ("deferred", GateEntry::Defer, scope()),
        ("refused", GateEntry::Refused, scope()),
    ] {
        let project = TempDir::new("files-entry");
        let mut files = Files::new(project.path());
        let mut answers = scripted(entry);
        let ended = run_gate(project.path(), flow, &mut answers, &mut files);
        assert_eq!(
            status(&ended.run, 0),
            StageStatus::Blocked(Reason::NeedsPerson),
            "{label}"
        );
        assert!(files.written.is_empty(), "{label}");
    }
}
