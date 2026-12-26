// SPDX-License-Identifier: Apache-2.0
//! The three operations of the workflow library: the list, a read-only entry, and a copy into the project. The table is
//! the one the session was started with, so these functions read nothing from disk. A copy ends in the same write and
//! root move as a create.

use workflow_core::check_text;
use workflow_core::json::Json;
use workflow_core::rules::is_name;

use crate::file_source::FileSource;
use crate::lookup::{Found, Scope};
use crate::shipped::{Entry, Status};

use super::api::{document_with, invalid, only_fields, text_of, trust_of, ApiError, Reply};
use super::{new_file, Shared};

const PREFIX: &str = "library/";

fn not_found() -> ApiError {
    ApiError::new("not_found").message("There is no library workflow with this name.")
}

fn not_available() -> ApiError {
    ApiError::new("not_available").message("This library workflow is not available yet.")
}

/// The stem of a library name as a path segment carries it. The `/` of `library/<stem>` is sent as `%2F`, so the segment
/// is decoded here, strictly: a `%` that is not followed by two hex digits, bytes that are not UTF-8 after decoding and
/// anything that is not `library/<name>` are `bad_name`. A `+` is a plus, and a decoded `%252F` is the text `%2F`, which
/// is not a name, so a double encoding never reaches the table.
fn stem_of(segment: &str) -> Result<String, ApiError> {
    let bad = || ApiError::new("bad_name");
    let bytes = segment.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let pair = bytes.get(at + 1..at + 3).ok_or_else(bad)?;
            let hex = std::str::from_utf8(pair).map_err(|_| bad())?;
            if !pair.iter().all(u8::is_ascii_hexdigit) {
                return Err(bad());
            }
            decoded.push(u8::from_str_radix(hex, 16).map_err(|_| bad())?);
            at += 3;
        } else {
            decoded.push(bytes[at]);
            at += 1;
        }
    }
    let name = String::from_utf8(decoded).map_err(|_| bad())?;
    match name.strip_prefix(PREFIX) {
        Some(stem) if is_name(stem) => Ok(stem.to_string()),
        _ => Err(bad()),
    }
}

/// The row for `stem`, and its text when this build can open it. A row that is not in the table is `not_found`, and one
/// that is planned is `not_available`.
fn ready_entry<'a>(shared: &'a Shared, stem: &str) -> Result<(&'a Entry, &'a str), ApiError> {
    let entry = shared.config.library.get(stem).ok_or_else(not_found)?;
    match (&entry.status, &entry.text) {
        (Status::Ready, Some(text)) => Ok((entry, text)),
        _ => Err(not_available()),
    }
}

/// The stem of a `library/<name>` sent in a request body, where nothing is percent-encoded. `None` for a name without the
/// prefix, and `bad_name` for one with the prefix and a stem that is not a name.
pub(super) fn stem_of_body_name(name: &str) -> Result<Option<&str>, ApiError> {
    match name.strip_prefix(PREFIX) {
        None => Ok(None),
        Some(stem) if is_name(stem) => Ok(Some(stem)),
        Some(_) => Err(ApiError::new("bad_name")),
    }
}

/// The text of a ready row, for a run of it as it ships.
pub(super) fn ready_text<'a>(shared: &'a Shared, stem: &str) -> Result<&'a str, ApiError> {
    ready_entry(shared, stem).map(|(_, text)| text)
}

/// `listLibrary`: every row, in the order of their names, without text. `waits` is only on a planned row.
pub fn list_library(shared: &Shared) -> Result<Reply, ApiError> {
    let entries = shared
        .config
        .library
        .entries()
        .iter()
        .map(|entry| {
            let mut row = Json::object();
            row.insert("name", Json::Str(format!("{PREFIX}{}", entry.stem)));
            row.insert("title", Json::str(&entry.title));
            row.insert("summary", Json::str(&entry.summary));
            match entry.status {
                Status::Ready => row.insert("status", Json::str("ready")),
                Status::Planned => {
                    row.insert("status", Json::str("planned"));
                    row.insert(
                        "waits",
                        Json::str(entry.waits.as_deref().unwrap_or_default()),
                    );
                }
            }
            row
        })
        .collect();
    let mut body = Json::object();
    body.insert("entries", Json::Array(entries));
    Ok(Reply { status: 200, body })
}

/// `getLibraryWorkflow`: a ready row as a read-only document. Nothing is read or written.
pub fn get_library_workflow(shared: &Shared, segment: &str) -> Result<Reply, ApiError> {
    let stem = stem_of(segment)?;
    let (_, text) = ready_entry(shared, &stem)?;
    let checked = check_text(&stem, text, &FileSource::empty(), None);
    if !checked.is_valid() {
        return Err(ApiError::new("io_error"));
    }
    // The entry as `startRun` runs it: the text it ships with, under the stem, with no folder to read prompt files from.
    let found = Found {
        scope: Scope::Shipped,
        text: text.to_string(),
        source: FileSource::empty(),
    };
    let trust = trust_of(shared, &stem, &checked, &found);
    Ok(Reply {
        status: 200,
        body: document_with(
            &format!("{PREFIX}{stem}"),
            text.as_bytes(),
            text,
            &checked,
            true,
            trust,
        ),
    })
}

/// `copyLibraryWorkflow`: the body, then `as`, then the library name, then the table, then the shared write. `as` is
/// checked before the name of the entry, so a bad `as` is `bad_name` whatever entry it is sent to.
pub fn copy_library_workflow(
    shared: &Shared,
    segment: &str,
    body: &Json,
) -> Result<Reply, ApiError> {
    only_fields(body, &["as"])?;
    let target = text_of(body, "as")?.ok_or_else(|| ApiError::new("bad_request"))?;
    if !is_name(&target) {
        return Err(ApiError::new("bad_name"));
    }
    let stem = stem_of(segment)?;
    let (_, text) = ready_entry(shared, &stem)?;
    // The text has no `name` key, so the name it is checked under is the name of the file it becomes.
    let destination = shared
        .config
        .new_files
        .clone()
        .unwrap_or_else(|_| FileSource::empty());
    let checked = check_text(&target, text, &destination, None);
    if !checked.is_valid() {
        return Err(invalid(&checked));
    }
    new_file::adopt(shared, &target, text, &checked)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_library_name_is_decoded_strictly() {
        assert_eq!(stem_of("library%2Fk-review").unwrap(), "k-review");
        assert_eq!(stem_of("library%2fk-review").unwrap(), "k-review");
        assert_eq!(stem_of("library/k-review").unwrap(), "k-review");
        for bad in [
            "",
            "k-review",
            "library%2F",
            "library%2FK",
            "library%2F-a",
            "library%2Fa%2Fb",
            "library%2Fa%2",
            "library%2Fa%",
            "library%2Fa%zz",
            "library%2F%ff",
            "library%252Fa",
            "library+a",
            "library%2Fa+b",
            "library%2F..",
            "%2e%2e",
            "library%2Fa%00",
            "LIBRARY%2Fa",
        ] {
            assert_eq!(
                stem_of(bad).err().map(|e| e.code),
                Some("bad_name"),
                "{bad:?}"
            );
        }
        let long = format!("library%2F{}", "a".repeat(65));
        assert_eq!(stem_of(&long).err().map(|e| e.code), Some("bad_name"));
        let longest = format!("library%2F{}", "a".repeat(64));
        assert!(stem_of(&longest).is_ok());
    }
}
