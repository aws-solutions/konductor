// SPDX-License-Identifier: Apache-2.0
//! `getStageOutput`: a part of the output file that a stage's session left, read from an offset.
//!
//! The stage is found by its name in the run's own list of stages, and the file name is made from its place in that
//! list and the name the run keeps. No text of the request goes into a path, and nothing is read through a link.

use workflow_core::events::{MAX_RECORD_BYTES, MAX_SEQ};
use workflow_core::json::{self, Json};
use workflow_core::limits::MAX_LOOP_ITERATIONS;
use workflow_core::rules::is_name;
use workflow_core::run::StageStatus;
use workflow_core::time::is_run_id;

use super::api::{io_error, ok, read_run, settled, ApiError, Reply};
use super::events::whole;
use super::server::values_in;
use super::Shared;

/// The most bytes of the file that one call reads, and what it reads when `limit` is left out (256 KiB).
pub const MAX_OUTPUT_READ_BYTES: u64 = 262_144;
/// The largest `offset`: 2^53 - 1, the largest whole number that a JSON client reads exactly.
pub const MAX_OFFSET: u64 = MAX_SEQ;

/// `getStageOutput`: the query, the run, the stage and then the file, in that order. The file is that of the pass
/// `iteration` names, or of the newest pass without it. The answer has the size of the file, the whole records read,
/// the offset to read from next, and whether the stage has ended.
pub fn get_stage_output(
    shared: &Shared,
    run_id: &str,
    stage: &str,
    query: &str,
) -> Result<Reply, ApiError> {
    let offset = whole(&values_in(query, "offset"), "offset", MAX_OFFSET)?;
    let limits = values_in(query, "limit");
    let limit = if limits.is_empty() {
        MAX_OUTPUT_READ_BYTES
    } else {
        match whole(&limits, "limit", MAX_OUTPUT_READ_BYTES)? {
            0 => return Err(ApiError::new("bad_request").message("`limit` is not valid.")),
            limit => limit,
        }
    };
    let iterations = values_in(query, "iteration");
    let iteration = if iterations.is_empty() {
        None
    } else {
        match whole(&iterations, "iteration", u64::from(MAX_LOOP_ITERATIONS))? {
            0 => return Err(ApiError::new("bad_request").message("`iteration` is not valid.")),
            pass => Some(pass as u32),
        }
    };
    let missing_run = || ApiError::new("not_found").message("There is no run with this id.");
    if !is_run_id(run_id) {
        return Err(missing_run());
    }
    let Some(mut store) = shared.store().map_err(io_error)? else {
        return Err(missing_run());
    };
    let run = read_run(&store, run_id)
        .map_err(io_error)?
        .ok_or_else(missing_run)?;
    let run = settled(shared, &mut store, run)?.ok_or_else(missing_run)?;
    // A state edited by hand can hold a stage name that breaks the name rules, and such a name never becomes a file
    // name.
    let Some(index) = run
        .stages
        .iter()
        .position(|kept| kept.name == stage && is_name(&kept.name))
    else {
        return Err(
            ApiError::new("not_found").message("There is no stage with this name in the run.")
        );
    };
    let kept = &run.stages[index];
    let iteration = iteration.unwrap_or(kept.iteration);
    // An earlier pass has ended, whatever the stage does now.
    let finished = !run.status.is_live()
        || iteration < kept.iteration
        || !matches!(
            kept.status,
            StageStatus::Pending | StageStatus::Running | StageStatus::Waiting
        );
    // A file that will not grow gives its last line even with no newline, so a client that stops at `finished` has
    // read it all.
    let Some(read) = store
        .read_stage_output(
            run_id, index, &kept.name, iteration, offset, limit, finished,
        )
        .map_err(io_error)?
    else {
        return Err(ApiError::new("no_output"));
    };
    let records = read
        .lines
        .iter()
        .map(|line| record_of(line))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| io_error("a stage output line is not a record of a kind and a text"))?;
    let mut body = Json::object();
    body.insert("size", Json::Number(read.size));
    body.insert("next_offset", Json::Number(read.next_offset));
    body.insert("records", Json::Array(records));
    body.insert("finished", Json::Bool(finished));
    ok(body)
}

/// The `{kind, text}` of one line of a stage output file, with no other field, or `None` for a line that is not one.
fn record_of(line: &str) -> Option<Json> {
    let parsed = json::parse(line).ok()?;
    let mut record = Json::object();
    record.insert("kind", Json::str(parsed.get("kind")?.as_str()?));
    let text = parsed.get("text")?.as_str()?;
    // The contract caps `text` at one record's worth, so a longer one is not a record.
    if text.len() > MAX_RECORD_BYTES {
        return None;
    }
    record.insert("text", Json::str(text));
    Some(record)
}
