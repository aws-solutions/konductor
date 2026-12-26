// SPDX-License-Identifier: Apache-2.0
//! The key table: one slice tag per key, and the subset rule (D3): a build at slice N honors the keys of slices 1 to N,
//! and names the slice of any later key.

mod common;

use std::collections::BTreeMap;

use common::{check, codes, VALID};
use workflow_core::keys::{
    is_honored, is_stage_kind, status, KeyStatus, Slice, ALL_SLICES, BUILD_SLICE,
    INTENT_STRING_FORM, KEY_TABLE, SKIPPED_SLICES,
};
use workflow_core::Code;

/// Every key the spec names, with its slice: "Keys", "Reserved keys" and "Planned keys".
const SPEC_KEYS: &[(&str, &str)] = &[
    ("format", "1"),
    ("name", "1"),
    ("version", "1"),
    ("intent", "1"),
    ("intent.outcome", "1"),
    ("intent.accept", "1"),
    ("intent.accept[].id", "1"),
    ("intent.accept[].file", "1"),
    ("intent.accept[].run", "3a"),
    ("params", "1"),
    ("params.goal", "1"),
    ("params.goal.description", "1"),
    ("params.goal.default", "1"),
    ("params.<name>", "2"),
    ("params.<name>.type", "2"),
    ("params.<name>.description", "2"),
    ("params.<name>.default", "2"),
    ("params.<name>.required", "2"),
    ("stages", "1"),
    ("stages[].name", "1"),
    ("stages[].agent", "1"),
    ("stages[].prompt", "1"),
    ("stages[].prompt_file", "1"),
    ("stages[].outcome", "1"),
    ("stages[].outputs", "2"),
    ("stages[].outputs.<name>", "2"),
    ("stages[].done_when", "3a"),
    ("stages[].typed_input", "3a"),
    ("intent.writes", "3b"),
    ("stages[].run", "3b"),
    ("stages[].on_fail", "4"),
    ("stages[].max_iterations", "4"),
    ("stages[].on_exhausted", "4"),
    ("stages[].human_review", "5"),
    ("stages[].human_input", "5"),
    ("stages[].parallel", "6"),
    ("stages[].uses", "7"),
    ("stages[].with", "7"),
    ("stages[].with.<name>", "7"),
    ("stages[].renamed_from", "8"),
    ("stages[].required", "8"),
    ("fallback_sop", "11b"),
    ("runner_options", "12"),
    ("stages[].effort", "13"),
    ("stages[].model", "13"),
    ("targets", "14"),
];

#[test]
fn every_key_has_exactly_one_slice_tag() {
    let mut seen: BTreeMap<&str, usize> = BTreeMap::new();
    for entry in KEY_TABLE {
        *seen.entry(entry.path).or_default() += 1;
    }
    let twice: Vec<_> = seen.iter().filter(|(_, n)| **n != 1).collect();
    assert_eq!(twice, Vec::<(&&str, &usize)>::new(), "a key with two tags");
}

#[test]
fn every_tag_is_a_slice_of_the_plan() {
    for entry in KEY_TABLE {
        assert!(
            ALL_SLICES.contains(&entry.slice),
            "{} has the tag {}",
            entry.path,
            entry.slice
        );
    }
    assert!(ALL_SLICES.contains(&BUILD_SLICE));
    assert!(ALL_SLICES.contains(&INTENT_STRING_FORM));
}

#[test]
fn the_slices_are_in_order_of_delivery_and_print_as_the_plan_writes_them() {
    let mut sorted = ALL_SLICES;
    sorted.sort();
    assert_eq!(sorted, ALL_SLICES);
    let names: Vec<String> = ALL_SLICES.iter().map(Slice::to_string).collect();
    assert_eq!(
        names,
        [
            "1", "2", "3a", "3b", "4", "5", "6", "7", "8", "9", "10", "11a", "11b", "12", "13",
            "14"
        ]
    );
    assert!(Slice::step(3, 'a') < Slice::step(3, 'b'));
    assert!(Slice::step(3, 'b') < Slice::whole(4));
    assert!(Slice::whole(2) < Slice::step(3, 'a'));
}

#[test]
fn the_table_holds_exactly_the_keys_of_the_spec_with_the_slices_of_the_spec() {
    let table: BTreeMap<&str, String> = KEY_TABLE
        .iter()
        .map(|e| (e.path, e.slice.to_string()))
        .collect();
    let spec: BTreeMap<&str, String> = SPEC_KEYS.iter().map(|(k, s)| (*k, s.to_string())).collect();
    assert_eq!(table, spec);
}

#[test]
fn a_build_at_each_slice_honors_the_keys_up_to_it_and_names_the_slice_of_the_rest() {
    for build in ALL_SLICES {
        for entry in KEY_TABLE {
            let (prefix, name) = split(entry.path);
            let expected = if is_honored(entry.slice, build) {
                KeyStatus::Honored
            } else {
                KeyStatus::Later(entry.slice)
            };
            assert_eq!(
                status(&prefix, &name, build),
                expected,
                "{} at slice {build}",
                entry.path
            );
        }
    }
}

/// A key path as the prefix of its mapping and its own name, as the checker looks keys up. A `params.<name>` entry is
/// looked up by any name under `params.`.
fn split(path: &str) -> (String, String) {
    if path == "params.<name>" {
        return ("params.".into(), "some_param".into());
    }
    if path == "stages[].outputs.<name>" {
        return ("stages[].outputs.".into(), "some-output".into());
    }
    if let Some(field) = path.strip_prefix("params.<name>.") {
        return ("params.<name>.".into(), field.into());
    }
    match path.rfind(['.', ']']) {
        Some(at) if path.as_bytes()[at] == b'.' => {
            (path[..=at].to_string(), path[at + 1..].to_string())
        }
        Some(at) => (path[..=at].to_string(), String::new()),
        None => (String::new(), path.to_string()),
    }
}

#[test]
fn a_key_that_no_slice_plans_is_unknown_at_every_build() {
    for build in ALL_SLICES {
        assert_eq!(status("", "bogus", build), KeyStatus::Unknown);
        assert_eq!(status("stages[].", "bogus", build), KeyStatus::Unknown);
        assert_eq!(status("intent.", "description", build), KeyStatus::Unknown);
    }
}

#[test]
fn the_stage_kind_keys_are_agent_and_the_kinds_of_later_slices() {
    for name in ["agent", "run", "human_review", "human_input", "uses"] {
        assert!(is_stage_kind(name), "{name}");
    }
    for name in [
        "name",
        "prompt",
        "prompt_file",
        "outputs",
        "done_when",
        "parallel",
        "bogus",
    ] {
        assert!(!is_stage_kind(name), "{name}");
    }
}

// --- The checker names the slice of each later key -------------------------------------------------------------------

/// The base workflow with the key at `path` added, written the way the key is written.
fn with_key(path: &str) -> String {
    let edit = |from: &str, to: &str| VALID.replacen(from, to, 1);
    match path {
        "params.goal" => format!("{VALID}params:\n  goal: {{}}\n"),
        "params.<name>" => format!("{VALID}params:\n  diff_input:\n    description: x\n"),
        "params.<name>.type" => format!("{VALID}params:\n  diff_input:\n    type: string\n"),
        "params.<name>.description" => {
            format!("{VALID}params:\n  diff_input:\n    description: x\n")
        }
        "params.<name>.default" => format!("{VALID}params:\n  diff_input:\n    default: x\n"),
        "params.<name>.required" => format!("{VALID}params:\n  diff_input:\n    required: true\n"),
        "stages[].outputs" | "stages[].outputs.<name>" => edit(
            "    agent: k-architect",
            "    agent: k-architect\n    outputs:\n      design: DESIGN.md",
        ),
        // On an agent stage, so that a build that does not read `uses` reports `with` alone.
        "stages[].with" | "stages[].with.<name>" => edit(
            "    agent: k-architect",
            "    agent: k-architect\n    with:\n      target: plan.md",
        ),
        "intent.accept[].run" => edit(
            "  outcome: Do it.",
            "  outcome: Do it.\n  accept:\n    - id: a\n      run: [make, test]",
        ),
        _ if path.starts_with("intent.accept[].") => {
            let key = path.trim_start_matches("intent.accept[].");
            edit(
                "  outcome: Do it.",
                &format!("  outcome: Do it.\n  accept:\n    - id: a\n      {key}: x"),
            )
        }
        _ if path.starts_with("intent.") => {
            let key = path.trim_start_matches("intent.");
            edit(
                "  outcome: Do it.",
                &format!("  outcome: Do it.\n  {key}: x"),
            )
        }
        _ if path.starts_with("params.goal.") => {
            let key = path.trim_start_matches("params.goal.");
            format!("{VALID}params:\n  goal:\n    {key}: x\n")
        }
        _ if path.starts_with("stages[].") => {
            let key = path.trim_start_matches("stages[].");
            edit(
                "    agent: k-architect",
                &format!("    agent: k-architect\n    {key}: x"),
            )
        }
        _ => format!("{VALID}{path}: x\n"),
    }
}

#[test]
fn a_key_of_a_later_slice_is_not_supported_and_the_diagnostic_carries_its_slice() {
    for entry in KEY_TABLE
        .iter()
        .filter(|e| !is_honored(e.slice, BUILD_SLICE))
    {
        let checked = check(&with_key(entry.path));
        let reported: Vec<_> = checked
            .diagnostics
            .iter()
            .filter(|d| d.code == Code::NotSupportedByThisBuild)
            .collect();
        assert_eq!(
            reported.len(),
            1,
            "{}: {:#?}",
            entry.path,
            checked.diagnostics
        );
        let message = &reported[0].message;
        assert_eq!(reported[0].slice, Some(entry.slice), "{}", entry.path);
        // A later key is not read into, so a key under one is reported as the key that holds it.
        let shown = entry
            .path
            .strip_suffix(".<name>")
            .filter(|parent| KEY_TABLE.iter().any(|e| e.path == *parent))
            .unwrap_or(entry.path);
        assert!(
            message.contains(&format!("`{shown}`")),
            "{}: {message}",
            entry.path
        );
        // The message is plain. The slice is in the field, not in the text.
        assert!(!message.contains("slice"), "{}: {message}", entry.path);
        assert!(
            !checked
                .diagnostics
                .iter()
                .any(|d| d.code == Code::UnknownKey),
            "{}",
            entry.path
        );
    }
}

#[test]
fn a_key_of_this_slice_is_never_reported_as_not_supported() {
    for entry in KEY_TABLE
        .iter()
        .filter(|e| is_honored(e.slice, BUILD_SLICE))
    {
        let checked = check(&with_key(entry.path));
        assert!(
            !codes(&checked).contains(&"NOT_SUPPORTED_BY_THIS_BUILD")
                && !codes(&checked).contains(&"UNKNOWN_KEY"),
            "{}: {:#?}",
            entry.path,
            checked.diagnostics
        );
    }
}

#[test]
fn a_later_key_is_not_read_into_so_nothing_inside_it_is_reported() {
    let text = VALID.replacen(
        "    agent: k-architect",
        "    agent: k-architect\n    parallel:\n      Bad-Name: [not, a, path]\n      other: {a: 1}",
        1,
    );
    assert_eq!(codes(&check(&text)), ["NOT_SUPPORTED_BY_THIS_BUILD"]);
}

#[test]
fn the_slice_of_the_diagnostic_matches_the_reserved_keys_table_of_the_spec() {
    // A key that this build reads has no such diagnostic.
    for (path, tag) in SPEC_KEYS.iter().filter(|(path, _)| {
        let entry = KEY_TABLE.iter().find(|e| e.path == *path).unwrap();
        !is_honored(entry.slice, BUILD_SLICE)
    }) {
        let checked = check(&with_key(path));
        let slice = checked
            .diagnostics
            .iter()
            .find(|d| d.code == Code::NotSupportedByThisBuild)
            .and_then(|d| d.slice)
            .map(|s| s.to_string());
        assert_eq!(slice.as_deref(), Some(*tag), "{path}");
    }
}

#[test]
fn the_slice_is_not_in_the_json_of_a_diagnostic() {
    let checked = check(&with_key("stages[].outputs"));
    assert!(!checked.report_json().compact().contains("slice"));
}

// --- A table path is not a key -------------------------------------------------------------------------------------

#[test]
fn a_key_written_as_a_table_path_is_an_unknown_key() {
    let edit = |from: &str, to: &str| VALID.replacen(from, to, 1);
    let cases = [
        // At the top level, as a key of the root mapping.
        (format!("{VALID}intent.outcome: x\n"), "intent.outcome"),
        (format!("{VALID}params.goal.type: x\n"), "params.goal.type"),
        (format!("{VALID}stages[].name: x\n"), "stages[].name"),
        (format!("{VALID}params.<name>: x\n"), "params.<name>"),
        // Inside a mapping, with part of the path as the key.
        (
            edit("  outcome: Do it.", "  outcome: Do it.\n  accept[].id: x"),
            "intent.accept[].id",
        ),
        (
            edit("  outcome: Do it.", "  outcome: Do it.\n  accept.id: x"),
            "intent.accept.id",
        ),
        (
            edit(
                "    agent: k-architect",
                "    agent: k-architect\n    stages[].prompt: x",
            ),
            "stages.plan.stages[].prompt",
        ),
    ];
    for (text, path) in cases {
        let checked = check(&text);
        assert_eq!(
            codes(&checked),
            ["UNKNOWN_KEY"],
            "{path}: {:#?}",
            checked.diagnostics
        );
        assert!(checked.diagnostics[0].slice.is_none(), "{path}");
    }
}

#[test]
fn a_param_with_a_dot_in_its_name_is_a_param_with_a_bad_name() {
    let checked = check(&format!("{VALID}params:\n  goal.type: x\n"));
    assert_eq!(codes(&checked), ["INVALID_NAME"]);
}

#[test]
fn status_refuses_a_name_that_holds_part_of_a_path() {
    for name in ["intent.outcome", "accept[].id", "a<b", "x]"] {
        for prefix in ["", "intent.", "stages[]."] {
            assert_eq!(
                status(prefix, name, BUILD_SLICE),
                KeyStatus::Unknown,
                "{prefix}{name}"
            );
        }
    }
}

// --- A key that is read has an effect --------------------------------------------------------------------------------

/// The keys that cannot make the resolved workflow differ on their own, and why. A container is covered by the keys
/// inside it, `format` has one valid value, and `name` must equal the file name that is its default.
const NO_EFFECT_ON_ITS_OWN: &[&str] = &[
    "format",
    "name",
    "intent",
    "params",
    "params.goal",
    "stages",
];

/// The base workflow with a `run` check that no stage names, which a `done_when` needs to name.
fn with_checks_only() -> String {
    VALID.replacen(
        "  outcome: Do it.",
        "  outcome: Do it.\n  accept:\n    - id: a\n      run: [make]",
        1,
    )
}

/// The base workflow with the key at `path` set to a valid value that differs from the default.
fn with_effective_key(path: &str) -> String {
    let edit = |from: &str, to: &str| VALID.replacen(from, to, 1);
    let stage = |lines: &str| {
        edit(
            "    agent: k-architect",
            &format!("    agent: k-architect\n{lines}"),
        )
    };
    match path {
        "version" => edit("version: 0.1.0", "version: 0.2.0"),
        "intent.outcome" => edit("outcome: Do it.", "outcome: Do something else."),
        "intent.accept" | "intent.accept[].id" | "intent.accept[].file" => edit(
            "  outcome: Do it.",
            "  outcome: Do it.\n  accept:\n    - id: a\n      file: A.md",
        ),
        "intent.accept[].run" => edit(
            "  outcome: Do it.",
            "  outcome: Do it.\n  accept:\n    - id: a\n      run: [make, test]",
        ),
        "stages[].done_when" => with_checks_only().replacen(
            "    agent: k-architect",
            "    agent: k-architect\n    done_when: [a]",
            1,
        ),
        "params.goal.description" => {
            format!("{VALID}params:\n  goal:\n    description: What to do.\n")
        }
        "params.goal.default" => format!("{VALID}params:\n  goal:\n    default: Do it.\n"),
        "params.<name>" => format!("{VALID}params:\n  topic: {{}}\n"),
        "params.<name>.type" => format!("{VALID}params:\n  topic:\n    type: string\n"),
        "params.<name>.description" => format!("{VALID}params:\n  topic:\n    description: x\n"),
        "params.<name>.default" => format!("{VALID}params:\n  topic:\n    default: x\n"),
        "params.<name>.required" => format!("{VALID}params:\n  topic:\n    required: true\n"),
        "stages[].name" => edit("name: plan", "name: build"),
        "stages[].agent" => edit("agent: k-architect", "agent: k-developer"),
        "stages[].prompt" => stage("    prompt: Plan it.\n"),
        "stages[].prompt_file" => stage("    prompt_file: plan.md\n"),
        "stages[].outcome" => stage("    outcome: A plan.\n"),
        "stages[].typed_input" => stage("    typed_input: true\n"),
        "stages[].on_fail" => stage("    on_fail: plan\n"),
        "stages[].max_iterations" => stage("    on_fail: plan\n    max_iterations: 5\n"),
        "stages[].on_exhausted" => stage("    on_fail: plan\n    on_exhausted: continue\n"),
        "stages[].human_review" => {
            edit("    agent: k-architect", "    human_review: Read the plan.")
        }
        "stages[].human_input" => edit(
            "    agent: k-architect",
            "    human_input: What should the plan cover?\n    outputs: { scope: SCOPE.md }",
        ),
        "stages[].uses" => edit("    agent: k-architect", "    uses: review-code"),
        "stages[].with" | "stages[].with.<name>" => edit(
            "    agent: k-architect",
            "    uses: review-code\n    with: { target: plan.md }",
        ),
        "stages[].outputs" | "stages[].outputs.<name>" => {
            stage("    outputs:\n      design: DESIGN.md\n")
        }
        other => panic!("{other} is honored by this build and the test has no value for it"),
    }
}

#[test]
fn every_key_this_build_honors_changes_the_resolved_workflow() {
    let base = check(VALID).workflow.expect("the base workflow");
    let source = common::MemorySource::with("plan.md", b"Plan it.\n");
    for entry in KEY_TABLE
        .iter()
        .filter(|e| is_honored(e.slice, BUILD_SLICE))
    {
        if NO_EFFECT_ON_ITS_OWN.contains(&entry.path) {
            continue;
        }
        let checked = common::check_with(&with_effective_key(entry.path), &source);
        assert_eq!(
            checked.diagnostics,
            vec![],
            "{}: the value is not a valid one",
            entry.path
        );
        let resolved = checked.workflow.expect("a valid workflow");
        // A key that is read and dropped leaves the workflow as the base. A key that needs another key to be valid
        // is held against a base that has that key, so that only the key under test differs.
        let base = match entry.path {
            "stages[].done_when" => check(&with_checks_only())
                .workflow
                .expect("a base with a check"),
            // The two keys of a loop differ from the defaults of a loop that has only `on_fail`.
            "stages[].max_iterations" | "stages[].on_exhausted" => check(&VALID.replacen(
                "    agent: k-architect",
                "    agent: k-architect\n    on_fail: plan",
                1,
            ))
            .workflow
            .expect("a base with a loop"),
            // `with` is a key of a `uses` stage.
            "stages[].with" | "stages[].with.<name>" => {
                check(&VALID.replacen("    agent: k-architect", "    uses: review-code", 1))
                    .workflow
                    .expect("a base with a uses stage")
            }
            _ => base.clone(),
        };
        assert_ne!(
            resolved, base,
            "{} has no effect on the workflow",
            entry.path
        );
    }
}

#[test]
fn a_build_skips_the_slices_of_the_list_even_when_it_is_past_them() {
    if cfg!(feature = "preview-slice-7") {
        assert_eq!(SKIPPED_SLICES, [Slice::step(3, 'b'), Slice::whole(6)]);
    } else {
        assert_eq!(SKIPPED_SLICES, [Slice::step(3, 'b')]);
    }
    let at_four = Slice::whole(4);
    assert!(!is_honored(Slice::step(3, 'b'), at_four));
    assert_eq!(
        status("intent.", "writes", at_four),
        KeyStatus::Later(Slice::step(3, 'b'))
    );
    assert_eq!(
        status("stages[].", "run", at_four),
        KeyStatus::Later(Slice::step(3, 'b'))
    );
    assert_eq!(status("stages[].", "on_fail", at_four), KeyStatus::Honored);
    assert!(is_honored(Slice::step(3, 'a'), at_four));
}

/// The keys that no code of this build serves are not supported, whether or not the preview feature is on.
#[test]
fn this_build_does_not_support_the_keys_of_the_skipped_slices() {
    for (prefix, name) in [
        ("intent.", "writes"),
        ("stages[].", "run"),
        ("stages[].", "parallel"),
    ] {
        assert!(
            matches!(status(prefix, name, BUILD_SLICE), KeyStatus::Later(_)),
            "{prefix}{name}"
        );
    }
}

/// The release build is slice 5, and the `preview-slice-7` feature makes it 7.
#[test]
fn this_build_is_slice_5() {
    let expected = if cfg!(feature = "preview-slice-7") {
        7
    } else {
        5
    };
    assert_eq!(BUILD_SLICE, Slice::whole(expected));
}
