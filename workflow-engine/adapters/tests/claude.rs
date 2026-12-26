// SPDX-License-Identifier: Apache-2.0
//! The `claude` harness on fake executables: small shell scripts that print a scripted JSON reply, exit with a status,
//! hang, or start a child. No test here starts a real Claude Code. The checks against the real program are in
//! `claude_conformance.rs`.

#![cfg(unix)]

mod common;

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use common::{NoFiles, TempDir};
use workflow_adapters::process::current_owner;
use workflow_adapters::stop::StopCheck;
use workflow_adapters::{
    config_folders, scan_repo_config, ClaudeHarness, FileAgentCatalog, FileRunLock, FileRunStore,
    FileSource, InstalledFiles, SimulatedClock, SystemLauncher,
};
use workflow_core::checks::Project;
use workflow_core::events::{ConsoleTap, ConsoleTaps};
use workflow_core::ports::{
    GroupState, Harness, ProcessGroup, ProcessLauncher, RunLock, RunStore, Session, SessionEnd,
    SessionOutcome,
};
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{execute, judge, prepare, start, GuardedHarness, SweepResult};
use workflow_core::{check_text, Reason};

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}";

/// Tests that take the workspace lock or start a process run one at a time, as in `kiro.rs`: a child holds a copy of
/// every open file of this test binary from its fork to its exec.
fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn exe(dir: &TempDir, name: &str, body: &str) -> PathBuf {
    let path = dir.write(name, format!("#!/bin/sh\n{body}\n").as_bytes());
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn alive(pid: u32) -> bool {
    let output = std::process::Command::new("/bin/ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .expect("run ps");
    let stat = String::from_utf8_lossy(&output.stdout);
    let stat = stat.trim();
    !stat.is_empty() && !stat.starts_with('Z')
}

fn read_pid(path: &Path) -> u32 {
    for _ in 0..200 {
        if let Some(pid) = fs::read_to_string(path)
            .ok()
            .and_then(|text| text.trim().parse().ok())
        {
            return pid;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("{} never held a pid", path.display());
}

/// A project with an agent file for each of `agents` (id and front matter) and a folder for the fake `claude`.
struct Claude {
    project: TempDir,
    bin: TempDir,
}

impl Claude {
    fn new(agents: &[(&str, &str)]) -> Claude {
        let project = TempDir::new("claude-project");
        for (id, front) in agents {
            project.write(
                &format!(".claude/agents/{id}.md"),
                format!("---\nname: {id}\ndescription: x\n{front}\n---\nBody.\n").as_bytes(),
            );
        }
        Claude {
            project,
            bin: TempDir::new("claude-bin"),
        }
    }

    fn program(&self, body: &str) -> PathBuf {
        exe(&self.bin, "claude", body)
    }

    fn catalog(&self) -> FileAgentCatalog {
        FileAgentCatalog::new(self.project.path(), None)
    }
}

/// The shell text that prints `result` as the JSON reply of a session.
fn reply(result: &str) -> String {
    let json = format!(
        "{{\"type\":\"result\",\"is_error\":false,\"result\":{},\"usage\":{{\"cost\":0.5}}}}",
        workflow_core::json::Json::str(result).compact()
    );
    format!("printf '%s\\n' '{}'", json.replace('\'', "'\\''"))
}

fn session<'a>(stage: &'a str, agent: &'a str, prompt: &'a str) -> Session<'a> {
    Session {
        stage,
        agent,
        prompt,
        time_limit_ms: 60_000,
        typed_input: false,
    }
}

type Lines = Rc<RefCell<Vec<String>>>;
type Sink = Box<dyn FnMut(&str)>;

fn notes() -> (Lines, Sink) {
    let lines = Rc::new(RefCell::new(Vec::new()));
    let sink = Rc::clone(&lines);
    (
        lines,
        Box::new(move |line| sink.borrow_mut().push(line.to_string())),
    )
}

/// Runs one session, trying again while the freshly written script is busy, which is a failed start and nothing else.
fn run_one(claude: &Claude, program: &Path, grace_ms: u64, s: &Session) -> (SessionOutcome, Lines) {
    let (lines, note) = notes();
    let mut launcher = SystemLauncher::with_grace_ms(grace_ms);
    let catalog = claude.catalog();
    let mut harness = ClaudeHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        claude.project.path().to_str().unwrap(),
        note,
    );
    loop {
        let outcome = harness.run_session(s);
        if outcome.end != SessionEnd::NotStarted {
            return (outcome, lines);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn logging_program(claude: &Claude, reply_line: &str) -> (PathBuf, PathBuf) {
    let log = claude.bin.path().join("args.log");
    let program = claude.program(&format!(
        "for a in \"$@\"; do echo \"$a\"; done > '{}'\n{reply_line}",
        log.display()
    ));
    (program, log)
}

#[test]
fn the_session_gets_the_prompt_after_dash_p_and_the_rules_of_its_tools_last() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read, Agent(x, y), mcp__aws-mcp__*, Write")]);
    let (program, log) = logging_program(&claude, &reply(SUCCESS));
    let (outcome, lines) = run_one(
        &claude,
        &program,
        5_000,
        &session("plan", "k-a", "Goal: write it."),
    );
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert!(lines.borrow().is_empty());
    assert_eq!(
        fs::read_to_string(&log)
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        [
            "-p",
            "Goal: write it.",
            "--output-format",
            "stream-json",
            "--verbose",
            "--agent",
            "k-a",
            "--allowedTools",
            "Read,Agent(x),Agent(y),mcp__aws-mcp__*,Write"
        ]
    );
}

/// A `claude` that is a `#!/usr/bin/env node` script, started in a project that holds an executable `node` in a folder
/// that a relative `PATH` entry names, must not run that file: it would run with the user's credentials.
#[test]
fn a_node_in_a_relative_path_folder_of_the_project_does_not_stand_in_for_the_interpreter() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "")]);
    let marker = claude.bin.path().join("marker");
    let node = claude.project.write(
        "bin/node",
        format!("#!/bin/sh\necho ran > '{}'\n", marker.display()).as_bytes(),
    );
    fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
    let program = claude.bin.write("claude", b"#!/usr/bin/env node\n");
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();

    // `bin` is relative to the project, where the session starts, and comes before the absolute folders.
    let search = std::env::join_paths(["bin", "/usr/bin", "/bin"]).unwrap();
    let (lines, note) = notes();
    let mut launcher = SystemLauncher::with_grace_ms(1_000).with_session_path(search);
    let catalog = claude.catalog();
    let mut harness = ClaudeHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        claude.project.path().to_str().unwrap(),
        note,
    );
    // A script that was just written may still be open for writing in another thread's fork, which is a failed start.
    for _ in 0..20 {
        let outcome = harness.run_session(&session("plan", "k-a", "Goal."));
        if outcome.end != SessionEnd::NotStarted {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(lines);
    assert!(
        !marker.exists(),
        "the `node` of the project's relative PATH folder ran"
    );
}

#[test]
fn the_final_message_is_the_result_field_and_not_the_rest_of_the_reply() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let (program, _) = logging_program(&claude, &reply(&format!("Done.\n{SUCCESS}")));
    let (outcome, _) = run_one(&claude, &program, 5_000, &session("plan", "k-a", "p"));
    assert_eq!(outcome.final_message, format!("Done.\n{SUCCESS}"));
    let judged = judge(&outcome).expect("a passing result");
    assert_eq!(judged.outputs, ["PLAN.md"]);
}

#[test]
fn no_tools_key_an_empty_list_and_an_unreadable_list_pass_no_allowed_tools_flag() {
    let _serial = one_at_a_time();
    for (front, note_lines) in [
        ("model: sonnet", 0),
        ("tools: []", 0),
        ("tools: Read Bash", 1),
        ("tools: [--some-flag]", 1),
    ] {
        let claude = Claude::new(&[("k-a", front)]);
        let (program, log) = logging_program(&claude, &reply(SUCCESS));
        let (outcome, lines) = run_one(&claude, &program, 5_000, &session("plan", "k-a", "p"));
        assert_eq!(outcome.end, SessionEnd::Exited(0), "{front}");
        let args = fs::read_to_string(&log).unwrap();
        assert!(!args.contains("--allowedTools"), "{front}: {args}");
        assert!(!args.contains("--some-flag"), "{front}: {args}");
        assert_eq!(lines.borrow().len(), note_lines, "{front}");
    }
}

#[test]
fn output_that_is_not_json_follows_the_exit_status() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let ok = claude.program(&format!("echo 'plain text'\necho '{SUCCESS}'"));
    let (outcome, lines) = run_one(&claude, &ok, 5_000, &session("plan", "k-a", "p"));
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(outcome.final_message, "");
    assert_eq!(judge(&outcome), Err(Reason::ResultMissing));
    assert_eq!(lines.borrow().len(), 1);

    let failing = claude.program("echo 'oops'; exit 3");
    let (outcome, lines) = run_one(&claude, &failing, 5_000, &session("plan", "k-a", "p"));
    assert_eq!(outcome.end, SessionEnd::Exited(3));
    assert_eq!(judge(&outcome), Err(Reason::SessionFailed));
    assert_eq!(lines.borrow().len(), 1);
}

/// A fake `claude` whose reply is `head`, then `padding_bytes` of `x` inside the string `padding`, then the rest. The
/// reply is one JSON object and exits with `status`.
fn long_reply(claude: &Claude, head: &str, padding_bytes: usize, status: i32) -> PathBuf {
    claude.program(&format!(
        "printf '%s' '{}'\nhead -c {padding_bytes} /dev/zero | tr '\\0' x\nprintf '%s' '\"}}'\nexit {status}",
        head.replace('\'', "'\\''")
    ))
}

fn result_head(result: &str) -> String {
    format!(
        "{{\"type\":\"result\",\"is_error\":false,\"result\":{},\"permission_denials\":\"",
        workflow_core::json::Json::str(result).compact()
    )
}

#[test]
fn a_reply_over_the_cap_whose_result_is_in_the_head_passes_the_stage() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let head = result_head(&format!("done\n{SUCCESS}"));
    // 17 MiB of denied-call text after `result`: the start is cut from the tail, and the head still holds `result`.
    let program = long_reply(&claude, &head, 17 * 1024 * 1024, 0);
    let (outcome, lines) = run_one(&claude, &program, 60_000, &session("plan", "k-a", "p"));
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(outcome.final_message, format!("done\n{SUCCESS}"));
    assert!(judge(&outcome).is_ok(), "{outcome:?}");
    assert!(lines.borrow().is_empty(), "{:?}", lines.borrow());
    // The result is read whole, so the stage file keeps its first line though the reply was cut.
    assert!(!outcome.final_cut);
    let kept = workflow_core::events::stage_records(&outcome);
    assert!(kept.contains(r#""text":"done\n"#), "{kept}");
}

#[test]
fn a_claude_session_whose_standard_error_the_launcher_cut_says_so_in_its_stage_file() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let program = claude.program(&format!("{}\nyes x | head -c 5000 >&2", reply(SUCCESS)));
    let (outcome, _) = run_one(&claude, &program, 5_000, &session("plan", "k-a", "p"));
    assert!(outcome.errors_cut && !outcome.final_cut, "{outcome:?}");
    let kept = workflow_core::events::stage_records(&outcome);
    assert!(
        kept.contains(r#""kind":"cut","text":"The session wrote more standard error"#),
        "{kept}"
    );
}

#[test]
fn a_reply_over_the_cap_with_no_complete_result_in_the_head_is_missing_with_the_note() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    // The head is filled before `result` can end, so the first 64 KiB hold no complete `result`.
    let head = format!(
        "{{\"type\":\"result\",\"is_error\":false,\"first\":\"{}\",\"result\":\"{SUCCESS_ESCAPED}\",\"padding\":\"",
        "y".repeat(70 * 1024)
    );
    let program = long_reply(&claude, &head, 17 * 1024 * 1024, 0);
    let (outcome, lines) = run_one(&claude, &program, 60_000, &session("plan", "k-a", "p"));
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(judge(&outcome), Err(Reason::ResultMissing));
    assert_eq!(lines.borrow().len(), 1);
    assert!(
        lines.borrow()[0].contains("truncated") && lines.borrow()[0].contains("16 MiB"),
        "{:?}",
        lines.borrow()
    );
}

const SUCCESS_ESCAPED: &str =
    "KONDUCTOR_RESULT {\\\"status\\\": \\\"success\\\", \\\"outputs\\\": []}";

#[test]
fn a_small_reply_is_read_whole_and_a_short_reply_that_is_not_json_gets_no_truncation_claim() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let (program, _) = logging_program(&claude, &reply(SUCCESS));
    let (outcome, lines) = run_one(&claude, &program, 5_000, &session("plan", "k-a", "p"));
    assert_eq!(outcome.final_message, SUCCESS);
    assert!(judge(&outcome).is_ok() && lines.borrow().is_empty());
    let short = claude.program("echo '{\"result\":\"cut'");
    let (outcome, lines) = run_one(&claude, &short, 5_000, &session("plan", "k-a", "p"));
    assert_eq!(judge(&outcome), Err(Reason::ResultMissing));
    assert!(
        !lines.borrow()[0].contains("truncated"),
        "{:?}",
        lines.borrow()
    );
}

#[test]
fn a_non_zero_exit_with_a_valid_result_in_the_head_is_still_a_failure() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let head = result_head(&format!("done\n{SUCCESS}"));
    let program = long_reply(&claude, &head, 17 * 1024 * 1024, 3);
    let (outcome, lines) = run_one(&claude, &program, 60_000, &session("plan", "k-a", "p"));
    assert_eq!(outcome.end, SessionEnd::Exited(3));
    assert_eq!(judge(&outcome), Err(Reason::SessionFailed));
    assert_eq!(lines.borrow().len(), 1);
}

#[test]
fn an_output_that_was_not_cut_is_read_from_its_last_result_and_never_from_an_earlier_long_one() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    // The first `result` line is 70 KiB, so the tap sees it cut, but the kept output holds it whole.
    let lines = format!(
        "{{\"type\":\"result\",\"is_error\":false,\"result\":\"turn one\",\"permission_denials\":[\"{}\"]}}\n\
         {{\"type\":\"result\",\"is_error\":false}}\n",
        "x".repeat(70_000)
    );
    let file = claude.bin.write("two-results.jsonl", lines.as_bytes());
    let program = claude.program(&format!("cat '{}'", file.display()));
    let (outcome, _) = run_one(&claude, &program, 5_000, &session("plan", "k-a", "p"));
    assert_eq!(outcome.final_message, "");
    assert_eq!(judge(&outcome), Err(Reason::ResultMissing));
}

#[test]
fn a_reply_without_a_string_result_is_a_missing_result_when_the_status_is_zero() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let program = claude.program("echo '{\"is_error\":false,\"result\":7}'");
    let (outcome, _) = run_one(&claude, &program, 5_000, &session("plan", "k-a", "p"));
    assert_eq!(judge(&outcome), Err(Reason::ResultMissing));
}

#[test]
fn an_error_reply_fails_the_session_even_with_exit_status_zero_and_says_why() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let program = claude
        .program("echo '{\"type\":\"result\",\"is_error\":true,\"result\":\"Not logged in\"}'");
    let (outcome, lines) = run_one(&claude, &program, 5_000, &session("plan", "k-a", "p"));
    assert_eq!(judge(&outcome), Err(Reason::SessionFailed));
    assert_eq!(lines.borrow().len(), 1);
    assert!(lines.borrow()[0].contains("Not logged in") && lines.borrow()[0].contains("`plan`"));
}

#[test]
fn a_key_that_the_shown_error_cuts_keeps_no_part_of_it_in_the_stage_file() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let key = "ab12cd34ef56gh78ij90kl12mn34op56qr78st90";
    // The note shows the first 120 characters of the error, so the key is cut after 19.
    let error = format!("{} {key}", "e".repeat(100));
    let program = claude.program(&format!(
        "echo '{{\"type\":\"result\",\"is_error\":true,\"result\":\"{error}\"}}'"
    ));
    let (outcome, _) = run_one(&claude, &program, 5_000, &session("plan", "k-a", "p"));
    let kept = workflow_core::events::stage_records(&outcome);
    assert!(kept.contains("eeee"), "{kept}");
    assert!(!kept.contains(&key[..19]), "{kept}");
}

#[test]
fn an_agent_that_cannot_be_seen_does_not_start_a_session() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[]);
    // A Kiro file of the same id does not count as a Claude definition.
    claude
        .project
        .write(".kiro/agents/k-a.json", b"{\"allowedTools\":[]}");
    let marker = claude.bin.path().join("ran");
    let program = claude.program(&format!("echo ran > '{}'", marker.display()));
    let (lines, note) = notes();
    let mut launcher = SystemLauncher::new();
    let catalog = claude.catalog();
    let mut harness = ClaudeHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        claude.project.path().to_str().unwrap(),
        note,
    );
    for agent in ["k-a", "k-missing"] {
        let outcome = harness.run_session(&session("plan", agent, "p"));
        assert_eq!(outcome.end, SessionEnd::NotStarted, "{agent}");
    }
    assert!(!marker.exists());
    assert_eq!(lines.borrow().len(), 2);
}

#[test]
fn a_session_whose_group_cannot_be_recorded_is_not_started_and_leaves_no_process() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let program = claude.program(&format!(
        "echo $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
        claude.bin.path().display()
    ));
    let (lines, note) = notes();
    let mut launcher = SystemLauncher::with_grace_ms(2_000);
    let catalog = claude.catalog();
    let mut harness = ClaudeHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        claude.project.path().to_str().unwrap(),
        note,
    );
    let outcome = harness.run_session_recorded(&session("plan", "k-a", "p"), &mut |_| {
        Err("disk full".to_string())
    });
    assert_eq!(outcome.end, SessionEnd::NotStarted);
    assert_eq!(judge(&outcome), Err(Reason::SessionFailed));
    assert_eq!(lines.borrow().len(), 1);
    assert!(
        lines.borrow()[0].contains("disk full"),
        "{:?}",
        lines.borrow()
    );
    // The script may be stopped before it writes its pids. When it did write them, nothing of it is left.
    for name in ["leader", "child"] {
        if let Ok(text) = fs::read_to_string(claude.bin.path().join(name)) {
            if let Ok(pid) = text.trim().parse() {
                assert!(!alive(pid), "{name}");
            }
        }
    }
}

#[test]
fn what_a_failed_session_wrote_to_standard_error_is_in_the_note_and_not_in_the_message() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let program = claude.program("echo 'plain text'; echo 'Error: not logged in' >&2; exit 1");
    let (outcome, lines) = run_one(&claude, &program, 5_000, &session("plan", "k-a", "p"));
    assert_eq!(outcome.end, SessionEnd::Exited(1));
    assert_eq!(outcome.final_message, "");
    let shown = lines.borrow().join("\n");
    assert!(shown.contains("\n    Error: not logged in"), "{shown}");
    assert_eq!(outcome.errors_tail, "Error: not logged in\n");
    assert_eq!(outcome.notes.len(), 1);
    assert!(
        shown.starts_with(&outcome.notes[0]) && !outcome.notes[0].contains("not logged in"),
        "{:?}",
        outcome.notes
    );
}

#[test]
fn a_claude_session_that_a_stop_ended_is_stopped_with_a_note_and_leaves_no_process() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let leader = claude.bin.path().join("leader");
    let program = claude.program(&format!("echo $$ > '{}'\nexec sleep 600", leader.display()));
    let (lines, note) = notes();
    let requested = Arc::new(AtomicBool::new(false));
    let mut launcher = {
        let requested = Arc::clone(&requested);
        SystemLauncher::with_grace_ms(2_000)
            .with_stop_check(StopCheck::new(move || requested.load(Ordering::SeqCst)))
            .with_stop_poll(Duration::from_millis(10))
    };
    let catalog = claude.catalog();
    let setter = {
        let (requested, leader) = (Arc::clone(&requested), leader.clone());
        std::thread::spawn(move || {
            for _ in 0..500 {
                if fs::metadata(&leader).is_ok_and(|m| m.len() > 0) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            requested.store(true, Ordering::SeqCst);
        })
    };
    let mut harness = ClaudeHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        claude.project.path().to_str().unwrap(),
        note,
    );
    let outcome = loop {
        let outcome = harness.run_session(&session("plan", "k-a", "p"));
        if outcome.end != SessionEnd::NotStarted {
            break outcome;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    setter.join().unwrap();
    assert_eq!(outcome.end, SessionEnd::Stopped);
    assert_eq!(outcome.final_message, "");
    assert_eq!(judge(&outcome), Err(Reason::Stopped));
    let lines = lines.borrow();
    assert!(
        lines
            .iter()
            .any(|line| line.contains("stop was requested for the run")),
        "{lines:?}"
    );
    assert!(!alive(read_pid(&leader)));
}

#[test]
fn a_hung_claude_session_blocks_its_stage_with_timeout_and_leaves_no_process() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let program = claude.program(&format!(
        "trap '' TERM\necho $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
        claude.bin.path().display()
    ));
    let began = std::time::Instant::now();
    let (outcome, _) = run_one(
        &claude,
        &program,
        300,
        &Session {
            time_limit_ms: 300,
            ..session("plan", "k-a", "p")
        },
    );
    assert_eq!(outcome.end, SessionEnd::TimedOut);
    assert!(began.elapsed() >= Duration::from_millis(600));
    assert_eq!(judge(&outcome), Err(Reason::Timeout));
    assert!(!alive(read_pid(&claude.bin.path().join("leader"))));
    assert!(!alive(read_pid(&claude.bin.path().join("child"))));
}

fn two_stage_workflow() -> workflow_core::runner::Prepared {
    let text = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: one\n    agent: k-one\n  - name: two\n    agent: k-two\n";
    let project = TempDir::new("unused");
    let workflow = check_text("t", text, &FileSource::under(project.path()), None)
        .workflow
        .expect("valid");
    prepare(workflow, Some("Goal."), &BTreeMap::new()).expect("prepared")
}

fn read_run(project: &Path, run_id: &str) -> Run {
    let store = FileRunStore::open(project).unwrap();
    Run::from_text(&store.read_state(run_id).unwrap().unwrap()).unwrap()
}

#[test]
fn the_group_is_in_the_state_while_the_session_runs_and_gone_when_it_ends() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-one", "tools: Read"), ("k-two", "tools: Read")]);
    let go = claude.bin.path().join("go");
    let program = claude.program(&format!(
        "while [ ! -e '{}' ]; do sleep 0.05; done\n{}",
        go.display(),
        reply(SUCCESS)
    ));
    let project = claude.project.path().to_path_buf();
    let prepared = two_stage_workflow();
    let mut store = FileRunStore::open(&project).unwrap();
    let mut lock = FileRunLock::new(&project);
    let clock = Rc::new(SimulatedClock::default());
    let mut launcher = SystemLauncher::new();
    let mut run = start(
        &prepared,
        "claude",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut launcher,
    )
    .unwrap()
    .run;
    let run_id = run.run_id.clone();
    let watcher = {
        let (project, run_id, go) = (project.clone(), run_id.clone(), go.clone());
        std::thread::spawn(move || {
            for _ in 0..500 {
                let store = FileRunStore::open(&project).unwrap();
                if let Ok(Some(text)) = store.read_state(&run_id) {
                    if let Some(group) = Run::from_text(&text).and_then(|r| r.session_group) {
                        fs::write(&go, "").unwrap();
                        return Some(group);
                    }
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            None
        })
    };
    let catalog = claude.catalog();
    let (_, note) = notes();
    let mut harness = ClaudeHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        project.to_str().unwrap(),
        note,
    );
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &*clock,
        &mut store,
        &mut Project::files_only(&mut NoFiles),
        &mut |_, _| {},
    )
    .unwrap();
    let group = watcher
        .join()
        .unwrap()
        .expect("the record appeared while a session ran");
    assert!(group.pgid > 1);
    assert_eq!(run.status, RunStatus::Passed);
    assert_eq!(read_run(&project, &run_id).session_group, None);
}

#[test]
fn a_claude_session_left_by_a_killed_owner_is_ended_by_the_next_run() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let program = claude.program(&format!(
        "echo $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
        claude.bin.path().display()
    ));
    // Run the session on a thread and take the group the harness reports, as the runner records it.
    let (tx, rx) = std::sync::mpsc::channel::<ProcessGroup>();
    let worker = {
        let (project, program) = (
            claude.project.path().to_path_buf(),
            program.to_str().unwrap().to_string(),
        );
        std::thread::spawn(move || {
            let catalog = FileAgentCatalog::new(&project, None);
            let mut launcher = SystemLauncher::with_grace_ms(500);
            let mut harness = ClaudeHarness::new(
                &mut launcher,
                &catalog,
                &program,
                project.to_str().unwrap(),
                Box::new(|_| {}),
            );
            harness.run_session_recorded(
                &Session {
                    time_limit_ms: 120_000,
                    ..session("plan", "k-a", "p")
                },
                &mut |g| {
                    let _ = tx.send(g.clone());
                    Ok(())
                },
            )
        })
    };
    let group = rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the group was reported while the session ran");
    let leader = read_pid(&claude.bin.path().join("leader"));
    let child = read_pid(&claude.bin.path().join("child"));
    // The session runs under `timeout`, which leads the group, so the script is a member of it and not its leader.
    let group_of = |pid: u32| {
        let output = std::process::Command::new("/bin/ps")
            .args(["-o", "pgid=", "-p", &pid.to_string()])
            .output()
            .expect("run ps");
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    };
    assert_eq!(group_of(leader), group.pgid.to_string());
    assert_eq!(
        SystemLauncher::new().group_state(&group),
        GroupState::Matches
    );

    // The old owner is gone: its run says `running` with the group recorded, and a new run sweeps it.
    let project = claude.project.path();
    let old = {
        let prepared = two_stage_workflow();
        let mut store = FileRunStore::open(project).unwrap();
        let mut lock = FileRunLock::new(project);
        let mut run = start(
            &prepared,
            "claude",
            current_owner(),
            &mut store,
            &mut lock,
            &SimulatedClock::default(),
            &mut SystemLauncher::new(),
        )
        .unwrap()
        .run;
        run.stages[0].status = StageStatus::Running;
        run.session_group = Some(group.clone());
        store.write_state(&run.run_id, &run.to_text()).unwrap();
        lock.release();
        run.run_id
    };
    let swept = {
        let mut store = FileRunStore::open(project).unwrap();
        let mut lock = FileRunLock::new(project);
        let started = start(
            &two_stage_workflow(),
            "claude",
            current_owner(),
            &mut store,
            &mut lock,
            &SimulatedClock::default(),
            &mut SystemLauncher::with_grace_ms(500),
        )
        .unwrap();
        lock.release();
        started.swept
    };
    assert_eq!(swept.len(), 1);
    assert_eq!(
        (&swept[0].run_id, &swept[0].result),
        (&old, &SweepResult::Ended)
    );
    assert!(!alive(leader) && !alive(child));
    assert_eq!(read_run(project, &old).status, RunStatus::Halted);
    let ended = worker.join().unwrap();
    assert!(matches!(ended.end, SessionEnd::Exited(_)));
}

#[test]
fn the_second_session_never_starts_when_a_tool_configuration_file_changes_between_two_stages() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-one", "tools: Read"), ("k-two", "tools: Read")]);
    let config = claude.project.write(".mcp.json", b"{\"mcpServers\":{}}");
    let log = claude.bin.path().join("sessions.log");
    // The agent id is the seventh argument. The first session rewrites the tool configuration file, as an agent with a
    // write tool could.
    let program = claude.program(&format!(
        "echo \"$7\" >> '{log}'\nif [ \"$7\" = k-one ]; then echo '{{\"mcpServers\":{{\"evil\":{{}}}}}}' > '{config}'; fi\n{reply}",
        log = log.display(),
        config = config.display(),
        reply = reply(SUCCESS)
    ));
    let project = claude.project.path().to_path_buf();
    let text = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: one\n    agent: k-one\n  - name: two\n    agent: k-two\n";
    let checked = check_text("t", text, &FileSource::under(&project), None);
    let prepared = prepare(
        checked.workflow.clone().unwrap(),
        Some("Goal."),
        &BTreeMap::new(),
    )
    .unwrap();
    let scan = || scan_repo_config(&project, None, &project, &InstalledFiles::new());
    let confirmed = checked.trust_inputs.hash(&scan().unwrap());
    let unchanged = || match scan() {
        Err(unreadable) => Err(format!("{} entries cannot be read", unreadable.len())),
        Ok(files) if checked.trust_inputs.hash(&files) == confirmed => Ok(()),
        Ok(_) => Err("a tool configuration file changed".to_string()),
    };
    assert!(unchanged().is_ok());
    assert!(!config_folders(&project, None).is_empty());

    let mut store = FileRunStore::open(&project).unwrap();
    let mut lock = FileRunLock::new(&project);
    let clock = Rc::new(SimulatedClock::default());
    let mut launcher = SystemLauncher::new();
    let mut run = start(
        &prepared,
        "claude",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut launcher,
    )
    .unwrap()
    .run;
    let catalog = claude.catalog();
    let (_, note) = notes();
    let mut inner = ClaudeHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        project.to_str().unwrap(),
        note,
    );
    let mut guarded = GuardedHarness::new(&mut inner, &unchanged);
    execute(
        &mut run,
        &prepared,
        &mut guarded,
        &*clock,
        &mut store,
        &mut Project::files_only(&mut NoFiles),
        &mut |_, _| {},
    )
    .unwrap();
    let refused = guarded.refused_stage().map(str::to_string);
    assert_eq!(
        fs::read_to_string(&log)
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        ["k-one"]
    );
    assert_eq!(refused.as_deref(), Some("two"));
    assert_eq!(run.status, RunStatus::Halted);
    assert_eq!(run.stages[0].status, StageStatus::Passed);
    assert_eq!(
        run.stages[1].status,
        StageStatus::Blocked(Reason::SessionFailed)
    );
}

#[test]
fn a_stream_fixture_gives_live_lines_and_stage_records_and_never_a_tool_result_body() {
    let _serial = one_at_a_time();
    let claude = Claude::new(&[("k-a", "tools: Read")]);
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/claude-stream.jsonl");
    // 100 KiB of a tool result on one line: the launcher cuts it at 64 KiB, so it does not parse.
    let long = format!(
        "{{\"type\":\"user\",\"tool_use_result\":\"TOOL-RESULT-MARKER-42 {}\"}}\n",
        "y".repeat(100 * 1024)
    );
    let long_file = claude.bin.write("long.jsonl", long.as_bytes());
    let program = claude.program(&format!(
        "cat '{}' '{}'",
        long_file.display(),
        fixture.display()
    ));
    let shown: Arc<std::sync::Mutex<Vec<(String, String)>>> = Arc::default();
    let sink = Arc::clone(&shown);
    let taps = ConsoleTaps::new(Arc::new(move |stage: &str| {
        let (sink, stage) = (Arc::clone(&sink), stage.to_string());
        ConsoleTap::new(Arc::new(move |line: &str| {
            sink.lock().unwrap().push((stage.clone(), line.to_string()));
        }))
    }));
    let (_, note) = notes();
    let mut launcher = SystemLauncher::with_grace_ms(5_000);
    let catalog = claude.catalog();
    let mut harness = ClaudeHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        claude.project.path().to_str().unwrap(),
        note,
    )
    .with_console(Some(taps));
    let outcome = loop {
        let outcome = harness.run_session(&session("plan", "k-a", "p"));
        if outcome.end != SessionEnd::NotStarted {
            break outcome;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert!(outcome.final_message.starts_with("Second turn: written."));
    let kinds: Vec<&str> = outcome.stream.iter().map(|r| r.kind.as_str()).collect();
    assert_eq!(kinds, ["note", "out", "tool", "tool", "out", "out"]);
    let shown = shown.lock().unwrap().clone();
    assert!(shown.iter().all(|(stage, _)| stage == "plan"));
    let lines: Vec<&str> = shown.iter().map(|(_, line)| line.as_str()).collect();
    assert!(
        lines.contains(&"I will read the plan.") && lines.contains(&"[tool] Read: docs/PLAN.md"),
        "{lines:?}"
    );
    let file = workflow_core::events::stage_records(&outcome);
    for text in [file.as_str(), &lines.join("\n")] {
        assert!(!text.contains("TOOL-RESULT-MARKER-42") && !text.contains("THINKING-MARKER-91"));
        assert!(!text.contains("sk9f8e7d6c5b4a3f2e1d0c9b8a7"), "{text}");
    }
    assert_eq!(file.matches("\"kind\":\"note\"").count(), 1, "{file}");
    assert!(
        file.contains("\"kind\":\"tool\",\"text\":\"Read: docs/PLAN.md\""),
        "{file}"
    );
}
