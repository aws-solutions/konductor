// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::path::Path;

use workflow_adapters::FileSource;
use workflow_core::json::Json;
use workflow_core::trust::sha256_hex;

use crate::helpers::*;

// ---------------------------------------------------------------------------------------------------------------
// Workflow

#[test]
fn getworkflow_returns_the_text_the_hash_and_the_view() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let reply = call(&f, "GET", "/api/workflow", None);
    assert_eq!(reply.status, 200);
    let json = reply.json();
    assert_eq!(json.get("text").and_then(Json::as_str), Some(HELLO));
    assert_eq!(
        json.get("hash").and_then(Json::as_str),
        Some(sha256_hex(HELLO.as_bytes()).as_str())
    );
    assert_eq!(json.get("read_only"), Some(&Json::Bool(false)));
    let view = json.get("view").unwrap();
    assert_eq!(view.get("name").and_then(Json::as_str), Some("hello"));
    assert!(
        view.get("params").is_none(),
        "a key the file leaves out is left out"
    );
    assert_eq!(
        view.get("stages")
            .and_then(Json::as_array)
            .map(<[Json]>::len),
        Some(2)
    );
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=hello", None).status,
        200
    );
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=other", None).code(),
        "not_found"
    );
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=Bad_Name", None).code(),
        "bad_name"
    );
    assert_eq!(
        call(&f, "GET", "/api/workflow?name=hello&name=hello", None).code(),
        "bad_name"
    );
}

/// The keys of the `agent` kind in the answer, as `(key, type, required)`.
fn agent_fields(json: &Json) -> Vec<(String, String, bool)> {
    json.get("stage_fields")
        .and_then(|fields| fields.get("agent"))
        .and_then(Json::as_array)
        .expect("stage_fields has the agent kind")
        .iter()
        .map(|field| {
            (
                field.get("key").and_then(Json::as_str).unwrap().to_string(),
                field
                    .get("type")
                    .and_then(Json::as_str)
                    .unwrap()
                    .to_string(),
                field.get("required") == Some(&Json::Bool(true)),
            )
        })
        .collect()
}

/// The `stage_fields` of the contract's first example for `getWorkflow`, read from the contract file as a value. The
/// block is plain: a list of fields, each a few `key: value` lines, with a string, a number, a boolean or a list of
/// words for a value.
fn contract_stage_fields() -> Json {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/openapi.yaml");
    let text = fs::read_to_string(path).expect("the contract is in the repository");
    let block = text
        .split("                    stage_fields:\n")
        .nth(1)
        .expect("the contract has an example with stage_fields");
    // Each kind has a header at the indent of 22 and its fields below it. A build below slice 5 serves the `agent` kind
    // only, and a build that reads the gate keys serves all three, as the example shows.
    let mut kinds = Json::ordered();
    let mut current: Option<(String, Vec<Json>)> = None;
    let finish = |kinds: &mut Json, kind: Option<(String, Vec<Json>)>| {
        if let Some((name, fields)) = kind {
            if cfg!(feature = "preview-slice-5") || name == "agent" {
                kinds.insert(&name, Json::Array(fields));
            }
        }
    };
    for line in block.lines() {
        let indent = line.len() - line.trim_start().len();
        if indent < 22 {
            break;
        }
        let line = line.trim();
        if indent == 22 {
            finish(&mut kinds, current.take());
            current = Some((line.trim_end_matches(':').to_string(), Vec::new()));
            continue;
        }
        let fields = &mut current.as_mut().expect("a kind header comes first").1;
        let (key, value) = match line.strip_prefix("- ") {
            Some(first) => {
                fields.push(Json::object());
                first.split_once(": ").expect("a key and a value")
            }
            None => line.split_once(": ").expect("a key and a value"),
        };
        let value = if let Some(list) = value.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
            Json::Array(list.split(", ").map(Json::str).collect())
        } else if let Some(quoted) = value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
            Json::str(quoted)
        } else if value == "true" || value == "false" {
            Json::Bool(value == "true")
        } else if let Ok(number) = value.parse::<usize>() {
            Json::number(number)
        } else {
            Json::str(value)
        };
        if let Some(Json::Object(map)) = fields.last_mut() {
            map.insert(key.to_string(), value);
        }
    }
    finish(&mut kinds, current.take());
    kinds
}

#[test]
fn getworkflow_says_which_keys_of_a_stage_a_client_may_edit_and_what_each_takes() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let json = call(&f, "GET", "/api/workflow", None).json();
    // The whole of it is the contract's example: a change to a pattern, a limit or the order of the fields turns this
    // red, and not only a change to a key.
    assert_eq!(json.get("stage_fields"), Some(&contract_stage_fields()));
    let want = [
        ("name", "name", true),
        ("agent", "name", true),
        ("prompt", "text", false),
        ("prompt_file", "path", false),
        ("outcome", "text", false),
    ]
    .map(|(key, kind, required)| (key.to_string(), kind.to_string(), required));
    assert_eq!(agent_fields(&json), want);
    let fields = json
        .get("stage_fields")
        .and_then(|f| f.get("agent"))
        .and_then(Json::as_array)
        .unwrap();
    let by_key = |key: &str| {
        fields
            .iter()
            .find(|f| f.get("key").and_then(Json::as_str) == Some(key))
            .unwrap()
    };
    // The limits are the ones the checker enforces.
    let prompt = by_key("prompt");
    assert_eq!(prompt.get("min_length").and_then(Json::as_u64), Some(1));
    assert_eq!(
        prompt.get("max_length").and_then(Json::as_u64),
        Some(32_768)
    );
    assert_eq!(
        prompt.get("excludes"),
        Some(&Json::Array(vec![Json::str("prompt_file")]))
    );
    assert_eq!(
        by_key("prompt_file").get("excludes"),
        Some(&Json::Array(vec![Json::str("prompt")]))
    );
    let name = by_key("name");
    assert_eq!(name.get("max_length").and_then(Json::as_u64), Some(64));
    assert_eq!(
        name.get("reserved"),
        Some(&Json::Array(
            ["start", "end", "run", "halt"].map(Json::str).to_vec()
        ))
    );
    assert_eq!(
        name.get("pattern").and_then(Json::as_str),
        Some("^[a-z0-9][a-z0-9-]{0,63}$")
    );
}

/// A workflow that declares params and outputs in an order that sorting would change.
const WITH_DATA: &str = "format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Say hello
params:
  zeta:
    description: Last in the alphabet.
  goal:
    default: Say hello
  alpha:
    required: false
    default: first
stages:
  - name: write
    agent: k-developer
    outputs:
      zebra: Z.md
      apple: docs/A.md
    prompt: Write {write.zebra} and {write.apple} for {run.alpha} and {run.zeta}.
  - name: review
    agent: k-quality-assurance
    outputs: {}
";

#[test]
fn getworkflow_returns_params_and_outputs_in_the_order_of_the_file() {
    let _serial = one_at_a_time();
    let f = signed_in();
    write_root(&f, WITH_DATA);
    let reply = call(&f, "GET", "/api/workflow", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let view = reply.json().get("view").cloned().unwrap();
    // The answer is text, so the order of the keys in it is what a client reads.
    let at = |needle: &str| {
        reply
            .body
            .find(needle)
            .unwrap_or_else(|| panic!("{needle}"))
    };
    assert!(at("\"zeta\":{") < at("\"goal\":{") && at("\"goal\":{") < at("\"alpha\":{"));
    assert!(at("\"zebra\":") < at("\"apple\":"));
    // What each one holds is what the file wrote, and a key the file leaves out is left out.
    let alpha = view.get("params").and_then(|p| p.get("alpha")).unwrap();
    assert_eq!(alpha.get("required"), Some(&Json::Bool(false)));
    assert_eq!(alpha.get("default").and_then(Json::as_str), Some("first"));
    assert!(alpha.get("description").is_none());
    let stages = view.get("stages").and_then(Json::as_array).unwrap();
    assert_eq!(
        stages[0]
            .get("outputs")
            .and_then(|o| o.get("apple"))
            .and_then(Json::as_str),
        Some("docs/A.md")
    );
    assert_eq!(stages[1].get("outputs"), Some(&Json::object()));
}

const WITH_CHECKS: &str = "format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Say hello
  accept:
    - id: tests-pass
      run: [make, test]
    - id: plan-exists
      file: PLAN.md
stages:
  - name: write
    agent: k-developer
    done_when: [tests-pass, tests-pass, plan-exists]
  - name: review
    agent: k-quality-assurance
    done_when: []
  - name: ship
    agent: k-developer
";

#[test]
fn getworkflow_returns_run_checks_and_done_when() {
    let _serial = one_at_a_time();
    let f = signed_in();
    write_root(&f, WITH_CHECKS);
    let reply = call(&f, "GET", "/api/workflow", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let view = reply.json().get("view").cloned().unwrap();
    let accept = view
        .get("intent")
        .and_then(|i| i.get("accept"))
        .and_then(Json::as_array)
        .unwrap();
    let words: Vec<&str> = accept[0]
        .get("run")
        .and_then(Json::as_array)
        .unwrap()
        .iter()
        .filter_map(Json::as_str)
        .collect();
    assert_eq!(words, ["make", "test"]);
    assert_eq!(
        accept[1].get("file").and_then(Json::as_str),
        Some("PLAN.md")
    );
    assert!(accept[1].get("run").is_none());
    let stages = view.get("stages").and_then(Json::as_array).unwrap();
    let ids = |stage: &Json| -> Option<Vec<String>> {
        stage.get("done_when").and_then(Json::as_array).map(|list| {
            list.iter()
                .filter_map(Json::as_str)
                .map(str::to_string)
                .collect()
        })
    };
    // The ids come as the file lists them, a repeat included, and an empty list is kept. A stage with no key has none.
    assert_eq!(
        ids(&stages[0]),
        Some(vec![
            "tests-pass".to_string(),
            "tests-pass".to_string(),
            "plan-exists".to_string()
        ])
    );
    assert_eq!(ids(&stages[1]), Some(Vec::new()));
    assert_eq!(ids(&stages[2]), None);
}

#[test]
fn a_save_with_params_and_outputs_is_accepted_and_written_as_sent() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let hash = sha256_hex(HELLO.as_bytes());
    let reply = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(WITH_DATA, Some(&hash))),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    assert_eq!(fs::read_to_string(path).unwrap(), WITH_DATA);
    let json = reply.json();
    assert_eq!(
        json.get("hash").and_then(Json::as_str),
        Some(sha256_hex(WITH_DATA.as_bytes()).as_str())
    );
    assert!(json.get("view").and_then(|v| v.get("params")).is_some());
    // A save that breaks a rule of the data keys is refused, and the file stays.
    let bad = WITH_DATA.replace("zebra: Z.md", "Zebra: Z.md");
    let refused = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&bad, json.get("hash").and_then(Json::as_str))),
    );
    assert_eq!(refused.code(), "invalid_workflow");
}

#[test]
fn getworkflow_has_the_stage_fields_when_the_view_is_null() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let broken = HELLO.replace("version: 0.1.0", "version: '1.1'");
    fs::write(
        f.project.path().join(".konductor/workflows/hello.yml"),
        broken,
    )
    .unwrap();
    let json = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(json.get("view"), Some(&Json::Null));
    assert_eq!(agent_fields(&json).len(), 5);
}

#[test]
fn each_stage_of_a_view_has_its_kind_and_its_lines_in_every_answer_that_carries_a_view() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let stages_of = |json: &Json| -> Vec<(String, u64, u64)> {
        json.get("view")
            .and_then(|v| v.get("stages"))
            .and_then(Json::as_array)
            .expect("stages")
            .iter()
            .map(|stage| {
                let range = stage.get("range").expect("range");
                (
                    stage
                        .get("kind")
                        .and_then(Json::as_str)
                        .unwrap()
                        .to_string(),
                    range.get("line").and_then(Json::as_u64).unwrap(),
                    range.get("end_line").and_then(Json::as_u64).unwrap(),
                )
            })
            .collect()
    };
    // HELLO has two stages of two lines each, from line 7.
    let want = vec![("agent".to_string(), 7, 8), ("agent".to_string(), 9, 10)];
    let mut check_body = Json::object();
    check_body.insert("text", Json::str(HELLO));
    let check_body = check_body.compact();
    assert_eq!(
        stages_of(&call(&f, "GET", "/api/workflow", None).json()),
        want
    );
    assert_eq!(
        stages_of(&call(&f, "POST", "/api/validate", Some(&check_body)).json()),
        want
    );
    let hash = hash_of(&f);
    let saved = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(HELLO, Some(&hash))),
    );
    assert_eq!(saved.status, 200, "{}", saved.body);
    assert_eq!(stages_of(&saved.json()), want);
}

#[test]
fn getworkflow_gives_the_same_diagnostics_as_the_checker() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let broken = HELLO.replace("version: 0.1.0", "version: '1.1'");
    fs::write(
        f.project.path().join(".konductor/workflows/hello.yml"),
        &broken,
    )
    .unwrap();
    let json = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(json.get("view"), Some(&Json::Null));
    let found = json.get("diagnostics").and_then(Json::as_array).unwrap();
    let checked = workflow_core::check_text("hello", &broken, &FileSource::under(f.project.path()));
    assert_eq!(found.len(), checked.diagnostics.len());
    assert_eq!(found[0], checked.diagnostics[0].to_json());
}

#[test]
fn a_file_that_is_a_link_a_directory_or_too_large_is_not_found_and_nothing_is_written() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    fs::remove_file(&path).unwrap();
    fs::write(f.project.path().join("elsewhere.yml"), HELLO).unwrap();
    std::os::unix::fs::symlink(f.project.path().join("elsewhere.yml"), &path).unwrap();
    assert_eq!(call(&f, "GET", "/api/workflow", None).code(), "not_found");
    assert_eq!(
        call(&f, "PUT", "/api/workflow", Some(&save_body(HELLO, None))).code(),
        "not_found"
    );
    assert_eq!(
        call(&f, "POST", "/api/run", Some(run_body())).code(),
        "not_found"
    );
    assert_eq!(
        fs::read_to_string(f.project.path().join("elsewhere.yml")).unwrap(),
        HELLO
    );
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert_eq!(call(&f, "GET", "/api/workflow", None).code(), "not_found");
    fs::remove_dir(&path).unwrap();
    fs::write(&path, "a".repeat(262_145)).unwrap();
    assert_eq!(call(&f, "GET", "/api/workflow", None).code(), "not_found");
    fs::write(&path, [0xff, 0xfe]).unwrap();
    assert_eq!(call(&f, "GET", "/api/workflow", None).code(), "not_found");
}

#[test]
fn savework_writes_the_bytes_exactly_as_sent() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    // A byte order mark, CRLF line ends and no final newline: none of them is changed.
    let text = format!(
        "\u{feff}{}",
        HELLO.replace('\n', "\r\n").trim_end_matches("\r\n")
    );
    let reply = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&text, Some(&hash_of(&f)))),
    );
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(fs::read(&path).unwrap(), text.as_bytes());
    let json = reply.json();
    assert_eq!(
        json.get("hash").and_then(Json::as_str),
        Some(sha256_hex(text.as_bytes()).as_str())
    );
    // The same bytes with the current hash change nothing.
    let again = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&text, Some(&sha256_hex(text.as_bytes())))),
    );
    assert_eq!(again.status, 200);
    let loaded = call(&f, "GET", "/api/workflow", None).json();
    assert_eq!(
        loaded.get("text").and_then(Json::as_str),
        Some(text.as_str())
    );
    // No temporary file is left behind.
    let names: Vec<String> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["hello.yml"]);
}

#[test]
fn a_save_with_the_wrong_base_hash_is_a_conflict_and_changes_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let path = f.project.path().join(".konductor/workflows/hello.yml");
    let changed = HELLO.replace("Say hello", "Say goodbye");
    let reply = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&changed, Some(&"0".repeat(64)))),
    );
    assert_eq!((reply.status, reply.code().as_str()), (409, "conflict"));
    assert_eq!(
        reply.json().get("current_hash").and_then(Json::as_str),
        Some(sha256_hex(HELLO.as_bytes()).as_str())
    );
    // A null base hash means the file must not exist yet.
    let reply = call(&f, "PUT", "/api/workflow", Some(&save_body(&changed, None)));
    assert_eq!(reply.code(), "conflict");
    assert!(reply.json().get("current_hash").is_some());
    assert_eq!(fs::read_to_string(&path).unwrap(), HELLO);
    // A hash for a file that is gone has no current hash.
    fs::remove_file(&path).unwrap();
    let reply = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&changed, Some(&"0".repeat(64)))),
    );
    assert_eq!(reply.code(), "conflict");
    assert!(reply.json().get("current_hash").is_none());
    // And a null hash creates it.
    let created = call(&f, "PUT", "/api/workflow", Some(&save_body(&changed, None)));
    assert_eq!(created.status, 200);
    assert_eq!(fs::read_to_string(&path).unwrap(), changed);
}

#[test]
fn a_second_save_with_the_hash_the_first_one_replaced_is_a_conflict() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let base = hash_of(&f);
    let (a, b) = (
        HELLO.replace("Say hello", "A"),
        HELLO.replace("Say hello", "B"),
    );
    let first = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&a, Some(&base))),
    );
    let second = call(
        &f,
        "PUT",
        "/api/workflow",
        Some(&save_body(&b, Some(&base))),
    );
    assert_eq!(
        (first.status, second.status, second.code().as_str()),
        (200, 409, "conflict")
    );
}

/// Saves that race with one base hash: the read of the file, the comparison and the write happen under one lock, so
/// exactly one of them wins and the others see its file. Each round starts all the threads at one moment.
#[test]
fn of_saves_that_race_with_one_base_hash_exactly_one_succeeds() {
    const THREADS: usize = 8;
    let _serial = one_at_a_time();
    let f = signed_in();
    for round in 0..5 {
        let base = hash_of(&f);
        let barrier = std::sync::Barrier::new(THREADS);
        let statuses: Vec<u16> = std::thread::scope(|scope| {
            let workers: Vec<_> = (0..THREADS)
                .map(|n| {
                    let (f, base, barrier) = (&f, &base, &barrier);
                    scope.spawn(move || {
                        let text = HELLO.replace("Say hello", &format!("round {round} writer {n}"));
                        let body = save_body(&text, Some(base));
                        barrier.wait();
                        call(f, "PUT", "/api/workflow", Some(&body)).status
                    })
                })
                .collect();
            workers.into_iter().map(|w| w.join().unwrap()).collect()
        });
        let won = statuses.iter().filter(|s| **s == 200).count();
        let lost = statuses.iter().filter(|s| **s == 409).count();
        assert_eq!((won, lost), (1, THREADS - 1), "round {round}: {statuses:?}");
    }
}

#[test]
fn checkworkflow_reports_every_problem_and_writes_nothing() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let text = HELLO.replace("version: 0.1.0", "version: 0.1.0\nowner: me");
    let mut body = Json::object();
    body.insert("text", Json::str(&text));
    let reply = call(&f, "POST", "/api/validate", Some(&body.compact()));
    assert_eq!(reply.status, 200);
    let json = reply.json();
    assert_eq!(json.get("errors").and_then(Json::as_u64), Some(1));
    assert_eq!(json.get("view"), Some(&Json::Null));
    let summary = json.get("summary").unwrap();
    assert_eq!(summary.get("valid"), Some(&Json::Bool(false)));
    assert_eq!(
        fs::read_to_string(f.project.path().join(".konductor/workflows/hello.yml")).unwrap(),
        HELLO
    );
    let mut other = Json::object();
    other.insert("name", Json::str("other"));
    other.insert("text", Json::str(HELLO));
    assert_eq!(
        call(&f, "POST", "/api/validate", Some(&other.compact())).code(),
        "read_only_workflow"
    );
}
