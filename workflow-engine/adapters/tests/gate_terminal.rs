// SPDX-License-Identifier: Apache-2.0
//! The answers of a gate at the terminal, with a terminal that a test drives: the questions in order, the refusal of a
//! typed answer that cannot be used, and what is written back to the screen. The runner tests put the same source of
//! answers under a real run, the real run store and the real project folder.

mod common;

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::path::Path;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use common::TempDir;
use workflow_adapters::fake_harness::Entry;
use workflow_adapters::process::current_owner;
use workflow_adapters::{
    FakeHarness, FileRunLock, FileRunStore, GateEntry, ProjectDir, Script, ScriptAnswers,
    SimulatedClock, SystemLauncher, TerminalAnswers,
};
use workflow_core::checks::Project;
use workflow_core::limits::GATE_WAIT_MS;
use workflow_core::model::{Gate, GateKind, Intent, Param, Stage, Workflow};
use workflow_core::ports::{
    Clock, GateAnswer, GateAnswers, GateAsk, GateOpen, GatePoll, Reply, RunLock, Terminal,
};
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{execute_with_answers, prepare, start};
use workflow_core::Reason;

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";

fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A terminal that a test drives: the replies it gives in order (a look with none left times out), and everything that
/// was written to it.
struct Typed {
    available: bool,
    replies: VecDeque<Reply>,
    said: Vec<String>,
    shown: Vec<(String, String)>,
    discards: usize,
    /// The number of questions after which the terminal cannot be asked.
    lost_after_shows: Option<usize>,
    /// How many reads were made.
    reads: usize,
    /// Set after the replies are used up, so a test can end the wait with a signal.
    raise_when_empty: Option<Arc<AtomicBool>>,
}

impl Typed {
    fn new(replies: Vec<Reply>) -> Typed {
        Typed {
            available: true,
            replies: replies.into(),
            said: Vec::new(),
            shown: Vec::new(),
            discards: 0,
            lost_after_shows: None,
            reads: 0,
            raise_when_empty: None,
        }
    }

    fn lines(lines: &[&str]) -> Typed {
        Typed::new(lines.iter().map(|l| Reply::Line(l.to_string())).collect())
    }

    /// Everything that was written to the screen, as one text.
    fn screen(&self) -> String {
        let mut text = self.said.join("\n");
        for (summary, question) in &self.shown {
            text.push_str(&format!("\n{summary}\n{question}"));
        }
        text
    }
}

impl Terminal for Typed {
    fn is_available(&self) -> bool {
        self.available
            && self
                .lost_after_shows
                .is_none_or(|shows| self.shown.len() < shows)
    }
    fn show(&mut self, summary: &str, question: &str) {
        self.shown.push((summary.to_string(), question.to_string()));
    }
    fn discard_pending_input(&mut self) {}
    fn drop_input_within(&mut self, _: Duration) -> bool {
        self.discards += 1;
        false
    }
    fn read_answer(&mut self) -> Option<String> {
        None
    }
    fn read_answer_within(&mut self, _: Duration, _: &AtomicBool) -> Reply {
        self.reads += 1;
        match self.replies.pop_front() {
            Some(reply) => reply,
            None => {
                if let Some(flag) = &self.raise_when_empty {
                    flag.store(true, Ordering::SeqCst);
                    return Reply::Cancelled;
                }
                Reply::TimedOut
            }
        }
    }
    fn say(&mut self, line: &str) {
        self.said.push(line.to_string());
    }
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

/// Runs `workflow` under `answers`, and returns the run and the clock it ran on.
fn run_with(
    root: &Path,
    workflow: Workflow,
    answers: &mut dyn GateAnswers,
) -> (Run, Rc<SimulatedClock>) {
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
    (run, clock)
}

fn flag() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
}

fn review_gate() -> Gate {
    Gate {
        kind: GateKind::Review,
        instruction: "Look at it.".to_string(),
    }
}

fn input_gate() -> Gate {
    Gate {
        kind: GateKind::Input,
        instruction: "Tell me.".to_string(),
    }
}

fn ask<'a>(
    gate: &'a Gate,
    outputs: &'a [(String, String)],
    outcome: Option<&'a str>,
) -> GateAsk<'a> {
    GateAsk {
        stage: "ask",
        gate,
        outcome,
        outputs,
        iteration: 1,
    }
}

fn pair(name: &str, path: &str) -> (String, String) {
    (name.to_string(), path.to_string())
}

fn review_answer(approve: bool, note: Option<&str>) -> GatePoll {
    GatePoll::Answer(GateAnswer::Review {
        approve,
        note: note.map(str::to_string),
    })
}

/// Looks until the source gives more than `Pending`: each line that was typed takes one look.
fn settle(answers: &mut TerminalAnswers<'_>, ask: &GateAsk<'_>) -> GatePoll {
    for _ in 0..100 {
        let polled = answers.poll(ask);
        if polled != GatePoll::Pending {
            return polled;
        }
    }
    panic!("the source never settled");
}

/// No byte of the screen may be a control character other than the line end.
fn assert_clean(screen: &str) {
    assert!(
        screen.chars().all(|c| c == '\n' || !c.is_control()),
        "{screen:?}"
    );
}

// --- The questions -------------------------------------------------------------------------------------------------

#[test]
fn a_review_asks_the_decision_and_then_the_note_and_gives_both() {
    let gate = review_gate();
    let outputs = [pair("note", "NOTE.md")];
    let mut terminal = Typed::lines(&["Approve", "Looks fine."]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &outputs, None);
    assert!(matches!(answers.open(&ask), GateOpen::Wait));
    assert_eq!(
        settle(&mut answers, &ask),
        review_answer(true, Some("Looks fine."))
    );
    assert_eq!(terminal.shown.len(), 2);
    assert!(terminal.shown[1].0.contains("NOTE.md"));
    // The input that was typed before each question, and in the half second after it, is dropped, in three looks.
    assert_eq!(terminal.discards, 6);
}

#[test]
fn a_review_without_a_note_file_asks_only_the_decision_and_a_reject_is_taken() {
    let gate = review_gate();
    let mut terminal = Typed::lines(&["  reject  "]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &[], None);
    assert!(matches!(answers.open(&ask), GateOpen::Wait));
    assert_eq!(settle(&mut answers, &ask), review_answer(false, None));
    assert_eq!(terminal.shown.len(), 1);
}

#[test]
fn an_empty_note_is_no_note_and_an_input_asks_each_output_in_file_order() {
    let gate = review_gate();
    let outputs = [pair("note", "NOTE.md")];
    let mut terminal = Typed::lines(&["approve", ""]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask1 = ask(&gate, &outputs, None);
    answers.open(&ask1);
    assert_eq!(settle(&mut answers, &ask1), review_answer(true, None));

    let gate = input_gate();
    let outputs = [pair("zeta", "Z.md"), pair("alpha", "A.md")];
    let mut terminal = Typed::lines(&["first", ""]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask2 = ask(&gate, &outputs, None);
    answers.open(&ask2);
    let GatePoll::Answer(GateAnswer::Input { answers: given }) = settle(&mut answers, &ask2) else {
        panic!("an input answer");
    };
    assert_eq!(given.get("zeta").map(String::as_str), Some("first"));
    assert_eq!(given.get("alpha").map(String::as_str), Some(""));
    assert!(terminal.shown[0].0.starts_with("zeta"));
    assert!(terminal.shown[1].0.starts_with("alpha"));
}

// --- Typed text is untrusted ---------------------------------------------------------------------------------------

#[test]
fn an_answer_with_a_control_character_is_refused_and_never_echoed_and_the_question_is_asked_again()
{
    let gate = input_gate();
    let outputs = [pair("area", "SCOPE.md")];
    let mut terminal = Typed::lines(&["bad\u{1b}[31m", "x\u{7}y", "\u{202e}rtl", "fine"]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &outputs, None);
    answers.open(&ask);
    let GatePoll::Answer(GateAnswer::Input { answers: given }) = settle(&mut answers, &ask) else {
        panic!("an input answer");
    };
    assert_eq!(given.get("area").map(String::as_str), Some("fine"));
    assert_eq!(terminal.shown.len(), 4);
    let screen = terminal.screen();
    assert_clean(&screen);
    for typed in ["bad", "rtl", "x"] {
        assert!(!screen.contains(typed), "{screen}");
    }
}

#[test]
fn an_answer_over_the_limit_and_a_line_the_terminal_cut_are_refused_and_asked_again() {
    let gate = input_gate();
    let outputs = [pair("area", "SCOPE.md")];
    let long = "a".repeat(2049);
    let mut terminal = Typed::new(vec![
        Reply::Line(long),
        Reply::TooLong,
        Reply::Line("a".repeat(2048)),
    ]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &outputs, None);
    answers.open(&ask);
    let GatePoll::Answer(GateAnswer::Input { answers: given }) = settle(&mut answers, &ask) else {
        panic!("an input answer");
    };
    assert_eq!(given.get("area").map(|a| a.len()), Some(2048));
    assert_eq!(terminal.shown.len(), 3);
    assert!(!terminal.screen().contains("aaaa"));
}

#[test]
fn a_decision_that_is_neither_word_is_refused_and_asked_again() {
    let gate = review_gate();
    let mut terminal = Typed::lines(&["maybe", "yes", "approve"]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &[], None);
    answers.open(&ask);
    assert_eq!(settle(&mut answers, &ask), review_answer(true, None));
    assert_eq!(terminal.shown.len(), 3);
    assert!(!terminal.screen().contains("maybe"));
}

#[test]
fn the_outcome_and_the_instruction_are_written_without_control_characters() {
    let gate = Gate {
        kind: GateKind::Review,
        instruction: "Look\u{1b}[2J at it.".to_string(),
    };
    let mut terminal = Typed::lines(&["approve"]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &[], Some("Done\u{1b}[31m red"));
    answers.open(&ask);
    settle(&mut answers, &ask);
    let screen = terminal.screen();
    assert_clean(&screen);
    assert!(screen.contains("Done[31m red"), "{screen}");
    assert!(screen.contains("Look[2J at it."), "{screen}");
}

// --- The waits and the ends ----------------------------------------------------------------------------------------

#[test]
fn a_look_with_no_line_is_pending_and_shows_the_question_once() {
    let gate = review_gate();
    let mut terminal = Typed::new(vec![
        Reply::TimedOut,
        Reply::TimedOut,
        Reply::Line("approve".into()),
    ]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &[], None);
    answers.open(&ask);
    assert_eq!(settle(&mut answers, &ask), review_answer(true, None));
    assert_eq!(terminal.shown.len(), 1);
    assert_eq!(terminal.discards, 3);
    assert_eq!(terminal.reads, 3);
}

#[test]
fn a_signal_is_interrupted_and_the_end_of_input_is_closed() {
    let gate = review_gate();
    let mut terminal = Typed::new(vec![Reply::Cancelled]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &[], None);
    answers.open(&ask);
    assert_eq!(settle(&mut answers, &ask), GatePoll::Interrupted);

    let mut terminal = Typed::new(vec![Reply::End]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    answers.open(&ask);
    assert_eq!(settle(&mut answers, &ask), GatePoll::Closed);
}

#[test]
fn a_later_question_that_opens_where_nobody_can_be_asked_is_the_end_of_input() {
    let gate = review_gate();
    let outputs = [pair("note", "NOTE.md")];
    let mut terminal = Typed::lines(&["approve", "a note"]);
    terminal.lost_after_shows = Some(1);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &outputs, None);
    answers.open(&ask);
    assert_eq!(settle(&mut answers, &ask), GatePoll::Closed);
    assert_eq!(terminal.shown.len(), 1);
}

#[test]
fn no_terminal_waits_and_then_is_the_end_of_input() {
    let gate = review_gate();
    let mut terminal = Typed::new(Vec::new());
    terminal.available = false;
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &[], None);
    assert!(matches!(answers.open(&ask), GateOpen::Wait));
    assert_eq!(answers.poll(&ask), GatePoll::Closed);
    assert!(terminal.shown.is_empty());
}

#[test]
fn a_look_takes_the_rest_of_the_250_ms_the_read_did_not() {
    let mut terminal = Typed::new(Vec::new());
    let answers = TerminalAnswers::new(&mut terminal, None, flag());
    assert_eq!(answers.pause_ms(), 200);
}

#[test]
fn lines_that_keep_coming_return_to_the_runner_after_each_one() {
    let gate = review_gate();
    let lines = vec![Reply::Line(String::new()); 5];
    let mut terminal = Typed::new(lines);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let ask = ask(&gate, &[], None);
    answers.open(&ask);
    // Each poll makes one slice of work, a drop of input or one read, and so reads at most one line.
    let mut polls = 0;
    while polls < 200 {
        assert_eq!(answers.poll(&ask), GatePoll::Pending);
        polls += 1;
        // Five refused lines, and the dropped input before each, are 5 x (3 + 1) polls.
        if polls == 20 {
            break;
        }
    }
    drop(answers);
    assert_eq!(terminal.reads, 5);
}

// --- The script of the fake harness --------------------------------------------------------------------------------

fn script_with(entry: GateEntry) -> ScriptAnswers {
    let mut script = Script::default();
    script.gates.insert("ask".to_string(), entry);
    ScriptAnswers::new(&script)
}

#[test]
fn a_script_entry_answers_without_the_terminal_and_a_deferral_goes_to_it() {
    let gate = review_gate();
    let ask = ask(&gate, &[], None);
    let mut terminal = Typed::lines(&["reject"]);
    let entry = GateEntry::Review {
        decision: "approve".to_string(),
        note: None,
    };
    let mut answers = TerminalAnswers::new(&mut terminal, Some(script_with(entry)), flag());
    assert!(matches!(
        answers.open(&ask),
        GateOpen::Answered(GateAnswer::Review { approve: true, .. })
    ));
    assert!(terminal.shown.is_empty());

    let mut terminal = Typed::lines(&["reject"]);
    let mut answers =
        TerminalAnswers::new(&mut terminal, Some(script_with(GateEntry::Defer)), flag());
    assert!(matches!(answers.open(&ask), GateOpen::Wait));
    assert_eq!(settle(&mut answers, &ask), review_answer(false, None));
}

#[test]
fn a_script_with_no_entry_for_the_gate_leaves_it_to_nobody() {
    let gate = review_gate();
    let mut terminal = Typed::lines(&["approve"]);
    let mut answers = TerminalAnswers::new(
        &mut terminal,
        Some(ScriptAnswers::new(&Script::default())),
        flag(),
    );
    assert!(matches!(
        answers.open(&ask(&gate, &[], None)),
        GateOpen::Unusable
    ));
}

// --- Under a run ---------------------------------------------------------------------------------------------------

fn two_answers() -> Workflow {
    workflow(vec![
        gate(
            "ask",
            GateKind::Input,
            &[("area", "SCOPE.md"), ("goal", "GOAL.md")],
        ),
        agent("ship"),
    ])
}

#[test]
fn a_run_writes_what_was_typed_into_the_declared_files() {
    let _serial = one_at_a_time();
    let project = TempDir::new("term-run");
    let mut terminal = Typed::lines(&["the cli", "ship it"]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let (run, _) = run_with(project.path(), two_answers(), &mut answers);
    assert_eq!(run.status, RunStatus::Passed);
    let read = |name: &str| fs::read_to_string(project.path().join(name)).ok();
    assert_eq!(read("SCOPE.md").as_deref(), Some("the cli\n"));
    assert_eq!(read("GOAL.md").as_deref(), Some("ship it\n"));
}

#[test]
fn the_end_of_input_after_the_first_of_two_answers_writes_no_file_and_needs_a_person() {
    let _serial = one_at_a_time();
    let project = TempDir::new("term-eof");
    let mut terminal = Typed::new(vec![Reply::Line("the cli".into()), Reply::End]);
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let (run, _) = run_with(project.path(), two_answers(), &mut answers);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(
        run.stages[0].status,
        StageStatus::Blocked(Reason::NeedsPerson)
    );
    assert!(!project.path().join("SCOPE.md").exists());
    assert!(!project.path().join("GOAL.md").exists());
}

#[test]
fn a_deferred_gate_with_no_terminal_logs_waiting_and_then_needs_a_person() {
    let _serial = one_at_a_time();
    let project = TempDir::new("term-none");
    let mut terminal = Typed::new(Vec::new());
    terminal.available = false;
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let (run, _) = run_with(project.path(), two_answers(), &mut answers);
    assert_eq!(
        run.stages[0].status,
        StageStatus::Blocked(Reason::NeedsPerson)
    );
    assert!(run.stages[0].wait_ends_at.is_some());
}

#[test]
fn a_prompt_nobody_answers_times_out_after_60_minutes_on_the_clock_of_the_run() {
    let _serial = one_at_a_time();
    let project = TempDir::new("term-timeout");
    let mut terminal = Typed::new(Vec::new());
    let mut answers = TerminalAnswers::new(&mut terminal, None, flag());
    let (run, clock) = run_with(project.path(), two_answers(), &mut answers);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(run.stages[0].status, StageStatus::Blocked(Reason::Timeout));
    assert!(clock.monotonic_ms() >= GATE_WAIT_MS);
    // The question was shown once for the whole hour.
    assert_eq!(terminal.shown.len(), 1);
}

#[test]
fn a_signal_at_the_prompt_ends_the_wait_as_a_failed_session() {
    let _serial = one_at_a_time();
    let project = TempDir::new("term-signal");
    let interrupt = flag();
    let mut terminal = Typed::new(Vec::new());
    terminal.raise_when_empty = Some(Arc::clone(&interrupt));
    let mut answers = TerminalAnswers::new(&mut terminal, None, interrupt);
    let (run, _) = run_with(project.path(), two_answers(), &mut answers);
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(
        run.stages[0].status,
        StageStatus::Blocked(Reason::SessionFailed)
    );
    assert_eq!(run.stages[1].status, StageStatus::Pending);
}
