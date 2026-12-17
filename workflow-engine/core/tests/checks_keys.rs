// SPDX-License-Identifier: Apache-2.0
//! The keys of the checks (slice 3a): `intent.accept[].run` and `stages[].done_when`. The cases mirror the ones in the
//! stub's validator tests, and the shared corpus holds the answers the two loaders agree on.

mod common;

use common::{check, codes, only, VALID};
use workflow_core::model::CheckKind;
use workflow_core::{Code, Workflow};

/// The base workflow with an `accept` list that holds one `run` check, `tests`, written as `run`.
fn with_run(run: &str) -> String {
    VALID.replacen(
        "  outcome: Do it.\n",
        &format!("  outcome: Do it.\n  accept:\n    - id: tests\n      run: {run}\n"),
        1,
    )
}

/// The same, with `done_when` on the stage.
fn with_done_when(done_when: &str) -> String {
    with_run("[make, test]").replacen(
        "    agent: k-architect\n",
        &format!("    agent: k-architect\n    done_when: {done_when}\n"),
        1,
    )
}

fn workflow_of(text: &str) -> Workflow {
    let checked = check(text);
    assert_eq!(checked.diagnostics, vec![], "{text}");
    checked.workflow.expect("a valid workflow")
}

// --- run -----------------------------------------------------------------------------------------------------------

#[test]
fn a_run_check_reads_its_words_in_order() {
    let workflow = workflow_of(&with_run("[make, test, \"two words\", '']"));
    assert_eq!(
        workflow.intent.accept[0].kind,
        CheckKind::Run(vec![
            "make".to_string(),
            "test".to_string(),
            "two words".to_string(),
            String::new(),
        ])
    );
    // An argument may have a `..` part. Only the program is kept inside the project.
    workflow_of(&with_run("[make, ../x]"));
}

#[test]
fn a_run_that_is_not_a_list_of_strings_is_wrong_type_and_an_empty_one_is_invalid() {
    for text in [
        with_run("make test"),
        with_run("{a: b}"),
        with_run("[make, 1]"),
    ] {
        let checked = check(&text);
        assert_eq!(codes(&checked), ["WRONG_TYPE"], "{text}");
    }
    let checked = check(&with_run("[]"));
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidValue);
    assert_eq!(d.path, "intent.accept[0].run");
}

#[test]
fn an_entry_that_is_not_a_string_is_reported_at_the_entry() {
    let checked = check(&with_run("[make, 1]"));
    let d = only(&checked);
    assert_eq!(d.path, "intent.accept[0].run[1]");
    assert_eq!((d.line, d.column), (7, 19));
}

#[test]
fn a_program_with_a_dotdot_part_leaves_the_project_and_is_invalid() {
    for program in ["../make", "a/../b", "..", "tools/.."] {
        let checked = check(&with_run(&format!("['{program}', test]")));
        let d = only(&checked);
        assert_eq!(d.code, Code::InvalidValue, "{program}");
        assert_eq!(d.path, "intent.accept[0].run[0]", "{program}");
    }
    // A name that only has dots inside it is not a `..` part.
    workflow_of(&with_run("['a..b', test]"));
}

#[test]
fn a_word_with_a_nul_character_is_invalid() {
    let checked = check(&with_run("[\"a\\0b\"]"));
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidValue);
    assert!(d.message.contains("NUL"), "{}", d.message);
}

#[test]
fn an_empty_program_and_a_word_with_a_control_character_are_invalid_at_the_word() {
    for (run, path) in [
        ("[\"\"]", "intent.accept[0].run[0]"),
        ("[make, \"a\\x1bb\"]", "intent.accept[0].run[1]"),
        ("[make, \"a\\nb\"]", "intent.accept[0].run[1]"),
        ("[make, \"a\\u0085b\"]", "intent.accept[0].run[1]"),
    ] {
        let checked = check(&with_run(run));
        let d = only(&checked);
        assert_eq!(d.code, Code::InvalidValue, "{run}");
        assert_eq!(d.path, path, "{run}");
    }
    // An empty argument is fine: only the program has to be there.
    workflow_of(&with_run("[make, \"\"]"));
}

#[test]
fn a_run_has_at_most_64_words_of_4096_characters_and_8192_in_all() {
    let words = |n: usize| format!("[{}]", vec!["w"; n].join(", "));
    workflow_of(&with_run(&words(64)));
    let checked = check(&with_run(&words(65)));
    assert_eq!(codes(&checked), ["INVALID_VALUE"]);

    let word = |n: usize| format!("[\"{}\"]", "x".repeat(n));
    workflow_of(&with_run(&word(4096)));
    assert_eq!(codes(&check(&with_run(&word(4097)))), ["INVALID_VALUE"]);

    let long = |n: usize| "x".repeat(n);
    let two = |a: usize, b: usize| format!("[\"{}\", \"{}\"]", long(a), long(b));
    workflow_of(&with_run(&two(4096, 4096)));
    let over = check(&with_run(&format!(
        "[\"{}\", \"{}\", \"y\"]",
        long(4096),
        long(4096)
    )));
    let d = only(&over);
    assert_eq!(d.code, Code::InvalidValue);
    assert_eq!(d.path, "intent.accept[0].run");
}

#[test]
fn a_check_that_has_both_file_and_run_or_neither_is_invalid_at_the_check() {
    let both = VALID.replacen(
        "  outcome: Do it.\n",
        "  outcome: Do it.\n  accept:\n    - id: a\n      file: A.md\n      run: [make]\n",
        1,
    );
    let neither = VALID.replacen(
        "  outcome: Do it.\n",
        "  outcome: Do it.\n  accept:\n    - id: a\n",
        1,
    );
    for text in [both, neither] {
        let checked = check(&text);
        let d = only(&checked);
        assert_eq!(d.code, Code::InvalidValue, "{text}");
        assert_eq!(d.path, "intent.accept[0]", "{text}");
    }
}

// --- done_when -----------------------------------------------------------------------------------------------------

#[test]
fn done_when_reads_its_ids_in_order_and_keeps_a_repeat() {
    let workflow = workflow_of(&with_done_when("[tests, tests]"));
    assert_eq!(workflow.stages[0].done_when, ["tests", "tests"]);
    // An empty list declares nothing.
    assert!(workflow_of(&with_done_when("[]")).stages[0]
        .done_when
        .is_empty());
}

#[test]
fn a_done_when_that_is_not_a_list_is_wrong_type_and_an_entry_that_is_not_a_string_is_too() {
    for done_when in ["tests", "{a: b}", "[1]", "[[tests]]"] {
        let checked = check(&with_done_when(done_when));
        assert_eq!(codes(&checked), ["WRONG_TYPE"], "{done_when}");
    }
}

#[test]
fn an_id_that_breaks_the_name_rule_is_invalid_name_and_an_unknown_one_is_invalid_value() {
    let checked = check(&with_done_when("[Tests]"));
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidName);
    assert_eq!(d.path, "stages.plan.done_when[0]");

    let checked = check(&with_done_when("[tests, nope]"));
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidValue);
    assert_eq!(d.path, "stages.plan.done_when[1]");
    assert!(d.message.contains("`nope`"), "{}", d.message);
    assert_eq!((d.line, d.column), (11, 24));
}

#[test]
fn a_done_when_with_no_accept_names_a_check_that_does_not_exist() {
    let text = VALID.replacen(
        "    agent: k-architect\n",
        "    agent: k-architect\n    done_when: [tests]\n",
        1,
    );
    let checked = check(&text);
    assert_eq!(codes(&checked), ["INVALID_VALUE"]);
}

#[test]
fn a_done_when_lists_at_most_64_ids() {
    let ids = |n: usize| format!("[{}]", vec!["tests"; n].join(", "));
    workflow_of(&with_done_when(&ids(64)));
    let checked = check(&with_done_when(&ids(65)));
    let d = only(&checked);
    assert_eq!(d.code, Code::InvalidValue);
    assert_eq!(d.path, "stages.plan.done_when");
}

#[test]
fn a_check_whose_own_value_is_wrong_still_counts_as_declared_for_a_done_when() {
    // The check has a bad `run`, and the stage names it. Only the `run` is reported.
    let text = with_run("[]").replacen(
        "    agent: k-architect\n",
        "    agent: k-architect\n    done_when: [tests]\n",
        1,
    );
    let checked = check(&text);
    let d = only(&checked);
    assert_eq!(d.path, "intent.accept[0].run");
}
