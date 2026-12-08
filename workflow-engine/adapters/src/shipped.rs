// SPDX-License-Identifier: Apache-2.0
//! The workflows that are built into the binary.
//!
//! Each text is the file of `workflow-engine/library/`, embedded at build time, so the binary holds the bytes of the
//! file in the repository and not a copy that can drift from it. A row is `ready` when its text checks clean in this
//! build, and `planned` otherwise. The status is worked out when the table is made, so a build that learns to read more
//! keys lists the same row as ready without an edit here.
//!
//! `the_builtin_table_lists_what_the_stub_lists` holds this table to the canvas stub's own, whose half of the check is
//! `workflow-canvas/stub-api/core/library-parity.test.ts`, and `workflow-canvas/README.md` describes the scheme.

use std::collections::BTreeSet;
use std::sync::{Arc, OnceLock};

use workflow_core::check_text;
use workflow_core::limits::MAX_FILE_BYTES;
use workflow_core::rules::is_name;

use crate::file_source::FileSource;

const REVIEW: &str = include_str!("../../library/k-adversarial-pull-request-review.yml");
const CODE_REVIEW_WORKFLOW: &str = include_str!("../../library/k-code-review-workflow.yml");
const CODEBASE_ANALYSIS: &str = include_str!("../../library/k-codebase-analysis.yml");
const COMPREHENSIVE_SEARCH: &str = include_str!("../../library/k-comprehensive-search.yml");
const CONTEXT_GATHERING: &str = include_str!("../../library/k-context-gathering.yml");
const PLAN: &str = include_str!("../../library/k-plan.yml");
const PRE_CR_CRITIQUE: &str = include_str!("../../library/k-pre-cr-critique.yml");
const PRINCIPAL_ENGINEER_DESIGN_REVIEW: &str =
    include_str!("../../library/k-principal-engineer-design-review.yml");
const TEST_COVERAGE_REVIEW: &str = include_str!("../../library/k-test-coverage-review.yml");
const VERIFY: &str = include_str!("../../library/k-verify.yml");

/// The most rows a table may have.
pub const MAX_ROWS: usize = 100;
/// The most characters of a title.
pub const MAX_TITLE_CHARS: usize = 120;
/// The most characters of a summary and of a reason that a row waits.
pub const MAX_LINE_CHARS: usize = 240;

/// The reason of a row whose text this build cannot check clean.
const UNREADABLE_KEYS: &str = "This build cannot read every key of this workflow yet.";

/// A name that no workflow key can equal, used to find a top-level `name` key in a text.
const PROBE_NAME: &str = "a-name-that-no-text-has";

/// Whether a row can be opened and run by this build.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Ready,
    Planned,
}

/// A row as it is given to [`Library::from_rows`]. The status is not given, it is worked out.
#[derive(Debug, Clone)]
pub struct Row {
    /// The file name without `.yml`, which is also the name after `library/`.
    pub stem: String,
    pub title: String,
    pub summary: String,
    /// Why the row is planned. It is required for a row with no text and refused for a row with one, because the
    /// reason of a row with a text comes from checking it.
    pub waits: Option<String>,
    /// The text of the file. A row with none is always planned.
    pub text: Option<String>,
}

/// One row of the table.
#[derive(Debug, Clone)]
pub struct Entry {
    pub stem: String,
    pub title: String,
    pub summary: String,
    pub status: Status,
    /// Set exactly when the row is planned.
    pub waits: Option<String>,
    pub text: Option<String>,
}

/// The table of shipped workflows, in the order of their names.
#[derive(Debug, Clone)]
pub struct Library {
    entries: Arc<Vec<Entry>>,
}

impl Library {
    /// The table that is built into the binary.
    pub fn builtin() -> &'static Library {
        static BUILTIN: OnceLock<Library> = OnceLock::new();
        BUILTIN.get_or_init(|| {
            table_or_none(builtin_rows(), &mut |error| {
                eprintln!("konductor: the built-in workflows are not listed: {error}");
            })
        })
    }

    /// A table with no row.
    pub fn none() -> Library {
        Library {
            entries: Arc::new(Vec::new()),
        }
    }

    /// Checks the rows against the rules of the table and works out the status of each. A row with a text is ready
    /// when the text checks clean in this build, and planned otherwise.
    pub fn from_rows(rows: Vec<Row>) -> Result<Library, String> {
        if rows.len() > MAX_ROWS {
            return Err(format!("A table has at most {MAX_ROWS} rows."));
        }
        let mut seen = BTreeSet::new();
        let mut entries = Vec::with_capacity(rows.len());
        for row in rows {
            let stem = row.stem.clone();
            if !is_name(&stem) {
                return Err(format!("`{stem}` is not a workflow name."));
            }
            if !seen.insert(stem.clone()) {
                return Err(format!("`{stem}` is listed twice."));
            }
            one_line(&stem, "title", &row.title, MAX_TITLE_CHARS)?;
            one_line(&stem, "summary", &row.summary, MAX_LINE_CHARS)?;
            let entry = match (row.text, row.waits) {
                (None, Some(waits)) => {
                    one_line(&stem, "waits", &waits, MAX_LINE_CHARS)?;
                    Entry {
                        stem,
                        title: row.title,
                        summary: row.summary,
                        status: Status::Planned,
                        waits: Some(waits),
                        text: None,
                    }
                }
                (None, None) => {
                    return Err(format!("`{stem}` has no text and no reason it waits."))
                }
                (Some(_), Some(_)) => {
                    return Err(format!(
                        "`{stem}` has a text, so it gives no reason it waits."
                    ))
                }
                (Some(text), None) => {
                    text_problem(&stem, &text)?;
                    let clean = check_text(&stem, &text, &FileSource::empty()).is_valid();
                    Entry {
                        stem,
                        title: row.title,
                        summary: row.summary,
                        status: if clean {
                            Status::Ready
                        } else {
                            Status::Planned
                        },
                        waits: (!clean).then(|| UNREADABLE_KEYS.to_string()),
                        text: Some(text),
                    }
                }
            };
            entries.push(entry);
        }
        entries.sort_by(|a, b| a.stem.cmp(&b.stem));
        Ok(Library {
            entries: Arc::new(entries),
        })
    }

    pub fn entries(&self) -> &[Entry] {
        &self.entries
    }

    pub fn get(&self, stem: &str) -> Option<&Entry> {
        self.entries.iter().find(|entry| entry.stem == stem)
    }
}

/// The table of `rows`, or an empty one when a row breaks a rule. The reason is given to `report` first, so that a broken
/// table does not look like a library that has nothing in it.
fn table_or_none(rows: Vec<Row>, report: &mut dyn FnMut(&str)) -> Library {
    Library::from_rows(rows).unwrap_or_else(|error| {
        report(&error);
        Library::none()
    })
}

fn builtin_rows() -> Vec<Row> {
    vec![
        Row {
            stem: "k-adversarial-pull-request-review".to_string(),
            title: "Adversarial pull request review".to_string(),
            summary: "Review a pull request for security, integrity, and schema risks.".to_string(),
            waits: None,
            text: Some(REVIEW.to_string()),
        },
        Row {
            stem: "k-code-review-workflow".to_string(),
            title: "Code review workflow".to_string(),
            summary:
                "Review the changed backend, frontend and infrastructure files with the skill that covers each, then critique the findings."
                    .to_string(),
            waits: None,
            text: Some(CODE_REVIEW_WORKFLOW.to_string()),
        },
        Row {
            stem: "k-codebase-analysis".to_string(),
            title: "Codebase analysis".to_string(),
            summary:
                "Report the architecture, principles, patterns, dependencies, quality and technical debt of a codebase, with diagrams."
                    .to_string(),
            waits: None,
            text: Some(CODEBASE_ANALYSIS.to_string()),
        },
        Row {
            stem: "k-comprehensive-search".to_string(),
            title: "Comprehensive search".to_string(),
            summary:
                "Search the codebase and the AWS documentation for a term and every variation of it."
                    .to_string(),
            waits: None,
            text: Some(COMPREHENSIVE_SEARCH.to_string()),
        },
        Row {
            stem: "k-context-gathering".to_string(),
            title: "Context gathering".to_string(),
            summary: "Gather the context an implementation needs, and say how complex the work is. It stops on an unanswered question and writes no plan or success criteria."
                .to_string(),
            waits: None,
            text: Some(CONTEXT_GATHERING.to_string()),
        },
        Row {
            stem: "k-plan".to_string(),
            title: "Work breakdown plan".to_string(),
            summary:
                "Break an objective into tasks with success criteria, dependencies, owners and a buffered effort baseline."
                    .to_string(),
            waits: None,
            text: Some(PLAN.to_string()),
        },
        Row {
            stem: "k-pre-cr-critique".to_string(),
            title: "Pre-review code critique".to_string(),
            summary:
                "Critique local changes across six dimensions and decide each finding, changing no file. It decides every finding itself; there is no way to walk them one by one."
                    .to_string(),
            waits: None,
            text: Some(PRE_CR_CRITIQUE.to_string()),
        },
        Row {
            stem: "k-principal-engineer-design-review".to_string(),
            title: "Principal engineer design review".to_string(),
            summary:
                "Check a design document against the comments a principal engineer would leave, in up to five review rounds on a working copy."
                    .to_string(),
            waits: None,
            text: Some(PRINCIPAL_ENGINEER_DESIGN_REVIEW.to_string()),
        },
        Row {
            stem: "k-test-coverage-review".to_string(),
            title: "Test coverage review".to_string(),
            summary:
                "Find the gaps in the test coverage, plan the end-to-end and security tests for them when the scope is confirmed, and say whether the work is ready for release."
                    .to_string(),
            waits: None,
            text: Some(TEST_COVERAGE_REVIEW.to_string()),
        },
        Row {
            stem: "k-verify".to_string(),
            title: "Verification with evidence".to_string(),
            summary:
                "Build, test, lint and manually verify a change, and collect the evidence for each into one report. It runs the checkout's own scripts, so use it only on code you trust. It runs no CDK command."
                    .to_string(),
            waits: None,
            text: Some(VERIFY.to_string()),
        },
        Row {
            stem: "k-code-cleanup".to_string(),
            title: "Code cleanup".to_string(),
            summary: "Remove the generated slop from a branch's changed files, then review what is left.".to_string(),
            waits: Some(
                "The recipe needs a way to hold a run to the files it may change (#543).".to_string(),
            ),
            text: None,
        },
        Row {
            stem: "k-design-doc-creation".to_string(),
            title: "Design document creation".to_string(),
            summary: "Turn requirements into a reviewed design document.".to_string(),
            waits: Some(
                "The recipe needs multi-turn human input, approval and revision gates, a maker-checker loop and a capped adversarial loop."
                    .to_string(),
            ),
            text: None,
        },
        Row {
            stem: "k-e2e-test-generation".to_string(),
            title: "End-to-end test generation".to_string(),
            summary: "Crawl a deployed application and write end-to-end tests for what it found."
                .to_string(),
            waits: Some(
                "The recipe needs a user-only start, browser stages that can write their findings, a person's approval of the discovered scope before it generates and commits tests, and a way to hold a run to the files it may change (#543)."
                    .to_string(),
            ),
            text: None,
        },
        Row {
            stem: "k-existing-design-review".to_string(),
            title: "Existing design review".to_string(),
            summary: "Review a finished set of design artifacts across ten dimensions.".to_string(),
            waits: Some(
                "The recipe needs a human gate to confirm which artifacts it reviews.".to_string(),
            ),
            text: None,
        },
        Row {
            stem: "k-full-sdlc".to_string(),
            title: "Full software lifecycle".to_string(),
            summary:
                "Take a feature from codebase analysis through design, implementation, review and tests."
                    .to_string(),
            waits: Some(
                "The recipe needs a user-only start, calls to other workflows, human gates, fix loops, per-feature conditions and parallel stages, durable session state, and a way to hold a run to the files it may change (#543)."
                    .to_string(),
            ),
            text: None,
        },
        Row {
            stem: "k-light-ui-testing".to_string(),
            title: "Light UI testing".to_string(),
            summary: "Discover a deployed page, write test prompts for it, and run them in a browser."
                .to_string(),
            waits: Some(
                "The recipe needs a user-only start, browser stages that can write their findings, and a person's approval before its prompts run against a live page."
                    .to_string(),
            ),
            text: None,
        },
        Row {
            stem: "kiro-spec-workflow".to_string(),
            title: "Kiro spec workflow".to_string(),
            summary: "Turn requirements and design notes into a spec: requirements, design and tasks."
                .to_string(),
            waits: Some(
                "The recipe needs a human approval with a capped revise loop at each of its three steps, a choice of path and order, and a Kiro-native handoff that can resume."
                    .to_string(),
            ),
            text: None,
        },
    ]
}

/// A field of one line with 1 to `most` characters.
fn one_line(stem: &str, field: &str, value: &str, most: usize) -> Result<(), String> {
    let count = value.chars().count();
    if count == 0 || count > most {
        return Err(format!(
            "The {field} of `{stem}` has 1 to {most} characters."
        ));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("The {field} of `{stem}` is one line."));
    }
    Ok(())
}

/// The rules of a shipped text that do not depend on the build: its size, and no `name` key, because the name of a
/// shipped workflow is the stem of its file.
fn text_problem(stem: &str, text: &str) -> Result<(), String> {
    if text.len() > MAX_FILE_BYTES {
        return Err(format!(
            "The text of `{stem}` is over {MAX_FILE_BYTES} bytes."
        ));
    }
    // A `name` key that differs from the name checked under is reported at the key, so a probe name finds it whatever
    // the key holds.
    let probe = check_text(PROBE_NAME, text, &FileSource::empty());
    if probe.diagnostics.iter().any(|d| d.path == "name") {
        return Err(format!("The text of `{stem}` has a `name` key."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use workflow_core::json::{self, Json};
    use workflow_core::Code;

    /// A text that checks clean in this build, with no `name` key.
    const CLEAN: &str = "\
format: konductor/1
version: 0.1.0
intent:
  outcome: A plan is written.
  accept:
    - id: plan-exists
      file: PLAN.md
params:
  goal:
    description: What to do.
    default: Do it.
stages:
  - name: plan
    agent: k-architect
    prompt: Write the plan.
";

    fn row(stem: &str, text: Option<&str>) -> Row {
        Row {
            stem: stem.to_string(),
            title: "A title".to_string(),
            summary: "A summary.".to_string(),
            waits: text.is_none().then(|| "It waits.".to_string()),
            text: text.map(str::to_string),
        }
    }

    #[test]
    fn a_table_that_breaks_a_rule_is_reported_before_it_is_dropped() {
        let mut said = Vec::new();
        let table = table_or_none(vec![row("A", None)], &mut |error| {
            said.push(error.to_string())
        });
        assert!(table.entries().is_empty());
        assert_eq!(said.len(), 1, "{said:?}");
        assert!(said[0].contains("is not a workflow name"), "{said:?}");
        // A table that follows the rules is given as it is and says nothing.
        let mut said = Vec::new();
        let table = table_or_none(vec![row("a", None)], &mut |error| {
            said.push(error.to_string())
        });
        assert_eq!(table.entries().len(), 1);
        assert!(said.is_empty(), "{said:?}");
    }

    #[test]
    fn the_table_holds_every_file_of_the_library_folder_and_nothing_else() {
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../library");
        let mut files = BTreeSet::new();
        for entry in std::fs::read_dir(&folder).expect("the library folder") {
            let path = entry.expect("entry").path();
            if path.extension().is_some_and(|ext| ext == "yml") {
                let stem = path.file_stem().expect("stem").to_str().expect("utf-8");
                let text = std::fs::read_to_string(&path).expect("file");
                let held = Library::builtin()
                    .get(stem)
                    .unwrap_or_else(|| panic!("`{stem}` has no row"));
                assert_eq!(held.text.as_deref(), Some(text.as_str()), "{stem}");
                files.insert(stem.to_string());
            }
        }
        for entry in Library::builtin().entries() {
            if entry.text.is_some() {
                assert!(files.contains(&entry.stem), "`{}` has no file", entry.stem);
            }
        }
    }

    #[test]
    fn the_embedded_text_is_the_bytes_of_the_file() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../library/k-adversarial-pull-request-review.yml");
        let bytes = std::fs::read(path).expect("file");
        let entry = Library::builtin()
            .get("k-adversarial-pull-request-review")
            .expect("row");
        assert_eq!(entry.text.as_deref().map(str::as_bytes), Some(&bytes[..]));
    }

    #[test]
    fn the_builtin_table_follows_its_own_rules_and_is_in_name_order() {
        let table = Library::from_rows(builtin_rows()).expect("the builtin rows");
        assert_eq!(table.entries().len(), 17);
        assert_eq!(Library::builtin().entries().len(), 17);
        let stems: Vec<_> = table.entries().iter().map(|e| e.stem.as_str()).collect();
        assert_eq!(
            stems,
            [
                "k-adversarial-pull-request-review",
                "k-code-cleanup",
                "k-code-review-workflow",
                "k-codebase-analysis",
                "k-comprehensive-search",
                "k-context-gathering",
                "k-design-doc-creation",
                "k-e2e-test-generation",
                "k-existing-design-review",
                "k-full-sdlc",
                "k-light-ui-testing",
                "k-plan",
                "k-pre-cr-critique",
                "k-principal-engineer-design-review",
                "k-test-coverage-review",
                "k-verify",
                "kiro-spec-workflow"
            ]
        );
    }

    #[test]
    fn rows_are_listed_in_the_order_of_their_names() {
        let table = Library::from_rows(vec![row("b", None), row("a", None), row("c", None)])
            .expect("table");
        let stems: Vec<_> = table.entries().iter().map(|e| e.stem.as_str()).collect();
        assert_eq!(stems, ["a", "b", "c"]);
    }

    #[test]
    fn every_shipped_text_follows_the_shipped_rules() {
        for entry in Library::builtin().entries() {
            let Some(text) = &entry.text else { continue };
            assert!(text.len() <= MAX_FILE_BYTES, "{}", entry.stem);
            assert_eq!(text_problem(&entry.stem, text), Ok(()), "{}", entry.stem);
            // A `prompt_file` is `INVALID_VALUE` against an empty source, and a key of a later slice is
            // `NOT_SUPPORTED_BY_THIS_BUILD`. Nothing else may be wrong with a shipped text.
            let checked = check_text(&entry.stem, text, &FileSource::empty());
            for d in &checked.diagnostics {
                assert_eq!(
                    d.code,
                    Code::NotSupportedByThisBuild,
                    "{}: {}:{} {}",
                    entry.stem,
                    d.line,
                    d.column,
                    d.message
                );
            }
        }
    }

    #[test]
    fn a_table_that_breaks_a_rule_is_refused() {
        let long = |n: usize| "x".repeat(n);
        // A refusal counts only when it names the rule that the row breaks.
        let refused = |rows: Vec<Row>, rule: &str| matches!(Library::from_rows(rows), Err(e) if e.contains(rule));
        let accepted = |rows: Vec<Row>| Library::from_rows(rows).is_ok();
        let with = |change: &dyn Fn(&mut Row)| {
            let mut r = row("a", None);
            change(&mut r);
            vec![r]
        };

        let many: Vec<Row> = (0..=MAX_ROWS)
            .map(|n| row(&format!("w{n}"), None))
            .collect();
        assert!(refused(many, "at most 100 rows"), "101 rows");
        let exact: Vec<Row> = (0..MAX_ROWS).map(|n| row(&format!("w{n}"), None)).collect();
        assert!(accepted(exact), "100 rows");

        assert!(
            refused(vec![row("a", None), row("a", None)], "listed twice"),
            "duplicate"
        );
        for bad in ["", "A", "-a", "a b", "library/a", &long(65)] {
            assert!(
                refused(vec![row(bad, None)], "is not a workflow name"),
                "name {bad:?}"
            );
        }

        assert!(
            refused(with(&|r| r.title = long(121)), "title"),
            "title over"
        );
        assert!(accepted(with(&|r| r.title = long(120))), "title at");
        assert!(
            refused(with(&|r| r.title = String::new()), "title"),
            "empty title"
        );
        assert!(
            refused(
                with(&|r| r.title = "a\nb".into()),
                "title of `a` is one line"
            ),
            "two-line title"
        );
        assert!(
            refused(with(&|r| r.summary = long(241)), "summary"),
            "summary over"
        );
        assert!(accepted(with(&|r| r.summary = long(240))), "summary at");
        assert!(
            refused(with(&|r| r.summary = String::new()), "summary"),
            "empty summary"
        );
        assert!(
            refused(
                with(&|r| r.summary = "a\r\nb".into()),
                "summary of `a` is one line"
            ),
            "two-line summary"
        );
        assert!(
            refused(with(&|r| r.waits = Some(long(241))), "waits"),
            "waits over"
        );
        assert!(accepted(with(&|r| r.waits = Some(long(240)))), "waits at");
        assert!(
            refused(with(&|r| r.waits = Some(String::new())), "waits"),
            "empty waits"
        );
        assert!(
            refused(
                with(&|r| r.waits = Some("a\nb".into())),
                "waits of `a` is one line"
            ),
            "two-line waits"
        );

        // No text needs a reason. A text takes its reason from the check, so it gives none.
        assert!(
            refused(with(&|r| r.waits = None), "no text and no reason"),
            "no text and no waits"
        );
        assert!(
            refused(
                with(&|r| r.text = Some(CLEAN.to_string())),
                "gives no reason it waits"
            ),
            "a text and waits"
        );
        let mut with_text = row("a", Some(CLEAN));
        assert!(accepted(vec![with_text.clone()]), "a clean text");
        with_text.text = Some(format!("name: a\n{CLEAN}"));
        assert!(
            refused(vec![with_text.clone()], "has a `name` key"),
            "a name key of the stem"
        );
        with_text.text = Some(format!("name: b\n{CLEAN}"));
        assert!(
            refused(vec![with_text.clone()], "has a `name` key"),
            "a name key of another name"
        );
        with_text.text = Some(format!("{CLEAN}# {}\n", long(MAX_FILE_BYTES)));
        assert!(
            refused(vec![with_text], "bytes"),
            "a text over the byte limit"
        );
    }

    #[test]
    fn status_is_ready_exactly_when_the_text_checks_clean() {
        let later = CLEAN.replace(
            "    prompt: Write the plan.\n",
            "    prompt: Write the plan.\n    outputs: [PLAN.md]\n",
        );
        let table = Library::from_rows(vec![
            row("clean", Some(CLEAN)),
            row("later", Some(&later)),
            row("none", None),
        ])
        .expect("table");
        let clean = table.get("clean").expect("clean");
        assert_eq!(clean.status, Status::Ready);
        assert_eq!(clean.waits, None);
        let later = table.get("later").expect("later");
        assert_eq!(later.status, Status::Planned, "{:?}", later.waits);
        assert_eq!(later.waits.as_deref(), Some(UNREADABLE_KEYS));
        let none = table.get("none").expect("none");
        assert_eq!(none.status, Status::Planned);
        assert_eq!(none.waits.as_deref(), Some("It waits."));
    }

    #[test]
    fn the_review_entry_is_ready_if_and_only_if_it_checks_clean() {
        let entry = Library::builtin()
            .get("k-adversarial-pull-request-review")
            .expect("row");
        let text = entry.text.as_deref().expect("text");
        let clean = check_text(&entry.stem, text, &FileSource::empty()).is_valid();
        let expected = if clean {
            Status::Ready
        } else {
            Status::Planned
        };
        assert_eq!(entry.status, expected);
        assert_eq!(entry.waits.is_none(), clean);
    }

    #[test]
    fn a_row_with_no_text_is_always_planned() {
        let entry = Library::builtin()
            .get("k-design-doc-creation")
            .expect("row");
        assert_eq!(entry.status, Status::Planned);
        assert_eq!(entry.text, None);
        assert_eq!(
            entry.waits.as_deref(),
            Some("The recipe needs multi-turn human input, approval and revision gates, a maker-checker loop and a capped adversarial loop.")
        );
    }

    /// The rows of `workflow-canvas/api/library.json`, which is the list the stub serves.
    struct StubRow {
        name: String,
        title: String,
        summary: String,
        /// The status the stub declares. A built-in row's status is worked out per build, so the parity test reads the
        /// presence of a text rather than comparing the two statuses.
        ready: bool,
        /// Set exactly when the stub calls the row planned.
        waits: Option<String>,
    }

    /// The fixture rows, in the order of their names.
    fn stub_rows() -> Vec<StubRow> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../workflow-canvas/api/library.json");
        let text = std::fs::read_to_string(&path)
            .unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()));
        let held = json::parse(&text).expect("the library list is JSON");
        held.as_array()
            .expect("the library list is an array")
            .iter()
            .enumerate()
            .map(|(index, row)| {
                let field = |key: &str| row.get(key).and_then(Json::as_str).map(str::to_string);
                let need = |key: &str| {
                    field(key).unwrap_or_else(|| panic!("row {} has no `{key}`", index + 1))
                };
                let name = need("name");
                let status = need("status");
                assert!(
                    status == "ready" || status == "planned",
                    "`{name}` has status `{status}`"
                );
                let waits = field("waits");
                assert_eq!(
                    status == "planned",
                    waits.is_some(),
                    "`{name}` is `{status}` and the fixture disagrees about its reason"
                );
                StubRow {
                    title: need("title"),
                    summary: need("summary"),
                    ready: status == "ready",
                    waits,
                    name,
                }
            })
            .collect()
    }

    /// The two Libraries list the same rows, and a planned row gives the same reason on each.
    ///
    /// Status itself is not compared, because a built-in row with a text is ready only once this build reads every key
    /// of it, which `status_is_ready_exactly_when_the_text_checks_clean` covers. What crosses the two tables is that a
    /// row the stub calls ready has a text here and a row it calls planned has none.
    #[test]
    fn the_builtin_table_lists_what_the_stub_lists() {
        let stub = stub_rows();
        let built = Library::builtin();
        let names: Vec<String> = built
            .entries()
            .iter()
            .map(|entry| format!("library/{}", entry.stem))
            .collect();
        let listed: Vec<&str> = stub.iter().map(|row| row.name.as_str()).collect();
        assert_eq!(names, listed, "the two Libraries list different rows");

        for row in &stub {
            let stem = row.name.strip_prefix("library/").expect("a library name");
            let entry = built.get(stem).expect("a row of both Libraries");
            assert_eq!(entry.title, row.title, "the title of `{stem}`");
            assert_eq!(entry.summary, row.summary, "the summary of `{stem}`");
            if row.ready {
                assert!(
                    entry.text.is_some(),
                    "`{stem}` is ready in the stub and has no text here"
                );
            } else {
                assert!(
                    entry.text.is_none(),
                    "`{stem}` is planned in the stub and has a text here"
                );
                assert_eq!(
                    entry.waits.as_deref(),
                    row.waits.as_deref(),
                    "the reason `{stem}` waits"
                );
            }
        }
    }
}
