// SPDX-License-Identifier: Apache-2.0
//! The evidence of a stage: the judgement table, the order of outputs, and the hash budget.

use std::collections::BTreeMap;

use workflow_core::evidence::{judge, snapshot, Failure};
use workflow_core::limits::{OUTPUT_HASH_FILE_BYTES, OUTPUT_HASH_TOTAL_BYTES};
use workflow_core::ports::{Probe, ProjectFiles};
use workflow_core::Reason;

const MIB: u64 = 1024 * 1024;

/// What a file is, as the file system would say. The hash is that of the content, and a probe gives it only when
/// the caller allows a file of that size, as the real port does.
#[derive(Clone)]
enum Thing {
    File {
        size: u64,
        modified: Option<u128>,
        hash: Option<&'static str>,
    },
    Bad(&'static str),
}

fn file(size: u64, modified: u128, hash: &'static str) -> Thing {
    Thing::File {
        size,
        modified: Some(modified),
        hash: Some(hash),
    }
}

/// A project of named files that records each probe: the path and the largest file it may hash.
#[derive(Default)]
struct Project {
    things: BTreeMap<String, Thing>,
    probes: Vec<(String, u64)>,
}

fn project(things: &[(&str, Thing)]) -> Project {
    Project {
        things: things
            .iter()
            .map(|(path, thing)| (path.to_string(), thing.clone()))
            .collect(),
        probes: Vec::new(),
    }
}

impl ProjectFiles for Project {
    fn probe(&mut self, path: &str, max_hash_bytes: u64) -> Probe {
        self.probes.push((path.to_string(), max_hash_bytes));
        match self.things.get(path) {
            None => Probe::Absent,
            Some(Thing::Bad(why)) => Probe::Unusable(why.to_string()),
            Some(Thing::File {
                size,
                modified,
                hash,
            }) => Probe::File {
                size: *size,
                modified_ns: *modified,
                hash: hash
                    .filter(|_| max_hash_bytes > 0 && *size <= max_hash_bytes)
                    .map(str::to_string),
            },
        }
    }
}

/// The verdict for one output that was `before` and is `after`.
fn verdict(before: Option<Thing>, after: Option<Thing>) -> Result<(), Failure> {
    let one = |thing: Option<Thing>| match thing {
        Some(thing) => project(&[("out.md", thing)]),
        None => project(&[]),
    };
    let mut earlier = one(before);
    let taken = snapshot(&mut earlier, &["out.md"]);
    let mut later = one(after);
    judge(&taken, &mut later)
}

fn reason(result: Result<(), Failure>) -> Option<Reason> {
    result.err().map(|failure| failure.reason)
}

#[test]
fn outputs_are_judged_by_the_table() {
    let old = || file(10, 1000, "aaa");
    let missing = Some(Reason::OutputMissing);
    let unchanged = Some(Reason::OutputUnchanged);
    // Not there afterwards: missing, whatever it was before.
    assert_eq!(reason(verdict(None, None)), missing);
    assert_eq!(reason(verdict(Some(old()), None)), missing);
    assert_eq!(
        reason(verdict(Some(Thing::Bad("a link at docs")), None)),
        missing
    );
    assert_eq!(
        reason(verdict(
            Some(old()),
            Some(Thing::Bad("is not a regular file"))
        )),
        missing
    );
    // New: it was not there, or did not count, and now it is.
    assert_eq!(reason(verdict(None, Some(old()))), None);
    assert_eq!(
        reason(verdict(Some(Thing::Bad("a link at docs")), Some(old()))),
        None
    );
    // Another size, another time, or the same size and time with other content: changed.
    assert_eq!(
        reason(verdict(Some(old()), Some(file(11, 1000, "aaa")))),
        None
    );
    assert_eq!(
        reason(verdict(Some(old()), Some(file(10, 2000, "aaa")))),
        None
    );
    assert_eq!(
        reason(verdict(Some(old()), Some(file(10, 1000, "bbb")))),
        None
    );
    // The same size, time and content: not changed.
    assert_eq!(reason(verdict(Some(old()), Some(old()))), unchanged);
    // The same size and time, and too big to have been hashed: not changed, never a false pass.
    let big = || file(OUTPUT_HASH_FILE_BYTES + 1, 1000, "big");
    assert_eq!(reason(verdict(Some(big()), Some(big()))), unchanged);
    // A file system with no modification time cannot tell the time apart, so the content decides.
    let untimed = |hash| Thing::File {
        size: 10,
        modified: None,
        hash: Some(hash),
    };
    assert_eq!(
        reason(verdict(Some(untimed("a")), Some(untimed("a")))),
        unchanged
    );
    assert_eq!(
        reason(verdict(Some(untimed("a")), Some(untimed("b")))),
        None
    );
}

#[test]
fn the_detail_names_the_path_and_what_was_wrong() {
    let failure = verdict(None, None).unwrap_err();
    assert_eq!(failure.detail, "out.md: not there");
    let failure = verdict(Some(file(1, 1, "a")), Some(Thing::Bad("a link at docs"))).unwrap_err();
    assert_eq!(failure.detail, "out.md: a link at docs");
    let failure = verdict(Some(file(1, 1, "a")), Some(file(1, 1, "a"))).unwrap_err();
    assert_eq!(failure.detail, "out.md: not changed by the stage");
}

#[test]
fn the_first_failing_output_in_declared_order_decides() {
    let things = [("a.md", file(1, 1, "x")), ("c.md", file(1, 1, "x"))];
    // `a.md` is unchanged, `b.md` is missing and `c.md` is unchanged.
    let mut before = project(&things);
    let taken = snapshot(&mut before, &["a.md", "b.md", "c.md"]);
    let order = |paths: &[&str]| {
        let mut before = project(&things);
        let taken = snapshot(&mut before, paths);
        judge(&taken, &mut project(&things)).unwrap_err()
    };
    assert_eq!(
        order(&["a.md", "b.md", "c.md"]).reason,
        Reason::OutputUnchanged
    );
    assert_eq!(
        order(&["b.md", "a.md", "c.md"]).reason,
        Reason::OutputMissing
    );
    assert_eq!(
        order(&["c.md", "b.md", "a.md"]).detail,
        "c.md: not changed by the stage"
    );
    // The snapshot is only what was seen before: it judges against the later project given.
    assert!(judge(&taken, &mut project(&[])).is_err());
}

#[test]
fn the_hash_budget_is_per_file_and_per_snapshot() {
    // Five files of 16 MiB: the first four use the 64 MiB, so the fifth is not hashed.
    let names = ["a", "b", "c", "d", "e"];
    let things: Vec<(&str, Thing)> = names
        .iter()
        .map(|name| (*name, file(OUTPUT_HASH_FILE_BYTES, 1, "h")))
        .collect();
    let mut before = project(&things);
    let taken = snapshot(&mut before, &names);
    let limits: Vec<u64> = before.probes.iter().map(|(_, limit)| *limit).collect();
    assert_eq!(
        limits,
        [
            OUTPUT_HASH_FILE_BYTES,
            OUTPUT_HASH_FILE_BYTES,
            OUTPUT_HASH_FILE_BYTES,
            OUTPUT_HASH_FILE_BYTES,
            0
        ]
    );
    assert_eq!(OUTPUT_HASH_TOTAL_BYTES, 4 * OUTPUT_HASH_FILE_BYTES);
    // A file over the per-file cap is asked about with the cap, and gets no hash.
    let mut single = project(&[("big", file(OUTPUT_HASH_FILE_BYTES + 1, 1, "h"))]);
    snapshot(&mut single, &["big"]);
    assert_eq!(single.probes[0].1, OUTPUT_HASH_FILE_BYTES);
    // Small files take only their size from the budget.
    let small: Vec<(&str, Thing)> = names.iter().map(|n| (*n, file(MIB, 1, "h"))).collect();
    let mut many = project(&small);
    snapshot(&mut many, &names);
    assert!(many
        .probes
        .iter()
        .all(|(_, l)| *l == OUTPUT_HASH_FILE_BYTES));
    // The second look hashes only a file whose size and time are the same as before.
    let mut after = project(&things);
    judge(&taken, &mut after).unwrap_err();
    let hashed: Vec<_> = after
        .probes
        .iter()
        .filter(|(_, limit)| *limit > 0)
        .collect();
    assert_eq!(hashed.len(), 1, "{:?}", after.probes);
    let mut changed = project(&[("a", file(OUTPUT_HASH_FILE_BYTES + 5, 1, "h"))]);
    let mut earlier = project(&[("a", file(OUTPUT_HASH_FILE_BYTES, 1, "h"))]);
    let taken = snapshot(&mut earlier, &["a"]);
    judge(&taken, &mut changed).unwrap();
    assert!(changed.probes.iter().all(|(_, limit)| *limit == 0));
}

#[test]
fn the_outputs_after_the_first_failure_are_not_looked_at() {
    // Five unchanged files: the first one decides, so the others are not looked at after the session.
    let names = ["a", "b", "c", "d", "e"];
    let things: Vec<(&str, Thing)> = names
        .iter()
        .map(|name| (*name, file(OUTPUT_HASH_FILE_BYTES, 1, "h")))
        .collect();
    let mut before = project(&things);
    let taken = snapshot(&mut before, &names);
    let mut after = project(&things);
    let failure = judge(&taken, &mut after).unwrap_err();
    assert_eq!(failure.detail, "a: not changed by the stage");
    assert_eq!(after.probes.len(), 2);
}
