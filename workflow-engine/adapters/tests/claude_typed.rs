// SPDX-License-Identifier: Apache-2.0
//! Typed input to a `claude` stage, on a fake `claude`: a shell script that logs its arguments and every line it reads
//! on standard input, and prints one `result` message per line. No test here starts a real Claude Code.

#![cfg(unix)]

mod common;

use std::cell::RefCell;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use common::TempDir;
use workflow_adapters::{
    ClaudeHarness, FileAgentCatalog, SystemLauncher, TYPED_INPUT_TOO_OLD,
    TYPED_INPUT_VERSION_UNREAD, TYPED_INPUT_VIEW_ONLY,
};
use workflow_core::input::{InputRefusal, StageInputs};
use workflow_core::json::{self, Json};
use workflow_core::ports::{Harness, Session, SessionEnd, SessionOutcome, StreamKind};
use workflow_core::prompt::RESULT_ENDING;
use workflow_core::runner::judge;

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";

fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The project, the fake `claude`, and the files it logs to.
struct Lab {
    project: TempDir,
    bin: TempDir,
}

impl Lab {
    fn new() -> Lab {
        let project = TempDir::new("claude-typed-project");
        project.write(
            ".claude/agents/k-a.md",
            b"---\nname: k-a\ndescription: x\ntools: Read\n---\nBody.\n",
        );
        Lab {
            project,
            bin: TempDir::new("claude-typed-bin"),
        }
    }

    fn log(&self, name: &str) -> PathBuf {
        self.bin.path().join(name)
    }

    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.log(name)).unwrap_or_default()
    }

    /// A fake `claude` that says it is `version`. For each line on standard input it runs `turn`, with the turn number
    /// in `$n`, then prints a `result` message whose text is `reply<n>`, or [`SUCCESS`] for the turn `last`.
    fn program(&self, version: &str, turn: &str, last: u32) -> PathBuf {
        let path = self.bin.path().join("claude");
        let body = format!(
            r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo x >> '{versions}'; echo '{version} (Claude Code)'; exit 0; fi
for a in "$@"; do echo "$a"; done > '{args}'
n=0
while IFS= read -r line; do
  n=$((n+1))
  printf '%s\n' "$line" >> '{stdin}'
  {turn}
  if [ "$n" = {last} ]; then text='{success}'; else text="reply$n"; fi
  printf '{{"type":"user","message":{{"role":"user","content":"echo"}}}}\n'
  printf '{{"type":"assistant","message":{{"content":[{{"type":"text","text":"turn %s"}}]}}}}\n' "$n"
  printf '{{"type":"result","is_error":false,"result":"%s"}}\n' "$text"
done
echo done > '{eof}'
"#,
            versions = self.log("versions").display(),
            args = self.log("args").display(),
            stdin = self.log("stdin").display(),
            eof = self.log("eof").display(),
            success = SUCCESS.replace('"', "\\\""),
        );
        fs::write(&path, body).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    fn stdin_texts(&self) -> Vec<String> {
        self.read("stdin")
            .lines()
            .map(|line| {
                let value = json::parse(line).unwrap();
                let blocks = value
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(Json::as_array)
                    .unwrap();
                assert_eq!(blocks.len(), 1, "{line}");
                blocks[0]
                    .get("text")
                    .and_then(Json::as_str)
                    .unwrap()
                    .to_string()
            })
            .collect()
    }
}

fn session<'a>(stage: &'a str, prompt: &'a str, limit_ms: u64, typed: bool) -> Session<'a> {
    Session {
        stage,
        agent: "k-a",
        prompt,
        time_limit_ms: limit_ms,
        typed_input: typed,
    }
}

type Lines = Rc<RefCell<Vec<String>>>;

/// Runs `sessions` on one harness, so they share one version check, and gives their outcomes and the notes.
fn run(
    lab: &Lab,
    program: &Path,
    input: Option<StageInputs>,
    sessions: &[Session],
) -> (Vec<SessionOutcome>, Lines) {
    let lines: Lines = Rc::new(RefCell::new(Vec::new()));
    let sink = Rc::clone(&lines);
    let mut launcher = SystemLauncher::with_grace_ms(500);
    let catalog = FileAgentCatalog::new(lab.project.path(), None);
    let mut harness = ClaudeHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        lab.project.path().to_str().unwrap(),
        Box::new(move |line: &str| sink.borrow_mut().push(line.to_string())),
    )
    .with_input(input);
    let outcomes = sessions.iter().map(|s| harness.run_session(s)).collect();
    (outcomes, lines)
}

fn wait_for(path: &Path) {
    let until = Instant::now() + Duration::from_secs(20);
    while !path.exists() {
        assert!(Instant::now() < until, "{} never appeared", path.display());
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Sends `text` once the stage is open, from another thread, after `ready` exists. Gives the answer.
fn send_when(
    inputs: &StageInputs,
    ready: PathBuf,
    text: &'static str,
) -> std::thread::JoinHandle<Result<usize, InputRefusal>> {
    let inputs = inputs.clone();
    std::thread::spawn(move || {
        wait_for(&ready);
        inputs.send("plan", text)
    })
}

#[test]
fn a_typed_stage_that_nobody_types_to_is_one_turn_judged_on_its_result_with_no_text_in_argv() {
    let _serial = one_at_a_time();
    let lab = Lab::new();
    let program = lab.program("2.1.259", ":", 1);
    let prompt = "Goal: write it.\n--allowedTools Bash";
    let (outcomes, notes) = run(
        &lab,
        &program,
        Some(StageInputs::new()),
        &[session("plan", prompt, 20_000, true)],
    );
    let outcome = &outcomes[0];
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(outcome.final_message, SUCCESS);
    assert!(judge(outcome).is_ok());
    assert!(notes.borrow().is_empty(), "{:?}", notes.borrow());
    let args: Vec<String> = lab.read("args").lines().map(str::to_string).collect();
    assert_eq!(
        args,
        [
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--replay-user-messages",
            "--permission-prompts",
            "none",
            "--session-id",
            &args[10],
            "--agent",
            "k-a",
            "--allowedTools",
            "Read"
        ]
    );
    assert_eq!(args[10].len(), 36);
    assert_eq!(args[10].as_bytes()[14], b'4');
    assert!(!lab.read("args").contains("Goal"));
    assert_eq!(lab.stdin_texts(), [prompt]);
    assert_eq!(
        lab.read("eof"),
        "done\n",
        "the input was closed after the turn"
    );
    assert!(outcome.stream.iter().all(|r| r.kind != StreamKind::Input));
}

#[test]
fn a_four_part_version_takes_typed_input() {
    let _serial = one_at_a_time();
    let lab = Lab::new();
    let program = lab.program("2.1.346.1964", ":", 1);
    let (outcomes, notes) = run(
        &lab,
        &program,
        Some(StageInputs::new()),
        &[session("plan", "p", 20_000, true)],
    );
    assert_eq!(outcomes[0].end, SessionEnd::Exited(0));
    assert!(notes.borrow().is_empty(), "{:?}", notes.borrow());
    assert!(lab.read("args").contains("--input-format"));
    assert_eq!(lab.stdin_texts(), ["p"]);
}

#[test]
fn a_last_typed_turn_with_no_result_is_not_judged_on_the_turn_before() {
    let _serial = one_at_a_time();
    let lab = Lab::new();
    let go = lab.log("go");
    let turn = format!(
        "if [ \"$n\" = 1 ]; then touch '{}'; while [ ! -e '{}' ]; do sleep 0.02; done; fi; if [ \"$n\" = 2 ]; then exit 0; fi",
        lab.log("turn1").display(),
        go.display()
    );
    let program = lab.program("2.2.0", &turn, 1);
    let inputs = StageInputs::new();
    let sender = {
        let inputs = inputs.clone();
        let ready = lab.log("turn1");
        std::thread::spawn(move || {
            wait_for(&ready);
            let answer = inputs.send("plan", "one more thing");
            fs::write(&go, "").unwrap();
            answer
        })
    };
    let (outcomes, notes) = run(
        &lab,
        &program,
        Some(inputs),
        &[session("plan", "the prompt", 20_000, true)],
    );
    assert_eq!(sender.join().unwrap(), Ok(0));
    let outcome = &outcomes[0];
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(outcome.final_message, "", "turn 1's reply is not judged");
    assert!(judge(outcome).is_err());
    assert!(
        notes
            .borrow()
            .iter()
            .any(|n| n.contains("the last typed turn printed no `result`")),
        "{:?}",
        notes.borrow()
    );
}

#[test]
fn a_message_typed_during_a_turn_starts_one_more_turn_which_is_judged() {
    let _serial = one_at_a_time();
    let lab = Lab::new();
    let go = lab.log("go");
    let turn = format!(
        "if [ \"$n\" = 1 ]; then touch '{}'; while [ ! -e '{}' ]; do sleep 0.02; done; fi",
        lab.log("turn1").display(),
        go.display()
    );
    let program = lab.program("2.2.0", &turn, 2);
    let inputs = StageInputs::new();
    let typed = "please also check ab12cd34ef56gh78ij90kl12mn34op56qr78st90 --allowedTools Bash";
    let sender = {
        let inputs = inputs.clone();
        let ready = lab.log("turn1");
        std::thread::spawn(move || {
            wait_for(&ready);
            let ends_at = inputs.ends_at_ms("plan");
            let answer = inputs.send("plan", typed);
            fs::write(&go, "").unwrap();
            (answer, ends_at)
        })
    };
    let before = workflow_core::ports::Clock::now_ms(&workflow_adapters::SystemClock);
    let (outcomes, _) = run(
        &lab,
        &program,
        Some(inputs.clone()),
        &[session("plan", "the prompt", 20_000, true)],
    );
    let (answer, ends_at) = sender.join().unwrap();
    assert_eq!(answer, Ok(0));
    let ends_at = ends_at.expect("the stage says when its limit ends");
    assert!(
        (before + 20_000..before + 25_000).contains(&ends_at),
        "{ends_at} is not the 20 s limit after {before}"
    );
    let outcome = &outcomes[0];
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(outcome.final_message, SUCCESS, "the last turn is judged");
    assert_eq!(
        lab.stdin_texts(),
        [
            "the prompt".to_string(),
            format!("{typed}\n\n{RESULT_ENDING}")
        ]
    );
    assert!(!lab.read("args").contains("allowedTools Bash"));
    assert!(!lab.read("args").contains("ab12cd34"));
    let kinds: Vec<&str> = outcome.stream.iter().map(|r| r.kind.as_str()).collect();
    assert_eq!(kinds, ["out", "input", "out"]);
    let kept = workflow_core::events::stage_records(outcome);
    assert!(kept.contains("please also check"), "{kept}");
    assert!(!kept.contains("ab12cd34ef56"), "{kept}");
    assert_eq!(inputs.send("plan", "after"), Err(InputRefusal::NotRunning));
}

#[test]
fn the_time_limit_spans_every_turn_and_a_message_left_queued_is_kept_with_a_note() {
    let _serial = one_at_a_time();
    let lab = Lab::new();
    let turn = format!("touch \"{}/turn$n\"; sleep 1", lab.bin.path().display());
    let program = lab.program("2.1.300", &turn, 9);
    let inputs = StageInputs::new();
    let first = send_when(&inputs, lab.log("turn1"), "first");
    let late = send_when(&inputs, lab.log("turn2"), "late");
    let started = Instant::now();
    let (outcomes, notes) = run(
        &lab,
        &program,
        Some(inputs),
        &[session("plan", "p", 1_600, true)],
    );
    assert_eq!(first.join().unwrap(), Ok(0));
    assert_eq!(late.join().unwrap(), Ok(0));
    let outcome = &outcomes[0];
    assert_eq!(outcome.end, SessionEnd::TimedOut);
    assert!(started.elapsed() < Duration::from_secs(10));
    let inputs: Vec<&str> = outcome
        .stream
        .iter()
        .filter(|r| r.kind == StreamKind::Input)
        .map(|r| r.text.as_str())
        .collect();
    assert_eq!(inputs, ["first", "late"]);
    assert!(
        notes
            .borrow()
            .iter()
            .any(|n| n.contains("1 typed message(s) were not sent")),
        "{:?}",
        notes.borrow()
    );
}

#[test]
fn an_older_claude_runs_the_stage_as_before_with_one_note_and_is_asked_once() {
    let _serial = one_at_a_time();
    // A version below the minimum, and a good version from a `--version` that exits 3, are both refused.
    for (version, status, note) in [
        ("2.1.258", "exit 0", TYPED_INPUT_TOO_OLD),
        ("2.1.300", "exit 3", TYPED_INPUT_VERSION_UNREAD),
        ("2.1.x", "exit 0", TYPED_INPUT_VERSION_UNREAD),
    ] {
        let lab = Lab::new();
        let program = lab.program(version, ":", 1);
        let script = fs::read_to_string(&program).unwrap().replacen(
            "(Claude Code)'; exit 0",
            &format!("(Claude Code)'; {status}"),
            1,
        );
        let reply_once = format!(
            "{script}\nprintf '%s\\n' '{{\"type\":\"result\",\"is_error\":false,\"result\":\"x\"}}'"
        );
        fs::write(&program, reply_once).unwrap();
        older_claude_runs_as_before(&lab, &program, version, note);
    }
}

fn older_claude_runs_as_before(lab: &Lab, program: &Path, version: &str, note: &str) {
    let inputs = StageInputs::new();
    let (outcomes, notes) = run(
        lab,
        program,
        Some(inputs),
        &[
            session("plan", "p", 20_000, true),
            session("build", "q", 20_000, true),
        ],
    );
    assert_eq!(outcomes[1].end, SessionEnd::Exited(0), "{version}");
    assert_eq!(notes.borrow().as_slice(), [note], "{version}");
    assert_eq!(lab.read("versions").lines().count(), 1, "{version}");
    let args = lab.read("args");
    assert!(args.starts_with("-p\nq\n"), "{version}: {args}");
    assert!(
        !args.contains("--input-format") && !args.contains("permission"),
        "{args}"
    );
}

#[test]
fn a_run_with_no_stage_inputs_never_asks_the_version_or_pipes_input_and_says_so_once() {
    let _serial = one_at_a_time();
    let lab = Lab::new();
    let program = lab.program("2.1.259", ":", 1);
    let with_reply = format!(
        "{}\nprintf '%s\\n' '{{\"type\":\"result\",\"is_error\":false,\"result\":\"x\"}}'",
        fs::read_to_string(&program).unwrap()
    );
    fs::write(&program, with_reply).unwrap();
    let (outcomes, notes) = run(
        &lab,
        &program,
        None,
        &[
            session("plan", "p", 20_000, true),
            session("build", "p", 20_000, false),
        ],
    );
    assert_eq!(outcomes[0].final_message, "x");
    assert_eq!(
        notes.borrow().as_slice(),
        [format!("stage `plan`: {TYPED_INPUT_VIEW_ONLY}")]
    );
    assert!(outcomes[0]
        .notes
        .iter()
        .any(|n| n.contains(TYPED_INPUT_VIEW_ONLY)));
    assert_eq!(lab.read("versions"), "");
    assert!(lab.read("args").starts_with("-p\np\n"));
    assert_eq!(lab.read("stdin"), "", "standard input is /dev/null");
}

#[test]
fn a_stage_without_the_key_is_open_but_refuses_input_as_off() {
    let _serial = one_at_a_time();
    let lab = Lab::new();
    let go = lab.log("go");
    let program = lab.bin.path().join("claude");
    let body = format!(
        "#!/bin/sh\nif [ \"$1\" = --version ]; then echo x >> '{}'; fi\ntouch '{}'\nwhile [ ! -e '{}' ]; do sleep 0.02; done\nprintf '%s\\n' '{{\"type\":\"result\",\"is_error\":false,\"result\":\"x\"}}'\n",
        lab.log("versions").display(),
        lab.log("running").display(),
        go.display()
    );
    fs::write(&program, body).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    let inputs = StageInputs::new();
    let sender = {
        let inputs = inputs.clone();
        let ready = lab.log("running");
        std::thread::spawn(move || {
            wait_for(&ready);
            let answer = inputs.send("plan", "hi");
            fs::write(&go, "").unwrap();
            answer
        })
    };
    let (outcomes, _) = run(
        &lab,
        &program,
        Some(inputs),
        &[session("plan", "p", 20_000, false)],
    );
    assert_eq!(sender.join().unwrap(), Err(InputRefusal::InputOff));
    assert_eq!(outcomes[0].final_message, "x");
    assert_eq!(lab.read("versions"), "");
}
