// SPDX-License-Identifier: Apache-2.0
//! The `run` checks the shipped recipes use to halt on a stage's status line, run for real. Each check is taken from
//! its recipe as `check_text` resolves it, its file argument is pointed at a file holding the case's status lines, and the
//! program it names is run the way the runner finds it, from the absolute folders of `PATH`. A line a stage is told
//! to write for a pass must pass, and a line it is told to write for a stop must fail, so a pattern that drifts from
//! the lines listed here, copied from its prompt, fails.

mod common;

use std::fs;
use std::path::Path;
use std::process::Command;

use common::TempDir;
use workflow_adapters::{find_check_program, FileSource};
use workflow_core::check_text;
use workflow_core::model::CheckKind;

/// A recipe, one of its checks, the status lines that must pass it and the ones that must not.
struct Case {
    recipe: &'static str,
    check: &'static str,
    passes: &'static [&'static str],
    fails: &'static [&'static str],
}

/// The first lines a review round writes that let the run go on, and ones that halt it. A round file lists its
/// findings after that line, so the last one quotes a passing line below a halting one.
const ROUND_PASSES: &[&str] = &[
    "Round status: ran, quality passed",
    "Round status: escalated",
    "Round status: skipped (exit condition met in round 1)",
    "Round status: ran, quality passed\nFindings: 0 critical (0 architectural), 0 important, 1 suggestion\nQuality score: 4/5",
    "Round status: escalated\nFindings: 1 critical (1 architectural), 0 important, 0 suggestion",
];
const ROUND_FAILS: &[&str] = &[
    "Round status: ran, quality below 3",
    "Round status: skipped",
    "Round status: skipped ()",
    "Round status: ran",
    "Round status: ran, quality below 3\nRound status: ran, quality passed",
    "x Round status: escalated",
    "Round status: escalated, then corrected",
];

const CASES: &[Case] = &[
    Case {
        recipe: "k-pre-cr-critique",
        check: "scope-not-empty",
        passes: &["scope: 1 file", "scope: 3 files", "scope: 12 files"],
        fails: &[
            "scope: 0 files",
            "scope: 0 file",
            "scope: files",
            "scope: 3",
        ],
    },
    Case {
        recipe: "k-context-gathering",
        check: "questions-answered",
        passes: &["questions: all answered"],
        fails: &[
            "questions: 2 unanswered",
            "questions: 1 unanswered",
            "questions:",
        ],
    },
    Case {
        recipe: "k-comprehensive-search",
        check: "scope-valid",
        passes: &["scope: codebase", "scope: documentation", "scope: both"],
        fails: &["scope: invalid (everywhere)", "scope: all", "scope: "],
    },
    Case {
        recipe: "k-plan",
        check: "criteria-defined",
        passes: &["criteria: defined"],
        fails: &["criteria: not defined", "criteria:"],
    },
    Case {
        recipe: "k-codebase-analysis",
        check: "focus-areas-valid",
        passes: &[
            "focus: all",
            "focus: debt",
            "focus: architecture, dependencies, debt",
            "focus: security, performance, testing",
        ],
        fails: &[
            "focus: invalid (ux)",
            "focus: all, debt",
            "focus: architecture,debt",
            "focus: ",
        ],
    },
    Case {
        recipe: "k-test-coverage-review",
        check: "answer-given",
        passes: &[
            "answer: plan",
            "answer: skip",
            "directories: found\nanswer: plan",
        ],
        fails: &[
            "answer: invalid (yes)",
            "answer: invalid (Plan)",
            "answer: Plan",
            "answer: ",
            "directories: found",
        ],
    },
    Case {
        recipe: "k-test-coverage-review",
        check: "scope-decided",
        passes: &["scope: confirmed", "scope: declined"],
        fails: &[
            "scope: invalid",
            "scope: not answered",
            "scope: conflicting",
            "scope: dry run",
            "scope: not confirmed",
        ],
    },
    Case {
        recipe: "k-verify",
        check: "build-reported",
        passes: &["build: pass", "build: fail"],
        fails: &["build: broken", "build:"],
    },
    Case {
        recipe: "k-verify",
        check: "tests-reported",
        passes: &["tests: pass", "tests: fail", "tests: not run"],
        fails: &["tests: skipped", "tests:"],
    },
    Case {
        recipe: "k-verify",
        check: "lint-reported",
        passes: &["lint: pass", "lint: fail", "lint: skipped", "lint: not run"],
        fails: &["lint: broken", "lint:"],
    },
    Case {
        recipe: "k-principal-engineer-design-review",
        check: "document-found",
        passes: &["document: found"],
        fails: &["document: missing", "document: conflict"],
    },
    Case {
        recipe: "k-principal-engineer-design-review",
        check: "quality-passed",
        passes: &["quality: passed"],
        fails: &["quality: below 3"],
    },
    Case {
        recipe: "k-principal-engineer-design-review",
        check: "round-1-done",
        passes: ROUND_PASSES,
        fails: ROUND_FAILS,
    },
    Case {
        recipe: "k-principal-engineer-design-review",
        check: "round-2-done",
        passes: ROUND_PASSES,
        fails: ROUND_FAILS,
    },
    Case {
        recipe: "k-principal-engineer-design-review",
        check: "round-3-done",
        passes: ROUND_PASSES,
        fails: ROUND_FAILS,
    },
    Case {
        recipe: "k-principal-engineer-design-review",
        check: "round-4-done",
        passes: ROUND_PASSES,
        fails: ROUND_FAILS,
    },
    Case {
        recipe: "k-principal-engineer-design-review",
        check: "round-5-done",
        passes: ROUND_PASSES,
        fails: ROUND_FAILS,
    },
];

/// The argv of `check` in `recipe`, as `check_text` resolves the shipped file.
fn argv_of(recipe: &str, check: &str) -> Vec<String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("../library/{recipe}.yml"));
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    let checked = check_text(recipe, &text, &FileSource::empty(), None);
    let workflow = checked
        .workflow
        .unwrap_or_else(|| panic!("{recipe} checks clean: {:#?}", checked.diagnostics));
    let found = workflow
        .intent
        .accept
        .iter()
        .find(|c| c.id == check)
        .unwrap_or_else(|| panic!("{recipe} declares {check}"));
    match &found.kind {
        CheckKind::Run(argv) => argv.clone(),
        CheckKind::File(_) => panic!("{recipe}'s {check} is a run check"),
    }
}

/// Whether the check passes on a status file that holds `line`.
fn passes(argv: &[String], line: &str, dir: &TempDir) -> bool {
    let (program, rest) = argv.split_first().expect("a run check names a program");
    let file = dir.write("status.txt", format!("{line}\n").as_bytes());
    let program =
        find_check_program(program).unwrap_or_else(|| panic!("{program} is on the system PATH"));
    let (args, _status_file) = rest.split_at(rest.len() - 1);
    Command::new(program)
        .args(args)
        .arg(&file)
        .status()
        .expect("the check program starts")
        .success()
}

#[test]
fn each_status_check_passes_the_lines_its_stage_writes_for_a_pass_and_fails_the_others() {
    let dir = TempDir::new("status-checks");
    for case in CASES {
        let argv = argv_of(case.recipe, case.check);
        for line in case.passes {
            assert!(
                passes(&argv, line, &dir),
                "{} {} must pass `{line}`",
                case.recipe,
                case.check
            );
        }
        for line in case.fails {
            assert!(
                !passes(&argv, line, &dir),
                "{} {} must fail `{line}`",
                case.recipe,
                case.check
            );
        }
    }
}
