// SPDX-License-Identifier: Apache-2.0
//! The stage kind of slice 7: `uses`, and the keys a `uses` stage takes.
#![cfg(feature = "preview-slice-7")]

mod common;

use common::{check, check_with, codes, only, place, MemorySource};

const HEAD: &str = "format: konductor/1
version: 0.1.0
intent:
  outcome: Do it.
  accept:
    - id: a
      file: A.md
stages:
  - name: write
    agent: k-developer
";

/// The workflow with a stage `check` after `write`, from the lines of `check` after its name, with no indent. The
/// first of those lines is line 12.
fn wf(lines: &str) -> String {
    let mut text = format!("{HEAD}  - name: check\n");
    for line in lines.lines() {
        text.push_str("    ");
        text.push_str(line);
        text.push('\n');
    }
    text
}

/// The one diagnostic of a check: its code, its path and its place.
fn one(lines: &str) -> (&'static str, String, (usize, usize, usize, usize)) {
    let checked = check(&wf(lines));
    let d = only(&checked);
    (d.code.as_str(), d.path.clone(), place(d))
}

#[test]
fn a_uses_stage_checks_clean_and_its_target_is_not_read() {
    // A target that would not check clean is beside it, so a check that read it would report.
    let source = MemorySource::with("review-code.yml", b"stages: 5\n");
    let checked = check_with(
        &wf("uses: review-code\non_fail: write\nmax_iterations: 3"),
        &source,
    );
    assert_eq!(checked.diagnostics, vec![]);
    let workflow = checked.workflow.expect("valid");
    let stage = &workflow.stages[1];
    assert_eq!(stage.uses.as_deref(), Some("review-code"));
    assert_eq!(stage.agent, "");
    assert_eq!(stage.on_fail.as_ref().map(|r| r.max_iterations), Some(3));
}

#[test]
fn a_bare_name_and_a_library_name_are_clean() {
    for value in ["review-code", "library/review-code"] {
        let checked = check(&wf(&format!("uses: {value}")));
        assert_eq!(checked.diagnostics, vec![], "{value}");
    }
}

#[test]
fn uses_beside_agent_is_only_stage_kind_ambiguous() {
    assert_eq!(
        one("uses: review-code\nagent: k-developer\nprompt: Do it."),
        (
            "STAGE_KIND_AMBIGUOUS",
            "stages.check".to_string(),
            (11, 5, 15, 1)
        )
    );
}

#[test]
fn a_uses_value_that_is_not_a_string_is_wrong_type() {
    assert_eq!(
        one("uses: 5"),
        (
            "WRONG_TYPE",
            "stages.check.uses".to_string(),
            (12, 11, 12, 12)
        )
    );
}

#[test]
fn a_uses_value_that_is_not_a_workflow_name_is_invalid_name() {
    for value in ["a/b", "Library/x", "review-code.yml"] {
        let end = 11 + value.len();
        assert_eq!(
            one(&format!("uses: {value}")),
            (
                "INVALID_NAME",
                "stages.check.uses".to_string(),
                (12, 11, 12, end)
            ),
            "{value}"
        );
    }
}

#[test]
fn a_key_that_only_a_session_reads_is_invalid_value_at_its_value() {
    for line in ["prompt: Do it.", "prompt_file: p.md", "typed_input: true"] {
        let (key, value) = line.split_once(": ").unwrap();
        let column = 4 + key.len() + 3;
        assert_eq!(
            one(&format!("uses: review-code\n{line}")),
            (
                "INVALID_VALUE",
                format!("stages.check.{key}"),
                (13, column, 13, column + value.len())
            ),
            "{line}"
        );
    }
}

/// `parallel` is a key of slice 6, which this build skips, so it is not supported rather than refused for the kind.
#[test]
fn parallel_on_a_uses_stage_is_not_supported_by_this_build() {
    let checked = check(&wf("uses: review-code\nparallel: stop"));
    assert_eq!(codes(&checked), ["NOT_SUPPORTED_BY_THIS_BUILD"]);
}

#[test]
fn outcome_outputs_and_done_when_are_clean_on_a_uses_stage() {
    let checked = check(&wf(
        "uses: review-code\noutcome: A review.\noutputs: { review: REVIEW.md }\ndone_when: [a]",
    ));
    assert_eq!(checked.diagnostics, vec![]);
    let workflow = checked.workflow.expect("valid");
    let stage = &workflow.stages[1];
    assert_eq!(stage.outcome.as_deref(), Some("A review."));
    assert_eq!(
        stage.outputs,
        [("review".to_string(), "REVIEW.md".to_string())]
    );
    assert_eq!(stage.done_when, ["a"]);
}

#[test]
fn the_stage_prompt_lists_a_uses_stage_with_its_target_as_written() {
    let text = format!(
        "{HEAD}  - name: check\n    uses: library/review-code\n  - name: ship\n    uses: ship-it\n"
    )
    .replacen(
        "stages:\n",
        "stages:\n  - name: scope\n    uses: scope-it\n",
        1,
    );
    let workflow = check(&text).workflow.unwrap();
    let prompt = workflow_core::stage_prompt("g", "o", &workflow.stages, 1);
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/uses-middle-stage.txt");
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        std::fs::write(&path, &prompt).unwrap();
    }
    assert_eq!(prompt, std::fs::read_to_string(&path).unwrap());
}

#[test]
fn the_view_of_a_uses_stage_has_its_kind_and_value_and_no_agent() {
    let text = wf("uses: library/review-code");
    let workflow = check(&text).workflow.expect("valid");
    let view = workflow_core::view::workflow_view(&workflow, &text);
    let stages = view.get("stages").and_then(|s| s.as_array()).unwrap();
    let stage = &stages[1];
    assert_eq!(stage.get("kind").and_then(|k| k.as_str()), Some("uses"));
    assert_eq!(
        stage.get("uses").and_then(|k| k.as_str()),
        Some("library/review-code")
    );
    assert!(stage.get("agent").is_none(), "{}", view.compact());
}
