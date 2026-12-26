// SPDX-License-Identifier: Apache-2.0
//! Resume with gates, through the real run store and project folder on the fake harness: a gate before the start stage is
//! kept with its files and asks nobody, a gate that did not pass is asked again, a review with no note resumes, and a
//! changed file of a kept gate refuses the resume.

mod common;

use std::collections::BTreeMap;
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
use workflow_core::ports::{GateAnswer, GateAnswers, GateAsk, GateOpen, GatePoll, RunLock};
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{
    end_abandoned, execute_with_answers, plan_resume, prepare, start, ResumeRefusal,
};
use workflow_core::Reason;

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";
const FAILURE: &str = "KONDUCTOR_RESULT {\"status\": \"failure\", \"outputs\": []}";

fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn agent(name: &str) -> Stage {
    Stage {
        name: name.to_string(),
        agent: "k-developer".to_string(),
        outcome: None,
        prompt: Some(format!("Do {name}.")),
        prompt_file: None,
        template: None,
        outputs: Vec::new(),
        done_when: Vec::new(),
        typed_input: false,
        on_fail: None,
        gate: None,
        uses: None,
        with: Vec::new(),
    }
}

fn gate(name: &str, kind: GateKind, outputs: &[(&str, &str)]) -> Stage {
    Stage {
        agent: String::new(),
        prompt: None,
        outputs: outputs
            .iter()
            .map(|(name, path)| (name.to_string(), path.to_string()))
            .collect(),
        gate: Some(Gate {
            kind,
            instruction: "Tell me.".to_string(),
        }),
        ..agent(name)
    }
}

/// `scope` (an input with `SCOPE.md`), `write`, `approve` (a review with the note `NOTE.md`), `ship`.
fn workflow() -> Workflow {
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
        stages: vec![
            gate("scope", GateKind::Input, &[("area", "SCOPE.md")]),
            agent("write"),
            gate("approve", GateKind::Review, &[("note", "NOTE.md")]),
            agent("ship"),
        ],
    }
}

/// The workflow text that the log reads the gate names from.
const COPY: &str = "stages:\n  - name: scope\n    human_input: Tell me.\n  - name: write\n    agent: k-developer\n  - name: approve\n    human_review: Tell me.\n  - name: ship\n    agent: k-developer\n";

fn session(reply: &str) -> Entry {
    Entry {
        duration_ms: 1,
        ..Entry::new(reply)
    }
}

/// A script: the replies of `write` and `ship`, and the entries of the gates.
fn script(write: &str, gates: &[(&str, GateEntry)]) -> Script {
    let mut script = Script::default();
    script.stages.insert("write".to_string(), session(write));
    script.stages.insert("ship".to_string(), session(SUCCESS));
    for (name, entry) in gates {
        script.gates.insert(name.to_string(), entry.clone());
    }
    script
}

fn answer(text: &str) -> GateEntry {
    GateEntry::Input {
        answers: BTreeMap::from([("area".to_string(), text.to_string())]),
    }
}

fn decision(word: &str, note: Option<&str>) -> GateEntry {
    GateEntry::Review {
        decision: word.to_string(),
        note: note.map(str::to_string),
    }
}

/// A person who answers on the second look: the gate waits first.
struct Late {
    looks: u32,
    entry: GateEntry,
}

impl GateAnswers for Late {
    fn open(&mut self, _: &GateAsk<'_>) -> GateOpen {
        GateOpen::Wait
    }

    fn poll(&mut self, _: &GateAsk<'_>) -> GatePoll {
        self.looks += 1;
        if self.looks < 2 {
            return GatePoll::Pending;
        }
        match &self.entry {
            GateEntry::Review { decision, note } => GatePoll::Answer(GateAnswer::Review {
                approve: decision == "approve",
                note: note.clone(),
            }),
            GateEntry::Input { answers } => GatePoll::Answer(GateAnswer::Input {
                answers: answers.clone(),
            }),
            _ => GatePoll::Closed,
        }
    }
}

/// Nobody answers: the gate waits, and its first look is the end of input.
struct Nobody;

impl GateAnswers for Nobody {
    fn open(&mut self, _: &GateAsk<'_>) -> GateOpen {
        GateOpen::Wait
    }

    fn poll(&mut self, _: &GateAsk<'_>) -> GatePoll {
        GatePoll::Closed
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

    /// How often the stage `name` logged `status`.
    fn logged(&self, name: &str, status: StageStatus) -> usize {
        self.events()
            .iter()
            .filter(|e| matches!(e, EventBody::StageState { stage, status: s, .. } if stage == name && *s == status))
            .count()
    }
}

/// Runs `workflow` in `root`, as a resume of `old` when there is one, with `answers` and `script`.
fn run_with(
    root: &Path,
    old: Option<(&Run, Option<&str>)>,
    script: Script,
    answers: &mut dyn GateAnswers,
) -> Result<Ended, ResumeRefusal> {
    run_at(root, old, script, answers, 0)
}

/// [`run_with`] on a clock that starts `later_ms` after the usual start, so that a deadline of the new run differs from
/// the deadline of an earlier one.
fn run_at(
    root: &Path,
    old: Option<(&Run, Option<&str>)>,
    script: Script,
    answers: &mut dyn GateAnswers,
    later_ms: u64,
) -> Result<Ended, ResumeRefusal> {
    let mut prepared = prepare(workflow(), Some("Ship it."), &BTreeMap::new()).expect("prepared");
    prepared.keep_workflow(COPY);
    if let Some((old, from_stage)) = old {
        let mut files = ProjectDir::new(root);
        prepared.resume_from(plan_resume(
            old,
            &prepared.workflow,
            from_stage,
            &mut files,
        )?);
    }
    let mut store = FileRunStore::open(root).expect("store");
    let mut lock = FileRunLock::new(root);
    let clock = Rc::new(SimulatedClock::default());
    clock.advance(later_ms);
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
    let mut harness = FakeHarness::new(script, Rc::clone(&clock)).with_root(root);
    let mut files = ProjectDir::new(root);
    let mut world = Project::files_only(&mut files);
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
    Ok(Ended {
        run,
        root: root.to_path_buf(),
    })
}

fn scripted(script: &Script) -> ScriptAnswers {
    ScriptAnswers::new(script)
}

fn read(root: &Path, name: &str) -> Option<String> {
    fs::read_to_string(root.join(name)).ok()
}

// --- A kept gate ---------------------------------------------------------------------------------------------------

#[test]
fn a_gate_before_the_start_is_kept_with_its_files_and_asks_nobody() {
    let _serial = one_at_a_time();
    let project = TempDir::new("resume-kept");
    // The first run waits for `scope`, a person answers it on the second look, and the run halts at `write`.
    let first_script = script(FAILURE, &[]);
    let mut answers = Late {
        looks: 0,
        entry: answer("the cli"),
    };
    let first = run_with(project.path(), None, first_script, &mut answers).unwrap();
    assert_eq!(first.run.status, RunStatus::Halted);
    assert_eq!(first.run.stages[0].status, StageStatus::Passed);
    assert!(first.run.stages[0].wait_ends_at.is_some());
    assert_eq!(first.logged("scope", StageStatus::Waiting), 1);
    assert_eq!(
        read(project.path(), "SCOPE.md").as_deref(),
        Some("the cli\n")
    );

    // The resume starts at `write`. Its script would answer `scope` differently, and the gate is not asked.
    let second_script = script(
        SUCCESS,
        &[
            ("scope", answer("NOT ASKED")),
            ("approve", decision("approve", Some("Fine."))),
        ],
    );
    let mut answers = scripted(&second_script);
    let second = run_with(
        project.path(),
        Some((&first.run, None)),
        second_script,
        &mut answers,
    )
    .unwrap();
    assert_eq!(second.run.status, RunStatus::Passed);
    assert_eq!(
        second.run.resumed_from.as_deref(),
        Some(first.run.run_id.as_str())
    );
    assert_eq!(
        read(project.path(), "SCOPE.md").as_deref(),
        Some("the cli\n")
    );
    assert_eq!(read(project.path(), "NOTE.md").as_deref(), Some("Fine.\n"));
    // The kept gate has no wait in the new run, and the new run logged nothing for it but the carried pass.
    assert_eq!(second.run.stages[0].wait_ends_at, None);
    assert_eq!(second.logged("scope", StageStatus::Waiting), 0);
    assert_eq!(second.logged("scope", StageStatus::Running), 0);
    // The hash of the kept gate's file is carried on.
    assert!(second.run.output_hashes.contains_key("scope"));
}

#[test]
fn a_gate_that_was_waiting_when_the_run_halted_is_asked_again_with_a_new_wait() {
    let _serial = one_at_a_time();
    let project = TempDir::new("resume-waiting");
    // `scope` is answered by the script, `write` passes, and nobody answers `approve`.
    let first_script = script(SUCCESS, &[("scope", answer("the cli"))]);
    let mut answers = Both {
        script: scripted(&first_script),
        nobody: Nobody,
    };
    let first = run_with(project.path(), None, first_script, &mut answers).unwrap();
    assert_eq!(first.run.status, RunStatus::Halted);
    assert_eq!(
        first.run.stages[2].status,
        StageStatus::Blocked(Reason::NeedsPerson)
    );
    assert!(first.run.stages[2].wait_ends_at.is_some());
    assert_eq!(first.logged("approve", StageStatus::Waiting), 1);

    // The resume asks `approve` again, a minute later, and a person answers on the second look.
    let second_script = script(SUCCESS, &[]);
    let mut answers = Late {
        looks: 0,
        entry: decision("approve", None),
    };
    let second = run_at(
        project.path(),
        Some((&first.run, None)),
        second_script,
        &mut answers,
        60_000,
    )
    .unwrap();
    assert_eq!(second.run.status, RunStatus::Passed);
    // `scope` and `write` are kept, `approve` is asked again and `ship` runs.
    // Only `ship` started a session in the new run: the kept `write` did not, and a gate never does.
    let sessions: Vec<String> = fs::read_dir(
        second
            .root
            .join(".konductor/runs")
            .join(&second.run.run_id)
            .join("stages"),
    )
    .unwrap()
    .map(|entry| entry.unwrap().file_name().into_string().unwrap())
    .collect();
    assert_eq!(sessions, vec!["3-ship.jsonl".to_string()]);
    assert_eq!(second.logged("approve", StageStatus::Waiting), 1);
    assert_eq!(second.logged("approve", StageStatus::Passed), 1);
    assert_eq!(second.logged("ship", StageStatus::Passed), 1);
    // The new wait is its own 60 minutes: its end is later than the end of the first run's wait, and a kept gate has none.
    let (old_end, new_end) = (
        first.run.stages[2].wait_ends_at.unwrap(),
        second.run.stages[2].wait_ends_at.expect("a new wait"),
    );
    assert!(new_end > old_end, "{new_end} {old_end}");
    assert_eq!(second.run.stages[0].wait_ends_at, None);
}

#[test]
fn a_gate_that_was_waiting_when_its_owner_died_is_blocked_by_the_sweep_and_asked_again_by_a_resume()
{
    let _serial = one_at_a_time();
    let project = TempDir::new("resume-dead-owner");
    let first_script = script(SUCCESS, &[("scope", answer("the cli"))]);
    let mut answers = Both {
        script: scripted(&first_script),
        nobody: Nobody,
    };
    let mut first = run_with(project.path(), None, first_script, &mut answers)
        .unwrap()
        .run;
    // The state as the owner left it when it died at the wait: the run and the stage `waiting`.
    first.status = RunStatus::Waiting;
    first.stages[2].status = StageStatus::Waiting;
    first.stages[2].detail = None;
    end_abandoned(&mut first, 1_793_881_800_000);
    assert_eq!(first.status, RunStatus::Halted);
    assert_eq!(
        first.stages[2].status,
        StageStatus::Blocked(Reason::SessionFailed)
    );

    let second_script = script(SUCCESS, &[]);
    let mut answers = Late {
        looks: 0,
        entry: decision("approve", Some("Fine.")),
    };
    let second = run_at(
        project.path(),
        Some((&first, None)),
        second_script,
        &mut answers,
        60_000,
    )
    .unwrap();
    assert_eq!(second.run.status, RunStatus::Passed);
    assert_eq!(second.logged("approve", StageStatus::Waiting), 1);
    assert_eq!(second.logged("approve", StageStatus::Passed), 1);
    assert!(second.run.stages[2].wait_ends_at.is_some());
    assert_eq!(read(project.path(), "NOTE.md").as_deref(), Some("Fine.\n"));
}

/// `scope` from a script and every other gate from nobody.
struct Both {
    script: ScriptAnswers,
    nobody: Nobody,
}

impl GateAnswers for Both {
    fn open(&mut self, ask: &GateAsk<'_>) -> GateOpen {
        match self.script.open(ask) {
            GateOpen::Unusable => self.nobody.open(ask),
            other => other,
        }
    }

    fn poll(&mut self, ask: &GateAsk<'_>) -> GatePoll {
        self.nobody.poll(ask)
    }
}

#[test]
fn a_review_that_was_approved_with_no_note_is_kept_by_a_resume_from_a_later_stage() {
    let _serial = one_at_a_time();
    let project = TempDir::new("resume-no-note");
    // `approve` passes with no note, so `NOTE.md` is written empty, and `ship` fails.
    let mut first_script = script(
        SUCCESS,
        &[
            ("scope", answer("the cli")),
            ("approve", decision("approve", None)),
        ],
    );
    first_script
        .stages
        .insert("ship".to_string(), session(FAILURE));
    let mut answers = scripted(&first_script);
    let first = run_with(project.path(), None, first_script, &mut answers).unwrap();
    assert_eq!(first.run.status, RunStatus::Halted);
    assert_eq!(first.run.stages[2].status, StageStatus::Passed);
    assert_eq!(read(project.path(), "NOTE.md").as_deref(), Some(""));

    let second_script = script(SUCCESS, &[]);
    let mut answers = scripted(&second_script);
    let second = run_with(
        project.path(),
        Some((&first.run, None)),
        second_script,
        &mut answers,
    )
    .expect("a review with no note resumes");
    assert_eq!(second.run.status, RunStatus::Passed);
    assert_eq!(second.logged("approve", StageStatus::Waiting), 0);
}

#[test]
fn a_file_of_a_kept_gate_that_changed_refuses_the_resume() {
    let _serial = one_at_a_time();
    let project = TempDir::new("resume-changed");
    let first_script = script(FAILURE, &[("scope", answer("the cli"))]);
    let mut answers = scripted(&first_script);
    let first = run_with(project.path(), None, first_script, &mut answers).unwrap();
    fs::write(project.path().join("SCOPE.md"), "edited\n").unwrap();
    let second_script = script(SUCCESS, &[]);
    let mut answers = scripted(&second_script);
    let refused = run_with(
        project.path(),
        Some((&first.run, None)),
        second_script,
        &mut answers,
    )
    .err()
    .expect("a refusal");
    assert_eq!(
        refused,
        ResumeRefusal::OutputsChanged {
            stage: "scope".to_string(),
            path: "SCOPE.md".to_string()
        }
    );
}

#[test]
fn a_resume_from_a_gate_asks_it_again_and_writes_its_files_again() {
    let _serial = one_at_a_time();
    let project = TempDir::new("resume-from-gate");
    let first_script = script(FAILURE, &[("scope", answer("the cli"))]);
    let mut answers = scripted(&first_script);
    let first = run_with(project.path(), None, first_script, &mut answers).unwrap();

    // Resume from `scope` itself, which is at or before the first stage that did not pass.
    let second_script = script(
        SUCCESS,
        &[
            ("scope", answer("the library")),
            ("approve", decision("approve", None)),
        ],
    );
    let mut answers = scripted(&second_script);
    let second = run_with(
        project.path(),
        Some((&first.run, Some("scope"))),
        second_script,
        &mut answers,
    )
    .unwrap();
    assert_eq!(second.run.status, RunStatus::Passed);
    assert_eq!(
        read(project.path(), "SCOPE.md").as_deref(),
        Some("the library\n")
    );
    assert_eq!(second.logged("scope", StageStatus::Passed), 1);
}
