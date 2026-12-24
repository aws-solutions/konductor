// SPDX-License-Identifier: Apache-2.0
//! The listener and the order in which a request is checked. The contract fixes the order, so two servers answer one
//! bad call with one status: `Host`, the path, the method, `Origin`, the token, the content type, the size of the
//! body, the body's shape, and then what the operation finds out about the file or the run.

use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use workflow_core::json::{self, Json};

use super::api::{self, ApiError, Reply};
use super::guards::{bearer, json_content_type, local_host, origin_allowed};
use super::http::{
    drain_rest, read_body, read_head, respond, Head, ReadError, Response, MAX_BODY_BYTES,
};
use super::{library, local, new_file, stage_output, Shared};

/// The most connections open at once. When all are taken, a new one closes another to take its place, in this order:
/// the oldest connection that has not yet passed the token check and is older than [`YOUNG_GRACE`]; the oldest that is
/// being sent a page; the oldest that has not passed the token check, of any age; the oldest that is sending the body
/// of a request that has. A connection that has its whole request is never closed to make room for another: it is
/// doing a piece of work whose answer the client waits for. If every slot is in that state, the new connection is
/// refused. So a local process with no token cannot hold the slots with idle sockets or stalled bodies, and a client
/// with a token is not cut off while it sends a large save slowly.
pub const MAX_CONNECTIONS: usize = 32;
/// How long a connection may stay silent before its first byte.
pub const FIRST_BYTE_TIMEOUT: Duration = Duration::from_secs(2);
/// How long the request line and the headers may take to arrive, counted from the accept.
pub const HEAD_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the whole request, body included, may take to arrive, counted from the accept.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// How long the answer may take to be written, counted from the end of the request.
pub const WRITE_TIMEOUT: Duration = Duration::from_secs(15);
/// A connection younger than this that has not passed the token check is left alone while an older one can be closed
/// instead, so that the request which has just arrived is not the one that makes room.
pub const YOUNG_GRACE: Duration = Duration::from_secs(1);

/// Where a connection is in the life of its request. It only moves forward, each move is one `compare_exchange`, and
/// the listener closes a connection with one `compare_exchange` to `EVICTED`, so of the two exactly one wins and a
/// connection that lost does nothing more.
///
/// From the accept until the request has passed the token check. That includes the body that `POST /api/session`
/// reads before there is any token to check.
const PRE: u8 = 0;
/// The body of a request that has passed the token check is arriving.
const BODY: u8 = 1;
/// The page is being written: a `GET` with no effect, so closing it costs the client a new request and nothing else.
const PAGE: u8 = 2;
/// The operation is running or its answer is being written. Closing it could lose the answer of a save that was
/// applied.
const BUSY: u8 = 3;
/// The listener has closed the connection to make room. Its thread stops and does no work.
const EVICTED: u8 = 4;

/// Moves a connection from `from` to `to`, and says whether it did. `false` means the listener closed the connection
/// first, and the caller returns without doing the work that `to` stands for.
fn advance(phase: &AtomicU8, from: u8, to: u8) -> bool {
    phase
        .compare_exchange(from, to, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
}

/// An open connection, as the listener keeps it.
struct Slot {
    id: u64,
    since: Instant,
    phase: Arc<AtomicU8>,
    /// A second handle on the socket, so that the listener can close it from outside the connection's thread.
    stream: TcpStream,
}

type Slots = Arc<Mutex<Vec<Slot>>>;

/// Takes a connection out of the list when its thread ends, however it ends.
struct Release {
    slots: Slots,
    id: u64,
}

impl Drop for Release {
    fn drop(&mut self) {
        let mut held = self.slots.lock().unwrap_or_else(PoisonError::into_inner);
        held.retain(|slot| slot.id != self.id);
    }
}

/// Accepts connections until the server stops.
pub(super) fn accept_loop(shared: Arc<Shared>, listener: TcpListener) {
    let slots: Slots = Arc::new(Mutex::new(Vec::new()));
    let mut next_id: u64 = 0;
    while !shared.stopping.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _)) => {
                if prepare_stream(&stream).is_err() {
                    continue;
                }
                let Ok(handle_for_listener) = stream.try_clone() else {
                    continue;
                };
                let accepted = Instant::now();
                let phase = Arc::new(AtomicU8::new(PRE));
                let id = next_id;
                next_id += 1;
                {
                    let mut held = slots.lock().unwrap_or_else(PoisonError::into_inner);
                    if held.len() >= MAX_CONNECTIONS && !make_room(&mut held) {
                        // Every connection is doing work for its client: this one waits outside.
                        continue;
                    }
                    held.push(Slot {
                        id,
                        since: accepted,
                        phase: Arc::clone(&phase),
                        stream: handle_for_listener,
                    });
                }
                let release = Release {
                    slots: Arc::clone(&slots),
                    id,
                };
                let shared = Arc::clone(&shared);
                // A thread that cannot start drops the closure, which drops the connection and its slot.
                let _ = std::thread::Builder::new()
                    .name("canvas-connection".to_string())
                    .spawn(move || {
                        let _release = release;
                        handle(&shared, stream, accepted, &phase);
                    });
            }
            // Nothing to accept yet, or a failed accept: look again shortly.
            Err(_) => std::thread::sleep(Duration::from_millis(10)),
        }
    }
}

/// The connection to close to make room, as an index into `candidates`, which hold the phase and the accept time of
/// each. The order is the oldest that has not passed the token check and is older than [`YOUNG_GRACE`], then the
/// oldest that is being sent a page, then the oldest that has not passed the token check, then the oldest that is
/// sending a body. `None` when every connection is at work.
fn victim(candidates: &[(u8, Instant)], now: Instant) -> Option<usize> {
    let rank = |phase: u8, since: Instant| match phase {
        PRE if now.saturating_duration_since(since) > YOUNG_GRACE => Some(0),
        PAGE => Some(1),
        PRE => Some(2),
        BODY => Some(3),
        _ => None,
    };
    candidates
        .iter()
        .enumerate()
        .filter_map(|(at, (phase, since))| rank(*phase, *since).map(|rank| (rank, *since, at)))
        .min()
        .map(|(_, _, at)| at)
}

/// Closes one connection to make room, and says whether there is room now. A connection that moved on between the
/// look and the close is not closed: the listener looks again. The closed connection's thread sees the end of its
/// stream, or a failed write, or loses its next move, and stops.
fn make_room(held: &mut Vec<Slot>) -> bool {
    loop {
        let now = Instant::now();
        let candidates: Vec<(u8, Instant)> = held
            .iter()
            .map(|slot| (slot.phase.load(Ordering::SeqCst), slot.since))
            .collect();
        let Some(at) = victim(&candidates, now) else {
            return false;
        };
        if advance(&held[at].phase, candidates[at].0, EVICTED) {
            let _ = held.remove(at).stream.shutdown(Shutdown::Both);
            return true;
        }
    }
}

/// What an accepted connection needs before a thread reads it. macOS and the BSDs hand the accepted socket the
/// non-blocking flag of the listener, and a read that returns at once would end every request; Linux does not, so
/// clearing it is a no-op there. The writes set their own timeout from the deadline of the answer.
fn prepare_stream(stream: &TcpStream) -> std::io::Result<()> {
    stream.set_nonblocking(false)
}

/// The `operationId` of each operation of the contract that this server serves. The session lists them as its
/// capabilities, so an operation that is not served is not here. A test calls each of them on its path.
pub(super) const OPERATIONS: &[&str] = &[
    "createSession",
    "getWorkflow",
    "saveWorkflow",
    "checkWorkflow",
    "createWorkflow",
    "startRun",
    "getRun",
    "getRunWorkflow",
    "getRunEvents",
    "getStageOutput",
    "stopRun",
    "resumeRun",
    "sendStageInput",
    "answerStage",
    "listAgents",
    "listRuns",
    "listLibrary",
    "getLibraryWorkflow",
    "copyLibraryWorkflow",
    "listWorkflows",
    "openWorkflow",
];

/// The features of an operation that the session lists among its capabilities, after the operations. `startLibraryRun`:
/// `startRun` takes the `library/<name>` of a ready Library entry. `stageOutputIteration`: `getStageOutput` takes
/// `iteration`.
pub(super) const FEATURES: &[&str] = &["startLibraryRun", "stageOutputIteration"];

/// What the router decided a path is.
enum Route {
    Session,
    Workflow,
    Open,
    Workflows,
    Validate,
    Agents,
    Run,
    Runs,
    RunStatus(String),
    RunEvents(String),
    RunWorkflow(String),
    RunStop(String),
    /// The raw run id and stage name segments of `runs/<id>/stages/<stage>/output`, not decoded.
    StageOutput(String, String),
    RunResume(String),
    /// The run id and the stage name, as raw path segments.
    StageInput(String, String),
    /// The run id and the stage name of `runs/<id>/stages/<stage>/answer`, as raw path segments.
    StageAnswer(String, String),
    Library,
    /// The raw path segment of `library/<name>`, which carries its `/` as `%2F`.
    LibraryEntry(String),
    LibraryCopy(String),
    Page,
}

/// A path segment: not empty, and no `/` in it. An unencoded `/` makes another path.
fn segment(text: &str) -> Option<&str> {
    (!text.is_empty() && !text.contains('/')).then_some(text)
}

fn route_of(path: &str) -> Option<Route> {
    match path {
        "/api/session" => Some(Route::Session),
        "/api/workflow" => Some(Route::Workflow),
        "/api/workflow/open" => Some(Route::Open),
        "/api/workflows" => Some(Route::Workflows),
        "/api/validate" => Some(Route::Validate),
        "/api/agents" => Some(Route::Agents),
        "/api/run" => Some(Route::Run),
        "/api/runs" => Some(Route::Runs),
        "/api/library" => Some(Route::Library),
        p if p == "/api" || p.starts_with("/api/") => {
            if let Some(id) = p.strip_prefix("/api/runs/").and_then(segment) {
                return Some(Route::RunStatus(id.to_string()));
            }
            if let Some(rest) = p.strip_prefix("/api/runs/") {
                if let Some(id) = rest.strip_suffix("/workflow").and_then(segment) {
                    return Some(Route::RunWorkflow(id.to_string()));
                }
                if let Some(id) = rest.strip_suffix("/stop").and_then(segment) {
                    return Some(Route::RunStop(id.to_string()));
                }
                if let Some(id) = rest.strip_suffix("/resume").and_then(segment) {
                    return Some(Route::RunResume(id.to_string()));
                }
                if let Some((id, stage)) = rest
                    .strip_suffix("/output")
                    .and_then(|rest| rest.split_once("/stages/"))
                {
                    return segment(id)
                        .zip(segment(stage))
                        .map(|(id, stage)| Route::StageOutput(id.to_string(), stage.to_string()));
                }
                if let Some((id, stage)) = rest
                    .strip_suffix("/input")
                    .and_then(|rest| rest.split_once("/stages/"))
                {
                    return segment(id)
                        .zip(segment(stage))
                        .map(|(id, stage)| Route::StageInput(id.to_string(), stage.to_string()));
                }
                if let Some((id, stage)) = rest
                    .strip_suffix("/answer")
                    .and_then(|rest| rest.split_once("/stages/"))
                {
                    return segment(id)
                        .zip(segment(stage))
                        .map(|(id, stage)| Route::StageAnswer(id.to_string(), stage.to_string()));
                }
                return rest
                    .strip_suffix("/events")
                    .and_then(segment)
                    .map(|id| Route::RunEvents(id.to_string()));
            }
            let rest = p.strip_prefix("/api/library/")?;
            match rest.split_once('/') {
                None => segment(rest).map(|name| Route::LibraryEntry(name.to_string())),
                // `/api/library/library/<x>` is the id `library/<x>` with its `/` unencoded, which is another path,
                // so a first segment of `library` is not the name of an entry to copy.
                Some((name, "copy")) if name != "library" => {
                    segment(name).map(|name| Route::LibraryCopy(name.to_string()))
                }
                Some(_) => None,
            }
        }
        _ => Some(Route::Page),
    }
}

/// The most bytes of a request body that the route reads. An answer holds at most 8 texts of 2048 characters, which
/// JSON may write as 12 bytes each, so 256 KiB is above any answer that the gate takes, and a larger body is refused
/// before it is read.
const MAX_ANSWER_BODY_BYTES: usize = 256 * 1024;

fn body_limit(route: &Route) -> usize {
    match route {
        Route::StageAnswer(..) => MAX_ANSWER_BODY_BYTES,
        _ => MAX_BODY_BYTES,
    }
}

fn allowed_methods(route: &Route) -> &'static [&'static str] {
    match route {
        Route::Workflow => &["GET", "PUT"],
        Route::Workflows => &["GET", "POST"],
        Route::Session
        | Route::Open
        | Route::Validate
        | Route::Run
        | Route::RunStop(_)
        | Route::RunResume(_)
        | Route::StageInput(..)
        | Route::StageAnswer(..)
        | Route::LibraryCopy(_) => &["POST"],
        Route::Agents
        | Route::Runs
        | Route::RunStatus(_)
        | Route::RunEvents(_)
        | Route::RunWorkflow(_)
        | Route::StageOutput(_, _)
        | Route::Library
        | Route::LibraryEntry(_)
        | Route::Page => &["GET"],
    }
}

fn json_response(status: u16, body: &Json, allow: Option<&str>) -> Response {
    let mut headers = vec![
        ("Cache-Control", "no-store".to_string()),
        ("X-Konductor-Api", "1".to_string()),
    ];
    if let Some(allow) = allow {
        headers.push(("Allow", allow.to_string()));
    }
    Response {
        status,
        content_type: "application/json",
        headers,
        body: body.compact().into_bytes(),
    }
}

fn error_response(error: &ApiError) -> Response {
    let allow = error.allow.map(str::to_string);
    json_response(error.status, &error.body(), allow.as_deref())
}

fn handle(shared: &Shared, mut stream: TcpStream, accepted: Instant, phase: &AtomicU8) {
    // The deadlines run from the accept, so a connection that dribbles bytes cannot stretch them.
    let head_deadline = accepted + HEAD_TIMEOUT;
    let request_deadline = accepted + REQUEST_TIMEOUT;
    let (response, drain, send_body) =
        match read_head(&mut stream, head_deadline, FIRST_BYTE_TIMEOUT) {
            Ok(head) => match answer(shared, &mut stream, &head, request_deadline, phase) {
                Some((response, drain)) => (response, drain, head.method != "HEAD"),
                None => return,
            },
            Err(ReadError::Bad) => (error_response(&ApiError::new("bad_request")), true, true),
            Err(ReadError::Gone) => return,
        };
    // An answer that was refused before the operation ran is small, and it is written at once.
    if !advance(phase, PRE, BUSY)
        && !advance(phase, BODY, BUSY)
        && phase.load(Ordering::SeqCst) == EVICTED
    {
        return;
    }
    let sent = respond(
        &mut stream,
        &response,
        send_body,
        Instant::now() + WRITE_TIMEOUT,
    );
    if sent && drain {
        // What the client still sends is dropped, and a connection that only does that can be closed for another.
        if advance(phase, BUSY, PRE) {
            drain_rest(&mut stream);
        }
    }
}

/// The answer to one request, and whether the rest of the connection should be read and dropped. `None` when the
/// client went away.
fn answer(
    shared: &Shared,
    stream: &mut TcpStream,
    head: &Head,
    deadline: Instant,
    phase: &AtomicU8,
) -> Option<(Response, bool)> {
    let done = |result: Result<Response, ApiError>, drain: bool| {
        Some((result.unwrap_or_else(|e| error_response(&e)), drain))
    };
    // 1. Host. Nothing else about the request is looked at before it passes.
    let Some(host) = local_host(head, shared.port) else {
        return done(Err(ApiError::new("forbidden_host")), true);
    };
    // 2. Path, then method.
    let (path, query) = head
        .target
        .split_once('?')
        .unwrap_or((head.target.as_str(), ""));
    let Some(route) = route_of(path) else {
        return done(Err(ApiError::new("not_found")), true);
    };
    let methods = allowed_methods(&route);
    // A path that is not the contract's is unknown, whatever the method: only a `GET` can ask for the page.
    if matches!(route, Route::Page) && head.method != "GET" {
        return done(Err(ApiError::new("not_found")), true);
    }
    if !methods.contains(&head.method.as_str()) {
        let mut error = ApiError::new("method_not_allowed");
        error.allow = Some(match methods {
            ["GET", "PUT"] => "GET, PUT",
            ["GET", "POST"] => "GET, POST",
            ["POST"] => "POST",
            _ => "GET",
        });
        return done(Err(error), true);
    }
    // 3. Origin, and Sec-Fetch-Site.
    if !origin_allowed(head, &host) {
        return done(Err(ApiError::new("forbidden_origin")), true);
    }
    if let Route::Page = route {
        if !advance(phase, PRE, PAGE) {
            return None;
        }
        return Some((page(shared, path), false));
    }
    // 4. The token, for every call but the one that makes it.
    if !matches!(route, Route::Session) {
        let accepted = shared
            .gate
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .accepts(bearer(head));
        if !accepted {
            return done(Err(ApiError::new("unauthorized")), true);
        }
        // The token is good, so the body that follows is a client's and not a stranger's.
        if !advance(phase, PRE, BODY) {
            return None;
        }
    }
    // 5. The body: type, size, then shape.
    let body = if head.method == "GET" {
        Json::Null
    } else {
        if !json_content_type(head) {
            return done(Err(ApiError::new("bad_request")), true);
        }
        let length = match head.content_length() {
            Ok(length) => length,
            Err(_) => return done(Err(ApiError::new("bad_request")), true),
        };
        if length > body_limit(&route) {
            return done(Err(ApiError::new("too_large")), true);
        }
        let bytes = match read_body(stream, head, length, deadline) {
            Ok(bytes) => bytes,
            Err(ReadError::Gone) => return None,
            Err(ReadError::Bad) => return done(Err(ApiError::new("bad_request")), true),
        };
        let parsed = std::str::from_utf8(&bytes)
            .ok()
            .and_then(|text| json::parse(text).ok());
        match parsed {
            Some(value) => value,
            None => return done(Err(ApiError::new("bad_request")), false),
        }
    };
    // The whole request is here, so a save or a start that follows is not cut off to make room. If the listener closed
    // the connection first, nothing is done: no file is written and no run is started.
    let before = if matches!(route, Route::Session) {
        PRE
    } else {
        BODY
    };
    if !advance(phase, before, BUSY) {
        return None;
    }
    let result = match &route {
        Route::Session => api::create_session(shared, &body),
        Route::Workflow if head.method == "GET" => api::get_workflow(shared, &names_in(query)),
        Route::Workflow => api::save_workflow(shared, &body),
        Route::Workflows if head.method == "GET" => local::list_workflows(shared),
        Route::Workflows => new_file::create_workflow(shared, &body),
        Route::Open => local::open_workflow(shared, &body),
        Route::Validate => api::check_workflow(shared, &body),
        Route::Agents => api::list_agents(),
        Route::Run => api::start_run(shared, &body),
        Route::Runs => api::list_runs(shared, &values_in(query, "limit")),
        Route::RunStatus(id) => api::get_run(shared, id),
        Route::RunWorkflow(id) => api::get_run_workflow(shared, id),
        Route::RunEvents(id) => super::events::get_run_events(shared, stream, id, query),
        Route::RunStop(id) => api::stop_run(shared, id, &body),
        Route::StageOutput(id, stage) => stage_output::get_stage_output(shared, id, stage, query),
        Route::RunResume(id) => api::resume_run(shared, id, &body),
        Route::StageInput(id, stage) => api::send_stage_input(shared, id, stage, &body),
        Route::StageAnswer(id, stage) => api::answer_stage(shared, id, stage, &body),
        Route::Library => library::list_library(shared),
        Route::LibraryEntry(name) => library::get_library_workflow(shared, name),
        Route::LibraryCopy(name) => library::copy_library_workflow(shared, name, &body),
        Route::Page => unreachable!("a page is answered above"),
    };
    done(
        result.map(|Reply { status, body }| json_response(status, &body, None)),
        false,
    )
}

fn page(shared: &Shared, path: &str) -> Response {
    match shared.pages.read(path) {
        Some(page) => Response {
            status: 200,
            content_type: page.content_type,
            headers: vec![
                ("Cache-Control", "no-store".to_string()),
                ("X-Konductor-Api", "1".to_string()),
                ("Content-Security-Policy", shared.pages.policy().to_string()),
                ("X-Content-Type-Options", "nosniff".to_string()),
                ("Referrer-Policy", "no-referrer".to_string()),
            ],
            body: page.bytes,
        },
        None => error_response(&ApiError::new("not_found")),
    }
}

/// The values of the parameter `wanted` in a query string, decoded. Another parameter is ignored.
pub(super) fn values_in(query: &str, wanted: &str) -> Vec<String> {
    query
        .split('&')
        .filter_map(|pair| {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            (decode(key) == wanted).then(|| decode(value))
        })
        .collect()
}

/// The values of the `name` parameter in a query string, decoded.
pub(super) fn names_in(query: &str) -> Vec<String> {
    values_in(query, "name")
}

fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len()
                && bytes[i + 1].is_ascii_hexdigit()
                && bytes[i + 2].is_ascii_hexdigit() =>
            {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("00");
                out.push(u8::from_str_radix(hex, 16).unwrap_or(0));
                i += 2;
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_scratch::Scratch;

    #[test]
    fn the_name_parameter_is_decoded_and_counted() {
        assert_eq!(names_in(""), Vec::<String>::new());
        assert_eq!(names_in("name=hello"), ["hello"]);
        assert_eq!(names_in("other=1&name=a%2Db"), ["a-b"]);
        assert_eq!(names_in("name=a&name=b"), ["a", "b"]);
        assert_eq!(names_in("name"), [""]);
        assert_eq!(names_in("nam%65=x"), ["x"]);
    }

    /// An instant `ms` after a fixed origin: instants only compare, so an offset gives each connection its age.
    fn at(ms: u64) -> Instant {
        static ORIGIN: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
        *ORIGIN.get_or_init(Instant::now) + Duration::from_millis(ms)
    }

    /// Ten seconds on: every connection below was accepted at least a second before this, unless a test says not.
    fn later() -> Instant {
        at(10_000)
    }

    #[test]
    fn the_order_between_phases_is_old_pre_page_young_pre_body() {
        let now = later();
        // An old PRE goes first, whatever the others are.
        let held = [
            (BODY, at(0)),
            (PAGE, at(0)),
            (PRE, at(9_500)),
            (PRE, at(100)),
            (BUSY, at(0)),
        ];
        assert_eq!(victim(&held, now), Some(3));
        // With no old PRE, the page. With no page, the young PRE. With no young PRE, the body.
        let held = [
            (BODY, at(0)),
            (PAGE, at(5)),
            (PRE, at(9_500)),
            (BUSY, at(0)),
        ];
        assert_eq!(victim(&held, now), Some(1));
        let held = [(BODY, at(0)), (PRE, at(9_500)), (BUSY, at(0))];
        assert_eq!(victim(&held, now), Some(1));
        let held = [(BUSY, at(0)), (BODY, at(7)), (BODY, at(3))];
        assert_eq!(victim(&held, now), Some(2));
    }

    #[test]
    fn inside_one_phase_the_oldest_goes_first() {
        let now = later();
        assert_eq!(
            victim(&[(PRE, at(300)), (PRE, at(100)), (PRE, at(200))], now),
            Some(1)
        );
        assert_eq!(
            victim(&[(PAGE, at(300)), (PAGE, at(100)), (PAGE, at(200))], now),
            Some(1)
        );
        assert_eq!(
            victim(&[(BODY, at(300)), (BODY, at(100)), (BODY, at(200))], now),
            Some(1)
        );
        // Young connections too: the grace only moves an old one in front of a page.
        let young = [(PRE, at(9_900)), (PRE, at(9_700)), (PRE, at(9_800))];
        assert_eq!(victim(&young, now), Some(1));
    }

    /// A connection that has just arrived is not closed while an older one that has passed no token check can be: the
    /// request that is being read now is an honest client more often than a stalled socket is.
    #[test]
    fn a_connection_younger_than_the_grace_is_closed_only_after_the_older_ones() {
        let now = later();
        let old = YOUNG_GRACE + Duration::from_millis(1);
        let held = [
            (PRE, now - Duration::from_millis(10)),
            (PRE, now - old),
            (PAGE, at(0)),
        ];
        // The old PRE, then the page, then the young one.
        assert_eq!(victim(&held, now), Some(1));
        assert_eq!(victim(&held[..1], now), Some(0));
        assert_eq!(victim(&[held[0], held[2]], now), Some(1));
    }

    #[test]
    fn a_connection_at_work_is_never_closed_and_the_new_one_is_refused_instead() {
        assert_eq!(victim(&[(BUSY, at(0)), (BUSY, at(1))], later()), None);
        assert_eq!(victim(&[(BUSY, at(0)), (EVICTED, at(1))], later()), None);
        assert_eq!(victim(&[], later()), None);
    }

    /// Of a close by the listener and a move forward by the connection, exactly one wins, and the connection that
    /// loses does not go on to its work.
    #[test]
    fn a_move_to_busy_that_loses_to_a_close_does_no_work() {
        let phase = AtomicU8::new(BODY);
        assert!(advance(&phase, BODY, EVICTED));
        assert!(!advance(&phase, BODY, BUSY), "the save is not applied");
        assert_eq!(phase.load(Ordering::SeqCst), EVICTED);
        // And the other way round: a connection that is already at work cannot be closed.
        let phase = AtomicU8::new(BODY);
        assert!(advance(&phase, BODY, BUSY));
        assert!(!advance(&phase, BODY, EVICTED));
        assert_eq!(phase.load(Ordering::SeqCst), BUSY);
    }

    fn slot(id: u64, phase: u8, since: Instant) -> (Slot, TcpStream) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        let slot = Slot {
            id,
            since,
            phase: Arc::new(AtomicU8::new(phase)),
            stream: server,
        };
        (slot, client)
    }

    #[test]
    fn making_room_closes_the_victim_and_leaves_the_connections_at_work() {
        let (busy, _busy_client) = slot(1, BUSY, at(0));
        let (stalled, stalled_client) = slot(2, PRE, at(1));
        let mut held = vec![busy, stalled];
        assert!(make_room(&mut held));
        assert_eq!(held.len(), 1);
        assert_eq!(held[0].id, 1);
        // The client of the closed connection reads the end of the stream.
        let mut stalled_client = stalled_client;
        stalled_client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut byte = [0u8; 1];
        assert!(matches!(
            std::io::Read::read(&mut stalled_client, &mut byte),
            Ok(0)
        ));
        // With only connections at work left, there is no room to make.
        assert!(!make_room(&mut held));
        assert_eq!(held.len(), 1);
    }

    use super::super::guards::new_secret;
    use super::super::{
        CanvasConfig, CanvasServer, OpenRoot, RunEntry, StartRefusal, StartRequest, StartedRun,
    };
    use crate::clock::SystemClock;
    use crate::{FileSource, Scope};
    use std::sync::atomic::AtomicUsize;

    /// An entry that counts the starts it is asked for and starts none.
    struct Counting(AtomicUsize);

    impl RunEntry for Counting {
        fn start(&self, _: &StartRequest) -> Result<StartedRun, StartRefusal> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Err(StartRefusal::Storage(
                "a test entry starts nothing".to_string(),
            ))
        }
    }

    const WORKFLOW: &str = "format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Say hello\nstages:\n  - name: write\n    agent: k-developer\n";

    /// The workflow file of a served project. It keeps the scratch folder of the project, which is removed when this is
    /// dropped.
    struct ServedFile {
        path: std::path::PathBuf,
        _dir: Scratch,
    }

    impl std::ops::Deref for ServedFile {
        type Target = std::path::PathBuf;
        fn deref(&self) -> &std::path::PathBuf {
            &self.path
        }
    }

    impl AsRef<std::path::Path> for ServedFile {
        fn as_ref(&self) -> &std::path::Path {
            &self.path
        }
    }

    /// A server on a scratch project, its entry, a session token, and the path of the workflow file.
    fn served(label: &str) -> (CanvasServer, Arc<Counting>, String, ServedFile) {
        let dir = Scratch::new(&format!("canvas-server-{label}"));
        std::fs::create_dir_all(dir.join("project/.konductor/workflows")).unwrap();
        std::fs::create_dir_all(dir.join("page")).unwrap();
        std::fs::write(dir.join("page/index.html"), "<html></html>").unwrap();
        std::fs::write(dir.join("project/.konductor/workflows/hello.yml"), WORKFLOW).unwrap();
        let entry = Arc::new(Counting(AtomicUsize::new(0)));
        let server = CanvasServer::start(CanvasConfig {
            root: Some(OpenRoot {
                name: "hello".to_string(),
                source: FileSource::under(&dir.join("project")),
                scope: Scope::Project,
            }),
            new_files: Ok(FileSource::under(&dir.join("project"))),
            // A test's own table, leaked so that it lives as long as a session may hold it.
            library: Box::leak(Box::new(
                crate::shipped::Library::from_rows(vec![crate::shipped::Row {
                    stem: "review".to_string(),
                    title: "Review".to_string(),
                    summary: "A review.".to_string(),
                    waits: None,
                    text: Some(WORKFLOW.replace("name: hello\n", "")),
                }])
                .unwrap(),
            )),
            project_root: dir.join("project"),
            home: None,
            harness: "fake".to_string(),
            konductor_version: "0.0.0-test".to_string(),
            page_dir: dir.join("page"),
            port: None,
            launch_code: "code".to_string(),
            entry: entry.clone(),
            clock: Arc::new(SystemClock),
            wait_tick: crate::canvas::WAIT_TICK,
            owner_check: crate::canvas::OWNER_CHECK,
            max_waits_per_run: crate::canvas::MAX_WAITS_PER_RUN,
            max_waits_in_all: crate::canvas::MAX_WAITS_IN_ALL,
        })
        .unwrap();
        let now = server.shared.config.clock.now_ms();
        let token = server
            .shared
            .gate
            .lock()
            .unwrap()
            .exchange("code", now, new_secret)
            .unwrap()
            .unwrap();
        let file = ServedFile {
            path: dir.join("project/.konductor/workflows/hello.yml"),
            _dir: dir,
        };
        (server, entry, token, file)
    }

    fn pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        (client, server)
    }

    /// The head of a `method path` call with a JSON body of `length` bytes.
    fn head_of(
        shared: &super::super::Shared,
        method: &str,
        path: &str,
        token: &str,
        length: usize,
    ) -> Head {
        let port = shared.port;
        let headers = [
            ("host", format!("127.0.0.1:{port}")),
            ("origin", format!("http://127.0.0.1:{port}")),
            ("content-type", "application/json".to_string()),
            ("authorization", format!("Bearer {token}")),
            ("content-length", length.to_string()),
        ];
        Head {
            method: method.to_string(),
            target: path.to_string(),
            headers: headers
                .into_iter()
                .map(|(n, v)| (n.to_string(), v))
                .collect(),
            surplus: Vec::new(),
        }
    }

    /// Runs `answer` for a request whose body arrives in two halves, and closes the connection (the listener's
    /// exchange to `EVICTED`) between them, after the token check has passed. Gives what `answer` returned.
    fn answer_while_evicted(
        shared: &super::super::Shared,
        method: &str,
        path: &str,
        token: &str,
        body: &str,
    ) -> Option<(Response, bool)> {
        let (mut client, mut server_side) = pair();
        let head = head_of(shared, method, path, token, body.len());
        let phase = AtomicU8::new(PRE);
        std::thread::scope(|scope| {
            let answered = scope.spawn(|| {
                answer(
                    shared,
                    &mut server_side,
                    &head,
                    Instant::now() + Duration::from_secs(10),
                    &phase,
                )
            });
            let (first, rest) = body.split_at(body.len() / 2);
            std::io::Write::write_all(&mut client, first.as_bytes()).unwrap();
            // The token has passed and the body is arriving: the connection is in `BODY`.
            let until = Instant::now() + Duration::from_secs(5);
            while phase.load(Ordering::SeqCst) != BODY {
                assert!(Instant::now() < until, "the request never reached its body");
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!(advance(&phase, BODY, EVICTED), "the listener closes it");
            std::io::Write::write_all(&mut client, rest.as_bytes()).unwrap();
            answered.join().unwrap()
        })
    }

    /// A connection that lost the exchange does no work: its save is not applied, and nothing is answered.
    #[test]
    fn a_save_by_a_connection_that_lost_the_exchange_is_not_applied() {
        let (server, _entry, token, file) = served("save");
        let hash = workflow_core::trust::sha256_hex(WORKFLOW.as_bytes());
        let changed = WORKFLOW.replace("Say hello", "Changed");
        let body = format!("{{\"text\":{:?},\"base_hash\":\"{hash}\"}}", changed);
        let answer = answer_while_evicted(&server.shared, "PUT", "/api/workflow", &token, &body);
        assert!(answer.is_none(), "no answer is made");
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            WORKFLOW,
            "the file is as it was"
        );
        drop(server);
        let _ = std::fs::remove_dir_all(file.ancestors().nth(4).unwrap());
    }

    /// The same for a create: no file is made and the root stays.
    #[test]
    fn a_create_by_a_connection_that_lost_the_exchange_creates_no_file() {
        let (server, _entry, token, file) = served("create");
        let text = WORKFLOW.replace("name: hello", "name: fresh");
        let body = format!("{{\"name\":\"fresh\",\"text\":{text:?}}}");
        let answer = answer_while_evicted(&server.shared, "POST", "/api/workflows", &token, &body);
        assert!(answer.is_none(), "no answer is made");
        assert!(!file.with_file_name("fresh.yml").exists());
        assert_eq!(server.shared.root().name(), Some("hello"));
        drop(server);
        let _ = std::fs::remove_dir_all(file.ancestors().nth(4).unwrap());
    }

    /// The same for a copy: no file is made and the root stays.
    #[test]
    fn a_copy_by_a_connection_that_lost_the_exchange_creates_no_file() {
        let (server, _entry, token, file) = served("copy");
        let body = "{\"as\":\"mine\"}";
        let answer = answer_while_evicted(
            &server.shared,
            "POST",
            "/api/library/library%2Freview/copy",
            &token,
            body,
        );
        assert!(answer.is_none(), "no answer is made");
        assert!(!file.with_file_name("mine.yml").exists());
        assert_eq!(server.shared.root().name(), Some("hello"));
        drop(server);
        let _ = std::fs::remove_dir_all(file.ancestors().nth(4).unwrap());
    }

    /// The same for a start: the entry is not asked, so no run is started.
    #[test]
    fn a_start_by_a_connection_that_lost_the_exchange_starts_no_run() {
        let (server, entry, token, file) = served("start");
        let body = "{\"params\":{\"goal\":\"x\"}}";
        let answer = answer_while_evicted(&server.shared, "POST", "/api/run", &token, body);
        assert!(answer.is_none());
        assert_eq!(
            entry.0.load(Ordering::SeqCst),
            0,
            "the entry was never asked"
        );
        drop(server);
        let _ = std::fs::remove_dir_all(file.ancestors().nth(4).unwrap());
    }

    /// An answer that was made before the operation, such as a refusal for a wrong token, is not sent by a connection
    /// that was closed in the meantime: the client reads the end of the stream and no answer.
    #[test]
    fn a_connection_closed_before_its_answer_is_written_sends_nothing() {
        let (server, _entry, _token, file) = served("sends-nothing");
        let (mut client, server_side) = pair();
        let port = server.shared.port;
        let request = format!("GET /api/workflow HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer wrong\r\n\r\n");
        std::io::Write::write_all(&mut client, request.as_bytes()).unwrap();
        let phase = AtomicU8::new(EVICTED);
        let shared = Arc::clone(&server.shared);
        std::thread::scope(|scope| {
            scope.spawn(|| handle(&shared, server_side, Instant::now(), &phase));
        });
        client
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut bytes = Vec::new();
        let _ = std::io::Read::read_to_end(&mut client, &mut bytes);
        assert!(bytes.is_empty(), "{}", String::from_utf8_lossy(&bytes));
        drop(server);
        let _ = std::fs::remove_dir_all(file.ancestors().nth(4).unwrap());
    }

    /// A socket that is still non-blocking, as an accepted one is on macOS, fails a read at once. After
    /// `prepare_stream` the read waits for its timeout, which is how the mode is told apart on any system.
    #[test]
    fn an_accepted_stream_is_made_blocking() {
        use std::io::Read;
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut accepted, _) = listener.accept().unwrap();
        accepted.set_nonblocking(true).unwrap();
        let mut byte = [0u8; 1];
        let started = Instant::now();
        assert!(accepted.read(&mut byte).is_err());
        assert!(
            started.elapsed() < Duration::from_millis(50),
            "it did not wait"
        );

        prepare_stream(&accepted).unwrap();
        accepted
            .set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        let started = Instant::now();
        assert!(accepted.read(&mut byte).is_err());
        assert!(started.elapsed() >= Duration::from_millis(150), "it waited");
        drop(client);
    }

    #[test]
    fn a_path_is_a_route_only_when_the_contract_names_it() {
        assert!(matches!(route_of("/api/session"), Some(Route::Session)));
        assert!(matches!(
            route_of("/api/runs/20261024-0412-a7b3c"),
            Some(Route::RunStatus(_))
        ));
        assert!(matches!(route_of("/api/runs"), Some(Route::Runs)));
        assert!(matches!(route_of("/api/agents"), Some(Route::Agents)));
        assert!(route_of("/api/runs/").is_none());
        assert!(route_of("/api/runs/a/b").is_none());
        assert!(matches!(
            route_of("/api/runs/20261024-0412-a7b3c/workflow"),
            Some(Route::RunWorkflow(id)) if id == "20261024-0412-a7b3c"
        ));
        assert!(route_of("/api/runs//workflow").is_none());
        assert!(matches!(
            route_of("/api/runs/20261024-0412-a7b3c/stages/plan/input"),
            Some(Route::StageInput(id, stage)) if id == "20261024-0412-a7b3c" && stage == "plan"
        ));
        for path in [
            "/api/runs//stages/plan/input",
            "/api/runs/a/stages//input",
            "/api/runs/a/stages/p/q/input",
            "/api/runs/a/b/stages/plan/input",
            "/api/runs/a/stages/plan",
        ] {
            assert!(route_of(path).is_none(), "{path}");
        }
        assert!(route_of("/api/runs/a/b/workflow").is_none());
        assert!(matches!(route_of("/api/library"), Some(Route::Library)));
        assert!(matches!(
            route_of("/api/library/library%2Fx"),
            Some(Route::LibraryEntry(name)) if name == "library%2Fx"
        ));
        assert!(matches!(
            route_of("/api/library/library%2Fx/copy"),
            Some(Route::LibraryCopy(name)) if name == "library%2Fx"
        ));
        // An unencoded slash is another path.
        for other in [
            "/api/library/",
            "/api/library/a/b",
            "/api/library/a/copy/b",
            "/api/library//copy",
            "/api/library/a/",
            "/api/library/library/copy",
        ] {
            assert!(route_of(other).is_none(), "{other}");
        }
        assert!(route_of("/api/other").is_none());
        assert!(route_of("/api").is_none());
        assert!(matches!(route_of("/"), Some(Route::Page)));
        assert!(matches!(route_of("/assets/app.js"), Some(Route::Page)));
    }
}
