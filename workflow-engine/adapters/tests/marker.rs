// SPDX-License-Identifier: Apache-2.0
//! The marker that a real launch carries and records. Linux only: a marker is made only where `/proc` can be read.
#![cfg(target_os = "linux")]

use workflow_adapters::SystemLauncher;
use workflow_core::ports::{
    is_marker, Launch, LaunchEnd, ProcessGroup, ProcessLauncher, MARKER_VAR,
};

/// Launches `sh -c 'echo $KONDUCTOR_SESSION_MARKER'` and gives what it printed and the group that was recorded.
fn launch_echo_marker() -> (String, ProcessGroup) {
    let mut recorded = None;
    let launched = SystemLauncher::with_grace_ms(200).launch(
        &Launch {
            program: "sh",
            args: &["-c".to_string(), format!("echo ${MARKER_VAR}")],
            cwd: "/",
            time_limit_ms: 30_000,
            keep_output_bytes: 1000,
            keep_head_bytes: 0,
            merge_errors: false,
            input: None,
        },
        &mut |group| {
            recorded = Some(group.clone());
            Ok(())
        },
    );
    assert_eq!(launched.end, LaunchEnd::Exited(0), "{launched:?}");
    (
        launched.output.trim().to_string(),
        recorded.expect("a recorded group"),
    )
}

#[test]
fn a_session_carries_the_marker_that_was_recorded() {
    let (printed, group) = launch_echo_marker();
    assert!(is_marker(&printed), "{printed:?}");
    assert_eq!(group.marker.as_deref(), Some(printed.as_str()));
}

#[test]
fn markers_are_32_hex_and_differ_between_launches() {
    let (first, _) = launch_echo_marker();
    let (second, _) = launch_echo_marker();
    for marker in [&first, &second] {
        assert_eq!(marker.len(), 32, "{marker}");
        assert!(is_marker(marker), "{marker}");
    }
    assert_ne!(first, second);
}
