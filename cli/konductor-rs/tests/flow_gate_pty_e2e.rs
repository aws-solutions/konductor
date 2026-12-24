// SPDX-License-Identifier: Apache-2.0
//
// flow_gate_pty_e2e.rs: drives the REAL compiled binary through `konductor flow run` on a workflow with gates, at a
// pseudo terminal that a test types on. The binary is started under `setsid -c`, so the terminal is its controlling
// terminal and it is in the foreground group, as a command started in a shell is. The harness is `fake`, and the script
// leaves each gate to the person (`{"defer": true}`), so the answers come from the terminal.
//
// Isolation: every test works in scratch folders under `std::env::temp_dir()`, with `HOME` set to a scratch folder too.
// A wait has a deadline and ends on the event.
#![cfg(all(target_os = "linux", feature = "preview-slice-5"))]

use std::os::fd::{AsFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::Duration;

use rustix::event::{poll, PollFd, PollFlags, Timespec};
use rustix::fs::{open, Mode, OFlags};
use rustix::pty::{grantpt, openpt, ptsname, unlockpt, OpenptFlags};

const PATIENCE: Duration = Duration::from_secs(30);

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_konductor")
}

fn scratch_dir(name: &str) -> PathBuf {
    static COUNT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!(
        "konductor-flow-gate-pty-{name}-{}-{n}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

const SUCCESS: &str = r#"KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}"#;

/// A review with a note, then a stage of an agent.
const REVIEW: &str = "format: konductor/1
version: 0.1.0
name: review
intent:
  outcome: Get the change approved.
stages:
  - name: approve
    outcome: The change is read.
    human_review: Read the change and decide.
    outputs: { note: NOTE.md }
  - name: ship
    agent: k-developer
    prompt: Ship it.
";

/// Two questions, then a stage of an agent.
const ASK: &str = "format: konductor/1
version: 0.1.0
name: ask
intent:
  outcome: Learn the scope.
stages:
  - name: scope
    human_input: Which part should it touch?
    outputs: { area: SCOPE.md, limit: LIMIT.md }
  - name: ship
    agent: k-developer
    prompt: Ship it.
";

fn script(gates: &[&str]) -> String {
    let mut entries: Vec<String> = gates
        .iter()
        .map(|name| format!(r#""{name}": {{"defer": true}}"#))
        .collect();
    entries.push(format!(r#""ship": {{"reply": "{SUCCESS}"}}"#));
    format!(r#"{{"stages": {{{}}}}}"#, entries.join(", "))
}

struct Project {
    root: PathBuf,
    home: PathBuf,
    sink: telemetry_test_sink::TelemetrySink,
}

impl Project {
    fn new(label: &str, name: &str, text: &str, gate: &str) -> Project {
        let root = scratch_dir(&format!("{label}-project"));
        let home = scratch_dir(&format!("{label}-home"));
        // A git root, so the search for tool configuration stops at the project.
        std::fs::create_dir_all(root.join(".git")).unwrap();
        let project = Project {
            root,
            home,
            sink: telemetry_test_sink::TelemetrySink::start(),
        };
        project.write(&format!(".konductor/workflows/{name}.yml"), text);
        project.write("script.json", &script(&[gate]));
        project
    }

    fn write(&self, relative: &str, text: &str) {
        let path = self.root.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn read(&self, relative: &str) -> Option<String> {
        std::fs::read_to_string(self.root.join(relative)).ok()
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(bin());
        command
            .args(args)
            .current_dir(&self.root)
            .env("HOME", &self.home)
            .env_remove("NO_COLOR")
            .env_remove("KONDUCTOR_LOG")
            .env_remove("KONDUCTOR_FAKE_SCRIPT");
        for var in self.sink.env_vars() {
            command.env(var.name, var.value);
        }
        command
    }

    fn trust_hash(&self, name: &str) -> String {
        let output = self
            .command(&["flow", "check", name, "--json"])
            .stdin(Stdio::null())
            .output()
            .expect("spawn konductor");
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).expect("json");
        report["trust_hash"].as_str().expect("a hash").to_string()
    }

    /// The only run folder's id, once there is one.
    fn run_id(&self) -> String {
        for _ in 0..600 {
            if let Ok(entries) = std::fs::read_dir(self.root.join(".konductor/runs")) {
                for entry in entries.flatten() {
                    if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                        return entry.file_name().to_string_lossy().into_owned();
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("no run folder");
    }

    fn state(&self) -> String {
        self.read(&format!(".konductor/runs/{}/state.json", self.run_id()))
            .expect("state.json")
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.root).ok();
        std::fs::remove_dir_all(&self.home).ok();
    }
}

fn read_within(fd: impl AsFd, patience: Duration) -> Option<Vec<u8>> {
    let timeout = Timespec::try_from(patience).expect("timeout");
    let mut fds = [PollFd::new(&fd, PollFlags::IN)];
    match poll(&mut fds, Some(&timeout)) {
        Ok(0) => return Some(Vec::new()),
        Ok(_) => {}
        Err(_) => return None,
    }
    let mut buffer = [0u8; 4096];
    match rustix::io::read(&fd, &mut buffer) {
        Ok(0) | Err(_) => None,
        Ok(count) => Some(buffer[..count].to_vec()),
    }
}

/// A run of `flow run` at a new pseudo terminal, and the person's side of it.
struct Person {
    master: OwnedFd,
    child: Child,
    /// Everything the run showed on the terminal, as bytes.
    shown: Vec<u8>,
}

impl Person {
    fn start(project: &Project, name: &str) -> Person {
        let master =
            openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY | OpenptFlags::CLOEXEC).expect("openpt");
        grantpt(&master).expect("grantpt");
        unlockpt(&master).expect("unlockpt");
        let slave_name = ptsname(&master, Vec::new()).expect("ptsname");
        let slave = open(slave_name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty()).expect("slave");
        let error = slave.try_clone().expect("dup");
        let hash = project.trust_hash(name);
        let script = project.root.join("script.json");
        let mut command = Command::new("setsid");
        command
            .args(["-c", bin(), "flow", "run", name])
            .args(["--harness", "fake", "--fake-script"])
            .arg(&script)
            .args(["--goal", "g", "--trust", &hash])
            .current_dir(&project.root)
            .env("HOME", &project.home)
            .env_remove("NO_COLOR")
            .env_remove("KONDUCTOR_LOG")
            .env_remove("KONDUCTOR_FAKE_SCRIPT")
            .stdin(Stdio::from(slave))
            .stderr(Stdio::from(error))
            .stdout(Stdio::null());
        for var in project.sink.env_vars() {
            command.env(var.name, var.value);
        }
        let child = command.spawn().expect("spawn setsid");
        drop(command);
        Person {
            master,
            child,
            shown: Vec::new(),
        }
    }

    fn screen(&self) -> String {
        String::from_utf8_lossy(&self.shown).into_owned()
    }

    fn read_for(&mut self, patience: Duration) {
        if let Some(bytes) = read_within(&self.master, patience) {
            self.shown.extend_from_slice(&bytes);
        } else {
            std::thread::sleep(patience.min(Duration::from_millis(20)));
        }
    }

    /// Reads what the run shows until `needle` is in it.
    fn wait_for(&mut self, needle: &str) {
        self.wait_for_nth(needle, 1);
    }

    /// Reads what the run shows until `needle` is in it `times` times: a refused answer shows the question again.
    fn wait_for_nth(&mut self, needle: &str, times: usize) {
        for _ in 0..300 {
            if self.screen().matches(needle).count() >= times {
                return;
            }
            self.read_for(Duration::from_millis(100));
        }
        panic!("the run never showed {needle:?}: {:?}", self.screen());
    }

    /// Types `text` after a pause. The run ignores input for half a second after it shows a question, so a test waits for the
    /// question and then a little longer.
    fn type_text(&mut self, text: &str) {
        std::thread::sleep(Duration::from_millis(700));
        let _ = rustix::io::write(&self.master, text.as_bytes());
    }

    /// Types `text` at once, with no pause: an answer that is on its way before the question can take it.
    fn type_now(&mut self, text: &str) {
        let _ = rustix::io::write(&self.master, text.as_bytes());
    }

    /// Waits up to `patience` for the run to end, and keeps reading the terminal so that the run never blocks on a full
    /// one. A look takes 50 ms, so the wait is counted in looks.
    fn finish_within(&mut self, patience: Duration) -> Option<ExitStatus> {
        for _ in 0..(patience.as_millis() / 50) {
            if let Some(status) = self.child.try_wait().expect("wait") {
                self.read_for(Duration::from_millis(50));
                return Some(status);
            }
            self.read_for(Duration::from_millis(50));
        }
        None
    }

    fn finish(&mut self) -> ExitStatus {
        match self.finish_within(PATIENCE) {
            Some(status) => status,
            None => panic!("the run never ended: {:?}", self.screen()),
        }
    }
}

impl Drop for Person {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn no_control_bytes(screen: &str) {
    assert!(
        !screen.contains('\u{1b}') || screen.contains("^["),
        "{screen:?}"
    );
}

// --- Each kind of gate ---------------------------------------------------------------------------------------------

/// The demo: `flow run` asks, and the answer is in the file.
#[test]
fn a_review_asks_the_decision_and_the_note_and_the_note_is_in_the_file() {
    let project = Project::new("review", "review", REVIEW, "approve");
    let mut person = Person::start(&project, "review");
    person.wait_for("approve or reject?");
    // The terminal details: the stage, what it is for, the instruction, and where the note goes.
    let screen = person.screen();
    assert!(
        screen.contains("The stage approve waits for you (human_review)"),
        "{screen}"
    );
    assert!(screen.contains("Outcome: The change is read."), "{screen}");
    assert!(screen.contains("Read the change and decide."), "{screen}");
    person.type_text("maybe\n");
    person.wait_for("Answer approve or reject.");
    person.wait_for_nth("approve or reject?", 2);
    person.type_text("Approve\n");
    person.wait_for("written to NOTE.md");
    person.type_text("Looks right to me.\n");
    let status = person.finish();
    assert_eq!(status.code(), Some(0), "{}", person.screen());
    assert_eq!(
        project.read("NOTE.md").as_deref(),
        Some("Looks right to me.\n")
    );
    assert!(project.state().contains("\"passed\""));
}

/// Input that arrives while the question is being shown, and in the half second after it, is dropped and does not answer
/// it. The run says so, and the question is still open for the real answer.
#[test]
fn what_is_typed_as_the_question_appears_is_ignored_and_the_run_says_so() {
    let project = Project::new("early", "review", REVIEW, "approve");
    let mut person = Person::start(&project, "review");
    person.wait_for("approve or reject?");
    person.type_now("approve\n");
    person.wait_for("What you typed a moment ago was ignored");
    // The early line did not answer: the note question has not been asked.
    person.read_for(Duration::from_millis(400));
    assert!(
        !person.screen().contains("written to NOTE.md"),
        "{}",
        person.screen()
    );
    person.type_text("approve\n");
    person.wait_for("written to NOTE.md");
    person.type_text("\n");
    let status = person.finish();
    assert_eq!(status.code(), Some(0), "{}", person.screen());
}

#[test]
fn a_reject_halts_the_run_with_rejected_and_the_note_is_still_written() {
    let project = Project::new("reject", "review", REVIEW, "approve");
    let mut person = Person::start(&project, "review");
    person.wait_for("approve or reject?");
    person.type_text("reject\n");
    person.wait_for("written to NOTE.md");
    person.type_text("Fix the tests.\n");
    let status = person.finish();
    assert_eq!(status.code(), Some(1), "{}", person.screen());
    assert!(project.state().contains("REJECTED"));
    assert_eq!(project.read("NOTE.md").as_deref(), Some("Fix the tests.\n"));
}

#[test]
fn an_input_asks_each_question_in_file_order_and_a_control_character_is_refused_and_not_echoed() {
    let project = Project::new("input", "ask", ASK, "scope");
    let mut person = Person::start(&project, "ask");
    person.wait_for("area, written to SCOPE.md");
    // A refused answer: an escape sequence typed inside the line. The question is asked again.
    person.type_text("the \u{16}\u{1b}[31mcli\n");
    person.wait_for("cannot be used");
    person.wait_for_nth("area, written to SCOPE.md", 2);
    person.type_text("the cli\n");
    person.wait_for("limit, written to LIMIT.md");
    person.type_text("one day\n");
    let status = person.finish();
    assert_eq!(status.code(), Some(0), "{}", person.screen());
    assert_eq!(project.read("SCOPE.md").as_deref(), Some("the cli\n"));
    assert_eq!(project.read("LIMIT.md").as_deref(), Some("one day\n"));
    // What the run wrote to the terminal holds no escape byte. The terminal itself shows a typed one as `^[`.
    let screen = person.screen();
    let after_refusal = screen.split("cannot be used").nth(1).expect("a refusal");
    assert!(!after_refusal.contains('\u{1b}'), "{after_refusal:?}");
    no_control_bytes(&screen);
}

#[test]
fn an_answer_of_2048_characters_is_taken_and_one_of_2049_is_refused() {
    let project = Project::new("long", "ask", ASK, "scope");
    let mut person = Person::start(&project, "ask");
    person.wait_for("area, written to SCOPE.md");
    person.type_text(&format!("{}\n", "a".repeat(2049)));
    person.wait_for("cannot be used");
    person.wait_for_nth("area, written to SCOPE.md", 2);
    person.type_text(&format!("{}\n", "b".repeat(2048)));
    person.wait_for("limit, written to LIMIT.md");
    person.type_text("x\n");
    let status = person.finish();
    assert_eq!(status.code(), Some(0), "{}", person.screen());
    assert_eq!(
        project.read("SCOPE.md"),
        Some(format!("{}\n", "b".repeat(2048)))
    );
}

#[test]
fn an_answer_with_wide_characters_is_written_as_typed() {
    let project = Project::new("wide", "ask", ASK, "scope");
    let mut person = Person::start(&project, "ask");
    person.wait_for("area, written to SCOPE.md");
    person.type_text("caf\u{e9} \u{2615} \u{65e5}\u{672c}\n");
    person.wait_for("limit, written to LIMIT.md");
    person.type_text("x\n");
    let status = person.finish();
    assert_eq!(status.code(), Some(0), "{}", person.screen());
    assert_eq!(
        project.read("SCOPE.md").as_deref(),
        Some("caf\u{e9} \u{2615} \u{65e5}\u{672c}\n")
    );
}

#[test]
fn a_line_the_terminal_cut_is_refused_and_not_written() {
    let project = Project::new("cut", "ask", ASK, "scope");
    let mut person = Person::start(&project, "ask");
    person.wait_for("area, written to SCOPE.md");
    // 2000 characters of 3 bytes are 6000 bytes, and the terminal keeps 4095 of them.
    person.type_text(&format!("{}\n", "\u{65e5}".repeat(2000)));
    person.wait_for("cannot be used");
    person.wait_for_nth("area, written to SCOPE.md", 2);
    person.type_text("short\n");
    person.wait_for("limit, written to LIMIT.md");
    person.type_text("x\n");
    let status = person.finish();
    assert_eq!(status.code(), Some(0), "{}", person.screen());
    assert_eq!(project.read("SCOPE.md").as_deref(), Some("short\n"));
}

#[test]
fn the_end_of_input_after_the_first_of_two_answers_writes_no_file_and_needs_a_person() {
    let project = Project::new("eof", "ask", ASK, "scope");
    let mut person = Person::start(&project, "ask");
    person.wait_for("area, written to SCOPE.md");
    person.type_text("the cli\n");
    person.wait_for("limit, written to LIMIT.md");
    // Ctrl-D on an empty line is the end of input.
    person.type_text("\u{4}");
    let status = person.finish();
    assert_eq!(status.code(), Some(1), "{}", person.screen());
    assert!(project.state().contains("NEEDS_PERSON"));
    assert!(project.read("SCOPE.md").is_none());
    assert!(project.read("LIMIT.md").is_none());
}

// --- The ends of a wait --------------------------------------------------------------------------------------------

#[test]
fn flow_stop_ends_the_wait_within_a_second_while_a_prompt_is_open() {
    let project = Project::new("stop", "review", REVIEW, "approve");
    let mut person = Person::start(&project, "review");
    person.wait_for("approve or reject?");
    let run_id = project.run_id();
    let stopped = project
        .command(&["flow", "stop", &run_id])
        .stdin(Stdio::null())
        .output()
        .expect("spawn konductor");
    assert_eq!(stopped.status.code(), Some(0), "{stopped:?}");
    let status = person
        .finish_within(Duration::from_secs(1))
        .unwrap_or_else(|| panic!("the wait went on after a stop: {:?}", person.screen()));
    assert_eq!(status.code(), Some(1), "{}", person.screen());
    assert!(project.state().contains("STOPPED"));
    assert!(project.read("NOTE.md").is_none());
}

#[test]
fn a_terminate_signal_at_a_prompt_ends_the_run_as_a_failed_session() {
    let project = Project::new("term", "review", REVIEW, "approve");
    let mut person = Person::start(&project, "review");
    person.wait_for("approve or reject?");
    let pid = rustix::process::Pid::from_child(&person.child);
    rustix::process::kill_process(pid, rustix::process::Signal::TERM).expect("kill");
    let status = person.finish();
    assert_eq!(status.code(), Some(1), "{}", person.screen());
    assert!(project.state().contains("SESSION_FAILED"));
}

/// A signal during an agent stage of a run with a gate ends the run too: the handler is installed for the prompt, so the
/// fake harness has to end its sessions when the flag is set.
#[test]
fn a_terminate_signal_during_an_agent_stage_of_a_run_with_a_gate_ends_the_run() {
    const TEXT: &str = "format: konductor/1
version: 0.1.0
name: review
intent:
  outcome: Get the change approved.
stages:
  - name: ship
    agent: k-developer
    prompt: Ship it.
  - name: approve
    human_review: Read the change and decide.
";
    let project = Project::new("term-agent", "review", TEXT, "approve");
    let pipe = project.root.join("hold");
    let made = Command::new("mkfifo").arg(&pipe).status().expect("mkfifo");
    assert!(made.success());
    project.write(
        "script.json",
        &format!(
            r#"{{"stages": {{"ship": {{"reply": "{SUCCESS}", "wait_for": "{}"}}, "approve": {{"defer": true}}}}}}"#,
            pipe.display()
        ),
    );
    let mut person = Person::start(&project, "review");
    project.run_id();
    std::thread::sleep(Duration::from_millis(1000));
    let pid = rustix::process::Pid::from_child(&person.child);
    rustix::process::kill_process(pid, rustix::process::Signal::TERM).expect("kill");
    let status = person.finish();
    assert_eq!(status.code(), Some(1), "{}", person.screen());
    assert!(project.state().contains("SESSION_FAILED"));
}

// --- No terminal ---------------------------------------------------------------------------------------------------

#[test]
fn a_run_with_no_terminal_exits_64_and_names_the_first_gate() {
    let project = Project::new("none", "ask", ASK, "scope");
    // An agent that Claude Code can see, so that the refusal is the one for the gate.
    project.write(
        ".claude/agents/k-developer.md",
        "---\nname: k-developer\ndescription: d\ntools: Read\n---\nBody\n",
    );
    // A `claude` that is on `PATH`, so that the refusal is the one for the gate and not for a missing program.
    let bin_dir = project.root.join("fake-bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    let claude = bin_dir.join("claude");
    std::fs::write(&claude, "#!/bin/sh\nexit 0\n").unwrap();
    std::fs::set_permissions(&claude, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let hash = project.trust_hash("ask");
    let output = project
        .command(&[
            "flow",
            "run",
            "ask",
            "--harness",
            "claude",
            "--goal",
            "g",
            "--trust",
            &hash,
        ])
        .env("PATH", &bin_dir)
        .stdin(Stdio::null())
        .output()
        .expect("spawn konductor");
    assert_eq!(output.status.code(), Some(64), "{output:?}");
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(
        error.contains("The stage scope waits for a person"),
        "{error}"
    );
    assert!(!Path::new(&project.root).join(".konductor/runs").exists());
}
