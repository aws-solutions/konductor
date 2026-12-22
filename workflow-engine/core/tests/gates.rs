// SPDX-License-Identifier: Apache-2.0
//! The gate keys of slice 5: `human_review` and `human_input`.
#![cfg(feature = "preview-slice-5")]

mod common;

use common::{check, codes, only};

const HEAD: &str = "format: konductor/1
version: 0.1.0
intent:
  outcome: Do it.
stages:
";

/// A workflow from raw stage blocks. Each block is the lines of one stage, with no indent.
fn wf(stages: &[&str]) -> String {
    let mut text = HEAD.to_string();
    for stage in stages {
        for (i, line) in stage.lines().enumerate() {
            text.push_str(if i == 0 { "  - " } else { "    " });
            text.push_str(line);
            text.push('\n');
        }
    }
    text
}

const AGENT: &str = "name: write\nagent: k-developer";

fn input(extra: &str) -> String {
    format!("name: ask\nhuman_input: What?\n{extra}")
}

fn review(extra: &str) -> String {
    format!("name: ok\nhuman_review: Look.\n{extra}")
}

#[test]
fn the_example_of_the_spec_is_ok() {
    let text = wf(&[
        "name: scope\nhuman_input: Which part?\noutputs: { area: SCOPE.md }",
        "name: write\nagent: k-developer\noutputs: { code: src/feature.py }",
        "name: approve\nhuman_review: Read it.\noutputs: { note: REVIEW-NOTES.md }\non_fail: write\nmax_iterations: 3",
    ]);
    let checked = check(&text);
    assert_eq!(checked.diagnostics, vec![]);
    let json = checked.workflow.unwrap().to_json().compact();
    assert!(
        json.contains("human_review") && json.contains("human_input"),
        "{json}"
    );
}

#[test]
fn a_review_needs_no_outputs() {
    assert_eq!(check(&wf(&[&review("")])).diagnostics, vec![]);
}

#[test]
fn a_gate_with_an_agent_key_is_ambiguous_alone() {
    let text = wf(&["name: a\nagent: k-developer\nhuman_review: Look.\nprompt: x"]);
    assert_eq!(codes(&check(&text)), vec!["STAGE_KIND_AMBIGUOUS"]);
    let text =
        wf(&["name: a\nhuman_review: Look.\nhuman_input: What?\noutputs: { a: a.md, b: b.md }"]);
    assert_eq!(codes(&check(&text)), vec!["STAGE_KIND_AMBIGUOUS"]);
}

#[test]
fn the_instruction_is_checked() {
    for bad in ["\"\"", "[a]"] {
        let text = wf(&[&format!("name: a\nhuman_review: {bad}")]);
        assert_eq!(check(&text).diagnostics.len(), 1, "{bad}");
    }
    let long = "x".repeat(2049);
    let c = check(&wf(&[&format!("name: a\nhuman_review: {long}")]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
    let ok = "x".repeat(2048);
    assert_eq!(
        check(&wf(&[&format!("name: a\nhuman_review: {ok}")])).diagnostics,
        vec![]
    );
    let c = check(&wf(&["name: a\nhuman_review: \"a\\u0007b\""]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
}

#[test]
fn input_outputs_are_required_and_not_empty() {
    assert_eq!(codes(&check(&wf(&[&input("")]))), vec!["MISSING_KEY"]);
    let c = check(&wf(&[&input("outputs: {}")]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
}

#[test]
fn input_outputs_take_at_most_eight_entries() {
    let eight: Vec<String> = (0..8).map(|i| format!("q{i}: a{i}.md")).collect();
    let c = check(&wf(&[&input(&format!(
        "outputs: {{ {} }}",
        eight.join(", ")
    ))]));
    assert_eq!(c.diagnostics, vec![]);
    let nine: Vec<String> = (0..9).map(|i| format!("q{i}: a{i}.md")).collect();
    let c = check(&wf(&[&input(&format!(
        "outputs: {{ {} }}",
        nine.join(", ")
    ))]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
}

#[test]
fn a_review_takes_one_output() {
    let c = check(&wf(&[&review("outputs: { a: a.md, b: b.md }")]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
}

#[test]
fn a_path_twice_is_refused_at_the_later_one() {
    let c = check(&wf(&[&input("outputs: { a: a.md, b: A.MD }")]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
    let c = check(&wf(&[
        "name: write\nagent: k-developer\noutputs: { a: out.md }",
        &review("outputs: { note: OUT.md }"),
    ]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
}

#[test]
fn keys_that_need_a_session_are_refused_on_a_gate() {
    for key in ["prompt: x", "done_when: [a]", "typed_input: x"] {
        let c = check(&wf(&[&review(key)]));
        assert_eq!(codes(&c), vec!["INVALID_VALUE"], "{key}");
    }
}

#[test]
fn loop_keys_are_for_a_review_only() {
    let c = check(&wf(&[AGENT, &review("on_fail: write")]));
    assert_eq!(c.diagnostics, vec![]);
    let c = check(&wf(&[
        AGENT,
        &input("outputs: { a: a.md }\non_fail: write"),
    ]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
    let c = check(&wf(&[&input("outputs: { a: a.md }\nmax_iterations: 2")]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
}

#[test]
fn a_review_cannot_continue_when_exhausted() {
    let c = check(&wf(&[
        AGENT,
        &review("on_fail: write\non_exhausted: continue"),
    ]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
    let c = check(&wf(&[AGENT, &review("on_exhausted: continue")]));
    assert_eq!(codes(&c), vec!["MISSING_KEY"]);
}

#[test]
fn an_input_in_a_loop_body_is_refused_at_the_on_fail() {
    let c = check(&wf(&[
        AGENT,
        &input("outputs: { a: a.md }"),
        &review("on_fail: write"),
    ]));
    let d = only(&c);
    assert_eq!(d.code.as_str(), "INVALID_VALUE");
    assert!(d.path.ends_with("on_fail"), "{}", d.path);
}

#[test]
fn a_review_in_a_loop_body_is_fine() {
    let c = check(&wf(&[
        AGENT,
        &review(""),
        "name: last\nagent: k-developer\non_fail: write",
    ]));
    assert_eq!(c.diagnostics, vec![]);
}

fn path_code(path: &str) -> Vec<&'static str> {
    codes(&check(&wf(&[&review(&format!(
        "outputs: {{ n: \"{path}\" }}"
    ))])))
}

#[test]
fn output_paths_that_a_person_must_not_write_are_refused() {
    for path in [
        ".git/config",
        "vendor/x/.git/hooks/pre-commit",
        "a/.GIT/b",
        "a/.Git",
        ".konductor/memory/MEMORY.md",
        ".mcp.json",
        ".claude/settings.json",
        ".claude/settings.local.json",
        ".kiro/settings/mcp.json",
        ".kiro/agents/x.json",
        ".claude/agents/x.md",
        ".claude/commands/x.md",
        ".claude/skills/x/SKILL.md",
        ".claude/hooks/x.sh",
        "a\\u0007b.md",
    ] {
        assert_eq!(path_code(path), vec!["INVALID_VALUE"], "{path}");
    }
}

#[test]
fn ordinary_output_paths_are_accepted() {
    for path in [
        "NOTE.md",
        "docs/a.md",
        "src/.gitignore",
        "a/.konductor/x",
        ".claude/notes.md",
    ] {
        assert_eq!(path_code(path), Vec::<&str>::new(), "{path}");
    }
}

#[test]
fn a_dot_dot_path_never_reaches_the_gate_check() {
    assert_eq!(path_code("a/../.git/x"), vec!["INVALID_VALUE"]);
}

#[test]
fn the_stage_prompt_with_a_gate_before_and_after_matches_its_golden_file() {
    let text = wf(&[
        "name: scope\nhuman_input: What?\noutputs: { a: SCOPE.md }",
        AGENT,
        "name: approve\nhuman_review: Look.",
    ]);
    let workflow = check(&text).workflow.unwrap();
    let prompt = workflow_core::stage_prompt("g", "o", &workflow.stages, 1);
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/golden/gates-middle-stage.txt");
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        std::fs::write(&path, &prompt).unwrap();
    }
    assert_eq!(prompt, std::fs::read_to_string(&path).unwrap());
}

#[test]
fn a_gate_in_a_loop_body_adds_no_sessions_to_the_worst_case() {
    let stages = [
        "name: a\nagent: k-developer",
        "name: b\nagent: k-developer",
        "name: c\nagent: k-developer",
        "name: d\nagent: k-developer",
        "name: e\nagent: k-developer",
        &review("on_fail: a\nmax_iterations: 20"),
    ];
    assert_eq!(check(&wf(&stages)).diagnostics, vec![]);
}

/// The path of the one diagnostic, and its code.
fn at(stages: &[&str]) -> (String, String) {
    let c = check(&wf(stages));
    let d = only(&c);
    (d.code.as_str().to_string(), d.path.clone())
}

#[test]
fn each_gate_diagnostic_is_reported_where_the_spec_says() {
    let at_path = |stages: &[&str], code: &str, path: &str| {
        assert_eq!(at(stages), (code.to_string(), path.to_string()));
    };
    at_path(
        &["name: a\nhuman_review: [x]"],
        "WRONG_TYPE",
        "stages.a.human_review",
    );
    at_path(
        &[&input("outputs: {}")],
        "INVALID_VALUE",
        "stages.ask.outputs",
    );
    at_path(
        &[&review("outputs: { a: a.md, b: b.md }")],
        "INVALID_VALUE",
        "stages.ok.outputs.b",
    );
    let nine: Vec<String> = (0..9).map(|i| format!("q{i}: a{i}.md")).collect();
    at_path(
        &[&input(&format!("outputs: {{ {} }}", nine.join(", ")))],
        "INVALID_VALUE",
        "stages.ask.outputs.q8",
    );
    at_path(
        &[&input("outputs: { a: a.md }\nmax_iterations: 2")],
        "INVALID_VALUE",
        "stages.ask.max_iterations",
    );
    at_path(
        &[AGENT, &review("on_fail: write\non_exhausted: continue")],
        "INVALID_VALUE",
        "stages.ok.on_exhausted",
    );
    at_path(
        &[
            "name: write\nagent: k-developer\noutputs: { a: x.md }",
            &review("outputs: { n: X.md }"),
        ],
        "INVALID_VALUE",
        "stages.ok.outputs.n",
    );
}

#[test]
fn a_stage_with_two_gate_keys_still_has_its_outputs_for_references() {
    let text = wf(&[
        "name: a\nhuman_review: R\nhuman_input: I\noutputs: { x: X.md }",
        "name: b\nagent: k-developer\nprompt: Read {a.x}.",
    ]);
    assert_eq!(codes(&check(&text)), vec!["STAGE_KIND_AMBIGUOUS"]);
}

#[test]
fn a_bad_path_that_is_also_shared_is_reported_once() {
    let c = check(&wf(&[&review("outputs: { n: n.md, m: N.md }")]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
    let c = check(&wf(&[
        "name: write\nagent: k-developer\noutputs: { a: .git/x }",
        &review("outputs: { n: .GIT/x }"),
    ]));
    assert_eq!(codes(&c), vec!["INVALID_VALUE"]);
}
