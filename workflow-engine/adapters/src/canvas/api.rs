// SPDX-License-Identifier: Apache-2.0
//! The operations of the canvas contract that this server serves. Each is a function of the shared state and the decoded
//! request, and gives a [`Reply`] or the [`ApiError`] to answer with. Each makes its checks in the order the contract
//! fixes. Nothing here reads a socket, so a test can call them without one.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::sync::atomic::Ordering;

use workflow_core::events::{kept_gates, KeptGate};
use workflow_core::input::{is_blank, is_command_like, InputRefusal, StageInputs, MAX_INPUT_BYTES};
use workflow_core::json::Json;
use workflow_core::limits::{
    MAX_FILE_BYTES, MAX_GOAL_CHARS, MAX_OUTCOME_CHARS, MAX_PROMPT_CHARS, MAX_STAGES,
};
use workflow_core::model::GateKind;
use workflow_core::ports::{Claim, Clock, LockRecord, PortError, RunLock, RunStore};
use workflow_core::rules::{
    code_points, decode_file, is_name, path_problem, MAX_SERVED_OUTPUTS, MAX_SERVED_PATH_BYTES,
};
use workflow_core::run::{Run, RunStatus, StageState, StageStatus};
use workflow_core::runner::{
    check_param, end_abandoned, plan_resume, prepare, same_stages, sweep_abandoned, ResumeRefusal,
    SweptGroup,
};
use workflow_core::time::{format_timestamp, is_run_id};
use workflow_core::trust::sha256_hex;
use workflow_core::view::{check_response, checked_view, diagnostics_json, stage_fields};
use workflow_core::{check_text, Checked};

use crate::clock::SystemClock;
use crate::file_source::{FileSource, Skip, WriteError};
use crate::launcher::SystemLauncher;
use crate::lookup::{Found, Lookup, Scope};
use crate::members::{swept_lines, Audience};
use crate::process::current_owner;
use crate::project_files::ProjectDir;
use crate::run_lock::FileRunLock;
use crate::run_store::{FileRunStore, RUNS_DIR};
use crate::stop::{holder, StopMarker, STOP_FILE};

use super::answers::{Body, Refusal, TAKE_WAIT};
use super::{Active, OpenRoot, Root, Shared, StartRefusal, StartRequest, TrustAnswer, TrustState};

/// A refusal, with the status and fields that go with its code.
#[derive(Debug)]
pub struct ApiError {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    pub extra: Vec<(&'static str, Json)>,
    pub allow: Option<&'static str>,
}

impl ApiError {
    /// The error for `code`, with the status and the sentence that the contract's examples give it.
    pub fn new(code: &'static str) -> ApiError {
        let (status, message) = match code {
            "bad_request" => (400, "The request body is not valid."),
            "bad_name" => (400, "The workflow name is not valid."),
            "bad_hash" => (400, "base_hash must be 64 hex digits or null."),
            "unauthorized" => (401, "The session token is missing or wrong."),
            "invalid_code" => (401, "The launch code is not valid."),
            "forbidden_host" => (403, "The Host header does not match this server."),
            "forbidden_origin" => (403, "The Origin header does not match this server."),
            "read_only_workflow" => (403, "This workflow is read-only."),
            "not_this_server" => (
                403,
                "This server did not start the run, so it cannot send a message to it.",
            ),
            "not_found" => (404, "There is no such path."),
            "workflow_not_kept" => (404, "This run did not keep a copy of its workflow."),
            "no_output" => (404, "This stage kept no output."),
            "method_not_allowed" => (405, "This path does not accept that method."),
            "conflict" => (409, "The file changed on disk."),
            "already_running" => (409, "A run is already active in this workspace."),
            "not_running" => (409, "The run is not running, so there is nothing to stop."),
            "cannot_resume" => (409, "This run cannot be resumed."),
            "input_off" => (409, "This stage does not take typed messages."),
            "stage_ending" => (409, "The stage is ending, so the message was not sent."),
            "input_limit" => (
                409,
                "The stage takes no more typed messages: it has had 20 typed turns, or 20 messages or 64 KiB wait for \
                 the next one.",
            ),
            "input_command" => (
                400,
                "A typed message may not start with `/` or hold an `@` that does not follow a letter or digit.",
            ),
            "not_waiting" => (409, "The stage is not waiting for an answer."),
            "gate_unverified" => (
                409,
                "The workflow of this run cannot be checked, so the gate is not known and the answer was not taken.",
            ),
            "no_workflow_open" => (409, "No workflow is open. Open or create one first."),
            "harness_unavailable" => (409, "The harness is not available."),
            "trust_required" => (409, CANNOT_ASK_MESSAGE),
            "trust_pending" => (
                409,
                "A trust question is already open in the terminal of flow view.",
            ),
            "trust_declined" => (409, DECLINED_MESSAGE),
            "no_project" => (
                409,
                "This session has no project folder to write in. Start `flow view` in a project, a folder that has a \
                 .konductor folder.",
            ),
            "too_large" => (413, "The request body is too large."),
            "invalid_workflow" => (422, "The workflow has errors."),
            "bad_answer" => (422, "The answer is not valid for this gate."),
            "bad_params" => (422, "The run needs a goal."),
            "not_available" => (422, "This library workflow is not available yet."),
            _ => (500, "The server could not read or write its files."),
        };
        ApiError {
            status,
            code,
            message: message.to_string(),
            extra: Vec::new(),
            allow: None,
        }
    }

    pub fn message(mut self, message: impl Into<String>) -> ApiError {
        self.message = message.into();
        self
    }

    pub(super) fn with(mut self, key: &'static str, value: Json) -> ApiError {
        self.extra.push((key, value));
        self
    }

    /// The body of the response.
    pub fn body(&self) -> Json {
        let mut body = Json::object();
        body.insert("error", Json::str(&self.message));
        body.insert("code", Json::str(self.code));
        for (key, value) in &self.extra {
            body.insert(key, value.clone());
        }
        body
    }
}

/// A success: the status and the JSON body.
pub struct Reply {
    pub status: u16,
    pub body: Json,
}

pub(super) fn ok(body: Json) -> Result<Reply, ApiError> {
    Ok(Reply { status: 200, body })
}

/// What a refusal says while a `konductor flow verify` holds the workspace lock. A verify is no run, so the reply has
/// no `run_id`.
pub(super) const VERIFYING_MESSAGE: &str =
    "A `konductor flow verify` is checking a finished run. Try again when it ends.";

/// A failure of the server's own storage. The client gets the fixed sentence of the contract, and the cause goes to
/// standard error with the path it names, so that whoever started the server can see what failed.
pub(super) fn io_error(cause: impl std::fmt::Debug) -> ApiError {
    let _ = writeln!(
        std::io::stderr(),
        "konductor flow view: storage error: {cause:?}"
    );
    ApiError::new("io_error")
}

pub(super) fn text_of(body: &Json, key: &str) -> Result<Option<String>, ApiError> {
    match body.get(key) {
        None => Ok(None),
        Some(Json::Str(text)) => Ok(Some(text.clone())),
        Some(_) => Err(ApiError::new("bad_request")),
    }
}

/// The body must be an object with no field outside `allowed`.
pub(super) fn only_fields(body: &Json, allowed: &[&str]) -> Result<(), ApiError> {
    match body {
        Json::Object(map) if map.keys().all(|k| allowed.contains(&k.as_str())) => Ok(()),
        _ => Err(ApiError::new("bad_request")),
    }
}

/// A `name` that is left out stays left out. One that is not a name is `bad_name`. This is the format check only: it
/// needs no root, so it comes before the question whether a workflow is open.
fn valid_name(name: Option<String>) -> Result<Option<String>, ApiError> {
    match name {
        Some(name) if !is_name(&name) => Err(ApiError::new("bad_name")),
        other => Ok(other),
    }
}

/// The refusal for a page that shows a root the session has left. The wording is the contract's example.
fn stale_root() -> ApiError {
    ApiError::new("read_only_workflow")
        .message("The session root changed. Reload the page before saving, checking, or running.")
}

/// The "`name` is the root" check of a call that writes or runs: the name's format (400), then whether a workflow is
/// open at all (409 `no_workflow_open`, whatever the name), then whether the name is the open one (403). Gives the open
/// workflow and the name that was meant.
fn writable_name(root: &Root, name: Option<String>) -> Result<(&OpenRoot, String), ApiError> {
    let name = valid_name(name)?;
    let open = root.require()?;
    let target = name.unwrap_or_else(|| open.name.clone());
    if target == open.name {
        Ok((open, target))
    } else {
        Err(stale_root())
    }
}

/// The root file as it is on disk.
enum RootFile {
    Missing,
    There { bytes: Vec<u8>, text: String },
}

/// Reads the root file. A link, a directory, an oversize file and one that is not UTF-8 are 404, as the contract's
/// "The file" says, and nothing is read through them.
fn read_root(root: &OpenRoot) -> Result<RootFile, ApiError> {
    match root.source.try_workflow_bytes(&root.name) {
        Ok(None) => Ok(RootFile::Missing),
        Ok(Some(bytes)) => match decode_file(bytes.clone()) {
            Some(text) => Ok(RootFile::There { bytes, text }),
            None => Err(unusable_file()),
        },
        Err(Skip::Unreadable) => Err(io_error("the workflow file could not be read")),
        Err(_) => Err(unusable_file()),
    }
}

fn unusable_file() -> ApiError {
    ApiError::new("not_found").message("The workflow file cannot be used.")
}

fn check(root: &OpenRoot, name: &str, text: &str) -> Checked {
    check_text(name, text, &root.source, None)
}

/// The editable document of a workflow file: what `getWorkflow` answers for the root, and what a create answers for
/// the file it wrote.
pub(super) fn document(
    name: &str,
    bytes: &[u8],
    text: &str,
    checked: &Checked,
    trust: TrustState,
) -> Json {
    document_with(name, bytes, text, checked, false, trust)
}

/// What the entry says about trust for `found`, a workflow as `startRun` would run it under `name`. The check is the one
/// `startRun` makes of the same text, so the bytes, the hash and the record key agree.
pub(super) fn trust_of(
    shared: &Shared,
    name: &str,
    checked: &Checked,
    found: &Found,
) -> TrustState {
    shared.config.entry.trust_state(name, checked, found)
}

/// [`document`] for a file that may be read only, such as a library entry.
pub(super) fn document_with(
    name: &str,
    bytes: &[u8],
    text: &str,
    checked: &Checked,
    read_only: bool,
    trust: TrustState,
) -> Json {
    let mut doc = Json::object();
    doc.insert("name", Json::str(name));
    doc.insert("read_only", Json::Bool(read_only));
    doc.insert("trusted", Json::Bool(trust.trusted));
    doc.insert("can_ask_trust", Json::Bool(trust.can_ask));
    // The same for every text, so a client has it when `view` is null too.
    doc.insert("stage_fields", stage_fields());
    doc.insert("hash", Json::str(&sha256_hex(bytes)));
    doc.insert("view", checked_view(checked, text));
    doc.insert("diagnostics", diagnostics_json(&checked.diagnostics));
    doc.insert("text", Json::str(text));
    doc
}

/// `getWorkflow`. `names` are the values of the `name` query parameter.
pub fn get_workflow(shared: &Shared, names: &[String]) -> Result<Reply, ApiError> {
    if names.len() > 1 {
        return Err(ApiError::new("bad_name"));
    }
    let current = shared.root();
    let name = valid_name(names.first().cloned())?;
    let root = current.require()?;
    let target = name.unwrap_or_else(|| root.name.clone());
    if target != root.name {
        return Err(ApiError::new("not_found").message("There is no workflow with this name."));
    }
    match read_root(root)? {
        RootFile::Missing => {
            let mut doc = Json::object();
            doc.insert("name", Json::str(&target));
            doc.insert("read_only", Json::Bool(false));
            // No file, so nothing that a Run could start.
            doc.insert("trusted", Json::Bool(false));
            doc.insert("can_ask_trust", Json::Bool(false));
            doc.insert("stage_fields", stage_fields());
            doc.insert("text", Json::Null);
            doc.insert("hash", Json::Null);
            doc.insert("view", Json::Null);
            doc.insert("diagnostics", Json::Array(Vec::new()));
            ok(doc)
        }
        RootFile::There { bytes, text } => {
            let checked = check(root, &target, &text);
            // The file as `startRun` reads it: the same text, folder and scope, so the same hash.
            let found = Found {
                scope: root.scope,
                text,
                source: root.source.clone(),
            };
            let trust = trust_of(shared, &target, &checked, &found);
            ok(document(&target, &bytes, &found.text, &checked, trust))
        }
    }
}

pub(super) fn too_large_text(text: &str) -> Result<(), ApiError> {
    if text.len() > MAX_FILE_BYTES {
        return Err(ApiError::new("too_large").message("The workflow text is too large."));
    }
    Ok(())
}

/// A valid workflow with a `uses` stage is refused where this build would open, check, save or run it: this build runs
/// no used workflow, and the contract has no code for the refusal, so it reuses `not_available`, the code of a planned
/// library entry. A file with errors gets its diagnostics first.
pub(super) fn refuse_uses(checked: &Checked) -> Result<(), ApiError> {
    match &checked.workflow {
        Some(workflow)
            if checked.is_valid() && workflow.stages.iter().any(|stage| stage.uses.is_some()) =>
        {
            Err(ApiError::new("not_available").message(workflow_core::USES_NOT_RUN))
        }
        _ => Ok(()),
    }
}

pub(super) fn invalid(checked: &Checked) -> ApiError {
    ApiError::new("invalid_workflow").with("diagnostics", diagnostics_json(&checked.diagnostics))
}

fn is_hash(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `checkWorkflow`.
pub fn check_workflow(shared: &Shared, body: &Json) -> Result<Reply, ApiError> {
    only_fields(body, &["name", "text"])?;
    let text = text_of(body, "text")?.ok_or_else(|| ApiError::new("bad_request"))?;
    let name = text_of(body, "name")?;
    let current = shared.root();
    let (root, target) = writable_name(&current, name)?;
    too_large_text(&text)?;
    let checked = check(root, &target, &text);
    refuse_uses(&checked)?;
    ok(check_response(&checked, &text))
}

/// `saveWorkflow`. Saves are one at a time, so the check of `base_hash` and the write are one step with respect to
/// any other save.
pub fn save_workflow(shared: &Shared, body: &Json) -> Result<Reply, ApiError> {
    save_workflow_with(shared, body, &|| {})
}

/// [`save_workflow`] with `before_lock` called after the body is checked and before the save waits for its lock, which
/// is the point a create can move the root in between.
pub(super) fn save_workflow_with(
    shared: &Shared,
    body: &Json,
    before_lock: &dyn Fn(),
) -> Result<Reply, ApiError> {
    only_fields(body, &["name", "text", "base_hash"])?;
    let text = text_of(body, "text")?.ok_or_else(|| ApiError::new("bad_request"))?;
    let base_hash = match body.get("base_hash") {
        Some(Json::Null) => None,
        Some(Json::Str(hash)) => Some(hash.clone()),
        _ => return Err(ApiError::new("bad_request")),
    };
    let began_on = shared.root();
    let (began_open, target) = writable_name(&began_on, text_of(body, "name")?)?;
    if base_hash.as_deref().is_some_and(|h| !is_hash(h)) {
        return Err(ApiError::new("bad_hash"));
    }
    too_large_text(&text)?;
    let checked = check(began_open, &target, &text);
    if !checked.is_valid() {
        return Err(invalid(&checked));
    }
    refuse_uses(&checked)?;
    before_lock();
    let _one_save = shared
        .saves
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    // A create that moved the root while this save waited leaves it saving a file the page no longer shows.
    let moved = shared.root();
    if moved.generation != began_on.generation {
        return Err(stale_root());
    }
    // The generation is the same, so the root is the one this save began on.
    let root = moved.require()?;
    let current = match read_root(root)? {
        RootFile::Missing => None,
        RootFile::There { bytes, .. } => Some(bytes),
    };
    let conflict = |current: Option<&Vec<u8>>| {
        let error = ApiError::new("conflict");
        match current {
            Some(bytes) => error.with("current_hash", Json::str(&sha256_hex(bytes))),
            None => error.message("The file no longer exists."),
        }
    };
    let source = &root.source;
    match (&base_hash, &current) {
        (None, Some(bytes)) => {
            return Err(conflict(Some(bytes)).message("The file already exists."))
        }
        (Some(_), None) => return Err(conflict(None)),
        (Some(base), Some(bytes)) if sha256_hex(bytes) != *base => {
            return Err(conflict(Some(bytes)))
        }
        // The same bytes: nothing to write.
        (Some(_), Some(bytes)) if bytes == text.as_bytes() => {}
        (None, None) => match source.write_workflow(&target, text.as_bytes(), true) {
            Ok(()) => {}
            Err(WriteError::Exists) => {
                return Err(match read_root(root) {
                    Ok(RootFile::There { bytes, .. }) => {
                        conflict(Some(&bytes)).message("The file already exists.")
                    }
                    _ => ApiError::new("io_error"),
                })
            }
            Err(WriteError::Other(why)) => return Err(io_error(why)),
        },
        (Some(_), Some(_)) => source
            .write_workflow(&target, text.as_bytes(), false)
            .map_err(io_error)?,
    }
    let mut saved = Json::object();
    saved.insert("hash", Json::str(&sha256_hex(text.as_bytes())));
    saved.insert("view", checked_view(&checked, &text));
    saved.insert("diagnostics", Json::Array(Vec::new()));
    ok(saved)
}

/// The goal and the other params of a run, from a body of the form `{"params": {"goal": "...", "<name>": "..."}}`.
/// Everything here needs no file: the shape, then each value on its own.
fn read_params(body: &Json) -> Result<(String, BTreeMap<String, String>), ApiError> {
    only_fields(body, &["name", "params"])?;
    let Some(params) = body.get("params") else {
        return Err(ApiError::new("bad_request"));
    };
    let Json::Object(map) = params else {
        return Err(ApiError::new("bad_request"));
    };
    // The shape of the body comes first: a value that is not a string is a malformed body, whatever its key.
    if map.values().any(|v| !matches!(v, Json::Str(_))) {
        return Err(ApiError::new("bad_request"));
    }
    let bad = |message: &str| ApiError::new("bad_params").message(message);
    let Some(Json::Str(goal)) = map.get("goal") else {
        return Err(bad("The run needs a goal."));
    };
    if goal.trim().is_empty() {
        return Err(bad("The run needs a goal."));
    }
    // A NUL cannot be passed to a program as an argument, so the session would fail to start.
    if goal.contains('\0') {
        return Err(bad("The goal cannot hold a NUL character."));
    }
    if code_points(goal) > MAX_GOAL_CHARS {
        return Err(bad("The goal is longer than 2048 characters."));
    }
    let mut others = BTreeMap::new();
    for (name, value) in map.iter().filter(|(name, _)| *name != "goal") {
        let Json::Str(value) = value else {
            return Err(ApiError::new("bad_request"));
        };
        check_param(name, value).map_err(|error| bad(&error.message()))?;
        others.insert(name.clone(), value.clone());
    }
    Ok((goal.clone(), others))
}

/// What a trust question that nobody answered says.
const UNANSWERED_MESSAGE: &str = "The question in the flow view terminal timed out.";

/// What a start says when a question ended with Ctrl+C or the end of the terminal's input. The two are one answer, so
/// the text claims neither. A stop of the server has its own text, `STOPPING_MESSAGE`.
const ENDED_MESSAGE: &str =
    "The question in the flow view terminal ended before an answer, so nothing was trusted.";

/// What a start says when the server is stopping and a question was open: nothing was trusted.
const STOPPING_MESSAGE: &str = "flow view is stopping, so nothing was trusted.";

/// What a start says when no question is asked because one ended a moment ago, unanswered or by Ctrl+C. The 10 seconds
/// are the cooldown of `flow view`, which this crate cannot see; a test of `flow view` keeps the two equal.
const COOLDOWN_MESSAGE: &str =
    "A trust question ended moments ago, so flow view waits 10 seconds before it asks again.";

/// What a start says when `flow view` has had its fill of refusals and unanswered questions. The asker lives as long as
/// the server does, so a reload of the page does not bring the questions back. The word "three" is the cap of `flow
/// view`, which this crate cannot see; a test of `flow view` ties it to that cap.
pub const CAPPED_MESSAGE: &str = "flow view stopped asking after three questions went unanswered or were refused. It asks again after it restarts.";

/// What a start says when the person did not answer yes to these bytes. An empty answer is the default of the question,
/// which is no, and an answer that is too long is a decline too. A changed file is another question, so the text says
/// "this version". The command that trusts them is the `fix` of the answer.
const DECLINED_MESSAGE: &str = "You answered no in the flow view terminal, so it will not ask about this version of the recipe again until flow view restarts.";

/// What a start says when no question can be asked: there is no terminal for it, or the file is too long to show.
const CANNOT_ASK_MESSAGE: &str =
    "This recipe is not trusted yet, and flow view cannot ask in its terminal.";

/// What a start says when a run or a verify holds the workspace lock, so no question is asked. Waiting for it to end
/// is a way out that `CANNOT_ASK_MESSAGE` does not offer.
const LOCKED_MESSAGE: &str = "A run is using this project right now, so flow view cannot ask. Wait for it to end, then press Run again.";

/// The `fix` of a refusal for trust: the command that trusts `reference`, to run in a terminal in the project folder
/// (the trust record is keyed by the git root above the folder, else the folder itself).
fn trust_fix(reference: &str) -> Json {
    Json::Str(format!(
        "Run `konductor flow trust {reference}` in a terminal in the project folder, then press Run again."
    ))
}

/// Why a start was refused for trust, as the `reason` of the error body. A client that finds no `reason` (a server
/// from before the field) treats the reason as unknown. The names are the ones of the contract.
#[derive(Debug, Clone, Copy)]
enum TrustReason {
    TimedOut,
    Cooldown,
    Capped,
    Declined,
    Ended,
    Stopping,
    CannotAsk,
    Locked,
}

impl TrustReason {
    fn name(self) -> &'static str {
        match self {
            TrustReason::TimedOut => "timed_out",
            TrustReason::Cooldown => "cooldown",
            TrustReason::Capped => "capped",
            TrustReason::Declined => "declined",
            TrustReason::Ended => "ended",
            TrustReason::Stopping => "stopping",
            TrustReason::CannotAsk => "cannot_ask",
            TrustReason::Locked => "locked",
        }
    }
}

/// `trust_required` with the command that fixes it and the reason it was refused.
fn trust_required(root: &str, reason: TrustReason) -> ApiError {
    ApiError::new("trust_required")
        .with("fix", trust_fix(root))
        .with("reason", Json::str(reason.name()))
}

/// What `startRun` runs, and the name it runs under. A `library/<name>` is a ready Library entry, run from the text it
/// ships with and leaving the root alone. Any other name must be the root, run from its saved file. Either way a
/// workflow must be open (409 `no_workflow_open`), checked after the format of the name.
fn run_target(
    shared: &Shared,
    began_on: &Root,
    name: Option<String>,
) -> Result<(String, Found), ApiError> {
    if let Some(stem) = name
        .as_deref()
        .map(super::library::stem_of_body_name)
        .transpose()?
        .flatten()
    {
        began_on.require()?;
        let text = super::library::ready_text(shared, stem)?;
        let found = Found {
            scope: Scope::Shipped,
            text: text.to_string(),
            source: FileSource::empty(),
        };
        return Ok((stem.to_string(), found));
    }
    // A malformed `name` is `bad_name`, no open workflow is `no_workflow_open`, and a name other than the root is
    // `read_only_workflow`.
    let (open, _) = writable_name(began_on, name)?;
    let text = match read_root(open)? {
        RootFile::Missing => {
            return Err(ApiError::new("not_found").message("The workflow has not been saved yet."))
        }
        RootFile::There { text, .. } => text,
    };
    let found = Found {
        scope: open.scope,
        text,
        source: open.source.clone(),
    };
    Ok((open.name.clone(), found))
}

/// `startRun`: the name, the file, the workflow, trust, an active run, the harness, in that order.
pub fn start_run(shared: &Shared, body: &Json) -> Result<Reply, ApiError> {
    start_run_with(shared, body, &|| {})
}

/// [`start_run`] with `before_lock` called after the file is checked and before the start waits for its lock, which is
/// the point a create can move the root in between.
pub(super) fn start_run_with(
    shared: &Shared,
    body: &Json,
    before_lock: &dyn Fn(),
) -> Result<Reply, ApiError> {
    let (goal, params) = read_params(body)?;
    let began_on = shared.root();
    let (name, found) = run_target(shared, &began_on, text_of(body, "name")?)?;
    let checked = check_text(&name, &found.text, &found.source, None);
    if !checked.is_valid() {
        return Err(invalid(&checked));
    }
    refuse_uses(&checked)?;
    // The params against the declaration, and the rendered prompts, come before trust: a refused call reveals nothing
    // about the state of a run.
    let workflow = checked
        .workflow
        .clone()
        .ok_or_else(|| io_error("the workflow was not resolved"))?;
    let prepared = prepare(workflow, Some(&goal), &params)
        .map_err(|error| ApiError::new("bad_params").message(error.message()))?;
    before_lock();
    let request = StartRequest {
        name: &name,
        checked: &checked,
        found: &found,
        prepared: &prepared,
        events: &shared.events,
        inputs: &shared.inputs,
        gates: &shared.gates,
    };
    // A create holds `starts` while it moves the root, so a start of the root that waited for it sees the move here.
    // A Library run does not read the root, so a move does not refuse it.
    let unmoved = || {
        if found.scope == Scope::Shipped || shared.root().generation == began_on.generation {
            Ok(())
        } else {
            Err(stale_root())
        }
    };
    let run_id = launch(shared, &request, &unmoved)?;
    let mut body = Json::object();
    body.insert("run_id", Json::str(&run_id));
    Ok(Reply { status: 202, body })
}

/// The part of a start that `startRun` and `resumeRun` share: the server's own checks, then the entry, which reads trust
/// again, takes the workspace lock and looks for the harness. `recheck` runs each time `starts` is taken, before the
/// entry, so what the caller checked before it waited still holds once no other start can run. Gives the id of the new
/// run.
fn launch(
    shared: &Shared,
    request: &StartRequest,
    recheck: &dyn Fn() -> Result<(), ApiError>,
) -> Result<String, ApiError> {
    // What the trust record is keyed by and every trust answer names: `library/<name>` for a Library run.
    let reference = request.found.reference(request.name);
    // A refusal for trust is put to the person at the terminal once, with no lock held, and the start is then tried
    // again with the same request, so the bytes that were shown are the bytes that run.
    let mut asked = false;
    let (_one_start, started) =
        loop {
            // One start at a time, so that two calls cannot both pass the check of the lock before either holds it.
            let one_start = shared
                .starts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            recheck()?;
            // A server that is stopping starts nothing: its run would outlive the shutdown. `stop` takes the same lock
            // before it looks for a live run, so a start either finishes before that or is refused here.
            if shared.stopping.load(std::sync::atomic::Ordering::SeqCst) {
                // A stop that came during a question leaves it unanswered: the page gets the answer of a question that
                // nobody answered.
                return Err(if asked {
                    trust_required(&reference, TrustReason::Stopping).message(STOPPING_MESSAGE)
                } else {
                    io_error("a run was refused because the server is stopping")
                });
            }
            match shared.config.entry.start(request) {
                Err(StartRefusal::TrustRequired) if !asked => {
                    // The place for the question is taken while `starts` is still held, so a start that comes after this
                    // one sees a question pending, also while the checks before the question run. The place is let go
                    // (the drop of `slot`) on every way out, before the start is tried again.
                    let slot = shared.config.entry.begin_question();
                    drop(one_start);
                    asked = true;
                    let Some(slot) = slot else {
                        return Err(ApiError::new("trust_pending"));
                    };
                    let answer = shared.config.entry.ask_to_trust(request);
                    drop(slot);
                    match answer {
                        TrustAnswer::Yes => {}
                        TrustAnswer::No => {
                            return Err(ApiError::new("trust_declined")
                                .with("fix", trust_fix(&reference))
                                .with("reason", Json::str(TrustReason::Declined.name())))
                        }
                        TrustAnswer::Busy => return Err(ApiError::new("trust_pending")),
                        TrustAnswer::TimedOut => {
                            return Err(trust_required(&reference, TrustReason::TimedOut)
                                .message(UNANSWERED_MESSAGE))
                        }
                        TrustAnswer::Cancelled => {
                            return Err(trust_required(&reference, TrustReason::Ended)
                                .message(ENDED_MESSAGE))
                        }
                        TrustAnswer::Cooldown => {
                            return Err(trust_required(&reference, TrustReason::Cooldown)
                                .message(COOLDOWN_MESSAGE))
                        }
                        TrustAnswer::Capped => {
                            return Err(trust_required(&reference, TrustReason::Capped)
                                .message(CAPPED_MESSAGE))
                        }
                        TrustAnswer::Locked => {
                            return Err(trust_required(&reference, TrustReason::Locked)
                                .message(LOCKED_MESSAGE))
                        }
                        // No terminal, no way to record the answer, or a question too long to show: flow view cannot ask.
                        TrustAnswer::TooLong | TrustAnswer::Unavailable => {
                            return Err(trust_required(&reference, TrustReason::CannotAsk))
                        }
                    }
                }
                result => break (one_start, result),
            }
        };
    match started {
        Ok(started) => {
            let run_id = started.run_id.clone();
            *shared
                .active
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(Active {
                run_id: started.run_id,
                handle: started.handle,
            });
            Ok(run_id)
        }
        Err(StartRefusal::TrustImpossible(fix)) => Err(ApiError::new("trust_required")
            .with("fix", Json::Str(fix))
            .with("reason", Json::str(TrustReason::CannotAsk.name()))),
        Err(StartRefusal::TrustRequired) => Err(trust_required(&reference, TrustReason::CannotAsk)),
        Err(StartRefusal::TrustPending) => Err(ApiError::new("trust_pending")),
        Err(StartRefusal::Verifying) => {
            Err(ApiError::new("already_running").message(VERIFYING_MESSAGE.to_string()))
        }
        Err(StartRefusal::AlreadyRunning(run_id)) => {
            let error = ApiError::new("already_running");
            Err(match run_id {
                Some(id) => error.with("run_id", Json::Str(id)),
                None => error,
            })
        }
        Err(StartRefusal::HarnessUnavailable { error, fix }) => {
            Err(ApiError::new("harness_unavailable")
                .message(error)
                .with("fix", Json::Str(fix)))
        }
        Err(StartRefusal::Storage(why)) => Err(io_error(why)),
    }
}

/// The contract's `Run`: the fields of the state document that it names, and no others, so the owner's process id and
/// a session's process group stay on disk. `store` gives the size of each stage's output file, and `inputs` is the
/// typed input of this server when it started the run.
fn run_json(
    shared: &Shared,
    store: &FileRunStore,
    run: &Run,
    inputs: Option<&StageInputs>,
    answers_here: bool,
) -> Json {
    let state = run.to_json();
    let mut out = Json::object();
    for key in [
        "run_id",
        "workflow",
        "harness",
        "goal",
        "status",
        "started_at",
        "finished_at",
        "exit_code",
        "order",
        "stages",
        "checks",
        "resumed_from",
    ] {
        if let Some(value) = state.get(key) {
            out.insert(key, value.clone());
        }
    }
    out.insert(
        "stages",
        stages_json(
            shared,
            store,
            run,
            state.get("stages"),
            inputs,
            answers_here,
        ),
    );
    out
}

/// The `stages` of a run: each stage as the state keeps it, plus `outputs`, the paths its result reported, and
/// `output_bytes`, the size of the output file of its newest pass when it kept one. A stage that has not passed has no
/// paths. A stage that takes a typed message now also has `input_open`, and `input_ends_at` when its harness said when
/// its time limit ends. Every stage has its `kind`, read from the workflow the run kept. A run with a stage that waits
/// is read from a workflow that is checked against the hash the run recorded: the kept copy, or else the saved file
/// that hashes to the run, and a stage that waits when neither gives its gate is `unknown`. A gate that waits has what its
/// form draws from. `answers_here` is whether this server started the run, so it can take the answer.
fn stages_json(
    shared: &Shared,
    store: &FileRunStore,
    run: &Run,
    kept: Option<&Json>,
    inputs: Option<&StageInputs>,
    answers_here: bool,
) -> Json {
    // A run that has no workflow to take its gates from has none to show: a stage of it that waits is `unknown`, and
    // every other stage reads as an agent stage. Only a run with a stage that waits is checked against its hash: the
    // read of any other run, which every run of a build without gates is, is the read of the kept copy it always was.
    let waits = run
        .stages
        .iter()
        .any(|stage| stage.status == StageStatus::Waiting);
    let text = if waits {
        gate_workflow(shared, store, run)
    } else {
        store.read_workflow(&run.run_id).ok().flatten()
    };
    let gates = text.map(|text| kept_gates(&text));
    let mut stages = Json::object();
    for (index, stage) in run.stages.iter().enumerate() {
        let mut entry = kept
            .and_then(|kept| kept.get(&stage.name))
            .cloned()
            .unwrap_or_else(Json::object);
        let paths = served_outputs(&run.run_id, stage)
            .iter()
            .map(|p| Json::str(p))
            .collect();
        entry.insert("outputs", Json::Array(paths));
        let gate = gates.as_ref().and_then(|gates| gates.get(&stage.name));
        // A stage that waits and that no verified workflow names as a gate is as unknown as one with no workflow.
        let unverified = gate.is_none() && stage.status == StageStatus::Waiting;
        entry.insert(
            "kind",
            Json::str(if unverified {
                "unknown"
            } else {
                gate.map_or("agent", |gate| gate.kind.key())
            }),
        );
        if unverified {
            // The time left is in the state; the form is not, so the server says it takes no answer.
            entry.insert("answer_open", Json::Bool(false));
        }
        if let (Some(gate), StageStatus::Waiting) = (gate, stage.status) {
            add_form(&mut entry, gate, answers_here);
        }
        if let Some(bytes) =
            store.stage_output_size(&run.run_id, index, &stage.name, stage.iteration)
        {
            entry.insert("output_bytes", Json::Number(bytes));
        }
        if let Some(inputs) = inputs.filter(|inputs| inputs.takes_input(&stage.name)) {
            entry.insert("input_open", Json::Bool(true));
            if let Some(ms) = inputs.ends_at_ms(&stage.name) {
                entry.insert("input_ends_at", Json::str(&format_timestamp(ms)));
            }
        }
        stages.insert(&stage.name, entry);
    }
    stages
}

/// What the form of a waiting gate draws from: the instruction, the outcome, the questions of an input or the note path of
/// a review, and whether this server can take the answer.
fn add_form(entry: &mut Json, gate: &KeptGate, answers_here: bool) {
    entry.insert("answer_open", Json::Bool(answers_here));
    entry.insert("instruction", Json::str(&gate.instruction));
    if let Some(outcome) = &gate.outcome {
        entry.insert("outcome", Json::str(outcome));
    }
    match gate.kind {
        GateKind::Input => {
            let questions = gate
                .outputs
                .iter()
                .map(|(name, path)| {
                    let mut question = Json::object();
                    question.insert("name", Json::str(name));
                    question.insert("path", Json::str(path));
                    question
                })
                .collect();
            entry.insert("questions", Json::Array(questions));
        }
        GateKind::Review => {
            if let Some((_, path)) = gate.outputs.first() {
                entry.insert("note_path", Json::str(path));
            }
        }
    }
}

/// The paths a stage is shown with: what its result reported once it passed, and none before. A path that breaks the
/// path rules is left out, so a state that was edited by hand cannot make the server serve a path that leaves the
/// project. So is a path of more than `MAX_SERVED_PATH_BYTES` bytes, and every path after the first
/// `MAX_SERVED_OUTPUTS`. What a result may report is not limited here: the cap is on what is served. When a path is
/// left out, the server says so on its standard error, once for the stage in each answer, and names the run and the
/// stage but never the path.
pub(super) fn served_outputs(run_id: &str, stage: &StageState) -> Vec<String> {
    if stage.status != StageStatus::Passed {
        return Vec::new();
    }
    let kept: Vec<String> = stage
        .reported_outputs
        .iter()
        .filter(|path| path.len() <= MAX_SERVED_PATH_BYTES && path_problem(path).is_none())
        .take(MAX_SERVED_OUTPUTS)
        .cloned()
        .collect();
    if kept.len() < stage.reported_outputs.len() {
        eprintln!("{}", dropped_outputs_line(run_id, &stage.name));
    }
    kept
}

/// The line for a stage whose reported paths were left out. It takes no path, so it cannot hold one.
fn dropped_outputs_line(run_id: &str, stage: &str) -> String {
    format!(
        "konductor: run {run_id}: stage {stage}: reported paths were left out of what is served"
    )
}

pub(super) fn read_run(store: &FileRunStore, run_id: &str) -> Result<Option<Run>, PortError> {
    // Only a real folder of this name counts: not a link, not a file, not a name that is no run id. One look at the
    // folder is enough, so a read does not cost more as the history grows.
    if !is_run_id(run_id)
        || !fs::symlink_metadata(store.runs_dir().join(run_id)).is_ok_and(|meta| meta.is_dir())
    {
        return Ok(None);
    }
    // A state that names another run than its own folder is a copied or edited folder, not this run.
    Ok(store
        .read_state(run_id)?
        .and_then(|text| Run::from_text(&text))
        .filter(|run| run.run_id == run_id))
}

/// A run as a reader sees it, under the dead-owner rule. A run that says `running` is looked at under the workspace
/// lock: a lock that is held means its owner lives, and the state is read as it is. A lock that is free means the owner
/// is gone. The reader then holds the lock, reads the state again and ends the run only if it still says `running`.
/// `None` when the run is gone after that.
pub(super) fn settled(
    shared: &Shared,
    store: &mut FileRunStore,
    run: Run,
) -> Result<Option<Run>, ApiError> {
    if !run.status.is_live() {
        return Ok(Some(run));
    }
    // A start takes the lock for a moment too, and a reader must not make it think another run is active.
    let _quiet = shared
        .starts
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    settle_locked(shared, store, run)
}

/// The part of [`settled`] that runs with `starts` held, so a caller that must not wait for it can take it with
/// `try_lock`.
pub(super) fn settle_locked(
    shared: &Shared,
    store: &mut FileRunStore,
    run: Run,
) -> Result<Option<Run>, ApiError> {
    let root = &shared.config.project_root;
    let mut lock = FileRunLock::new(root);
    let record = LockRecord {
        owner: current_owner(),
        run_id: run.run_id.clone(),
    };
    match lock.try_claim(&record).map_err(io_error)? {
        Claim::Held(_) => Ok(Some(run)),
        Claim::Acquired => {
            let now = SystemClock.now_ms();
            let result = end_one(shared, store, &run.run_id, now);
            lock.release();
            result.map_err(io_error)?;
            read_run(store, &run.run_id).map_err(io_error)
        }
    }
}

/// Ends the one run `run_id` if its state still says `running`, as the start of a run does for every abandoned run: the
/// session group it recorded is ended first (and the processes that still carry its marker, because the owner is dead),
/// and then the run reads `halted`. Any other run in the store is left as it
/// is, so a reader that settles the few runs it shows does not rewrite the thousands it does not. A state that
/// cannot be written (a folder that is read-only) is left as it is, and the run reads `running`, as it did when every
/// abandoned run was ended at once: one such folder does not fail the whole list.
fn end_one(
    shared: &Shared,
    store: &mut FileRunStore,
    run_id: &str,
    now_ms: u64,
) -> Result<(), PortError> {
    let Some(text) = store.read_state(run_id)? else {
        return Ok(());
    };
    let Some(mut run) = Run::from_text(&text) else {
        return Ok(());
    };
    if run.run_id != run_id || !run.status.is_live() {
        return Ok(());
    }
    if let Some(group) = run.session_group.clone() {
        let grace_ms = shared.settle_grace_ms.load(Ordering::SeqCst);
        let swept = sweep_abandoned(&group, &mut SystemLauncher::with_grace_ms(grace_ms));
        // What the sweep did is written to the server's log, because a reader of the run sees only `halted`: a member
        // that survived, a group that could not be ended and the count of processes that could not be read would
        // otherwise leave no trace.
        let swept = SweptGroup {
            run_id: run_id.to_string(),
            group,
            result: swept.group,
            members: swept.members,
        };
        shared.log_lines(&swept_lines(&swept, Audience::Log, true));
    }
    end_abandoned(&mut run, now_ms);
    let _ = store.write_state(run_id, &run.to_text());
    Ok(())
}

/// `getRun`.
pub fn get_run(shared: &Shared, run_id: &str) -> Result<Reply, ApiError> {
    let missing = || ApiError::new("not_found").message("There is no run with this id.");
    if !is_run_id(run_id) {
        return Err(missing());
    }
    let Some(mut store) = shared.store().map_err(io_error)? else {
        return Err(missing());
    };
    let run = read_run(&store, run_id)
        .map_err(io_error)?
        .ok_or_else(missing)?;
    let run = settled(shared, &mut store, run)?.ok_or_else(missing)?;
    let inputs = shared.inputs.for_run(&run.run_id);
    let mut answer = run_json(
        shared,
        &store,
        &run,
        Some(&inputs),
        started_here(shared, run_id),
    );
    if let Some(params) = kept_params(&store, run_id) {
        answer.insert("params", params);
    }
    let mut body = Json::object();
    body.insert("run", answer);
    ok(body)
}

/// The params a run kept, as `getRun` serves them. A run from before they were kept has none, and so does one whose
/// file cannot be read: the run is still served, and standard error names the run and the cause but no value.
fn kept_params(store: &FileRunStore, run_id: &str) -> Option<Json> {
    match store.read_params(run_id) {
        Ok(params) => params.map(|params| {
            Json::Object(
                params
                    .into_iter()
                    .map(|(name, value)| (name, Json::Str(value)))
                    .collect(),
            )
        }),
        Err(error) => {
            let _ = writeln!(
                std::io::stderr(),
                "konductor flow view: run {run_id}: the kept params were not read: {}",
                error.0
            );
            None
        }
    }
}

/// Where a run says its workflow was found.
enum RunPlace {
    /// The state has no place, because the run began before one was kept.
    NotRecorded,
    /// One of the three places this build knows.
    Known(Scope),
    /// A place word that a later build wrote.
    Unknown,
}

fn place_of(scope: Option<&str>) -> RunPlace {
    match scope {
        None => RunPlace::NotRecorded,
        Some("project") => RunPlace::Known(Scope::Project),
        Some("user") => RunPlace::Known(Scope::User),
        Some("shipped") => RunPlace::Known(Scope::Shipped),
        Some(_) => RunPlace::Unknown,
    }
}

/// The workflow text that the gates of a run are read from: the copy the run kept, or else, when the copy cannot be
/// used, the saved workflow, but only when the bytes of that file hash to the hash the run recorded. `None` when neither
/// is the workflow the run used.
///
/// The saved file is read as every other read of a saved workflow is: by the name in the state, which must be a workflow
/// name and so holds no path, one step at a time from the folder of its place, each step looked at without following a
/// link and the file opened with `O_NOFOLLOW`, then compared by device and inode with the file that was looked at, so a
/// link, a directory or a pipe is not read, and nothing from a request reaches the file system. The hash is of the bytes
/// that were read, and is compared before any field of the file is used.
fn gate_workflow(shared: &Shared, store: &FileRunStore, run: &Run) -> Option<String> {
    let recorded = run.workflow_hash.as_deref();
    // A copy that does not hash to what the run recorded is not the workflow the run used.
    if let Ok(Some(text)) = store.read_workflow(&run.run_id) {
        if recorded.is_none_or(|recorded| recorded == sha256_hex(text.as_bytes())) {
            return Some(text);
        }
    }
    // A run that recorded no hash cannot say the saved file is the one it used.
    let recorded = recorded?;
    let only = match place_of(run.scope.as_deref()) {
        RunPlace::Unknown => return None,
        // shortcut: a state with no place finds the nearest file by name, so a user file that a project file shadows is
        // not tried; it fails closed and only an old state has no place. Try each place if one matters.
        RunPlace::NotRecorded => None,
        RunPlace::Known(scope) => Some(scope),
    };
    let lookup = Lookup::new(&shared.config.project_root, shared.config.home.as_deref())
        .with_shipped(shared.config.library);
    let found = lookup.find_in(&run.workflow, only).found?;
    (sha256_hex(found.text.as_bytes()) == recorded).then_some(found.text)
}

/// `getRunWorkflow`: the text the run started from, and whether the saved file has changed since. The run is looked up
/// as `getRun` does, and the copy is read as the state is: a link, a file that is not a regular file, one over the size
/// limit of a workflow and one that is not UTF-8 are a storage failure, and the text is never written to the log.
pub fn get_run_workflow(shared: &Shared, run_id: &str) -> Result<Reply, ApiError> {
    let missing = || ApiError::new("not_found").message("There is no run with this id.");
    if !is_run_id(run_id) {
        return Err(missing());
    }
    let Some(store) = shared.store().map_err(io_error)? else {
        return Err(missing());
    };
    let run = read_run(&store, run_id)
        .map_err(io_error)?
        .ok_or_else(missing)?;
    let Some(text) = store.read_workflow(run_id).map_err(io_error)? else {
        return Err(ApiError::new("workflow_not_kept"));
    };
    // A copy that does not hash to what the run recorded is not the workflow the run used, so it is not shown as that.
    let copy_hash = sha256_hex(text.as_bytes());
    if run
        .workflow_hash
        .as_deref()
        .is_some_and(|recorded| recorded != copy_hash)
    {
        return Err(io_error("the kept workflow is not the one the run hashed"));
    }
    // The workflow is compared with the file in the place the run started from, found as `flow verify` finds it: the
    // project folder, the user folder or the built-in table. A state from before the place was kept is looked up as a
    // bare name, and a place this build does not know cannot be looked at, so the run reads as changed.
    let changed = match place_of(run.scope.as_deref()) {
        RunPlace::Unknown => true,
        RunPlace::NotRecorded => differs_from_found(shared, &run, &copy_hash, None),
        RunPlace::Known(scope) => differs_from_found(shared, &run, &copy_hash, Some(scope)),
    };
    let mut body = Json::object();
    body.insert("text", Json::str(&text));
    body.insert("changed", Json::Bool(changed));
    ok(body)
}

/// Whether the workflow of `run`, looked up in `only` (or as a bare name when that is `None`), is not the one whose
/// hash is `copy_hash`. A file that is gone, or that the file rules do not let the server read (a link, one that is not
/// a regular file, one over the size limit, one that is not UTF-8), is not found and no longer matches. A state with no
/// recorded hash cannot say the file is the one the run used.
fn differs_from_found(shared: &Shared, run: &Run, copy_hash: &str, only: Option<Scope>) -> bool {
    let lookup = Lookup::new(&shared.config.project_root, shared.config.home.as_deref())
        .with_shipped(shared.config.library);
    match lookup.find_in(&run.workflow, only).found {
        Some(found) => {
            run.workflow_hash.is_none() || sha256_hex(found.text.as_bytes()) != copy_hash
        }
        None => true,
    }
}

/// `stopRun`: the body, the run, the dead-owner rule, the state, and the holder of the lock, in that order. The request
/// is one empty file in the run folder, and this call never signals a process of its own: the only signalling it can
/// reach is the settle of a dead owner's run that every read makes, which it never reaches for a run whose lock is
/// held.
pub fn stop_run(shared: &Shared, run_id: &str, body: &Json) -> Result<Reply, ApiError> {
    only_fields(body, &[])?;
    let missing = || ApiError::new("not_found").message("There is no run with this id.");
    if !is_run_id(run_id) {
        return Err(missing());
    }
    let Some(mut store) = shared.store().map_err(io_error)? else {
        return Err(missing());
    };
    let run = read_run(&store, run_id)
        .map_err(io_error)?
        .ok_or_else(missing)?;
    if !run.status.is_live() {
        return Err(ApiError::new("not_running"));
    }
    // One start at a time, held from the settle to the marker. The peek of the lock takes the claim file for a moment,
    // and a start in this server that met it would fail with `UnreadableLock`.
    let _quiet = shared
        .starts
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    settle_locked(shared, &mut store, run)?;
    // The owner may have ended the run while this call waited, and a settle may have ended it for a dead owner.
    let run = read_run(&store, run_id)
        .map_err(io_error)?
        .ok_or_else(missing)?;
    if !run.status.is_live() {
        return Err(ApiError::new("not_running"));
    }
    let root = &shared.config.project_root;
    if !holder(root, run_id).map_err(io_error)?.owner_lives() {
        return Err(ApiError::new("not_running"));
    }
    StopMarker::request(root, run_id).map_err(|cause| {
        // The cause names the path from the project root, and the client gets the same path.
        io_error(&cause.0).message(format!(
            "Could not write the stop request at `{RUNS_DIR}/{run_id}/{STOP_FILE}`."
        ))
    })?;
    Ok(Reply {
        status: 202,
        body: wrap(shared, &store, &run),
    })
}

/// The refusal of a resume, with its reason.
fn cannot_resume(reason: &str, message: impl Into<String>) -> ApiError {
    ApiError::new("cannot_resume")
        .message(message)
        .with("reason", Json::str(reason))
}

/// `resumeRun`: the body, the run, the dead-owner rule, the state, the kept workflow, the kept params, `from_stage` and
/// the outputs of the stages carried, in that order, and then what `startRun` checks: trust, read again on the kept
/// bytes, an active run and the harness. The new run is a run of its own that names the old one in `resumed_from`, and
/// the old run is not changed.
///
/// The plan is made again under `starts`, once no run holds the workspace, so a run that ended while the resume waited,
/// or that was still writing when it came in, cannot have changed a carried output unseen.
///
/// shortcut: a `flow run` from a terminal that starts and ends between that second plan and the entry's look at the
/// lock is not seen. Plan again inside the entry, under the workspace lock, if that window ever matters.
pub fn resume_run(shared: &Shared, run_id: &str, body: &Json) -> Result<Reply, ApiError> {
    only_fields(body, &["from_stage"])?;
    let from_stage = text_of(body, "from_stage")?;
    let missing = || ApiError::new("not_found").message("There is no run with this id.");
    if !is_run_id(run_id) {
        return Err(missing());
    }
    let Some(mut store) = shared.store().map_err(io_error)? else {
        return Err(missing());
    };
    let run = read_run(&store, run_id)
        .map_err(io_error)?
        .ok_or_else(missing)?;
    let old = settled(shared, &mut store, run)?.ok_or_else(missing)?;
    let refused = |refusal: ResumeRefusal| match refusal {
        ResumeRefusal::UnknownStage => ApiError::new("bad_request").message(refusal.message()),
        _ => cannot_resume(refusal.code(), refusal.message()),
    };
    if old.status != RunStatus::Halted {
        return Err(refused(ResumeRefusal::NotHalted));
    }
    let found = kept_workflow(shared, &store, &old)?;
    let checked = check_text(&old.workflow, &found.text, &found.source, None);
    if !checked.is_valid() {
        return Err(invalid(&checked));
    }
    refuse_uses(&checked)?;
    let workflow = checked
        .workflow
        .clone()
        .ok_or_else(|| io_error("the workflow was not resolved"))?;
    // The stage list belongs to the kept workflow, so it is checked before the params, in the contract's order.
    if !same_stages(&old, &workflow) {
        return Err(refused(ResumeRefusal::StagesDiffer));
    }
    let not_kept = |message: &str| cannot_resume("params_not_kept", message);
    let mut params = match store.read_params(run_id) {
        Ok(Some(params)) => params,
        Ok(None) => return Err(not_kept("This run did not keep its params.")),
        Err(error) => {
            let _ = writeln!(
                std::io::stderr(),
                "konductor flow view: run {run_id}: the kept params were not read: {}",
                error.0
            );
            return Err(not_kept("The kept params of this run could not be read."));
        }
    };
    // A blank goal is what a workflow's empty default gave, so the default gives it again.
    let goal = params.remove("goal").filter(|goal| !goal.trim().is_empty());
    let mut prepared =
        prepare(workflow, goal.as_deref(), &params).map_err(|error| not_kept(&error.message()))?;
    let mut files = ProjectDir::new(&shared.config.project_root);
    let resume = plan_resume(&old, &prepared.workflow, from_stage.as_deref(), &mut files)
        .map_err(refused)?;
    prepared.resume_from(resume.clone());
    let request = StartRequest {
        name: &old.workflow,
        checked: &checked,
        found: &found,
        prepared: &prepared,
        events: &shared.events,
        inputs: &shared.inputs,
        gates: &shared.gates,
    };
    let workflow = &prepared.workflow;
    let unchanged = || {
        // A run that holds the workspace can still write a carried output and end before the entry looks at the lock.
        super::new_file::refuse_while_running(shared)?;
        let now = read_run(&store, run_id)
            .map_err(io_error)?
            .ok_or_else(missing)?;
        let mut files = ProjectDir::new(&shared.config.project_root);
        match plan_resume(&now, workflow, from_stage.as_deref(), &mut files) {
            Ok(again) if again == resume => Ok(()),
            // A plan that differs means the halted run's state was rewritten in the wait. No reason names that, and
            // the run is no longer the halted run the resume was asked for, so `not_halted` is the closest.
            Ok(_) => Err(refused(ResumeRefusal::NotHalted)),
            Err(refusal) => Err(refused(refusal)),
        }
    };
    let new_id = launch(shared, &request, &unchanged)?;
    let mut body = Json::object();
    body.insert("run_id", Json::str(&new_id));
    body.insert("resumed_from", Json::str(run_id));
    Ok(Reply { status: 202, body })
}

/// The workflow a resume runs: the file in the place the run started from, found as `getRunWorkflow` finds it, which
/// must have the bytes of the copy the run kept, and the copy the hash the run recorded.
fn kept_workflow(shared: &Shared, store: &FileRunStore, run: &Run) -> Result<Found, ApiError> {
    let changed = || {
        cannot_resume(
            "workflow_changed",
            "The workflow changed since this run started, so it cannot be resumed.",
        )
    };
    let Some(text) = store.read_workflow(&run.run_id).map_err(io_error)? else {
        return Err(cannot_resume(
            "workflow_not_kept",
            "This run did not keep a copy of its workflow.",
        ));
    };
    let copy_hash = sha256_hex(text.as_bytes());
    if run.workflow_hash.as_deref() != Some(copy_hash.as_str()) {
        return Err(changed());
    }
    let only = match place_of(run.scope.as_deref()) {
        RunPlace::Unknown => return Err(changed()),
        RunPlace::NotRecorded => None,
        RunPlace::Known(scope) => Some(scope),
    };
    let lookup = Lookup::new(&shared.config.project_root, shared.config.home.as_deref())
        .with_shipped(shared.config.library);
    match lookup.find_in(&run.workflow, only).found {
        Some(found) if sha256_hex(found.text.as_bytes()) == copy_hash => Ok(found),
        _ => Err(changed()),
    }
}

/// Whether the run this server started last is `run_id`. A server starts one run at a time, and its typed input
/// belongs to that run.
fn started_here(shared: &Shared, run_id: &str) -> bool {
    shared
        .active
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .is_some_and(|active| active.run_id == run_id)
}

/// `sendStageInput`: the body, the run, the stage, the state of the run, the server that started it, then what the
/// stage itself says, in that order. The text goes only to the stage, its output file and its console events, cleaned.
/// No answer of this route and no log line holds it.
pub fn send_stage_input(
    shared: &Shared,
    run_id: &str,
    stage: &str,
    body: &Json,
) -> Result<Reply, ApiError> {
    send_stage_input_with(shared, run_id, stage, body, &|| {})
}

/// [`send_stage_input`], with `before_send` called after the run was read as running and before the message is handed
/// to the stage, so a test can change the run in between.
pub(super) fn send_stage_input_with(
    shared: &Shared,
    run_id: &str,
    stage: &str,
    body: &Json,
    before_send: &dyn Fn(),
) -> Result<Reply, ApiError> {
    only_fields(body, &["text"])?;
    let Some(text) = text_of(body, "text")? else {
        return Err(ApiError::new("bad_request"));
    };
    if text.len() > MAX_INPUT_BYTES || text.contains('\0') {
        return Err(ApiError::new("bad_request").message(
            "A typed message must be at most 16384 bytes of UTF-8 and hold no NUL character.",
        ));
    }
    if is_blank(&text) {
        return Err(ApiError::new("bad_request").message("A typed message must not be blank."));
    }
    if is_command_like(&text) {
        return Err(ApiError::new("input_command"));
    }
    let missing = || ApiError::new("not_found").message("There is no run with this id.");
    if !is_run_id(run_id) {
        return Err(missing());
    }
    let Some(store) = shared.store().map_err(io_error)? else {
        return Err(missing());
    };
    let run = read_run(&store, run_id)
        .map_err(io_error)?
        .ok_or_else(missing)?;
    if !run.stages.iter().any(|known| known.name == stage) {
        return Err(ApiError::new("not_found").message("The run has no stage with this name."));
    }
    let not_running = || {
        ApiError::new("not_running").message("The stage is not running, so it takes no message.")
    };
    if run.status != RunStatus::Running {
        return Err(not_running());
    }
    before_send();
    // The handle reaches only a stage this server opened for this run, so the send needs no start lock: a run that
    // ended, and a new one started, since the read above is refused here.
    match shared.inputs.for_run(run_id).send(stage, &text) {
        Ok(queued) => {
            let mut body = Json::object();
            body.insert("queued", Json::number(queued));
            Ok(Reply { status: 202, body })
        }
        Err(InputRefusal::NotRunning) if !started_here(shared, run_id) => {
            let running = read_run(&store, run_id)
                .map_err(io_error)?
                .is_some_and(|run| run.status == RunStatus::Running);
            Err(if running {
                ApiError::new("not_this_server")
            } else {
                not_running()
            })
        }
        Err(InputRefusal::NotRunning) => Err(not_running()),
        Err(refusal) => Err(ApiError::new(refusal.code())),
    }
}

/// The body of `answerStage`, by shape: a review has `decision` and may have `note`, and an input has `answers`. A body
/// with neither, with both, with another key, or with a value of another type is `bad_request`, so it is refused before
/// any run is looked at.
fn read_answer(body: &Json) -> Result<Body, ApiError> {
    let bad = || ApiError::new("bad_request");
    let Json::Object(map) = body else {
        return Err(bad());
    };
    if map
        .keys()
        .any(|key| !matches!(key.as_str(), "decision" | "note" | "answers"))
    {
        return Err(bad());
    }
    match (map.get("decision"), map.get("answers")) {
        (Some(Json::Str(decision)), None) => Ok(Body::Review {
            decision: decision.clone(),
            note: text_of(body, "note")?,
        }),
        (None, Some(Json::Object(answers))) if !map.contains_key("note") => {
            let mut texts = BTreeMap::new();
            for (name, text) in answers {
                let Json::Str(text) = text else {
                    return Err(bad());
                };
                texts.insert(name.clone(), text.clone());
            }
            Ok(Body::Input { answers: texts })
        }
        _ => Err(bad()),
    }
}

/// How long the answer waits for the run to leave the gate once the owner took the answer, so that the run it gives is the
/// run after the gate and not before it.
const AFTER_TAKEN: std::time::Duration = std::time::Duration::from_secs(3);

/// `answerStage`: the body, the run, the stage, the server that started the run, whether the stage waits, whether the
/// kept copy or a saved file that hashes to the run gives the gate, the shape of its kind, and then the answer, in that
/// order. The text goes to the owner of the run and to the files that the gate
/// declares, and nowhere else: no answer of this route, no log line, no event and no state holds it.
pub fn answer_stage(
    shared: &Shared,
    run_id: &str,
    stage: &str,
    body: &Json,
) -> Result<Reply, ApiError> {
    let body = read_answer(body)?;
    let missing = || ApiError::new("not_found").message("There is no run with this id.");
    if !is_run_id(run_id) {
        return Err(missing());
    }
    let Some(mut store) = shared.store().map_err(io_error)? else {
        return Err(missing());
    };
    let run = read_run(&store, run_id)
        .map_err(io_error)?
        .ok_or_else(missing)?;
    // The dead-owner rule first, so a run whose owner is gone reads as halted and is not waiting.
    let run = settled(shared, &mut store, run)?.ok_or_else(missing)?;
    if !run.stages.iter().any(|known| known.name == stage) {
        return Err(ApiError::new("not_found").message("The run has no stage with this name."));
    }
    let waits = |run: &Run| {
        run.stages
            .iter()
            .any(|known| known.name == stage && known.status == StageStatus::Waiting)
    };
    // A run that has ended has nothing to answer, whoever started it. A live run that another program started is that
    // program's to answer.
    if !started_here(shared, run_id) {
        return Err(if run.status.is_live() {
            ApiError::new("not_this_server")
                .message("This server did not start the run, so it cannot answer its gate.")
        } else {
            ApiError::new("not_waiting")
        });
    }
    if !waits(&run) {
        return Err(ApiError::new("not_waiting"));
    }
    // The gate must be one that the kept copy of the workflow, or the saved file that hashes to what the run recorded,
    // says it is. With neither, the answer is refused and no guess is made from what the owner holds.
    let known = gate_workflow(shared, &store, &run)
        .is_some_and(|text| kept_gates(&text).contains_key(stage));
    if !known {
        return Err(ApiError::new("gate_unverified"));
    }
    shared
        .gates
        .offer(run_id, stage, body, TAKE_WAIT)
        .map_err(|refusal| match refusal {
            Refusal::NotWaiting => ApiError::new("not_waiting"),
            Refusal::Shape => ApiError::new("bad_request"),
            Refusal::Answer => ApiError::new("bad_answer"),
        })?;
    // The owner has the answer and is writing the files. The run is read again once it has left the gate.
    let until = std::time::Instant::now() + AFTER_TAKEN;
    let mut after = run;
    loop {
        // The answer was taken, so a read that fails is not a failure of the answer: the last run read is given.
        if let Ok(Some(run)) = read_run(&store, run_id) {
            after = run;
        }
        if !waits(&after) || std::time::Instant::now() >= until {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    ok(wrap(shared, &store, &after))
}

/// How many runs `listRuns` gives when `limit` is left out, and the most it gives.
const DEFAULT_RUNS: usize = 50;
const MAX_RUNS: usize = 200;

/// The `limit` of `listRuns`: a whole number from 1 to 200, given once. `values` are the values of the parameter.
fn read_limit(values: &[String]) -> Result<usize, ApiError> {
    let bad = || ApiError::new("bad_request").message("`limit` is not valid.");
    let [value] = values else {
        return if values.is_empty() {
            Ok(DEFAULT_RUNS)
        } else {
            Err(bad())
        };
    };
    // Digits only, with no sign, no leading zero and no more than the length that a limit can have.
    let whole = !value.is_empty()
        && value.len() <= 16
        && value.bytes().all(|b| b.is_ascii_digit())
        && (value == "0" || !value.starts_with('0'));
    match value.parse::<usize>() {
        Ok(limit) if whole && (1..=MAX_RUNS).contains(&limit) => Ok(limit),
        _ => Err(bad()),
    }
}

/// A row of the history: the run's id, when it started and finished, its harness, its status and its goal, cut to the
/// limit of a goal at a character boundary. `finished_at` is `null` while the run is running.
fn summary_json(run: &Run) -> Json {
    let truncated = code_points(&run.goal) > MAX_GOAL_CHARS;
    let goal: String = run.goal.chars().take(MAX_GOAL_CHARS).collect();
    let mut row = Json::object();
    row.insert("run_id", Json::str(&run.run_id));
    row.insert("started_at", Json::str(&format_timestamp(run.started_at)));
    row.insert(
        "finished_at",
        run.finished_at
            .map_or(Json::Null, |at| Json::str(&format_timestamp(at))),
    );
    row.insert("harness", Json::str(&run.harness));
    row.insert("status", Json::str(run.status.as_str()));
    row.insert("goal", Json::Str(goal));
    row.insert("goal_truncated", Json::Bool(truncated));
    row
}

/// The part of a run id that comes from the minute it started: `YYYYMMDD-HHMM`.
fn minute_of(run_id: &str) -> &str {
    &run_id[..13]
}

/// `listRuns`: the runs of the root workflow that `getRun` can read, newest first, at most `limit` of them. `limits` are
/// the values of the `limit` parameter. The runs are ordered and cut to the limit first, and then each one that is
/// listed and says `running` is read under the dead-owner rule, as `getRun` does, so a store with thousands of
/// abandoned runs costs a request no more than one with a few.
pub fn list_runs(shared: &Shared, limits: &[String]) -> Result<Reply, ApiError> {
    let limit = read_limit(limits)?;
    let current = shared.root();
    // With no workflow open there is no root workflow, so no run belongs to it: an empty list, not a refusal.
    let Some(root) = current.name() else {
        let mut body = Json::object();
        body.insert("runs", Json::Array(Vec::new()));
        return ok(body);
    };
    let mut rows = Vec::new();
    let mut store = shared.store().map_err(io_error)?;
    let runs_dir = store.as_ref().map(|store| store.runs_dir().to_path_buf());
    if let Some(store) = store.as_mut() {
        let mut ids = store.list().map_err(io_error)?;
        // A run id starts with the minute the run started, so a run in an earlier minute than the ones that fill the
        // list cannot belong in it. A minute is read whole, because the runs in it are ordered by the second.
        ids.sort_unstable_by(|a, b| b.cmp(a));
        let mut full_at: Option<String> = None;
        for id in &ids {
            if full_at
                .as_deref()
                .is_some_and(|minute| minute_of(id) < minute)
            {
                break;
            }
            // A run folder that cannot be read is not a run that `getRun` can read, so it is not listed.
            let Some(run) = store
                .read_state(id)
                .ok()
                .flatten()
                .and_then(|text| Run::from_text(&text))
            else {
                continue;
            };
            // A state that names another run than its own folder is not listed, as `getRun` does not read it.
            if run.workflow != *root || run.run_id != *id {
                continue;
            }
            rows.push(run);
            if full_at.is_none() && rows.len() >= limit {
                full_at = Some(minute_of(id).to_string());
            }
        }
    }
    // The state keeps the second a run started in and no finer time. Runs of one second are ordered by when their
    // folders were made, which is when they started, and by their ids where the file system does not say.
    let made = |run: &Run| {
        runs_dir
            .as_ref()
            .and_then(|dir| std::fs::symlink_metadata(dir.join(&run.run_id)).ok())
            .and_then(|meta| meta.created().ok())
    };
    let mut rows: Vec<_> = rows.into_iter().map(|run| (made(&run), run)).collect();
    rows.sort_by(|(made_a, a), (made_b, b)| {
        b.started_at
            .cmp(&a.started_at)
            .then_with(|| made_b.cmp(made_a))
            .then_with(|| b.run_id.cmp(&a.run_id))
    });
    rows.truncate(limit);
    let mut listed = Vec::with_capacity(rows.len());
    if let Some(store) = store.as_mut() {
        for (_, run) in rows {
            // A run that is gone by now is not listed, and the row is not made up for by another.
            if let Some(run) = settled(shared, store, run)? {
                listed.push(run);
            }
        }
    }
    let mut body = Json::object();
    body.insert(
        "runs",
        Json::Array(listed.iter().map(summary_json).collect()),
    );
    ok(body)
}

fn wrap(shared: &Shared, store: &FileRunStore, run: &Run) -> Json {
    let inputs = shared.inputs.for_run(&run.run_id);
    let mut body = Json::object();
    body.insert(
        "run",
        run_json(
            shared,
            store,
            run,
            Some(&inputs),
            started_here(shared, &run.run_id),
        ),
    );
    body
}

/// The specialist agents of Konductor that a stage may name, in the order of their ids, each with the line the contract
/// gives it. This version does not look up whether an agent exists, so the list is fixed and does not read the agent
/// catalog, which finds one agent by its id. An orchestrator is not listed, because a stage cannot use one.
const AGENTS: [(&str, &str); 8] = [
    ("k-architect", "System designs, API specs and data models"),
    ("k-browser", "Browser automation with Playwright"),
    ("k-developer", "Backend and frontend code, code review"),
    ("k-media-analyzer", "PDFs, images and diagrams"),
    ("k-product-manager", "User stories and requirements"),
    ("k-quality-assurance", "Test coverage and test strategy"),
    ("k-researcher", "External docs, web and AWS documentation"),
    ("k-tpm", "Program plans and status reports"),
];

/// `listAgents`.
pub fn list_agents() -> Result<Reply, ApiError> {
    let agents = AGENTS
        .iter()
        .map(|(id, summary)| {
            let mut agent = Json::object();
            agent.insert("id", Json::str(id));
            agent.insert("summary", Json::str(summary));
            agent
        })
        .collect();
    let mut body = Json::object();
    body.insert("agents", Json::Array(agents));
    ok(body)
}

/// The limits that the session reports, by their names in the contract. They are the constants that the checker and the
/// run start enforce, so a client reads what the server holds a workflow and a run to.
fn limits_json() -> Json {
    let mut limits = Json::object();
    limits.insert("text_bytes", Json::number(MAX_FILE_BYTES));
    limits.insert("stages", Json::number(MAX_STAGES));
    limits.insert("outcome_chars", Json::number(MAX_OUTCOME_CHARS));
    limits.insert("prompt_chars", Json::number(MAX_PROMPT_CHARS));
    limits.insert("goal_chars", Json::number(MAX_GOAL_CHARS));
    limits
}

/// `createSession`.
pub fn create_session(shared: &Shared, body: &Json) -> Result<Reply, ApiError> {
    only_fields(body, &["code"])?;
    let code = text_of(body, "code")?.ok_or_else(|| ApiError::new("bad_request"))?;
    let length = code_points(&code);
    if !(1..=256).contains(&length) {
        return Err(ApiError::new("bad_request"));
    }
    let now = shared.config.clock.now_ms();
    let token = shared
        .gate
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .exchange(&code, now, super::guards::new_secret)
        .map_err(io_error)?
        .ok_or_else(|| ApiError::new("invalid_code"))?;
    let mut session = Json::object();
    session.insert("token", Json::Str(token));
    // Left out when nothing is open, as `project_root` is left out when there is no project.
    if let Some(name) = shared.root().name() {
        session.insert("root", Json::str(name));
    }
    session.insert("harness", Json::str(&shared.config.harness));
    session.insert("api_version", Json::number(1));
    session.insert(
        "konductor_version",
        Json::str(&shared.config.konductor_version),
    );
    session.insert(
        "capabilities",
        Json::Array(
            super::server::OPERATIONS
                .iter()
                .chain(super::server::FEATURES)
                .map(|id| Json::str(id))
                .collect(),
        ),
    );
    session.insert("limits", limits_json());
    // Only a session that has a project names one: without it the lookup reads the working folder, which is no project.
    if shared.config.new_files.is_ok() {
        let root =
            super::local::display_path(&shared.config.project_root, shared.config.home.as_deref());
        session.insert("project_root", Json::Str(root));
    }
    ok(session)
}

#[cfg(test)]
mod outputs_tests {
    use super::*;

    fn stage(status: StageStatus, reported: &[&str]) -> StageState {
        StageState {
            name: "write".to_string(),
            status,
            reported_outputs: reported.iter().map(|p| p.to_string()).collect(),
            detail: None,
            iteration: 1,
            passes: Vec::new(),
            wait_ends_at: None,
        }
    }

    #[test]
    fn a_path_that_breaks_the_rules_is_not_served() {
        let served = served_outputs(
            "20261024-0412-ab12",
            &stage(StageStatus::Passed, &["../secret", "/etc/passwd", "a.md"]),
        );
        assert_eq!(served, vec!["a.md".to_string()]);
    }

    #[test]
    fn a_stage_serves_at_most_256_paths_and_keeps_the_first_ones() {
        let reported: Vec<String> = (0..300).map(|n| format!("f{n}.md")).collect();
        let refs: Vec<&str> = reported.iter().map(String::as_str).collect();
        let served = served_outputs("20261024-0412-ab12", &stage(StageStatus::Passed, &refs));
        assert_eq!(served.len(), MAX_SERVED_OUTPUTS);
        assert_eq!(served.first().map(String::as_str), Some("f0.md"));
        assert_eq!(served.last().map(String::as_str), Some("f255.md"));
    }

    #[test]
    fn the_length_of_a_path_counts_in_bytes_not_characters() {
        // 513 two-byte characters are 1026 bytes, and only 513 characters.
        let wide = "é".repeat(513);
        let served = served_outputs(
            "20261024-0412-ab12",
            &stage(StageStatus::Passed, &[&wide, "a.md"]),
        );
        assert_eq!(served, vec!["a.md".to_string()]);
    }

    #[test]
    fn a_path_of_more_than_1024_bytes_is_dropped_and_its_neighbours_are_served() {
        let long = "x".repeat(MAX_SERVED_PATH_BYTES + 1);
        let at_limit = "y".repeat(MAX_SERVED_PATH_BYTES);
        let served = served_outputs(
            "20261024-0412-ab12",
            &stage(StageStatus::Passed, &["a.md", &long, &at_limit, "b.md"]),
        );
        assert_eq!(
            served,
            vec!["a.md".to_string(), at_limit, "b.md".to_string()]
        );
    }

    #[test]
    fn the_line_for_a_dropped_path_names_the_run_and_the_stage_and_holds_no_path() {
        let line = dropped_outputs_line("20261024-0412-ab12", "write");
        assert!(line.contains("20261024-0412-ab12"), "{line}");
        assert!(line.contains("write"), "{line}");
        assert!(!line.contains("secret"), "{line}");
    }
}
