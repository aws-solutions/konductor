// SPDX-License-Identifier: Apache-2.0
//! The keys that carry data between stages (slice 2): params, outputs and the references in a prompt. The cases mirror
//! the ones in the stub's validator tests, and the shared corpus holds the answers the two loaders agree on.

mod common;

use std::collections::BTreeMap;

use common::{check, check_with, codes, only, MemorySource, VALID};
use workflow_core::model::ParamType;
use workflow_core::runner::prepare;
use workflow_core::{Code, Workflow};

/// The base workflow with `to` in place of the first `from`.
fn edit(from: &str, to: &str) -> String {
    assert!(VALID.contains(from), "{from:?} is not in the base workflow");
    VALID.replacen(from, to, 1)
}

/// The base workflow with `extra` lines (already indented) after the `agent` line of the first stage.
fn with_stage_lines(extra: &str) -> String {
    edit(
        "    agent: k-architect",
        &format!("    agent: k-architect\n{extra}"),
    )
}

/// The base workflow with a `params:` section.
fn with_params(body: &str) -> String {
    format!("{VALID}params:\n{body}")
}

fn workflow_of(text: &str) -> Workflow {
    let checked = check(text);
    assert_eq!(checked.diagnostics, vec![], "{text}");
    checked.workflow.expect("a valid workflow")
}

// --- params ---------------------------------------------------------------------------------------------------------

#[test]
fn a_param_reads_its_type_description_default_and_required() {
    let workflow = workflow_of(&with_params(
        "  topic:\n    type: string\n    description: What to look at.\n    default: the README\n    required: false\n  pr_url:\n    required: true\n",
    ));
    let topic = &workflow.params["topic"];
    assert_eq!(topic.kind, Some(ParamType::String));
    assert_eq!(topic.description.as_deref(), Some("What to look at."));
    assert_eq!(topic.default.as_deref(), Some("the README"));
    assert_eq!(topic.required, Some(false));
    let pr_url = &workflow.params["pr_url"];
    assert_eq!(
        (pr_url.kind, pr_url.default.as_deref(), pr_url.required),
        (None, None, Some(true))
    );
    // The goal is a param of every workflow, declared or not.
    assert!(workflow.params.contains_key("goal"));
}

#[test]
fn required_reads_every_spelling_of_a_boolean() {
    for (text, value) in [
        ("True", true),
        ("TRUE", true),
        ("False", false),
        ("FALSE", false),
    ] {
        let workflow = workflow_of(&with_params(&format!("  topic:\n    required: {text}\n")));
        assert_eq!(workflow.params["topic"].required, Some(value), "{text}");
    }
}

#[test]
fn a_param_name_that_breaks_the_pattern_is_invalid_at_the_key() {
    for name in ["Bad-Name", "1st", "a-b", "_x", &"a".repeat(65)] {
        let checked = check(&with_params(&format!("  {name}: {{}}\n")));
        let d = only(&checked);
        assert_eq!(d.code, Code::InvalidName, "{name}");
        assert_eq!((d.line, d.column), (9, 3), "{name}");
    }
    // The longest name and the underscore are fine.
    let longest = "a".repeat(64);
    workflow_of(&with_params(&format!(
        "  {longest}: {{}}\n  diff_input: {{}}\n"
    )));
}

#[test]
fn a_param_must_be_a_mapping_and_may_have_only_its_own_keys() {
    let checked = check(&with_params("  topic: x\n"));
    assert_eq!(codes(&checked), ["WRONG_TYPE"]);
    let checked = check(&with_params("  topic:\n    defualt: x\n"));
    let d = only(&checked);
    assert_eq!(d.code, Code::UnknownKey);
    assert_eq!(d.suggestion.as_deref(), Some("default"));
    let checked = check(&with_params("  topic:\n    required: yes\n"));
    assert_eq!(codes(&checked), ["WRONG_TYPE"]);
    let checked = check(&with_params("  topic:\n    description: 5\n"));
    assert_eq!(codes(&checked), ["WRONG_TYPE"]);
}

#[test]
fn a_param_type_other_than_string_is_not_supported() {
    let checked = check(&with_params("  count:\n    type: integer\n"));
    let d = only(&checked);
    assert_eq!(d.code, Code::NotSupportedByThisBuild);
    assert_eq!(d.slice.map(|s| s.to_string()).as_deref(), Some("13"));
}

#[test]
fn a_repeated_param_name_is_a_duplicate_key() {
    let checked = check(&with_params("  topic: {}\n  topic: {}\n"));
    assert_eq!(codes(&checked), ["DUPLICATE_KEY"]);
}

#[test]
fn a_default_is_held_to_the_limit_of_a_value_sent_with_the_run() {
    let at_limit = "😀".repeat(65_536);
    workflow_of(&with_params(&format!(
        "  topic:\n    default: \"{at_limit}\"\n"
    )));
    let over = "x".repeat(65_537);
    let checked = check(&with_params(&format!(
        "  topic:\n    default: \"{over}\"\n"
    )));
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidValue);
    assert!(d.message.contains("65536"), "{}", d.message);
}

#[test]
fn the_default_of_the_goal_is_held_to_the_limit_of_a_goal() {
    // A run takes the default as its goal when `--goal` is not given, and refuses a goal over 2048 characters, so a
    // default over that is refused where it is written.
    let at_limit = "😀".repeat(2_048);
    workflow_of(&with_params(&format!(
        "  goal:\n    default: \"{at_limit}\"\n"
    )));
    let over = "x".repeat(2_049);
    let checked = check(&with_params(&format!("  goal:\n    default: \"{over}\"\n")));
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidValue);
    assert_eq!(d.path, "params.goal.default");
    assert!(d.message.contains("2048"), "{}", d.message);
}

#[test]
fn a_nul_character_in_a_default_a_prompt_or_a_prompt_file_is_invalid() {
    let cases = [
        with_params("  topic:\n    default: \"a\\0b\"\n"),
        with_params("  goal:\n    default: \"a\\0b\"\n"),
        with_stage_lines("    prompt: \"a\\0b\""),
    ];
    for text in cases {
        let checked = check(&text);
        let d = only(&checked);
        assert_eq!(d.code, Code::InvalidValue, "{text}");
        assert!(d.message.contains("NUL"), "{}", d.message);
    }
    let source = MemorySource::with("plan.md", b"a\0b");
    let checked = check_with(&with_stage_lines("    prompt_file: plan.md"), &source);
    let d = only(&checked);
    assert_eq!(
        (d.code, d.path.as_str()),
        (Code::InvalidValue, "stages.plan.prompt_file")
    );
    assert!(d.message.contains("NUL"), "{}", d.message);
}

// --- outputs --------------------------------------------------------------------------------------------------------

#[test]
fn outputs_are_read_in_the_order_of_the_file() {
    let workflow = workflow_of(&with_stage_lines(
        "    outputs:\n      zeta: Z.md\n      alpha: docs/A.md\n      mid-1: M.md\n",
    ));
    assert_eq!(
        workflow.stages[0].outputs,
        [
            ("zeta".to_string(), "Z.md".to_string()),
            ("alpha".to_string(), "docs/A.md".to_string()),
            ("mid-1".to_string(), "M.md".to_string()),
        ]
    );
    // An empty mapping declares nothing.
    assert!(
        workflow_of(&with_stage_lines("    outputs: {}\n")).stages[0]
            .outputs
            .is_empty()
    );
}

#[test]
fn an_output_name_that_breaks_the_pattern_is_invalid_at_the_key() {
    for name in ["Bad", "1st", "a_b", "-a", &"a".repeat(65)] {
        let checked = check(&with_stage_lines(&format!(
            "    outputs:\n      {name}: A.md\n"
        )));
        let d = only(&checked);
        assert_eq!(d.code, Code::InvalidName, "{name}");
        assert_eq!((d.line, d.column), (9, 7), "{name}");
    }
}

#[test]
fn an_output_path_follows_the_path_rules() {
    for path in [
        "/etc/passwd",
        "../x",
        "a/../b",
        "a//b",
        "dir/",
        "C:/x",
        "a\\b",
    ] {
        let checked = check(&with_stage_lines(&format!(
            "    outputs:\n      plan: '{path}'\n"
        )));
        assert_eq!(codes(&checked), ["INVALID_VALUE"], "{path}");
    }
}

#[test]
fn outputs_must_be_a_mapping_of_names_to_strings_with_no_name_twice() {
    for (extra, code) in [
        ("    outputs: [A.md]\n", "WRONG_TYPE"),
        ("    outputs: A.md\n", "WRONG_TYPE"),
        ("    outputs:\n      plan: 5\n", "WRONG_TYPE"),
        ("    outputs:\n      plan: [A.md]\n", "WRONG_TYPE"),
        (
            "    outputs:\n      plan: A.md\n      plan: B.md\n",
            "DUPLICATE_KEY",
        ),
    ] {
        let checked = check(&with_stage_lines(extra));
        assert_eq!(codes(&checked), [code], "{extra}");
    }
}

// --- references ----------------------------------------------------------------------------------------------------

fn two_stages(first: &str, second: &str) -> String {
    format!(
        "{}params:\n  topic: {{}}\nstages:\n  - name: plan\n    agent: k-architect\n{first}  - name: build\n    agent: k-developer\n{second}",
        &VALID[..VALID.find("stages:").unwrap()]
    )
}

#[test]
fn a_reference_to_a_declared_param_the_goal_an_own_or_an_earlier_output_is_accepted() {
    let text = two_stages(
        "    outputs:\n      design: DESIGN.md\n    prompt: Plan {run.topic} for {run.goal}, write {plan.design}.\n",
        "    prompt: Build from {plan.design}.\n",
    );
    let workflow = workflow_of(&text);
    let template = workflow.stages[0].template.as_ref().expect("a template");
    let found: Vec<String> = template
        .references()
        .map(|r| format!("{}.{}", r.scope, r.name))
        .collect();
    assert_eq!(found, ["run.topic", "run.goal", "plan.design"]);
}

#[test]
fn a_wrong_output_name_beside_a_good_one_adds_no_finding_to_a_reference_to_the_good_one() {
    let text = two_stages(
        "    outputs:\n      design: DESIGN.md\n      Bad: BAD.md\n",
        "    prompt: Build from {plan.design}.\n",
    );
    let checked = check(&text);
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidName);
}

#[test]
fn a_param_with_a_wrong_name_adds_no_finding_to_a_reference_to_it() {
    let text = two_stages("", "    prompt: Build {run._x}.\n").replace("  topic: {}", "  _x: {}");
    let checked = check(&text);
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidName);
}

#[test]
fn a_prompt_with_no_reference_and_no_escape_keeps_no_template() {
    let workflow = workflow_of(&with_stage_lines(
        "    prompt: 'Say {severity, file, line} and {1.5}.'\n",
    ));
    assert!(workflow.stages[0].template.is_none());
}

#[test]
fn a_reference_to_a_later_stage_an_undeclared_output_or_an_undeclared_param_is_invalid() {
    let later = two_stages(
        "    prompt: Read {build.notes}.\n",
        "    outputs:\n      notes: N.md\n",
    );
    let undeclared_output = two_stages(
        "    outputs:\n      a: A.md\n    prompt: Read {plan.b}.\n",
        "",
    );
    let undeclared_param = two_stages("    prompt: Read {run.nope}.\n", "");
    // An inherited property is not a declared param.
    let inherited = two_stages("    prompt: Read {run.constructor}.\n", "");
    for (text, what) in [
        (later, "runs later"),
        (undeclared_output, "does not declare"),
        (undeclared_param, "does not declare"),
        (inherited, "does not declare"),
    ] {
        let checked = check(&text);
        let d = only(&checked);
        assert_eq!(d.code, Code::InvalidValue, "{text}");
        assert!(d.message.contains(what), "{}", d.message);
    }
}

#[test]
fn a_reference_with_an_unknown_scope_is_invalid_and_says_how_to_write_it_as_text() {
    let checked = check(&with_stage_lines(
        "    prompt: Send {content.type} with it.\n",
    ));
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidValue);
    assert!(
        d.message.contains("put a backslash before the brace"),
        "{}",
        d.message
    );
    assert!(d.message.contains("write two backslashes"), "{}", d.message);
}

#[test]
fn a_number_in_braces_is_text_and_a_stage_named_with_digits_can_be_referenced() {
    workflow_of(&with_stage_lines("    prompt: Report {1.5} please.\n"));
    let text = format!(
        "{}stages:\n  - name: '1'\n    agent: k-architect\n    outputs:\n      a: A.md\n    prompt: Write {{1.a}}.\n",
        &VALID[..VALID.find("stages:").unwrap()]
    );
    workflow_of(&text);
}

#[test]
fn a_prompt_file_with_a_bad_reference_gets_one_finding() {
    let source = MemorySource::with("plan.md", b"Read {run.nope}, {plan.x} and {a.b}.\n");
    let checked = check_with(&with_stage_lines("    prompt_file: plan.md\n"), &source);
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidValue);
    assert_eq!(d.path, "stages.plan.prompt_file");
    assert!(
        d.message.contains("has 3 template references"),
        "{}",
        d.message
    );
    // A prompt file whose references all resolve is fine, and its text keeps them.
    let source = MemorySource::with("plan.md", b"Plan {run.goal}.\n");
    let checked = check_with(&with_stage_lines("    prompt_file: plan.md\n"), &source);
    assert_eq!(checked.diagnostics, vec![]);
    assert!(checked.workflow.unwrap().stages[0].template.is_some());
}

#[test]
fn a_finding_points_at_the_right_occurrence_when_an_escaped_copy_is_present() {
    // The column of the real reference, whether the escaped copy comes before it or after it.
    let cases = [
        ("    prompt: Say \\{run.nope} then {run.nope}\n", 34),
        ("    prompt: Say {run.nope} then \\{run.nope}\n", 17),
        ("    prompt: 'Say \\{run.nope} then {run.nope}'\n", 35),
        ("    prompt: \"Say \\\\{run.nope} then {run.nope}\"\n", 36),
        ("    prompt: \"Say {run.nope} then \\\\{run.nope}\"\n", 18),
        (
            "    prompt: |\n      Say \\{run.nope} then {run.nope}\n",
            28,
        ),
    ];
    for (extra, column) in cases {
        let checked = check(&with_stage_lines(extra));
        let d = only(&checked);
        assert_eq!(d.column, column, "{extra}");
        assert_eq!(d.end_column, column + 10, "{extra}");
    }
}

#[test]
fn a_reference_that_the_source_does_not_spell_out_is_reported_at_the_whole_value() {
    let checked = check(&with_stage_lines("    prompt: \"Say \\x7brun.nope}\"\n"));
    let d = only(&checked);
    assert_eq!((d.column, d.end_column), (13, 32));
}

#[test]
fn a_reference_name_that_may_be_a_secret_is_not_in_the_message() {
    let checked = check(&with_stage_lines(
        "    prompt: Read {akia0123456789abcdef.x} now.\n",
    ));
    let d = only(&checked);
    assert!(!d.message.contains("akia"), "{}", d.message);
    assert!(d.message.contains("(not shown)"), "{}", d.message);
}

#[test]
fn a_bad_reference_does_not_hide_the_other_findings_of_the_file() {
    let text = with_stage_lines("    prompt: Read {run.nope}.\n    outputs:\n      Bad: A.md\n");
    assert_eq!(codes(&check(&text)), ["INVALID_VALUE", "INVALID_NAME"]);
}

#[test]
fn an_escaped_reference_renders_as_text_and_a_real_one_as_its_value() {
    let text = format!(
        "{}params:\n  topic:\n    default: the README\nstages:\n  - name: plan\n    agent: k-architect\n    outputs:\n      design: DESIGN.md\n    prompt: 'Keep \\{{run.topic}}, read {{run.topic}}, write {{plan.design}}, or \\\\{{run.topic}}.'\n",
        &VALID[..VALID.find("stages:").unwrap()]
    );
    let workflow = workflow_of(&text);
    let prepared = prepare(workflow, Some("g"), &BTreeMap::new()).expect("prepared");
    assert!(
        prepared.prompts[0]
            .contains("Keep {run.topic}, read the README, write DESIGN.md, or \\the README."),
        "{}",
        prepared.prompts[0]
    );
}

#[test]
fn the_unfilled_prompts_keep_the_goal_and_the_params_as_references_and_fill_the_output_paths() {
    let text = format!(
        "{}params:\n  topic:\n    default: the README\nstages:\n  - name: plan\n    agent: k-architect\n    outputs:\n      design: DESIGN.md\n    prompt: 'Read {{run.topic}} for {{run.goal}}, write {{plan.design}}.'\n",
        &VALID[..VALID.find("stages:").unwrap()]
    );
    let workflow = workflow_of(&text);
    let unfilled = workflow_core::runner::unfilled_prompts(&workflow);
    assert_eq!(unfilled.len(), 1);
    assert!(
        unfilled[0].contains("Read {run.topic} for {run.goal}, write DESIGN.md."),
        "{}",
        unfilled[0]
    );
    assert!(
        unfilled[0].starts_with("Goal: {run.goal}\n"),
        "{}",
        unfilled[0]
    );
    // The same workflow, prepared with a goal and a param, has the values where the unfilled text has the references.
    let params = BTreeMap::from([("topic".to_string(), "apples".to_string())]);
    let prepared = prepare(workflow, Some("Say hello"), &params).unwrap();
    assert!(prepared.prompts[0].contains("Read apples for Say hello, write DESIGN.md."));
}

#[test]
fn a_finding_goes_to_the_whole_value_when_the_source_has_fewer_matches_than_the_text() {
    // Decoded, the text has two references. The source spells out only the second as braces, so the first cannot be
    // told from it by its place, and neither finding points at the other one.
    let checked = check(&with_stage_lines("    prompt: \"\\x7brun.a} {run.b}\"\n"));
    assert_eq!(codes(&checked), ["INVALID_VALUE", "INVALID_VALUE"]);
    for d in &checked.diagnostics {
        assert_eq!((d.column, d.end_column), (13, 33), "{}", d.message);
    }
}

#[test]
fn a_stage_with_thousands_of_outputs_is_refused_by_the_prompt_cap() {
    let outputs: String = (0..3_500)
        .map(|n| format!("      o{n}: outputs/some/long/folder/file-{n:04}.md\n"))
        .collect();
    let text = with_stage_lines(&format!("    outputs:\n{outputs}"));
    assert!(text.len() < 262_144);
    let workflow = workflow_of(&text);
    assert_eq!(workflow.stages[0].outputs.len(), 3_500);
    // The line that lists the files passes the cap on a prompt, so the run is refused before any state is made.
    let error = prepare(workflow, Some("g"), &BTreeMap::new()).unwrap_err();
    assert!(
        matches!(&error, workflow_core::runner::UsageError::PromptTooLarge { stage, .. } if stage == "plan"),
        "{error:?}"
    );
}

#[test]
fn one_path_under_two_stages_or_two_names_is_accepted_and_listed_once() {
    // Two stages may declare one path, and the later one must change what the earlier one left.
    let two_stages = two_stages(
        "    outputs:\n      note: NOTE.md\n",
        "    outputs:\n      note: NOTE.md\n",
    );
    let workflow = workflow_of(&two_stages);
    assert_eq!(workflow.stages[0].outputs, workflow.stages[1].outputs);
    // In one stage, two names for one path are accepted, and the prompt names the file once.
    let same = workflow_of(&with_stage_lines(
        "    outputs:\n      a: A.md\n      b: A.md\n      c: C.md\n",
    ));
    assert_eq!(same.stages[0].outputs.len(), 3);
    let prepared = prepare(same, Some("g"), &BTreeMap::new()).unwrap();
    assert!(
        prepared.prompts[0].contains("Files this stage must write: A.md, C.md.\n"),
        "{}",
        prepared.prompts[0]
    );
}

#[test]
fn a_prompt_with_only_an_escaped_reference_renders_it_as_text() {
    let text = with_params("  topic: {}\n").replace(
        "    agent: k-architect\n",
        "    agent: k-architect\n    prompt: 'Write \\{run.topic} as text, and \\\\ stays.'\n",
    );
    let workflow = workflow_of(&text);
    // The escape has no real reference beside it, and it still makes the prompt a template.
    assert!(workflow.stages[0].template.is_some());
    let prepared = prepare(workflow, Some("g"), &BTreeMap::new()).expect("prepared");
    assert!(
        prepared.prompts[0].contains("\n\nWrite {run.topic} as text, and \\\\ stays.\n\n"),
        "{}",
        prepared.prompts[0]
    );
}
