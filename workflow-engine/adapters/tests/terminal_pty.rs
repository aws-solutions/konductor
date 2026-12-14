// SPDX-License-Identifier: Apache-2.0
//! `StdTerminal` against a real pseudo terminal.
//!
//! Each case runs in a child process: this test binary again, started with the slave end of a new pseudo terminal as
//! its standard input and standard error, and made the controlling terminal of its own session. The parent plays the
//! person: it types on the master end and reads what the child shows. A child is needed because `StdTerminal` talks
//! to file descriptors 0 and 2 of its process, and because the check that the process is in the foreground group
//! needs a controlling terminal that the test harness does not have.
#![cfg(target_os = "linux")]

use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rustix::event::{poll, PollFd, PollFlags, Timespec};
use rustix::fs::{open, Mode, OFlags};
use rustix::pty::{grantpt, openpt, ptsname, unlockpt, OpenptFlags};
use rustix::termios::{tcgetattr, tcsetattr, tcsetpgrp, LocalModes, OptionalActions};
use workflow_adapters::StdTerminal;
use workflow_core::ports::Terminal;

/// Names the scenario that the child runs. Without it the `child` test below does nothing.
const SCENARIO: &str = "KONDUCTOR_TERMINAL_PTY_SCENARIO";
const QUESTION: &str = "Trust 'plan' (8bb804da)? [y/N] ";
/// How long a read of the child or of the terminal waits before the test gives up.
const PATIENCE: Duration = Duration::from_secs(20);

// --- the child ------------------------------------------------------------------------------------------------

/// Becomes the leader of a new session with the terminal on standard input as its controlling terminal, like a
/// command that was started in a shell.
fn take_the_terminal() {
    rustix::process::setsid().expect("setsid");
    rustix::process::ioctl_tiocsctty(rustix::stdio::stdin()).expect("controlling terminal");
}

fn say(key: &str, value: impl std::fmt::Debug) {
    println!("RESULT {key}={value:?}");
}

fn turn_off_line_mode() {
    let stdin = rustix::stdio::stdin();
    let mut modes = tcgetattr(stdin).expect("tcgetattr");
    modes.local_modes.remove(LocalModes::ICANON);
    tcsetattr(stdin, OptionalActions::Now, &modes).expect("tcsetattr");
}

/// Not a test of its own: the parent tests start this binary with `SCENARIO` set, and this runs the scenario.
#[test]
fn child() {
    let Ok(scenario) = std::env::var(SCENARIO) else {
        return;
    };
    // A session leader gets a hangup when its terminal closes, which would end the child that is to see the close.
    if scenario != "within_closed" {
        take_the_terminal();
    }
    let mut terminal = StdTerminal;
    match scenario.as_str() {
        // The question as `confirmed_with` puts it: show, drop what waits, read.
        "ask" => {
            say("available", terminal.is_available());
            terminal.show("The summary.\n", QUESTION);
            terminal.discard_pending_input();
            say("answer", terminal.read_answer());
        }
        "available" => {
            say("available", terminal.is_available());
            say("why", terminal.why_unavailable());
        }
        "raw" => {
            turn_off_line_mode();
            say("available", terminal.is_available());
            say("why", terminal.why_unavailable());
        }
        // This process is in a group that is not the foreground group of its terminal.
        "background" => {
            let mut other = Command::new("sleep")
                .arg("30")
                .process_group(0)
                .spawn()
                .expect("sleep");
            tcsetpgrp(
                rustix::stdio::stdin(),
                rustix::process::Pid::from_child(&other),
            )
            .expect("tcsetpgrp");
            say("available", terminal.is_available());
            say("why", terminal.why_unavailable());
            let _ = other.kill();
            let _ = other.wait();
        }
        // The terminal is switched to raw mode, where a read returns every queued line at once.
        "two" => {
            turn_off_line_mode();
            say("ready", true);
            say("first", terminal.read_answer());
            say("second", terminal.read_answer());
        }
        // The question with a limit: show, drop what waits, wait for the line for 1.5 seconds.
        "within_silent" => {
            terminal.show("The summary.\n", QUESTION);
            terminal.discard_pending_input();
            let stop = AtomicBool::new(false);
            let started = Instant::now();
            say(
                "reply",
                terminal.read_answer_within(Duration::from_millis(1500), &stop),
            );
            say(
                "waited_long_enough",
                started.elapsed() >= Duration::from_millis(1400),
            );
        }
        "within_answered" => {
            terminal.show("The summary.\n", QUESTION);
            terminal.discard_pending_input();
            let stop = AtomicBool::new(false);
            say(
                "reply",
                terminal.read_answer_within(Duration::from_secs(20), &stop),
            );
        }
        // The stop flag is raised 600 ms in, and the wait ends long before its limit.
        "within_stopped" => {
            terminal.show("The summary.\n", QUESTION);
            terminal.discard_pending_input();
            let stop = Arc::new(AtomicBool::new(false));
            let raise = Arc::clone(&stop);
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(600));
                raise.store(true, Ordering::SeqCst);
            });
            let started = Instant::now();
            say(
                "reply",
                terminal.read_answer_within(Duration::from_secs(20), &stop),
            );
            say("quick", started.elapsed() < Duration::from_secs(10));
        }
        // The person's side of the terminal is closed while the child waits.
        "within_closed" => {
            let stop = AtomicBool::new(false);
            say("ready", true);
            say(
                "reply",
                terminal.read_answer_within(Duration::from_secs(20), &stop),
            );
        }
        other => panic!("no scenario {other}"),
    }
}

// --- the parent -----------------------------------------------------------------------------------------------

/// What a read of a pipe or a terminal gave.
enum Chunk {
    Bytes(Vec<u8>),
    /// The other end is closed.
    End,
    TimedOut,
}

fn read_within(fd: impl AsFd, patience: Duration) -> Chunk {
    let timeout = Timespec::try_from(patience).expect("timeout");
    let mut fds = [PollFd::new(&fd, PollFlags::IN)];
    match poll(&mut fds, Some(&timeout)) {
        Ok(0) => return Chunk::TimedOut,
        Ok(_) => {}
        Err(_) => return Chunk::End,
    }
    let mut buffer = [0u8; 4096];
    match rustix::io::read(&fd, &mut buffer) {
        Ok(0) | Err(_) => Chunk::End,
        Ok(count) => Chunk::Bytes(buffer[..count].to_vec()),
    }
}

/// A child with a new pseudo terminal, and the person's side of it.
struct Session {
    master: OwnedFd,
    slave: Option<OwnedFd>,
    child: Option<Child>,
    stdout: Option<ChildStdout>,
    /// What the child wrote to its standard output, not yet split into lines.
    said: String,
    /// What the child showed on the terminal.
    shown: String,
    /// The master of a second terminal, when the child's standard error is on one.
    spare: Option<OwnedFd>,
}

impl Session {
    fn new() -> Session {
        let master =
            openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY | OpenptFlags::CLOEXEC).expect("openpt");
        grantpt(&master).expect("grantpt");
        unlockpt(&master).expect("unlockpt");
        let name = ptsname(&master, Vec::new()).expect("ptsname");
        let slave = open(name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty()).expect("slave");
        Session {
            master,
            slave: Some(slave),
            child: None,
            stdout: None,
            said: String::new(),
            shown: String::new(),
            spare: None,
        }
    }

    /// Reads what the child shows for `patience` more.
    fn show_for(&mut self, patience: Duration) {
        let deadline = Instant::now() + patience;
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match read_within(&self.master, left.min(Duration::from_millis(100))) {
                Chunk::Bytes(bytes) => self.shown.push_str(&String::from_utf8_lossy(&bytes)),
                Chunk::End => std::thread::sleep(Duration::from_millis(20)),
                Chunk::TimedOut => {}
            }
        }
    }

    /// Types `text` now. Before `start` it waits in the input of the terminal.
    fn type_text(&self, text: &str) {
        let _ = rustix::io::write(&self.master, text.as_bytes());
    }

    fn start(&mut self, scenario: &str) {
        let slave = self.slave.take().expect("started once");
        let error = slave.try_clone().expect("dup");
        self.start_with_error_on(scenario, slave, error);
    }

    /// Starts the child with its standard input on one terminal and its standard error on another, as a command
    /// that was started with `2>/dev/pts/N` is.
    fn start_on_two_terminals(&mut self, scenario: &str) {
        let mut other = Session::new();
        let other_slave = other.slave.take().expect("a slave");
        // The master of the other terminal is kept open for as long as this session lives.
        self.spare = Some(other.master.try_clone().expect("dup"));
        let slave = self.slave.take().expect("started once");
        self.start_with_error_on(scenario, slave, other_slave);
    }

    fn start_with_error_on(&mut self, scenario: &str, input: OwnedFd, error: OwnedFd) {
        let mut command = Command::new(std::env::current_exe().expect("test binary"));
        command
            .args(["child", "--exact", "--nocapture", "--test-threads", "1"])
            .env(SCENARIO, scenario)
            .stdin(Stdio::from(input))
            .stderr(Stdio::from(error))
            .stdout(Stdio::piped());
        let mut child = command.spawn().expect("child");
        self.stdout = child.stdout.take();
        self.child = Some(child);
        // The command held the parent's copies of the slave end. With them gone, a child that exits closes the terminal.
        drop(command);
    }

    /// Reads what the child shows until `needle` is in it.
    fn wait_for_shown(&mut self, needle: &str) {
        let deadline = Instant::now() + PATIENCE;
        while !self.shown.contains(needle) {
            assert!(
                Instant::now() < deadline,
                "the child never showed {needle:?}: {:?}",
                self.shown
            );
            match read_within(&self.master, Duration::from_millis(200)) {
                Chunk::Bytes(bytes) => self.shown.push_str(&String::from_utf8_lossy(&bytes)),
                Chunk::End => panic!("the terminal closed before {needle:?}: {:?}", self.shown),
                Chunk::TimedOut => {}
            }
        }
    }

    /// The value the child gave for `key`.
    fn result(&mut self, key: &str) -> String {
        let prefix = format!("RESULT {key}=");
        let deadline = Instant::now() + PATIENCE;
        loop {
            // The test harness may print its own words before the line, so the marker is looked for inside it, and a
            // line counts once its end has arrived.
            let found = self
                .said
                .split_inclusive('\n')
                .filter(|line| line.ends_with('\n'))
                .find_map(|line| {
                    line.split_once(prefix.as_str())
                        .map(|(_, value)| value.trim_end().to_string())
                });
            if let Some(value) = found {
                return value;
            }
            assert!(
                Instant::now() < deadline,
                "the child never said {key}: {:?}",
                self.said
            );
            let stdout = self.stdout.as_ref().expect("started");
            match read_within(stdout, Duration::from_millis(200)) {
                Chunk::Bytes(bytes) => self.said.push_str(&String::from_utf8_lossy(&bytes)),
                Chunk::End => panic!("the child ended before it said {key}: {:?}", self.said),
                Chunk::TimedOut => {}
            }
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(child) = &mut self.child {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// Waits for the question, lets `wait` pass, types `text_after` and gives the answer the child read.
fn answered(session: &mut Session, text_after: &str, wait: Duration) -> String {
    session.wait_for_shown(QUESTION);
    std::thread::sleep(wait);
    session.type_text(text_after);
    session.result("answer")
}

// --- the tests ------------------------------------------------------------------------------------------------

/// A person who does not answer is not waited for beyond the limit: the wait ends as a timeout, not as an answer.
#[test]
fn read_answer_within_times_out_on_a_silent_terminal() {
    let mut session = Session::new();
    session.start("within_silent");
    assert_eq!(session.result("reply"), "TimedOut");
    assert_eq!(session.result("waited_long_enough"), "true");
}

/// A line that arrives inside the limit is the answer.
#[test]
fn read_answer_within_returns_the_line_typed_inside_the_limit() {
    let mut session = Session::new();
    session.start("within_answered");
    session.wait_for_shown(QUESTION);
    std::thread::sleep(Duration::from_millis(700));
    session.type_text("y\n");
    assert_eq!(session.result("reply"), "Line(\"y\")");
}

/// A raised stop flag ends the wait at the next look at it, long before the limit.
#[test]
fn read_answer_within_returns_cancelled_when_the_stop_flag_is_raised() {
    let mut session = Session::new();
    session.start("within_stopped");
    assert_eq!(session.result("reply"), "Cancelled");
    assert_eq!(session.result("quick"), "true");
}

/// A terminal that the person closes is an end of input, not a wait for the whole limit.
#[test]
fn read_answer_within_reports_the_end_when_the_terminal_is_closed() {
    let mut session = Session::new();
    session.start("within_closed");
    assert_eq!(session.result("ready"), "true");
    // Dropping the master closes the person's side.
    let replaced = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY).expect("openpt");
    drop(std::mem::replace(&mut session.master, replaced));
    assert_eq!(session.result("reply"), "End");
}

/// The control for the next tests: a terminal in line mode, in the foreground of its session, can be asked.
#[test]
fn a_terminal_in_line_mode_in_the_foreground_is_available() {
    let mut session = Session::new();
    session.start("available");
    assert_eq!(session.result("available"), "true");
    assert_eq!(session.result("why"), "None");
}

/// A command whose standard error is another terminal than its input shows the question where the person at the
/// input does not look, so it is not asked.
#[test]
fn an_input_and_an_output_on_different_terminals_are_not_asked() {
    let mut session = Session::new();
    session.start_on_two_terminals("available");
    assert_eq!(session.result("available"), "false");
    assert_eq!(
        session.result("why"),
        "Some(\"the input and the output are not the same terminal\")"
    );
}

/// A terminal that returns every queued byte at once has no lines, so it is not asked, whatever is queued.
#[test]
fn a_tty_with_icanon_off_is_not_asked() {
    let mut session = Session::new();
    session.type_text("n\ny\n");
    session.start("raw");
    assert_eq!(session.result("available"), "false");
    assert_eq!(
        session.result("why"),
        "Some(\"the terminal is not in line mode\")"
    );
}

/// A process that is not in the foreground group of its terminal cannot clear the queue or read from it.
#[test]
fn a_process_in_a_background_group_is_not_asked() {
    let mut session = Session::new();
    session.start("background");
    assert_eq!(session.result("available"), "false");
    assert_eq!(
        session.result("why"),
        "Some(\"this command is not in the foreground of its terminal\")"
    );
}

#[test]
fn a_y_typed_before_the_question_does_not_confirm() {
    let mut session = Session::new();
    session.type_text("y\n");
    session.start("ask");
    assert_eq!(session.result("available"), "true");
    // The `n` comes after the drop has ended. The answer is the `n`, so the `y` that was waiting was dropped.
    let answer = answered(&mut session, "n\n", Duration::from_millis(900));
    assert_eq!(answer, "Some(\"n\")");
    // The first flush took the `y`, so the drain had nothing to drop and says nothing. Without that flush the drain
    // would have read it and said that it was ignored.
    session.show_for(Duration::from_millis(300));
    assert!(!session.shown.contains("ignored"), "{:?}", session.shown);
}

/// The drain window: an answer that comes 100 ms after the question is ignored, and the person types it again.
#[test]
fn a_y_written_100_ms_after_the_question_is_ignored() {
    let mut session = Session::new();
    session.start("ask");
    session.wait_for_shown(QUESTION);
    std::thread::sleep(Duration::from_millis(100));
    session.type_text("y\n");
    std::thread::sleep(Duration::from_millis(800));
    session.type_text("n\n");
    assert_eq!(session.result("answer"), "Some(\"n\")");
}

#[test]
fn an_answer_typed_after_the_drain_window_is_read() {
    let mut session = Session::new();
    session.start("ask");
    let answer = answered(&mut session, "yes\n", Duration::from_millis(900));
    assert_eq!(answer, "Some(\"yes\")");
    // Nothing was typed in the window, so nothing says that something was dropped.
    session.show_for(Duration::from_millis(300));
    assert!(!session.shown.contains("ignored"), "{:?}", session.shown);
}

/// A `y` and Enter that come inside the window are dropped, and the person is told that the input is open now.
#[test]
fn an_answer_inside_the_window_is_dropped_and_the_person_is_told() {
    let mut session = Session::new();
    session.start("ask");
    session.wait_for_shown(QUESTION);
    std::thread::sleep(Duration::from_millis(200));
    session.type_text("y\n");
    session.wait_for_shown("ignored");
    session.type_text("n\n");
    assert_eq!(session.result("answer"), "Some(\"n\")");
}

/// A `y` typed without Enter inside the window is not a line yet, so the drain cannot read it. The second flush drops
/// it, and the Enter that follows is an empty answer, which is a no.
#[test]
fn a_y_without_enter_inside_the_window_is_dropped_by_the_second_flush() {
    let mut session = Session::new();
    session.start("ask");
    session.wait_for_shown(QUESTION);
    std::thread::sleep(Duration::from_millis(200));
    session.type_text("y");
    std::thread::sleep(Duration::from_millis(700));
    session.type_text("\n");
    assert_eq!(session.result("answer"), "Some(\"\")");
}

/// A `y` typed without Enter before the question is dropped too, so the Enter that follows is an empty answer.
#[test]
fn a_y_without_enter_before_the_question_does_not_confirm() {
    let mut session = Session::new();
    session.type_text("y");
    session.start("ask");
    let answer = answered(&mut session, "\n", Duration::from_millis(900));
    assert_eq!(answer, "Some(\"\")");
}

#[test]
fn the_summary_and_the_question_are_shown_on_the_terminal() {
    let mut session = Session::new();
    session.start("ask");
    session.wait_for_shown(QUESTION);
    // The terminal turns a line feed into a carriage return and a line feed.
    assert!(
        session.shown.contains("The summary.\r\n"),
        "{:?}",
        session.shown
    );
}

/// The answer is read from file descriptor 0 into a buffer of the call. A terminal that is switched to raw mode hands
/// over two typed lines in one read. The second is not kept for the next question, so the next question reads what
/// is typed for it. `std::io::stdin()` would keep the second line in a buffer of the process and give it back.
#[test]
fn the_answer_is_read_from_fd_0_and_leaves_nothing_behind() {
    let mut session = Session::new();
    session.start("two");
    session.result("ready");
    session.type_text("n\ny\n");
    assert_eq!(session.result("first"), "Some(\"n\")");
    std::thread::sleep(Duration::from_millis(300));
    session.type_text("q\n");
    assert_eq!(session.result("second"), "Some(\"q\")");
}
