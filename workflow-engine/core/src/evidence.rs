// SPDX-License-Identifier: Apache-2.0
//! The evidence of a stage: each declared output must be new or changed since before the session (spec: "Stage
//! result, Then the evidence").
//!
//! The runner takes a [`Snapshot`] of the declared outputs before the session and calls [`judge`] after it. A file is
//! looked at through the [`ProjectFiles`] port, so this module does no IO. A link, a folder, a pipe and an unreadable
//! file count as not there.
//!
//! | Before | After | Verdict |
//! |---|---|---|
//! | any | not there | `OUTPUT_MISSING` |
//! | not there | a file | pass |
//! | a file | a file of another size | pass |
//! | a file | a file with another modification time | pass |
//! | a file | same size and time, other hash | pass |
//! | a file | same size and time, same hash or no hash | `OUTPUT_UNCHANGED` |
//!
//! A forged modification time passes, as the spec says. A file is hashed only up to a size, and only so much for the
//! outputs of one stage, so a big file is judged by its size and time.

use std::collections::BTreeMap;

use crate::limits::{OUTPUT_HASH_FILE_BYTES, OUTPUT_HASH_TOTAL_BYTES};
use crate::ports::{Probe, ProjectFiles};
use crate::result::Reason;

/// What the declared outputs looked like before the session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    entries: Vec<(String, Probe)>,
}

/// An output that failed, with the code the stage is blocked with and a line for a person. The line names the path
/// and what was wrong with it. It goes to the terminal and a log, and the blocked stage keeps it cleaned and cut.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub reason: Reason,
    pub detail: String,
}

/// How many bytes may still be hashed, and the largest file that may be.
struct Budget(u64);

impl Budget {
    fn new() -> Budget {
        Budget(OUTPUT_HASH_TOTAL_BYTES)
    }

    /// The `max_hash_bytes` to ask the next probe for.
    fn limit(&self) -> u64 {
        self.0.min(OUTPUT_HASH_FILE_BYTES)
    }

    /// Takes what a probe hashed out of the budget.
    fn spend(&mut self, probe: &Probe) {
        if let Probe::File {
            size,
            hash: Some(_),
            ..
        } = probe
        {
            self.0 = self.0.saturating_sub(*size);
        }
    }
}

/// Looks at each output before the session, in declared order, and hashes what the budget allows.
pub fn snapshot(files: &mut dyn ProjectFiles, paths: &[&str]) -> Snapshot {
    let mut budget = Budget::new();
    let entries = paths
        .iter()
        .map(|path| {
            let probe = files.probe(path, budget.limit());
            budget.spend(&probe);
            (path.to_string(), probe)
        })
        .collect();
    Snapshot { entries }
}

/// The SHA-256 of each output that is a file now, in declared order, with the same caps as [`snapshot`]. The runner keeps
/// them when a stage passes, so a resume can tell that an output changed since. A file over the caps has none.
pub fn hashes(files: &mut dyn ProjectFiles, paths: &[&str]) -> BTreeMap<String, String> {
    let mut budget = Budget::new();
    let mut found = BTreeMap::new();
    for path in paths {
        let probe = files.probe(path, budget.limit());
        budget.spend(&probe);
        if let Probe::File {
            hash: Some(hash), ..
        } = probe
        {
            found.insert(path.to_string(), hash);
        }
    }
    found
}

/// Looks at each output after the session, in declared order, and gives the first one that fails. The file is hashed
/// again only when its size and time are the same as before and it was hashed then, which is the case that is about to
/// block the stage. What was hashed before fit the budget of the snapshot, so a second look needs no budget of its own.
pub fn judge(before: &Snapshot, files: &mut dyn ProjectFiles) -> Result<(), Failure> {
    for (path, earlier) in &before.entries {
        let missing = |why: &str| Failure {
            reason: Reason::OutputMissing,
            detail: format!("{path}: {why}"),
        };
        let unchanged = || Failure {
            reason: Reason::OutputUnchanged,
            detail: format!("{path}: not changed by the stage"),
        };
        let (size, modified) = match files.probe(path, 0) {
            Probe::Absent => return Err(missing("not there")),
            Probe::Unusable(why) => return Err(missing(&why)),
            Probe::File {
                size, modified_ns, ..
            } => (size, modified_ns),
        };
        let Probe::File {
            size: old_size,
            modified_ns: old_modified,
            hash: old_hash,
        } = earlier
        else {
            continue;
        };
        let time_differs = matches!((modified, old_modified), (Some(a), Some(b)) if a != *b);
        if size != *old_size || time_differs {
            continue;
        }
        let Some(old_hash) = old_hash else {
            return Err(unchanged());
        };
        match files.probe(path, OUTPUT_HASH_FILE_BYTES) {
            Probe::File { hash, .. } if hash.as_ref() == Some(old_hash) => return Err(unchanged()),
            Probe::File { hash: None, .. } => return Err(unchanged()),
            Probe::File { .. } => {}
            Probe::Absent => return Err(missing("not there")),
            Probe::Unusable(why) => return Err(missing(&why)),
        }
    }
    Ok(())
}
