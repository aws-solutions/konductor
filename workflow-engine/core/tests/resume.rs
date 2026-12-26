// SPDX-License-Identifier: Apache-2.0
//! Resume: the output hashes a passed stage keeps, the rules of [`plan_resume`], and a resumed run that runs only the
//! stages it did not carry.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;

use workflow_core::checks::Project;
use workflow_core::model::{Intent, Param, Stage, Workflow};
use workflow_core::ports::{
    Claim, Clock, GroupState, Harness, Launch, LaunchEnd, Launched, LockRecord, Owner, PortError,
    Probe, ProcessGroup, ProcessLauncher, ProjectFiles, RunLock, RunStore, Session, SessionEnd,
    SessionOutcome,
};
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{
    execute, plan_resume, prepare, start, Prepared, Resume, ResumeRefusal,
};
use workflow_core::trust::sha256_hex;
use workflow_core::Reason;

// 2026-11-05T12:30:00Z
const T0: u64 = 1_793_881_800_000;

struct NoGroups;

impl ProcessLauncher for NoGroups {
    fn launch(
        &mut self,
        _: &Launch,
        _: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        Launched {
            end: LaunchEnd::NotStarted("this test starts no process".to_string()),
            output: String::new(),
            head: String::new(),
            errors: String::new(),
            output_cut: false,
            errors_cut: false,
        }
    }
    fn group_state(&mut self, _: &ProcessGroup) -> GroupState {
        GroupState::Gone
    }
    fn end_group(&mut self, _: &ProcessGroup) -> Result<(), String> {
        Ok(())
    }
}

struct FakeClock(Cell<u64>);

impl Clock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.0.get()
    }

    fn pause(&self, ms: u64) {
        self.0.set(self.0.get() + ms);
    }
}

/// The project's files in memory. Each write gives the file a new modification time, so the evidence check sees it as
/// changed.
#[derive(Default)]
struct Files {
    contents: RefCell<BTreeMap<String, (String, u128)>>,
    writes: Cell<u128>,
}

impl Files {
    fn write(&self, path: &str, text: &str) {
        self.writes.set(self.writes.get() + 1);
        self.contents
            .borrow_mut()
            .insert(path.to_string(), (text.to_string(), self.writes.get()));
    }
    fn remove(&self, path: &str) {
        self.contents.borrow_mut().remove(path);
    }
}

struct FilesPort<'a>(&'a Files);

impl ProjectFiles for FilesPort<'_> {
    fn probe(&mut self, path: &str, max_hash_bytes: u64) -> Probe {
        match self.0.contents.borrow().get(path) {
            None => Probe::Absent,
            Some((text, modified)) => Probe::File {
                size: text.len() as u64,
                modified_ns: Some(*modified),
                hash: (max_hash_bytes >= text.len() as u64 && max_hash_bytes > 0)
                    .then(|| sha256_hex(text.as_bytes())),
            },
        }
    }
}

/// A harness whose session writes each output its stage declares, with `text`, and succeeds. A stage in `fails` exits
/// 1 and writes nothing.
struct WritingHarness<'a> {
    files: &'a Files,
    outputs: BTreeMap<String, Vec<String>>,
    text: String,
    fails: Vec<String>,
    sessions: Vec<String>,
}

impl Harness for WritingHarness<'_> {
    fn run_session(&mut self, session: &Session) -> SessionOutcome {
        self.sessions.push(session.stage.to_string());
        if self.fails.iter().any(|stage| stage == session.stage) {
            return SessionOutcome {
                end: SessionEnd::Exited(1),
                final_message: String::new(),
                errors_tail: String::new(),
                final_cut: false,
                errors_cut: false,
                notes: Vec::new(),
                stream: Vec::new(),
                turn_outputs: Vec::new(),
            };
        }
        let paths = self.outputs.get(session.stage).cloned().unwrap_or_default();
        for path in &paths {
            self.files.write(path, &self.text);
        }
        let reported: Vec<String> = paths.iter().map(|p| format!("\"{p}\"")).collect();
        SessionOutcome {
            end: SessionEnd::Exited(0),
            final_message: format!(
                "KONDUCTOR_RESULT {{\"status\": \"success\", \"outputs\": [{}]}}",
                reported.join(", ")
            ),
            errors_tail: String::new(),
            final_cut: false,
            errors_cut: false,
            notes: Vec::new(),
            stream: Vec::new(),
            turn_outputs: Vec::new(),
        }
    }
}

#[derive(Default)]
struct MemoryStore {
    states: BTreeMap<String, Option<String>>,
    next: usize,
}

impl RunStore for MemoryStore {
    fn reserve(&mut self, prefix: &str) -> Result<String, PortError> {
        self.next += 1;
        let id = format!("{prefix}-run{:02}", self.next);
        self.states.insert(id.clone(), None);
        Ok(id)
    }
    fn discard(&mut self, run_id: &str) -> Result<(), PortError> {
        self.states.remove(run_id);
        Ok(())
    }
    fn write_state(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        self.states
            .insert(run_id.to_string(), Some(text.to_string()));
        Ok(())
    }
    fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError> {
        Ok(self.states.get(run_id).cloned().flatten())
    }
    fn list(&self) -> Result<Vec<String>, PortError> {
        Ok(self.states.keys().cloned().collect())
    }
}

#[derive(Default)]
struct MemoryLock(Option<LockRecord>);

impl RunLock for MemoryLock {
    fn try_claim(&mut self, record: &LockRecord) -> Result<Claim, PortError> {
        match &self.0 {
            Some(holder) => Ok(Claim::Held(Some(holder.clone()))),
            None => {
                self.0 = Some(record.clone());
                Ok(Claim::Acquired)
            }
        }
    }
    fn release(&mut self) {
        self.0 = None;
    }
}

/// Stages `draft` (writes `DRAFT.md`), `review` (writes `REVIEW.md`) and `ship` (no outputs).
fn workflow() -> Workflow {
    let stage = |name: &str, outputs: &[(&str, &str)]| Stage {
        name: name.to_string(),
        agent: "k-developer".to_string(),
        outcome: None,
        prompt: Some(format!("Do {name}.")),
        prompt_file: None,
        template: None,
        outputs: outputs
            .iter()
            .map(|(id, path)| (id.to_string(), path.to_string()))
            .collect(),
        done_when: Vec::new(),
        typed_input: false,
        on_fail: None,
        gate: None,
        uses: None,
        with: Vec::new(),
    };
    let params = BTreeMap::from([(
        "goal".to_string(),
        Param {
            default: Some("Default goal.".to_string()),
            ..Param::default()
        },
    )]);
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
            stage("draft", &[("draft", "DRAFT.md")]),
            stage("review", &[("review", "REVIEW.md")]),
            stage("ship", &[]),
        ],
    }
}

fn outputs() -> BTreeMap<String, Vec<String>> {
    BTreeMap::from([
        ("draft".to_string(), vec!["DRAFT.md".to_string()]),
        ("review".to_string(), vec!["REVIEW.md".to_string()]),
    ])
}

struct World {
    clock: FakeClock,
    store: MemoryStore,
    files: Files,
}

impl World {
    fn new() -> World {
        World {
            clock: FakeClock(Cell::new(T0)),
            store: MemoryStore::default(),
            files: Files::default(),
        }
    }

    /// Starts and executes a run of [`workflow`]. Stages in `fails` exit 1. Gives the run and the stages that had a
    /// session.
    fn run(&mut self, prepared: &Prepared, fails: &[&str]) -> (Run, Vec<String>) {
        let mut lock = MemoryLock::default();
        let started = start(
            prepared,
            "fake",
            Owner {
                pid: 100,
                started: "2026-11-05T12:29:58Z".to_string(),
            },
            &mut self.store,
            &mut lock,
            &self.clock,
            &mut NoGroups,
        )
        .expect("start");
        let mut run = started.run;
        let mut harness = WritingHarness {
            files: &self.files,
            outputs: outputs(),
            text: format!("written by {}", run.run_id),
            fails: fails.iter().map(|s| s.to_string()).collect(),
            sessions: Vec::new(),
        };
        let mut port = FilesPort(&self.files);
        execute(
            &mut run,
            prepared,
            &mut harness,
            &self.clock,
            &mut self.store,
            &mut Project::files_only(&mut port),
            &mut |_, _| {},
        )
        .expect("execute");
        self.clock.0.set(self.clock.0.get() + 60_000);
        (run, harness.sessions)
    }

    fn halted_at_review(&mut self) -> Run {
        let (run, _) = self.run(&fresh(), &["review"]);
        assert_eq!(run.status, RunStatus::Halted);
        run
    }

    fn plan(&self, old: &Run, from: Option<&str>) -> Result<Resume, ResumeRefusal> {
        plan_resume(old, &workflow(), from, &mut FilesPort(&self.files))
    }
}

fn fresh() -> Prepared {
    prepare(workflow(), Some("Ship it."), &BTreeMap::new()).expect("prepared")
}

#[test]
fn a_passed_stage_keeps_the_hash_of_each_declared_output_and_the_state_keeps_it() {
    let mut world = World::new();
    let run = world.halted_at_review();
    let text = format!("written by {}", run.run_id);
    let want = BTreeMap::from([(
        "draft".to_string(),
        BTreeMap::from([("DRAFT.md".to_string(), sha256_hex(text.as_bytes()))]),
    )]);
    assert_eq!(run.output_hashes, want);
    let kept = Run::from_text(world.store.states[&run.run_id].as_deref().unwrap()).unwrap();
    assert_eq!(kept.output_hashes, want);
    assert_eq!(kept.resumed_from, None);
}

#[test]
fn a_resume_runs_from_the_first_stage_that_did_not_pass_and_carries_the_ones_before() {
    let mut world = World::new();
    let old = world.halted_at_review();
    let resume = world.plan(&old, None).expect("resumable");
    assert_eq!(resume.from, 1);
    let mut prepared = fresh();
    prepared.resume_from(resume);
    let (run, sessions) = world.run(&prepared, &[]);
    assert_eq!(sessions, ["review", "ship"]);
    assert_eq!(run.status, RunStatus::Passed);
    assert_ne!(run.run_id, old.run_id);
    assert_eq!(run.resumed_from.as_deref(), Some(old.run_id.as_str()));
    assert_eq!(run.stages[0], old.stages[0]);
    assert_eq!(run.output_hashes["draft"], old.output_hashes["draft"]);
    assert!(run.output_hashes.contains_key("review"));
    // The old run stays as it was.
    let kept = Run::from_text(world.store.states[&old.run_id].as_deref().unwrap()).unwrap();
    assert_eq!(kept, old);
    let stored = Run::from_text(world.store.states[&run.run_id].as_deref().unwrap()).unwrap();
    assert_eq!(stored.resumed_from, run.resumed_from);
}

#[test]
fn a_gate_that_a_resume_carries_has_no_wait_in_the_new_run() {
    let mut world = World::new();
    let mut old = world.halted_at_review();
    // The first stage stands for a gate that waited before it passed.
    old.stages[0].wait_ends_at = Some(1_793_885_400_000);
    let resume = world.plan(&old, None).expect("resumable");
    assert_eq!(resume.from, 1);
    assert_eq!(resume.carried[0].status, StageStatus::Passed);
    assert_eq!(resume.carried[0].wait_ends_at, None);
}

#[test]
fn a_resume_from_an_earlier_stage_runs_it_again_and_carries_only_the_ones_before_it() {
    let mut world = World::new();
    let old = world.halted_at_review();
    let resume = world.plan(&old, Some("draft")).expect("resumable");
    assert_eq!(resume.from, 0);
    assert!(resume.carried.is_empty());
    let mut prepared = fresh();
    prepared.resume_from(resume);
    let (run, sessions) = world.run(&prepared, &[]);
    assert_eq!(sessions, ["draft", "review", "ship"]);
    assert_eq!(run.status, RunStatus::Passed);
}

#[test]
fn only_a_halted_run_can_be_resumed() {
    let mut world = World::new();
    let (passed, _) = world.run(&fresh(), &[]);
    assert_eq!(world.plan(&passed, None), Err(ResumeRefusal::NotHalted));
    let mut running = world.halted_at_review();
    running.status = RunStatus::Running;
    assert_eq!(world.plan(&running, None), Err(ResumeRefusal::NotHalted));
}

#[test]
fn a_stopped_run_can_be_resumed_from_its_stopped_stage() {
    let mut world = World::new();
    let mut old = world.halted_at_review();
    old.stages[1].status = StageStatus::Blocked(Reason::Stopped);
    assert_eq!(world.plan(&old, None).map(|r| r.from), Ok(1));
}

#[test]
fn from_stage_must_be_a_stage_and_not_after_the_first_that_did_not_pass() {
    let mut world = World::new();
    let old = world.halted_at_review();
    assert_eq!(
        world.plan(&old, Some("deploy")),
        Err(ResumeRefusal::UnknownStage)
    );
    assert_eq!(
        world.plan(&old, Some("ship")),
        Err(ResumeRefusal::FromStageLater {
            first: "review".to_string()
        })
    );
    assert_eq!(world.plan(&old, Some("review")).map(|r| r.from), Ok(1));
}

#[test]
fn an_output_of_a_carried_stage_that_changed_or_went_away_refuses_the_resume() {
    let mut world = World::new();
    let old = world.halted_at_review();
    let changed = Err(ResumeRefusal::OutputsChanged {
        stage: "draft".to_string(),
        path: "DRAFT.md".to_string(),
    });
    world.files.write("DRAFT.md", "edited by hand");
    assert_eq!(world.plan(&old, None), changed);
    world.files.remove("DRAFT.md");
    assert_eq!(world.plan(&old, None), changed);
    // A resume that runs the stage again does not look at its output.
    assert!(world.plan(&old, Some("draft")).is_ok());
}

/// A plan hashes a carried output only up to the per-file cap, so a file over it reads as changed even when its bytes
/// match the kept hash.
#[test]
fn a_carried_output_over_the_hash_cap_refuses_the_resume_and_one_at_the_cap_does_not() {
    use workflow_core::limits::OUTPUT_HASH_FILE_BYTES;
    let mut world = World::new();
    let mut old = world.halted_at_review();
    for (size, ok) in [
        (OUTPUT_HASH_FILE_BYTES, true),
        (OUTPUT_HASH_FILE_BYTES + 1, false),
    ] {
        let text = "a".repeat(size as usize);
        world.files.write("DRAFT.md", &text);
        old.output_hashes.insert(
            "draft".to_string(),
            BTreeMap::from([("DRAFT.md".to_string(), sha256_hex(text.as_bytes()))]),
        );
        assert_eq!(world.plan(&old, None).is_ok(), ok, "{size} bytes");
    }
}

#[test]
fn a_carried_stage_with_no_kept_hash_refuses_the_resume() {
    let mut world = World::new();
    let mut old = world.halted_at_review();
    old.output_hashes.clear();
    assert_eq!(
        world.plan(&old, None),
        Err(ResumeRefusal::OutputsNotKept {
            stage: "draft".to_string(),
            path: "DRAFT.md".to_string(),
        })
    );
}

#[test]
fn a_run_whose_stages_are_not_the_workflows_cannot_be_resumed() {
    let mut world = World::new();
    let mut old = world.halted_at_review();
    old.stages[2].name = "deploy".to_string();
    assert_eq!(world.plan(&old, None), Err(ResumeRefusal::StagesDiffer));
    old.stages.pop();
    assert_eq!(world.plan(&old, None), Err(ResumeRefusal::StagesDiffer));
}

#[test]
fn a_state_from_before_resume_reads_with_no_hashes_and_a_damaged_entry_is_dropped() {
    let mut world = World::new();
    let old = world.halted_at_review();
    let text = world.store.states[&old.run_id].clone().unwrap();
    let mut root = workflow_core::json::parse(&text).unwrap();
    if let workflow_core::json::Json::Object(map) = &mut root {
        map.remove("output_hashes");
    }
    let before = Run::from_text(&root.pretty()).unwrap();
    assert!(before.output_hashes.is_empty());
    assert_eq!(before.resumed_from, None);
    let damaged = text.replace(&old.output_hashes["draft"]["DRAFT.md"], "not-a-hash");
    let read = Run::from_text(&damaged).unwrap();
    assert_eq!(read.output_hashes["draft"], BTreeMap::new());
    assert!(matches!(
        world.plan(&read, None),
        Err(ResumeRefusal::OutputsNotKept { .. })
    ));
}

#[test]
fn an_output_that_a_later_carried_stage_rewrote_is_matched_with_that_stages_hash() {
    let mut flow = workflow();
    flow.stages[1].outputs = vec![("review".to_string(), "DRAFT.md".to_string())];
    let prepared = prepare(flow.clone(), Some("Ship it."), &BTreeMap::new()).expect("prepared");
    let mut world = World::new();
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared,
        "fake",
        Owner {
            pid: 100,
            started: "2026-11-05T12:29:58Z".to_string(),
        },
        &mut world.store,
        &mut lock,
        &world.clock,
        &mut NoGroups,
    )
    .expect("start");
    let mut run = started.run;
    let harness = WritingHarness {
        files: &world.files,
        outputs: BTreeMap::from([
            ("draft".to_string(), vec!["DRAFT.md".to_string()]),
            ("review".to_string(), vec!["DRAFT.md".to_string()]),
        ]),
        text: String::new(),
        fails: vec!["ship".to_string()],
        sessions: Vec::new(),
    };
    // Each session writes other bytes, as a real rewrite does.
    struct Rewriting<'a>(WritingHarness<'a>, usize);
    impl Harness for Rewriting<'_> {
        fn run_session(&mut self, session: &Session) -> SessionOutcome {
            self.1 += 1;
            self.0.text = format!("version {}", self.1);
            self.0.run_session(session)
        }
    }
    let mut rewriting = Rewriting(harness, 0);
    let mut port = FilesPort(&world.files);
    execute(
        &mut run,
        &prepared,
        &mut rewriting,
        &world.clock,
        &mut world.store,
        &mut Project::files_only(&mut port),
        &mut |_, _| {},
    )
    .expect("execute");
    assert_eq!(rewriting.0.sessions, ["draft", "review", "ship"]);
    assert_eq!(run.status, RunStatus::Halted);
    let plan = plan_resume(&run, &flow, None, &mut FilesPort(&world.files));
    assert_eq!(plan.map(|resume| resume.from), Ok(2));
}

#[test]
fn an_output_the_first_stage_kept_no_hash_of_resumes_when_a_later_carried_stage_kept_one() {
    let mut flow = workflow();
    flow.stages[1].outputs = vec![("review".to_string(), "DRAFT.md".to_string())];
    let prepared = prepare(flow.clone(), Some("Ship it."), &BTreeMap::new()).expect("prepared");
    let mut world = World::new();
    let mut lock = MemoryLock::default();
    let started = start(
        &prepared,
        "fake",
        Owner {
            pid: 100,
            started: "2026-11-05T12:29:58Z".to_string(),
        },
        &mut world.store,
        &mut lock,
        &world.clock,
        &mut NoGroups,
    )
    .expect("start");
    let mut run = started.run;
    let mut harness = WritingHarness {
        files: &world.files,
        outputs: BTreeMap::from([
            ("draft".to_string(), vec!["DRAFT.md".to_string()]),
            ("review".to_string(), vec!["DRAFT.md".to_string()]),
        ]),
        text: "v1".to_string(),
        fails: vec!["ship".to_string()],
        sessions: Vec::new(),
    };
    let mut port = FilesPort(&world.files);
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &world.clock,
        &mut world.store,
        &mut Project::files_only(&mut port),
        &mut |_, _| {},
    )
    .expect("execute");
    assert_eq!(run.status, RunStatus::Halted);
    // As when the draft was over the hash cap and the review cut it down.
    run.output_hashes
        .get_mut("draft")
        .expect("draft hashes")
        .remove("DRAFT.md");
    let plan = plan_resume(&run, &flow, None, &mut FilesPort(&world.files));
    assert_eq!(plan.map(|resume| resume.from), Ok(2));
}

/// Files of given sizes, each hashed only when the probe allows that size, as the real port does.
struct Sized(BTreeMap<String, u64>);

impl ProjectFiles for Sized {
    fn probe(&mut self, path: &str, max_hash_bytes: u64) -> Probe {
        match self.0.get(path) {
            None => Probe::Absent,
            Some(&size) => Probe::File {
                size,
                modified_ns: Some(1),
                hash: (max_hash_bytes > 0 && size <= max_hash_bytes)
                    .then(|| format!("hash-of-{path}")),
            },
        }
    }
}

#[test]
fn a_passed_stage_keeps_no_hash_of_a_file_over_16_mib_or_past_64_mib_of_its_outputs() {
    const MIB: u64 = 1024 * 1024;
    let mut files = Sized(BTreeMap::from([
        ("big.bin".to_string(), 16 * MIB + 1),
        ("a.bin".to_string(), 16 * MIB),
        ("b.bin".to_string(), 16 * MIB),
        ("c.bin".to_string(), 16 * MIB),
        ("d.bin".to_string(), 16 * MIB),
        ("e.bin".to_string(), 1),
    ]));
    let kept = workflow_core::evidence::hashes(
        &mut files,
        &[
            "big.bin", "a.bin", "b.bin", "c.bin", "d.bin", "e.bin", "gone.bin",
        ],
    );
    // 16 MiB is the most one file may be, and the four that fit use the 64 MiB of the stage.
    let names: Vec<&str> = kept.keys().map(String::as_str).collect();
    assert_eq!(names, ["a.bin", "b.bin", "c.bin", "d.bin"]);
}
