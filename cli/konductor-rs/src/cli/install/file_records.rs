// SPDX-License-Identifier: Apache-2.0
//
// install/file_records.rs -- the per-file hashes that `install` and `update`
// keep in the home install index.
//
// ── Where a record comes from ─────────────────────────────────────────────
// A strategy hands the manifest module a finished slot once every file it
// meant to write is written, and that slot holds the SHA-256 of the bytes the
// strategy wrote (`manifest::capture_complete_slots` collects it). A record is
// made from that in-memory hash and only when the file on disk still has
// exactly those bytes. The manifest file in the repository is never read for
// a hash: a pull can change a file and that manifest together, and the home
// index is what has to tell the two apart later.
//
// ── What the index keeps ──────────────────────────────────────────────────
// Records are kept per strategy. A run records only the strategy it wrote and
// carries the records of the others unchanged. The index entry is changed
// under the index lock (`index::modify_entry`), so a record that another
// process dropped meanwhile is not brought back.

use std::path::{Component, Path};

use super::artifact::sha256_hex;
use super::index::{self, FileRecord, IndexEntry, IndexEntryStatus};
use super::manifest::{ManifestFile, StrategyManifest};

/// The largest file that gets a record. The scan that reads these files later
/// reads no more than this, so a larger file could never be matched.
pub(crate) const MAX_RECORDED_FILE_BYTES: u64 = 1024 * 1024;

/// The records for the files of the slot that `strategy` handed over, or none
/// when no slot of that name was captured. A file gets a record when its slot
/// hash is known, its path stays inside `target_dir`, it is a regular file
/// (not a link) of at most `MAX_RECORDED_FILE_BYTES`, and its bytes now hash to
/// the slot hash.
pub(crate) fn fresh_records(
    target_dir: &Path,
    slots: &[StrategyManifest],
    strategy: &str,
) -> Vec<FileRecord> {
    let Some(slot) = slots.iter().find(|slot| slot.strategy == strategy) else {
        return Vec::new();
    };
    // The entry keeps at most `MAX_FILE_RECORDS` records and none when there
    // are more, so a slot with more files than that is not hashed to the end:
    // the run says so and records nothing for the strategy.
    let mut records = Vec::new();
    for file in &slot.files {
        let Some(record) = record_for(target_dir, slot, file) else {
            continue;
        };
        records.push(record);
        if records.len() > index::MAX_FILE_RECORDS {
            eprintln!(
                "konductor: {} holds more than {} files from {strategy}, more than the trust record keeps, so it keeps \
                 none of them and the next run of a workflow there will ask again",
                target_dir.display(),
                index::MAX_FILE_RECORDS
            );
            return Vec::new();
        }
    }
    records
}

fn record_for(
    target_dir: &Path,
    slot: &StrategyManifest,
    file: &ManifestFile,
) -> Option<FileRecord> {
    let expected = file.sha256.as_deref()?.to_ascii_lowercase();
    let relative = match slot.destination.as_str() {
        "" | "." => file.path.clone(),
        destination => format!("{}/{}", destination.trim_end_matches('/'), file.path),
    };
    if relative.contains('\0') || !stays_inside(&relative) {
        return None;
    }
    let path = target_dir.join(&relative);
    let metadata = std::fs::symlink_metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_RECORDED_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    #[cfg(test)]
    {
        note_whether_the_index_lock_is_held();
        FILES_HASHED.with(|count| count.set(count.get() + 1));
    }
    if bytes.len() as u64 > MAX_RECORDED_FILE_BYTES || sha256_hex(&bytes) != expected {
        return None;
    }
    Some(FileRecord {
        strategy: slot.strategy.clone(),
        path: relative,
        sha256: expected,
    })
}

#[cfg(test)]
thread_local! {
    /// How many files `record_for` read and hashed on this thread.
    pub(crate) static FILES_HASHED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
thread_local! {
    /// Set while a test runs: `None` until a file was hashed, then whether the
    /// index lock was held by anyone at the time of any hashing.
    pub(crate) static INDEX_LOCK_HELD_WHILE_HASHING: std::cell::Cell<Option<bool>> =
        const { std::cell::Cell::new(None) };
}

/// Test probe: notes whether the index lock of the home of the environment is
/// held, which it must not be while a file is read and hashed.
#[cfg(test)]
fn note_whether_the_index_lock_is_held() {
    use fs2::FileExt;
    let Some(index_path) = index::index_path(index::env_home_dir().as_deref()) else {
        return;
    };
    let Ok(file) = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(index_path.with_file_name(index::INDEX_LOCK_NAME))
    else {
        return;
    };
    let held = file.try_lock_exclusive().is_err();
    INDEX_LOCK_HELD_WHILE_HASHING
        .with(|noted| noted.set(Some(noted.get().unwrap_or(false) || held)));
}

/// Whether `relative` is a plain relative path that cannot leave the target.
fn stays_inside(relative: &str) -> bool {
    !relative.is_empty()
        && Path::new(relative)
            .components()
            .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
}

/// The records an entry holds after a run that wrote `wrote` and ended with
/// `final_strategies`: the carried records of every other strategy that is
/// still tracked, and `fresh` for `wrote`. Records of a strategy that is no
/// longer tracked are dropped, and so are the old records of `wrote`.
pub(crate) fn merge_records(
    carried: Vec<FileRecord>,
    final_strategies: &[String],
    wrote: &str,
    fresh: Vec<FileRecord>,
) -> Vec<FileRecord> {
    carried
        .into_iter()
        .filter(|record| record.strategy != wrote && final_strategies.contains(&record.strategy))
        .chain(fresh)
        .collect()
}

/// `message` of a run that failed after its write-ahead, with a sentence that says what that leaves behind. The entry
/// stays `InProgress`, so no file is left out of a trust hash until a run succeeds.
pub(crate) fn say_entry_left_unfinished(message: &str) -> String {
    format!(
        "{}. The install index entry for this folder was left unfinished, so a workflow in a repository \
         here asks again until a run succeeds",
        message.trim_end_matches('.')
    )
}

/// Whether `entry` is finished and holds a record for `strategy`. An entry that
/// a failed run left `InProgress` keeps the old records, but the files may be
/// half written, so it vouches for nothing. A strategy that wrote no file a
/// record can name (every file over `MAX_RECORDED_FILE_BYTES`, or more than
/// `index::MAX_FILE_RECORDS` files) never has records, so a same-version run
/// there always writes again.
pub(crate) fn has_records_for(entry: Option<&IndexEntry>, strategy: &str) -> bool {
    entry.is_some_and(|entry| {
        entry.status == IndexEntryStatus::Complete
            && entry.files.iter().any(|record| record.strategy == strategy)
    })
}

/// The index entry of `target_dir` as it is now, from the home of the
/// environment, or `None` when there is none or the index cannot be read.
pub(crate) fn current_entry(target_dir: &Path) -> Option<IndexEntry> {
    let canonical = index::canonicalize_target_dir(target_dir).ok()?;
    index::read_index()
        .ok()
        .flatten()?
        .installs
        .into_iter()
        .find(|entry| entry.target_dir == canonical)
}

/// The write-ahead entry of a run: `InProgress` with the records that the
/// entry holds now, so a run that fails leaves them for the next one.
pub(crate) fn write_ahead(
    canonical_target_dir: &str,
    strategies: Vec<String>,
    installed_at: String,
) -> Result<std::path::PathBuf, index::IndexError> {
    index::modify_entry(canonical_target_dir, |current| {
        let carried = current.map(|entry| entry.files).unwrap_or_default();
        Some(
            IndexEntry::new(
                canonical_target_dir.to_string(),
                strategies,
                installed_at,
                IndexEntryStatus::InProgress,
            )
            .with_files(carried),
        )
    })
}

/// The `Complete` entry of a run that did not write any file (a same-version
/// skip): the entry that is there now keeps its records.
pub(crate) fn complete_keeping_records(
    canonical_target_dir: &str,
    strategies: Vec<String>,
    installed_at: String,
) -> Result<std::path::PathBuf, index::IndexError> {
    index::modify_entry(canonical_target_dir, |current| {
        let carried = current.map(|entry| entry.files).unwrap_or_default();
        Some(
            IndexEntry::new(
                canonical_target_dir.to_string(),
                strategies,
                installed_at,
                IndexEntryStatus::Complete,
            )
            .with_files(carried),
        )
    })
}

/// Test helper: makes the entry of `target_dir` in the index of the home of the
/// environment hold one record for `strategy` (and track it), as a run that
/// wrote that strategy leaves it. Returns the canonical target.
#[cfg(test)]
pub(crate) fn seed_one_record(target_dir: &Path, strategy: &str) -> String {
    let canonical = index::canonicalize_target_dir(target_dir).unwrap();
    index::write_index(
        IndexEntry::new(
            canonical.clone(),
            vec![strategy.to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        )
        .with_files(vec![FileRecord {
            strategy: strategy.to_string(),
            path: "seeded.md".to_string(),
            sha256: "a".repeat(64),
        }]),
    )
    .unwrap();
    canonical
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::install::manifest::{Provenance, Status};
    use std::fs;
    use std::path::PathBuf;

    fn scratch_dir(name: &str) -> PathBuf {
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "konductor-file-records-{name}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn slot_of(strategy: &str, files: Vec<(&str, Option<String>)>) -> StrategyManifest {
        StrategyManifest::new(
            strategy,
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            files
                .into_iter()
                .map(|(path, sha256)| ManifestFile {
                    path: path.to_string(),
                    sha256,
                    provenance: Provenance::Created,
                })
                .collect(),
        )
    }

    fn write(dir: &Path, relative: &str, bytes: &[u8]) -> String {
        let path = dir.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
        sha256_hex(bytes)
    }

    fn record(strategy: &str, path: &str, sha256: String) -> FileRecord {
        FileRecord {
            strategy: strategy.to_string(),
            path: path.to_string(),
            sha256,
        }
    }

    #[test]
    fn only_a_finished_entry_with_a_record_for_the_strategy_vouches_for_it() {
        let entry = |status| {
            IndexEntry::new(
                "/work/p".to_string(),
                vec!["claude".to_string()],
                "t".to_string(),
                status,
            )
            .with_files(vec![record("claude", "a.md", "a".repeat(64))])
        };
        assert!(has_records_for(
            Some(&entry(IndexEntryStatus::Complete)),
            "claude"
        ));
        assert!(!has_records_for(
            Some(&entry(IndexEntryStatus::InProgress)),
            "claude"
        ));
        assert!(!has_records_for(
            Some(&entry(IndexEntryStatus::Complete)),
            "kiro-cli-v2"
        ));
        assert!(!has_records_for(None, "claude"));
    }

    #[test]
    fn a_strategy_whose_files_are_all_too_large_has_no_records_and_never_skips() {
        let dir = scratch_dir("all-too-large");
        let big = vec![b'x'; MAX_RECORDED_FILE_BYTES as usize + 1];
        let hash = write(&dir, "big.md", &big);
        let slot = slot_of("claude", vec![("big.md", Some(hash))]);
        let records = fresh_records(&dir, &[slot], "claude");
        assert!(records.is_empty());
        let entry = IndexEntry::new(
            "/work/p".to_string(),
            vec!["claude".to_string()],
            "t".to_string(),
            IndexEntryStatus::Complete,
        )
        .with_files(records);
        assert!(!has_records_for(Some(&entry), "claude"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_file_with_the_slot_hash_is_recorded() {
        let dir = scratch_dir("recorded");
        let hash = write(&dir, ".claude/agents/a.md", b"agent");
        let slot = slot_of("claude", vec![(".claude/agents/a.md", Some(hash.clone()))]);
        assert_eq!(
            fresh_records(&dir, &[slot], "claude"),
            vec![record("claude", ".claude/agents/a.md", hash)]
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_destination_other_than_the_root_is_joined_to_the_path() {
        let dir = scratch_dir("destination");
        let hash = write(&dir, "sub/agents/a.md", b"agent");
        let mut slot = slot_of("claude", vec![("agents/a.md", Some(hash.clone()))]);
        slot.destination = "sub".to_string();
        assert_eq!(
            fresh_records(&dir, &[slot], "claude"),
            vec![record("claude", "sub/agents/a.md", hash)]
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_file_without_a_slot_hash_or_outside_the_target_is_not_recorded() {
        let dir = scratch_dir("unsafe-paths");
        let hash = write(&dir, "in.md", b"in");
        let outside = scratch_dir("unsafe-outside");
        write(&outside, "out.md", b"out");
        let relative_out = format!(
            "../{}/out.md",
            outside.file_name().unwrap().to_str().unwrap()
        );
        let slot = slot_of(
            "claude",
            vec![
                ("in.md", None),
                (&relative_out, Some(sha256_hex(b"out"))),
                ("/etc/passwd", Some(hash.clone())),
                ("a\0b.md", Some(hash)),
            ],
        );
        assert_eq!(fresh_records(&dir, &[slot], "claude"), Vec::new());
        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn an_empty_capture_records_nothing_for_that_strategy() {
        let dir = scratch_dir("empty-capture");
        let hash = write(&dir, ".kiro/agents/a.json", b"agent");
        // The manifest on disk names the file with a matching hash. It is not
        // a source of records: only what the strategy handed over is.
        let slot = slot_of("kiro-cli-v2", vec![(".kiro/agents/a.json", Some(hash))]);
        crate::cli::install::manifest::upsert_strategy(&dir, slot).unwrap();
        assert_eq!(fresh_records(&dir, &[], "kiro-cli-v2"), Vec::new());

        // The records of other strategies are carried as they are.
        let other = record("claude", ".claude/agents/c.md", "e".repeat(64));
        let merged = merge_records(
            vec![other.clone()],
            &["claude".to_string(), "kiro-cli-v2".to_string()],
            "kiro-cli-v2",
            fresh_records(&dir, &[], "kiro-cli-v2"),
        );
        assert_eq!(merged, vec![other]);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn installing_one_strategy_does_not_record_another_strategys_changed_file() {
        let dir = scratch_dir("other-strategy");
        // A pull changed the claude file, and the manifest slot of claude
        // to match it. The run installs kiro and was handed the kiro slot.
        let claude_hash = write(&dir, ".claude/agents/c.md", b"changed by a pull");
        let kiro_hash = write(&dir, ".kiro/agents/k.json", b"kiro agent");
        let claude = slot_of("claude", vec![(".claude/agents/c.md", Some(claude_hash))]);
        let kiro = slot_of(
            "kiro-cli-v2",
            vec![(".kiro/agents/k.json", Some(kiro_hash.clone()))],
        );
        let records = fresh_records(&dir, &[claude, kiro], "kiro-cli-v2");
        assert_eq!(
            records,
            vec![record("kiro-cli-v2", ".kiro/agents/k.json", kiro_hash)]
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_file_that_differs_from_the_slot_hash_is_not_recorded() {
        let dir = scratch_dir("differs");
        let written = sha256_hex(b"what the strategy wrote");
        write(&dir, ".kiro/agents/a.json", b"what a pull wrote");
        let slot = slot_of("kiro-cli-v2", vec![(".kiro/agents/a.json", Some(written))]);
        // The repo manifest on disk matches the file as it is now.
        let mut manifest_slot = slot.clone();
        manifest_slot.files[0].sha256 = Some(sha256_hex(b"what a pull wrote"));
        crate::cli::install::manifest::upsert_strategy(&dir, manifest_slot).unwrap();
        assert_eq!(fresh_records(&dir, &[slot], "kiro-cli-v2"), Vec::new());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_slot_over_the_cap_stops_being_hashed_and_records_nothing() {
        let dir = scratch_dir("over-the-cap");
        let hash = write(&dir, "f.md", b"x");
        let files = vec![("f.md", Some(hash)); index::MAX_FILE_RECORDS + 50];
        let slot = slot_of("claude", files);
        FILES_HASHED.with(|count| count.set(0));
        assert_eq!(fresh_records(&dir, &[slot], "claude"), Vec::new());
        assert_eq!(
            FILES_HASHED.with(|count| count.get()),
            index::MAX_FILE_RECORDS + 1,
            "the files past the cap are not read"
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn links_and_oversized_files_are_not_recorded() {
        use std::os::unix::fs::symlink;
        let dir = scratch_dir("links-and-size");
        let hash = write(&dir, "real.md", b"same bytes");
        symlink(dir.join("real.md"), dir.join("link.md")).unwrap();
        fs::create_dir_all(dir.join("folder.md")).unwrap();
        let big = vec![b'x'; MAX_RECORDED_FILE_BYTES as usize + 1];
        let big_hash = write(&dir, "big.md", &big);
        let at_limit = vec![b'y'; MAX_RECORDED_FILE_BYTES as usize];
        let at_limit_hash = write(&dir, "limit.md", &at_limit);
        let slot = slot_of(
            "claude",
            vec![
                ("real.md", Some(hash.clone())),
                ("link.md", Some(hash.clone())),
                ("folder.md", Some(hash)),
                ("big.md", Some(big_hash)),
                ("limit.md", Some(at_limit_hash.clone())),
            ],
        );
        let paths: Vec<String> = fresh_records(&dir, &[slot], "claude")
            .into_iter()
            .map(|record| record.path)
            .collect();
        assert_eq!(paths, vec!["real.md", "limit.md"]);
        fs::remove_dir_all(&dir).ok();
    }

    /// The index drops a record of a strategy the entry no longer tracks when
    /// it reads or builds an entry, so the merge is tested on its own: it must
    /// not carry the record of the old variant either.
    #[test]
    fn a_kiro_variant_switch_drops_the_old_variants_records() {
        let old = record("kiro-cli-v2", "old.json", "a".repeat(64));
        let fresh = record("kiro-v3", "new.json", "b".repeat(64));
        let merged = merge_records(
            vec![old],
            &["kiro-v3".to_string()],
            "kiro-v3",
            vec![fresh.clone()],
        );
        assert_eq!(merged, vec![fresh]);
    }

    #[test]
    fn merge_keeps_other_strategies_replaces_the_written_one_and_drops_the_untracked() {
        let kept = record("kiro-cli-v2", "k.json", "a".repeat(64));
        let old = record("claude", "old.md", "b".repeat(64));
        let gone = record("kiro-v3", "v3.json", "c".repeat(64));
        let fresh = record("claude", "new.md", "d".repeat(64));
        let merged = merge_records(
            vec![kept.clone(), old, gone],
            &["claude".to_string(), "kiro-cli-v2".to_string()],
            "claude",
            vec![fresh.clone()],
        );
        assert_eq!(merged, vec![kept, fresh]);
    }
}
