// SPDX-License-Identifier: Apache-2.0
//! Gates in loops, through the real run store and project folder on the fake harness: a review in a loop is asked again on
//! each pass, a rejection repeats the body, the passes run out as a loop does, and a gate that is not rejected never repeats.

mod common;

use std::cell::Cell;
use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use common::TempDir;
use workflow_adapters::fake_harness::Entry;
use workflow_adapters::process::current_owner;
use workflow_adapters::stop::StopMarker;
use workflow_adapters::{
    FakeHarness, FileRunLock, FileRunStore, GateEntry, ProjectDir, Script, ScriptAnswers,
    SimulatedClock, SystemLauncher,
};
use workflow_core::checks::Project;
use workflow_core::events::EventBody;
use workflow_core::model::{Gate, GateKind, Intent, LoopRule, OnExhausted, Param, Stage, Workflow};
use workflow_core::ports::{
    GateAnswer, GateAnswers, GateAsk, GateOpen, GatePoll, RunLock, RunStore,
};
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{execute_with_answers, prepare, start};
use workflow_core::Reason;

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";
const CANARY: &str = "CANARY-8c41d2";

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

fn review(name: &str, note: Option<&str>) -> Stage {
    Stage {
        agent: String::new(),
        prompt: None,
        outputs: note
            .map(|path| vec![("note".to_string(), path.to_string())])
            .unwrap_or_default(),
        gate: Some(Gate {
            kind: GateKind::Review,
            instruction: "Look at it.".to_string(),
        }),
        ..agent(name)
    }
}

fn looping(mut stage: Stage, target: &str, max: u32) -> Stage {
    stage.on_fail = Some(LoopRule {
        target: target.to_string(),
        max_iterations: max,
        on_exhausted: OnExhausted::Halt,
    });
    stage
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

/// `write`, then the review `approve` that sends a rejection back to `write`.
fn write_and_approve(max: u32, note: Option<&str>) -> Workflow {
    workflow(vec![
        agent("write"),
        looping(review("approve", note), "write", max),
    ])
}

/// The workflow text that the log reads the loops and the gate names from.
fn yaml_of(workflow: &Workflow) -> String {
    let mut text = String::from("stages:\n");
    for stage in &workflow.stages {
        text.push_str(&format!("  - name: {}\n", stage.name));
        match &stage.gate {
            Some(gate) => text.push_str(&format!("    {}: Look at it.\n", gate.kind.key())),
            None => text.push_str("    agent: k-developer\n"),
        }
        if let Some(rule) = &stage.on_fail {
            text.push_str(&format!("    on_fail: {}\n", rule.target));
        }
    }
    text
}

fn decision(word: &str, note: Option<&str>) -> GateEntry {
    GateEntry::Review {
        decision: word.to_string(),
        note: note.map(str::to_string),
    }
}

/// A script where each agent stage succeeds on every pass, and the gate `approve` has `bodies` in pass order.
fn script(bodies: Vec<GateEntry>) -> Script {
    let mut script = Script::default();
    for name in ["write", "check"] {
        script.stages.insert(
            name.to_string(),
            Entry {
                duration_ms: 1,
                ..Entry::new(SUCCESS)
            },
        );
    }
    let mut bodies = bodies;
    if !bodies.is_empty() {
        script.gates.insert("approve".to_string(), bodies.remove(0));
        if !bodies.is_empty() {
            script.later_gates.insert("approve".to_string(), bodies);
        }
    }
    script
}

struct Ended {
    run: Run,
    root: PathBuf,
}

impl Ended {
    fn run_dir(&self) -> PathBuf {
        self.root.join(".konductor/runs").join(&self.run.run_id)
    }

    fn events(&self) -> Vec<EventBody> {
        FileRunStore::open(&self.root)
            .unwrap()
            .read_events(&self.run.run_id)
            .unwrap()
            .into_iter()
            .map(|e| e.body)
            .collect()
    }

    /// The records of the sessions that started, by file name.
    fn sessions(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(self.run_dir().join("stages"))
            .map(|entries| {
                entries
                    .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    fn record(&self, name: &str) -> String {
        fs::read_to_string(self.run_dir().join("stages").join(name)).unwrap_or_default()
    }
}

/// A source of answers for a gate that waits: one look at a time, with a hook that sees the number of the pass.
struct Waiter {
    looks: VecDeque<GatePoll>,
    hook: Box<dyn FnMut(u32)>,
    asked: Vec<u32>,
}

impl GateAnswers for Waiter {
    fn open(&mut self, ask: &GateAsk<'_>) -> GateOpen {
        self.asked.push(ask.iteration);
        GateOpen::Wait
    }

    fn poll(&mut self, ask: &GateAsk<'_>) -> GatePoll {
        (self.hook)(ask.iteration);
        self.looks.pop_front().unwrap_or(GatePoll::Pending)
    }
}

fn run_with(
    root: &Path,
    workflow: Workflow,
    script: Script,
    answers: &mut dyn GateAnswers,
    text: Option<&str>,
) -> Ended {
    let kept = text.map_or_else(|| yaml_of(&workflow), str::to_string);
    let mut prepared = prepare(workflow, Some("Ship it."), &BTreeMap::new()).expect("prepared");
    prepared.keep_workflow(&kept);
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
    Ended {
        run,
        root: root.to_path_buf(),
    }
}

fn run_scripted(root: &Path, workflow: Workflow, script: Script) -> Ended {
    let mut answers = ScriptAnswers::new(&script);
    run_with(root, workflow, script, &mut answers, None)
}

fn status(run: &Run, index: usize) -> StageStatus {
    run.stages[index].status
}

/// The most sessions a run of `workflow` can start: each agent stage counts the passes of the body that holds it, or 1,
/// and a gate starts none.
fn worst_sessions(workflow: &Workflow) -> usize {
    let bodies = workflow.loop_bodies();
    (0..workflow.stages.len())
        .filter(|index| workflow.stages[*index].gate.is_none())
        .map(|index| {
            bodies
                .iter()
                .find(|(entry, tail)| (*entry..=*tail).contains(&index))
                .and_then(|(_, tail)| workflow.stages[*tail].on_fail.as_ref())
                .map_or(1, |rule| rule.max_iterations as usize)
        })
        .sum()
}

// --- A rejection repeats the body ----------------------------------------------------------------------------------

#[test]
fn a_review_rejected_once_and_then_approved_runs_the_body_twice() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loops-reject-then-approve");
    let flow = write_and_approve(3, None);
    let ended = run_scripted(
        project.path(),
        flow,
        script(vec![decision("reject", None), decision("approve", None)]),
    );
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(ended.run.exit_code, Some(0));
    assert_eq!(ended.run.stages[0].iteration, 2);
    assert_eq!(ended.run.stages[1].iteration, 2);
    // The first pass of the review ended `REJECTED`, and the second passed.
    assert_eq!(ended.run.stages[1].passes.len(), 1);
    assert_eq!(
        ended.run.stages[1].passes[0].status,
        StageStatus::Blocked(Reason::Rejected)
    );
    assert_eq!(
        ended.run.stages[1].passes[0].detail.as_deref(),
        Some("Rejected by a person.")
    );
    assert_eq!(status(&ended.run, 1), StageStatus::Passed);
    // `write` ran twice and the gate started no session on either pass.
    assert_eq!(ended.sessions(), ["0-write.2.jsonl", "0-write.jsonl"]);
    // The log says `REJECTED` at the repeat.
    let repeat = ended.events().into_iter().find_map(|event| match event {
        EventBody::LoopRepeat { reason, .. } => Some(reason),
        _ => None,
    });
    assert_eq!(repeat, Some(Reason::Rejected));
}

#[test]
fn the_second_pass_is_told_rejected_and_none_of_the_text_of_the_person() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loops-repeat-lines");
    let flow = write_and_approve(3, Some("NOTE.md"));
    let ended = run_scripted(
        project.path(),
        flow,
        script(vec![
            decision("reject", Some(&format!("{CANARY} fix the tests"))),
            decision("approve", Some("fine")),
        ]),
    );
    assert_eq!(ended.run.status, RunStatus::Passed);
    let second = ended.record("0-write.2.jsonl");
    assert!(second.contains("REJECTED"), "{second}");
    // The note of the first pass is in its file for an agent to read, and in no prompt, state or event.
    assert!(!second.contains(CANARY), "{second}");
    assert!(!fs::read_to_string(ended.run_dir().join("state.json"))
        .unwrap()
        .contains(CANARY));
    assert!(!fs::read_to_string(ended.run_dir().join("events.jsonl"))
        .unwrap()
        .contains(CANARY));
    // The file of the review is written again on each pass, and holds the last note.
    assert_eq!(
        fs::read_to_string(project.path().join("NOTE.md")).unwrap(),
        "fine\n"
    );
}

#[test]
fn a_review_rejected_on_the_last_pass_ends_the_loop_as_exhausted_and_halts_the_run() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loops-exhausted");
    let flow = write_and_approve(2, Some("NOTE.md"));
    // One body that is used on every pass.
    let ended = run_scripted(
        project.path(),
        flow.clone(),
        script(vec![decision("reject", Some("redo it"))]),
    );
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(ended.run.exit_code, Some(1));
    assert_eq!(
        status(&ended.run, 1),
        StageStatus::Blocked(Reason::LoopExhausted)
    );
    let detail = ended.run.stages[1].detail.clone().unwrap_or_default();
    assert!(
        detail.contains("Last pass ended with REJECTED."),
        "{detail}"
    );
    assert_eq!(ended.run.stages[1].iteration, 2);
    assert_eq!(ended.run.stages[1].passes.len(), 1);
    // The sessions are the worst case of the loop: `write` on each of the 2 passes, and none for the gate.
    assert_eq!(ended.sessions().len(), worst_sessions(&flow));
    assert_eq!(ended.sessions(), ["0-write.2.jsonl", "0-write.jsonl"]);
}

#[test]
fn a_rejected_review_in_the_middle_of_a_body_halts_the_run() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loops-middle");
    // The review is in the body of the loop of `check` and is not its tail, so a rejection has no loop to repeat.
    let flow = workflow(vec![
        agent("write"),
        review("approve", None),
        looping(agent("check"), "write", 3),
    ]);
    let ended = run_scripted(project.path(), flow, script(vec![decision("reject", None)]));
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(
        status(&ended.run, 1),
        StageStatus::Blocked(Reason::Rejected)
    );
    assert_eq!(status(&ended.run, 2), StageStatus::Pending);
    assert_eq!(ended.run.stages[0].iteration, 1);
    assert_eq!(ended.sessions(), ["0-write.jsonl"]);
}

// --- What never repeats --------------------------------------------------------------------------------------------

#[test]
fn a_timeout_a_stop_and_an_unusable_answer_halt_the_run_with_no_repeat() {
    let _serial = one_at_a_time();
    // No answer comes in 60 minutes, so the review is blocked with `TIMEOUT` on the first pass.
    let project = TempDir::new("loops-timeout");
    let mut waiter = Waiter {
        looks: VecDeque::new(),
        hook: Box::new(|_| {}),
        asked: Vec::new(),
    };
    let ended = run_with(
        project.path(),
        write_and_approve(3, None),
        script(Vec::new()),
        &mut waiter,
        None,
    );
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(status(&ended.run, 1), StageStatus::Blocked(Reason::Timeout));
    assert_eq!(ended.run.stages[0].iteration, 1);
    assert_eq!(waiter.asked, [1]);
    assert_eq!(ended.sessions(), ["0-write.jsonl"]);

    // A stop that arrives during the wait blocks the review with `STOPPED`.
    let project = TempDir::new("loops-stop");
    let root = project.path().to_path_buf();
    let requested = Cell::new(false);
    let mut waiter = Waiter {
        looks: VecDeque::new(),
        hook: Box::new(move |_| {
            if !requested.replace(true) {
                let store = FileRunStore::existing(&root).unwrap().unwrap();
                let id = store.list().unwrap().pop().unwrap();
                StopMarker::request(&root, &id).unwrap();
            }
        }),
        asked: Vec::new(),
    };
    let ended = run_with(
        project.path(),
        write_and_approve(3, None),
        script(Vec::new()),
        &mut waiter,
        None,
    );
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(status(&ended.run, 1), StageStatus::Blocked(Reason::Stopped));
    assert_eq!(ended.run.stages[0].iteration, 1);
    assert_eq!(ended.sessions(), ["0-write.jsonl"]);

    // The first pass is rejected, and on the second the script has an entry that the rules refuse: `NEEDS_PERSON`.
    let project = TempDir::new("loops-needs-person");
    let flow = write_and_approve(3, None);
    let ended = run_scripted(
        project.path(),
        flow,
        script(vec![decision("reject", None), decision("maybe", None)]),
    );
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(
        status(&ended.run, 1),
        StageStatus::Blocked(Reason::NeedsPerson)
    );
    assert_eq!(ended.run.stages[1].iteration, 2);
    assert_eq!(ended.sessions(), ["0-write.2.jsonl", "0-write.jsonl"]);
}

#[test]
fn a_gate_that_waits_each_pass_is_asked_on_each_and_is_waiting_on_each() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loops-wait-each-pass");
    let mut waiter = Waiter {
        looks: VecDeque::from(vec![
            GatePoll::Answer(GateAnswer::Review {
                approve: false,
                note: None,
            }),
            GatePoll::Answer(GateAnswer::Review {
                approve: true,
                note: None,
            }),
        ]),
        hook: Box::new(|_| {}),
        asked: Vec::new(),
    };
    let ended = run_with(
        project.path(),
        write_and_approve(3, None),
        script(Vec::new()),
        &mut waiter,
        None,
    );
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(waiter.asked, [1, 2]);
    // Each pass logs its own `waiting` event, and the wait of the first does not carry over to the second.
    let waiting = ended
        .events()
        .into_iter()
        .filter(|event| {
            matches!(
                event,
                EventBody::StageState { stage, status: StageStatus::Waiting, .. } if stage == "approve"
            )
        })
        .count();
    assert_eq!(waiting, 2);
}

// --- The session count ---------------------------------------------------------------------------------------------

#[test]
fn a_gate_in_a_body_starts_no_session_so_a_run_that_does_not_repeat_starts_two() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loops-worst-case");
    let flow = workflow(vec![
        agent("write"),
        review("approve", None),
        looping(agent("check"), "write", 3),
    ]);
    let worst = worst_sessions(&flow);
    // `write` and `check` each run up to 3 times, and the review never starts a session.
    assert_eq!(worst, 6);
    let ended = run_scripted(
        project.path(),
        flow,
        script(vec![decision("approve", None)]),
    );
    assert_eq!(ended.run.status, RunStatus::Passed);
    // Nothing repeats here, so the two sessions are well within the bound. The next test reaches it.
    assert_eq!(ended.sessions().len(), 2);
}

/// Answers from a script, and the pass of each time a gate was asked.
struct Recording {
    inner: ScriptAnswers,
    asked: Vec<(String, u32)>,
}

impl GateAnswers for Recording {
    fn open(&mut self, ask: &GateAsk<'_>) -> GateOpen {
        self.asked.push((ask.stage.to_string(), ask.iteration));
        self.inner.open(ask)
    }

    fn poll(&mut self, ask: &GateAsk<'_>) -> GatePoll {
        self.inner.poll(ask)
    }
}

#[test]
fn an_approved_review_in_the_middle_of_a_body_is_asked_again_on_each_pass_of_a_failing_tail() {
    let _serial = one_at_a_time();
    let failure = "KONDUCTOR_RESULT {\"status\": \"failure\", \"outputs\": []}";
    let entry = |reply: &str| Entry {
        duration_ms: 1,
        ..Entry::new(reply)
    };
    let flow = workflow(vec![
        agent("write"),
        review("approve", None),
        looping(agent("check"), "write", 3),
    ]);
    let worst = worst_sessions(&flow);
    assert_eq!(worst, 6);
    // `check` fails twice and then passes: three passes of the body, and the review asked on each.
    let project = TempDir::new("loops-middle-passes");
    let mut passes = script(vec![decision("approve", None)]);
    passes.stages.insert("check".to_string(), entry(failure));
    passes
        .later
        .insert("check".to_string(), vec![entry(failure), entry(SUCCESS)]);
    let mut answers = Recording {
        inner: ScriptAnswers::new(&passes),
        asked: Vec::new(),
    };
    let ended = run_with(project.path(), flow.clone(), passes, &mut answers, None);
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(
        answers.asked,
        [
            ("approve".to_string(), 1),
            ("approve".to_string(), 2),
            ("approve".to_string(), 3)
        ]
    );
    assert_eq!(ended.run.stages[1].iteration, 3);
    assert_eq!(ended.run.stages[1].passes.len(), 2);
    assert!(ended.run.stages[1]
        .passes
        .iter()
        .all(|pass| pass.status == StageStatus::Passed));
    assert_eq!(ended.sessions().len(), worst);
    // `check` fails on every pass: the loop is exhausted, and the sessions are exactly the worst case.
    let project = TempDir::new("loops-middle-exhausted");
    let mut always = script(vec![decision("approve", None)]);
    always.stages.insert("check".to_string(), entry(failure));
    let mut answers = Recording {
        inner: ScriptAnswers::new(&always),
        asked: Vec::new(),
    };
    let ended = run_with(project.path(), flow, always, &mut answers, None);
    assert_eq!(ended.run.status, RunStatus::Halted);
    assert_eq!(
        status(&ended.run, 2),
        StageStatus::Blocked(Reason::LoopExhausted)
    );
    assert_eq!(answers.asked.len(), 3);
    assert_eq!(ended.sessions().len(), worst);
}

// --- The example of the spec ---------------------------------------------------------------------------------------

/// The example of "Gate keys" in the spec: a question, a stage that writes, and a review that sends a rejection back.
#[cfg(feature = "preview-slice-5")]
const EXAMPLE: &str = "format: konductor/1
version: 0.1.0
name: t
intent:
  outcome: Write a feature and get a person to approve it.
stages:
  - name: scope
    human_input: Which part of the code should the feature touch?
    outputs: { area: SCOPE.md }
  - name: write
    agent: k-developer
    prompt: Read SCOPE.md and write the feature. On pass 2 or later, read REVIEW-NOTES.md and fix what it says.
    outputs: { code: src/feature.py }
  - name: approve
    human_review: Read src/feature.py. Approve it, or reject it and say what to fix.
    outputs: { note: REVIEW-NOTES.md }
    on_fail: write
    max_iterations: 3
";

#[cfg(feature = "preview-slice-5")]
#[test]
fn the_example_file_runs_two_passes_of_write_and_approve() {
    let _serial = one_at_a_time();
    let project = TempDir::new("loops-example");
    fs::create_dir(project.path().join("src")).unwrap();
    let checked = workflow_core::check_text("t", EXAMPLE, &NoFiles);
    assert!(checked.is_valid(), "{:?}", checked.diagnostics);
    let flow = checked.workflow.expect("a workflow");
    let mut script = Script::default();
    let writes = |text: &str| Entry {
        duration_ms: 1,
        writes: vec![workflow_adapters::FileWrite {
            path: "src/feature.py".to_string(),
            content: text.to_string(),
            mtime_secs: None,
        }],
        ..Entry::new(
            "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"src/feature.py\"]}",
        )
    };
    script.stages.insert("write".to_string(), writes("v1\n"));
    script
        .later
        .insert("write".to_string(), vec![writes("v2\n")]);
    script.gates.insert(
        "scope".to_string(),
        GateEntry::Input {
            answers: [("area".to_string(), "the loader".to_string())].into(),
        },
    );
    script.gates.insert(
        "approve".to_string(),
        decision("reject", Some("add a test")),
    );
    script.later_gates.insert(
        "approve".to_string(),
        vec![decision("approve", Some("good"))],
    );
    let mut answers = ScriptAnswers::new(&script);
    let ended = run_with(project.path(), flow, script, &mut answers, Some(EXAMPLE));
    assert_eq!(ended.run.status, RunStatus::Passed);
    assert_eq!(ended.run.stages[1].iteration, 2);
    assert_eq!(ended.run.stages[2].iteration, 2);
    assert_eq!(ended.sessions(), ["1-write.2.jsonl", "1-write.jsonl"]);
    let read = |path: &str| fs::read_to_string(project.path().join(path)).unwrap();
    assert_eq!(read("SCOPE.md"), "the loader\n");
    assert_eq!(read("src/feature.py"), "v2\n");
    assert_eq!(read("REVIEW-NOTES.md"), "good\n");
}

/// A source with no files, for a workflow text that names none.
#[cfg(feature = "preview-slice-5")]
struct NoFiles;

#[cfg(feature = "preview-slice-5")]
impl workflow_core::WorkflowSource for NoFiles {
    fn workflow_bytes(&self, _: &str) -> Option<Vec<u8>> {
        None
    }
    fn prompt_file_bytes(&self, _: &str) -> Option<Vec<u8>> {
        None
    }
}

// --- The script ---------------------------------------------------------------------------------------------------

#[test]
fn a_list_of_gate_entries_is_the_bodies_of_the_passes_and_the_last_repeats() {
    let script = Script::parse(
        r#"{"stages": {"approve": [{"decision": "reject"}, {"decision": "reject", "note": "n"}, {"decision": "approve"}]}}"#,
    )
    .unwrap();
    assert_eq!(script.gates["approve"], decision("reject", None));
    assert_eq!(
        script.later_gates["approve"],
        vec![decision("reject", Some("n")), decision("approve", None)]
    );
    // A list of one has nothing after it, and a list with an entry the rules refuse keeps it as a refused body.
    let one = Script::parse(r#"{"stages": {"approve": [{"decision": "approve"}]}}"#).unwrap();
    assert!(one.later_gates.is_empty());
    let refused =
        Script::parse(r#"{"stages": {"approve": [{"decision": 5}, {"defer": true}]}}"#).unwrap();
    assert_eq!(refused.gates["approve"], GateEntry::Refused);
    assert_eq!(refused.later_gates["approve"], vec![GateEntry::Defer]);
    // The body for a pass is the one in the list, and the last again after it.
    let answers = ScriptAnswers::new(&script);
    let flow = write_and_approve(5, None);
    let gate = flow.stages[1].gate.clone().unwrap();
    let mut answers = answers;
    let open = |answers: &mut ScriptAnswers, iteration: u32| {
        answers.open(&GateAsk {
            stage: "approve",
            gate: &gate,
            outcome: None,
            outputs: &[],
            iteration,
        })
    };
    let reject = GateOpen::Answered(GateAnswer::Review {
        approve: false,
        note: None,
    });
    let approve = GateOpen::Answered(GateAnswer::Review {
        approve: true,
        note: None,
    });
    assert_eq!(open(&mut answers, 1), reject);
    // The second body has a note, which a stage with no note path refuses in the runner, so the port still hands it over.
    assert!(matches!(
        open(&mut answers, 2),
        GateOpen::Answered(GateAnswer::Review {
            approve: false,
            note: Some(_)
        })
    ));
    assert_eq!(open(&mut answers, 3), approve);
    assert_eq!(open(&mut answers, 9), approve);
}

#[test]
fn a_list_that_mixes_the_entries_of_a_gate_with_a_session_or_an_empty_list_is_refused() {
    for text in [
        r#"{"stages": {"approve": [{"decision": "approve"}, {"reply": "x"}]}}"#,
        r#"{"stages": {"approve": [{"reply": "x"}, {"decision": "approve"}]}}"#,
        r#"{"stages": {"approve": []}}"#,
    ] {
        assert!(Script::parse(text).is_err(), "{text}");
    }
}
