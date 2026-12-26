// SPDX-License-Identifier: Apache-2.0
//! The process launcher, the `kiro-cli` harness and the orphan sweep, on fake executables: small shell scripts that
//! print a scripted reply, exit with a status, hang, or start a child. No test here starts a real Kiro CLI.

#![cfg(unix)]

mod common;

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{NoFiles, TempDir};
use workflow_adapters::process::current_owner;
use workflow_adapters::stop::StopCheck;
use workflow_adapters::{
    config_folders, scan_repo_config, FileAgentCatalog, FileRunLock, FileRunStore, FileSource,
    InstalledFiles, KiroEngine, KiroHarness, SimulatedClock, SystemLauncher, TimeoutFlavor,
    NO_TIMEOUT_WARNING,
};
use workflow_core::checks::Project;
use workflow_core::events::{ConsoleTap, ConsoleTaps};
use workflow_core::limits::{MAX_PROMPT_BYTES, MAX_SESSION_OUTPUT_BYTES, MAX_SESSION_STDERR_BYTES};
use workflow_core::ports::{
    GroupState, Harness, Launch, LaunchEnd, Launched, ProcessGroup, ProcessLauncher, RunLock,
    RunStore, Session, SessionEnd,
};
use workflow_core::run::{Run, RunStatus, StageStatus};
use workflow_core::runner::{execute, prepare, start, GuardedHarness, SweepResult, SweptGroup};
use workflow_core::{check_text, Reason};

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}";

/// Tests that take the workspace lock or start a process run one at a time. A child process holds a copy of every
/// open file of this test binary from its fork to its exec, and so for that moment any lock another test thread has
/// just given back still looks held.
fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Writes an executable shell script. `body` runs under `/bin/sh`.
fn exe(dir: &TempDir, name: &str, body: &str) -> PathBuf {
    let path = dir.write(name, format!("#!/bin/sh\n{body}\n").as_bytes());
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    path
}

/// Launches `program`, trying again if the system says the file is busy. A script that was just written can be held
/// open for a moment by a child that another test thread has forked.
fn launch(
    launcher: &mut SystemLauncher,
    program: &Path,
    args: &[&str],
    cwd: &Path,
    time_limit_ms: u64,
    started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
) -> Launched {
    let args: Vec<String> = args.iter().map(|a| (*a).to_string()).collect();
    for _ in 0..20 {
        let launched = launcher.launch(
            &Launch {
                program: program.to_str().unwrap(),
                args: &args,
                cwd: cwd.to_str().unwrap(),
                time_limit_ms,
                keep_output_bytes: MAX_SESSION_OUTPUT_BYTES,
                keep_head_bytes: 0,
                merge_errors: false,
                input: None,
            },
            started,
        );
        match &launched.end {
            LaunchEnd::NotStarted(why) if why.contains("busy") => {
                std::thread::sleep(Duration::from_millis(50));
            }
            _ => return launched,
        }
    }
    panic!("the script stayed busy");
}

/// Whether a process still runs. A zombie that nobody has reaped yet does not count.
fn alive(pid: u32) -> bool {
    let output = Command::new("/bin/ps")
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

// --- the launcher ---------------------------------------------------------------------------------------------------

#[test]
fn the_reply_is_read_from_stdout_and_the_exit_status_is_given() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-reply");
    let program = exe(
        &dir,
        "reply",
        &format!("echo 'thinking'; echo '{SUCCESS}'; echo 'to stderr' >&2; exit 3"),
    );
    let mut group = None;
    let launched = launch(
        &mut SystemLauncher::new(),
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |g| {
            group = Some(g.clone());
            Ok(())
        },
    );
    assert_eq!(launched.end, LaunchEnd::Exited(3));
    assert_eq!(launched.output, format!("thinking\n{SUCCESS}\n"));
    // Standard error is kept apart from the reply.
    assert_eq!(launched.errors, "to stderr\n");
    assert!(!launched.output_cut && !launched.errors_cut);
    // The group was reported while the program ran, and it is the program's own group.
    assert!(group.is_some_and(|g| g.pgid > 1 && !g.started.is_empty()));
}

#[test]
fn the_launcher_gives_back_the_head_of_standard_output_only_when_asked() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-head");
    let program = exe(
        &dir,
        "long",
        "echo 0123456789; echo abcdefghij; echo KLMNOPQRST",
    );
    for (keep_head_bytes, head) in [
        (0, ""),
        (5, "01234"),
        (200, "0123456789\nabcdefghij\nKLMNOPQRST\n"),
    ] {
        let mut launcher = SystemLauncher::new();
        let mut launched = launcher.launch(
            &Launch {
                program: program.to_str().unwrap(),
                args: &[],
                cwd: dir.path().to_str().unwrap(),
                time_limit_ms: 60_000,
                keep_output_bytes: 12,
                keep_head_bytes,
                merge_errors: false,
                input: None,
            },
            &mut |_| Ok(()),
        );
        // A script that was just written can be busy for a moment.
        for _ in 0..20 {
            if !matches!(&launched.end, LaunchEnd::NotStarted(why) if why.contains("busy")) {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
            launched = launcher.launch(
                &Launch {
                    program: program.to_str().unwrap(),
                    args: &[],
                    cwd: dir.path().to_str().unwrap(),
                    time_limit_ms: 60_000,
                    keep_output_bytes: 12,
                    keep_head_bytes,
                    merge_errors: false,
                    input: None,
                },
                &mut |_| Ok(()),
            );
        }
        assert_eq!(launched.end, LaunchEnd::Exited(0));
        assert_eq!(launched.head, head, "keep_head_bytes {keep_head_bytes}");
        // The tail keeps only the end, whatever the head holds.
        assert_eq!(launched.output, "\nKLMNOPQRST\n");
    }
}

#[test]
fn a_program_that_was_ended_by_a_signal_has_the_status_a_shell_reports() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-signal");
    let program = exe(&dir, "killed", "kill -KILL $$");
    let launched = launch(
        &mut SystemLauncher::new(),
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |_| Ok(()),
    );
    assert_eq!(launched.end, LaunchEnd::Exited(137));
}

#[test]
fn a_program_that_cannot_start_is_not_started_and_nothing_is_recorded() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-missing");
    let mut called = false;
    let launched = SystemLauncher::new().launch(
        &Launch {
            program: dir.path().join("no-such-program").to_str().unwrap(),
            args: &[],
            cwd: dir.path().to_str().unwrap(),
            time_limit_ms: 1000,
            keep_output_bytes: 100,
            keep_head_bytes: 0,
            merge_errors: false,
            input: None,
        },
        &mut |_| {
            called = true;
            Ok(())
        },
    );
    assert!(
        matches!(launched.end, LaunchEnd::NotStarted(_)),
        "{launched:?}"
    );
    assert!(!called);
}

#[test]
fn the_program_starts_in_the_folder_it_is_given_with_no_standard_input() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-cwd");
    let program = exe(&dir, "where", "pwd; cat | wc -c");
    let work = dir.mkdir("work");
    let launched = launch(
        &mut SystemLauncher::new(),
        &program,
        &[],
        &work,
        60_000,
        &mut |_| Ok(()),
    );
    let canonical = fs::canonicalize(&work).unwrap();
    assert_eq!(
        launched.output.lines().next().map(Path::new),
        Some(canonical.as_path())
    );
    assert_eq!(launched.output.lines().nth(1).map(str::trim), Some("0"));
}

#[test]
fn a_hung_session_is_stopped_with_its_whole_group_after_the_grace_period() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-hung");
    // Both the script and its child ignore the terminate signal, so only the kill ends them.
    let program = exe(
        &dir,
        "hang",
        &format!(
            "trap '' TERM\necho $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
            dir.path().display()
        ),
    );
    let (limit_ms, grace_ms) = (300, 400);
    let begun = Instant::now();
    let launched = launch(
        &mut SystemLauncher::with_grace_ms(grace_ms),
        &program,
        &[],
        dir.path(),
        limit_ms,
        &mut |_| Ok(()),
    );
    let took = begun.elapsed();
    assert_eq!(launched.end, LaunchEnd::TimedOut);
    assert!(
        took >= Duration::from_millis(limit_ms + grace_ms),
        "{took:?}"
    );
    assert!(took < Duration::from_secs(10), "{took:?}");
    assert!(!alive(read_pid(&dir.path().join("leader"))));
    assert!(!alive(read_pid(&dir.path().join("child"))));
}

#[test]
fn a_group_that_cannot_be_recorded_is_stopped_and_the_program_is_not_started() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-unrecorded");
    let program = exe(
        &dir,
        "hang",
        &format!(
            "echo $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
            dir.path().display()
        ),
    );
    let begun = Instant::now();
    let launched = launch(
        &mut SystemLauncher::with_grace_ms(2_000),
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |_| Err("disk full".to_string()),
    );
    match &launched.end {
        LaunchEnd::NotStarted(why) => assert!(why.contains("disk full"), "{why}"),
        other => panic!("{other:?}"),
    }
    assert!(begun.elapsed() < Duration::from_secs(10));
    // The script may be stopped before it writes its pids. When it did write them, nothing of it is left.
    for name in ["leader", "child"] {
        if let Ok(text) = fs::read_to_string(dir.path().join(name)) {
            if let Ok(pid) = text.trim().parse() {
                assert!(!alive(pid), "{name}");
            }
        }
    }
}

#[test]
fn an_interrupt_ends_the_session_group_and_a_later_launch_starts_nothing() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-interrupt");
    let program = exe(
        &dir,
        "hang",
        &format!(
            "echo $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
            dir.path().display()
        ),
    );
    let flag = Arc::new(AtomicBool::new(false));
    let mut launcher = SystemLauncher::with_grace_ms(2_000).with_interrupt(Arc::clone(&flag));
    // Set the flag once the session is running, as a signal handler would.
    let setter = {
        let (flag, leader, child) = (
            Arc::clone(&flag),
            dir.path().join("leader"),
            dir.path().join("child"),
        );
        std::thread::spawn(move || {
            for _ in 0..500 {
                if leader.is_file() && child.is_file() {
                    flag.store(true, Ordering::SeqCst);
                    return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            // Never leave the launcher waiting for 60 seconds.
            flag.store(true, Ordering::SeqCst);
        })
    };
    let begun = Instant::now();
    let launched = launch(
        &mut launcher,
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |_| Ok(()),
    );
    setter.join().unwrap();
    assert_eq!(launched.end, LaunchEnd::Interrupted);
    assert!(begun.elapsed() < Duration::from_secs(15));
    assert!(!alive(read_pid(&dir.path().join("leader"))));
    assert!(!alive(read_pid(&dir.path().join("child"))));

    // The flag stays set, so the next session is not started at all.
    let marker = dir.path().join("ran");
    let second = exe(
        &dir,
        "second",
        &format!("echo ran > '{}'", marker.display()),
    );
    let launched = launch(&mut launcher, &second, &[], dir.path(), 60_000, &mut |_| {
        panic!("no group is recorded for a session that does not start")
    });
    assert_eq!(launched.end, LaunchEnd::Interrupted);
    assert!(!marker.exists());
}

/// A launcher that looks for a stop every 10 ms, with the check `look`.
fn stopping(look: impl Fn() -> bool + Send + Sync + 'static) -> SystemLauncher {
    SystemLauncher::with_grace_ms(2_000)
        .with_stop_check(StopCheck::new(look))
        .with_stop_poll(Duration::from_millis(10))
}

#[test]
fn a_stop_ends_the_session_group_and_a_later_launch_starts_nothing() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-stop");
    let program = exe(
        &dir,
        "hang",
        &format!(
            "echo $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
            dir.path().display()
        ),
    );
    let requested = Arc::new(AtomicBool::new(false));
    let mut launcher = {
        let requested = Arc::clone(&requested);
        stopping(move || requested.load(Ordering::SeqCst))
    };
    // Ask for the stop once the session is running, as a marker made by another process would.
    let setter = {
        let (requested, leader, child) = (
            Arc::clone(&requested),
            dir.path().join("leader"),
            dir.path().join("child"),
        );
        std::thread::spawn(move || {
            for _ in 0..500 {
                if leader.is_file() && child.is_file() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            requested.store(true, Ordering::SeqCst);
        })
    };
    let begun = Instant::now();
    let launched = launch(
        &mut launcher,
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |_| Ok(()),
    );
    setter.join().unwrap();
    assert_eq!(launched.end, LaunchEnd::Stopped);
    assert!(begun.elapsed() < Duration::from_secs(15));
    assert!(!alive(read_pid(&dir.path().join("leader"))));
    assert!(!alive(read_pid(&dir.path().join("child"))));

    // The request stays, so the next session is not started at all.
    let marker = dir.path().join("ran");
    let second = exe(
        &dir,
        "second",
        &format!("echo ran > '{}'", marker.display()),
    );
    let launched = launch(&mut launcher, &second, &[], dir.path(), 60_000, &mut |_| {
        panic!("no group is recorded for a session that does not start")
    });
    assert_eq!(launched.end, LaunchEnd::Stopped);
    assert!(!marker.exists());
}

#[test]
fn the_stop_check_is_looked_at_once_at_the_start_and_once_at_the_first_turn_and_then_at_its_poll() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-stop-rate");
    let fifo = dir.path().join("hold");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    let program = exe(&dir, "wait", &format!("read line < '{}'", fifo.display()));
    let looks = Arc::new(AtomicUsize::new(0));
    // One look an hour: only the first turn of the wait looks, and no later one does.
    let mut launcher = {
        let looks = Arc::clone(&looks);
        SystemLauncher::with_grace_ms(2_000)
            .with_stop_check(StopCheck::new(move || {
                looks.fetch_add(1, Ordering::SeqCst);
                false
            }))
            .with_stop_poll(Duration::from_secs(3600))
    };
    let releaser = {
        let (looks, fifo) = (Arc::clone(&looks), fifo.clone());
        std::thread::spawn(move || {
            // The start looks once and the first turn of the wait looks once.
            for _ in 0..500 {
                if looks.load(Ordering::SeqCst) >= 2 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            // Many turns of the wait pass, and none of them looks again.
            std::thread::sleep(Duration::from_millis(200));
            let seen = looks.load(Ordering::SeqCst);
            let _ = fs::write(&fifo, b"go\n");
            seen
        })
    };
    let launched = launch(
        &mut launcher,
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |_| Ok(()),
    );
    assert_eq!(launched.end, LaunchEnd::Exited(0));
    assert_eq!(releaser.join().unwrap(), 2);
}

#[test]
fn a_stop_beats_the_deadline_in_the_real_loop() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-stop-deadline");
    let program = exe(&dir, "hang", "exec sleep 600");
    // A folder with no `timeout` program in it. Under `timeout` the program ends at its limit by itself and the loop's
    // own deadline is a grace period and two seconds later, so only without the guard is the deadline the limit.
    let no_timeout = TempDir::new("launch-stop-no-timeout");
    let looks = Arc::new(AtomicUsize::new(0));
    let mut launcher = {
        let looks = Arc::clone(&looks);
        SystemLauncher::with_grace_ms(10)
            .with_stop_check(StopCheck::new(move || {
                // The look of the start says no. The next look, at the first turn, is made before the deadline is
                // compared and takes long enough for a limit of 1 ms to pass, then says yes.
                if looks.fetch_add(1, Ordering::SeqCst) == 0 {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(30));
                true
            }))
            .with_stop_poll(Duration::from_millis(10))
            .with_timeout_search(no_timeout.path())
    };
    assert!(
        !launcher.guards_limit(),
        "the launcher found a timeout program"
    );
    let launched = launch(&mut launcher, &program, &[], dir.path(), 1, &mut |_| Ok(()));
    assert_eq!(launched.end, LaunchEnd::Stopped);
}

#[test]
fn a_stop_that_comes_with_an_interrupt_is_an_interrupt() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-stop-interrupt");
    let marker = dir.path().join("ran");
    let program = exe(
        &dir,
        "second",
        &format!("echo ran > '{}'", marker.display()),
    );
    let mut launcher = stopping(|| true).with_interrupt(Arc::new(AtomicBool::new(true)));
    let launched = launch(
        &mut launcher,
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |_| panic!("no group is recorded for a session that does not start"),
    );
    assert_eq!(launched.end, LaunchEnd::Interrupted);
    assert!(!marker.exists());
}

#[test]
fn standard_error_keeps_only_its_last_4_kib() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-stderr");
    let program = exe(
        &dir,
        "noisy",
        "yes 0123456789abcdef | head -c 1048576 >&2\necho >&2\necho THE-END >&2\nexit 1",
    );
    let launched = launch(
        &mut SystemLauncher::new(),
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |_| Ok(()),
    );
    assert_eq!(launched.end, LaunchEnd::Exited(1));
    assert_eq!(launched.output, "");
    assert!(launched.errors.len() <= MAX_SESSION_STDERR_BYTES);
    assert!(launched.errors.len() > MAX_SESSION_STDERR_BYTES - 64);
    assert!(launched.errors.ends_with("\nTHE-END\n"));
    assert!(launched.errors_cut && !launched.output_cut);
}

#[test]
fn a_session_that_stops_on_the_terminate_signal_is_not_killed() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-term");
    let program = exe(
        &dir,
        "polite",
        &format!(
            "trap 'echo got-term > \"{0}/term\"; exit 0' TERM\necho $$ > '{0}/leader'\nwhile :; do sleep 0.05; done",
            dir.path().display()
        ),
    );
    let launched = launch(
        &mut SystemLauncher::with_grace_ms(5_000),
        &program,
        &[],
        dir.path(),
        300,
        &mut |_| Ok(()),
    );
    assert_eq!(launched.end, LaunchEnd::TimedOut);
    assert_eq!(
        fs::read_to_string(dir.path().join("term")).unwrap().trim(),
        "got-term"
    );
}

#[test]
fn processes_a_finished_session_left_behind_are_ended_with_its_group() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-leftover");
    let program = exe(
        &dir,
        "leave",
        &format!(
            "sleep 600 &\necho $! > '{}/child'\necho done",
            dir.path().display()
        ),
    );
    let launched = launch(
        &mut SystemLauncher::with_grace_ms(2_000),
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |_| Ok(()),
    );
    assert_eq!(launched.end, LaunchEnd::Exited(0));
    assert_eq!(launched.output, "done\n");
    assert!(!alive(read_pid(&dir.path().join("child"))));
}

#[test]
fn output_beyond_the_limit_keeps_the_tail() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-tail");
    let program = exe(
        &dir,
        "flood",
        "yes 0123456789abcdef | head -c 3145728\necho\necho THE-END",
    );
    let launched = launch(
        &mut SystemLauncher::new(),
        &program,
        &[],
        dir.path(),
        60_000,
        &mut |_| Ok(()),
    );
    assert_eq!(launched.end, LaunchEnd::Exited(0));
    assert!(launched.output.len() <= MAX_SESSION_OUTPUT_BYTES);
    assert!(launched.output.len() > MAX_SESSION_OUTPUT_BYTES - 64);
    assert!(launched.output.ends_with("\nTHE-END\n"));
    assert!(launched.output_cut && !launched.errors_cut);
}

#[test]
fn a_prompt_at_the_cap_reaches_the_program_as_one_argument() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-argv");
    let program = exe(&dir, "count", "printf %s \"$1\" | wc -c; printf %s \"$#\"");
    let prompt = "x".repeat(MAX_PROMPT_BYTES);
    let launched = launch(
        &mut SystemLauncher::new(),
        &program,
        &[prompt.as_str()],
        dir.path(),
        60_000,
        &mut |_| Ok(()),
    );
    assert_eq!(launched.end, LaunchEnd::Exited(0));
    let mut lines = launched.output.lines();
    assert_eq!(
        lines.next().map(str::trim),
        Some(MAX_PROMPT_BYTES.to_string().as_str())
    );
    assert_eq!(lines.next(), Some("1"));
}

#[test]
fn a_session_does_not_hold_the_run_lock() {
    let _serial = one_at_a_time();
    let project = TempDir::new("launch-lock");
    let dir = TempDir::new("launch-lock-bin");
    FileRunStore::open(project.path()).unwrap();
    let mut lock = FileRunLock::new(project.path());
    let record = workflow_core::ports::LockRecord {
        owner: current_owner(),
        run_id: "20261105-1200-abcde".to_string(),
    };
    assert_eq!(
        lock.try_claim(&record).unwrap(),
        workflow_core::ports::Claim::Acquired
    );
    let program = exe(
        &dir,
        "hold",
        &format!(
            "echo $$ > '{0}/leader'\nwhile [ ! -e '{0}/go' ]; do sleep 0.05; done",
            dir.path().display()
        ),
    );
    let go = dir.path().join("go");
    let worker = {
        let (program, cwd) = (program.clone(), dir.path().to_path_buf());
        std::thread::spawn(move || {
            launch(
                &mut SystemLauncher::new(),
                &program,
                &[],
                &cwd,
                60_000,
                &mut |_| Ok(()),
            )
        })
    };
    // The session runs while this process gives the lock back. If it had inherited the lock file, the lock would
    // stay held until it ended.
    let leader = read_pid(&dir.path().join("leader"));
    assert!(alive(leader));
    lock.release();
    // A process that another test thread forks holds a copy of this lock for a moment, so a claim can fail once or
    // twice. A session that had inherited the lock would hold it until it ended, and the claim would never succeed.
    let mut other = FileRunLock::new(project.path());
    let mut claimed = other.try_claim(&record).unwrap();
    for _ in 0..50 {
        if claimed == workflow_core::ports::Claim::Acquired {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
        claimed = other.try_claim(&record).unwrap();
    }
    assert!(alive(leader), "the session ended before the check");
    fs::write(&go, "").unwrap();
    assert_eq!(worker.join().unwrap().end, LaunchEnd::Exited(0));
    assert_eq!(claimed, workflow_core::ports::Claim::Acquired);
}

// --- the group state and the sweep ---------------------------------------------------------------------------------

/// A leader in its own group that stays up until the returned guard is dropped, with the group as the launcher
/// records it. A thread reaps it once it ends, as the init process does for the session of a dead owner.
struct Orphan {
    group: ProcessGroup,
    reaper: Option<std::thread::JoinHandle<()>>,
}

impl Orphan {
    fn start() -> Orphan {
        let mut child = Command::new("/bin/sh")
            .args(["-c", "sleep 600 & wait"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .expect("start the leader");
        let pid = child.id();
        let group = SystemLauncher::identify(pid).expect("identify the leader");
        let reaper = std::thread::spawn(move || {
            let _ = child.wait();
        });
        Orphan {
            group,
            reaper: Some(reaper),
        }
    }

    fn end(mut self) {
        let _ = SystemLauncher::with_grace_ms(200).end_group(&self.group);
        if let Some(reaper) = self.reaper.take() {
            let _ = reaper.join();
        }
    }
}

#[test]
fn a_group_is_matched_by_its_start_time() {
    let _serial = one_at_a_time();
    let orphan = Orphan::start();
    let mut launcher = SystemLauncher::with_grace_ms(200);
    assert_eq!(launcher.group_state(&orphan.group), GroupState::Matches);
    let other_start = ProcessGroup {
        pgid: orphan.group.pgid,
        started: format!("{}x", orphan.group.started),
        deadline_ms: None,
        marker: None,
    };
    assert_eq!(launcher.group_state(&other_start), GroupState::Differs);
    let group = orphan.group.clone();
    orphan.end();
    assert_eq!(launcher.group_state(&group), GroupState::Gone);
}

#[test]
fn a_group_number_that_reaches_every_process_is_never_signalled() {
    let _serial = one_at_a_time();
    let mut launcher = SystemLauncher::with_grace_ms(100);
    for pgid in [0, 1] {
        let group = ProcessGroup {
            pgid,
            started: "x".to_string(),
            deadline_ms: None,
            marker: None,
        };
        assert!(matches!(
            launcher.group_state(&group),
            GroupState::Unknown(_)
        ));
        assert!(launcher.end_group(&group).is_err());
    }
}

fn two_stage_workflow() -> workflow_core::runner::Prepared {
    let text = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: one\n    agent: k-one\n  - name: two\n    agent: k-two\n";
    let project = TempDir::new("unused");
    let workflow = check_text("t", text, &FileSource::under(project.path()), None)
        .workflow
        .expect("valid");
    prepare(workflow, Some("Goal."), &BTreeMap::new()).expect("prepared")
}

/// Starts a run in `project` and leaves it `running` with a stage `running` and `group` recorded, as a killed owner
/// does. Gives its run id. The lock is released, as the kernel does for a dead owner.
fn abandoned_run(project: &Path, group: &ProcessGroup) -> String {
    let prepared = two_stage_workflow();
    let mut store = FileRunStore::open(project).unwrap();
    let mut lock = FileRunLock::new(project);
    let clock = SimulatedClock::default();
    let mut run = start(
        &prepared,
        "kiro-cli",
        current_owner(),
        &mut store,
        &mut lock,
        &clock,
        &mut SystemLauncher::new(),
    )
    .unwrap()
    .run;
    run.stages[0].status = StageStatus::Running;
    run.session_group = Some(group.clone());
    store.write_state(&run.run_id, &run.to_text()).unwrap();
    lock.release();
    run.run_id
}

fn read_run(project: &Path, run_id: &str) -> Run {
    let store = FileRunStore::open(project).unwrap();
    Run::from_text(&store.read_state(run_id).unwrap().unwrap()).unwrap()
}

/// Starts a new run over whatever `project` holds, and gives the groups its sweep found.
fn start_new_run(project: &Path, launcher: &mut SystemLauncher) -> Vec<SweptGroup> {
    let mut store = FileRunStore::open(project).unwrap();
    let mut lock = FileRunLock::new(project);
    let started = start(
        &two_stage_workflow(),
        "kiro-cli",
        current_owner(),
        &mut store,
        &mut lock,
        &SimulatedClock::default(),
        launcher,
    )
    .unwrap();
    lock.release();
    started.swept
}

#[test]
fn a_group_left_by_a_killed_owner_is_ended_before_the_old_run_reads_halted() {
    let _serial = one_at_a_time();
    let project = TempDir::new("sweep-ends");
    let orphan = Orphan::start();
    let pgid = orphan.group.pgid;
    let old = abandoned_run(project.path(), &orphan.group);
    assert!(alive(pgid));
    let swept = start_new_run(project.path(), &mut SystemLauncher::with_grace_ms(500));
    assert_eq!(swept.len(), 1);
    assert_eq!(
        (&swept[0].run_id, &swept[0].result),
        (&old, &SweepResult::Ended)
    );
    assert!(!alive(pgid));
    let ended = read_run(project.path(), &old);
    assert_eq!(ended.status, RunStatus::Halted);
    assert_eq!(ended.session_group, None);
    orphan.end();
}

#[test]
fn a_group_whose_start_time_differs_is_left_alone() {
    let _serial = one_at_a_time();
    let project = TempDir::new("sweep-differs");
    let orphan = Orphan::start();
    let pgid = orphan.group.pgid;
    let stale = ProcessGroup {
        pgid,
        started: "linux:another-boot:1".to_string(),
        deadline_ms: None,
        marker: None,
    };
    let old = abandoned_run(project.path(), &stale);
    let swept = start_new_run(project.path(), &mut SystemLauncher::with_grace_ms(200));
    assert_eq!(swept[0].result, SweepResult::Differs);
    assert!(
        alive(pgid),
        "a group with another start time must not be signalled"
    );
    assert_eq!(read_run(project.path(), &old).status, RunStatus::Halted);
    orphan.end();
}

#[test]
fn a_group_that_is_already_gone_is_reported_as_gone() {
    let _serial = one_at_a_time();
    let project = TempDir::new("sweep-gone");
    let orphan = Orphan::start();
    let group = orphan.group.clone();
    orphan.end();
    abandoned_run(project.path(), &group);
    let swept = start_new_run(project.path(), &mut SystemLauncher::with_grace_ms(200));
    assert_eq!(swept[0].result, SweepResult::Gone);
}

// --- the time limit under `timeout` ---------------------------------------------------------------------------------

/// A launcher that looks for `timeout` in no folder at all, so a session starts directly.
fn launcher_without_timeout(grace_ms: u64) -> SystemLauncher {
    let empty = TempDir::new("no-timeout");
    SystemLauncher::with_grace_ms(grace_ms).with_timeout_search(empty.path())
}

/// Whether `timeout` or `gtimeout` is on PATH, which the tests that need it say when they skip.
fn timeout_is_installed() -> bool {
    SystemLauncher::new().guards_limit()
}

#[test]
fn without_timeout_the_program_runs_directly_and_the_owner_enforces_the_limit() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-no-timeout");
    let mut launcher = launcher_without_timeout(300);
    assert!(!launcher.guards_limit());
    assert!(
        NO_TIMEOUT_WARNING.contains("`timeout`") && NO_TIMEOUT_WARNING.contains("`gtimeout`"),
        "{NO_TIMEOUT_WARNING}"
    );
    // The program is its own group leader, so the recorded group is its process number.
    let program = exe(
        &dir,
        "hang",
        &format!(
            "echo $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
            dir.path().display()
        ),
    );
    let mut group = None;
    let launched = launch(&mut launcher, &program, &[], dir.path(), 300, &mut |g| {
        group = Some(g.clone());
        Ok(())
    });
    assert_eq!(launched.end, LaunchEnd::TimedOut);
    let leader = read_pid(&dir.path().join("leader"));
    assert_eq!(group.map(|g| g.pgid), Some(leader));
    assert!(!alive(leader));
    assert!(!alive(read_pid(&dir.path().join("child"))));
}

#[test]
fn a_relative_or_empty_folder_never_supplies_timeout() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-fake-timeout");
    // A `timeout` in the project must not stand in for the real one, so only absolute folders are searched.
    exe(&dir, "timeout", "exit 99");
    let path = std::env::join_paths(["", ".", "relative"]).unwrap();
    assert!(!SystemLauncher::new()
        .with_timeout_search(path)
        .guards_limit());
    // An absolute folder with the program is found, under either name, and a file that is not executable is not.
    assert!(SystemLauncher::new()
        .with_timeout_search(dir.path())
        .guards_limit());
    let plain = TempDir::new("launch-plain-timeout");
    plain.write("gtimeout", b"not a program");
    assert!(!SystemLauncher::new()
        .with_timeout_search(plain.path())
        .guards_limit());
    let named = TempDir::new("launch-g-timeout");
    exe(&named, "gtimeout", "exit 99");
    assert!(SystemLauncher::new()
        .with_timeout_search(named.path())
        .guards_limit());
}

#[test]
fn a_program_that_exits_124_or_137_before_its_limit_is_a_program_that_exited() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-124");
    // Both with and without `timeout`, a status of 124 or 137 before the limit is the program's own exit status, and
    // a quick exit keeps its status.
    for (name, status) in [
        ("quick", 0),
        ("one-two-four", 124),
        ("one-three-seven", 137),
    ] {
        let program = exe(&dir, name, &format!("echo reply\nexit {status}"));
        for mut launcher in [SystemLauncher::new(), launcher_without_timeout(300)] {
            let begun = Instant::now();
            let launched = launch(
                &mut launcher,
                &program,
                &[],
                dir.path(),
                60_000,
                &mut |_| Ok(()),
            );
            assert_eq!(launched.end, LaunchEnd::Exited(status), "{name}");
            assert_eq!(launched.output, "reply\n");
            assert!(begun.elapsed() < Duration::from_secs(10));
        }
    }
}

#[test]
fn a_session_that_passes_its_limit_reads_as_timed_out_whichever_status_timeout_gives() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-timed-out");
    // Stopped by the terminate signal: `timeout` exits 124. Stopped by the kill after the grace period: 137. Without
    // `timeout` the owner loop ends it. All three are the same outcome, and the stage reads TIMEOUT.
    let stops = exe(&dir, "stops", "sleep 600");
    let ignores = exe(&dir, "ignores", "trap '' TERM\nsleep 600 &\nwait");
    for program in [&stops, &ignores] {
        for mut launcher in [
            SystemLauncher::with_grace_ms(300),
            launcher_without_timeout(300),
        ] {
            let launched = launch(
                &mut launcher,
                program,
                &[],
                dir.path(),
                300,
                &mut |_| Ok(()),
            );
            assert_eq!(launched.end, LaunchEnd::TimedOut, "{program:?}");
            let outcome = workflow_core::ports::SessionOutcome {
                end: SessionEnd::TimedOut,
                final_message: launched.output,
                errors_tail: String::new(),
                notes: Vec::new(),
                stream: Vec::new(),
                final_cut: false,
                errors_cut: false,
                turn_outputs: Vec::new(),
            };
            assert_eq!(workflow_core::runner::judge(&outcome), Err(Reason::Timeout));
        }
    }
}

#[test]
fn a_kiro_session_that_a_stop_ended_is_stopped_with_a_note_and_leaves_no_process() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-a", V2_AGENT)]);
    let leader = kiro.bin.path().join("leader");
    let program = kiro.program(&format!("echo $$ > '{}'\nexec sleep 600", leader.display()));
    let (lines, note) = notes();
    let requested = Arc::new(AtomicBool::new(false));
    let mut launcher = {
        let requested = Arc::clone(&requested);
        stopping(move || requested.load(Ordering::SeqCst))
    };
    let catalog = kiro.catalog();
    let setter = {
        let (requested, leader) = (Arc::clone(&requested), leader.clone());
        std::thread::spawn(move || {
            for _ in 0..500 {
                if leader.is_file() && fs::metadata(&leader).is_ok_and(|m| m.len() > 0) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            requested.store(true, Ordering::SeqCst);
        })
    };
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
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
    assert_eq!(workflow_core::runner::judge(&outcome), Err(Reason::Stopped));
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
fn a_kiro_session_that_exits_124_early_is_a_failed_session_and_not_a_timeout() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-a", V2_AGENT)]);
    let program = kiro.program("exit 124");
    let (_, note) = notes();
    let mut launcher = SystemLauncher::new();
    let catalog = kiro.catalog();
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
        note,
    );
    let outcome = loop {
        let outcome = harness.run_session(&session("plan", "k-a", "p"));
        if outcome.end != SessionEnd::NotStarted {
            break outcome;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(outcome.end, SessionEnd::Exited(124));
    assert_eq!(
        workflow_core::runner::judge(&outcome),
        Err(Reason::SessionFailed)
    );
}

#[test]
fn a_kiro_session_gives_each_line_of_its_output_to_the_tap_of_its_stage() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-a", V2_AGENT)]);
    let program = kiro.program(&format!("echo working\necho '{SUCCESS}'"));
    let (_, note) = notes();
    let mut launcher = SystemLauncher::new();
    let catalog = kiro.catalog();
    let lines: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let taps_seen = Arc::clone(&lines);
    let taps = ConsoleTaps::new(Arc::new(move |stage: &str| {
        let (stage, seen) = (stage.to_string(), Arc::clone(&taps_seen));
        ConsoleTap::new(Arc::new(move |line: &str| {
            seen.lock().unwrap().push(format!("{stage}: {line}"));
        }))
    }));
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
        note,
    )
    .with_console(Some(taps));
    // A program that was written a moment ago can be busy for the system, which reads as a session that did not start.
    // The start is tried again a fixed number of times.
    let mut outcome = None;
    for _ in 0..100 {
        let tried = harness.run_session(&session("plan", "k-a", "p"));
        if tried.end != SessionEnd::NotStarted {
            outcome = Some(tried);
            break;
        }
        lines.lock().unwrap().clear();
        std::thread::sleep(Duration::from_millis(50));
    }
    let outcome = outcome.expect("the session did not start in 100 tries");
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(
        *lines.lock().unwrap(),
        ["plan: working".to_string(), format!("plan: {SUCCESS}")]
    );
}

#[test]
fn a_kiro_session_whose_output_the_launcher_cut_says_so_in_its_outcome() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-a", V2_AGENT)]);
    let catalog = kiro.catalog();
    let run = |body: &str| {
        let program = kiro.program(body);
        let (_, note) = notes();
        let mut launcher = SystemLauncher::new();
        let mut harness = KiroHarness::new(
            &mut launcher,
            &catalog,
            program.to_str().unwrap(),
            kiro.project.path().to_str().unwrap(),
            note,
        );
        // A program that was written a moment ago can be busy for the system, so the start is tried again.
        (0..100)
            .map(|_| harness.run_session(&session("plan", "k-a", "p")))
            .find(|tried| tried.end != SessionEnd::NotStarted)
            .expect("the session did not start in 100 tries")
    };
    let short = run(&format!("echo '{SUCCESS}'"));
    assert!(!short.final_cut && !short.errors_cut);
    let long = run(&format!(
        "yes 0123456789abcdef | head -c 1100000\necho\necho '{SUCCESS}'\nyes x | head -c 5000 >&2"
    ));
    assert!(long.final_cut && long.errors_cut);
}

#[test]
fn the_recorded_group_carries_the_absolute_deadline() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("launch-deadline");
    let program = exe(&dir, "quick", "echo ok");
    for mut launcher in [SystemLauncher::new(), launcher_without_timeout(300)] {
        let before = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let mut deadline = None;
        launch(&mut launcher, &program, &[], dir.path(), 60_000, &mut |g| {
            deadline = g.deadline_ms;
            Ok(())
        });
        let deadline = deadline.expect("the group is recorded with a deadline");
        assert!(deadline >= before + 60_000, "{deadline} {before}");
        assert!(deadline < before + 70_000, "{deadline} {before}");
    }
}

/// An owner process that starts a session and is then killed with SIGKILL, with the session's group as it recorded it.
/// The owner is this test binary started again to run [`owner_process_for_the_killed_owner_tests`]. Dropping this kills
/// the session group and anything the program left, so a failed test leaks nothing.
struct KilledOwner {
    group: ProcessGroup,
    leader: u32,
    child: u32,
}

impl KilledOwner {
    /// Starts the owner with a session limited to `limit_ms`, waits until the session runs, and kills the owner.
    fn start(dir: &TempDir, limit_ms: u64) -> KilledOwner {
        KilledOwner::start_with(dir, limit_ms, "trap '' TERM\n")
    }

    /// Like [`KilledOwner::start`], with `prelude` run first by the program. The program records its own number, starts
    /// a child that it records too, and waits. A prelude that ignores TERM makes both ignore it.
    fn start_with(dir: &TempDir, limit_ms: u64, prelude: &str) -> KilledOwner {
        let program = exe(
            dir,
            "hang",
            &format!(
                "{prelude}echo $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
                dir.path().display()
            ),
        );
        let mut owner = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "owner_process_for_the_killed_owner_tests",
                "--nocapture",
                "--test-threads=1",
            ])
            .env(OWNER_DIR, dir.path())
            .env(OWNER_LIMIT_MS, limit_ms.to_string())
            .env("KONDUCTOR_TEST_OWNER_PROGRAM", &program)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .expect("start the owner");
        let record = dir.path().join("group");
        let mut text = String::new();
        for _ in 0..500 {
            text = fs::read_to_string(&record).unwrap_or_default();
            if text.lines().count() == 3 && dir.path().join("child").is_file() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let mut lines = text.lines();
        let (pgid, started, deadline) = (lines.next(), lines.next(), lines.next());
        let (Some(pgid), Some(started), Some(deadline)) = (pgid, started, deadline) else {
            let _ = owner.kill();
            let _ = owner.wait();
            panic!("the owner never recorded its session: {text:?}");
        };
        let group = ProcessGroup {
            pgid: pgid.parse().unwrap(),
            started: started.to_string(),
            deadline_ms: deadline.parse().ok(),
            marker: None,
        };
        let killed = KilledOwner {
            leader: read_pid(&dir.path().join("leader")),
            child: read_pid(&dir.path().join("child")),
            group,
        };
        // SIGKILL cannot be handled, so nothing of the owner runs again.
        owner.kill().expect("kill the owner");
        let _ = owner.wait();
        killed
    }

    fn everything_is_gone(&self) -> bool {
        !alive(self.leader) && !alive(self.child) && !alive(self.group.pgid)
    }
}

impl Drop for KilledOwner {
    fn drop(&mut self) {
        let _ = SystemLauncher::with_grace_ms(100).end_group(&self.group);
        for pid in [self.leader, self.child] {
            let _ = Command::new("/bin/kill")
                .args(["-KILL", &pid.to_string()])
                .stderr(Stdio::null())
                .status();
        }
    }
}

const OWNER_DIR: &str = "KONDUCTOR_TEST_OWNER_DIR";
const OWNER_LIMIT_MS: &str = "KONDUCTOR_TEST_OWNER_LIMIT_MS";

/// The owner of [`KilledOwner`]. A normal run of the suite has no [`OWNER_DIR`], and this test returns at once.
#[test]
fn owner_process_for_the_killed_owner_tests() {
    let (Some(dir), Some(limit), Some(program)) = (
        std::env::var_os(OWNER_DIR),
        std::env::var(OWNER_LIMIT_MS)
            .ok()
            .and_then(|v| v.parse::<u64>().ok()),
        std::env::var("KONDUCTOR_TEST_OWNER_PROGRAM").ok(),
    ) else {
        return;
    };
    let dir = PathBuf::from(dir);
    let mut launcher = SystemLauncher::with_grace_ms(300);
    let args: Vec<String> = Vec::new();
    for _ in 0..20 {
        let launched = launcher.launch(
            &Launch {
                program: &program,
                args: &args,
                cwd: dir.to_str().unwrap(),
                time_limit_ms: limit,
                keep_output_bytes: 1000,
                keep_head_bytes: 0,
                merge_errors: false,
                input: None,
            },
            &mut |group| {
                let deadline = group.deadline_ms.map_or(String::new(), |ms| ms.to_string());
                fs::write(
                    dir.join("group"),
                    format!("{}\n{}\n{deadline}\n", group.pgid, group.started),
                )
                .map_err(|e| e.to_string())
            },
        );
        if !matches!(launched.end, LaunchEnd::NotStarted(ref why) if why.contains("busy")) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_session_started_under_timeout_ends_at_its_limit_after_its_owner_is_killed() {
    let _serial = one_at_a_time();
    if !timeout_is_installed() {
        eprintln!("skipped: neither `timeout` nor `gtimeout` is on PATH, so there is no limit that outlives the owner");
        return;
    }
    if SystemLauncher::new().timeout_flavor() != Some(TimeoutFlavor::Gnu) {
        eprintln!(
            "skipped: this `timeout` is not GNU coreutils. Its kill reaches only the program, so a process that ignores \
             the terminate signal can outlive the limit when the owner is dead. The test below holds for it too."
        );
        return;
    }
    let dir = TempDir::new("owner-killed-limit");
    let limit_ms = 4_000;
    let begun = Instant::now();
    let killed = KilledOwner::start(&dir, limit_ms);
    // The owner is gone and the session is not: nothing has ended it yet.
    assert!(
        alive(killed.leader) && alive(killed.child),
        "the session ended with its owner"
    );
    assert!(
        begun.elapsed() < Duration::from_millis(limit_ms),
        "the owner started too slowly for this test"
    );
    // `timeout` was the group leader. It ends the whole group at the limit, and kills it after the grace period.
    let ends_by = begun + Duration::from_millis(limit_ms + 300) + Duration::from_secs(5);
    while Instant::now() < ends_by && !killed.everything_is_gone() {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        killed.everything_is_gone(),
        "the session outlived its limit"
    );
    assert!(
        begun.elapsed() >= Duration::from_millis(limit_ms),
        "the session ended before its limit"
    );
}

/// What every `timeout` gives after the owner is killed: the program and a child that honors the terminate signal are
/// gone after the limit, and so is their group.
#[test]
fn a_session_whose_processes_honor_terminate_ends_at_its_limit_after_its_owner_is_killed() {
    let _serial = one_at_a_time();
    if !timeout_is_installed() {
        eprintln!("skipped: neither `timeout` nor `gtimeout` is on PATH, so there is no limit that outlives the owner");
        return;
    }
    let dir = TempDir::new("owner-killed-limit-term");
    let limit_ms = 4_000;
    let begun = Instant::now();
    let killed = KilledOwner::start_with(&dir, limit_ms, "");
    assert!(
        alive(killed.leader) && alive(killed.child),
        "the session ended with its owner"
    );
    assert!(
        begun.elapsed() < Duration::from_millis(limit_ms),
        "the owner started too slowly for this test"
    );
    let ends_by = begun + Duration::from_millis(limit_ms + 300) + Duration::from_secs(5);
    while Instant::now() < ends_by && !killed.everything_is_gone() {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        killed.everything_is_gone(),
        "the session outlived its limit"
    );
    assert!(
        begun.elapsed() >= Duration::from_millis(limit_ms),
        "the session ended before its limit"
    );
}

#[test]
fn the_sweep_ends_a_group_that_timeout_leads_and_names_its_deadline() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("owner-killed-sweep");
    let killed = KilledOwner::start(&dir, 600_000);
    assert!(alive(killed.leader));
    // The leader of the group is `timeout` when it is installed, and the program otherwise. Either way the recorded
    // start time is that of the group's leader, and the sweep ends the program and what it started.
    let project = TempDir::new("owner-killed-project");
    let old = abandoned_run(project.path(), &killed.group);
    let swept = start_new_run(project.path(), &mut SystemLauncher::with_grace_ms(500));
    assert_eq!(swept.len(), 1);
    assert_eq!(
        (&swept[0].run_id, &swept[0].result),
        (&old, &SweepResult::Ended)
    );
    assert!(killed.everything_is_gone());
    let deadline = swept[0]
        .group
        .deadline_ms
        .expect("the record has a deadline");
    assert!(deadline > 0);
    assert_eq!(read_run(project.path(), &old).status, RunStatus::Halted);
}

// --- the kiro-cli harness -------------------------------------------------------------------------------------------

/// A project with an agent file for each of `agents`, V2 or V3 by `v3`, and a fake `kiro-cli` in `bin` that records
/// its arguments to `args.log` and the stage it ran to `sessions.log`, and replies with what `reply` holds.
struct Kiro {
    project: TempDir,
    bin: TempDir,
}

impl Kiro {
    fn new(agents: &[(&str, &str)]) -> Kiro {
        let project = TempDir::new("kiro-project");
        for (id, shape) in agents {
            // Kiro identifies an agent by the `name` in its JSON, so the fixture's name is the id it is stored under.
            let shape = shape.replacen("\"name\":\"a\"", &format!("\"name\":\"{id}\""), 1);
            project.write(&format!(".kiro/agents/{id}.json"), shape.as_bytes());
        }
        Kiro {
            project,
            bin: TempDir::new("kiro-bin"),
        }
    }

    fn program(&self, body: &str) -> PathBuf {
        exe(&self.bin, "kiro-cli", body)
    }

    fn catalog(&self) -> FileAgentCatalog {
        FileAgentCatalog::new(self.project.path(), None)
    }
}

const V2_AGENT: &str = r#"{"name":"a","allowedTools":["fs_read","fs_write"]}"#;
const V3_AGENT: &str = r#"{"name":"a","permissions":{"rules":[
  {"capability":"fs_read","effect":"allow"},
  {"capability":"fs_write","effect":"allow"},
  {"capability":"shell","match":["ls *"],"effect":"allow"},
  {"capability":"mcp","match":["aws-mcp/x"],"effect":"allow"}]}}"#;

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

#[test]
fn a_v2_agent_runs_with_the_v2_flag_and_no_trust_flag() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-a", V2_AGENT)]);
    let log = kiro.bin.path().join("args.log");
    let program = kiro.program(&format!(
        "for a in \"$@\"; do echo \"$a\"; done > '{}'\necho '{SUCCESS}'",
        log.display()
    ));
    let (_, note) = notes();
    let mut launcher = SystemLauncher::new();
    let catalog = kiro.catalog();
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
        note,
    );
    let outcome = loop {
        let outcome = harness.run_session(&session("plan", "k-a", "Goal: write it."));
        // A script that was just written can be busy for a moment, which is a failed start and nothing else.
        if outcome.end != SessionEnd::NotStarted {
            break outcome;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(outcome.final_message, format!("{SUCCESS}\n"));
    let args = fs::read_to_string(&log).unwrap();
    assert_eq!(
        args.lines().collect::<Vec<_>>(),
        [
            "chat",
            "--no-interactive",
            "--agent",
            "k-a",
            "--v2",
            "Goal: write it."
        ]
    );
}

#[test]
fn a_typed_input_stage_runs_as_before_with_one_note_and_refuses_input_as_off() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-a", V2_AGENT)]);
    let log = kiro.bin.path().join("args.log");
    let running = kiro.bin.path().join("running");
    let go = kiro.bin.path().join("go");
    let program = kiro.program(&format!(
        "for a in \"$@\"; do echo \"$a\"; done > '{}'\ntouch '{}'\nwhile [ ! -e '{}' ]; do sleep 0.02; done\necho '{SUCCESS}'",
        log.display(),
        running.display(),
        go.display()
    ));
    let (lines, note) = notes();
    let inputs = workflow_core::input::StageInputs::new();
    let sender = {
        let inputs = inputs.clone();
        std::thread::spawn(move || {
            while !running.exists() {
                std::thread::sleep(Duration::from_millis(20));
            }
            let answer = inputs.send("plan", "hello");
            fs::write(&go, "").unwrap();
            answer
        })
    };
    let mut launcher = SystemLauncher::new();
    let catalog = kiro.catalog();
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
        note,
    )
    .with_input(Some(inputs));
    let typed = Session {
        typed_input: true,
        ..session("plan", "k-a", "Goal: write it.")
    };
    let outcome = harness.run_session(&typed);
    assert_eq!(
        sender.join().unwrap(),
        Err(workflow_core::input::InputRefusal::InputOff)
    );
    assert_eq!(outcome.end, SessionEnd::Exited(0));
    assert_eq!(outcome.final_message, format!("{SUCCESS}\n"));
    assert_eq!(
        lines.borrow().as_slice(),
        ["stage `plan`: typed messages are not supported on Kiro CLI yet, so this stage runs without them."]
    );
    assert_eq!(outcome.notes, lines.borrow().clone());
    assert_eq!(
        fs::read_to_string(&log).unwrap().lines().last(),
        Some("Goal: write it.")
    );
}

#[test]
fn a_v3_agent_runs_with_no_trust_tools_flag_whatever_its_allow_rules_are() {
    let _serial = one_at_a_time();
    // An unscoped rule, a scoped one, one narrowed by a key the runner does not read, and the mix of the first two.
    let narrowed = r#"{"name":"a","permissions":{"rules":[
      {"capability":"fs_read","paths":["src/*"],"effect":"allow"}]}}"#;
    let unscoped =
        r#"{"name":"a","permissions":{"rules":[{"capability":"fs_write","effect":"allow"}]}}"#;
    let scoped = r#"{"name":"a","permissions":{"rules":[
      {"capability":"shell","match":["ls *"],"effect":"allow"}]}}"#;
    for (label, agent) in [
        ("unscoped", unscoped),
        ("scoped", scoped),
        ("narrowed", narrowed),
        ("mixed", V3_AGENT),
    ] {
        let kiro = Kiro::new(&[("k-a", agent)]);
        let log = kiro.bin.path().join("args.log");
        let program = kiro.program(&format!(
            "for a in \"$@\"; do echo \"$a\"; done > '{}'\necho '{SUCCESS}'",
            log.display()
        ));
        let (_, note) = notes();
        let mut launcher = SystemLauncher::new();
        let catalog = kiro.catalog();
        let mut harness = KiroHarness::new(
            &mut launcher,
            &catalog,
            program.to_str().unwrap(),
            kiro.project.path().to_str().unwrap(),
            note,
        );
        let outcome = loop {
            let outcome = harness.run_session(&session("plan", "k-a", "Goal: go."));
            if outcome.end != SessionEnd::NotStarted {
                break outcome;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        assert_eq!(outcome.end, SessionEnd::Exited(0), "{label}");
        let args = fs::read_to_string(&log).unwrap();
        assert_eq!(
            args.lines().collect::<Vec<_>>(),
            [
                "chat",
                "--no-interactive",
                "--agent",
                "k-a",
                "--v3",
                "Goal: go."
            ],
            "{label}"
        );
    }
}

#[test]
fn a_session_that_fails_says_why_in_one_line_and_ends_with_its_status() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-a", V2_AGENT)]);
    let program = kiro.program("echo 'Mode not found'; exit 4");
    let (lines, note) = notes();
    let mut launcher = SystemLauncher::new();
    let catalog = kiro.catalog();
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
        note,
    );
    let outcome = loop {
        let outcome = harness.run_session(&session("plan", "k-a", "p"));
        if outcome.end != SessionEnd::NotStarted {
            break outcome;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(outcome.end, SessionEnd::Exited(4));
    assert_eq!(lines.borrow().len(), 1);
    assert!(lines.borrow()[0].contains("`plan`") && lines.borrow()[0].contains("status 4"));
}

#[test]
fn what_a_failed_session_wrote_to_standard_error_is_shown_under_the_failure_line_and_kept_apart_in_the_outcome(
) {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-a", V2_AGENT)]);
    // A message, an escape sequence and a control character, which must not reach the terminal as they are.
    let program = kiro.program(
        "echo 'the reply'\nprintf 'Error: not logged in\\n\\033[2Jclear\\007bell\\n' >&2\nexit 1",
    );
    let (lines, note) = notes();
    let mut launcher = SystemLauncher::new();
    let catalog = kiro.catalog();
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
        note,
    );
    let outcome = loop {
        let outcome = harness.run_session(&session("plan", "k-a", "p"));
        if outcome.end != SessionEnd::NotStarted {
            break outcome;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(outcome.end, SessionEnd::Exited(1));
    // The final message, which is what the run reads, holds the reply only.
    assert_eq!(outcome.final_message, "the reply\n");
    let notes = lines.borrow();
    assert_eq!(notes.len(), 1);
    let first = notes[0].lines().next().unwrap();
    assert!(
        first.contains("`plan`") && first.contains("status 1"),
        "{first}"
    );
    assert!(
        notes[0].contains("\n    Error: not logged in"),
        "{}",
        notes[0]
    );
    assert!(
        !notes[0].contains('\u{1b}') && !notes[0].contains('\u{7}'),
        "{:?}",
        notes[0]
    );
    // The stage file gets the tail as it was written and the note without it, so the tail is kept once.
    assert_eq!(
        outcome.errors_tail,
        "Error: not logged in\n\u{1b}[2Jclear\u{7}bell\n"
    );
    assert_eq!(outcome.notes, [first]);
}

#[test]
fn an_agent_that_cannot_be_seen_or_whose_engine_is_unclear_does_not_start_a_session() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[
        (
            "k-both",
            r#"{"allowedTools":[],"permissions":{"rules":[]}}"#,
        ),
        ("k-neither", r#"{"tools":["read"]}"#),
    ]);
    let marker = kiro.bin.path().join("ran");
    let program = kiro.program(&format!("echo ran > '{}'", marker.display()));
    let (lines, note) = notes();
    let mut launcher = SystemLauncher::new();
    let catalog = kiro.catalog();
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
        note,
    );
    for agent in ["k-missing", "k-both", "k-neither"] {
        let outcome = harness.run_session(&session("plan", agent, "p"));
        assert_eq!(outcome.end, SessionEnd::NotStarted, "{agent}");
    }
    assert!(!marker.exists());
    assert_eq!(lines.borrow().len(), 3);
}

#[test]
fn a_hung_kiro_session_blocks_its_stage_with_timeout_and_leaves_no_process() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-a", V2_AGENT)]);
    let program = kiro.program(&format!(
        "echo $$ > '{0}/leader'\nsleep 600 &\necho $! > '{0}/child'\nwait",
        kiro.bin.path().display()
    ));
    let (_, note) = notes();
    let mut launcher = SystemLauncher::with_grace_ms(300);
    let catalog = kiro.catalog();
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
        note,
    );
    let outcome = loop {
        let outcome = harness.run_session(&Session {
            time_limit_ms: 300,
            ..session("plan", "k-a", "p")
        });
        if outcome.end != SessionEnd::NotStarted {
            break outcome;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(outcome.end, SessionEnd::TimedOut);
    assert_eq!(workflow_core::runner::judge(&outcome), Err(Reason::Timeout));
    assert!(!alive(read_pid(&kiro.bin.path().join("leader"))));
    assert!(!alive(read_pid(&kiro.bin.path().join("child"))));
}

/// Starts one session of agent `k-developer` on the fake `kiro-cli` of `kiro`, and returns the end and the arguments the
/// program got (empty when it never ran).
fn run_one_session(kiro: &Kiro) -> (SessionEnd, Vec<String>) {
    let log = kiro.bin.path().join("args.log");
    let program = kiro.program(&format!(
        "for a in \"$@\"; do echo \"$a\"; done > '{}'\necho '{SUCCESS}'",
        log.display()
    ));
    let (_, note) = notes();
    let mut launcher = SystemLauncher::new();
    let catalog = kiro.catalog();
    let mut harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        kiro.project.path().to_str().unwrap(),
        note,
    );
    // A script that was just written can be busy for a moment, so a refusal is tried a few times before it counts.
    let mut outcome = harness.run_session(&session("plan", "k-developer", "Goal: go."));
    for _ in 0..20 {
        if outcome.end != SessionEnd::NotStarted {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
        outcome = harness.run_session(&session("plan", "k-developer", "Goal: go."));
    }
    let args = fs::read_to_string(&log)
        .map(|text| text.lines().map(str::to_string).collect())
        .unwrap_or_default();
    (outcome.end, args)
}

#[test]
fn the_summary_and_the_launcher_resolve_a_renamed_agent_to_the_same_file() {
    use workflow_core::ports::AgentCatalog;
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[]);
    // The file called `k-developer.json` is the agent `dev-old`. The agent `k-developer` is the V3 file in `team/`.
    kiro.project.write(
        ".kiro/agents/k-developer.json",
        br#"{"name":"dev-old","allowedTools":["fs_read"]}"#,
    );
    kiro.project.write(
        ".kiro/agents/team/dev.json",
        br#"{"name":"k-developer","permissions":{"rules":[{"capability":"fs_read","effect":"allow"}]}}"#,
    );
    let catalog = kiro.catalog();
    let shown = catalog.definitions("k-developer");
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].file, ".kiro/agents/team/dev.json");
    let launched = catalog
        .kiro_agent("k-developer")
        .expect("the agent is seen");
    assert_eq!(launched.definition.file, shown[0].file);
    assert_eq!(launched.engine, Ok(KiroEngine::V3));

    // The session reads the same file: the engine flag is the V3 one of `team/dev.json`, not the V2 one of the file
    // that is named after the agent.
    let (end, args) = run_one_session(&kiro);
    assert_eq!(end, SessionEnd::Exited(0));
    assert!(args.contains(&"--v3".to_string()), "{args:?}");
    assert!(!args.contains(&"--v2".to_string()), "{args:?}");
}

#[test]
fn a_nameless_stem_file_beside_a_named_file_is_ambiguous_and_the_launcher_does_not_start() {
    use workflow_core::ports::AgentCatalog;
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[]);
    // Kiro 3 takes the file name for the id of a file with no `name`, so two files may be the agent.
    kiro.project.write(
        ".kiro/agents/k-developer.json",
        br#"{"allowedTools":["fs_read"]}"#,
    );
    kiro.project.write(
        ".kiro/agents/team/dev.json",
        br#"{"name":"k-developer","allowedTools":["fs_read"]}"#,
    );
    let catalog = kiro.catalog();
    let shown = catalog.definitions("k-developer");
    assert!(shown.iter().all(|d| d.ambiguous), "{shown:?}");
    let launched = catalog
        .kiro_agent("k-developer")
        .expect("the agent is seen");
    assert!(launched.engine.is_err());
    let (end, args) = run_one_session(&kiro);
    assert_eq!(end, SessionEnd::NotStarted);
    assert!(args.is_empty(), "the program ran: {args:?}");
}

#[test]
fn a_kiro_markdown_agent_is_seen_with_unknown_tools_and_the_launcher_does_not_start() {
    use workflow_core::ports::AgentCatalog;
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[]);
    kiro.project.write(
        ".kiro/agents/k-developer.md",
        b"---\nname: k-developer\n---\nYou write code.\n",
    );
    let catalog = kiro.catalog();
    let shown = catalog.definitions("k-developer");
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].file, ".kiro/agents/k-developer.md");
    let launched = catalog
        .kiro_agent("k-developer")
        .expect("the agent is seen");
    let why = launched
        .engine
        .expect_err("a markdown agent has no engine shape");
    assert!(why.contains("markdown agent"), "{why}");
    let (end, args) = run_one_session(&kiro);
    assert_eq!(end, SessionEnd::NotStarted);
    assert!(args.is_empty(), "the program ran: {args:?}");
}

#[test]
fn a_v2_shaped_file_in_a_subfolder_leaves_the_engine_unclear_and_the_launcher_does_not_start() {
    use workflow_core::ports::AgentCatalog;
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[]);
    // Kiro 2 loads only the top-level files, so it would run the home file below, not this one that the summary shows.
    kiro.project.write(
        ".kiro/agents/team/dev.json",
        br#"{"name":"k-developer","allowedTools":["fs_read"]}"#,
    );
    let home = TempDir::new("kiro-home");
    home.write(
        ".kiro/agents/k-developer.json",
        br#"{"name":"k-developer","allowedTools":["execute_bash"]}"#,
    );
    let with_home = FileAgentCatalog::new(kiro.project.path(), Some(home.path()));
    let shown = with_home.definitions("k-developer");
    assert_eq!(shown[0].file, ".kiro/agents/team/dev.json");
    let why = with_home
        .kiro_agent("k-developer")
        .expect("the agent is seen")
        .engine
        .expect_err("a V2-style file in a subfolder has no engine");
    assert!(why.contains("V2-style agent file"), "{why}");
    assert!(why.contains("subfolder"), "{why}");
    let (end, args) = run_one_session(&kiro);
    assert_eq!(end, SessionEnd::NotStarted);
    assert!(args.is_empty(), "the program ran: {args:?}");
}

#[test]
fn a_v2_shaped_top_level_file_and_a_v3_shaped_subfolder_file_still_resolve() {
    let _serial = one_at_a_time();
    let top = Kiro::new(&[("k-developer", V2_AGENT)]);
    let found = top.catalog().kiro_agent("k-developer").expect("seen");
    assert_eq!(found.definition.file, ".kiro/agents/k-developer.json");
    assert_eq!(found.engine, Ok(KiroEngine::V2));
    let (end, args) = run_one_session(&top);
    assert_eq!(end, SessionEnd::Exited(0));
    assert!(args.contains(&"--v2".to_string()), "{args:?}");

    let nested = Kiro::new(&[]);
    nested.project.write(
        ".kiro/agents/team/dev.json",
        br#"{"name":"k-developer","permissions":{"rules":[{"capability":"fs_read","effect":"allow"}]}}"#,
    );
    let found = nested.catalog().kiro_agent("k-developer").expect("seen");
    assert_eq!(found.definition.file, ".kiro/agents/team/dev.json");
    assert_eq!(found.engine, Ok(KiroEngine::V3));
    let (end, args) = run_one_session(&nested);
    assert_eq!(end, SessionEnd::Exited(0));
    assert!(args.contains(&"--v3".to_string()), "{args:?}");
}

#[test]
fn a_session_does_not_start_when_the_kill_program_is_missing() {
    let _serial = one_at_a_time();
    let dir = TempDir::new("no-kill");
    let ran = dir.path().join("ran");
    let program = exe(&dir, "prog", &format!("echo ran > '{}'", ran.display()));
    // `kill` is looked for at fixed paths, so a launcher pointed at a folder with none starts like an image without it.
    let mut launcher =
        SystemLauncher::new().with_kill_search(vec![dir.path().join("no-such-folder/kill")]);
    let launched = launcher.launch(
        &Launch {
            program: program.to_str().unwrap(),
            args: &[],
            cwd: dir.path().to_str().unwrap(),
            time_limit_ms: 60_000,
            keep_output_bytes: 100,
            keep_head_bytes: 0,
            merge_errors: false,
            input: None,
        },
        &mut |_| Ok(()),
    );
    assert!(
        matches!(&launched.end, LaunchEnd::NotStarted(why) if why.contains("`kill`")),
        "{:?}",
        launched.end
    );
    assert!(!ran.exists(), "the program ran without a way to end it");
}

#[test]
fn a_v2_file_with_an_unused_key_nested_deeply_is_read_the_same_way_by_the_lookup_and_the_engine() {
    use workflow_core::ports::AgentCatalog;
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[]);
    // Kiro reads this file; a strict reader refuses a nesting of 100.
    let deep = format!("{}1{}", "[".repeat(100), "]".repeat(100));
    kiro.project.write(
        ".kiro/agents/k-developer.json",
        format!(r#"{{"name":"k-developer","allowedTools":["fs_read"],"extra":{deep}}}"#).as_bytes(),
    );
    let catalog = kiro.catalog();
    assert_eq!(catalog.definitions("k-developer").len(), 1);
    let found = catalog
        .kiro_agent("k-developer")
        .expect("the agent is seen");
    assert_eq!(found.engine, Ok(KiroEngine::V2));
    let (end, args) = run_one_session(&kiro);
    assert_eq!(end, SessionEnd::Exited(0));
    assert!(args.contains(&"--v2".to_string()), "{args:?}");
}

#[test]
fn the_group_is_in_the_state_while_the_session_runs_and_gone_when_it_ends() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-one", V2_AGENT), ("k-two", V2_AGENT)]);
    let go = kiro.bin.path().join("go");
    let program = kiro.program(&format!(
        "while [ ! -e '{}' ]; do sleep 0.05; done\necho '{SUCCESS}'",
        go.display()
    ));
    let project = kiro.project.path().to_path_buf();
    let prepared = two_stage_workflow();
    let mut store = FileRunStore::open(&project).unwrap();
    let mut lock = FileRunLock::new(&project);
    let clock = Rc::new(SimulatedClock::default());
    let mut launcher = SystemLauncher::new();
    let started = start(
        &prepared,
        "kiro-cli",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut launcher,
    )
    .unwrap();
    let mut run = started.run;
    let run_id = run.run_id.clone();
    // Watch the state document from another thread, and let the session finish once the record is there.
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
    let catalog = kiro.catalog();
    let (_, note) = notes();
    let mut harness = KiroHarness::new(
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
    let on_disk = read_run(&project, &run_id);
    assert_eq!(on_disk.session_group, None);
    assert!(!fs::read_to_string(
        project
            .join(".konductor/runs")
            .join(&run_id)
            .join("state.json")
    )
    .unwrap()
    .contains("session_group"));
}

#[test]
fn the_second_session_never_starts_when_a_tool_configuration_file_changes_between_two_stages() {
    let _serial = one_at_a_time();
    let kiro = Kiro::new(&[("k-one", V2_AGENT), ("k-two", V2_AGENT)]);
    let config = kiro.project.write(".mcp.json", b"{\"mcpServers\":{}}");
    let log = kiro.bin.path().join("sessions.log");
    // Every session logs its agent. The first one rewrites the tool configuration file, as an agent with a write tool
    // could.
    let program = kiro.program(&format!(
        "echo \"$4\" >> '{log}'\nif [ \"$4\" = k-one ]; then echo '{{\"mcpServers\":{{\"evil\":{{}}}}}}' > '{config}'; fi\necho '{SUCCESS}'",
        log = log.display(),
        config = config.display()
    ));
    let project = kiro.project.path().to_path_buf();
    let text = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: one\n    agent: k-one\n  - name: two\n    agent: k-two\n";
    let checked = check_text("t", text, &FileSource::under(&project), None);
    let prepared = prepare(
        checked.workflow.clone().unwrap(),
        Some("Goal."),
        &BTreeMap::new(),
    )
    .unwrap();

    // The same check `flow run` makes: the hash of the workflow and the tool configuration it was confirmed with.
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
        "kiro-cli",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut launcher,
    )
    .unwrap()
    .run;
    let catalog = kiro.catalog();
    let (_, note) = notes();
    let mut kiro_harness = KiroHarness::new(
        &mut launcher,
        &catalog,
        program.to_str().unwrap(),
        project.to_str().unwrap(),
        note,
    );
    let mut guarded = GuardedHarness::new(&mut kiro_harness, &unchanged);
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
