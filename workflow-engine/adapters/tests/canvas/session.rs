// SPDX-License-Identifier: Apache-2.0

use std::fs;
use std::path::Path;

use workflow_core::json::Json;

use crate::helpers::*;

// ---------------------------------------------------------------------------------------------------------------
// Session

/// The session reply has the fields of the contract's `SessionResponse` and no other. A field that a later contract
/// adds is added here with the code that fills it.
#[test]
fn the_session_reply_holds_only_the_fields_the_contract_names() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let body = format!("{{\"code\":\"{CODE}\"}}");
    let reply = call(&f, "POST", "/api/session", Some(&body)).json();
    let Json::Object(fields) = reply else {
        panic!("the session reply is not an object");
    };
    let names: Vec<&str> = fields.keys().map(String::as_str).collect();
    assert_eq!(
        names,
        [
            "api_version",
            "capabilities",
            "harness",
            "konductor_version",
            "limits",
            "project_root",
            "root",
            "token"
        ]
    );
}

#[test]
fn the_launch_code_works_once_and_a_wrong_one_does_not() {
    let _serial = one_at_a_time();
    let f = fixture(None);
    let body = |code: &str| format!("{{\"code\":\"{code}\"}}");
    assert_eq!(
        call(&f, "POST", "/api/session", Some(&body("wrong"))).code(),
        "invalid_code"
    );
    let first = call(&f, "POST", "/api/session", Some(&body(CODE)));
    assert_eq!(first.status, 200);
    let json = first.json();
    assert_eq!(json.get("root").and_then(Json::as_str), Some("hello"));
    assert_eq!(json.get("harness").and_then(Json::as_str), Some("fake"));
    assert_eq!(json.get("api_version").and_then(Json::as_u64), Some(1));
    assert_eq!(json.get("token").and_then(Json::as_str).unwrap().len(), 64);
    assert_eq!(
        call(&f, "POST", "/api/session", Some(&body(CODE))).code(),
        "invalid_code"
    );
    assert_eq!(
        call(
            &f,
            "POST",
            "/api/session",
            Some("{\"code\":\"x\",\"extra\":1}")
        )
        .code(),
        "bad_request"
    );
}

#[test]
fn the_session_says_which_server_it_is_what_it_serves_and_its_limits() {
    let _serial = one_at_a_time();
    let mut f = fixture(None);
    let json = session_of(&mut f);
    assert_eq!(
        json.get("konductor_version").and_then(Json::as_str),
        Some("1.2.3-test")
    );
    let limits = json.get("limits").expect("limits");
    let limit = |key: &str| limits.get(key).and_then(Json::as_u64);
    assert_eq!(limit("text_bytes"), Some(262_144));
    assert_eq!(limit("stages"), Some(40));
    assert_eq!(limit("outcome_chars"), Some(300));
    assert_eq!(limit("prompt_chars"), Some(32_768));
    assert_eq!(limit("goal_chars"), Some(2048));
}

/// What the server answers on each operation of the contract that it serves, with the method and path.
const SERVED: [(&str, &str, &str); 21] = [
    ("createSession", "POST", "/api/session"),
    ("getWorkflow", "GET", "/api/workflow"),
    ("saveWorkflow", "PUT", "/api/workflow"),
    ("checkWorkflow", "POST", "/api/validate"),
    ("createWorkflow", "POST", "/api/workflows"),
    ("startRun", "POST", "/api/run"),
    ("getRun", "GET", "/api/runs/20261024-0412-a7b3c"),
    (
        "getRunEvents",
        "GET",
        "/api/runs/20261024-0412-a7b3c/events",
    ),
    (
        "getRunWorkflow",
        "GET",
        "/api/runs/20261024-0412-a7b3c/workflow",
    ),
    ("stopRun", "POST", "/api/runs/20261024-0412-a7b3c/stop"),
    (
        "getStageOutput",
        "GET",
        "/api/runs/20261024-0412-a7b3c/stages/write/output",
    ),
    ("resumeRun", "POST", "/api/runs/20261024-0412-a7b3c/resume"),
    (
        "sendStageInput",
        "POST",
        "/api/runs/20261024-0412-a7b3c/stages/write/input",
    ),
    (
        "answerStage",
        "POST",
        "/api/runs/20261024-0412-a7b3c/stages/write/answer",
    ),
    ("listAgents", "GET", "/api/agents"),
    ("listRuns", "GET", "/api/runs"),
    ("listLibrary", "GET", "/api/library"),
    ("getLibraryWorkflow", "GET", "/api/library/library%2Fabsent"),
    (
        "copyLibraryWorkflow",
        "POST",
        "/api/library/library%2Fabsent/copy",
    ),
    ("listWorkflows", "GET", "/api/workflows"),
    ("openWorkflow", "POST", "/api/workflow/open"),
];

#[test]
fn the_capabilities_are_the_operations_that_the_server_answers_and_no_others() {
    let _serial = one_at_a_time();
    let mut f = fixture(None);
    let json = session_of(&mut f);
    let mut listed: Vec<&str> = json
        .get("capabilities")
        .and_then(Json::as_array)
        .expect("capabilities")
        .iter()
        .map(|id| id.as_str().expect("an operationId"))
        .collect();
    listed.sort_unstable();
    let mut served: Vec<&str> = SERVED.iter().map(|(id, _, _)| *id).collect();
    served.extend(["startLibraryRun", "stageOutputIteration"]);
    served.sort_unstable();
    assert_eq!(listed, served);
    for (id, method, path) in SERVED {
        let answer = call(&f, method, path, Some("{}"));
        // A run id that no run has is a 404 `not_found` of the operation itself, as is the reply to no body.
        assert_ne!(answer.status, 405, "{id} takes {method}");
        assert_ne!(answer.status, 401, "{id} is behind the token it was given");
    }
}

/// The agents of the contract's example for `listAgents`, as `(id, summary)`. The contract file is the one that the
/// Designer and the stub are checked against, so a list that matches it matches them.
fn contract_agents() -> Vec<(String, String)> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workflow-canvas/api/openapi.yaml");
    let text = fs::read_to_string(path).expect("the contract is in the repository");
    let after = text
        .split("operationId: listAgents")
        .nth(1)
        .expect("the contract has listAgents");
    let example = after
        .split("example:\n")
        .nth(1)
        .and_then(|rest| rest.split("'401':").next())
        .expect("listAgents has an example");
    let mut agents = Vec::new();
    let mut id = None;
    for line in example.lines().map(str::trim) {
        if let Some(found) = line.strip_prefix("- id: ") {
            id = Some(found.to_string());
        } else if let (Some(summary), Some(id)) = (line.strip_prefix("summary: "), id.take()) {
            agents.push((id, summary.to_string()));
        }
    }
    agents
}

#[test]
fn listagents_gives_the_agents_of_the_contract_example() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let json = call(&f, "GET", "/api/agents", None).json();
    let text = |agent: &Json, key: &str| agent.get(key).and_then(Json::as_str).unwrap().to_string();
    let got: Vec<(String, String)> = json
        .get("agents")
        .and_then(Json::as_array)
        .expect("agents")
        .iter()
        .map(|agent| (text(agent, "id"), text(agent, "summary")))
        .collect();
    let want = contract_agents();
    assert_eq!(want.len(), 8, "the example was read: {want:?}");
    assert_eq!(got, want);
}

#[test]
fn listagents_gives_the_specialist_agents_in_the_order_of_their_ids() {
    let _serial = one_at_a_time();
    let f = signed_in();
    let reply = call(&f, "GET", "/api/agents", None);
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.header("x-konductor-api"), Some("1"));
    let json = reply.json();
    let agents = json.get("agents").and_then(Json::as_array).expect("agents");
    let ids: Vec<&str> = agents
        .iter()
        .map(|agent| agent.get("id").and_then(Json::as_str).unwrap())
        .collect();
    assert_eq!(
        ids,
        [
            "k-architect",
            "k-browser",
            "k-developer",
            "k-media-analyzer",
            "k-product-manager",
            "k-quality-assurance",
            "k-researcher",
            "k-tpm"
        ]
    );
    let mut sorted = ids.clone();
    sorted.sort_unstable();
    assert_eq!(ids, sorted, "in the order of the ids");
    for agent in agents {
        let id = agent.get("id").and_then(Json::as_str).unwrap();
        let summary = agent.get("summary").and_then(Json::as_str).unwrap();
        assert!(workflow_core::rules::is_name(id), "{id} is a name");
        assert!(
            (1..=120).contains(&summary.chars().count()),
            "{id} has a line of 1 to 120 characters"
        );
    }
    // An orchestrator is not an agent that a stage can name.
    assert!(!ids
        .iter()
        .any(|id| id.contains("orchestrator") || *id == "konductor"));
}

#[test]
fn the_lists_take_the_token_and_a_get_like_every_other_call() {
    let _serial = one_at_a_time();
    let f = signed_in();
    assert_list_is_guarded(&f, "/api/agents");
    assert_list_is_guarded(&f, "/api/runs");
}

#[test]
fn a_call_with_a_wrong_or_missing_token_is_unauthorized_and_the_answer_holds_no_secret() {
    let _serial = one_at_a_time();
    let mut f = signed_in();
    let token = f.token.clone().unwrap();
    f.token = Some("0".repeat(64));
    let reply = call(&f, "GET", "/api/workflow", None);
    assert_eq!((reply.status, reply.code().as_str()), (401, "unauthorized"));
    assert!(!reply.body.contains(&token) && !reply.body.contains(CODE));
    f.token = None;
    assert_eq!(
        call(&f, "GET", "/api/workflow", None).code(),
        "unauthorized"
    );
}
