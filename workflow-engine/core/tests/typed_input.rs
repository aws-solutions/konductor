// SPDX-License-Identifier: Apache-2.0
//! The stage key `typed_input`: a boolean, off unless the file turns it on, in the view only when on.

mod common;

use common::{check, codes, only, VALID};
use workflow_core::keys::{status, KeyStatus};
use workflow_core::BUILD_SLICE;

fn with_typed_input(value: &str) -> String {
    VALID.replacen(
        "    agent: k-architect\n",
        &format!("    agent: k-architect\n    typed_input: {value}\n"),
        1,
    )
}

#[test]
fn typed_input_is_a_key_this_build_honors() {
    assert_eq!(
        status("stages[].", "typed_input", BUILD_SLICE),
        KeyStatus::Honored
    );
}

#[test]
fn a_stage_takes_typed_input_only_when_the_file_says_true() {
    let read = |text: &str| check(text).workflow.expect("valid").stages[0].typed_input;
    assert!(!read(VALID));
    assert!(!read(&with_typed_input("false")));
    assert!(read(&with_typed_input("true")));
    // Every spelling of a boolean the YAML core schema takes reads the same, as the canvas stub reads it.
    for (text, on) in [
        ("True", true),
        ("TRUE", true),
        ("False", false),
        ("FALSE", false),
    ] {
        assert_eq!(read(&with_typed_input(text)), on, "{text}");
    }
}

#[test]
fn the_view_names_typed_input_only_when_it_is_on() {
    let view = |text: &str| check(text).workflow.expect("valid").to_json().compact();
    assert!(!view(VALID).contains("typed_input"));
    assert!(!view(&with_typed_input("false")).contains("typed_input"));
    assert!(view(&with_typed_input("true")).contains("\"typed_input\":true"));
}

#[test]
fn a_typed_input_that_is_not_a_boolean_is_wrong_type() {
    for value in ["yes", "\"true\"", "1", "[true]", "null"] {
        let checked = check(&with_typed_input(value));
        assert_eq!(codes(&checked), ["WRONG_TYPE"], "{value}");
        let diagnostic = only(&checked);
        assert_eq!(
            diagnostic.message, "`typed_input` must be `true` or `false`.",
            "{value}"
        );
        assert!(checked.workflow.is_none(), "{value}");
    }
}
