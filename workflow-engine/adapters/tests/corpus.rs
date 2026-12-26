// SPDX-License-Identifier: Apache-2.0
//! The shared conformance corpus: every `.yml` in `workflow-canvas/api/corpus/` is checked, and the result must equal
//! the `.json` next to it. The stub's test suite reads the same folder, so a difference between the two loaders on a
//! case fails one of the two suites. A case where they differ on purpose is listed in `KNOWN_DIVERGENCES`, with the
//! stub's answer in `<case>.json` and this loader's answer in `<case>.rust.json`.
//!
//! Set `UPDATE_CORPUS=1` to write the `.json` files from this loader (and the `.rust.json` files of the listed
//! divergences). Read the diff before it is committed: a disagreement with the stub is a bug in one of them.

mod common;

use std::fs;
use std::path::PathBuf;

use workflow_core::json::{self, Json};
use workflow_core::view::check_response;
use workflow_core::{check_text, WorkflowSource};

fn corpus_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/corpus")
}

/// What the corpus compares: the counts, the summary, every diagnostic without its message, and the view. The message
/// is prose for a person, and each loader words it its own way.
fn comparable(response: &Json) -> Json {
    let mut out = Json::object();
    for key in ["errors", "warnings", "infos", "summary", "view"] {
        out.insert(key, response.get(key).cloned().unwrap());
    }
    let diagnostics = response
        .get("diagnostics")
        .and_then(Json::as_array)
        .unwrap()
        .iter()
        .map(|d| {
            let mut d = d.clone();
            if let Json::Object(map) = &mut d {
                map.remove("message");
            }
            d
        })
        .collect();
    out.insert("diagnostics", Json::Array(diagnostics));
    out
}

/// A source with no files: the corpus has no prompt files, because the stub reads none.
struct NoFiles;

impl WorkflowSource for NoFiles {
    fn workflow_bytes(&self, _: &str) -> Option<Vec<u8>> {
        None
    }
    fn prompt_file_bytes(&self, _: &str) -> Option<Vec<u8>> {
        None
    }
}

/// The cases where the two loaders differ on purpose. The fixture holds the stub's answer. Each case must keep
/// differing: `listed_divergences_still_diverge` fails when the Rust loader catches up, so the entry is removed then
/// and the case is held to the fixture like any other.
const KNOWN_DIVERGENCES: &[(&str, &str)] = &[
    (
        "anchor",
        "an anchor on a collection: the contract gives no position for it, and the two parsers start the range differently",
    ),
    (
        "alias-undefined",
        "a `*` reference to an anchor that is not defined: the Rust parser calls it a syntax error, the stub's an alias",
    ),
    (
        "anchor-on-value",
        "the position of an anchor on a value: the Rust loader starts at the `&`, the stub at the value",
    ),
    (
        "tagged",
        "the position of a tag on a value: the Rust loader starts at the `!`, the stub at the value",
    ),
    (
        "tab-indent",
        "the column of the syntax error for a tab in the indentation: the two parsers give different columns",
    ),
    (
        "nbsp",
        "the line of the syntax error for a no-break space where a space belongs: the two parsers give different lines",
    ),
    (
        "escape-double-single-backslash",
        "the column of the syntax error for `\\{` in a double-quoted string: the two parsers differ",
    ),
    (
        "stage-empty-flow",
        "two findings at one place: the contract gives no order between MISSING_KEY and STAGE_KIND_MISSING",
    ),
];

fn is_divergence(name: &str) -> bool {
    KNOWN_DIVERGENCES.iter().any(|(case, _)| *case == name)
}

/// A file of the folder that is not a case: the paths that both loaders' path rules are held to.
const NOT_A_CASE: &str = "path-vectors.json";

/// The names of the files in the corpus folder with this ending, without the ending.
fn stems(suffix: &str, not_suffix: Option<&str>) -> std::collections::BTreeSet<String> {
    fs::read_dir(corpus_dir())
        .expect("the corpus folder")
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|name| name != NOT_A_CASE)
        .filter(|name| {
            name.ends_with(suffix) && not_suffix.is_none_or(|other| !name.ends_with(other))
        })
        .map(|name| name[..name.len() - suffix.len()].to_string())
        .collect()
}

fn rust_answer(name: &str, text: &str) -> Json {
    comparable(&check_response(
        &check_text(name, text, &NoFiles, None),
        text,
    ))
}

#[test]
fn every_case_of_the_corpus_gives_its_expected_result() {
    let update = std::env::var_os("UPDATE_CORPUS").is_some();
    let mut cases: Vec<PathBuf> = fs::read_dir(corpus_dir())
        .expect("the corpus folder")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "yml"))
        .collect();
    cases.sort();
    assert!(cases.len() > 50, "the corpus has {} cases", cases.len());
    let mut wrong = Vec::new();
    for path in cases {
        let name = path.file_stem().unwrap().to_str().unwrap().to_string();
        let bytes = fs::read(&path).unwrap();
        let text = String::from_utf8(bytes).expect("a corpus file is UTF-8");
        let actual = rust_answer(&name, &text);
        // The fixture of a listed divergence holds the stub's answer. This loader's own answer is next to it.
        let (expected_path, held_to) = if is_divergence(&name) {
            (corpus_dir().join(format!("{name}.rust.json")), "rust.json")
        } else {
            (path.with_extension("json"), "json")
        };
        if update {
            fs::write(&expected_path, format!("{}\n", actual.pretty())).unwrap();
            continue;
        }
        let expected = fs::read_to_string(&expected_path)
            .unwrap_or_else(|_| panic!("{name}.{held_to} is missing"));
        if json::parse(&expected).expect("expected JSON") != actual {
            wrong.push(name);
        }
    }
    assert!(wrong.is_empty(), "these cases differ: {wrong:?}");
}

#[test]
fn listed_divergences_still_diverge() {
    let mut caught_up = Vec::new();
    for (name, _reason) in KNOWN_DIVERGENCES {
        let yml = corpus_dir().join(format!("{name}.yml"));
        let text = fs::read_to_string(&yml).unwrap_or_else(|_| panic!("{name}.yml is missing"));
        let expected = fs::read_to_string(corpus_dir().join(format!("{name}.json")))
            .unwrap_or_else(|_| panic!("{name}.json is missing"));
        if json::parse(&expected).expect("expected JSON") == rust_answer(name, &text) {
            caught_up.push(*name);
        }
    }
    assert!(
        caught_up.is_empty(),
        "these listed divergences are gone, so remove them from KNOWN_DIVERGENCES: {caught_up:?}"
    );
}

/// A `.yml` with no `.json` is a case the stub's test would fail on, and a `.json` with no `.yml` is never read.
/// A `.rust.json` exists for each listed divergence and for nothing else.
#[test]
fn the_files_of_the_corpus_match_each_other() {
    let cases = stems(".yml", None);
    assert_eq!(
        cases,
        stems(".json", Some(".rust.json")),
        "the .yml and .json files differ"
    );
    let listed: std::collections::BTreeSet<String> = KNOWN_DIVERGENCES
        .iter()
        .map(|(name, _)| name.to_string())
        .collect();
    assert_eq!(
        listed,
        stems(".rust.json", None),
        "the .rust.json files differ from KNOWN_DIVERGENCES"
    );
    assert!(listed.is_subset(&cases), "a listed divergence has no .yml");
}

/// The loop cases, in a folder of their own, which the stub's corpus test reads too.
fn loop_corpus_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/corpus-loops")
}

#[test]
fn every_loop_case_gives_its_expected_result() {
    let update = std::env::var_os("UPDATE_CORPUS").is_some();
    let mut cases: Vec<PathBuf> = fs::read_dir(loop_corpus_dir())
        .expect("the loop corpus folder")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "yml"))
        .collect();
    cases.sort();
    assert!(
        cases.len() >= 6,
        "the loop corpus has {} cases",
        cases.len()
    );
    let mut wrong = Vec::new();
    for path in cases {
        let name = path.file_stem().unwrap().to_str().unwrap().to_string();
        let text = fs::read_to_string(&path).unwrap();
        let actual = rust_answer(&name, &text);
        let expected_path = path.with_extension("json");
        if update {
            fs::write(&expected_path, format!("{}\n", actual.pretty())).unwrap();
            continue;
        }
        let expected =
            fs::read_to_string(&expected_path).unwrap_or_else(|_| panic!("{name}.json is missing"));
        if json::parse(&expected).expect("expected JSON") != actual {
            wrong.push(name);
        }
    }
    assert!(wrong.is_empty(), "these loop cases differ: {wrong:?}");
}

/// The gate cases, in a folder of their own. Only the Rust loader reads it.
#[test]
fn every_gate_case_gives_its_expected_result() {
    let update = std::env::var_os("UPDATE_CORPUS").is_some();
    let dir =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/corpus-gates");
    let mut cases: Vec<PathBuf> = fs::read_dir(dir)
        .expect("the gate corpus folder")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "yml"))
        .collect();
    cases.sort();
    assert!(
        cases.len() >= 26,
        "the gate corpus has {} cases",
        cases.len()
    );
    let mut wrong = Vec::new();
    for path in cases {
        let name = path.file_stem().unwrap().to_str().unwrap().to_string();
        let actual = rust_answer(&name, &fs::read_to_string(&path).unwrap());
        let expected_path = path.with_extension("json");
        if update {
            fs::write(&expected_path, format!("{}\n", actual.pretty())).unwrap();
            continue;
        }
        let expected =
            fs::read_to_string(&expected_path).unwrap_or_else(|_| panic!("{name}.json is missing"));
        if json::parse(&expected).expect("expected JSON") != actual {
            wrong.push(name);
        }
    }
    assert!(wrong.is_empty(), "these gate cases differ: {wrong:?}");
}

fn uses_corpus_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/corpus-uses")
}

/// The reuse cases, in a folder of their own, checked only in a build that reads the `uses` stage kind.
#[cfg(feature = "preview-slice-7")]
#[test]
fn every_uses_case_gives_its_expected_result() {
    let update = std::env::var_os("UPDATE_CORPUS").is_some();
    let mut cases: Vec<PathBuf> = fs::read_dir(uses_corpus_dir())
        .expect("the reuse corpus folder")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "yml"))
        .collect();
    cases.sort();
    assert!(
        cases.len() >= 6,
        "the reuse corpus has {} cases",
        cases.len()
    );
    let mut wrong = Vec::new();
    for path in cases {
        let name = path.file_stem().unwrap().to_str().unwrap().to_string();
        let actual = rust_answer(&name, &fs::read_to_string(&path).unwrap());
        let expected_path = path.with_extension("json");
        if update {
            fs::write(&expected_path, format!("{}\n", actual.pretty())).unwrap();
            continue;
        }
        let expected =
            fs::read_to_string(&expected_path).unwrap_or_else(|_| panic!("{name}.json is missing"));
        if json::parse(&expected).expect("expected JSON") != actual {
            wrong.push(name);
        }
    }
    assert!(wrong.is_empty(), "these reuse cases differ: {wrong:?}");
}

/// The answer to a folder case of the reuse corpus: `<case>/root.yml`, checked as the project workflow `root`
/// through a resolver over the case's `project/`, `user/` and `library/` folders, the last as a test-only Library.
#[cfg(feature = "preview-slice-7")]
fn folder_answer(case: &std::path::Path) -> Json {
    use workflow_adapters::{FileSource, Library, Lookup, Row};
    let place = common::TempDir::new("corpus-case");
    let copy = |from: &str, to: &str| {
        for entry in fs::read_dir(case.join(from)).into_iter().flatten() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_str().unwrap().to_string();
            place.write(
                &format!("{to}/.konductor/workflows/{name}"),
                &fs::read(&path).unwrap(),
            );
        }
    };
    copy("project", "project");
    copy("user", "user");
    let text = fs::read_to_string(case.join("root.yml")).unwrap();
    place.write("project/.konductor/workflows/root.yml", text.as_bytes());
    let rows = fs::read_dir(case.join("library")).into_iter().flatten();
    let rows = rows.map(|entry| {
        let path = entry.unwrap().path();
        Row {
            stem: path.file_stem().unwrap().to_str().unwrap().to_string(),
            title: "A case".to_string(),
            summary: "A corpus case.".to_string(),
            waits: None,
            text: Some(fs::read_to_string(&path).unwrap()),
        }
    });
    let library = Library::from_rows(rows.collect()).expect("the library of the case");
    let (project, user) = (place.path().join("project"), place.path().join("user"));
    let lookup = Lookup::new(&project, Some(&user)).with_shipped(&library);
    let reach = workflow_core::Reach {
        resolver: &lookup,
        place: workflow_core::Place::Project,
    };
    let checked = check_text("root", &text, &FileSource::under(&project), Some(reach));
    comparable(&check_response(&checked, &text))
}

/// The folder cases of the reuse corpus: each `<case>/root.json` is the answer to its `root.yml`.
#[cfg(feature = "preview-slice-7")]
#[test]
fn every_uses_folder_case_gives_its_expected_result() {
    let update = std::env::var_os("UPDATE_CORPUS").is_some();
    let mut cases: Vec<PathBuf> = fs::read_dir(uses_corpus_dir())
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.join("root.yml").is_file())
        .collect();
    cases.sort();
    assert!(
        cases.len() >= 4,
        "the reuse corpus has {} folder cases",
        cases.len()
    );
    let mut wrong = Vec::new();
    for case in cases {
        let actual = folder_answer(&case);
        let expected_path = case.join("root.json");
        if update {
            fs::write(&expected_path, format!("{}\n", actual.pretty())).unwrap();
            continue;
        }
        let expected = fs::read_to_string(&expected_path).expect("root.json");
        if json::parse(&expected).expect("expected JSON") != actual {
            wrong.push(case.file_name().unwrap().to_string_lossy().into_owned());
        }
    }
    assert!(wrong.is_empty(), "these folder cases differ: {wrong:?}");
}

/// A loop code is raised by a case of the loop folder, a reuse code by a case of the reuse folder, and every other code
/// by a case of the main folder. The reuse folder is read in every build, with the `root.json` of each folder case:
/// this test reads the files and checks no case.
#[test]
fn every_diagnostic_code_is_in_the_corpus() {
    let folders = [corpus_dir(), loop_corpus_dir(), uses_corpus_dir()];
    let mut seen = std::collections::BTreeSet::new();
    for entry in folders.iter().flat_map(|dir| fs::read_dir(dir).unwrap()) {
        let path = entry.unwrap().path();
        let path = if path.is_dir() {
            path.join("root.json")
        } else {
            path
        };
        if path.extension().is_some_and(|e| e == "json")
            && !path.to_string_lossy().ends_with(".rust.json")
            && path.file_name().is_some_and(|name| name != NOT_A_CASE)
        {
            let value = json::parse(&fs::read_to_string(&path).unwrap()).unwrap();
            for d in value.get("diagnostics").and_then(Json::as_array).unwrap() {
                seen.insert(d.get("code").and_then(Json::as_str).unwrap().to_string());
            }
        }
    }
    for code in workflow_core::Code::ALL {
        assert!(
            seen.contains(code.as_str()),
            "no case has {}",
            code.as_str()
        );
    }
}
