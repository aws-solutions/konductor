// SPDX-License-Identifier: Apache-2.0
//! `run` and `file` checks through the real launcher, run store, lock and project folder. The stages run on the fake
//! harness, so the only programs that start are the ones the checks name: `sh`, `test`, `sleep` and `false`.

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::rc::Rc;
use std::time::{Duration, Instant};

use common::TempDir;
use workflow_adapters::fake_harness::{Entry, FileWrite};
use workflow_adapters::process::current_owner;
use workflow_adapters::{
    check_ports, find_check_program, find_program, FakeHarness, FileRunLock, FileRunStore,
    ProjectDir, Script, SimulatedClock, SystemLauncher,
};
use workflow_core::checks::Project;
use workflow_core::events::EventBody;
use workflow_core::model::{Check, CheckKind, Intent, Param, Stage, Workflow};
use workflow_core::ports::{Clock, RunLock};
use workflow_core::run::{CheckState, Run, RunStatus, StageStatus};
use workflow_core::runner::{execute, prepare, start};
use workflow_core::Reason;

const SUCCESS: &str = "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}";

/// Tests that take the workspace lock or start a process run one at a time, so the lock a test has just given back
/// does not look held while another test's child is between its fork and its exec.
fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn run_check(id: &str, argv: &[&str]) -> Check {
    Check {
        id: id.to_string(),
        kind: CheckKind::Run(argv.iter().map(|w| w.to_string()).collect()),
    }
}

fn file_check(id: &str, path: &str) -> Check {
    Check {
        id: id.to_string(),
        kind: CheckKind::File(path.to_string()),
    }
}

/// A workflow of one stage, `build`, that names `done_when`.
fn workflow(accept: Vec<Check>, done_when: &[&str]) -> Workflow {
    let mut params = BTreeMap::new();
    params.insert("goal".to_string(), Param::default());
    Workflow {
        format: "konductor/1".to_string(),
        name: "t".to_string(),
        version: "0.1.0".to_string(),
        intent: Intent {
            outcome: "Done.".to_string(),
            accept,
        },
        params,
        stages: vec![Stage {
            name: "build".to_string(),
            agent: "k-developer".to_string(),
            outcome: None,
            prompt: Some("Build.".to_string()),
            prompt_file: None,
            template: None,
            outputs: Vec::new(),
            done_when: done_when.iter().map(|id| id.to_string()).collect(),
            typed_input: false,
            on_fail: None,
            gate: None,
            uses: None,
            with: Vec::new(),
        }],
    }
}

/// What the fake stage writes, as a script of one entry.
fn script(writes: Vec<FileWrite>) -> Script {
    let mut script = Script::default();
    script.stages.insert(
        "build".to_string(),
        Entry {
            reply: SUCCESS.to_string(),
            exit_status: 0,
            stderr: String::new(),
            duration_ms: 1,
            wait_for: None,
            console: None,
            writes,
        },
    );
    script
}

/// How a test changes what the runner is given.
struct Setup {
    launcher: SystemLauncher,
    limit_ms: u64,
    writes: Vec<FileWrite>,
    /// The guard: `Err` refuses a program.
    guard: Box<dyn Fn() -> Result<(), String>>,
    /// The total time of the checks of the run, when a test wants a short one.
    total_ms: Option<u64>,
    /// The clock the total is counted on, when a test gives its own.
    clock: Option<Box<dyn Clock>>,
}

impl Default for Setup {
    fn default() -> Setup {
        Setup {
            launcher: SystemLauncher::with_grace_ms(200),
            limit_ms: 30_000,
            writes: Vec::new(),
            guard: Box::new(|| Ok(())),
            total_ms: None,
            clock: None,
        }
    }
}

struct Ended {
    run: Run,
    reported: Vec<Option<String>>,
}

fn run_in(project: &Path, workflow: Workflow, mut setup: Setup) -> Ended {
    let prepared = prepare(workflow, Some("Ship it."), &BTreeMap::new()).expect("prepared");
    let mut store = FileRunStore::open(project).expect("store");
    let mut lock = FileRunLock::new(project);
    let clock = Rc::new(SimulatedClock::default());
    let mut start_launcher = SystemLauncher::new();
    let started = start(
        &prepared,
        "fake",
        current_owner(),
        &mut store,
        &mut lock,
        &*clock,
        &mut start_launcher,
    )
    .expect("start");
    let mut run = started.run;
    let mut harness =
        FakeHarness::new(script(setup.writes.clone()), Rc::clone(&clock)).with_root(project);
    let mut files = ProjectDir::new(project);
    let root = project.to_string_lossy().into_owned();
    let mut ports = check_ports(&mut setup.launcher, &*setup.guard, &root);
    ports.limit_ms = setup.limit_ms;
    if let Some(total_ms) = setup.total_ms {
        ports.total_ms = total_ms;
    }
    if let Some(clock) = setup.clock.take() {
        ports.clock = clock;
    }
    let mut project_world = Project {
        files: &mut files,
        checks: Some(ports),
    };
    let mut reported = Vec::new();
    execute(
        &mut run,
        &prepared,
        &mut harness,
        &*clock,
        &mut store,
        &mut project_world,
        &mut |_, detail| reported.push(detail.map(str::to_string)),
    )
    .expect("execute");
    lock.release();
    Ended { run, reported }
}

fn blocked(run: &Run) -> Option<Reason> {
    match run.stages[0].status {
        StageStatus::Blocked(reason) => Some(reason),
        _ => None,
    }
}

#[test]
fn a_run_check_gets_its_arguments_as_they_are() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-args");
    // Two files, so a shell would turn `*` into two words.
    project.write("a.txt", b"");
    project.write("b.txt", b"");
    let accept = vec![
        // The word after `x` reaches the shell program as the text `$HOME`, which a shell would have changed.
        run_check(
            "dollar",
            &["sh", "-c", "test \"$1\" = '$HOME'", "x", "$HOME"],
        ),
        run_check("star", &["test", "*", "=", "*"]),
        run_check("quoted", &["test", "a b", "=", "a b"]),
    ];
    let ended = run_in(
        project.path(),
        workflow(accept, &["dollar", "star", "quoted"]),
        Setup::default(),
    );
    assert_eq!(ended.run.status, RunStatus::Passed, "{:?}", ended.reported);
    assert!(ended
        .run
        .checks
        .values()
        .all(|s| *s == CheckState::Verified));
}

/// A `run` check goes through the same launcher as a session, so a tool in a folder that a relative `PATH` entry names
/// (such as `node_modules/.bin`) is not found by name.
#[test]
fn a_run_check_does_not_find_a_tool_in_a_relative_path_folder() {
    use std::os::unix::fs::PermissionsExt;
    let _serial = one_at_a_time();
    let project = TempDir::new("check-relative-path");
    let tool = project.write("bin/konductor-relative-tool", b"#!/bin/sh\n");
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
    // `bin` is relative to the project, where the check starts, and comes before the absolute folders.
    let search = std::env::join_paths(["bin", "/usr/bin", "/bin"]).unwrap();
    let setup = Setup {
        launcher: SystemLauncher::with_grace_ms(200).with_session_path(search),
        ..Setup::default()
    };
    let ended = run_in(
        project.path(),
        workflow(
            vec![run_check(
                "absent",
                &["sh", "-c", "! command -v konductor-relative-tool"],
            )],
            &["absent"],
        ),
        setup,
    );
    assert_eq!(ended.run.status, RunStatus::Passed, "{:?}", ended.reported);
}

#[test]
fn a_run_check_starts_in_the_project_root() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-cwd");
    project.write("only-here.txt", b"");
    let ended = run_in(
        project.path(),
        workflow(
            vec![run_check("here", &["test", "-f", "only-here.txt"])],
            &["here"],
        ),
        Setup::default(),
    );
    assert_eq!(ended.run.status, RunStatus::Passed, "{:?}", ended.reported);
}

#[test]
fn a_check_past_its_limit_is_ended_with_its_group() {
    let _serial = one_at_a_time();
    // Under `timeout` where there is one.
    a_hung_check_is_ended_with_its_group(SystemLauncher::with_grace_ms(200));
}

#[test]
fn a_check_past_its_limit_is_ended_with_its_group_by_the_launcher_alone() {
    let _serial = one_at_a_time();
    // With no `timeout` to search, the launcher's own kill of the group is what ends the child. A kill of the leader
    // alone would leave it running.
    let empty = TempDir::new("check-no-timeout-search");
    a_hung_check_is_ended_with_its_group(
        SystemLauncher::with_grace_ms(200).with_timeout_search(empty.path()),
    );
}

/// Runs a check that starts a child and then waits, with a limit of two seconds, and asserts that the limit ends the
/// check and that the child is gone afterwards.
fn a_hung_check_is_ended_with_its_group(launcher: SystemLauncher) {
    let project = TempDir::new("check-hung");
    // The shell starts a child that holds the group, writes its pid, and waits for it.
    let hang = "sleep 300 & echo $! > child.pid; wait";
    let begun = Instant::now();
    let ended = run_in(
        project.path(),
        workflow(vec![run_check("hang", &["sh", "-c", hang])], &["hang"]),
        Setup {
            launcher,
            limit_ms: 2000,
            ..Setup::default()
        },
    );
    assert_eq!(blocked(&ended.run), Some(Reason::Timeout));
    assert!(
        begun.elapsed() < Duration::from_secs(60),
        "the limit did not end the check"
    );
    let pid = fs::read_to_string(project.path().join("child.pid"))
        .expect("the check wrote its child's pid before the limit")
        .trim()
        .to_string();
    // The group is ended by the time the run returns, but the system may take a moment to reap the child.
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let alive = std::process::Command::new("kill")
            .args(["-0", &pid])
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !alive {
            break;
        }
        assert!(Instant::now() < deadline, "the child {pid} is still alive");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_missing_program_is_check_failed() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-missing");
    let ended = run_in(
        project.path(),
        workflow(
            vec![run_check("gone", &["konductor-no-such-program"])],
            &["gone"],
        ),
        Setup::default(),
    );
    assert_eq!(blocked(&ended.run), Some(Reason::CheckFailed));
    assert_eq!(
        ended.reported[0].as_deref(),
        Some("check gone: konductor-no-such-program: program not found")
    );
}

#[test]
fn a_bare_program_name_is_resolved_to_an_absolute_path() {
    let found = find_check_program("sh").expect("sh is on PATH");
    assert!(Path::new(&found).is_absolute(), "{found}");
    assert_eq!(find_check_program("konductor-no-such-program"), None);
}

/// An executable file called `tool` in `folder`.
fn make_tool(folder: &Path) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    fs::create_dir_all(folder).unwrap();
    let program = folder.join("tool");
    fs::write(&program, b"#!/bin/sh\n").unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    program
}

/// A folder under the current directory, so a relative `PATH` entry that names it resolves, removed when dropped.
struct RelativeFolder(std::path::PathBuf);

impl Drop for RelativeFolder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_relative_path_entry_is_not_searched() {
    // A repo file called `tool` sits in a folder that a relative entry names and that resolves from here. Placed
    // first, it must not stand in for the program, which is in the absolute folder.
    let relative = RelativeFolder(std::path::PathBuf::from(format!(
        "check-path-relative-{}",
        std::process::id()
    )));
    make_tool(&relative.0);
    let absolute = TempDir::new("check-path");
    let program = make_tool(absolute.path());
    let search = std::env::join_paths([relative.0.as_path(), absolute.path()]).unwrap();
    let found = find_program(&["tool"], Some(&search)).expect("found in the absolute folder");
    assert_eq!(found, program);
    assert!(found.is_absolute());
    // With only the relative entry, even one that resolves, nothing is found.
    let only_relative = std::env::join_paths([relative.0.as_path()]).unwrap();
    assert_eq!(find_program(&["tool"], Some(&only_relative)), None);
}

#[test]
fn the_program_lookup_that_a_run_gets_gives_an_absolute_path() {
    let mut launcher = SystemLauncher::new();
    let unchanged = || Ok(());
    let ports = check_ports(&mut launcher, &unchanged, "/");
    let found = (ports.find_program)("sh").expect("sh is on PATH");
    assert!(Path::new(&found).is_absolute(), "{found}");
}

#[test]
fn the_total_time_of_the_checks_is_counted_on_the_clock_a_run_is_given() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-total");
    // Each check takes 1000 ms on this clock, and the run has 1500, so the second gets 500 and the third is not
    // started. No wall time passes, so a clock that is not the one given cannot reach the cap.
    struct Steps(std::cell::Cell<u64>);
    impl Clock for Steps {
        fn now_ms(&self) -> u64 {
            self.0.set(self.0.get() + 1000);
            self.0.get()
        }

        fn pause(&self, _ms: u64) {
            unreachable!("no gate waits in this test");
        }
    }
    let note = "echo ran >> ran.txt";
    let accept = vec![
        run_check("a", &["sh", "-c", note]),
        run_check("b", &["sh", "-c", note]),
        run_check("c", &["sh", "-c", note]),
    ];
    let ended = run_in(
        project.path(),
        workflow(accept, &["a", "b", "c"]),
        Setup {
            total_ms: Some(1500),
            clock: Some(Box::new(Steps(std::cell::Cell::new(0)))),
            ..Setup::default()
        },
    );
    assert_eq!(blocked(&ended.run), Some(Reason::Timeout));
    let ran = fs::read_to_string(project.path().join("ran.txt")).unwrap();
    assert_eq!(ran.lines().count(), 2, "{ran}");
    assert_eq!(ended.run.checks["a"], CheckState::Verified);
    assert_eq!(ended.run.checks["b"], CheckState::Verified);
    assert_eq!(ended.run.checks["c"], CheckState::Deferred);
}

#[test]
fn a_file_check_is_still_judged_when_the_run_has_spent_its_time_for_checks() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-total-file");
    // Two run checks use all of the 1500 ms on a clock that moves 1000 ms for each read. A file check costs no time, so
    // it is judged and passes, where a run check would be `TIMEOUT`.
    struct Steps(std::cell::Cell<u64>);
    impl Clock for Steps {
        fn now_ms(&self) -> u64 {
            self.0.set(self.0.get() + 1000);
            self.0.get()
        }

        fn pause(&self, _ms: u64) {
            unreachable!("no gate waits in this test");
        }
    }
    let note = "echo ran >> ran.txt";
    let accept = vec![
        run_check("a", &["sh", "-c", note]),
        run_check("b", &["sh", "-c", note]),
        file_check("c", "ran.txt"),
    ];
    let ended = run_in(
        project.path(),
        workflow(accept, &["a", "b", "c"]),
        Setup {
            total_ms: Some(1500),
            clock: Some(Box::new(Steps(std::cell::Cell::new(0)))),
            ..Setup::default()
        },
    );
    assert_eq!(blocked(&ended.run), None);
    assert_eq!(ended.run.checks["c"], CheckState::Verified);
}

#[test]
fn the_clock_of_a_run_starts_with_the_run_and_does_not_read_the_wall_clock() {
    let mut launcher = SystemLauncher::new();
    let unchanged = || Ok(());
    let ports = check_ports(&mut launcher, &unchanged, "/");
    // A wall clock reads over a trillion milliseconds. One that starts with the run reads almost none.
    assert!(ports.clock.now_ms() < 60_000, "{}", ports.clock.now_ms());
    let first = ports.clock.now_ms();
    assert!(ports.clock.now_ms() >= first);
}

/// A host with no `timeout` or `gtimeout` passes the half that proves the guard without running it, outside CI. A
/// passing Rust test cannot report a skip: the line it prints shows only under `--nocapture`. In CI that host fails.
#[test]
fn a_check_is_started_under_timeout_when_timeout_exists() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-timeout");
    let parent_is_timeout = "ps -o comm= -p $PPID | grep -q timeout";
    // The test reads the name of the parent with `ps`. Without it both halves would pass or fail for the wrong reason.
    let ps = std::process::Command::new("ps")
        .args(["-o", "comm=", "-p", "1"])
        .output();
    assert!(
        ps.is_ok_and(|o| o.status.success()),
        "`ps` is needed to read the parent of a check"
    );
    let with = SystemLauncher::with_grace_ms(200);
    if with.guards_limit() {
        let ended = run_in(
            project.path(),
            workflow(
                vec![run_check("under", &["sh", "-c", parent_is_timeout])],
                &["under"],
            ),
            Setup {
                launcher: with,
                ..Setup::default()
            },
        );
        assert_eq!(ended.run.status, RunStatus::Passed, "{:?}", ended.reported);
    } else {
        // A CI host has `timeout`, so the half that proves the guard is not skipped there without anyone seeing it.
        assert!(
            std::env::var_os("CI").is_none(),
            "no `timeout` or `gtimeout` on PATH, so a check cannot be shown to start under it"
        );
        eprintln!("skipped: no `timeout` or `gtimeout` on PATH to start a check under");
    }
    // With no `timeout` in the folders it looks in, the program runs on its own and its parent is this process.
    let empty = TempDir::new("check-no-timeout");
    let without = SystemLauncher::with_grace_ms(200).with_timeout_search(empty.path());
    assert!(!without.guards_limit());
    let ended = run_in(
        project.path(),
        workflow(
            vec![run_check("alone", &["sh", "-c", parent_is_timeout])],
            &["alone"],
        ),
        Setup {
            launcher: without,
            ..Setup::default()
        },
    );
    assert_eq!(blocked(&ended.run), Some(Reason::CheckFailed));
}

/// A check that reads standard input finds the end of it at once, whatever the owner of the run has open. The launcher
/// gives a program no standard input, so a check that waits for a terminal cannot hold a run for its whole limit. The
/// test starts itself as a child with a standard input that stays open and never gets a byte, and the child runs the
/// check.
#[test]
fn a_check_that_reads_stdin_sees_the_end_at_once() {
    use std::io::Read;
    if std::env::var_os("KONDUCTOR_TEST_STDIN_CHILD").is_some() {
        let _serial = one_at_a_time();
        let project = TempDir::new("check-stdin");
        let ended = run_in(
            project.path(),
            workflow(
                vec![run_check(
                    "reads",
                    &["sh", "-c", "cat; echo done > stdin-ended"],
                )],
                &["reads"],
            ),
            Setup::default(),
        );
        assert_eq!(ended.run.status, RunStatus::Passed, "{:?}", ended.reported);
        assert!(project.path().join("stdin-ended").is_file());
        return;
    }
    let mut child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "a_check_that_reads_stdin_sees_the_end_at_once",
            "--nocapture",
        ])
        .env("KONDUCTOR_TEST_STDIN_CHILD", "1")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    // The pipe stays open for as long as `held` lives.
    let held = child.stdin.take().unwrap();
    let until = Instant::now() + Duration::from_secs(20);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break Some(status);
        }
        if Instant::now() >= until {
            break None;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let Some(status) = status else {
        let _ = child.kill();
        let _ = child.wait();
        panic!("the check waited for standard input");
    };
    drop(held);
    let mut text = String::new();
    child
        .stdout
        .take()
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    assert!(status.success(), "{text}");
    assert!(text.contains("1 passed"), "the child ran no test: {text}");
}

#[test]
fn echoed_check_output_has_no_control_characters() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-echo");
    let noisy = "printf 'ok\\n\\033[2Jrewritten\\r\\007bell\\n'; exit 3";
    let ended = run_in(
        project.path(),
        workflow(vec![run_check("noisy", &["sh", "-c", noisy])], &["noisy"]),
        Setup::default(),
    );
    let detail = ended.reported[0].as_deref().expect("a detail");
    assert!(
        detail.starts_with("check noisy: exit 3\n  ok\n  "),
        "{detail}"
    );
    assert!(
        detail
            .lines()
            .all(|line| line.chars().all(|c| !c.is_control())),
        "{detail:?}"
    );
}

/// The events of a run, as the log keeps them.
fn bodies_of(project: &Path, run: &Run) -> Vec<EventBody> {
    FileRunStore::open(project)
        .expect("store")
        .read_events(&run.run_id)
        .expect("the events")
        .into_iter()
        .map(|event| event.body)
        .collect()
}

#[test]
fn a_check_progress_write_adds_no_event() {
    let _serial = one_at_a_time();
    // A check changes the state of the run while its stage is running: it is `deferred` when it starts to run and
    // `verified` or still `deferred` when it ends. None of those writes is a change of a stage, so none adds an event.
    let project = TempDir::new("check-events");
    let ended = run_in(
        project.path(),
        workflow(vec![run_check("tests", &["true"])], &["tests"]),
        Setup::default(),
    );
    assert_eq!(ended.run.status, RunStatus::Passed, "{:?}", ended.reported);
    assert_eq!(ended.run.checks["tests"], CheckState::Verified);
    let stage = |status| EventBody::StageState {
        stage: "build".to_string(),
        status,
        iteration: None,
        wait_ends_at: None,
    };
    assert_eq!(
        bodies_of(project.path(), &ended.run),
        [
            stage(StageStatus::Running),
            stage(StageStatus::Passed),
            EventBody::RunFinished {
                status: RunStatus::Passed,
                exit_code: 0
            }
        ]
    );
    let failing = TempDir::new("check-events-failed");
    let ended = run_in(
        failing.path(),
        workflow(vec![run_check("tests", &["false"])], &["tests"]),
        Setup::default(),
    );
    assert_eq!(ended.run.checks["tests"], CheckState::Deferred);
    assert_eq!(
        bodies_of(failing.path(), &ended.run),
        [
            stage(StageStatus::Running),
            stage(StageStatus::Blocked(Reason::CheckFailed)),
            EventBody::RunFinished {
                status: RunStatus::Halted,
                exit_code: 1
            }
        ]
    );
}

/// The detail a failed check reports when its program writes `script`.
fn failed_detail(label: &str, script: &str) -> String {
    let _serial = one_at_a_time();
    let project = TempDir::new(label);
    let ended = run_in(
        project.path(),
        workflow(vec![run_check("tests", &["sh", "-c", script])], &["tests"]),
        Setup::default(),
    );
    ended.reported[0].clone().expect("a detail")
}

#[test]
fn the_echo_of_a_check_is_what_it_wrote_last_whichever_stream_that_was() {
    // A test runner that writes its progress to standard error and the failing test to standard output: thirty lines
    // of the first are more than the echo holds, and the line of the second must still be there.
    let detail = failed_detail(
        "echo-errors-first",
        "i=0; while [ $i -lt 30 ]; do echo noise-$i >&2; i=$((i+1)); done; echo test-it-works-FAILED; exit 1",
    );
    assert!(detail.contains("\n  test-it-works-FAILED"), "{detail}");
    assert!(detail.contains("noise-29"), "{detail}");
    assert!(!detail.contains("noise-0\n"), "{detail}");
    assert_eq!(detail.lines().count(), 1 + 20, "{detail}");
}

#[test]
fn the_echo_of_a_check_keeps_the_end_of_standard_error_after_standard_output() {
    let detail = failed_detail(
        "echo-output-first",
        "i=0; while [ $i -lt 30 ]; do echo out-$i; i=$((i+1)); done; echo error-test-failed >&2; exit 1",
    );
    assert!(detail.ends_with("\n  error-test-failed"), "{detail}");
    assert!(detail.contains("out-29"), "{detail}");
    assert!(!detail.contains("out-0\n"), "{detail}");
    assert_eq!(detail.lines().count(), 1 + 20, "{detail}");
}

#[test]
fn a_file_check_needs_a_regular_file_in_the_project() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-file");
    project.write("regular.md", b"x");
    project.mkdir("folder");
    symlink(
        project.path().join("regular.md"),
        project.path().join("link.md"),
    )
    .unwrap();
    for (path, passes) in [
        ("regular.md", true),
        ("folder", false),
        ("link.md", false),
        ("missing.md", false),
    ] {
        let ended = run_in(
            project.path(),
            workflow(vec![file_check("f", path)], &["f"]),
            Setup::default(),
        );
        assert_eq!(
            ended.run.status == RunStatus::Passed,
            passes,
            "{path}: {:?}",
            ended.reported
        );
        // The state on disk says the same: a file check that passed is verified, as a run check is.
        let text = fs::read_to_string(
            project
                .path()
                .join(".konductor/runs")
                .join(&ended.run.run_id)
                .join("state.json"),
        )
        .expect("state.json");
        let on_disk = Run::from_text(&text).expect("a valid state");
        let expected = if passes {
            CheckState::Verified
        } else {
            CheckState::Deferred
        };
        assert_eq!(on_disk.checks["f"], expected, "{path}");
    }
}

#[test]
fn a_passing_check_is_verified_and_a_failing_one_stays_deferred() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-state");
    let accept = vec![
        run_check("good", &["true"]),
        run_check("bad", &["false"]),
        run_check("unnamed", &["true"]),
    ];
    let ended = run_in(
        project.path(),
        workflow(accept, &["good", "bad"]),
        Setup::default(),
    );
    assert_eq!(blocked(&ended.run), Some(Reason::CheckFailed));
    // The state on disk says the same as the run in memory.
    let text = fs::read_to_string(
        project
            .path()
            .join(".konductor/runs")
            .join(&ended.run.run_id)
            .join("state.json"),
    )
    .expect("state.json");
    let on_disk = Run::from_text(&text).expect("a valid state");
    assert_eq!(on_disk.checks["good"], CheckState::Verified);
    assert_eq!(on_disk.checks["bad"], CheckState::Deferred);
    assert_eq!(on_disk.checks["unnamed"], CheckState::Deferred);
    assert_eq!(on_disk.session_group, None);
}

#[test]
fn a_config_file_changed_by_a_stage_stops_the_next_check() {
    let _serial = one_at_a_time();
    let project = TempDir::new("check-guard");
    project.write(".mcp.json", b"original");
    let watched = project.path().join(".mcp.json");
    let guard = Box::new(move || match fs::read_to_string(&watched).as_deref() {
        Ok("original") => Ok(()),
        _ => Err(".mcp.json: changed since you confirmed".to_string()),
    });
    let ended = run_in(
        project.path(),
        workflow(vec![run_check("a", &["true"])], &["a"]),
        Setup {
            writes: vec![FileWrite {
                path: ".mcp.json".to_string(),
                content: "changed".to_string(),
                mtime_secs: None,
            }],
            guard,
            ..Setup::default()
        },
    );
    assert_eq!(blocked(&ended.run), Some(Reason::CheckFailed));
    assert_eq!(
        ended.reported[0].as_deref(),
        Some("check a: .mcp.json: changed since you confirmed")
    );
    assert_eq!(ended.run.checks["a"], CheckState::Deferred);
}
