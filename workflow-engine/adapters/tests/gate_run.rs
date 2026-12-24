// SPDX-License-Identifier: Apache-2.0
//! Gates run through the real run store and lock on the fake harness and a simulated clock: a script answers a gate or
//! leaves it to a person, a gate that waits is `waiting` until an answer, a stop or the end of 60 minutes, and no gate
//! starts a session.

mod common;

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use common::TempDir;
use workflow_adapters::fake_harness::Entry;
use workflow_adapters::process::current_owner;
use workflow_adapters::stop::StopMarker;
use workflow_adapters::{
    check_ports, FakeHarness, FileRunLock, FileRunStore, GateEntry, ProjectDir, Script,
    ScriptAnswers, SimulatedClock, SystemLauncher,
};
use workflow_core::checks::Project;
use workflow_core::events::EventBody;
use workflow_core::limits::GATE_WAIT_MS;
use workflow_core::model::{Check, CheckKind, Gate, GateKind, Intent, Param, Stage, Workflow};
use workflow_core::ports::{Clock, GateAnswer, GateAnswers, GateAsk, GateOpen, RunLock, RunStore};
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{execute_with_answers, prepare, recover, start};
use workflow_core::Reason;

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";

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
    }
}

fn gate(name: &str, kind: GateKind) -> Stage {
    Stage {
        agent: String::new(),
        prompt: None,
        gate: Some(Gate {
            kind,
            instruction: "Look at it.".to_string(),
        }),
        ..agent(name)
    }
}

/// `write`, the gate `approve`, then `ship`.
fn workflow(middle: Stage, accept: Vec<Check>) -> Workflow {
    let mut params = BTreeMap::new();
    params.insert("goal".to_string(), Param::default());
    let mut ship = agent("ship");
    ship.done_when = accept.iter().map(|c| c.id.clone()).collect();
    Workflow {
        format: "konductor/1".to_string(),
        name: "t".to_string(),
        version: "0.1.0".to_string(),
        intent: Intent {
            outcome: "Done.".to_string(),
            accept,
        },
        params,
        stages: vec![agent("write"), middle, ship],
    }
}

fn plain() -> Workflow {
    workflow(gate("approve", GateKind::Review), Vec::new())
}

fn script(gate_entry: Option<GateEntry>) -> Script {
    let mut script = Script::default();
    for name in ["write", "ship"] {
        script.stages.insert(
            name.to_string(),
            Entry {
                duration_ms: 1,
                ..Entry::new(SUCCESS)
            },
        );
    }
    if let Some(entry) = gate_entry {
        script.gates.insert("approve".to_string(), entry);
    }
    script
}

fn decision(word: &str) -> GateEntry {
    GateEntry::Review {
        decision: word.to_string(),
        note: None,
    }
}

/// The workflow text that the log reads the gate names from.
const COPY: &str = "stages:\n  - name: write\n    agent: k-developer\n  - name: approve\n    human_review: Look at it.\n  - name: ship\n    agent: k-developer\n";

/// A person who answers a gate that waits: at which look, and what happens at each look.
struct Person {
    /// The look at which the answer comes. `None` is no answer at all.
    answers_at: Option<u32>,
    looks: u32,
    /// The state of the run on disk at each look.
    seen: RefCell<Vec<Run>>,
    project: PathBuf,
    /// Called with the number of the look.
    on_look: Box<dyn FnMut(u32)>,
    approve: bool,
    /// Gives a refused answer, a note for a stage with no note path, at the first look.
    bad_first: bool,
}

impl Person {
    fn new(project: &Path, answers_at: Option<u32>) -> Person {
        Person {
            answers_at,
            looks: 0,
            seen: RefCell::new(Vec::new()),
            project: project.to_path_buf(),
            on_look: Box::new(|_| {}),
            approve: true,
            bad_first: false,
        }
    }

    fn read_state(&self) -> Option<Run> {
        let store = FileRunStore::existing(&self.project).ok()??;
        let id = store.list().ok()?.pop()?;
        Run::from_text(&store.read_state(&id).ok()??)
    }
}

impl GateAnswers for Person {
    fn open(&mut self, _: &GateAsk<'_>) -> GateOpen {
        GateOpen::Wait
    }

    fn poll(&mut self, _: &GateAsk<'_>) -> Option<GateAnswer> {
        self.looks += 1;
        if let Some(run) = self.read_state() {
            self.seen.borrow_mut().push(run);
        }
        (self.on_look)(self.looks);
        if self.bad_first && self.looks == 1 {
            return Some(GateAnswer::Review {
                approve: true,
                note: Some("no note path".to_string()),
            });
        }
        (Some(self.looks) == self.answers_at).then_some(GateAnswer::Review {
            approve: self.approve,
            note: None,
        })
    }
}

struct Ended {
    run: Run,
    project_root: PathBuf,
    /// The names of the stages that were reported as ended, in order.
    ended: Vec<String>,
}

impl Ended {
    fn run_dir(&self) -> PathBuf {
        self.project_root
            .join(".konductor/runs")
            .join(&self.run.run_id)
    }

    fn events(&self) -> Vec<EventBody> {
        FileRunStore::open(&self.project_root)
            .unwrap()
            .read_events(&self.run.run_id)
            .unwrap()
            .into_iter()
            .map(|e| e.body)
            .collect()
    }

    /// Whether the run kept the record of a session at `index`: the file is named for the place of the stage.
    fn kept(&self, index: usize, name: &str) -> bool {
        let file = format!("{index}-{name}.jsonl");
        self.run_dir().join("stages").join(file).exists()
    }
}

fn state(name: &str, status: StageStatus, wait_ends_at: Option<u64>) -> EventBody {
    EventBody::StageState {
        stage: name.to_string(),
        status,
        iteration: None,
        wait_ends_at,
    }
}

/// Runs `workflow` in `project` with `script`, and the answers of `answers` (the script's own when none is given).
fn run_with(
    project: &Path,
    workflow: Workflow,
    script: Script,
    clock: &Rc<SimulatedClock>,
    answers: Option<&mut dyn GateAnswers>,
    check_clock: Option<Box<dyn Clock>>,
) -> Ended {
    let mut prepared = prepare(workflow, Some("Ship it."), &BTreeMap::new()).expect("prepared");
    prepared.keep_workflow(COPY);
    let mut store = FileRunStore::open(project).expect("store");
    let mut lock = FileRunLock::new(project);
    let mut start_launcher = SystemLauncher::new();
    let started = start(
        &prepared,
        "fake",
        current_owner(),
        &mut store,
        &mut lock,
        &**clock,
        &mut start_launcher,
    )
    .expect("start");
    let mut run = started.run;
    let mut scripted = ScriptAnswers::new(&script);
    let mut harness = FakeHarness::new(script, Rc::clone(clock)).with_root(project);
    let mut files = ProjectDir::new(project);
    let root = project.to_string_lossy().into_owned();
    let mut launcher = SystemLauncher::with_grace_ms(200);
    let guard = || Ok(());
    let mut ports = check_ports(&mut launcher, &guard, &root);
    if let Some(check_clock) = check_clock {
        ports.clock = check_clock;
        ports.total_ms = 600_000;
    }
    let mut world = Project {
        files: &mut files,
        checks: Some(ports),
    };
    let mut ended = Vec::new();
    let answers: &mut dyn GateAnswers = match answers {
        Some(answers) => answers,
        None => &mut scripted,
    };
    execute_with_answers(
        &mut run,
        &prepared,
        &mut harness,
        &**clock,
        &mut store,
        &mut world,
        answers,
        &mut |stage, _| ended.push(stage.name.clone()),
    )
    .expect("execute");
    lock.release();
    Ended {
        run,
        project_root: project.to_path_buf(),
        ended,
    }
}

fn run_scripted(project: &Path, workflow: Workflow, gate_entry: Option<GateEntry>) -> Ended {
    let clock = Rc::new(SimulatedClock::default());
    run_with(project, workflow, script(gate_entry), &clock, None, None)
}

// --- A script answers ----------------------------------------------------------------------------------------------

#[test]
fn a_script_that_approves_passes_the_review_and_starts_no_session_for_it() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-approve");
    let ended = run_scripted(project.path(), plain(), Some(decision("approve")));
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(ended.run.exit_code, Some(0));
    assert!(ended
        .run
        .stages
        .iter()
        .all(|s| s.status == StageStatus::Passed));
    // The fake harness has no entry for the gate, so a session for it would have ended the run as one that could not
    // start. The gate has no record of a session either.
    assert!(ended.kept(0, "write") && ended.kept(2, "ship"));
    assert!(!ended.kept(1, "approve"));
    assert_eq!(ended.run.stages[1].wait_ends_at, None);
    // A scripted answer logs `passed` and never `waiting` or `running`.
    assert_eq!(
        ended.events(),
        vec![
            state("write", StageStatus::Running, None),
            state("write", StageStatus::Passed, None),
            state("approve", StageStatus::Passed, None),
            state("ship", StageStatus::Running, None),
            state("ship", StageStatus::Passed, None),
            EventBody::RunFinished {
                status: RunStatus::Passed,
                exit_code: 0
            },
        ]
    );
}

#[test]
fn a_script_that_rejects_blocks_the_review_and_halts_the_run() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-reject");
    let ended = run_scripted(project.path(), plain(), Some(decision("reject")));
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(ended.run.exit_code, Some(1));
    assert_eq!(
        ended.run.stages[1].status,
        StageStatus::Blocked(Reason::Rejected)
    );
    assert_eq!(
        ended.run.stages[1].detail.as_deref(),
        Some("Rejected by a person.")
    );
    assert_eq!(ended.run.stages[2].status, StageStatus::Pending);
    assert!(!ended.kept(1, "approve"));
    assert_eq!(ended.ended, ["write", "approve"]);
}

#[test]
fn a_gate_with_no_usable_entry_is_blocked_with_needs_person() {
    let _serial = one_at_a_time();
    let note = GateEntry::Review {
        decision: "approve".to_string(),
        note: Some("fine".to_string()),
    };
    let with_outputs = {
        let mut review = gate("approve", GateKind::Review);
        review.outputs = vec![("note".to_string(), "NOTE.md".to_string())];
        workflow(review, Vec::new())
    };
    let cases = [
        ("none", None, plain()),
        ("defer", Some(GateEntry::Defer), plain()),
        ("word", Some(decision("maybe")), plain()),
        ("case", Some(decision("Approve")), plain()),
        // The route refuses a note for a stage with no note path.
        ("note", Some(note), plain()),
        (
            "input",
            Some(decision("approve")),
            workflow(gate("approve", GateKind::Input), Vec::new()),
        ),
        ("outputs", Some(decision("approve")), with_outputs),
    ];
    for (label, entry, workflow) in cases {
        let project = TempDir::new("gate-needs-person");
        let ended = run_scripted(project.path(), workflow, entry);
        assert_eq!(ended.run.status, RunStatus::Halted, "{label}");
        assert_eq!(
            ended.run.stages[1].status,
            StageStatus::Blocked(Reason::NeedsPerson),
            "{label}"
        );
        assert_eq!(ended.run.stages[1].wait_ends_at, None, "{label}");
        assert_eq!(ended.run.stages[2].status, StageStatus::Pending, "{label}");
        // Decided before it asked: it logs `blocked` and no `waiting`.
        let events = ended.events();
        let blocked = state("approve", StageStatus::Blocked(Reason::NeedsPerson), None);
        assert!(events.contains(&blocked), "{label}: {events:?}");
        let waited = events.iter().any(|e| {
            matches!(e, EventBody::StageState { stage, status: StageStatus::Waiting, .. } if stage == "approve")
        });
        assert!(!waited, "{label}");
    }
}

#[test]
fn an_entry_that_is_neither_shape_and_a_list_for_a_gate_are_refused_when_the_script_loads() {
    // A gate takes one entry. A list for it is read as the sessions of an agent stage, which it is not.
    let text = r#"{"stages": {"approve": [{"decision": "approve"}]}}"#;
    assert!(Script::parse(text).is_err(), "{text}");
    // An entry with no key of a gate is read as a session, so one that is neither shape refuses the script too.
    for text in [
        r#"{"stages": {"approve": {}}}"#,
        r#"{"stages": {"approve": {"approve": true}}}"#,
    ] {
        assert!(Script::parse(text).is_err(), "{text}");
    }
    let script = Script::parse(
        r#"{"stages": {"a": {"decision": "reject", "note": "no"}, "b": {"defer": true}}}"#,
    )
    .unwrap();
    assert_eq!(
        script.gates["a"],
        GateEntry::Review {
            decision: "reject".to_string(),
            note: Some("no".to_string())
        }
    );
    assert_eq!(script.gates["b"], GateEntry::Defer);
}

#[test]
fn an_entry_the_rules_of_the_route_refuse_loads_and_blocks_its_stage_with_needs_person() {
    let _serial = one_at_a_time();
    for text in [
        r#"{"decision": 5}"#,
        r#"{"note": "fine"}"#,
        r#"{"decision": "approve", "note": 5}"#,
        r#"{"defer": false}"#,
        r#"{"defer": true, "decision": "approve"}"#,
        r#"{"answers": {"area": "x"}}"#,
        r#"{"decision": "approve", "answers": {}}"#,
        r#"{"decision": "approve", "foo": 1}"#,
        r#"{"decision": "approve", "reply": "x"}"#,
    ] {
        let parsed = Script::parse(&format!(r#"{{"stages": {{"approve": {text}}}}}"#))
            .unwrap_or_else(|why| panic!("{text}: {why}"));
        assert_eq!(parsed.gates["approve"], GateEntry::Refused, "{text}");
        let project = TempDir::new("gate-refused-entry");
        let clock = Rc::new(SimulatedClock::default());
        let mut full = script(None);
        full.gates = parsed.gates;
        let ended = run_with(project.path(), plain(), full, &clock, None, None);
        assert_eq!(
            ended.run.stages[1].status,
            StageStatus::Blocked(Reason::NeedsPerson),
            "{text}"
        );
    }
}

// --- A gate that waits ---------------------------------------------------------------------------------------------

#[test]
fn a_gate_that_waits_is_waiting_until_the_answer_and_starts_no_session() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-late");
    let clock = Rc::new(SimulatedClock::default());
    let mut person = Person::new(project.path(), Some(5));
    let before = clock.now_ms();
    let ended = run_with(
        project.path(),
        plain(),
        script(None),
        &clock,
        Some(&mut person),
        None,
    );
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(person.looks, 5);
    // At every look the state on disk said `waiting`, with the end of the wait an hour from the start of the gate.
    let seen = person.seen.borrow();
    assert_eq!(seen.len(), 5);
    for run in seen.iter() {
        assert_eq!(run.status, RunStatus::Waiting);
        assert_eq!(run.stages[1].status, StageStatus::Waiting);
        let ends = run.stages[1].wait_ends_at.expect("an end of the wait");
        assert!(ends + 1000 >= before + GATE_WAIT_MS && ends <= before + GATE_WAIT_MS + 60_000);
    }
    // The wait was counted on the clock that the run was given: 250 milliseconds for each look.
    assert!(clock.now_ms() >= before + 4 * 250);
    // The end of the wait stays on the stage after it passed.
    assert!(ended.run.stages[1].wait_ends_at.is_some());
    assert!(!ended.kept(1, "approve"));
    let events = ended.events();
    let waiting = events
        .iter()
        .position(|e| {
            matches!(e, EventBody::StageState { stage, status: StageStatus::Waiting, wait_ends_at: Some(_), .. } if stage == "approve")
        })
        .expect("a waiting event");
    assert_eq!(
        events[waiting + 1],
        state("approve", StageStatus::Passed, None)
    );
    let ran = events.iter().any(|e| {
        matches!(e, EventBody::StageState { stage, status: StageStatus::Running, .. } if stage == "approve")
    });
    assert!(!ran);
}

#[test]
fn a_rejection_from_a_person_halts_the_run_like_a_scripted_one() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-late-reject");
    let clock = Rc::new(SimulatedClock::default());
    let mut person = Person::new(project.path(), Some(2));
    person.approve = false;
    let ended = run_with(
        project.path(),
        plain(),
        script(None),
        &clock,
        Some(&mut person),
        None,
    );
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(
        ended.run.stages[1].status,
        StageStatus::Blocked(Reason::Rejected)
    );
    assert!(ended.run.stages[1].wait_ends_at.is_some());
    assert!(!ended.kept(1, "approve"));
}

#[test]
fn a_gate_nobody_answers_times_out_after_60_minutes_and_halts_the_run() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-timeout");
    let clock = Rc::new(SimulatedClock::default());
    let mut person = Person::new(project.path(), None);
    let before = clock.monotonic_ms();
    let ended = run_with(
        project.path(),
        plain(),
        script(None),
        &clock,
        Some(&mut person),
        None,
    );
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(ended.run.exit_code, Some(1));
    assert_eq!(
        ended.run.stages[1].status,
        StageStatus::Blocked(Reason::Timeout)
    );
    assert_eq!(
        ended.run.stages[1].detail.as_deref(),
        Some("No answer in 60 minutes.")
    );
    assert_eq!(ended.run.stages[2].status, StageStatus::Pending);
    // A look every 250 milliseconds for an hour, and then no more.
    assert!(clock.monotonic_ms() >= before + GATE_WAIT_MS);
    assert!(
        person.looks >= 14_000 && person.looks <= 14_401,
        "{}",
        person.looks
    );
    assert!(!ended.kept(1, "approve"));
}

#[test]
fn a_stop_during_the_wait_blocks_the_gate_with_stopped_even_with_an_answer_waiting() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-stop");
    let clock = Rc::new(SimulatedClock::default());
    // The answer is ready at the fourth look, and a stop request comes in at the third.
    let mut person = Person::new(project.path(), Some(4));
    let root = project.path().to_path_buf();
    let requested = Cell::new(false);
    person.on_look = Box::new(move |look| {
        if look == 3 && !requested.replace(true) {
            let store = FileRunStore::existing(&root).unwrap().unwrap();
            let id = store.list().unwrap().pop().unwrap();
            StopMarker::request(&root, &id).unwrap();
        }
    });
    let ended = run_with(
        project.path(),
        plain(),
        script(None),
        &clock,
        Some(&mut person),
        None,
    );
    assert_eq!(person.looks, 3);
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(
        ended.run.stages[1].status,
        StageStatus::Blocked(Reason::Stopped)
    );
    assert_eq!(ended.run.stages[2].status, StageStatus::Pending);
    assert!(!ended.kept(1, "approve"));
}

#[test]
fn a_stop_that_is_there_before_the_run_goes_on_blocks_the_next_stage_and_asks_nobody() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-stop-first");
    let clock = Rc::new(SimulatedClock::default());
    let mut person = Person::new(project.path(), Some(1));
    let root = project.path().to_path_buf();
    let mut prepared = prepare(plain(), Some("Ship it."), &BTreeMap::new()).unwrap();
    prepared.keep_workflow(COPY);
    let mut store = FileRunStore::open(&root).unwrap();
    let mut lock = FileRunLock::new(&root);
    let started = start(
        &prepared,
        "fake",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut SystemLauncher::new(),
    )
    .unwrap();
    let mut run = started.run;
    StopMarker::request(&root, &run.run_id).unwrap();
    let mut harness = FakeHarness::new(script(None), Rc::clone(&clock)).with_root(&root);
    let mut files = ProjectDir::new(&root);
    let mut world = Project::files_only(&mut files);
    execute_with_answers(
        &mut run,
        &prepared,
        &mut harness,
        &*clock,
        &mut store,
        &mut world,
        &mut person,
        &mut |_, _| {},
    )
    .unwrap();
    lock.release();
    // The first stage was the one that was next, so the gate was never reached and never asked.
    assert_eq!(run.stages[0].status, StageStatus::Blocked(Reason::Stopped));
    assert_eq!(person.looks, 0);
}

#[test]
fn an_owner_killed_while_a_gate_waits_leaves_a_run_that_reads_halted_with_the_gate_blocked() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-killed");
    let clock = Rc::new(SimulatedClock::default());
    let mut person = Person::new(project.path(), None);
    person.on_look = Box::new(|look| {
        if look == 2 {
            panic!("the owner is killed");
        }
    });
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        run_with(
            project.path(),
            plain(),
            script(None),
            &clock,
            Some(&mut person),
            None,
        )
    }));
    assert!(outcome.is_err());
    let mut store = FileRunStore::open(project.path()).unwrap();
    let id = store.list().unwrap().pop().unwrap();
    let left = Run::from_text(&store.read_state(&id).unwrap().unwrap()).unwrap();
    assert_eq!(left.status, RunStatus::Waiting);
    assert_eq!(left.stages[1].status, StageStatus::Waiting);
    // The next run sweeps it, as any run whose owner is gone.
    let recovery = recover(&mut store, "", clock.now_ms(), &mut SystemLauncher::new()).unwrap();
    assert_eq!(recovery.ended.len(), 1);
    let swept = &recovery.ended[0];
    // No session was recorded for the gate before the owner was gone, or after.
    let record = project
        .path()
        .join(".konductor/runs")
        .join(&swept.run_id)
        .join("stages/1-approve.jsonl");
    assert!(!record.exists());
    assert_eq!(swept.status, RunStatus::Halted);
    assert_eq!(swept.exit_code, Some(1));
    assert_eq!(
        swept.stages[1].status,
        StageStatus::Blocked(Reason::SessionFailed)
    );
}

#[test]
fn the_wait_of_a_gate_takes_nothing_from_the_hour_of_the_checks() {
    let _serial = one_at_a_time();
    struct Shared(Rc<SimulatedClock>);
    impl Clock for Shared {
        fn now_ms(&self) -> u64 {
            self.0.now_ms()
        }
        fn monotonic_ms(&self) -> u64 {
            self.0.monotonic_ms()
        }
        fn pause(&self, ms: u64) {
            self.0.pause(ms);
        }
    }
    let project = TempDir::new("gate-check-hour");
    let clock = Rc::new(SimulatedClock::default());
    // The checks of the run have 10 minutes in all, and the gate waits for 54. A runner that took the wait out of that
    // budget would leave the check of `ship` no time, and it would be blocked with `TIMEOUT`.
    let accept = vec![Check {
        id: "fine".to_string(),
        kind: CheckKind::Run(vec!["true".to_string()]),
    }];
    let mut person = Person::new(project.path(), Some(13_000));
    let ended = run_with(
        project.path(),
        workflow(gate("approve", GateKind::Review), accept),
        script(None),
        &clock,
        Some(&mut person),
        Some(Box::new(Shared(Rc::clone(&clock)))),
    );
    // The gate waited 54 minutes, and the check after it still had its 10.
    assert_eq!(
        ended.run.status,
        RunStatus::Passed,
        "{:?}",
        ended.run.stages
    );
    assert!(clock.monotonic_ms() >= 13_000 * 250 - 250);
}

#[test]
fn a_refused_answer_keeps_the_gate_waiting_and_the_first_good_one_wins() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-bad-answer");
    let clock = Rc::new(SimulatedClock::default());
    let mut person = Person::new(project.path(), Some(3));
    person.bad_first = true;
    let ended = run_with(
        project.path(),
        plain(),
        script(None),
        &clock,
        Some(&mut person),
        None,
    );
    // The first look gave a note for a stage with no note path, and the stage went on waiting until the third.
    assert_eq!(person.looks, 3);
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(ended.run.stages[1].status, StageStatus::Passed);
}

#[test]
fn a_gate_entry_for_a_stage_that_is_not_a_gate_is_not_read() {
    let _serial = one_at_a_time();
    let project = TempDir::new("gate-entry-for-agent");
    let clock = Rc::new(SimulatedClock::default());
    let mut script = script(Some(decision("approve")));
    // `write` is an agent stage: the entry for it is not read, so it has no session to replay.
    script.stages.remove("write");
    script
        .gates
        .insert("write".to_string(), decision("approve"));
    let ended = run_with(project.path(), plain(), script, &clock, None, None);
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(
        ended.run.stages[0].status,
        StageStatus::Blocked(Reason::SessionFailed)
    );
}
