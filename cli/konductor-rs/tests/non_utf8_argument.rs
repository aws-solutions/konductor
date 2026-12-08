// SPDX-License-Identifier: Apache-2.0
//
// non_utf8_argument.rs: a command-line argument that is not UTF-8 is a bad invocation. The program exits 64 with a
// message that does not repeat the bytes, and never panics, whichever command and flag carry the argument.

// EGRESS_GUARD_EXEMPT_TELEMETRY_UNREACHABLE: every case ends at the argument check or at `--version`, before any command
// runs, so no telemetry event is made.

#![cfg(unix)]

use std::ffi::OsString;
use std::os::unix::ffi::OsStringExt;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const EXIT_USAGE_ERROR: i32 = 64;

/// An argument that is not UTF-8: `a`, a byte no UTF-8 text holds, then `=b`.
fn bad() -> OsString {
    OsString::from_vec(vec![b'a', 0xff, b'=', b'b'])
}

/// A home folder for one run of the binary. Its name holds the process number, a counter and the time, so a folder that
/// an earlier run left (a process number is given out again) is never the one a test gets, and it is removed when the
/// value is dropped.
struct Home(PathBuf);

impl Home {
    fn new(label: &str) -> Home {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos());
        let dir = std::env::temp_dir().join(format!(
            "konductor-non-utf8-{label}-{}-{}-{nanos}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&dir).expect("scratch home");
        Home(dir)
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn run_in(home: &Home, args: &[OsString]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_konductor"))
        .args(args)
        .env("HOME", &home.0)
        .env_remove("KONDUCTOR_LOG")
        .output()
        .expect("the binary starts")
}

fn run(label: &str, args: &[OsString]) -> Output {
    run_in(&Home::new(label), args)
}

fn os(text: &str) -> OsString {
    OsString::from(text)
}

/// What every refusal must look like: exit 64, no panic, and nothing of the argument in the message.
fn assert_refused(output: &Output, what: &str) {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert_eq!(
        output.status.code(),
        Some(EXIT_USAGE_ERROR),
        "{what}: {stderr}"
    );
    assert!(!stderr.contains("panicked"), "{what}: {stderr}");
    assert!(stderr.contains("not valid UTF-8"), "{what}: {stderr}");
    for shown in [&stderr, &stdout] {
        assert!(
            !shown.contains('\u{fffd}'),
            "{what}: the message shows the bad byte"
        );
        assert!(
            !shown.contains("a="),
            "{what}: the message repeats the argument"
        );
    }
}

#[test]
fn a_flag_value_that_is_not_utf8_is_a_usage_error_for_a_flow_command() {
    // The `--param` value of `flow run`.
    let output = run(
        "param",
        &[os("flow"), os("run"), os("plan"), os("--param"), bad()],
    );
    assert_refused(&output, "flow run --param");
}

#[test]
fn a_name_that_is_not_utf8_is_a_usage_error() {
    for command in ["check", "show", "view", "trust"] {
        let output = run(command, &[os("flow"), os(command), bad()]);
        assert_refused(&output, &format!("flow {command}"));
    }
}

#[test]
fn a_path_flag_that_is_not_utf8_is_a_usage_error_for_install_and_synth() {
    let output = run("install", &[os("install"), os("--from"), bad()]);
    assert_refused(&output, "install --from");
    let output = run("synth", &[os("synth"), os("--from"), bad()]);
    assert_refused(&output, "synth --from");
}

#[test]
fn the_argument_is_refused_even_where_clap_would_have_ignored_it() {
    // A global flag before the command, and the help flag, are no excuse for a panic or for another exit code.
    let output = run("verbose", &[os("--verbose"), os("doctor"), bad()]);
    assert_refused(&output, "doctor");
    let output = run("help", &[os("--help"), bad()]);
    assert_refused(&output, "--help");
}

#[test]
fn verify_run_with_json_keeps_its_one_object_on_standard_output() {
    let output = run(
        "verify-run",
        &[os("verify-run"), os("--json"), os("--session"), bad()],
    );
    assert_eq!(output.status.code(), Some(EXIT_USAGE_ERROR));
    let stdout = String::from_utf8_lossy(&output.stdout);
    let text = stdout.trim();
    assert!(text.starts_with('{') && text.ends_with('}'), "{text}");
    assert!(text.contains("not valid UTF-8"), "{text}");
    assert!(!text.contains('\u{fffd}') && !text.contains("a="), "{text}");
    assert!(
        output.stderr.is_empty(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn a_refused_invocation_is_logged_once_with_exit_64_and_no_raw_byte() {
    let scratch = Home::new("log");
    let output = run_in(&scratch, &[os("flow"), os("check"), bad()]);
    assert_eq!(output.status.code(), Some(EXIT_USAGE_ERROR));
    let log = std::fs::read(scratch.0.join(".konductor/logs/konductor.log")).expect("the log");
    let text = std::str::from_utf8(&log).expect("the log holds no byte that is not UTF-8");
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 1, "{text}");
    assert!(lines[0].ends_with("exit_code=64"), "{text}");
    assert!(lines[0].contains("flow"), "{text}");
}

#[test]
fn text_arguments_still_work() {
    let output = run("fine", &[os("--version")]);
    assert_eq!(output.status.code(), Some(0));
}
