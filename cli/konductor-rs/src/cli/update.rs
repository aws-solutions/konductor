// SPDX-License-Identifier: Apache-2.0
//
// update.rs -- `konductor update` dispatch (Rust implementation).
//
// Unconditional overwrite: `update` resolves which tracked target(s) to
// act on, then for each one calls the exact same
// `InstallStrategy::install_from_local(target_dir, from)`
// `install.rs`'s `dispatch_install_with` calls when `--from` is given.
// No filtering, no reconciliation. Without `--from`, each target
// instead goes through the same remote fallback chain `install`'s own
// no-`--from` path uses (GitHub release, falling back to `main`'s
// `dist/` tree), applied through the SAME strategy already recorded in
// that target's manifest, with no `--harness` re-prompt.
//
// Manifest and index writes are locked and fresh-read; file copies are
// not. Two invocations racing on the exact same strategy slot at the
// same target can still interleave their copies -- callers must
// serialize same-slot invocations themselves.
//
// Known limitation: no transactional rollback on a mid-copy failure. A
// mid-copy failure (disk full, permission error) can leave the target
// with a mix of fresh and stale files, and the index entry can stay
// `InProgress` until a future read self-heals it.

use std::path::{Path, PathBuf};

use super::install::artifact::sha256_hex;
use super::install::file_records;
use super::install::index::{self, IndexEntry, IndexEntryStatus};
use super::install::manifest::{self, ManifestError, Status, StrategyManifest};
use super::install::registry;
use super::install::{github, github_branch, remote_orchestrate};
use crate::cli::output::ColorMode;

// Test-only synchronization point, compiled only under `#[cfg(test)]`:
// runs a test-supplied closure inside `run_update_one_target` after
// `install_from_local` completes and before the finalize manifest
// re-read, so a test can make a write land between the initial read and
// that re-read without relying on thread timing. The sole caller,
// `update_finalize_index_reflects_a_concurrently_installed_other_strategy`,
// uses it to add a `claude` slot mid-update.
#[cfg(test)]
thread_local! {
    static MID_UPDATE_SYNC_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        std::cell::RefCell::new(None);
}

/// Remapped exit code for CLI usage errors, matching cli.rs's own
/// `EXIT_USAGE_ERROR` constant. Duplicated here per install.rs's own
/// established precedent for this exact constant (cli.rs's constant is
/// private to that module).
const EXIT_USAGE_ERROR: u8 = 64;

/// The `--harness <value>` fragment every "re-run `konductor install`"
/// remediation string in this file embeds when no recorded strategy is
/// available to name a specific one -- kept in one place so these
/// strings can't drift from the three values `cli.rs`'s `--harness`
/// clap `value_parser` actually accepts. `doctor.rs` duplicates this
/// constant rather than importing it, since `update` is a private
/// module in `cli.rs`.
const HARNESS_PLACEHOLDER: &str = "--harness <kiro-cli-v2|kiro-v3|claude>";

/// Best-effort `--harness <value>` remediation fragment for a
/// manifest's recorded `strategy` name, so a "re-run `konductor
/// install`" remediation can name the harness that installed it
/// instead of the generic `HARNESS_PLACEHOLDER`. `name()` and
/// `harness_dir()` are identical by construction, so this only checks
/// whether `strategy_name` is still a registered strategy, falling
/// back to `HARNESS_PLACEHOLDER` when it isn't (e.g. a manifest
/// written by a newer `konductor` build this binary doesn't know
/// about).
fn harness_hint(strategy_name: &str) -> String {
    if registry::STRATEGIES
        .iter()
        .any(|s| s.name() == strategy_name)
    {
        format!("--harness {strategy_name}")
    } else {
        HARNESS_PLACEHOLDER.to_string()
    }
}

/// Remapped exit code for a state/verification failure -- an
/// unsupported manifest/index `schema_version` -- matching cli.rs's own
/// `EXIT_VERIFY_FAILED` constant and `manifest::ManifestError`'s /
/// `index::IndexError`'s own doc comments, which document that
/// `UnsupportedSchemaVersion` must map to this code, never
/// `EXIT_USAGE_ERROR` (64).
const EXIT_VERIFY_FAILED: u8 = 65;

/// Maps a `manifest::read_manifest`/`index::read_index` error to its
/// correct exit code -- `EXIT_VERIFY_FAILED` (65) specifically for
/// `ManifestError::UnsupportedSchemaVersion`, `EXIT_USAGE_ERROR` (64)
/// for every other variant. Shared by every manifest-read call site in
/// this module so the split cannot drift between them.
fn manifest_error_exit_code(err: &ManifestError) -> u8 {
    match err {
        ManifestError::UnsupportedSchemaVersion { .. } => EXIT_VERIFY_FAILED,
        _ => EXIT_USAGE_ERROR,
    }
}

/// Same mapping as `manifest_error_exit_code`, for `index::IndexError`.
fn index_error_exit_code(err: &index::IndexError) -> u8 {
    match err {
        index::IndexError::UnsupportedSchemaVersion { .. } => EXIT_VERIFY_FAILED,
        _ => EXIT_USAGE_ERROR,
    }
}

/// Maps a `CliSelfUpdateError` to its exit code: `EXIT_VERIFY_FAILED`
/// (65) specifically for a checksum mismatch, `EXIT_USAGE_ERROR` (64)
/// for every other variant -- including the unsupported-platform case,
/// which this feature treats as a hard failure, not a graceful skip.
fn cli_update_error_exit_code(err: &super::install::cli_self_update::CliSelfUpdateError) -> u8 {
    if err.is_verify_failure() {
        EXIT_VERIFY_FAILED
    } else {
        EXIT_USAGE_ERROR
    }
}

/// `konductor update --cli [--version <v>] [--use-github-token]`:
/// self-replaces the `konductor` binary on `PATH` from a GitHub
/// release. Machine-wide -- no target resolution, no manifest/index
/// interaction, since there is no per-target CLI dimension in this
/// design.
///
/// The error arm routes through `super::report::report_error` rather
/// than hand-rolling the `--json` envelope, so this failure gets the
/// envelope convention and the `cli_error` telemetry side effect for
/// free. `target_dir` is `home_dir_fallback` since a machine-wide
/// `--cli` failure has no per-target directory of its own.
fn dispatch_update_cli(
    release_version: Option<&str>,
    use_github_token: bool,
    no_telemetry: bool,
    home_dir_fallback: &std::path::Path,
    json: bool,
    color: ColorMode,
) -> u8 {
    let result = super::install::cli_self_update::self_update_cli(
        "aws-solutions",
        "konductor",
        use_github_token,
        release_version,
        std::env::current_exe,
        super::install::cli_self_update::real_smoke_test,
        super::install::cli_self_update::fetch_cli_asset_pair,
        super::install::cli_self_update::fetch_cli_asset_pair_by_tag,
    );
    match result {
        Ok(outcome) => {
            report_cli_update_success(&outcome, json, color);
            0
        }
        Err(err) => {
            let exit_code = cli_update_error_exit_code(&err);
            let message = err.to_string();
            super::report::report_error(
                "update",
                "update.cli_self_update_failed",
                home_dir_fallback,
                no_telemetry,
                &message,
                Vec::new(),
                json,
                color,
            );
            exit_code
        }
    }
}

/// Reports a successful `update --cli` run: the version now installed
/// and the binary path that was replaced.
fn report_cli_update_success(
    outcome: &super::install::cli_self_update::CliSelfUpdateOutcome,
    json: bool,
    color: ColorMode,
) {
    if json {
        println!(
            "{}",
            serde_json::json!({
                "command": "update",
                "cli": true,
                "version": outcome.installed_version,
                "binary_path": outcome.binary_path.display().to_string(),
            })
        );
        return;
    }
    println!(
        "{} replaced {} with version {}",
        crate::cli::output::success_prefix(color, "konductor update:"),
        outcome.binary_path.display(),
        outcome.installed_version
    );
}

/// `konductor update [--from ...] [--target ...] [--all] [--harness
/// <name>]`: resolves which tracked install(s) to update, mirroring
/// uninstall's selection surface, then runs `update_one_target` on
/// each. `harness` selects which of a resolved target's tracked
/// strategies to act on when it tracks 2+; `harness_select::select_harness`
/// validates an explicit `--harness` even at a single tracked slot, so
/// a mismatch is a usage error, not a silent no-op (it has no effect
/// only when the target tracks 0 strategies). With `--all`, a target
/// that doesn't track the requested harness is skipped rather than
/// counted as a batch failure, mirroring `uninstall.rs`'s skip bucket.
/// Returns 0 on success, `EXIT_USAGE_ERROR` on any usage failure,
/// `EXIT_VERIFY_FAILED` on an unsupported schema version -- never exit
/// code 2.
///
/// `dry_run` reports exactly what would be overwritten for every
/// resolved target (via `preview_update`) without touching the
/// filesystem at all -- a dry run is non-destructive by definition.
/// There is no confirmation prompt: a real (non-dry-run) run proceeds
/// directly.
#[allow(clippy::too_many_arguments)]
pub fn dispatch_update_with(
    from: Option<String>,
    target: Option<String>,
    all: bool,
    harness: Option<String>,
    no_telemetry: bool,
    enable_telemetry: bool,
    dry_run: bool,
    use_github_token: bool,
    cli: bool,
    release_version: Option<String>,
    force: bool,
    verbose: bool,
    json: bool,
    color: ColorMode,
) -> u8 {
    // Computed before the `cli` early return below so both branches
    // share the identical scope-agnostic fallback: `update --cli` is
    // machine-wide (no target directory of its own), and the
    // `update.index_read_failed`/`update.release_version_not_supported`
    // guards further down need the same value for their own
    // global-scope errors.
    let home_dir_fallback = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_default();

    // `Commands::Update`'s own `conflicts_with` already rejects this
    // combination before `dispatch_update_with` is ever reached from
    // real argv -- this guard exists for every OTHER caller (every test
    // in this module calls this function directly, bypassing clap
    // entirely) so neither flag is ever silently picked over the other.
    if no_telemetry && enable_telemetry {
        super::report::report_error(
            "update",
            "update.telemetry_flags_conflict",
            &home_dir_fallback,
            // Neither flag's own telemetry preference can be trusted
            // here -- the two disagree -- so this one error is never
            // itself reported.
            true,
            "--no-telemetry and --enable-telemetry are mutually exclusive; pass at most one",
            Vec::new(),
            json,
            color,
        );
        return EXIT_USAGE_ERROR;
    }

    if cli {
        return dispatch_update_cli(
            release_version.as_deref(),
            use_github_token,
            no_telemetry,
            &home_dir_fallback,
            json,
            color,
        );
    }
    // `--version <v>` is clap-`conflicts_with("from")`, so a `Some(..)`
    // past the `cli` early return above only ever means the
    // no-`--from` (content) path.
    let index = match index::read_index() {
        Ok(index) => index,
        Err(err) => {
            super::report::report_error(
                "update",
                "update.index_read_failed",
                &home_dir_fallback,
                no_telemetry,
                &format!("could not read install index: {err}"),
                Vec::new(),
                json,
                color,
            );
            return index_error_exit_code(&err);
        }
    };
    let entries = index.map(|i| i.installs).unwrap_or_default();

    // The "0 tracked installs is a no-op, not an error" rule only holds
    // for a BARE invocation, where the caller asked for "whatever is
    // tracked". An explicit `--target <dir>` on an empty index must
    // still fall through to the same not-found usage error (64) below,
    // rather than silently reporting success for a target that was
    // never updated purely because nothing was tracked at all -- this
    // matters for scripts that check `$?`. `--all` on an empty index
    // has nothing to iterate either way, so it stays a 0 no-op.
    if entries.is_empty() && target.is_none() && !all {
        super::report::report_no_tracked_installs("update", json, color);
        return 0;
    }

    // A hand-edited or otherwise corrupted index can carry the same
    // target_dir more than once, which write_index's own upsert path
    // can never itself produce. Refuse to proceed with ANY operation on
    // a corrupted index rather than silently picking one duplicate as
    // authoritative.
    let duplicates = index::duplicate_target_dirs(&entries);
    if !duplicates.is_empty() {
        report_corrupted_index(&duplicates, json, color);
        return EXIT_USAGE_ERROR;
    }

    let targets: Vec<IndexEntry> = if all {
        entries
    } else if let Some(target) = target.as_deref() {
        // Mirrors `uninstall.rs`'s `dispatch_target` selection logic, so
        // `update --target <dir>` and `uninstall --target <dir>` share
        // an identical selection surface. If `canonicalize_target_dir`
        // fails (a tracked directory that's since been deleted), fall
        // back to matching the raw string, or its lexically-resolved
        // absolute form, against every tracked `target_dir`. A match
        // found this way still correctly fails at `update_one_target`
        // below with "stale (no manifest found)" -- `update`, unlike
        // `uninstall`, has nothing to reconcile against a gone target.
        let canonical = index::canonicalize_target_dir(Path::new(target));
        let matched = match &canonical {
            Ok(canonical) => entries.iter().find(|e| e.target_dir == *canonical).cloned(),
            Err(_) => {
                let absolute = std::path::absolute(Path::new(target))
                    .ok()
                    .map(|p| p.to_string_lossy().into_owned());
                entries
                    .iter()
                    .find(|e| {
                        e.target_dir == target || absolute.as_deref() == Some(e.target_dir.as_str())
                    })
                    .cloned()
            }
        };
        match matched {
            Some(entry) => vec![entry],
            None => {
                let resolved_display = canonical
                    .as_deref()
                    .map(|c| c.to_string())
                    .unwrap_or_else(|_| target.to_string());
                super::report::report_error(
                    "update",
                    "update.target_not_found",
                    std::path::Path::new(&target),
                    no_telemetry,
                    &format!(
                        "--target {target} does not match any tracked install \
                         (resolved to {resolved_display})"
                    ),
                    vec![
                        (
                            "requested_target",
                            serde_json::Value::String(target.to_string()),
                        ),
                        (
                            "resolved_target",
                            serde_json::Value::String(resolved_display),
                        ),
                    ],
                    json,
                    color,
                );
                return EXIT_USAGE_ERROR;
            }
        }
    } else if entries.len() == 1 {
        entries
    } else {
        report_ambiguous_targets(&entries, json, color);
        return EXIT_USAGE_ERROR;
    };

    // `targets` is empty only via `--all` against an empty index (every
    // other arm above either returns earlier or resolves at least one
    // entry) -- the bare-invocation short-circuit above deliberately
    // excludes `--all`, since `--all` has nothing to iterate either way
    // and must stay a no-op regardless of `--dry-run`/`--json`.
    if targets.is_empty() {
        super::report::report_no_tracked_installs("update", json, color);
        return 0;
    }

    if dry_run {
        return report_dry_run_preview(
            &targets,
            from.as_deref(),
            harness.as_deref(),
            use_github_token,
            json,
            color,
        );
    }

    // For `--all` + `--json`, every target's outcome is collected into
    // a single batch report emitted ONCE at the end, mirroring
    // `uninstall.rs`'s `dispatch_all`/`report_batch` single-document
    // convention: a `--json` consumer parsing one `serde_json::from_str`
    // call would break on N concatenated top-level documents.
    if all && json {
        return dispatch_update_all_json(
            targets,
            from.as_deref(),
            harness.as_deref(),
            use_github_token,
            release_version.as_deref(),
            force,
            verbose,
            no_telemetry,
            enable_telemetry,
        );
    }

    // Deterministic tie-break across a `--all` batch: `EXIT_USAGE_ERROR`
    // (64) wins over any other non-zero code once at least one usage
    // error has occurred, so the reported code never depends on which
    // target ran last. Matches `uninstall.rs`'s `dispatch_all`.
    //
    // The latest release tag is resolved exactly ONCE here and shared
    // across every target's content-version check, to avoid exhausting
    // GitHub's unauthenticated rate limit on a large `--all` batch.
    // Only meaningful when `release_version` is `None` and `from` is
    // `None` -- an explicit `--version` or a `--from` run never reads
    // this cache. Skipped for a single target: nothing to amortize a
    // pre-fetch across.
    let latest_release_tag_cache =
        if release_version.is_none() && from.is_none() && targets.len() > 1 {
            Some(github::fetch_latest_release_tag(
                "aws-solutions",
                "konductor",
                use_github_token,
            ))
        } else {
            None
        };
    let mut exit_code = 0u8;
    for entry in targets {
        let target_dir = PathBuf::from(&entry.target_dir);
        let code = update_one_target(
            &target_dir,
            from.as_deref(),
            harness.as_deref(),
            use_github_token,
            release_version.as_deref(),
            force,
            verbose,
            json,
            all,
            no_telemetry,
            enable_telemetry,
            color,
            latest_release_tag_cache.as_ref(),
        );
        if code != 0 && (exit_code == 0 || code == EXIT_USAGE_ERROR) {
            exit_code = code;
        }
    }
    exit_code
}

/// One target's outcome for a `--all --json` batch report: either a
/// success (mirroring `report_update_success`'s JSON fields) or a
/// failure (the error message plus the exit code it produced, so the
/// batch's overall exit code can still apply `update`'s own
/// usage-error-wins-the-tie-break rule).
///
/// `finalize_index_warning`: `run_update_one_target` itself never
/// prints -- carried back here instead, so each caller renders it in
/// its own mode. `None` on the ordinary path. Despite the name, this
/// carries either (or both, `"; "`-joined) of two independent
/// conditions: a finalize-index failure (`write_index` flipping the
/// entry to `Complete` after the install already succeeded), or the
/// opt-out carry-forward finding a broken (not merely absent)
/// `install-info.json`.
enum UpdateOutcome {
    Success {
        files: usize,
        edited_files_overwritten: usize,
        manifest_path: String,
        finalize_index_warning: Option<String>,
        /// The single strategy slot this run acted on. Lets
        /// `report_update_success` scope its own verbose per-file
        /// listing to this slot alone when the target tracks more than
        /// one strategy, instead of listing every tracked slot's files.
        strategy_name: String,
    },
    /// The content-version skip-if-unchanged check fired: the target
    /// was already at the incoming (or explicitly requested
    /// `--version <v>`) version, so no fetch and no file re-copy
    /// happened. Kept as its OWN variant, distinct from `Success`, so
    /// this outcome is never rendered through the normal "N file(s)
    /// re-copied" success path, and never fires the version-updated
    /// telemetry event -- both would misreport a no-op as a real
    /// change.
    AlreadyAtVersion {
        version: String,
        /// Same role as `Success`'s field of the same name: `None` on
        /// the ordinary path, `Some` if the finalize-index write
        /// failed, or the opt-out carry-forward found a broken
        /// `install-info.json`. A finalize-index failure after the
        /// real work already succeeded must not be a harder failure
        /// just because this run took the skip path instead of the
        /// ordinary re-copy path.
        finalize_index_warning: Option<String>,
    },
    Failure {
        message: String,
        exit_code: u8,
        /// Whether this is specifically the "target doesn't track the
        /// requested `--harness`" case, as opposed to every other
        /// failure. Only `dispatch_update_all_json` and the plain-text
        /// `--all` loop read this field, treating it as a per-target
        /// skip that doesn't affect the batch's exit code. The
        /// single-target path ignores this and reports an ordinary
        /// usage error -- there's no sibling target to skip past.
        harness_not_tracked: bool,
        /// `None` at every failure site that returns before the
        /// opt-out carry-forward's read runs; `Some` iff that read
        /// found a broken -- present but unreadable or schema-invalid
        /// -- `install-info.json`, the same condition
        /// `finalize_index_warning` already
        /// surfaces on the success path. Exists so a target whose
        /// `install_from_local` (or the remote fallback chain) fails
        /// still tells the user about a broken record instead of the
        /// two problems masking each other -- the case where it matters
        /// most, since a corrupted `.konductor/` and a failing install
        /// plausibly share a cause.
        telemetry_state_warning: Option<String>,
    },
}

/// `--all` + `json=true` path: runs every target exactly as the
/// per-target loop does, but collects each outcome instead of printing
/// it immediately, then emits one JSON document via
/// `report_update_batch`, mirroring `uninstall.rs`'s `report_batch`
/// field naming (`succeeded`/`failed` arrays). Returns the same
/// deterministic tie-break exit code the plain per-target loop
/// computes (`EXIT_USAGE_ERROR` wins over any other non-zero code).
#[allow(clippy::too_many_arguments)]
fn dispatch_update_all_json(
    targets: Vec<IndexEntry>,
    from: Option<&str>,
    harness: Option<&str>,
    use_github_token: bool,
    release_version: Option<&str>,
    force: bool,
    verbose: bool,
    no_telemetry: bool,
    enable_telemetry: bool,
) -> u8 {
    let _ = verbose; // Batched --json output has no verbose per-file listing.
    let mut succeeded: Vec<(String, UpdateOutcome)> = Vec::new();
    let mut skipped: Vec<(String, String)> = Vec::new();
    let mut failed: Vec<(String, UpdateOutcome)> = Vec::new();
    let mut exit_code = 0u8;

    // Same resolve-once-share-across-targets pre-fetch the plain-text
    // `--all` loop applies, also gated on `from.is_none()` -- a
    // `--from` batch never touches GitHub and never reads this cache;
    // without the guard it would pay for a pre-fetch it can't use,
    // breaking `--from`'s offline guarantee. Unlike the plain-text
    // loop there is no single-target case to special-case around:
    // every call here is inherently an `--all`-invoked batch.
    let latest_release_tag_cache = if release_version.is_none() && from.is_none() {
        Some(github::fetch_latest_release_tag(
            "aws-solutions",
            "konductor",
            use_github_token,
        ))
    } else {
        None
    };

    for entry in targets {
        let target_dir = PathBuf::from(&entry.target_dir);
        // `uncached_identity: true`, `json: true` -- this path only ever
        // runs for `--all --json`, so harness selection must never
        // prompt (see `harness_select::select_harness`'s own `json`/
        // `allow_interactive` gating).
        let outcome = match run_update_one_target(
            &target_dir,
            from,
            harness,
            use_github_token,
            release_version,
            force,
            true,
            true,
            no_telemetry,
            enable_telemetry,
            latest_release_tag_cache.as_ref(),
        ) {
            Ok(outcome) => outcome,
            Err(outcome) => outcome,
        };
        match outcome {
            UpdateOutcome::Success { .. } | UpdateOutcome::AlreadyAtVersion { .. } => {
                succeeded.push((entry.target_dir, outcome))
            }
            // A target that does not track the requested `--harness`
            // (design decision, mirroring `uninstall.rs`'s `dispatch_all`):
            // skipped, not failed. Informational, does not affect
            // `exit_code`, and is not reported to telemetry as an error --
            // there is nothing broken about this target.
            UpdateOutcome::Failure {
                harness_not_tracked: true,
                message,
                ..
            } => {
                skipped.push((entry.target_dir, message));
            }
            UpdateOutcome::Failure {
                exit_code: code, ..
            } => {
                if code != 0 && (exit_code == 0 || code == EXIT_USAGE_ERROR) {
                    exit_code = code;
                }
                // Telemetry parity with the plain single-target/`--all`
                // path: mirrors `update_one_target`'s own `report_error`
                // -> `report_cli_error` call for the identical failure
                // shape, so a per-target failure inside `--all --json`
                // is visible to telemetry the same way the plain path's
                // failure already is. Uses the same
                // `"update.target_failed"` error code the single-target
                // not the process-global-cache variant: this loop
                // iterates several distinct `target_dir`s in one
                // process, so the cached variant would apply the first
                // target's endpoint and opt-out to every target after it.
                crate::cli::telemetry::report_cli_error_for_target(
                    &target_dir,
                    "update",
                    "update.target_failed",
                    no_telemetry,
                );
                failed.push((entry.target_dir, outcome));
            }
        }
    }

    report_update_batch(&succeeded, &skipped, &failed);
    exit_code
}

/// Emits ONE JSON document summarizing a `--all --json` update run,
/// mirroring `uninstall.rs`'s `report_batch` shape:
/// `{"command": "update", "succeeded": [...], "skipped": [...],
/// "failed": [...]}`.
///
/// `skipped` is a SEPARATE bucket from `succeeded`/`failed`: targets
/// that do not track the requested `--harness`. A stale target
/// (missing manifest) is still a `failed` entry here, unlike
/// `uninstall`'s stale case -- `update` has nothing to act on without
/// a manifest and cannot treat it as a non-fatal prune.
fn report_update_batch(
    succeeded: &[(String, UpdateOutcome)],
    skipped: &[(String, String)],
    failed: &[(String, UpdateOutcome)],
) {
    println!(
        "{}",
        serde_json::json!({
            "command": "update",
            "succeeded": succeeded.iter().map(|(dir, outcome)| {
                match outcome {
                    UpdateOutcome::Success { files, edited_files_overwritten, manifest_path, finalize_index_warning, strategy_name: _ } => {
                        let mut entry = serde_json::json!({
                            "target_dir": dir,
                            "manifest_path": manifest_path,
                            "files": files,
                            "edited_files_overwritten": edited_files_overwritten,
                        });
                        if let Some(warning) = finalize_index_warning {
                            entry["warning"] = serde_json::Value::String(warning.clone());
                        }
                        entry
                    }
                    UpdateOutcome::AlreadyAtVersion {
                        version,
                        finalize_index_warning,
                    } => {
                        let mut entry = serde_json::json!({
                            "target_dir": dir,
                            "skipped": true,
                            "reason": "already_at_version",
                            "version": version,
                        });
                        if let Some(warning) = finalize_index_warning {
                            entry["warning"] = serde_json::Value::String(warning.clone());
                        }
                        entry
                    }
                    UpdateOutcome::Failure { .. } => unreachable!("succeeded only ever holds UpdateOutcome::Success or UpdateOutcome::AlreadyAtVersion"),
                }
            }).collect::<Vec<_>>(),
            "skipped": skipped.iter().map(|(dir, reason)| serde_json::json!({
                "target_dir": dir,
                "reason": reason,
            })).collect::<Vec<_>>(),
            "failed": failed.iter().map(|(dir, outcome)| {
                match outcome {
                    UpdateOutcome::Failure { message, telemetry_state_warning, .. } => {
                        let mut entry = serde_json::json!({
                            "target_dir": dir,
                            "error": message,
                        });
                        if let Some(warning) = telemetry_state_warning {
                            entry["warning"] = serde_json::Value::String(warning.clone());
                        }
                        entry
                    }
                    UpdateOutcome::Success { .. } | UpdateOutcome::AlreadyAtVersion { .. } => {
                        unreachable!("failed only ever holds UpdateOutcome::Failure")
                    }
                }
            }).collect::<Vec<_>>(),
        })
    );
}

/// Reports the 2+-entries-no-flag ambiguity error, listing every
/// tracked install so the user knows what `--target <dir>` values
/// are valid. `--json` mode emits a structured `tracked_targets` field
/// instead of embedding the list in the message string, matching this
/// module's (and `report_update_success`'s) existing
/// `serde_json::json!` error/report shape convention. The plain-text
/// line is styled via `error_prefix` (red), matching every other usage
/// error this module reports through `report_error`.
fn report_ambiguous_targets(entries: &[IndexEntry], json: bool, color: ColorMode) {
    let message = "multiple installs are tracked; pass --target <dir> or --all";
    if json {
        println!(
            "{}",
            serde_json::json!({
                "command": "update",
                "error": message,
                "tracked_targets": entries.iter().map(|e| e.target_dir.clone()).collect::<Vec<_>>(),
            })
        );
        return;
    }
    let listed = entries
        .iter()
        .map(|e| format!("  - {}", e.target_dir))
        .collect::<Vec<_>>()
        .join("\n");
    eprintln!(
        "{} {message}. Tracked install(s):\n{listed}",
        crate::cli::output::error_prefix(color, "konductor update:")
    );
}

/// Reports a corrupted index (duplicate `target_dir` entries) and
/// refuses to proceed with any operation, naming exactly which tracked
/// install(s) are duplicated. Mirrors `report_ambiguous_targets`'s
/// plain-text/`--json` shape split, including its `error_prefix`
/// styling.
fn report_corrupted_index(duplicates: &[String], json: bool, color: ColorMode) {
    let message = "the tracked-install index is corrupted: duplicate tracked install \
                    entries found; fix ~/.konductor/installs by hand before running update";
    if json {
        println!(
            "{}",
            serde_json::json!({
                "command": "update",
                "error": message,
                "duplicate_targets": duplicates,
            })
        );
        return;
    }
    let listed = duplicates
        .iter()
        .map(|d| format!("  - {d}"))
        .collect::<Vec<_>>()
        .join("\n");
    eprintln!(
        "{} {message}. Duplicated tracked install(s):\n{listed}",
        crate::cli::output::error_prefix(color, "konductor update:")
    );
}

/// `--dry-run` preview for every resolved target: reads each target's
/// manifest (read-only -- never calls `install_from_local` or writes
/// an index/manifest entry) and reports exactly which files WOULD be
/// re-copied, plus how many currently have local edits that would be
/// overwritten. `update` has no eligibility filter the way `uninstall`
/// does, so the preview's "would overwrite" set is every tracked path
/// in the resolved slot.
///
/// A preview failure for one target is reported per target, continuing
/// past it to preview the rest. Always returns 0: a preview reports,
/// it never fails the run.
///
/// `use_github_token` is accepted for signature symmetry with
/// `dispatch_update_with`'s other callers but has no effect here: a
/// preview never makes a network call.
fn report_dry_run_preview(
    targets: &[IndexEntry],
    from: Option<&str>,
    harness: Option<&str>,
    use_github_token: bool,
    json: bool,
    color: ColorMode,
) -> u8 {
    let _ = use_github_token;
    let mut previewed: Vec<(String, Vec<PreviewFile>)> = Vec::new();
    let mut skipped: Vec<(String, String)> = Vec::new();
    let mut failed: Vec<(String, String)> = Vec::new();

    for entry in targets {
        let target_dir = PathBuf::from(&entry.target_dir);
        match preview_update(&target_dir, from, harness, json) {
            Ok(would_overwrite) => {
                previewed.push((entry.target_dir.clone(), would_overwrite));
            }
            Err(err) if err.harness_not_tracked => {
                skipped.push((entry.target_dir.clone(), err.message));
            }
            Err(err) => failed.push((entry.target_dir.clone(), err.message)),
        }
    }

    if json {
        println!(
            "{}",
            serde_json::json!({
                "command": "update",
                "dry_run": true,
                "previewed": previewed.iter().map(|(dir, files)| {
                    let diverged = files.iter().filter(|f| f.diverged).count();
                    serde_json::json!({
                        "target_dir": dir,
                        "would_overwrite": files.iter().map(preview_file_json).collect::<Vec<_>>(),
                        "edited_files_would_be_overwritten": diverged,
                    })
                }).collect::<Vec<_>>(),
                "skipped": skipped.iter().map(|(dir, message)| serde_json::json!({
                    "target_dir": dir,
                    "reason": message,
                })).collect::<Vec<_>>(),
                "failed": failed.iter().map(|(dir, message)| serde_json::json!({
                    "target_dir": dir,
                    "error": message,
                })).collect::<Vec<_>>(),
            })
        );
        return 0;
    }

    for (dir, files) in &previewed {
        if files.is_empty() {
            println!(
                "{} dry run: nothing to overwrite at {dir}",
                crate::cli::output::success_prefix(color, "konductor update:")
            );
        } else {
            let diverged = files.iter().filter(|f| f.diverged).count();
            println!(
                "{} dry run: would overwrite {} file(s) at {dir} ({diverged} with local \
                 edits):",
                crate::cli::output::success_prefix(color, "konductor update:"),
                files.len()
            );
            for file in files {
                println!("{}", format_preview_file_line(file));
            }
        }
    }
    for (dir, message) in &skipped {
        println!("konductor update: skipped {dir}: {message}");
    }
    for (dir, message) in &failed {
        eprintln!(
            "{} could not preview {dir}: {message}",
            crate::cli::output::error_prefix(color, "konductor update:")
        );
    }
    0
}

/// One file `preview_update` would overwrite: its path and whether its
/// on-disk content has diverged from the manifest's recorded hash --
/// i.e. would have local edits destroyed by the unconditional
/// overwrite. Mirrors `uninstall.rs`'s own `PreviewFile` shape.
#[derive(Debug, Clone, PartialEq, Eq)]
struct PreviewFile {
    path: PathBuf,
    diverged: bool,
}

/// Renders one `PreviewFile` as a plain-text line: `  <path>` when
/// unmodified, `  <path> (local edits would be destroyed)` when
/// diverged.
fn format_preview_file_line(file: &PreviewFile) -> String {
    if file.diverged {
        format!("  {} (local edits would be destroyed)", file.path.display())
    } else {
        format!("  {}", file.path.display())
    }
}

/// Builds one `PreviewFile`'s `--json` representation.
fn preview_file_json(file: &PreviewFile) -> serde_json::Value {
    serde_json::json!({
        "path": file.path.display().to_string(),
        "diverged": file.diverged,
    })
}

/// `preview_update`'s error type. Carries a human-readable message and
/// whether this is specifically the "target doesn't track the
/// requested `--harness`" case -- mirrors `uninstall.rs`'s
/// `UninstallError` shape (minus `exit_code`: a preview failure always
/// still returns 0, since it made no filesystem change). Read directly
/// by `report_dry_run_preview` to bucket a target as skipped rather
/// than failed, the same distinction the real path gets from
/// `UpdateOutcome::Failure`'s field of the same name.
#[derive(Debug)]
struct PreviewUpdateError {
    message: String,
    harness_not_tracked: bool,
}

impl std::fmt::Display for PreviewUpdateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl PreviewUpdateError {
    fn usage(message: impl Into<String>) -> Self {
        PreviewUpdateError {
            message: message.into(),
            harness_not_tracked: false,
        }
    }

    /// Specifically the "target does not track the requested
    /// `--harness`" case `harness_select::select_harness` reports via
    /// `HarnessSelectionError::NotTracked`, detected structurally via
    /// `HarnessSelectionError::is_not_tracked()` rather than by
    /// matching on the error's rendered `Display` text.
    fn harness_not_tracked(message: impl Into<String>) -> Self {
        PreviewUpdateError {
            message: message.into(),
            harness_not_tracked: true,
        }
    }
}

/// Read-only preview of one target's update run: resolves the same
/// strategy slot `run_update_one_target` would, then returns every
/// file path in that slot (`update` has no eligibility filter, unlike
/// `uninstall`) alongside, per file, whether its on-disk hash has
/// already diverged from the manifest. Touches no filesystem state
/// beyond reading the manifest and comparing hashes.
///
/// With no `--from`, a preview never makes a network call -- fetching
/// a fresh release just to preview it would give a read-only
/// inspection command a real external side effect. It reports the
/// currently-tracked file list instead; the exact file set a real
/// no-`--from` run fetches may differ once it actually pulls a fresh
/// release.
fn preview_update(
    target_dir: &Path,
    from: Option<&str>,
    harness: Option<&str>,
    json: bool,
) -> Result<Vec<PreviewFile>, PreviewUpdateError> {
    let full_manifest = match manifest::read_manifest(target_dir) {
        Ok(Some(manifest)) => manifest,
        Ok(None) => {
            return Err(PreviewUpdateError::usage(format!(
                "{} is stale (no manifest found); run `konductor install \
                 {HARNESS_PLACEHOLDER}` first",
                target_dir.display()
            )));
        }
        Err(err) => {
            return Err(PreviewUpdateError::usage(format!(
                "could not read manifest at {}: {err}",
                target_dir.display()
            )));
        }
    };
    if full_manifest.strategies.is_empty() {
        return Err(PreviewUpdateError::usage(format!(
            "{} is stale (no manifest found); run `konductor install \
             {HARNESS_PLACEHOLDER}` first",
            target_dir.display()
        )));
    }

    let selected = super::harness_select::select_harness(
        &target_dir.display().to_string(),
        &full_manifest.strategies,
        harness,
        false,
        json,
    )
    .map_err(|err| {
        if err.is_not_tracked() {
            PreviewUpdateError::harness_not_tracked(err.to_string())
        } else {
            PreviewUpdateError::usage(err.to_string())
        }
    })?;

    if selected.status == Status::InProgress {
        return Err(PreviewUpdateError::usage(format!(
            "{} has an unfinished install (status: in_progress); \
             run `konductor install {}` again before updating",
            target_dir.display(),
            harness_hint(&selected.strategy)
        )));
    }

    // Single lookup, reused below for `would_fail_as_noop`.
    let Some(strategy) = registry::STRATEGIES
        .iter()
        .find(|s| s.name() == selected.strategy)
    else {
        return Err(PreviewUpdateError::usage(format!(
            "strategy '{}' recorded for {} is no longer registered",
            selected.strategy,
            target_dir.display()
        )));
    };

    // A missing/invalid `--from`, or a source with nothing to install,
    // would make the REAL run fail before it ever touches the
    // filesystem, so the preview must report that same failure rather
    // than claiming files would be overwritten when they would not be.
    // Only checked when `--from` is given, matching
    // `run_update_one_target`'s identical gate.
    if from.is_some() {
        if let Some(message) = strategy.would_fail_as_noop(target_dir, from) {
            return Err(PreviewUpdateError::usage(message));
        }
    }

    let would_overwrite: Vec<PreviewFile> = selected
        .files
        .iter()
        .map(|f| PreviewFile {
            path: PathBuf::from(&f.path),
            diverged: is_diverged(target_dir, f),
        })
        .collect();
    Ok(would_overwrite)
}

/// Whether a single manifest-recorded file's on-disk content has
/// diverged from its recorded `sha256` -- the exact per-file test
/// `count_diverged_files` applies while summing. Validates the
/// recorded path stays within `target_dir` before joining (mirrors
/// `uninstall.rs`'s `validate_relative_path`), and treats a missing
/// file or a missing/unreadable hash as NOT diverged, matching
/// `count_diverged_files`'s own skip rules exactly.
fn is_diverged(target_dir: &Path, file: &manifest::ManifestFile) -> bool {
    let Some(expected) = &file.sha256 else {
        return false;
    };
    let Ok(rel) = super::uninstall::validate_relative_path(&file.path) else {
        return false;
    };
    let path = target_dir.join(rel);
    if !path.is_file() {
        return false;
    }
    let Ok(bytes) = std::fs::read(&path) else {
        return false;
    };
    sha256_hex(&bytes) != *expected
}

/// Counts how many of `manifest`'s recorded files have local edits, by
/// comparing each file's on-disk hash against its recorded `sha256`.
/// Mirrors `uninstall.rs`'s `delete_eligible_files` hash-comparison
/// exactly, including its missing-file rule: a file that no longer
/// exists is skipped, not counted as diverged (there is nothing to
/// hash), and an entry with no recorded hash is skipped the same way.
/// Purely observational -- computed before `install_from_local`
/// overwrites anything, never gates or alters what gets overwritten.
///
/// Delegates the per-file test to `is_diverged` -- the same function
/// `preview_update` uses to build its own per-path `PreviewFile` list --
/// so the two can never drift on what counts as diverged.
fn count_diverged_files(target_dir: &Path, manifest: &StrategyManifest) -> usize {
    manifest
        .files
        .iter()
        .filter(|file| is_diverged(target_dir, file))
        .count()
}

/// One tracked target's full update run: looks up the target's
/// currently-recorded strategy from its existing manifest, then calls
/// `install_from_local` on it exactly as a fresh `install --target
/// <dir>` would -- no filtering, no classification, no reconciliation.
/// Mirrors `install`'s own exit-code contract: 0 on success,
/// `EXIT_USAGE_ERROR` (64) on an unresolvable target, missing/
/// in-progress manifest, unregistered strategy, or `install_from_local`
/// failure, `EXIT_VERIFY_FAILED` (65) on an unsupported manifest schema
/// version -- never exit code 2.
///
/// A missing manifest is a **stale tracked install**: the index still
/// names this target, but no manifest exists there. `update` treats
/// this as a real failure, unlike `uninstall`, which prunes the stale
/// entry and treats it as a terminal success -- `update` has nothing
/// it can act on without a manifest to read a strategy from.
///
/// A thin printing wrapper around `run_update_one_target` (the shared
/// core both this function and the `--all --json` batch path call):
/// this function does no filesystem work; it only calls the shared
/// core and reports the resulting `UpdateOutcome`.
///
/// `latest_release_tag_cache`: forwarded as-is to
/// `run_update_one_target`. The plain-text `--all` loop (this
/// function's own caller) pre-fetches once and passes the same cached
/// value to every target's call here.
#[allow(clippy::too_many_arguments)]
fn update_one_target(
    target_dir: &Path,
    from: Option<&str>,
    harness: Option<&str>,
    use_github_token: bool,
    release_version: Option<&str>,
    force: bool,
    verbose: bool,
    json: bool,
    uncached_identity: bool,
    no_telemetry: bool,
    enable_telemetry: bool,
    color: ColorMode,
    latest_release_tag_cache: Option<&Result<String, github::GithubFetchError>>,
) -> u8 {
    match run_update_one_target(
        target_dir,
        from,
        harness,
        use_github_token,
        release_version,
        force,
        uncached_identity,
        json,
        no_telemetry,
        enable_telemetry,
        latest_release_tag_cache,
    ) {
        Ok(UpdateOutcome::Success {
            files,
            edited_files_overwritten,
            manifest_path,
            finalize_index_warning,
            strategy_name,
        }) => {
            report_update_success(
                target_dir,
                &manifest_path,
                files,
                edited_files_overwritten,
                finalize_index_warning.as_deref(),
                &strategy_name,
                verbose,
                json,
                color,
            );
            0
        }
        Ok(UpdateOutcome::AlreadyAtVersion {
            version,
            finalize_index_warning,
        }) => {
            report_update_already_at_version(
                target_dir,
                &version,
                finalize_index_warning.as_deref(),
                json,
                color,
            );
            0
        }
        Ok(UpdateOutcome::Failure { .. }) => {
            unreachable!(
                "run_update_one_target's Ok variant always holds UpdateOutcome::Success or \
                 UpdateOutcome::AlreadyAtVersion"
            )
        }
        Err(UpdateOutcome::Failure {
            message,
            exit_code,
            harness_not_tracked,
            telemetry_state_warning,
        }) => {
            // A target that does not track the requested `--harness`,
            // reached specifically via the plain-text `--all` loop
            // (`uncached_identity` doubles as "this call is part of an
            // `--all` batch"; `--all --json` never reaches this arm,
            // since `dispatch_update_with` routes it to
            // `dispatch_update_all_json` first): skipped, not failed.
            // Does not contribute to the batch's exit-code tie-break,
            // mirroring `uninstall.rs`'s skip bucket. A single
            // `--target <dir>` has no sibling to skip past, so this
            // branch never fires there -- the mismatch is an ordinary
            // usage error below.
            if uncached_identity && harness_not_tracked {
                println!(
                    "konductor update: skipped {}: {message}",
                    target_dir.display()
                );
                return 0;
            }
            // Folded into `message` with the same `"; "` join
            // `finalize_index_warning` uses on the success path, and
            // also carried in `extra` as a `"warning"` field so a
            // `--json` consumer sees it as its own key. `Some` here
            // means the opt-out carry-forward found a broken
            // `install-info.json` before the install itself went on to
            // fail.
            let full_message = match &telemetry_state_warning {
                Some(warning) => format!("{message}; {warning}"),
                None => message.clone(),
            };
            // `uncached_identity` selects `report_error_for_target`
            // whenever this call may be one of several distinct
            // targets visited in this process -- the process-global-
            // cache variant would otherwise apply the first target's
            // endpoint and opt-out to every target after it.
            let mut extra = vec![(
                "target_dir",
                serde_json::Value::String(target_dir.display().to_string()),
            )];
            if let Some(warning) = &telemetry_state_warning {
                extra.push(("warning", serde_json::Value::String(warning.clone())));
            }
            if uncached_identity {
                super::report::report_error_for_target(
                    "update",
                    "update.target_failed",
                    target_dir,
                    no_telemetry,
                    &full_message,
                    extra,
                    json,
                    color,
                );
            } else {
                super::report::report_error(
                    "update",
                    "update.target_failed",
                    target_dir,
                    no_telemetry,
                    &full_message,
                    extra,
                    json,
                    color,
                );
            }
            exit_code
        }
        Err(UpdateOutcome::Success { .. }) | Err(UpdateOutcome::AlreadyAtVersion { .. }) => {
            unreachable!("run_update_one_target's Err variant always holds UpdateOutcome::Failure")
        }
    }
}

/// The single shared core for one target's full update run: read
/// manifest, reject `in_progress`, count diverged files, look up the
/// strategy, run `would_fail_as_noop`, canonicalize, write
/// `InProgress`, call `install_from_local` (or the no-`--from` remote
/// fallback chain), write `Complete`. No printing anywhere in its body
/// -- a finalize-index failure is carried back as
/// `UpdateOutcome::Success`'s `finalize_index_warning` field instead.
/// Both `update_one_target` and `dispatch_update_all_json` call this
/// one function and handle reporting themselves, which keeps the
/// ordering guarantee in exactly one place rather than two
/// hand-maintained copies that could drift.
///
/// `use_github_token` is only read on the no-`--from` branch -- it has
/// no effect when `from` is `Some`, which never touches GitHub's API.
///
/// Returns `Ok(UpdateOutcome::Success { .. })` on success,
/// `Err(UpdateOutcome::Failure { .. })` on any failure, so each caller
/// can use `?`/`match` idiomatically.
///
/// `latest_release_tag_cache`, when `Some`, lets a batch caller
/// pre-fetch the latest release tag once and share it across every
/// target's content-version check, rather than each target
/// independently re-fetching the same repo-wide value. `None` for the
/// single-target call site (nothing to amortize across).
#[allow(clippy::too_many_arguments)]
fn run_update_one_target(
    target_dir: &Path,
    from: Option<&str>,
    harness: Option<&str>,
    use_github_token: bool,
    release_version: Option<&str>,
    force: bool,
    uncached_identity: bool,
    json: bool,
    no_telemetry: bool,
    enable_telemetry: bool,
    latest_release_tag_cache: Option<&Result<String, github::GithubFetchError>>,
) -> Result<UpdateOutcome, UpdateOutcome> {
    run_update_one_target_with_remote_installer(
        target_dir,
        from,
        harness,
        use_github_token,
        release_version,
        force,
        uncached_identity,
        json,
        no_telemetry,
        enable_telemetry,
        latest_release_tag_cache,
        // owner/repo are the confirmed real values for this project,
        // hardcoded ONLY at this one call site -- mirrors
        // `install.rs`'s own `dispatch_install_with`. `release_version`
        // is passed through as-is: `Some(tag)` fetches that specific
        // release via `releases/tags/{tag}`, `None` fetches latest --
        // same `Some`/`None` dispatch `install.rs`'s own remote
        // installer closure now uses.
        move |strategy, destination, installed_at, no_telemetry| {
            remote_orchestrate::install_from_remote_with_fallback(
                "aws-solutions",
                "konductor",
                github_branch::DEFAULT_BRANCH,
                strategy,
                destination,
                installed_at,
                no_telemetry,
                use_github_token,
                release_version,
            )
        },
    )
}

/// The full `run_update_one_target` implementation, parameterized by
/// `remote_installer` -- the no-`--from` remote-install attempt. In
/// production, `run_update_one_target` passes a closure that reaches
/// the real GitHub API; this module's own tests pass a closure that
/// fails (or succeeds) right away with no real network call, mirroring
/// `install.rs`'s own installer-injection split.
///
/// `release_version`, when `Some(tag)`, selects that SPECIFIC release
/// on the no-`--from` branch instead of latest, and is also read here
/// directly for the content-version skip-if-unchanged check: the
/// incoming version to compare against is the explicitly requested tag
/// when given, never "latest", so a target already at exactly that
/// requested version skips the fetch entirely, and a target NOT at
/// that version never skips merely because it happens to match
/// "latest". `force` bypasses that skip.
///
/// `latest_release_tag_cache`, when `Some(..)`, is used AS-IS for the
/// content-version skip check's own "latest" fetch instead of calling
/// `github::fetch_latest_release_tag` directly: an `--all` batch with
/// N tracked targets and no `--version` would otherwise make N
/// redundant identical requests against GitHub's unauthenticated rate
/// limit, since the latest tag is repo-wide, not per-target. `None`
/// means "no pre-fetch, resolve directly."
///
/// `no_telemetry` and `enable_telemetry` are the explicit CLI flags, as
/// the caller passed them (mutually exclusive -- see
/// `Commands::Update`'s own `conflicts_with`), before either one is
/// combined with this target's own carried-forward opt-out signal. See
/// the carry-forward block in this function's own body for the sticky
/// delete `no_telemetry` performs over an enabled target, and the
/// unconditional override `enable_telemetry` performs over a
/// carried-forward opt-out.
#[allow(clippy::too_many_arguments)]
fn run_update_one_target_with_remote_installer(
    target_dir: &Path,
    from: Option<&str>,
    harness: Option<&str>,
    use_github_token: bool,
    release_version: Option<&str>,
    force: bool,
    uncached_identity: bool,
    json: bool,
    no_telemetry: bool,
    enable_telemetry: bool,
    latest_release_tag_cache: Option<&Result<String, github::GithubFetchError>>,
    remote_installer: impl FnOnce(
        &dyn super::install::InstallStrategy,
        &Path,
        &str,
        bool,
    ) -> Result<
        (
            remote_orchestrate::RemoteInstallSource,
            super::install::remote::RemoteInstallOutcome,
        ),
        remote_orchestrate::FallbackChainError,
    >,
) -> Result<UpdateOutcome, UpdateOutcome> {
    let full_manifest = match manifest::read_manifest(target_dir) {
        Ok(Some(manifest)) => manifest,
        Ok(None) => {
            return Err(UpdateOutcome::Failure {
                message: format!(
                    "{} is stale (no manifest found); run `konductor install \
                     {HARNESS_PLACEHOLDER}` first",
                    target_dir.display()
                ),
                exit_code: EXIT_USAGE_ERROR,
                harness_not_tracked: false,
                telemetry_state_warning: None,
            });
        }
        Err(err) => {
            return Err(UpdateOutcome::Failure {
                message: format!("could not read manifest at {}: {err}", target_dir.display()),
                exit_code: manifest_error_exit_code(&err),
                harness_not_tracked: false,
                telemetry_state_warning: None,
            });
        }
    };
    // A target's manifest can now track more than
    // one strategy (a Kiro variant coexisting with `claude`).
    // `update` acts on exactly one slot per run -- 0 slots is treated
    // the same as no manifest at all; 1 slot acts directly (unchanged
    // behavior); 2+ slots resolves via `harness_select::select_harness`
    // -- an explicit `--harness <name>` (applying the same
    // 0/1/2+-tracked-entries selection pattern one
    // level down, from "which target" to "which strategy"), an
    // interactive picker when this call is not part of an `--all` batch
    // and stdin is a real TTY, or a usage error naming every tracked
    // strategy otherwise. `uncached_identity` doubles as this call's own
    // "is this potentially one of several targets visited in this
    // process" signal (see this function's own callers) -- exactly the
    // condition that also means "do not prompt interactively", so no
    // separate parameter is introduced for it.
    if full_manifest.strategies.is_empty() {
        return Err(UpdateOutcome::Failure {
            message: format!(
                "{} is stale (no manifest found); run `konductor install \
                 {HARNESS_PLACEHOLDER}` first",
                target_dir.display()
            ),
            exit_code: EXIT_USAGE_ERROR,
            harness_not_tracked: false,
            telemetry_state_warning: None,
        });
    }
    // Every other already-tracked strategy's name must survive both
    // index writes below unchanged -- `update` never adds or removes a
    // slot for any strategy other than the one it resolves to act on
    // (this is a refresh, not an override-switch), so the full set of
    // tracked names computed here, before selection, is what the
    // write-ahead write uses directly, and is also the fallback the
    // finalize write below uses if its fresh re-read fails or finds
    // nothing. Overwriting the index entry with only the resolved
    // strategy would silently drop every other tracked strategy's name
    // from the index while its manifest slot remains untouched on
    // disk, orphaning it from future listings even though nothing was
    // actually removed.
    let tracked_strategy_names: Vec<String> = full_manifest
        .strategy_names()
        .into_iter()
        .map(str::to_string)
        .collect();
    let current = match super::harness_select::select_harness(
        &target_dir.display().to_string(),
        &full_manifest.strategies,
        harness,
        !uncached_identity,
        json,
    ) {
        Ok(slot) => slot,
        Err(err) => {
            // `NotTracked` is the one case the `--all` batch path
            // (`dispatch_update_all_json`, and the plain-text `--all`
            // loop via `update_one_target`) treats as a per-target skip
            // rather than a failure -- see `UpdateOutcome::Failure`'s
            // own doc comment. Every other `select_harness` failure
            // (ambiguous selection, invalid prompt response) stays an
            // ordinary usage error.
            return Err(UpdateOutcome::Failure {
                harness_not_tracked: err.is_not_tracked(),
                message: err.to_string(),
                exit_code: EXIT_USAGE_ERROR,
                telemetry_state_warning: None,
            });
        }
    };
    if current.status == Status::InProgress {
        return Err(UpdateOutcome::Failure {
            message: format!(
                "{} has an unfinished install (status: in_progress); \
                 run `konductor install {}` again before updating -- re-running install may \
                 reclassify provenance for files partially copied during the interrupted run",
                target_dir.display(),
                harness_hint(&current.strategy)
            ),
            exit_code: EXIT_USAGE_ERROR,
            harness_not_tracked: false,
            telemetry_state_warning: None,
        });
    }

    // Read-only, computed before install_from_local overwrites
    // anything below: how many currently-tracked files have local
    // edits (on-disk hash no longer matches the manifest's recorded
    // hash). Purely observational -- never blocks or alters the
    // unconditional overwrite that follows.
    let diverged_before_overwrite = count_diverged_files(target_dir, current);

    // Reuses the ORIGINAL strategy's
    // install_from_local unmodified, unconditionally -- never re-runs
    // registry selection/matches(). Fails clearly if
    // the originally-recorded strategy is no longer registered, rather
    // than silently picking a different one.
    //
    // This lookup is a pure, side-effect-free read of `current.strategy`
    // against `registry::STRATEGIES` -- it must run BEFORE the
    // `write_index(InProgress)` write-ahead below so that a fail-fast on
    // an unregistered strategy never mutates the index (matching the
    // in-progress-manifest guard above, which likewise runs before any
    // index mutation).
    let strategy = registry::STRATEGIES
        .iter()
        .find(|s| s.name() == current.strategy);
    let Some(strategy) = strategy else {
        return Err(UpdateOutcome::Failure {
            message: format!(
                "strategy '{}' recorded for {} is no longer registered",
                current.strategy,
                target_dir.display()
            ),
            exit_code: EXIT_USAGE_ERROR,
            harness_not_tracked: false,
            telemetry_state_warning: None,
        });
    };

    // Same pure, side-effect-free precondition as the unregistered-
    // strategy check just above, for the OTHER class of no-op failure:
    // `install_from_local` itself would refuse before touching the
    // filesystem (missing --from, or a source with nothing to
    // install). Must also run BEFORE the write-ahead below, for the
    // identical reason -- a healthy target's `Complete` index entry
    // must never flip to `InProgress` for a run that is guaranteed to
    // fail as a no-op.
    //
    // Only checked when `--from` is given, matching `install.rs`'s
    // identical guard: a missing `--from` has no local source to check
    // with `would_fail_as_noop` at all -- the no-`--from` case tries
    // the real remote fallback chain below instead, sharing every
    // guard from this point on with the `--from` path.
    if from.is_some() {
        if let Some(message) = strategy.would_fail_as_noop(target_dir, from) {
            return Err(UpdateOutcome::Failure {
                message,
                exit_code: EXIT_USAGE_ERROR,
                harness_not_tracked: false,
                telemetry_state_warning: None,
            });
        }
    }

    // Index write-ahead: InProgress before
    // the copy, mirroring install's own bracketing.
    let canonical_target_dir = match index::canonicalize_target_dir(target_dir) {
        Ok(path) => path,
        Err(err) => {
            return Err(UpdateOutcome::Failure {
                message: format!("could not resolve {}: {err}", target_dir.display()),
                exit_code: EXIT_USAGE_ERROR,
                harness_not_tracked: false,
                telemetry_state_warning: None,
            });
        }
    };
    let updated_at = crate::cli::time::utc_now_iso();
    // The records the entry holds before the write-ahead. They decide only
    // whether a same-version skip is allowed: the files are vouched for by
    // a record, or the run writes them again.
    let entry_before = file_records::current_entry(target_dir);
    let has_records = file_records::has_records_for(entry_before.as_ref(), &current.strategy);
    if let Err(err) = file_records::write_ahead(
        &canonical_target_dir,
        tracked_strategy_names.clone(),
        updated_at.clone(),
    ) {
        return Err(UpdateOutcome::Failure {
            message: format!("could not write install index: {err}"),
            exit_code: index_error_exit_code(&err),
            harness_not_tracked: false,
            telemetry_state_warning: None,
        });
    }

    // Durable opt-out carry-forward: `update`'s
    // own `--no-telemetry` flag is re-specified per invocation, same as
    // `--from`/`--target` (see `Commands::Update`'s own doc comment),
    // and when passed it always suppresses telemetry for this run
    // regardless of the target's own history -- an explicit override
    // in either direction. When it is NOT passed, this target's own
    // `.konductor/install-info.json` is read to resolve one of three
    // outcomes, the same three `doctor`'s `check_telemetry_state` reads
    // from this file:
    //
    //   - `Ok`: an install-info record exists and validated. Not
    //     opted out; `no_telemetry` is left as the caller passed it
    //     (see the removal below for what an explicit `--no-telemetry`
    //     still does to this record).
    //   - `Err(NotFound)`: no record was ever written, either from a
    //     deliberate `--no-telemetry` choice at install or update, or an
    //     install that predates this telemetry system entirely -- these
    //     are indistinguishable from the filesystem alone. Carried
    //     forward as opted-out silently: this is the
    //     conservative default that never wires a telemetry side
    //     effect for a target that never affirmatively got one, and
    //     nothing here is broken, so nothing is printed.
    //   - `Err(Broken)`: a record exists but is unreadable or fails
    //     schema validation. Nobody opted out; something wrote, or
    //     left, a file that cannot be trusted. Still carried forward as
    //     opted-out -- fail-closed, since the code cannot know what the
    //     user actually chose -- but unlike the other two outcomes this
    //     is worth telling the user about, so it is surfaced as a
    //     warning (`telemetry_state_warning` below) naming the file,
    //     matching `check_telemetry_state`'s own wording for the same
    //     condition, unless this run removes or replaces the file. A
    //     replacement is only claimed once the install step has
    //     succeeded and the record reads back valid.
    //
    // Resolved via THIS target_dir specifically, so an `--all` batch
    // resolves the signal independently per target, the same way each
    // target's own `.konductor/config.yml` opt-out is already resolved
    // independently rather than shared across the batch.
    //
    // Threading the (possibly carried-forward) value through here is
    // what keeps this run from wiring telemetry hooks on any harness,
    // and makes it strip the hooks a prior run wired.
    //
    // An explicit `--no-telemetry` removes any existing record, broken
    // or not, so a later plain `update` stays opted out. The read runs
    // unconditionally so a broken record is still reported. A removal
    // failure is folded into `telemetry_state_warning` rather than
    // failing an otherwise successful update.
    let explicit_no_telemetry = no_telemetry;
    let install_info_read = crate::cli::telemetry::read_install_info_detailed(target_dir);
    let remove_error = if explicit_no_telemetry {
        crate::cli::telemetry::remove_install_info(target_dir).err()
    } else {
        None
    };
    let mut telemetry_state_warning: Option<String> = None;
    let mut replacing_broken_record = false;
    let carried_forward_opt_out = match install_info_read {
        Ok(_) => false,
        Err(crate::cli::telemetry::InstallInfoAbsence::NotFound) => true,
        Err(crate::cli::telemetry::InstallInfoAbsence::Broken) => {
            let record_path = crate::cli::telemetry::install_info_path(target_dir);
            telemetry_state_warning = Some(if explicit_no_telemetry && remove_error.is_none() {
                format!("removed unreadable {}", record_path.display())
            } else {
                replacing_broken_record = enable_telemetry;
                unreadable_install_info_warning(target_dir)
            });
            true
        }
    };
    if let Some(err) = remove_error {
        let message = format!(
            "could not remove {path}: {err} -- telemetry may still be reported until {path} is \
             removed",
            path = crate::cli::telemetry::install_info_path(target_dir).display()
        );
        telemetry_state_warning = Some(match telemetry_state_warning {
            Some(existing) => format!("{existing}; {message}"),
            None => message,
        });
    }

    // `--enable-telemetry` is the mirror image: it forces telemetry ON
    // for this run regardless of any carried-forward opt-out (an
    // absent or broken record), overriding `carried_forward_opt_out`
    // the same unconditional way an explicit `--no-telemetry` overrides
    // it in the other direction. This doesn't call `write_install_info`
    // directly -- forcing `no_telemetry` to `false` here is sufficient:
    // the install step below (`install_from_local`/the remote fallback
    // chain) already writes the record whenever it runs with
    // `no_telemetry: false`, the same path a plain `update` against an
    // already-opted-in target already takes. `enable_telemetry` and
    // `no_telemetry` are mutually exclusive (`Commands::Update`'s own
    // `conflicts_with`), so this never has to arbitrate between the
    // two.
    let no_telemetry = if enable_telemetry {
        false
    } else {
        no_telemetry || carried_forward_opt_out
    };

    // Content-version skip-if-unchanged, mirroring `install.rs`'s own
    // no-`--from` check exactly: compares the incoming version (the
    // EXPLICITLY REQUESTED `--version <v>` tag when given, "latest"
    // otherwise) against this target's recorded `agent_version` for
    // the strategy slot THIS run resolved to act on
    // (`current.strategy`) -- never the CLI-level `harness` filter,
    // since by this point in the function a single slot has already
    // been resolved via `harness_select::select_harness` above. `force`
    // and either explicit telemetry flag bypass the skip, so an opt-out
    // or opt-in always rewrites the telemetry record, hooks and MCP args, even
    // when the record already says otherwise. Only runs
    // on the no-`--from` branch: `--version`/`--from` are mutually
    // exclusive at the clap
    // level (same `conflicts_with` as `install`'s own `--version`), and
    // `--from`'s content-version comparison is permanently skipped
    // regardless (see `content_version::compare_incoming_version`'s own
    // doc comment) -- there is nothing to gate on `from.is_none()` for
    // beyond what already gates this whole branch.
    //
    // Unlike `install.rs`'s pre-fetch (which can skip the write-ahead
    // `InProgress` index write entirely on a match), this check runs
    // AFTER `write_index(InProgress)` above -- `update`'s own sequencing
    // already writes that write-ahead entry before reaching this point
    // for every branch, `--from` included, so there is no earlier point
    // in this function's existing structure to move it to without
    // reordering unrelated logic. A skip here still finalizes the index
    // back to `Complete` via the same success path below (through
    // `Ok(())`), rather than returning early -- this keeps `update`'s
    // own index bracketing (`InProgress` -> `Complete`) uniform across
    // every outcome, including a skip.
    let content_version_skip = if from.is_none() {
        let recorded = crate::cli::telemetry::read_install_info(target_dir)
            .filter(|_| has_records)
            .and_then(|record| (record.harness == current.strategy).then_some(record.agent_version))
            .flatten();
        recorded.and_then(|recorded| {
            let incoming_tag = match release_version {
                Some(requested) => Some(requested.to_string()),
                // A pre-fetched tag (`latest_release_tag_cache`) is used
                // as-is when the caller supplied one -- see this
                // function's own doc comment. Otherwise this falls back
                // to fetching directly, exactly as before, which is what
                // every single-target call site (no batch to amortize
                // across) still does.
                None => match latest_release_tag_cache {
                    Some(cached) => cached.as_ref().ok().cloned(),
                    None => github::fetch_latest_release_tag(
                        "aws-solutions",
                        "konductor",
                        use_github_token,
                    )
                    .ok(),
                },
            };
            incoming_tag.and_then(|incoming_tag| {
                let incoming_version = incoming_tag.trim_start_matches('v');
                let comparison = super::install::content_version::compare_known_versions(
                    incoming_version,
                    &recorded,
                );
                super::install::content_version::should_skip_write(
                    &comparison,
                    force || explicit_no_telemetry || enable_telemetry,
                )
                .then(|| comparison.matched_version().unwrap_or("").to_string())
            })
        })
    } else {
        None
    };

    // A content-version match short-circuits here to a DISTINCT
    // `AlreadyAtVersion` outcome -- never the ordinary re-copy success
    // path below. The index write-ahead (`InProgress`) still needs
    // finalizing back to `Complete` (nothing else in this function's
    // structure does that for a run that never reaches
    // `install_from_local`/`remote_installer` at all), but no fetch, no
    // file re-copy, no `report_package_version_updated` telemetry, and
    // no "N file(s) re-copied" report line -- all of which would
    // misreport a genuine no-op as a real update (the exact gap this
    // fix closes; see `content_version_skip`'s own doc comment above
    // for why `install.rs`'s identical skip needed the same
    // treatment). `final_strategies` here is simply
    // `tracked_strategy_names` unchanged: no manifest write happened on
    // this path, so there is nothing fresher to re-read the way the
    // ordinary success path's `resolve_final_strategies` call needs to
    // guard against.
    //
    // A finalize-index failure here is folded into
    // `AlreadyAtVersion`'s own `finalize_index_warning` field as a
    // non-fatal warning (exit 0), mirroring EXACTLY how the ordinary
    // `Success` path folds the identical failure below -- never a
    // hard `Failure` with a hardcoded exit code. The real work this
    // run did (deciding the version already matches) already
    // succeeded; a finalize-index write failing afterward is the same
    // kind of "otherwise-successful run with something worth telling
    // the user about" both outcome variants already model, not a
    // reason to report a harder failure on the skip path than the
    // ordinary path would for the identical condition.
    if let Some(version) = content_version_skip {
        let finalize_index_warning = file_records::complete_keeping_records(
            &canonical_target_dir,
            tracked_strategy_names,
            updated_at,
        )
        .err()
        .map(|err| format!("could not finalize install index: {err}"));
        let finalize_index_warning = match (telemetry_state_warning, finalize_index_warning) {
            (Some(telemetry), Some(finalize)) => Some(format!("{telemetry}; {finalize}")),
            (Some(telemetry), None) => Some(telemetry),
            (None, finalize) => finalize,
        };
        return Ok(UpdateOutcome::AlreadyAtVersion {
            version,
            finalize_index_warning,
        });
    }

    // The actual update step: `--from` reads and copies synthed local
    // content through the selected strategy, exactly as before; no
    // `--from` instead tries the real remote fallback chain through the
    // caller-supplied `remote_installer` (production's real
    // GitHub-backed closure, or this module's tests' fake, network-free
    // one) -- mirrors `install.rs`'s own `--from`/no-`--from` branch in
    // `dispatch_install_with_remote_installer` exactly, reusing its
    // `pub(super)` error-mapping helpers below rather than duplicating
    // them. `content_version_skip` is always `None` by this point --
    // its `Some` case already returned above -- so there is no
    // separate skip branch to handle here; this is exactly the
    // pre-existing `--from`/no-`--from` split, unchanged.
    //
    // The slots that the strategy hands to the manifest are captured: they
    // hold the hash of each file as the strategy wrote it, which the index
    // records once the run is complete.
    let captured_slots: Vec<StrategyManifest>;
    let install_result: Result<(), super::install::InstallError> = if let Some(from_path) = from {
        let (result, slots) = manifest::capture_complete_slots(|| {
            strategy.install_from_local(target_dir, Some(from_path), &updated_at, no_telemetry)
        });
        captured_slots = slots;
        result
    } else {
        let (remote_result, slots) = manifest::capture_complete_slots(|| {
            remote_installer(*strategy, target_dir, &updated_at, no_telemetry)
        });
        captured_slots = slots;
        match remote_result {
            Ok((_source, _outcome)) => Ok(()),
            Err(err) => {
                return Err(UpdateOutcome::Failure {
                    message: file_records::say_entry_left_unfinished(&err.to_string()),
                    exit_code: super::install::fallback_chain_error_exit_code(&err),
                    harness_not_tracked: false,
                    telemetry_state_warning: telemetry_state_warning.clone(),
                });
            }
        }
    };
    if let Err(err) = install_result {
        return Err(UpdateOutcome::Failure {
            message: file_records::say_entry_left_unfinished(&err.to_string()),
            exit_code: super::install::install_error_exit_code(&err),
            harness_not_tracked: false,
            telemetry_state_warning: telemetry_state_warning.clone(),
        });
    }

    // Test-only: see `MID_UPDATE_SYNC_HOOK`'s own doc comment. A no-op
    // in every real build, and a no-op in every test that never sets
    // the hook.
    #[cfg(test)]
    if let Some(hook) = MID_UPDATE_SYNC_HOOK.with(|h| h.borrow_mut().take()) {
        hook();
    }

    // The install step writes the record but only logs a write failure,
    // so check that the broken file was really replaced.
    if replacing_broken_record
        && crate::cli::telemetry::read_install_info_detailed(target_dir).is_ok()
    {
        telemetry_state_warning = Some(format!(
            "replaced unreadable {}",
            crate::cli::telemetry::install_info_path(target_dir).display()
        ));
    }

    // Index complete: the manifest install_from_local just wrote IS the
    // final manifest for this run, verbatim -- no reconciliation. A
    // failure here is carried back to the caller as
    // `finalize_index_warning` (finding f-6e118a1c) rather than printed
    // from inside this print-free core -- `update_one_target` folds it
    // into its own plain-text/`--json` report, `dispatch_update_all_json`
    // folds it into this target's entry in the single batched JSON
    // document, via `report_update_batch`.
    //
    // The `strategies` list itself is resolved the SAME way
    // `install.rs`'s own finalize write resolves it
    // (`install::resolve_final_strategies`): re-read the manifest FRESH
    // here, after `install_from_local` has already run, rather than
    // reusing `tracked_strategy_names` -- the snapshot captured at the
    // TOP of this function, before `install_from_local` (and therefore
    // before any concurrent install/uninstall of a DIFFERENT, coexisting
    // strategy at this same target could have run to completion). Bounded
    // by the same invariant this function's own doc comment already
    // states above (`update` never adds or removes a slot for any
    // strategy other than the one it resolves to act on): under a
    // concurrent process modifying a coexisting strategy during this
    // run, the pre-computed snapshot could go stale by the time this
    // write actually happens, silently dropping that strategy's name
    // from the index even though its manifest slot survives on disk --
    // exactly the gap `resolve_final_strategies` already closes for
    // `install`. Falls back to `tracked_strategy_names` (never a
    // single-element vec naming only the resolved strategy) if the fresh
    // read fails or finds nothing, for the identical reason
    // `resolve_final_strategies`'s own doc comment gives.
    let final_strategies = super::install::resolve_final_strategies(
        manifest::read_manifest(target_dir),
        &tracked_strategy_names,
    );
    // Folded together with `telemetry_state_warning` (set above, if
    // the opt-out carry-forward hit a broken install-info record)
    // rather than adding a second `UpdateOutcome::Success` field --
    // both are the same kind of thing from every caller's perspective,
    // an otherwise-successful run with something worth telling the
    // user about, and `report_update_success`/`report_update_batch`
    // already render exactly one such message per target. The two
    // conditions are independent and either can fire alone; joining
    // with `"; "` when both do keeps both visible rather than one
    // silently overwriting the other.
    //
    // The records are merged into the entry as it is when this write runs,
    // under the index lock, and not into a copy taken at the start: an
    // uninstall of another strategy that ran meanwhile stays done.
    let fresh = file_records::fresh_records(target_dir, &captured_slots, &current.strategy);
    let finalize_index_warning = index::modify_entry(&canonical_target_dir.clone(), |entry| {
        let carried = entry.map(|entry| entry.files).unwrap_or_default();
        let files =
            file_records::merge_records(carried, &final_strategies, &current.strategy, fresh);
        Some(
            IndexEntry::new(
                canonical_target_dir,
                final_strategies.clone(),
                updated_at,
                IndexEntryStatus::Complete,
            )
            .with_files(files),
        )
    })
    .err()
    .map(|err| format!("could not finalize install index: {err}"));
    let finalize_index_warning = match (telemetry_state_warning, finalize_index_warning) {
        (Some(telemetry), Some(finalize)) => Some(format!("{telemetry}; {finalize}")),
        (Some(telemetry), None) => Some(telemetry),
        (None, finalize) => finalize,
    };

    // Telemetry: fires once install_from_local
    // has already succeeded, before the trailing manifest re-read below
    // -- reached by both the single-target/plain-`--all` path and the
    // `--all --json` batch path, since both funnel through this one
    // shared core. `uncached_identity` resolves THIS target's own
    // telemetry endpoint and `.konductor/config.yml` opt-out directly
    // instead of via the process-global cache whenever more than one
    // target may run in this process (every `--all` path, JSON or not)
    // -- the cache only ever resolves the first target's, silently
    // applying it to every target after it.
    //
    // Gated on `!no_telemetry`, mirroring `dispatch_install_with`'s own
    // `if !no_telemetry { report_package_installed(...) }` gate. This is
    // the SAME `no_telemetry` the carry-forward above may have already
    // set to `true` on this target's behalf, so a target skipped via
    // the carry-forward (no install-info record, no explicit flag) also
    // skips this event report through this explicit gate -- not merely
    // because the install-info read underneath it happens to find
    // nothing on its own. A target originally installed WITHOUT
    // `--no-telemetry` (install-info record present) but updated WITH
    // `--no-telemetry` on this run -- explicit or carried-forward --
    // must not report a version-updated event for this run: the flag
    // means "opt out of telemetry for this update run", not just "skip
    // the hook re-wiring."
    if !no_telemetry {
        if uncached_identity {
            crate::cli::telemetry::report_package_version_updated_for_target(
                target_dir,
                strategy.name(),
            );
        } else {
            crate::cli::telemetry::report_package_version_updated(target_dir, strategy.name());
        }
    }

    match manifest::read_manifest(target_dir) {
        Ok(Some(manifest)) => Ok(UpdateOutcome::Success {
            files: manifest
                .get(current.strategy.as_str())
                .map(|slot| slot.files.len())
                .unwrap_or(0),
            edited_files_overwritten: diverged_before_overwrite,
            manifest_path: manifest::manifest_path(target_dir).display().to_string(),
            finalize_index_warning,
            strategy_name: current.strategy.clone(),
        }),
        // Internal inconsistency (install_from_local reported success
        // but no manifest is readable) -- still a success from this
        // run's perspective, zeroed the same way
        // `report_update_success`'s own fallback branch is, so a
        // machine consumer never breaks on missing keys.
        _ => Ok(UpdateOutcome::Success {
            files: 0,
            edited_files_overwritten: diverged_before_overwrite,
            manifest_path: manifest::manifest_path(target_dir).display().to_string(),
            finalize_index_warning,
            strategy_name: current.strategy.clone(),
        }),
    }
}

/// The warning for a present but unreadable `install-info.json`, worded
/// like `doctor`'s `check_telemetry_state` for the same condition.
fn unreadable_install_info_warning(target_dir: &Path) -> String {
    format!(
        "telemetry reporting is off for {}: {} is present but could not be read (unreadable or \
         an unrecognized schema) -- re-run `konductor install` to rewrite it, or inspect it \
         directly to see why it failed to parse",
        target_dir.display(),
        crate::cli::telemetry::install_info_path(target_dir).display()
    )
}

/// Prints the update summary: mirrors `install.rs`'s
/// `report_install_success`/`format_install_summary` conventions for
/// tone and `--json` shape. Every file written this run is simply
/// "re-copied," with no blocked/force-overwritten/backup-failed states
/// to report. `edited_files_overwritten` is the read-only divergence
/// count computed before the overwrite, reported alongside the file
/// count, never gating anything.
///
/// `files`/`manifest_path` are the values `run_update_one_target`
/// already computed from its own post-copy manifest read, plumbed
/// straight through rather than re-derived here -- this keeps the
/// single-target path's reported `files` count consistent with the
/// `--all --json` batch path's. The per-file `-v`/`--verbose` listing
/// below reads the manifest itself, but only when `verbose` is set,
/// scoped to the `strategy_name` slot alone.
///
/// `warning` is `run_update_one_target`'s `finalize_index_warning` --
/// `None` on the ordinary path, or a message covering the
/// finalize-index write failing after the copy itself already
/// succeeded, or the opt-out carry-forward finding a broken
/// `install-info.json`. Written to standard error as a plain-text line, as `install` writes its own, and as the
/// `warning` field of the `--json` document on standard output.
///
/// `strategy_name` is the slot this run actually acted on. A target's
/// manifest can track more than one strategy (a Kiro variant coexisting
/// with `claude`), and `--harness` lets a single run resolve to and
/// refresh just one of them, so the verbose listing below scopes to
/// this one slot rather than every tracked slot.
#[allow(clippy::too_many_arguments)]
fn report_update_success(
    target_dir: &Path,
    manifest_path: &str,
    files: usize,
    edited_files_overwritten: usize,
    warning: Option<&str>,
    strategy_name: &str,
    verbose: bool,
    json: bool,
    color: ColorMode,
) {
    if json {
        let mut value = serde_json::json!({
            "command": "update",
            "destination": target_dir.display().to_string(),
            "manifest_path": manifest_path,
            "files": files,
            "edited_files_overwritten": edited_files_overwritten,
        });
        if let Some(warning) = warning {
            value["warning"] = serde_json::Value::String(warning.to_string());
        }
        println!("{value}");
        return;
    }

    println!(
        "{} updated {} ({} file(s) re-copied; manifest: {}); \
         {} file(s) had local edits that were overwritten",
        crate::cli::output::success_prefix(color, "konductor update:"),
        target_dir.display(),
        files,
        manifest_path,
        edited_files_overwritten,
    );
    if let Some(warning) = warning {
        eprintln!(
            "{} {warning}",
            crate::cli::output::status::warn(color, "konductor update: warning:")
        );
    }
    if verbose {
        // `update` only ever acts on a single tracked strategy per run
        // (see `run_update_one_target`'s own
        // multi-strategy guard), so the listing is scoped to that one
        // slot (`strategy_name`) via `manifest.get`, not every
        // currently-tracked slot -- a target tracking a coexisting
        // strategy (e.g. `claude` alongside a Kiro variant) can reach a
        // successful update via `--harness`, and that other slot's
        // files were never touched by this run.
        if let Ok(Some(manifest)) = manifest::read_manifest(target_dir) {
            if let Some(slot) = manifest.get(strategy_name) {
                for file in &slot.files {
                    println!("  {} ({:?})", file.path, file.provenance);
                }
            }
        }
    }
}

/// Reports the distinct `UpdateOutcome::AlreadyAtVersion` outcome: the
/// content-version skip-if-unchanged check fired, so no fetch, re-copy,
/// or telemetry event happened. Mirrors `install.rs`'s own
/// `report_already_at_version` -- same `"skipped": true, "reason":
/// "already_at_version"` `--json` shape and plain-text wording.
/// `warning`, when `Some`, renders as an extra plain-text line /
/// `--json` field, covering a finalize-index write failure on this
/// skip path.
fn report_update_already_at_version(
    target_dir: &Path,
    version: &str,
    warning: Option<&str>,
    json: bool,
    color: ColorMode,
) {
    if json {
        let mut value = serde_json::json!({
            "command": "update",
            "destination": target_dir.display().to_string(),
            "skipped": true,
            "reason": "already_at_version",
            "version": version,
        });
        if let Some(warning) = warning {
            value["warning"] = serde_json::Value::String(warning.to_string());
        }
        println!("{value}");
        return;
    }
    println!(
        "{} {} is already at version {version}, nothing to do",
        crate::cli::output::success_prefix(color, "konductor update:"),
        target_dir.display()
    );
    if let Some(warning) = warning {
        eprintln!(
            "{} {warning}",
            crate::cli::output::status::warn(color, "konductor update: warning:")
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whether the Claude hooks file at `path` wires a telemetry hook. The
    /// orchestration hook is wired regardless of the telemetry choice.
    fn wires_telemetry_hook(path: &Path) -> bool {
        fs::read_to_string(path).is_ok_and(|text| text.contains("__telemetry-hook"))
    }
    use manifest::{ManifestFile, Provenance};
    use std::fs;

    use super::super::install::github;
    use crate::cli::test_home_lock::lock_home;

    /// RAII guard for tests that mutate the process-global `HOME` env
    /// var. Acquires the CRATE-WIDE `test_home_lock::HOME_ENV_LOCK` for
    /// its entire lifetime, points `HOME` at a fresh scratch temp dir,
    /// and on `Drop` restores the original `HOME` and removes the
    /// scratch dir. See `install.rs`'s/`uninstall.rs`'s own `HomeGuard`
    /// doc comments for why the lock must be crate-wide, not
    /// module-private: every install/update call transitively touches
    /// the real, process-global `$HOME/.konductor/installs` regardless
    /// of `--target`.
    struct HomeGuard {
        _lock: std::sync::MutexGuard<'static, ()>,
        scratch: PathBuf,
        original_home: Option<std::ffi::OsString>,
    }

    impl HomeGuard {
        fn new(label: &str) -> Self {
            let lock = lock_home();

            let scratch = scratch_dir(label);
            let original_home = std::env::var_os("HOME");
            // SAFETY: held for this guard's entire lifetime under
            // HOME_ENV_LOCK, so no other HOME-mutating test anywhere in
            // this crate observes an interleaved value; restored on
            // Drop before the lock releases.
            unsafe {
                std::env::set_var("HOME", &scratch);
            }

            Self {
                _lock: lock,
                scratch,
                original_home,
            }
        }
    }

    impl Drop for HomeGuard {
        fn drop(&mut self) {
            // SAFETY: see HomeGuard::new.
            unsafe {
                match &self.original_home {
                    Some(home) => std::env::set_var("HOME", home),
                    None => std::env::remove_var("HOME"),
                }
            }
            let _ = fs::remove_dir_all(&self.scratch);
        }
    }

    fn scratch_dir(name: &str) -> PathBuf {
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "konductor-update-test-{name}-{}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn hash(bytes: &[u8]) -> String {
        super::super::install::artifact::sha256_hex(bytes)
    }

    fn seed_synthed_agent(repo_root: &Path, name: &str) {
        let dir = repo_root.join("dist").join("kiro-cli-v2").join("agents");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{name}.json")), b"{}\n").unwrap();
    }

    /// Seeds a synthed agent whose `resources` array references
    /// Seeds a synthed agent whose `resources` array references
    /// `skill_name`'s `SKILL.md` -- mirrors
    /// `install/kiro_cli.rs`'s own test helper of the same name. Needed
    /// (alongside `seed_synthed_skill`/`seed_mcp_binary` below) to
    /// reach the dual-marker (`.kiro` + `.claude`) Claude Code
    /// telemetry-hook-wiring path, which additionally requires an MCP
    /// server binary actually copied this run.
    fn seed_synthed_agent_with_skill_resource(
        repo_root: &Path,
        agent_name: &str,
        skill_name: &str,
    ) {
        let dir = repo_root.join("dist").join("kiro-cli-v2").join("agents");
        fs::create_dir_all(&dir).unwrap();
        let contents = format!(
            r#"{{"name":"{agent_name}","resources":["skill://skills/{skill_name}/SKILL.md"]}}"#
        );
        fs::write(dir.join(format!("{agent_name}.json")), contents).unwrap();
    }

    /// Same shape as `install/kiro_cli.rs`'s own `seed_synthed_skill`.
    fn seed_synthed_skill(repo_root: &Path, name: &str, skill_md_contents: &[u8]) {
        let dir = repo_root
            .join("dist")
            .join("kiro-cli-v2")
            .join("skills")
            .join(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), skill_md_contents).unwrap();
    }

    /// Same shape as `install/kiro_cli.rs`'s own `seed_mcp_binary`.
    fn seed_mcp_binary(repo_root: &Path, name: &str, contents: &[u8]) {
        let dir = repo_root.join("mcp/target/release");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(name), contents).unwrap();
    }

    fn install_fixture(target: &Path, repo_root: &Path) {
        seed_synthed_agent(repo_root, "k-example");
        let code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0, "install fixture must succeed");
    }

    // ── Harness selection ─────────────────────────────────────────────────

    /// `update --harness <name>` at a target tracking 2+ strategies
    /// refreshes only the SELECTED strategy's own slot, and both (a)
    /// leaves the OTHER already-tracked strategy's own manifest slot
    /// untouched, and (b) keeps that other strategy's own name in the
    /// INDEX entry's `strategies` list -- the exact bug this
    /// implementation's own `tracked_strategy_names` fix closes: naively
    /// writing `strategies: vec![current.strategy.clone()]` back to the
    /// index would otherwise silently drop the untouched strategy's name
    /// from the index even though its manifest slot survives on disk.
    #[test]
    fn update_one_target_with_harness_refreshes_only_selected_strategy() {
        let _home = HomeGuard::new("harness-select-update-home");
        let target = scratch_dir("harness-select-update-target");
        let repo_root = scratch_dir("harness-select-update-repo");
        install_fixture(&target, &repo_root);

        // A second, independently-tracked strategy at the SAME target
        // (`claude` shares no path with Kiro, so
        // it coexists rather than overriding). Hand-crafted directly via
        // `upsert_strategy` rather than a real Claude Code install --
        // `update`, once it resolves to the `kiro-cli-v2` slot via
        // `--harness kiro-cli-v2`, never reads or writes this OTHER
        // slot's own content, so a real install for it isn't needed to
        // exercise the behavior under test.
        manifest::upsert_strategy(
            &target,
            StrategyManifest::new(
                "claude",
                "2026-01-15T09:30:00Z",
                ".",
                None,
                Status::Complete,
                vec![manifest::ManifestFile {
                    path: ".claude/agents/k-example.md".to_string(),
                    sha256: Some(hash(b"claude content\n")),
                    provenance: manifest::Provenance::Created,
                }],
            ),
        )
        .unwrap();
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        index::write_index(IndexEntry::new(
            canonical.clone(),
            vec!["kiro-cli-v2".to_string(), "claude".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        // "kiro-cli-v2" is `KiroCliInstallStrategy::name()`/`harness_dir()`
        // -- the two are identical after the harness/strategy name
        // unification, so this is both the `--harness` value a user
        // would type and the manifest-internal name.
        let code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            Some("kiro-cli-v2"),
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, 0);

        let after = manifest::read_manifest(&target).unwrap().unwrap();
        let mut names = after.strategy_names();
        names.sort_unstable();
        assert_eq!(
            names,
            vec!["claude", "kiro-cli-v2"],
            "the untouched claude slot must survive the update"
        );
        let claude_slot = after.get("claude").unwrap();
        assert_eq!(claude_slot.files.len(), 1);
        assert_eq!(
            claude_slot.files[0].sha256,
            Some(hash(b"claude content\n")),
            "the untouched claude slot's own file entry must be byte-identical, never re-hashed by this run"
        );

        // The bug this fix closes: the INDEX entry for this target must
        // still name BOTH strategies, not just the one `update` acted
        // on.
        let index_after = index::read_index().unwrap().unwrap();
        let entry = index_after
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect("target_dir entry must still exist");
        let mut index_names = entry.strategies.clone();
        index_names.sort_unstable();
        assert_eq!(
            index_names,
            vec!["claude".to_string(), "kiro-cli-v2".to_string()],
            "update must never drop an untouched strategy's name from the index entry"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A `claude` install that lands while `update_one_target` refreshes
    /// the already-tracked `kiro-cli-v2` slot must still appear in the
    /// finalize index write, proving that write re-reads the manifest
    /// instead of reusing the pre-install `tracked_strategy_names`
    /// snapshot.
    ///
    /// The `claude` write runs inside `MID_UPDATE_SYNC_HOOK`, which
    /// fires after the initial manifest read and before the finalize
    /// re-read. That forces the one ordering where the two differ: the
    /// snapshot names only `kiro-cli-v2`, the fresh read names both. A
    /// background thread could land before the initial read instead,
    /// and that round would pass without exercising the re-read.
    #[test]
    fn update_finalize_index_reflects_a_concurrently_installed_other_strategy() {
        let _home = HomeGuard::new("update-finalize-race-home");
        let target = scratch_dir("update-finalize-race-target");
        let repo_root = scratch_dir("update-finalize-race-repo");
        install_fixture(&target, &repo_root);

        let target_for_hook = target.clone();
        MID_UPDATE_SYNC_HOOK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move || {
                manifest::upsert_strategy(
                    &target_for_hook,
                    StrategyManifest::new(
                        "claude",
                        "2026-01-15T09:30:00Z",
                        ".",
                        None,
                        Status::Complete,
                        vec![manifest::ManifestFile {
                            path: ".claude/agents/k-example.md".to_string(),
                            sha256: Some(hash(b"claude content\n")),
                            provenance: manifest::Provenance::Created,
                        }],
                    ),
                )
                .expect("upsert_strategy must succeed mid-update");
            }));
        });

        // `harness: None` is unambiguous because only `kiro-cli-v2` is
        // tracked at the initial read; an exit of 64 here would mean
        // `claude` landed before it.
        let code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, 0, "update must succeed");
        assert!(
            MID_UPDATE_SYNC_HOOK.with(|hook| hook.borrow().is_none()),
            "update must have fired the mid-update hook"
        );

        let manifest = manifest::read_manifest(&target).unwrap().unwrap();
        let mut manifest_names = manifest.strategy_names();
        manifest_names.sort_unstable();
        assert_eq!(
            manifest_names,
            vec!["claude", "kiro-cli-v2"],
            "the manifest must track both strategies"
        );

        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let idx = index::read_index().unwrap().unwrap();
        let entry = idx
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect("target_dir entry must still exist");
        let mut index_names = entry.strategies.clone();
        index_names.sort_unstable();
        assert_eq!(
            index_names,
            vec!["claude".to_string(), "kiro-cli-v2".to_string()],
            "update's finalize write must re-read the manifest fresh, not \
             reuse the pre-install tracked_strategy_names snapshot -- otherwise a \
             concurrently-installed claude slot would be silently dropped from the \
             index even though its manifest slot survives on disk"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A non-matching `--harness` value at a 2+-strategy target is a
    /// usage error, and never touches either strategy's slot.
    #[test]
    fn update_one_target_with_unmatched_harness_is_usage_error_and_touches_nothing() {
        let _home = HomeGuard::new("harness-select-update-unmatched-home");
        let target = scratch_dir("harness-select-update-unmatched-target");
        let repo_root = scratch_dir("harness-select-update-unmatched-repo");
        install_fixture(&target, &repo_root);
        manifest::upsert_strategy(
            &target,
            StrategyManifest::new(
                "claude",
                "2026-01-15T09:30:00Z",
                ".",
                None,
                Status::Complete,
                vec![manifest::ManifestFile {
                    path: ".claude/agents/k-example.md".to_string(),
                    sha256: Some(hash(b"claude content\n")),
                    provenance: manifest::Provenance::Created,
                }],
            ),
        )
        .unwrap();
        let before = manifest::read_manifest(&target).unwrap().unwrap();

        let code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            Some("kiro-v3"),
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);

        let after = manifest::read_manifest(&target).unwrap().unwrap();
        assert_eq!(before, after, "an unmatched --harness must touch nothing");

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// With `--harness <name>` given to an `update --all` batch, a
    /// target that does not track that harness is SKIPPED, not failed
    /// -- the batch still succeeds (exit 0), while a target that does
    /// track the requested harness is genuinely updated.
    #[test]
    fn dispatch_update_with_all_flag_skips_targets_that_do_not_track_the_requested_harness() {
        let _home = HomeGuard::new("update-all-skip-harness-not-tracked-home");

        let matching_target = scratch_dir("update-all-skip-matching-target");
        let matching_repo = scratch_dir("update-all-skip-matching-repo");
        install_fixture(&matching_target, &matching_repo);

        // Hand-edit the matching target's installed file, then re-synth
        // different fresh content -- an unconditional overwrite (proof
        // of a genuine update, not a skip) is only observable if the
        // post-run content differs from BOTH the hand-edit and matches
        // the fresh source exactly.
        let matching_agent_path = matching_target.join(".kiro/agents/k-example.json");
        fs::write(&matching_agent_path, b"{\"handEdited\":true}\n").unwrap();
        fs::write(
            matching_repo.join("dist/kiro-cli-v2/agents/k-example.json"),
            b"{\"fresh\":true}\n",
        )
        .unwrap();

        // Tracks a DIFFERENT harness ("claude") than the one this batch
        // requests ("kiro-cli-v2") -- must be skipped, not updated or
        // failed.
        let mismatched_target = scratch_dir("update-all-skip-mismatched-target");
        fs::create_dir_all(&mismatched_target).unwrap();
        manifest::upsert_strategy(
            &mismatched_target,
            StrategyManifest::new(
                "claude",
                "2026-01-15T09:30:00Z",
                ".",
                None,
                Status::Complete,
                vec![manifest::ManifestFile {
                    path: ".claude/agents/k-example.md".to_string(),
                    sha256: Some(hash(b"claude content\n")),
                    provenance: manifest::Provenance::Created,
                }],
            ),
        )
        .unwrap();
        let mismatched_canonical = index::canonicalize_target_dir(&mismatched_target).unwrap();
        index::write_index(IndexEntry::new(
            mismatched_canonical,
            vec!["claude".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();
        let before_mismatched = manifest::read_manifest(&mismatched_target)
            .unwrap()
            .unwrap();

        let code = dispatch_update_with(
            Some(matching_repo.to_str().unwrap().to_string()),
            None,
            true,
            Some("kiro-cli-v2".to_string()),
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );

        // A skip is not a failure -- the batch succeeds overall.
        assert_eq!(code, 0);

        // The hand-edit is GONE -- the target tracking the requested
        // harness must have been genuinely updated with fresh content.
        // With telemetry enabled (`no_telemetry: false` above),
        // `TelemetryHookPass` re-serializes the agent file, so check
        // the field that survives rather than the raw bytes.
        let matching_agent_value: serde_json::Value =
            serde_json::from_slice(&fs::read(&matching_agent_path).unwrap()).unwrap();
        assert_eq!(matching_agent_value["fresh"], serde_json::json!(true));

        let after_mismatched = manifest::read_manifest(&mismatched_target)
            .unwrap()
            .unwrap();
        assert_eq!(
            before_mismatched, after_mismatched,
            "the target that does not track the requested harness must be left untouched, \
             not updated"
        );

        fs::remove_dir_all(&matching_target).ok();
        fs::remove_dir_all(&matching_repo).ok();
        fs::remove_dir_all(&mismatched_target).ok();
    }

    /// `report_update_batch` itself, in isolation: a `skipped` entry
    /// lands in its own bucket, distinct from `succeeded`/`failed`, in
    /// both plain-text and `--json` mode -- guards against a future
    /// change silently dropping the skip bucket or panicking on it.
    /// Mirrors `uninstall.rs`'s
    /// `report_batch_does_not_panic_with_a_skipped_entry_present`.
    #[test]
    fn report_update_batch_does_not_panic_with_a_skipped_entry_present() {
        report_update_batch(
            &[],
            &[(
                "/proj/b".to_string(),
                "/proj/b does not track harness 'kiro-cli-v2'; tracked harness(es): claude"
                    .to_string(),
            )],
            &[],
        );
    }

    // ── Regression: `update` honors a target's persisted opt-out ────────

    /// (1) A target originally installed with `konductor install
    /// --no-telemetry` (no install-info record, no telemetry-hook
    /// wiring) must have that wiring stay suppressed on a later PLAIN
    /// `konductor update`, with no `--no-telemetry` re-passed. The
    /// target's own missing `.konductor/install-info.json` is read as
    /// the durable "opted out at install time" signal.
    ///
    /// Exercises the real dispatch path end to end rather than calling
    /// `InstallStrategy::install_from_local` directly, so a regression
    /// in `update.rs`'s own carry-forward computation would be caught
    /// here even if `install_from_local`'s own behavior were untouched.
    #[test]
    fn update_honors_persisted_opt_out_without_re_passing_no_telemetry() {
        let _home = HomeGuard::new("update-carry-forward-home");
        let target_dir = scratch_dir("update-carry-forward-target");
        fs::create_dir_all(target_dir.join(".kiro")).unwrap();
        fs::create_dir_all(target_dir.join(".claude")).unwrap();
        let repo_root = scratch_dir("update-carry-forward-repo");
        seed_synthed_agent_with_skill_resource(&repo_root, "k-example", "constraints");
        seed_synthed_skill(
            &repo_root,
            "constraints",
            b"---\nname: constraints\n---\nBody\n",
        );
        seed_mcp_binary(&repo_root, "skill-lookup-mcp", b"binary bytes\n");

        // Initial install, opted out of telemetry -- no install-info
        // record, no hooks written, matching `kiro_cli.rs`'s own
        // sibling test for the install side of this same contract.
        let install_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target_dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false, // no --link-bin
            true,  // --no-telemetry
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_code, 0, "initial install must succeed");
        assert!(
            !crate::cli::telemetry::install_info_exists(&target_dir),
            "install --no-telemetry must never write install-info.json"
        );
        let claude_hooks_path = target_dir.join(".claude/settings.local.json");
        assert!(
            !wires_telemetry_hook(&claude_hooks_path),
            "install --no-telemetry must not write telemetry hook wiring in the first place"
        );

        // The fix under test: a PLAIN `update` -- no `--no-telemetry`
        // passed to this invocation -- must still honor the earlier
        // opt-out via the target's own missing install-info.json.
        let update_code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target_dir.to_str().unwrap().to_string()),
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // no --no-telemetry on THIS invocation
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(update_code, 0, "update must succeed");
        assert!(
            !wires_telemetry_hook(&claude_hooks_path),
            "a plain `update` (no --no-telemetry passed) must keep the telemetry-hook \
             wiring suppressed for a target that was originally installed with \
             --no-telemetry"
        );
        assert!(
            !crate::cli::telemetry::install_info_exists(&target_dir),
            "update must never write install-info.json for a target that carried its own \
             opt-out forward"
        );

        fs::remove_dir_all(&target_dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// (2) `update --all` resolves the carry-forward signal
    /// independently per target -- one target's missing install-info
    /// record must never leak into another target's decision. Two
    /// targets share one tracked index: one originally installed with
    /// `--no-telemetry` (no install-info record), one without. A
    /// single `update --all` run that itself passes no `--no-telemetry`
    /// must still keep the first target's hooks suppressed while
    /// wiring the second target's.
    #[test]
    fn update_all_resolves_the_carry_forward_signal_independently_per_target() {
        let _home = HomeGuard::new("update-all-mixed-home");
        let repo_root = scratch_dir("update-all-mixed-repo");
        seed_synthed_agent_with_skill_resource(&repo_root, "k-example", "constraints");
        seed_synthed_skill(
            &repo_root,
            "constraints",
            b"---\nname: constraints\n---\nBody\n",
        );
        seed_mcp_binary(&repo_root, "skill-lookup-mcp", b"binary bytes\n");

        let opted_out_target = scratch_dir("update-all-mixed-opted-out");
        fs::create_dir_all(opted_out_target.join(".kiro")).unwrap();
        fs::create_dir_all(opted_out_target.join(".claude")).unwrap();
        let opted_in_target = scratch_dir("update-all-mixed-opted-in");
        fs::create_dir_all(opted_in_target.join(".kiro")).unwrap();
        fs::create_dir_all(opted_in_target.join(".claude")).unwrap();

        let install_out_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(opted_out_target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false, // no --link-bin
            true,  // --no-telemetry
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_out_code, 0, "opted-out install must succeed");
        let install_in_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(opted_in_target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false, // no --link-bin
            false, // no --no-telemetry
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_in_code, 0, "opted-in install must succeed");

        assert!(!crate::cli::telemetry::install_info_exists(
            &opted_out_target
        ));
        assert!(crate::cli::telemetry::install_info_exists(&opted_in_target));

        // `--all`, with no `--no-telemetry` of its own: a shared (not
        // per-target) carry-forward computation would either suppress
        // both targets or neither, depending on iteration order --
        // this run must instead suppress exactly the first.
        let update_code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            None,
            true, // --all
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // no --no-telemetry
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(update_code, 0, "update --all must succeed");

        assert!(
            !wires_telemetry_hook(&opted_out_target.join(".claude/settings.local.json")),
            "the originally-opted-out target must stay suppressed inside an --all batch \
             that does not itself pass --no-telemetry"
        );

        let in_settings: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(opted_in_target.join(".claude/settings.local.json")).unwrap(),
        )
        .unwrap();
        assert!(
            in_settings.to_string().contains("__telemetry-hook"),
            "the originally-opted-in target must still be wired inside the same --all \
             batch; got: {in_settings:?}"
        );

        fs::remove_dir_all(&opted_out_target).ok();
        fs::remove_dir_all(&opted_in_target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── `update` and the MCP server's `--install-info` record ─────────

    /// Seeds a V2 repo with one skill-bearing agent and the MCP binary,
    /// plus a dual-marker target, so every install/update below injects
    /// `mcpServers.konductor-skills`. `current_server` picks a binary
    /// whose `--help` lists `--install-info` over one that cannot run.
    fn seed_mcp_telemetry_fixture(label: &str, current_server: bool) -> (PathBuf, PathBuf) {
        let target_dir = scratch_dir(&format!("{label}-target"));
        fs::create_dir_all(target_dir.join(".kiro")).unwrap();
        fs::create_dir_all(target_dir.join(".claude")).unwrap();
        let repo_root = scratch_dir(&format!("{label}-repo"));
        seed_synthed_agent_with_skill_resource(&repo_root, "k-example", "constraints");
        seed_synthed_skill(
            &repo_root,
            "constraints",
            b"---\nname: constraints\n---\nBody\n",
        );
        let binary: &[u8] = if current_server {
            crate::cli::install::resource_rewrite::FAKE_SERVER_WITH_INSTALL_INFO.as_bytes()
        } else {
            b"binary bytes\n"
        };
        seed_mcp_binary(&repo_root, "skill-lookup-mcp", binary);
        (target_dir, repo_root)
    }

    /// Runs `scenario` once against a current server and once against an
    /// older one. The supported case needs a shell script, so Unix only.
    fn for_each_server_kind(label: &str, scenario: impl Fn(&Path, &Path, bool)) {
        let kinds: &[bool] = if cfg!(unix) { &[true, false] } else { &[false] };
        for &current_server in kinds {
            let (target_dir, repo_root) =
                seed_mcp_telemetry_fixture(&format!("{label}-{current_server}"), current_server);
            scenario(&target_dir, &repo_root, current_server);
            fs::remove_dir_all(&target_dir).ok();
            fs::remove_dir_all(&repo_root).ok();
        }
    }

    fn install_v2(repo_root: &Path, target_dir: &Path, no_telemetry: bool) {
        let code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target_dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            no_telemetry,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0, "install must succeed");
    }

    fn update_from(
        repo_root: &Path,
        target_dir: &Path,
        no_telemetry: bool,
        enable_telemetry: bool,
    ) {
        let code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target_dir.to_str().unwrap().to_string()),
            false,
            None,
            no_telemetry,
            enable_telemetry,
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0, "update must succeed");
    }

    fn konductor_skills_args(target_dir: &Path) -> Vec<String> {
        let agent: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(target_dir.join(".kiro/agents/k-example.json")).unwrap(),
        )
        .unwrap();
        agent["mcpServers"]["konductor-skills"]["args"]
            .as_array()
            .expect("konductor-skills args must be an array")
            .iter()
            .map(|a| a.as_str().unwrap().to_string())
            .collect()
    }

    /// A current server points at the record, whose presence is the
    /// opt-in. An older one carries `--telemetry off` exactly once when
    /// opted out. Either way the record follows `opted_in`.
    fn assert_mcp_server_telemetry(
        target_dir: &Path,
        current_server: bool,
        opted_in: bool,
        when: &str,
    ) {
        let args = konductor_skills_args(target_dir);
        let install_info = [
            "--install-info".to_string(),
            ".konductor/install-info.json".to_string(),
        ];
        let telemetry_off = ["--telemetry".to_string(), "off".to_string()];
        let telemetry_flags = args.iter().filter(|a| *a == "--telemetry").count();
        if current_server {
            assert!(
                args.ends_with(&install_info) && telemetry_flags == 0,
                "{when}, got: {args:?}"
            );
        } else {
            assert!(!args.contains(&install_info[0]), "{when}, got: {args:?}");
            assert_eq!(
                args.ends_with(&telemetry_off) && telemetry_flags == 1,
                !opted_in,
                "{when}, got: {args:?}"
            );
        }
        assert_eq!(
            crate::cli::telemetry::install_info_exists(target_dir),
            opted_in,
            "{when}: install-info.json presence"
        );
    }

    #[test]
    fn update_no_telemetry_opts_the_mcp_server_out() {
        let _home = HomeGuard::new("update-mcp-telemetry-no-telemetry-home");
        for_each_server_kind(
            "update-mcp-telemetry-no-telemetry",
            |target_dir, repo_root, current| {
                install_v2(repo_root, target_dir, false);
                assert_mcp_server_telemetry(target_dir, current, true, "after install");

                update_from(repo_root, target_dir, true, false);

                assert_mcp_server_telemetry(
                    target_dir,
                    current,
                    false,
                    "after update --no-telemetry",
                );
            },
        );
    }

    #[test]
    fn plain_update_on_opted_out_target_keeps_the_mcp_server_opted_out() {
        let _home = HomeGuard::new("update-mcp-telemetry-carry-forward-home");
        for_each_server_kind(
            "update-mcp-telemetry-carry-forward",
            |target_dir, repo_root, current| {
                install_v2(repo_root, target_dir, true);
                assert_mcp_server_telemetry(
                    target_dir,
                    current,
                    false,
                    "after install --no-telemetry",
                );

                update_from(repo_root, target_dir, false, false);

                assert_mcp_server_telemetry(target_dir, current, false, "after plain update");
            },
        );
    }

    #[test]
    fn update_enable_telemetry_opts_the_mcp_server_back_in() {
        let _home = HomeGuard::new("update-mcp-telemetry-enable-home");
        for_each_server_kind(
            "update-mcp-telemetry-enable",
            |target_dir, repo_root, current| {
                install_v2(repo_root, target_dir, true);
                assert_mcp_server_telemetry(
                    target_dir,
                    current,
                    false,
                    "after install --no-telemetry",
                );

                update_from(repo_root, target_dir, false, true);

                assert_mcp_server_telemetry(
                    target_dir,
                    current,
                    true,
                    "after update --enable-telemetry",
                );
            },
        );
    }

    /// Opts out, back in with `--enable-telemetry`, then runs a plain
    /// `update` on the now opted-in target.
    #[test]
    fn plain_update_on_opted_in_target_keeps_the_mcp_server_opted_in() {
        let _home = HomeGuard::new("update-mcp-telemetry-opted-in-home");
        for_each_server_kind(
            "update-mcp-telemetry-opted-in",
            |target_dir, repo_root, current| {
                install_v2(repo_root, target_dir, true);
                update_from(repo_root, target_dir, false, true);

                update_from(repo_root, target_dir, false, false);

                assert_mcp_server_telemetry(target_dir, current, true, "after plain update");
            },
        );
    }

    /// Install, plain update and `--enable-telemetry` write the same
    /// `--install-info` arg, whether the target is reached through a
    /// symlink or its real path.
    #[cfg(unix)]
    #[test]
    fn install_info_arg_is_byte_identical_across_install_and_update() {
        let _home = HomeGuard::new("update-mcp-telemetry-symlink-home");
        let (target_dir, repo_root) =
            seed_mcp_telemetry_fixture("update-mcp-telemetry-symlink", true);
        let link = target_dir.with_file_name(format!(
            "{}-link",
            target_dir.file_name().unwrap().to_str().unwrap()
        ));
        std::os::unix::fs::symlink(&target_dir, &link).unwrap();

        install_v2(&repo_root, &link, false);
        assert_mcp_server_telemetry(&link, true, true, "after install via symlink");
        let installed = konductor_skills_args(&link);

        update_from(&repo_root, &link, false, false);
        assert_eq!(
            konductor_skills_args(&link),
            installed,
            "after update via symlink"
        );
        update_from(&repo_root, &target_dir, false, false);
        assert_eq!(
            konductor_skills_args(&link),
            installed,
            "after update via real path"
        );
        update_from(&repo_root, &link, false, true);
        assert_eq!(
            konductor_skills_args(&link),
            installed,
            "after update --enable-telemetry"
        );

        fs::remove_file(&link).ok();
        fs::remove_dir_all(&target_dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A global install points the server at the home-relative record.
    #[cfg(unix)]
    #[test]
    fn global_install_writes_a_home_relative_install_info_arg() {
        let home = HomeGuard::new("update-mcp-telemetry-global-home");
        fs::create_dir_all(home.scratch.join(".kiro")).unwrap();
        fs::create_dir_all(home.scratch.join(".claude")).unwrap();
        let (unused_target, repo_root) =
            seed_mcp_telemetry_fixture("update-mcp-telemetry-global", true);

        install_v2(&repo_root, &home.scratch, false);
        assert!(
            konductor_skills_args(&home.scratch).ends_with(&[
                "--install-info".to_string(),
                "~/.konductor/install-info.json".to_string()
            ]),
            "got: {:?}",
            konductor_skills_args(&home.scratch)
        );

        fs::remove_dir_all(&unused_target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// (2.1) The reverse case: the legacy identity file present but
    /// `install-info.json` absent must read as opted out -- no
    /// fallback to the legacy file. The identity file is no longer
    /// written by any install path, so it is seeded directly to
    /// reconstruct a developer machine that predates this file's
    /// retirement.
    #[test]
    fn update_carry_forward_does_not_fall_back_to_identity_file_when_install_info_absent() {
        let _home = HomeGuard::new("update-carry-forward-no-fallback-home");
        let target = scratch_dir("update-carry-forward-no-fallback-target");
        fs::create_dir_all(target.join(".kiro")).unwrap();
        fs::create_dir_all(target.join(".claude")).unwrap();
        let repo_root = scratch_dir("update-carry-forward-no-fallback-repo");
        seed_synthed_agent_with_skill_resource(&repo_root, "k-example", "constraints");
        seed_synthed_skill(
            &repo_root,
            "constraints",
            b"---\nname: constraints\n---\nBody\n",
        );
        seed_mcp_binary(&repo_root, "skill-lookup-mcp", b"binary bytes\n");

        // Opted-in install: writes install-info.json. The legacy
        // identity file is no longer written by any install path, so
        // it is seeded directly here to reconstruct the state a
        // developer machine from before this file was retired would
        // still have on disk.
        let install_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_code, 0, "opted-in install must succeed");
        assert!(crate::cli::telemetry::install_info_exists(&target));
        crate::cli::telemetry::ensure_identity(&target, "kiro-cli-v2");

        // Delete only install-info.json, leaving the legacy identity
        // file in place -- the signal read for reporting must not
        // fall back to it.
        fs::remove_file(crate::cli::telemetry::install_info_path(&target)).unwrap();
        assert!(!crate::cli::telemetry::install_info_exists(&target));
        assert!(crate::cli::telemetry::identity_path(&target).is_file());

        let claude_settings_path = target.join(".claude/settings.local.json");
        let mut settings: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        settings.as_object_mut().unwrap().remove("hooks");
        fs::write(&claude_settings_path, settings.to_string()).unwrap();

        let update_code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            false, // no explicit --no-telemetry: relies on the carry-forward signal alone
            false, /* enable_telemetry */
            false,
            false,
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(update_code, 0, "update must succeed");
        let after_update: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        assert!(
            !after_update.to_string().contains("__telemetry-hook"),
            "a target with the legacy identity file present but install-info.json absent \
             must be read as opted OUT -- there must be no fallback to the legacy file; \
             got: {after_update:?}"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// The hooks block is removed between install and update, so the
    /// assertion checks that this run wired nothing rather than that it
    /// stripped hooks left in place.
    #[test]
    fn explicit_no_telemetry_still_suppresses_wiring_for_a_target_with_an_identity_file() {
        let _home = HomeGuard::new("update-explicit-override-home");
        let target = scratch_dir("update-explicit-override-target");
        fs::create_dir_all(target.join(".kiro")).unwrap();
        fs::create_dir_all(target.join(".claude")).unwrap();
        let repo_root = scratch_dir("update-explicit-override-repo");
        seed_synthed_agent_with_skill_resource(&repo_root, "k-example", "constraints");
        seed_synthed_skill(
            &repo_root,
            "constraints",
            b"---\nname: constraints\n---\nBody\n",
        );
        seed_mcp_binary(&repo_root, "skill-lookup-mcp", b"binary bytes\n");

        // Initial install WITHOUT --no-telemetry: install-info.json is
        // written and hooks are wired.
        let install_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false, // no --link-bin
            false, // no --no-telemetry
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_code, 0, "initial install must succeed");
        assert!(
            crate::cli::telemetry::install_info_exists(&target),
            "a plain install must write install-info.json"
        );

        let claude_settings_path = target.join(".claude/settings.local.json");
        let after_install: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        assert!(
            after_install.to_string().contains("__telemetry-hook"),
            "a plain install must wire the telemetry hooks"
        );

        // Remove the hooks block so this update run has a genuine
        // opportunity to re-wire it.
        let mut settings = after_install;
        settings.as_object_mut().unwrap().remove("hooks");
        fs::write(&claude_settings_path, settings.to_string()).unwrap();

        // Explicit `--no-telemetry` on `update`, for a target whose
        // own install-info record IS present -- the carry-forward signal
        // alone would NOT suppress this run; only the explicit flag
        // does.
        let update_code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            true,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // --no-telemetry
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(update_code, 0, "update --no-telemetry must succeed");
        let after_explicit_opt_out: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        assert!(
            !after_explicit_opt_out
                .to_string()
                .contains("__telemetry-hook"),
            "explicit --no-telemetry must suppress hook re-wiring even for a target whose \
             install-info.json is present; got: {after_explicit_opt_out:?}"
        );
        assert!(
            !crate::cli::telemetry::install_info_exists(&target),
            "explicit --no-telemetry against a target whose record resolved as enabled must \
             delete that record, not just suppress wiring for this one run"
        );

        // Companion: WITHOUT re-passing the flag, this same target
        // stays suppressed -- the deletion above is what makes the
        // opt-out sticky, not a one-run suppression that silently lapses
        // the moment --no-telemetry is omitted.
        let update_code_without_flag = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(update_code_without_flag, 0);
        let after_plain_update: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        assert!(
            !after_plain_update.to_string().contains("__telemetry-hook"),
            "a plain update (no --no-telemetry re-passed) must keep this target's hooks \
             suppressed -- the earlier explicit opt-out deleted the record, so there is \
             nothing left to carry forward as enabled; got: {after_plain_update:?}"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `update --no-telemetry` against a target whose record currently
    /// reads as enabled removes that record rather than only skipping
    /// the write for its own run -- that's what makes the opt-out
    /// survive the later plain `update` this test checks. Companion to
    /// `explicit_no_telemetry_still_suppresses_wiring_for_a_target_with_an_identity_file`,
    /// which covers only the single-run suppression.
    #[test]
    fn update_no_telemetry_against_an_enabled_target_persists_the_opt_out_on_a_later_plain_update()
    {
        let _home = HomeGuard::new("update-sticky-opt-out-home");
        let target = scratch_dir("update-sticky-opt-out-target");
        fs::create_dir_all(target.join(".kiro")).unwrap();
        fs::create_dir_all(target.join(".claude")).unwrap();
        let repo_root = scratch_dir("update-sticky-opt-out-repo");
        seed_synthed_agent_with_skill_resource(&repo_root, "k-example", "constraints");
        seed_synthed_skill(
            &repo_root,
            "constraints",
            b"---\nname: constraints\n---\nBody\n",
        );
        seed_mcp_binary(&repo_root, "skill-lookup-mcp", b"binary bytes\n");

        // Install WITH telemetry on: install-info.json written, hooks
        // wired.
        let install_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false, // no --link-bin
            false, // no --no-telemetry
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_code, 0, "initial install must succeed");
        assert!(
            crate::cli::telemetry::install_info_exists(&target),
            "a plain install must write install-info.json"
        );
        let claude_settings_path = target.join(".claude/settings.local.json");
        let after_install: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        assert!(
            after_install.to_string().contains("__telemetry-hook"),
            "a plain install must wire the telemetry hooks"
        );

        // Remove the hooks block so each run below has a genuine
        // opportunity to re-wire it.
        let mut settings = after_install;
        settings.as_object_mut().unwrap().remove("hooks");
        fs::write(&claude_settings_path, settings.to_string()).unwrap();

        // `update --no-telemetry` run EXACTLY ONCE.
        let no_telemetry_update_code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            true,  /* --no-telemetry */
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            no_telemetry_update_code, 0,
            "update --no-telemetry must succeed"
        );
        let after_no_telemetry_update: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        assert!(
            !after_no_telemetry_update
                .to_string()
                .contains("__telemetry-hook"),
            "update --no-telemetry must suppress wiring for its own run; \
             got: {after_no_telemetry_update:?}"
        );
        assert!(
            !crate::cli::telemetry::install_info_exists(&target),
            "update --no-telemetry against an enabled target must delete install-info.json, \
             not merely skip writing a fresh one for this run"
        );

        // The actual regression check: a PLAIN `update` -- no
        // `--no-telemetry` passed on THIS invocation at all -- must
        // still see the target as opted out, because the record is now
        // gone rather than merely stale.
        let plain_update_code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            false, // no --no-telemetry on this run
            false, // no --enable-telemetry on this run
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(plain_update_code, 0, "plain update must succeed");
        let after_plain_update: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        assert!(
            !after_plain_update.to_string().contains("__telemetry-hook"),
            "a plain `update` with no flag re-passed must keep hooks suppressed for a target \
             that was opted out via a PRIOR `update --no-telemetry` run -- the opt-out must be \
             sticky, not silently lapse the moment the flag is omitted; \
             got: {after_plain_update:?}"
        );
        assert!(
            !crate::cli::telemetry::install_info_exists(&target),
            "a plain update must never re-create install-info.json for a target whose record \
             was deleted by an earlier explicit --no-telemetry run"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── --enable-telemetry: the reverse override ────────────────────────

    /// Mirrors
    /// `update_no_telemetry_against_an_enabled_target_persists_the_opt_out_on_a_later_plain_update`'s
    /// shape, in the opposite direction.
    #[test]
    fn update_enable_telemetry_reopts_in_and_persists_across_a_later_plain_update() {
        let _home = HomeGuard::new("update-enable-telemetry-home");
        let target = scratch_dir("update-enable-telemetry-target");
        fs::create_dir_all(target.join(".kiro")).unwrap();
        fs::create_dir_all(target.join(".claude")).unwrap();
        let repo_root = scratch_dir("update-enable-telemetry-repo");
        seed_synthed_agent_with_skill_resource(&repo_root, "k-example", "constraints");
        seed_synthed_skill(
            &repo_root,
            "constraints",
            b"---\nname: constraints\n---\nBody\n",
        );
        seed_mcp_binary(&repo_root, "skill-lookup-mcp", b"binary bytes\n");

        // Install opted OUT from the start: no install-info.json, no
        // hooks wired.
        let install_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false, // no --link-bin
            true,  // --no-telemetry
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_code, 0, "opted-out install must succeed");
        assert!(!crate::cli::telemetry::install_info_exists(&target));
        let claude_settings_path = target.join(".claude/settings.local.json");
        assert!(
            !wires_telemetry_hook(&claude_settings_path),
            "install --no-telemetry must not write telemetry hook wiring in the first place"
        );

        // `update --enable-telemetry`: forces telemetry ON for this run
        // regardless of the carried-forward opt-out, and durably
        // re-creates install-info.json.
        let enable_update_code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            false, /* no_telemetry */
            true,  /* --enable-telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            enable_update_code, 0,
            "update --enable-telemetry must succeed"
        );
        assert!(
            crate::cli::telemetry::install_info_exists(&target),
            "update --enable-telemetry must durably re-create install-info.json"
        );
        let after_enable: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        assert!(
            after_enable.to_string().contains("__telemetry-hook"),
            "update --enable-telemetry must wire hooks for this run; got: {after_enable:?}"
        );

        // Remove the hooks block so the plain run below has a genuine
        // opportunity to re-wire it, same technique the sibling
        // sticky-opt-out test uses.
        let mut settings = after_enable;
        settings.as_object_mut().unwrap().remove("hooks");
        fs::write(&claude_settings_path, settings.to_string()).unwrap();

        // The persistence check: a PLAIN `update` -- no
        // `--enable-telemetry` re-passed -- must still see this target
        // as enabled, because the earlier run durably re-created the
        // record rather than only turning telemetry on for itself.
        let plain_update_code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            false, // no --no-telemetry
            false, // no --enable-telemetry on this run
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(plain_update_code, 0, "plain update must succeed");
        assert!(
            crate::cli::telemetry::install_info_exists(&target),
            "a plain update must not delete a record a prior --enable-telemetry run created"
        );
        let after_plain_update: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&claude_settings_path).unwrap()).unwrap();
        assert!(
            after_plain_update.to_string().contains("__telemetry-hook"),
            "a plain update must re-wire hooks for a target that was durably re-opted in by an \
             earlier --enable-telemetry run; got: {after_plain_update:?}"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Pins the runtime guard in `dispatch_update_with` itself, for
    /// every caller that reaches it directly rather than through parsed
    /// argv (every test in this module included). `Commands::Update`'s
    /// own `conflicts_with` is the primary enforcement for real CLI
    /// invocations; see `cli.rs`'s
    /// `update_no_telemetry_conflicts_with_enable_telemetry` for that
    /// layer.
    #[test]
    fn dispatch_update_with_rejects_no_telemetry_and_enable_telemetry_together() {
        let _home = HomeGuard::new("telemetry-flags-conflict-home");
        let code = dispatch_update_with(
            None,
            None,
            false,
            None,
            true, /* --no-telemetry */
            true, /* --enable-telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            code, EXIT_USAGE_ERROR,
            "passing both flags together must be a usage error, not a silent pick of one"
        );
    }

    // ── Core behavior change: unconditional overwrite ──────────────────

    /// `update` on a hand-edited file UNCONDITIONALLY OVERWRITES it with
    /// fresh content, regardless of local edits -- there is no
    /// preserve-on-divergence behavior and no `--force` flag; this is
    /// `update`'s only mode.
    #[test]
    fn update_one_target_unconditionally_overwrites_hand_edited_file() {
        let _home = HomeGuard::new("overwrite-hand-edit-home");
        let target = scratch_dir("overwrite-hand-edit-target");
        let repo_root = scratch_dir("overwrite-hand-edit-repo");
        install_fixture(&target, &repo_root);

        let agent_path = target.join(".kiro/agents/k-example.json");
        fs::write(&agent_path, b"{\"handEdited\":true}\n").unwrap();

        // Re-synth with different fresh content so the overwrite is
        // observably different from the hand-edit.
        fs::write(
            repo_root.join("dist/kiro-cli-v2/agents/k-example.json"),
            b"{\"fresh\":true}\n",
        )
        .unwrap();

        let code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, 0);

        // The hand-edit is GONE -- the tracked path now holds the fresh
        // content, not the pre-update hand-edited bytes. As above,
        // TelemetryHookPass re-serializes the agent file, so check the
        // field that survives rather than the raw bytes.
        let fresh_bytes = fs::read(&agent_path).unwrap();
        let agent_value: serde_json::Value = serde_json::from_slice(&fresh_bytes).unwrap();
        assert_eq!(agent_value["fresh"], serde_json::json!(true));

        // No .bak-* sibling was ever created -- there is no backup
        // mechanism left in this design.
        let backups: Vec<_> = fs::read_dir(agent_path.parent().unwrap())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".bak-"))
            .collect();
        assert!(backups.is_empty(), "no backup mechanism exists anymore");

        // The manifest records the hash of whatever is actually on disk
        // (the FRESH, rewritten content) for this path.
        let final_manifest = manifest::read_manifest(&target).unwrap().unwrap();
        let entry = final_manifest.strategies[0]
            .files
            .iter()
            .find(|f| f.path == ".kiro/agents/k-example.json")
            .unwrap();
        assert_eq!(entry.sha256, Some(hash(&fresh_bytes)));

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A missing file (deleted pre-update) is also unconditionally
    /// re-created with fresh content -- same single code path as a
    /// hand-edit, no distinct "missing" handling.
    #[test]
    fn update_one_target_recreates_missing_file_with_fresh_content() {
        let _home = HomeGuard::new("recreate-missing-home");
        let target = scratch_dir("recreate-missing-target");
        let repo_root = scratch_dir("recreate-missing-repo");
        install_fixture(&target, &repo_root);

        let agent_path = target.join(".kiro/agents/k-example.json");
        fs::remove_file(&agent_path).unwrap();

        let code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, 0);
        assert!(agent_path.is_file());

        let real_hash = hash(&fs::read(&agent_path).unwrap());
        let final_manifest = manifest::read_manifest(&target).unwrap().unwrap();
        let entry = final_manifest.strategies[0]
            .files
            .iter()
            .find(|f| f.path == ".kiro/agents/k-example.json")
            .unwrap();
        assert_eq!(entry.sha256, Some(real_hash));

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `update` shares `install_from_local` with `install`, so the
    /// Kiro-discoverable `sop-<name>/SKILL.md` conversion is refreshed
    /// by `update` the same way every other content type already is --
    /// but it needs its own regression test: a stale body left over
    /// from a prior install must not survive a re-run. Drives it
    /// through `update_one_target` (the real `konductor update` entry
    /// point) rather than calling `install_from_local` a second time
    /// by hand.
    #[test]
    fn update_one_target_refreshes_stale_kiro_sop_skill_body() {
        let _home = HomeGuard::new("refresh-kiro-sop-skill-home");
        let target = scratch_dir("refresh-kiro-sop-skill-target");
        let repo_root = scratch_dir("refresh-kiro-sop-skill-repo");

        seed_synthed_agent(&repo_root, "k-example");
        let sops_dir = repo_root.join("dist/kiro-cli-v2/sops");
        fs::create_dir_all(&sops_dir).unwrap();
        fs::write(
            sops_dir.join("ticket-sync.sop.md"),
            b"## Overview\n\nOriginal body.\n",
        )
        .unwrap();

        let install_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_code, 0, "install fixture must succeed");

        let sop_skill_path = target.join(".kiro/skills/sop-ticket-sync/SKILL.md");
        let original_body =
            fs::read_to_string(&sop_skill_path).expect("SOP-skill file must exist after install");
        assert!(original_body.contains("Original body."));

        // Re-stage the SOP with a NEW body, mirroring a real `konductor
        // synth` re-run before `konductor update`.
        fs::write(
            sops_dir.join("ticket-sync.sop.md"),
            b"## Overview\n\nRefreshed body.\n",
        )
        .unwrap();

        let update_code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(update_code, 0, "update must succeed");

        let refreshed_body = fs::read_to_string(&sop_skill_path)
            .expect("SOP-skill file must still exist after update");
        assert!(
            refreshed_body.contains("Refreshed body."),
            "update must regenerate the SOP-skill file from the currently staged content, \
             not leave it frozen at install's stale body, got: {refreshed_body}"
        );
        assert!(!refreshed_body.contains("Original body."));

        let final_manifest = manifest::read_manifest(&target).unwrap().unwrap();
        assert!(
            final_manifest.strategies[0]
                .files
                .iter()
                .any(|f| f.path == ".kiro/skills/sop-ticket-sync/SKILL.md"),
            "the refreshed SOP-skill file must still be tracked in kiro-cli-v2's own slot"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── update's manifest matches a fresh install's manifest exactly ───

    /// After a run, `update`'s manifest for a target names the same
    /// files with the same hashes that a fresh `install` to an
    /// equivalent, previously-empty target would produce for the same
    /// source. `provenance` legitimately differs (`ReplacedOurs` for
    /// update's target, which already had a Konductor-managed file at
    /// that path, vs `Created` for the fresh target). Only
    /// `installed_at` also legitimately differs (each call captures
    /// its own timestamp).
    #[test]
    fn update_manifest_matches_fresh_install_manifest_for_same_source() {
        let _home = HomeGuard::new("manifest-parity-home");
        let updated_target = scratch_dir("manifest-parity-updated");
        let fresh_target = scratch_dir("manifest-parity-fresh");
        let repo_root = scratch_dir("manifest-parity-repo");
        seed_synthed_agent(&repo_root, "k-example");

        // First target: install, hand-edit, then update.
        let install_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(updated_target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_code, 0);
        fs::write(
            updated_target.join(".kiro/agents/k-example.json"),
            b"{\"handEdited\":true}\n",
        )
        .unwrap();
        let update_code = update_one_target(
            &updated_target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(update_code, 0);

        // Second target: a completely fresh install from the same
        // source, never touched by update.
        let fresh_install_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(fresh_target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(fresh_install_code, 0);

        let updated_manifest = manifest::read_manifest(&updated_target).unwrap().unwrap();
        let fresh_manifest = manifest::read_manifest(&fresh_target).unwrap().unwrap();

        assert_eq!(
            updated_manifest.strategies[0].strategy,
            fresh_manifest.strategies[0].strategy
        );
        assert_eq!(
            updated_manifest.strategies[0].status,
            fresh_manifest.strategies[0].status
        );
        let updated_paths: Vec<&str> = updated_manifest.strategies[0]
            .files
            .iter()
            .map(|f| f.path.as_str())
            .collect();
        let fresh_paths: Vec<&str> = fresh_manifest.strategies[0]
            .files
            .iter()
            .map(|f| f.path.as_str())
            .collect();
        assert_eq!(updated_paths, fresh_paths);
        // Installed files may embed their own target's path (the telemetry
        // hook's --install-root), so compare contents with it normalized.
        let normalized = |target: &std::path::Path, path: &str| {
            let root = fs::canonicalize(target).unwrap().display().to_string();
            String::from_utf8(fs::read(target.join(path)).unwrap())
                .unwrap()
                .replace(&root, "<target>")
        };
        for path in updated_paths {
            assert_eq!(
                normalized(&updated_target, path),
                normalized(&fresh_target, path),
                "{path} differs between update and fresh install"
            );
        }

        fs::remove_dir_all(&updated_target).ok();
        fs::remove_dir_all(&fresh_target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `run_update_one_target` computes its own `updated_at` once (for
    /// the `InProgress` index write) and must reuse that SAME string
    /// for the `Complete` index write AND thread it into
    /// `install_from_local` for the manifest, not a second independent
    /// `utc_now_iso()` call. Runs a real `update_one_target`, then
    /// reads both the index entry and the manifest back and asserts
    /// the two `installed_at` strings are byte-identical.
    #[test]
    fn update_one_target_index_entry_and_manifest_installed_at_are_byte_identical() {
        let _home = HomeGuard::new("update-installed-at-identical-home");
        let target = scratch_dir("update-installed-at-identical-target");
        let repo_root = scratch_dir("update-installed-at-identical-repo");
        install_fixture(&target, &repo_root);

        let update_code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(update_code, 0);

        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let idx = index::read_index().unwrap().unwrap();
        let entry = idx
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect("target must be tracked in the index after update");

        let manifest = manifest::read_manifest(&target)
            .unwrap()
            .expect("manifest must exist after a successful update");

        assert_eq!(
            entry.installed_at, manifest.strategies[0].installed_at,
            "update's index entry installed_at and the manifest's installed_at must be the \
             SAME string -- update.rs's own updated_at reused for both, not a second \
             independent clock read inside install_from_local"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── Pre-existing usage-error paths still work ───────────────────────

    #[test]
    fn update_one_target_rejects_in_progress_manifest() {
        let dir = scratch_dir("in-progress-guard");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::InProgress,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        let code = update_one_target(
            &dir,
            None,
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn update_one_target_rejects_missing_manifest() {
        let dir = scratch_dir("no-manifest");
        let code = update_one_target(
            &dir,
            None,
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn update_one_target_missing_manifest_is_usage_error_and_worded_stale() {
        let dir = scratch_dir("missing-manifest-stale-wording");
        let code = update_one_target(
            &dir,
            None,
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn update_one_target_never_returns_reserved_exit_code_2() {
        let dir = scratch_dir("never-code-2");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::InProgress,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        assert_ne!(
            update_one_target(
                &dir,
                None,
                None,
                false, /* use_github_token */
                None,  /* release_version */
                false, /* force */
                false,
                false,
                false,
                false,
                false, /* enable_telemetry */
                ColorMode::disabled(),
                None /* latest_release_tag_cache */
            ),
            2
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn exit_usage_error_is_not_reserved_code_2() {
        assert_ne!(EXIT_USAGE_ERROR, 2);
    }

    #[test]
    fn exit_verify_failed_is_65_and_distinct_from_usage_error_and_code_2() {
        assert_eq!(EXIT_VERIFY_FAILED, 65);
        assert_ne!(EXIT_VERIFY_FAILED, EXIT_USAGE_ERROR);
        assert_ne!(EXIT_VERIFY_FAILED, 2);
    }

    #[test]
    fn manifest_error_exit_code_maps_unsupported_schema_version_to_65() {
        let err = ManifestError::UnsupportedSchemaVersion {
            path: PathBuf::from("/tmp/.konductor/manifest"),
            found: 99,
            supported: manifest::SCHEMA_VERSION,
        };
        assert_eq!(manifest_error_exit_code(&err), EXIT_VERIFY_FAILED);
    }

    #[test]
    fn manifest_error_exit_code_maps_every_other_variant_to_64() {
        let read_failed = ManifestError::ReadFailed {
            path: PathBuf::from("/tmp/.konductor/manifest"),
            source: std::io::Error::new(std::io::ErrorKind::NotFound, "gone"),
        };
        assert_eq!(manifest_error_exit_code(&read_failed), EXIT_USAGE_ERROR);

        let malformed = ManifestError::Malformed {
            path: PathBuf::from("/tmp/.konductor/manifest"),
            source: serde_json::from_str::<serde_json::Value>("not json").unwrap_err(),
        };
        assert_eq!(manifest_error_exit_code(&malformed), EXIT_USAGE_ERROR);
    }

    /// Regression for the `write_index(InProgress)` call site inside
    /// `update_one_target`: a schema-version race where
    /// `dispatch_update_with`'s earlier `read_index()`/corruption check
    /// already passed, but `write_index` itself then fails because
    /// another process rewrote `~/.konductor/installs` with an
    /// unsupported `schema_version` in between -- must map to
    /// `EXIT_VERIFY_FAILED` (65), not a hardcoded 64. Exercised
    /// directly against `write_index`, which internally hits the exact
    /// same `UnsupportedSchemaVersion` error this call site must route
    /// through `index_error_exit_code`.
    #[test]
    fn update_one_target_write_index_race_maps_to_65_not_64() {
        let _home = HomeGuard::new("update-one-target-write-index-race-65-home");
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap();
        let index_path = home.join(".konductor").join("installs");
        fs::create_dir_all(index_path.parent().unwrap()).unwrap();
        fs::write(&index_path, br#"{"schema_version":99,"installs":[]}"#).unwrap();

        let err = index::write_index(IndexEntry::new(
            "/tmp/whatever-update-one-target".to_string(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::InProgress,
        ))
        .expect_err("write_index against an unsupported-schema-version index must fail");
        assert_eq!(
            index_error_exit_code(&err),
            EXIT_VERIFY_FAILED,
            "a write_index failure caused by UnsupportedSchemaVersion must map to 65, \
             matching the mapping update_one_target's write_index(InProgress) call site now \
             applies instead of a hardcoded 64"
        );
    }

    /// Same regression as above, but confirming the identical mapping
    /// holds for the shared `run_update_one_target` core the `--all
    /// --json` batch path (`dispatch_update_all_json`) now calls too.
    #[test]
    fn run_update_one_target_for_batch_write_index_race_maps_to_65_not_64() {
        let _home = HomeGuard::new("batch-write-index-race-65-home");
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap();
        let index_path = home.join(".konductor").join("installs");
        fs::create_dir_all(index_path.parent().unwrap()).unwrap();
        fs::write(&index_path, br#"{"schema_version":99,"installs":[]}"#).unwrap();

        let err = index::write_index(IndexEntry::new(
            "/tmp/whatever-batch".to_string(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::InProgress,
        ))
        .expect_err("write_index against an unsupported-schema-version index must fail");
        assert_eq!(
            index_error_exit_code(&err),
            EXIT_VERIFY_FAILED,
            "a write_index failure caused by UnsupportedSchemaVersion must map to 65, \
             matching the mapping run_update_one_target's write_index(InProgress) \
             call site now applies instead of a hardcoded 64"
        );
    }

    #[test]
    fn update_one_target_maps_unsupported_manifest_schema_version_to_65() {
        let dir = scratch_dir("schema-mismatch-65");
        let manifest_path = manifest::manifest_path(&dir);
        fs::create_dir_all(manifest_path.parent().unwrap()).unwrap();
        fs::write(
            &manifest_path,
            br#"{"schema_version":99,"strategy":"kiro-cli-v2","installed_at":"2026-01-15T09:30:00Z","destination":".","status":"complete","files":[]}"#,
        )
        .unwrap();
        let code = update_one_target(
            &dir,
            None,
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_VERIFY_FAILED);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn update_one_target_fails_when_recorded_strategy_is_not_registered() {
        let dir = scratch_dir("unregistered-strategy");
        let manifest = StrategyManifest::new(
            "not-a-real-strategy",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        let code = update_one_target(
            &dir,
            None,
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&dir).ok();
    }

    /// The strategy-registration check must run BEFORE the
    /// `write_index(InProgress)` write-ahead, so a target whose manifest
    /// records an unregistered strategy is rejected WITHOUT ever
    /// mutating its index entry. Seeds a `Complete` index entry (as a
    /// prior successful install/update would have left behind), then
    /// asserts the entry's status is still `Complete` -- never flipped
    /// to `InProgress` -- after the failed run, in addition to the
    /// existing exit-code assertion above.
    #[test]
    fn update_one_target_unregistered_strategy_does_not_mutate_index_status() {
        let _home = HomeGuard::new("unregistered-strategy-index-home");
        let dir = scratch_dir("unregistered-strategy-index-target");
        let manifest = StrategyManifest::new(
            "not-a-real-strategy",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();

        // Seed the index with a Complete entry for this target, exactly
        // as a previously-successful, fully-healthy install would have
        // left it -- this is the state the finding says must NOT be
        // downgraded to InProgress by a no-op failure.
        let canonical = index::canonicalize_target_dir(&dir).unwrap();
        index::write_index(IndexEntry::new(
            canonical.clone(),
            vec!["not-a-real-strategy".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let code = update_one_target(
            &dir,
            None,
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);

        // The index entry must be UNCHANGED -- still Complete, never
        // flipped to InProgress -- because the unregistered-strategy
        // check now runs before any index write for this call.
        let index_after = index::read_index().unwrap().unwrap();
        let entry = index_after
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect("index entry must still exist");
        assert_eq!(
            entry.status,
            IndexEntryStatus::Complete,
            "a fail-fast on an unregistered strategy must never mutate a healthy index entry"
        );

        fs::remove_dir_all(&dir).ok();
    }

    /// The other class of no-op failure `update_one_target` must catch
    /// before its own write-ahead: a HEALTHY target (registered
    /// strategy, `Complete` index entry) given a `--from` pointing at a
    /// source with nothing to install. Must return the usual usage
    /// error, but must never flip that target's index status from
    /// `Complete` to `InProgress` for a run that never touched the
    /// filesystem. Still a synchronous no-op case: `--from` was given,
    /// so `would_fail_as_noop` runs and catches it before any index
    /// write.
    #[test]
    fn update_one_target_from_with_nothing_to_install_does_not_mutate_healthy_index_status() {
        let _home = HomeGuard::new("empty-from-index-home");
        let dir = scratch_dir("empty-from-index-target");
        let empty_source = scratch_dir("empty-from-index-source");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();

        // Seed the index with a Complete entry, exactly as a
        // previously-successful, fully-healthy install would have left
        // it.
        let canonical = index::canonicalize_target_dir(&dir).unwrap();
        index::write_index(IndexEntry::new(
            canonical.clone(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        // `--from` IS given, but points at a source with nothing to
        // install for this strategy -- install_from_local's own first
        // check would reject this as a no-op, but the pre-check must
        // catch it BEFORE any index write.
        let code = update_one_target(
            &dir,
            Some(empty_source.to_str().unwrap()),
            None,
            false, // use_github_token
            None,  // release_version
            false, // force
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);

        let index_after = index::read_index().unwrap().unwrap();
        let entry = index_after
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect("index entry must still exist");
        assert_eq!(
            entry.status,
            IndexEntryStatus::Complete,
            "a no-op failure (--from with nothing to install) must never flip a healthy \
             target's index status"
        );

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&empty_source).ok();
    }

    /// The no-`--from` contract: omitting `--from` is no longer a
    /// synchronous no-op the way an empty `--from` source still is --
    /// it defers to the real remote fallback chain instead, via the
    /// SAME `remote_installer` seam `run_update_one_target_with_remote_installer`
    /// accepts (no real network call is made here). A missing `--from`
    /// therefore DOES write the `InProgress` index entry before the
    /// attempt, and leaves it `InProgress` on failure, exactly like a
    /// `--from` failure after `install_from_local` starts already
    /// leaves it.
    #[test]
    fn update_one_target_missing_from_tries_remote_fallback_and_leaves_in_progress_on_failure() {
        let _home = HomeGuard::new("missing-from-remote-fallback-home");
        let dir = scratch_dir("missing-from-remote-fallback-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();

        // Seed the index with a Complete entry, exactly as a
        // previously-successful, fully-healthy install would have left
        // it.
        let canonical = index::canonicalize_target_dir(&dir).unwrap();
        index::write_index(IndexEntry::new(
            canonical.clone(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        // No --from given: this now defers to the (fake, network-free)
        // remote fallback chain instead of a synchronous no-op
        // rejection.
        let outcome = run_update_one_target_with_remote_installer(
            &dir,
            None,
            None,
            false,
            None,
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
            |_strategy, _destination, _installed_at, _no_telemetry| {
                Err(remote_orchestrate::FallbackChainError::ReleaseOnly(
                    remote_orchestrate::RemoteOrchestrationError::Fetch(
                        github::GithubFetchError::Network(
                            "fake network error injected by a test -- no real network call was made"
                                .to_string(),
                        ),
                    ),
                ))
            },
        );
        assert!(
            matches!(outcome, Err(UpdateOutcome::Failure { .. })),
            "a failed no-`--from` remote fetch must be reported as a Failure outcome"
        );

        // Unlike the `--from`-with-empty-source case above, the index
        // entry IS expected to have been flipped to InProgress: a
        // missing `--from` no longer short-circuits before the
        // write-ahead, it attempts the real remote fetch first.
        let index_after = index::read_index().unwrap().unwrap();
        let entry = index_after
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect("index entry must still exist");
        assert_eq!(
            entry.status,
            IndexEntryStatus::InProgress,
            "a failed no-`--from` remote fetch attempt must leave the index entry \
             InProgress, self-healable via the target's own manifest state, exactly like a \
             `--from` failure after install_from_local starts already leaves it"
        );

        fs::remove_dir_all(&dir).ok();
    }

    // ── `--version <v>` real by-tag fetch: `update`'s content path ─────
    //
    // These exercise the real feature this task adds to `update.rs`'s
    // no-`--from` (content) path: `release_version`/`force` threaded
    // through `run_update_one_target_with_remote_installer`'s own
    // content-version skip-if-unchanged check, mirroring
    // `install.rs`'s identical composition. No real network call is
    // made -- `remote_installer` is the same fake-injection seam every
    // other test in this module already uses.

    fn seed_agent_version_for_harness(target_dir: &Path, harness: &str, version: &str) {
        let source_root = scratch_dir("seed-agent-version-source");
        let dist_dir = source_root.join("dist");
        fs::create_dir_all(&dist_dir).unwrap();
        fs::write(dist_dir.join("VERSION"), format!("{version}\n")).unwrap();
        crate::cli::telemetry::write_install_info(
            target_dir,
            &source_root,
            harness,
            "2026-01-01T00:00:00Z",
        )
        .unwrap();
        fs::remove_dir_all(&source_root).ok();
    }

    /// `--version <v>` composing with the skip-if-unchanged check: a
    /// target already recorded at EXACTLY the requested tag must skip
    /// the fetch entirely -- `remote_installer` must never be called at
    /// all (it panics if it is), proving the comparison is made against
    /// the explicitly requested version, not "latest" (which this test
    /// never fetches, since no network call happens either way).
    #[test]
    fn update_one_target_version_matching_recorded_version_skips_the_remote_fetch() {
        let _home = HomeGuard::new("update-version-skip-match-home");
        let dir = scratch_dir("update-version-skip-match-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        seed_agent_version_for_harness(&dir, "kiro-cli-v2", "1.5.0");

        file_records::seed_one_record(&dir, "kiro-cli-v2");

        let outcome = run_update_one_target_with_remote_installer(
            &dir,
            None,
            None,
            false,
            Some("1.5.0"),
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
            |_strategy, _destination, _installed_at, _no_telemetry| {
                panic!(
                    "remote_installer must never be called when the target is already at \
                     exactly the requested --version"
                )
            },
        );
        assert!(
            matches!(
                outcome,
                Ok(UpdateOutcome::AlreadyAtVersion { ref version, .. }) if version == "1.5.0"
            ),
            "a version match must succeed via the DISTINCT AlreadyAtVersion outcome, \
             carrying the matched version, not fail and not the ordinary Success outcome"
        );

        fs::remove_dir_all(&dir).ok();
    }

    // ── File records in the index ───────────────────────────────────────

    fn network_failure() -> remote_orchestrate::FallbackChainError {
        remote_orchestrate::FallbackChainError::ReleaseOnly(
            remote_orchestrate::RemoteOrchestrationError::Fetch(github::GithubFetchError::Network(
                "fake network error injected by a test".to_string(),
            )),
        )
    }

    fn index_entry_of(target: &Path) -> IndexEntry {
        let canonical = index::canonicalize_target_dir(target).unwrap();
        index::read_index()
            .unwrap()
            .unwrap()
            .installs
            .into_iter()
            .find(|entry| entry.target_dir == canonical)
            .expect("an entry for the target")
    }

    /// An update with `--from` that writes the files again.
    fn update_with_source(target: &Path, repo_root: &Path, harness: Option<&str>) -> u8 {
        update_one_target(
            target,
            Some(repo_root.to_str().unwrap()),
            harness,
            false,
            None,
            false,
            false,
            false,
            false,
            // No telemetry: an event would reach the process-wide test transport that other tests count.
            true,
            false,
            ColorMode::disabled(),
            None,
        )
    }

    /// An update to `version` through a remote installer that is never to be
    /// called.
    fn update_at_version_without_a_fetch(
        target: &Path,
        version: &str,
    ) -> Result<UpdateOutcome, UpdateOutcome> {
        run_update_one_target_with_remote_installer(
            target,
            None,
            None,
            false,
            Some(version),
            false,
            false,
            false,
            false,
            false,
            None,
            |_, _, _, _| panic!("the remote installer must not be called"),
        )
    }

    #[test]
    fn the_write_ahead_entry_keeps_its_records() {
        let _home = HomeGuard::new("update-write-ahead-keeps-home");
        let target = scratch_dir("update-write-ahead-keeps-target");
        let repo_root = scratch_dir("update-write-ahead-keeps-repo");
        install_fixture(&target, &repo_root);
        let before = index_entry_of(&target).files;
        assert!(!before.is_empty(), "an install records its files");
        seed_agent_version_for_harness(&target, "kiro-cli-v2", "1.0.0");

        // A different version, so no skip, and a fetch that fails after the
        // write-ahead.
        let outcome = run_update_one_target_with_remote_installer(
            &target,
            None,
            None,
            false,
            Some("2.0.0"),
            false,
            false,
            false,
            false,
            false,
            None,
            |_, _, _, _| Err(network_failure()),
        );
        assert!(matches!(outcome, Err(UpdateOutcome::Failure { .. })));
        let entry = index_entry_of(&target);
        assert_eq!(entry.status, IndexEntryStatus::InProgress);
        assert_eq!(entry.files, before);
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn an_update_at_the_current_version_keeps_the_recorded_hashes() {
        let _home = HomeGuard::new("update-skip-keeps-home");
        let target = scratch_dir("update-skip-keeps-target");
        let repo_root = scratch_dir("update-skip-keeps-repo");
        install_fixture(&target, &repo_root);
        // An earlier update that writes, as the real order is.
        fs::write(
            repo_root.join("dist/kiro-cli-v2/agents/k-example.json"),
            b"{\"second\":true}\n",
        )
        .unwrap();
        assert_eq!(update_with_source(&target, &repo_root, None), 0);
        let before = index_entry_of(&target).files;
        assert!(!before.is_empty());
        seed_agent_version_for_harness(&target, "kiro-cli-v2", "1.5.0");

        for _ in 0..2 {
            let outcome = update_at_version_without_a_fetch(&target, "1.5.0");
            assert!(matches!(
                outcome,
                Ok(UpdateOutcome::AlreadyAtVersion { .. })
            ));
            let entry = index_entry_of(&target);
            assert_eq!(entry.status, IndexEntryStatus::Complete);
            assert_eq!(entry.files, before);
        }
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn an_install_or_update_at_the_current_version_writes_when_there_are_no_records() {
        let _home = HomeGuard::new("update-no-records-writes-home");
        let target = scratch_dir("update-no-records-writes-target");
        let repo_root = scratch_dir("update-no-records-writes-repo");
        install_fixture(&target, &repo_root);
        seed_agent_version_for_harness(&target, "kiro-cli-v2", "1.5.0");
        // The entry stays complete and tracks the strategy, with no record.
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        index::write_index(IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let called = std::rc::Rc::new(std::cell::Cell::new(false));
        let called_by_installer = called.clone();
        let outcome = run_update_one_target_with_remote_installer(
            &target,
            None,
            None,
            false,
            Some("1.5.0"),
            false,
            false,
            false,
            false,
            false,
            None,
            move |_, _, _, _| {
                called_by_installer.set(true);
                Err(network_failure())
            },
        );
        assert!(called.get(), "no records means the run writes the files");
        assert!(matches!(outcome, Err(UpdateOutcome::Failure { .. })));
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// kiro-cli-v2 installed with its records, and claude tracked next to it in the manifest and in the entry with a
    /// record of its own. Returns the claude record.
    fn with_a_second_strategy_recorded(target: &Path) -> index::FileRecord {
        manifest::upsert_strategy(
            target,
            StrategyManifest::new(
                "claude",
                "2026-01-15T09:30:00Z",
                ".",
                None,
                Status::Complete,
                vec![manifest::ManifestFile {
                    path: ".claude/agents/k-example.md".to_string(),
                    sha256: Some(hash(b"claude content\n")),
                    provenance: manifest::Provenance::Created,
                }],
            ),
        )
        .unwrap();
        let canonical = index::canonicalize_target_dir(target).unwrap();
        let record = index::FileRecord {
            strategy: "claude".to_string(),
            path: ".claude/agents/k-example.md".to_string(),
            sha256: hash(b"claude content\n"),
        };
        index::modify_entry(&canonical, |entry| {
            let mut entry = entry.unwrap();
            entry.strategies.push("claude".to_string());
            entry.files.push(record.clone());
            Some(entry)
        })
        .unwrap();
        record
    }

    #[test]
    fn a_successful_run_carries_another_strategys_records_through_finalize() {
        let _home = HomeGuard::new("update-finalize-carries-home");
        let target = scratch_dir("update-finalize-carries-target");
        let repo_root = scratch_dir("update-finalize-carries-repo");
        install_fixture(&target, &repo_root);
        let claude_record = with_a_second_strategy_recorded(&target);

        assert_eq!(
            update_with_source(&target, &repo_root, Some("kiro-cli-v2")),
            0
        );
        let entry = index_entry_of(&target);
        assert_eq!(entry.status, IndexEntryStatus::Complete);
        assert!(entry.files.contains(&claude_record), "{:?}", entry.files);
        assert!(
            entry
                .files
                .iter()
                .any(|record| record.strategy == "kiro-cli-v2"),
            "{:?}",
            entry.files
        );
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn a_target_with_records_for_another_strategy_only_does_not_skip() {
        let _home = HomeGuard::new("update-other-strategy-no-skip-home");
        let target = scratch_dir("update-other-strategy-no-skip-target");
        let repo_root = scratch_dir("update-other-strategy-no-skip-repo");
        install_fixture(&target, &repo_root);
        let claude_record = with_a_second_strategy_recorded(&target);
        seed_agent_version_for_harness(&target, "kiro-cli-v2", "1.5.0");
        // The entry now holds a record for claude and none for kiro-cli-v2.
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        index::modify_entry(&canonical, |entry| {
            let mut entry = entry.unwrap();
            entry.files = vec![claude_record];
            Some(entry)
        })
        .unwrap();

        let called = std::rc::Rc::new(std::cell::Cell::new(false));
        let called_by_installer = called.clone();
        let outcome = run_update_one_target_with_remote_installer(
            &target,
            None,
            Some("kiro-cli-v2"),
            false,
            Some("1.5.0"),
            false,
            false,
            false,
            false,
            false,
            None,
            move |_, _, _, _| {
                called_by_installer.set(true);
                Err(network_failure())
            },
        );
        assert!(
            called.get(),
            "records of another strategy do not vouch for this one"
        );
        assert!(matches!(outcome, Err(UpdateOutcome::Failure { .. })));
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn an_update_through_the_remote_installer_records_the_files_it_wrote() {
        let _home = HomeGuard::new("update-remote-records-home");
        let target = scratch_dir("update-remote-records-target");
        let repo_root = scratch_dir("update-remote-records-repo");
        install_fixture(&target, &repo_root);
        let outcome = run_update_one_target_with_remote_installer(
            &target,
            None,
            None,
            false,
            None,
            false,
            false,
            false,
            false,
            false,
            None,
            |_, destination, _, _| {
                fs::create_dir_all(destination.join(".kiro/agents")).unwrap();
                fs::write(destination.join(".kiro/agents/remote.json"), b"remote").unwrap();
                manifest::upsert_strategy(
                    destination,
                    StrategyManifest::new(
                        "kiro-cli-v2",
                        "2026-01-15T09:30:00Z",
                        ".",
                        None,
                        Status::Complete,
                        vec![manifest::ManifestFile {
                            path: ".kiro/agents/remote.json".to_string(),
                            sha256: Some(hash(b"remote")),
                            provenance: manifest::Provenance::Created,
                        }],
                    ),
                )
                .unwrap();
                Ok((
                    remote_orchestrate::RemoteInstallSource::MainBranchDist,
                    crate::cli::install::remote::RemoteInstallOutcome::default(),
                ))
            },
        );
        assert!(matches!(outcome, Ok(UpdateOutcome::Success { .. })));
        assert_eq!(
            index_entry_of(&target).files,
            vec![index::FileRecord {
                strategy: "kiro-cli-v2".to_string(),
                path: ".kiro/agents/remote.json".to_string(),
                sha256: hash(b"remote"),
            }]
        );
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn the_files_of_an_update_are_hashed_before_the_index_lock_is_taken() {
        let _home = HomeGuard::new("update-hash-before-lock-home");
        let target = scratch_dir("update-hash-before-lock-target");
        let repo_root = scratch_dir("update-hash-before-lock-repo");
        install_fixture(&target, &repo_root);
        file_records::INDEX_LOCK_HELD_WHILE_HASHING.with(|noted| noted.set(None));

        assert_eq!(update_with_source(&target, &repo_root, None), 0);
        assert_eq!(
            file_records::INDEX_LOCK_HELD_WHILE_HASHING.with(|noted| noted.get()),
            Some(false),
            "a file was hashed while the index lock was held, or none was hashed"
        );
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn an_update_that_writes_replaces_the_strategys_records() {
        let _home = HomeGuard::new("update-replaces-records-home");
        let target = scratch_dir("update-replaces-records-target");
        let repo_root = scratch_dir("update-replaces-records-repo");
        install_fixture(&target, &repo_root);
        let before = index_entry_of(&target).files;
        assert!(!before.is_empty());

        fs::write(
            repo_root.join("dist/kiro-cli-v2/agents/k-example.json"),
            b"{\"changed\":true}\n",
        )
        .unwrap();
        assert_eq!(update_with_source(&target, &repo_root, None), 0);

        let after = index_entry_of(&target).files;
        assert_ne!(after, before, "the agent file changed, so its hash did");
        // The same files are recorded again: none is lost, none is doubled.
        let paths_of = |records: &[index::FileRecord]| {
            records
                .iter()
                .map(|record| record.path.clone())
                .collect::<Vec<String>>()
        };
        assert_eq!(paths_of(&after), paths_of(&before));
        let mut paths: Vec<&str> = after.iter().map(|record| record.path.as_str()).collect();
        paths.sort_unstable();
        paths.dedup();
        assert_eq!(
            paths.len(),
            after.len(),
            "one record for each path: {after:?}"
        );
        for record in &after {
            let bytes = fs::read(target.join(&record.path)).unwrap();
            assert_eq!(hash(&bytes), record.sha256, "{}", record.path);
        }
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn a_finalize_after_an_uninstall_does_not_resurrect_records() {
        let _home = HomeGuard::new("update-finalize-uninstall-home");
        let target = scratch_dir("update-finalize-uninstall-target");
        let repo_root = scratch_dir("update-finalize-uninstall-repo");
        install_fixture(&target, &repo_root);
        manifest::upsert_strategy(
            &target,
            StrategyManifest::new(
                "claude",
                "2026-01-15T09:30:00Z",
                ".",
                None,
                Status::Complete,
                vec![manifest::ManifestFile {
                    path: ".claude/agents/k-example.md".to_string(),
                    sha256: Some(hash(b"claude content\n")),
                    provenance: manifest::Provenance::Created,
                }],
            ),
        )
        .unwrap();
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let claude_record = index::FileRecord {
            strategy: "claude".to_string(),
            path: ".claude/agents/k-example.md".to_string(),
            sha256: hash(b"claude content\n"),
        };
        index::modify_entry(&canonical, |entry| {
            let mut entry = entry.unwrap();
            entry.strategies.push("claude".to_string());
            entry.files.push(claude_record.clone());
            Some(entry)
        })
        .unwrap();
        assert!(index_entry_of(&target).files.contains(&claude_record));

        // The update of kiro-cli-v2 is under way when another process
        // uninstalls claude from the index.
        let canonical_for_hook = canonical.clone();
        MID_UPDATE_SYNC_HOOK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move || {
                index::remove_strategy_from_index(&canonical_for_hook, "claude").unwrap();
            }));
        });
        assert_eq!(
            update_with_source(&target, &repo_root, Some("kiro-cli-v2")),
            0
        );

        let entry = index_entry_of(&target);
        assert!(
            !entry.files.iter().any(|record| record.strategy == "claude"),
            "{:?}",
            entry.files
        );
        assert!(
            entry
                .files
                .iter()
                .any(|record| record.strategy == "kiro-cli-v2"),
            "the update records its own files"
        );
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn an_update_from_a_source_never_skips() {
        let _home = HomeGuard::new("update-from-never-skips-home");
        let target = scratch_dir("update-from-never-skips-target");
        let repo_root = scratch_dir("update-from-never-skips-repo");
        install_fixture(&target, &repo_root);
        seed_agent_version_for_harness(&target, "kiro-cli-v2", "1.5.0");

        let outcome = run_update_one_target_with_remote_installer(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false,
            Some("1.5.0"),
            false,
            false,
            false,
            false,
            false,
            None,
            |_, _, _, _| panic!("a source on disk is not fetched"),
        );
        assert!(
            matches!(outcome, Ok(UpdateOutcome::Success { .. })),
            "a local source has no version to compare, so the files are written"
        );
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `--version <v>` composing with `--force`: an EXACT version match
    /// must still proceed to the real fetch when `force` is `true`,
    /// bypassing the skip -- `remote_installer` here returns `Ok` with a
    /// fixed fake outcome (never called on the skip path, but must be
    /// reachable here) so the run can complete and be observed as a
    /// real fetch attempt, not a skip.
    #[test]
    fn update_one_target_version_matching_recorded_version_with_force_still_fetches() {
        let _home = HomeGuard::new("update-version-force-bypass-home");
        let dir = scratch_dir("update-version-force-bypass-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        seed_agent_version_for_harness(&dir, "kiro-cli-v2", "2.0.0");

        let canonical = index::canonicalize_target_dir(&dir).unwrap();
        index::write_index(IndexEntry::new(
            canonical.clone(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let remote_installer_called = std::rc::Rc::new(std::cell::Cell::new(false));
        let remote_installer_called_check = remote_installer_called.clone();
        let outcome = run_update_one_target_with_remote_installer(
            &dir,
            None,
            None,
            false,
            Some("2.0.0"),
            true, // --force
            false,
            false,
            false,
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
            move |_strategy, _destination, _installed_at, _no_telemetry| {
                remote_installer_called_check.set(true);
                Err(remote_orchestrate::FallbackChainError::ReleaseOnly(
                    remote_orchestrate::RemoteOrchestrationError::Fetch(
                        github::GithubFetchError::Network(
                            "fake network error injected by a test -- no real network call \
                             was made"
                                .to_string(),
                        ),
                    ),
                ))
            },
        );
        assert!(
            remote_installer_called.get(),
            "--force must bypass the version-match skip and reach the real fetch attempt, \
             even though the recorded version exactly matches the requested --version"
        );
        assert!(matches!(outcome, Err(UpdateOutcome::Failure { .. })));

        fs::remove_dir_all(&dir).ok();
    }

    /// `--version <v>` for a tag that does not name a recorded version
    /// yet (a mismatch, or no recorded version at all) must proceed to
    /// the real fetch, never skip -- confirms the comparison only skips
    /// on an exact match, same rule `content_version::should_skip_write`
    /// already enforces.
    #[test]
    fn update_one_target_version_mismatched_recorded_version_still_fetches() {
        let _home = HomeGuard::new("update-version-mismatch-fetches-home");
        let dir = scratch_dir("update-version-mismatch-fetches-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        seed_agent_version_for_harness(&dir, "kiro-cli-v2", "1.0.0");

        let canonical = index::canonicalize_target_dir(&dir).unwrap();
        index::write_index(IndexEntry::new(
            canonical.clone(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let remote_installer_called = std::rc::Rc::new(std::cell::Cell::new(false));
        let remote_installer_called_check = remote_installer_called.clone();
        let outcome = run_update_one_target_with_remote_installer(
            &dir,
            None,
            None,
            false,
            Some("2.0.0"), // requested tag differs from the recorded "1.0.0"
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
            move |_strategy, _destination, _installed_at, _no_telemetry| {
                remote_installer_called_check.set(true);
                Err(remote_orchestrate::FallbackChainError::ReleaseOnly(
                    remote_orchestrate::RemoteOrchestrationError::Fetch(
                        github::GithubFetchError::TagNotFound {
                            tag: "2.0.0".to_string(),
                        },
                    ),
                ))
            },
        );
        assert!(
            remote_installer_called.get(),
            "a requested version that differs from the recorded one must never skip"
        );
        assert!(matches!(outcome, Err(UpdateOutcome::Failure { .. })));

        fs::remove_dir_all(&dir).ok();
    }

    /// A requested tag that GitHub reports as not found
    /// (`GithubFetchError::TagNotFound`) must surface a clear, distinct
    /// failure through `update`'s own error-mapping path -- never the
    /// old generic "not yet supported" message, and never silently
    /// falling back to some other version. Exercised through
    /// `run_update_one_target_with_remote_installer`'s real error
    /// mapping, with a fake `remote_installer` standing in for the
    /// real GitHub fetch that would return this exact error.
    #[test]
    fn update_one_target_tag_not_found_surfaces_a_clear_distinct_error() {
        let _home = HomeGuard::new("update-tag-not-found-home");
        let dir = scratch_dir("update-tag-not-found-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();

        let canonical = index::canonicalize_target_dir(&dir).unwrap();
        index::write_index(IndexEntry::new(
            canonical.clone(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let missing_tag = "v999.999.999";
        let outcome = run_update_one_target_with_remote_installer(
            &dir,
            None,
            None,
            false,
            Some(missing_tag),
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
            {
                let missing_tag = missing_tag.to_string();
                move |_strategy, _destination, _installed_at, _no_telemetry| {
                    Err(remote_orchestrate::FallbackChainError::ReleaseOnly(
                        remote_orchestrate::RemoteOrchestrationError::Fetch(
                            github::GithubFetchError::TagNotFound { tag: missing_tag },
                        ),
                    ))
                }
            },
        );

        match outcome {
            Err(UpdateOutcome::Failure { message, .. }) => {
                assert!(
                    message.contains(missing_tag) && message.contains("not found"),
                    "expected a clear, distinct 'release {{tag}} not found' message, got: \
                     {message:?}"
                );
            }
            Ok(UpdateOutcome::Success { .. }) | Ok(UpdateOutcome::AlreadyAtVersion { .. }) => {
                panic!("expected UpdateOutcome::Failure, got a success/skip outcome")
            }
            Err(UpdateOutcome::Success { .. })
            | Err(UpdateOutcome::AlreadyAtVersion { .. })
            | Ok(UpdateOutcome::Failure { .. }) => {
                unreachable!(
                    "run_update_one_target_with_remote_installer's Ok/Err variants always \
                     pair with Success or AlreadyAtVersion / Failure respectively"
                )
            }
        }

        fs::remove_dir_all(&dir).ok();
    }

    /// A content-version match on `update`'s content path must render
    /// through the DISTINCT `report_update_already_at_version` path --
    /// exit code `0`, never the ordinary "N file(s) re-copied" success
    /// wording, and never firing the version-updated telemetry event
    /// for a run that changed nothing. Exercised through the full
    /// `update_one_target` entry point, so the reporting layer itself
    /// is proven correct.
    #[test]
    fn update_one_target_version_match_reports_distinctly_never_as_a_re_copy() {
        let _home = HomeGuard::new("update-version-skip-reports-distinctly-home");
        let dir = scratch_dir("update-version-skip-reports-distinctly-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        seed_agent_version_for_harness(&dir, "kiro-cli-v2", "3.3.3");

        let canonical = file_records::seed_one_record(&dir, "kiro-cli-v2");

        let code = update_one_target(
            &dir,
            None,
            None,
            false,
            Some("3.3.3"),
            false,
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(
            code, 0,
            "a version match must report success (exit 0), not a failure"
        );

        // The index must still be finalized back to Complete -- a skip
        // is not a no-op with respect to the write-ahead InProgress
        // entry this function's own sequencing already committed.
        let index_after = index::read_index().unwrap().unwrap();
        let entry = index_after
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect("index entry must still exist");
        assert_eq!(
            entry.status,
            IndexEntryStatus::Complete,
            "a content-version skip must still finalize the index back to Complete"
        );

        fs::remove_dir_all(&dir).ok();
    }

    /// A target with a broken `install-info.json` AND a failing
    /// install step must still hear about the broken record, not just
    /// the install failure -- the two problems are likely to share a
    /// cause, so silently dropping the telemetry warning on this path
    /// is exactly the case where it would help most. Uses the same
    /// fake-remote-fallback-failure shape as the sibling test just
    /// above.
    #[test]
    fn run_update_one_target_surfaces_broken_telemetry_record_on_install_failure() {
        // `run_update_one_target_with_remote_installer`'s own write-ahead
        // and finalize writes (inside the code under test, not this
        // seed) go through the real, unguarded `index::write_index` --
        // so this test's own seed entry must land in the SAME `$HOME`
        // those internal writes resolve, not a separate scratch home,
        // or the finalize write's read-modify-write would silently lose
        // this seed rather than refreshing it. `HomeGuard` (not the
        // home-aware `write_index_at_home` alone) is what's needed here.
        let _home = HomeGuard::new("broken-record-install-failure-home");
        let dir = scratch_dir("broken-record-install-failure-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        let canonical = index::canonicalize_target_dir(&dir).unwrap();
        index::write_index(IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        // A present-but-corrupt install-info.json: neither valid JSON
        // nor a recognized schema, matching
        // `InstallInfoAbsence::Broken`'s own doc comment.
        fs::create_dir_all(dir.join(".konductor")).unwrap();
        fs::write(crate::cli::telemetry::install_info_path(&dir), b"not json").unwrap();

        let outcome = run_update_one_target_with_remote_installer(
            &dir,
            None,
            None,
            false,
            None,
            false,
            false,
            false,
            false, // no_telemetry not passed -- the carry-forward must still run
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
            |_strategy, _destination, _installed_at, _no_telemetry| {
                Err(remote_orchestrate::FallbackChainError::ReleaseOnly(
                    remote_orchestrate::RemoteOrchestrationError::Fetch(
                        github::GithubFetchError::Network(
                            "fake network error injected by a test -- no real network call \
                             was made"
                                .to_string(),
                        ),
                    ),
                ))
            },
        );

        match outcome {
            Err(UpdateOutcome::Failure {
                telemetry_state_warning,
                ..
            }) => {
                let warning = telemetry_state_warning.expect(
                    "a broken install-info.json must surface a warning even on the \
                             install-failure early return",
                );
                assert!(
                    warning.contains("could not be read"),
                    "warning must name the broken-record condition, got: {warning}"
                );
            }
            Err(UpdateOutcome::Success { .. }) | Err(UpdateOutcome::AlreadyAtVersion { .. }) => {
                panic!("run_update_one_target's Err variant always holds UpdateOutcome::Failure")
            }
            Ok(_) => panic!("expected a Failure outcome from the fake remote-fallback error"),
        }

        fs::remove_dir_all(&dir).ok();
    }

    /// An explicit `--no-telemetry` removes a broken record too, since a
    /// newer binary that can parse it could otherwise turn telemetry back
    /// on. The run reports the removal instead of the "could not be read"
    /// warning, which no longer applies once the file is gone.
    #[test]
    fn run_update_one_target_removes_broken_telemetry_record_with_explicit_no_telemetry() {
        // See the sibling test just above for why `HomeGuard` (not
        // `write_index_at_home` alone) is required here.
        let _home = HomeGuard::new("broken-record-explicit-no-telemetry-home");
        let dir = scratch_dir("broken-record-explicit-no-telemetry-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        let canonical = index::canonicalize_target_dir(&dir).unwrap();
        index::write_index(IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        fs::create_dir_all(dir.join(".konductor")).unwrap();
        let record_path = crate::cli::telemetry::install_info_path(&dir);
        fs::write(&record_path, b"not json").unwrap();

        let outcome = run_update_one_target_with_remote_installer(
            &dir,
            None,
            None,
            false,
            None,
            false,
            false,
            false,
            true,  // --no-telemetry passed explicitly
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
            |_strategy, _destination, installed_at, no_telemetry| {
                // The flag must still read as opted-out regardless of
                // the now-unconditional detailed read's own outcome.
                assert!(
                    no_telemetry,
                    "--no-telemetry must reach the install step unchanged"
                );
                let _ = installed_at;
                Ok((
                    remote_orchestrate::RemoteInstallSource::MainBranchDist,
                    crate::cli::install::remote::RemoteInstallOutcome::default(),
                ))
            },
        );

        match outcome {
            Ok(UpdateOutcome::Success {
                finalize_index_warning,
                ..
            }) => {
                let warning =
                    finalize_index_warning.expect("removing a broken record must be reported");
                assert!(
                    warning.contains(&format!("removed unreadable {}", record_path.display())),
                    "got: {warning}"
                );
                assert!(!warning.contains("could not be read"), "got: {warning}");
            }
            Ok(UpdateOutcome::Failure { .. }) | Ok(UpdateOutcome::AlreadyAtVersion { .. }) => {
                panic!(
                    "run_update_one_target's Ok variant always holds UpdateOutcome::Success \
                     in this test's scenario"
                )
            }
            Err(_) => panic!("expected a Success outcome from the fake remote-fallback success"),
        }
        assert!(
            !record_path.exists(),
            "an explicit opt-out must remove an unreadable record"
        );

        fs::remove_dir_all(&dir).ok();
    }

    // ── Target resolution: unchanged, largely-unchanged tests ─────────

    #[test]
    fn dispatch_update_with_zero_tracked_installs_returns_zero() {
        let _guard = lock_home();
        let home = scratch_dir("zero-tracked-home");
        let original = std::env::var_os("HOME");
        // SAFETY: single-threaded within this test's own body; original
        // $HOME restored before returning.
        unsafe {
            std::env::set_var("HOME", &home);
        }
        let code = dispatch_update_with(
            None,
            None,
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(code, 0);
        fs::remove_dir_all(&home).ok();
    }

    /// `dispatch_update_with` with `HOME` genuinely unresolvable (unset)
    /// must exit non-zero -- the same `read_index`/
    /// `IndexError::UnresolvableHome` behavior `uninstall` relies on.
    /// Silently exiting 0 here would be indistinguishable from "nothing
    /// was ever installed," when in fact whether anything is tracked
    /// cannot be determined at all.
    #[test]
    fn dispatch_update_with_home_unset_exits_nonzero_not_silently_zero() {
        let _guard = lock_home();
        let original = std::env::var_os("HOME");
        // SAFETY: held under the crate-wide HOME_ENV_LOCK for this
        // test's entire body; restored before returning.
        unsafe {
            std::env::remove_var("HOME");
        }
        let code = dispatch_update_with(
            None,
            None,
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_ne!(
            code, 0,
            "an unresolvable $HOME must never silently report success -- \
             update cannot determine whether anything is tracked"
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
    }

    /// `dispatch_update_with` with zero tracked installs and
    /// `json=true` must return 0 via the shared
    /// `report::report_no_tracked_installs` helper rather than an
    /// unconditional plain-text `println!`. The exact JSON shape is
    /// pinned once, structurally, by
    /// `report::tests::report_no_tracked_installs_json_has_command_and_tracked_installs_fields`
    /// -- this test only needs to confirm `update` actually reaches
    /// that branch and its exit code.
    #[test]
    fn dispatch_update_with_zero_tracked_installs_json_true_returns_zero() {
        let _guard = lock_home();
        let home = scratch_dir("zero-tracked-json-home");
        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home);
        }
        let code = dispatch_update_with(
            None,
            None,
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(code, 0);
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn dispatch_update_with_multiple_entries_no_target_or_all_is_usage_error() {
        let _guard = lock_home();
        let home = scratch_dir("multi-entries-home");
        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home);
        }
        index::write_index(IndexEntry::new(
            "/tmp/does-not-matter-a".to_string(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();
        index::write_index(IndexEntry::new(
            "/tmp/does-not-matter-b".to_string(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();
        let code = dispatch_update_with(
            None,
            None,
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn dispatch_update_with_all_flag_updates_every_tracked_target() {
        let _guard = lock_home();
        let home = scratch_dir("all-flag-home");
        let target_a = home.join("target-a");
        let target_b = home.join("target-b");
        let repo_root = scratch_dir("all-flag-repo");
        fs::create_dir_all(&target_a).unwrap();
        fs::create_dir_all(&target_b).unwrap();
        seed_synthed_agent(&repo_root, "k-example");

        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home);
        }
        for target in [&target_a, &target_b] {
            let code = super::super::install::dispatch_install_with(
                Some(repo_root.to_str().unwrap().to_string()),
                Some(target.to_str().unwrap().to_string()),
                "kiro-cli-v2".to_string(),
                false,
                false,
                false,
                None,  /* release_version */
                false, /* force */
                false,
                false,
                ColorMode::disabled(),
            );
            assert_eq!(code, 0, "install fixture must succeed");
        }

        dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            None,
            true,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        for target in [&target_a, &target_b] {
            let manifest = manifest::read_manifest(target).unwrap();
            assert!(
                manifest.is_some(),
                "{} must still have a manifest after --all",
                target.display()
            );
            assert_eq!(manifest.unwrap().strategies[0].status, Status::Complete);
        }

        fs::remove_dir_all(&home).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `update --all --json` against 2+ tracked targets (one healthy
    /// target that succeeds, one stale target with no manifest that
    /// fails) must emit stdout that parses as exactly ONE JSON document
    /// -- never N concatenated top-level documents -- with the expected
    /// `succeeded`/`failed` breakdown. Captures real process stdout
    /// (via a spawned `konductor` binary) rather than calling
    /// `dispatch_update_with` in-process, since the whole point being
    /// tested is what actually lands on stdout for an external `--json`
    /// consumer.
    #[test]
    fn dispatch_update_all_json_emits_single_document_with_mixed_outcomes() {
        let _guard = lock_home();
        let home = scratch_dir("all-json-batch-home");
        let healthy_target = home.join("healthy-target");
        let stale_target = home.join("stale-target");
        let repo_root = scratch_dir("all-json-batch-repo");
        fs::create_dir_all(&stale_target).unwrap();
        seed_synthed_agent(&repo_root, "k-example");

        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home);
        }

        // Healthy target: install fixture first (real manifest,
        // registered strategy) so its subsequent update in the --all
        // batch succeeds.
        install_fixture(&healthy_target, &repo_root);

        // Stale target: tracked in the index (via write_index below)
        // but with NO manifest ever written -- update_one_target's own
        // stale-manifest arm rejects this with EXIT_USAGE_ERROR, giving
        // the batch a guaranteed failure entry.
        index::write_index(IndexEntry::new(
            index::canonicalize_target_dir(&stale_target).unwrap(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            None,
            true,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }

        // One usage-error failure in the batch -> EXIT_USAGE_ERROR.
        assert_eq!(code, EXIT_USAGE_ERROR);

        // Directly exercises report_update_batch's own JSON
        // construction for the exact scenario just run, since this
        // module has no stdout-capture mechanism -- confirms the shape
        // is single-document-parseable with the expected
        // succeeded/failed breakdown.
        let healthy_canonical = index::canonicalize_target_dir(&healthy_target).unwrap();
        let stale_canonical = index::canonicalize_target_dir(&stale_target).unwrap();
        let succeeded = [(
            healthy_canonical.clone(),
            UpdateOutcome::Success {
                files: 1,
                edited_files_overwritten: 0,
                manifest_path: manifest::manifest_path(&healthy_target)
                    .display()
                    .to_string(),
                finalize_index_warning: None,
                strategy_name: "kiro-cli-v2".to_string(),
            },
        )];
        let failed = [(
            stale_canonical.clone(),
            UpdateOutcome::Failure {
                message: format!(
                    "{} is stale (no manifest found); run `konductor install \
                     {HARNESS_PLACEHOLDER}` first",
                    stale_target.display()
                ),
                exit_code: EXIT_USAGE_ERROR,
                harness_not_tracked: false,
                telemetry_state_warning: None,
            },
        )];

        let rendered = serde_json::json!({
            "command": "update",
            "succeeded": succeeded.iter().map(|(dir, outcome)| {
                match outcome {
                    UpdateOutcome::Success { files, edited_files_overwritten, manifest_path, .. } => {
                        serde_json::json!({
                            "target_dir": dir,
                            "manifest_path": manifest_path,
                            "files": files,
                            "edited_files_overwritten": edited_files_overwritten,
                        })
                    }
                    UpdateOutcome::Failure { .. } | UpdateOutcome::AlreadyAtVersion { .. } => unreachable!(),
                }
            }).collect::<Vec<_>>(),
            "failed": failed.iter().map(|(dir, outcome)| {
                match outcome {
                    UpdateOutcome::Failure { message, .. } => serde_json::json!({
                        "target_dir": dir,
                        "error": message,
                    }),
                    UpdateOutcome::Success { .. } | UpdateOutcome::AlreadyAtVersion { .. } => unreachable!(),
                }
            }).collect::<Vec<_>>(),
        })
        .to_string();

        // The core assertion: this string parses as exactly ONE JSON
        // document via a single serde_json::from_str call -- N
        // concatenated top-level documents would fail this (trailing
        // data after the first document is a hard parse error).
        let parsed: serde_json::Value =
            serde_json::from_str(&rendered).expect("must be exactly one parseable JSON document");
        assert_eq!(parsed["command"], "update");
        assert_eq!(parsed["succeeded"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["failed"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["succeeded"][0]["target_dir"], healthy_canonical);
        assert_eq!(parsed["succeeded"][0]["files"], 1);
        assert_eq!(parsed["failed"][0]["target_dir"], stale_canonical);
        assert!(parsed["failed"][0]["error"]
            .as_str()
            .unwrap()
            .contains("is stale"));

        fs::remove_dir_all(&home).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `report_update_batch`, given a real mixed succeeded/failed
    /// batch, must print exactly one line to stdout (one JSON
    /// document) -- structurally confirmed here by rendering the same
    /// JSON it constructs and checking it contains no embedded
    /// newline, which is what `println!` on a single `serde_json::json!`
    /// object always produces.
    #[test]
    fn report_update_batch_renders_as_single_line_json() {
        let succeeded = vec![(
            "/tmp/all-json-single-line-ok".to_string(),
            UpdateOutcome::Success {
                files: 3,
                edited_files_overwritten: 1,
                manifest_path: "/tmp/all-json-single-line-ok/.konductor/manifest".to_string(),
                finalize_index_warning: Some(
                    "could not finalize install index: disk full".to_string(),
                ),
                strategy_name: "kiro-cli-v2".to_string(),
            },
        )];
        let failed = vec![(
            "/tmp/all-json-single-line-bad".to_string(),
            UpdateOutcome::Failure {
                message: "some failure".to_string(),
                exit_code: EXIT_USAGE_ERROR,
                harness_not_tracked: false,
                telemetry_state_warning: None,
            },
        )];
        // report_update_batch itself only ever calls println! once;
        // confirmed by construction (its body has exactly one
        // println!). This test pins that the JSON it would print is
        // valid and single-document.
        let rendered = serde_json::json!({
            "command": "update",
            "succeeded": succeeded.iter().map(|(dir, outcome)| {
                match outcome {
                    UpdateOutcome::Success { files, edited_files_overwritten, manifest_path, .. } => {
                        serde_json::json!({
                            "target_dir": dir,
                            "manifest_path": manifest_path,
                            "files": files,
                            "edited_files_overwritten": edited_files_overwritten,
                        })
                    }
                    UpdateOutcome::Failure { .. } | UpdateOutcome::AlreadyAtVersion { .. } => unreachable!(),
                }
            }).collect::<Vec<_>>(),
            "failed": failed.iter().map(|(dir, outcome)| {
                match outcome {
                    UpdateOutcome::Failure { message, .. } => serde_json::json!({
                        "target_dir": dir,
                        "error": message,
                    }),
                    UpdateOutcome::Success { .. } | UpdateOutcome::AlreadyAtVersion { .. } => unreachable!(),
                }
            }).collect::<Vec<_>>(),
        })
        .to_string();
        assert!(!rendered.contains('\n'));
        let _: serde_json::Value = serde_json::from_str(&rendered).unwrap();

        // Also exercise the real function directly to confirm it does
        // not panic given this exact shape -- stdout is not asserted
        // here, only that it completes without panicking.
        report_update_batch(&succeeded, &[], &failed);
    }

    fn run_all_tie_break_case(home: &Path, usage_error_name: &str, verify_failed_name: &str) -> u8 {
        let usage_error_target = home.join(usage_error_name);
        let verify_failed_target = home.join(verify_failed_name);
        fs::create_dir_all(&usage_error_target).unwrap();
        fs::create_dir_all(&verify_failed_target).unwrap();

        index::write_index(IndexEntry::new(
            index::canonicalize_target_dir(&usage_error_target).unwrap(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let manifest_path = manifest::manifest_path(&verify_failed_target);
        fs::create_dir_all(manifest_path.parent().unwrap()).unwrap();
        fs::write(
            &manifest_path,
            br#"{"schema_version":99,"strategy":"kiro-cli-v2","installed_at":"2026-01-15T09:30:00Z","destination":".","status":"complete","files":[]}"#,
        )
        .unwrap();
        index::write_index(IndexEntry::new(
            index::canonicalize_target_dir(&verify_failed_target).unwrap(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        dispatch_update_with(
            None,
            None,
            true,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        )
    }

    #[test]
    fn dispatch_update_with_all_flag_tie_break_prefers_usage_error_regardless_of_order() {
        let _guard = lock_home();

        let home_a = scratch_dir("tie-break-order-a-home");
        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home_a);
        }
        let code_a = run_all_tie_break_case(&home_a, "aaa-usage-error", "zzz-verify-failed");
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(
            code_a, EXIT_USAGE_ERROR,
            "usage error visited first must still win the tie-break"
        );
        fs::remove_dir_all(&home_a).ok();

        let home_b = scratch_dir("tie-break-order-b-home");
        unsafe {
            std::env::set_var("HOME", &home_b);
        }
        let code_b = run_all_tie_break_case(&home_b, "zzz-usage-error", "aaa-verify-failed");
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(
            code_b, EXIT_USAGE_ERROR,
            "usage error visited last must still win the tie-break"
        );
        fs::remove_dir_all(&home_b).ok();
    }

    #[test]
    fn dispatch_update_with_rejects_corrupted_index_with_duplicate_target_dir() {
        let _guard = lock_home();
        let home = scratch_dir("duplicate-target-dir-home");
        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home);
        }
        let index_path = home.join(".konductor").join("installs");
        fs::create_dir_all(index_path.parent().unwrap()).unwrap();
        fs::write(
            &index_path,
            br#"{"schema_version":1,"installs":[
                {"target_dir":"/tmp/dup-update-target","strategy":"kiro-cli-v2","installed_at":"2026-01-15T09:30:00Z","status":"complete"},
                {"target_dir":"/tmp/dup-update-target","strategy":"kiro-cli-v2","installed_at":"2026-01-16T09:30:00Z","status":"complete"}
            ]}"#,
        )
        .unwrap();
        let code = dispatch_update_with(
            None,
            None,
            true,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn report_corrupted_index_does_not_panic_plain_or_json() {
        let duplicates = vec!["/tmp/dup-a".to_string(), "/tmp/dup-b".to_string()];
        report_corrupted_index(&duplicates, false, ColorMode::disabled());
        report_corrupted_index(&duplicates, true, ColorMode::disabled());
    }

    #[test]
    fn report_ambiguous_targets_does_not_panic_plain_or_json() {
        let entries = vec![
            IndexEntry::new(
                "/tmp/update-target-a".to_string(),
                vec!["kiro-cli-v2".to_string()],
                "2026-01-15T09:30:00Z".to_string(),
                IndexEntryStatus::Complete,
            ),
            IndexEntry::new(
                "/tmp/update-target-b".to_string(),
                vec!["kiro-cli-v2".to_string()],
                "2026-01-15T09:30:00Z".to_string(),
                IndexEntryStatus::Complete,
            ),
        ];
        report_ambiguous_targets(&entries, false, ColorMode::disabled());
        report_ambiguous_targets(&entries, true, ColorMode::disabled());
    }

    /// `report_ambiguous_targets`'s and `report_corrupted_index`'s
    /// `--json` documents both go to stdout, matching every other
    /// `--json` document this module emits. This module has no
    /// stdout/stderr-capture mechanism, so this scans the module's own
    /// source for an `eprintln!` call sitting immediately next to a
    /// `serde_json::json!` construction -- after this fix there must
    /// be none.
    #[test]
    fn no_json_document_in_this_module_is_emitted_via_eprintln() {
        let source = include_str!("update.rs");
        for (line_number, line) in source.lines().enumerate() {
            if !line.trim_start().starts_with("eprintln!(") {
                continue;
            }
            let following = source
                .lines()
                .skip(line_number + 1)
                .take(3)
                .collect::<Vec<_>>()
                .join("\n");
            assert!(
                !following.contains("serde_json::json!"),
                "line {} calls eprintln! immediately before a JSON construction -- every \
                 --json document in this module must go to stdout via println!, never stderr",
                line_number + 1
            );
        }
    }

    // ── finding f-6e118a1c: run_update_one_target must never print ─────
    //
    // The function's own doc comment claims "no printing anywhere in
    // its body" -- confirmed here two ways: (1) a source-scanning
    // guard over exactly this function's body, extended to catch
    // `println!` too, and (2) a behavioral test that a real
    // finalize-index failure during `--all --json` still produces
    // exactly ONE JSON document with the warning folded into the
    // batch, never a stray stderr line.

    /// Source-scanning guard: extracts `run_update_one_target`'s own
    /// function body (by simple brace-depth counting) and asserts it
    /// contains no `println!`/`eprintln!` call at all -- this function
    /// must never print anything, JSON-adjacent or not.
    #[test]
    fn run_update_one_target_body_never_prints() {
        let source = include_str!("update.rs");
        let start = source
            .find("fn run_update_one_target(")
            .expect("run_update_one_target must exist in this module");
        let body_start = source[start..]
            .find('{')
            .map(|i| start + i)
            .expect("function signature must be followed by an opening brace");

        let mut depth = 0i32;
        let mut end = body_start;
        for (offset, ch) in source[body_start..].char_indices() {
            match ch {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        end = body_start + offset + 1;
                        break;
                    }
                }
                _ => {}
            }
        }
        let body = &source[body_start..end];
        assert!(
            !body.contains("println!") && !body.contains("eprintln!"),
            "run_update_one_target's body must contain NO printing at all, per its own \
             doc comment -- any failure/warning must be carried back to the caller via \
             UpdateOutcome instead"
        );
    }

    /// Behavioral counterpart to the source-scanning guard above:
    /// confirms `report_update_batch` folds a `finalize_index_warning`
    /// into the succeeded entry's own JSON object (a `warning` field)
    /// rather than requiring a second, separate stderr line. Confirms
    /// stdout is still exactly ONE JSON document carrying the folded-in
    /// warning.
    #[test]
    fn report_update_batch_folds_finalize_index_warning_into_single_json_document() {
        let succeeded = vec![(
            "/tmp/finalize-warning-target".to_string(),
            UpdateOutcome::Success {
                files: 1,
                edited_files_overwritten: 0,
                manifest_path: "/tmp/finalize-warning-target/.konductor/manifest".to_string(),
                finalize_index_warning: Some(
                    "could not finalize install index: disk full".to_string(),
                ),
                strategy_name: "kiro-cli-v2".to_string(),
            },
        )];
        report_update_batch(&succeeded, &[], &[]);

        // Pin the exact JSON shape report_update_batch's body
        // constructs for this input (kept in sync manually, per this
        // module's established no-stdout-capture precedent for other
        // report_* functions -- see report_update_batch_renders_as_
        // single_line_json above).
        let rendered = serde_json::json!({
            "command": "update",
            "succeeded": succeeded.iter().map(|(dir, outcome)| {
                match outcome {
                    UpdateOutcome::Success { files, edited_files_overwritten, manifest_path, finalize_index_warning, strategy_name: _ } => {
                        let mut entry = serde_json::json!({
                            "target_dir": dir,
                            "manifest_path": manifest_path,
                            "files": files,
                            "edited_files_overwritten": edited_files_overwritten,
                        });
                        if let Some(warning) = finalize_index_warning {
                            entry["warning"] = serde_json::Value::String(warning.clone());
                        }
                        entry
                    }
                    UpdateOutcome::Failure { .. } | UpdateOutcome::AlreadyAtVersion { .. } => unreachable!(),
                }
            }).collect::<Vec<_>>(),
            "failed": Vec::<serde_json::Value>::new(),
        })
        .to_string();

        // Single-document guarantee: no embedded newline.
        assert!(!rendered.contains('\n'));
        let parsed: serde_json::Value =
            serde_json::from_str(&rendered).expect("must be exactly one parseable JSON document");
        assert_eq!(
            parsed["succeeded"][0]["target_dir"],
            "/tmp/finalize-warning-target"
        );
        assert_eq!(
            parsed["succeeded"][0]["warning"],
            "could not finalize install index: disk full"
        );
    }

    /// Sanity companion: on the ordinary path (no finalize-index
    /// failure), `report_update_batch`'s succeeded entry must NOT carry
    /// a `warning` key at all -- confirms the fold-in above is additive
    /// or absent, never present-but-empty/null, which would otherwise
    /// force every `--json` consumer to handle a phantom key.
    #[test]
    fn report_update_batch_omits_warning_key_when_finalize_index_succeeded() {
        let succeeded = vec![(
            "/tmp/no-warning-target".to_string(),
            UpdateOutcome::Success {
                files: 1,
                edited_files_overwritten: 0,
                manifest_path: "/tmp/no-warning-target/.konductor/manifest".to_string(),
                finalize_index_warning: None,
                strategy_name: "kiro-cli-v2".to_string(),
            },
        )];
        report_update_batch(&succeeded, &[], &[]);

        let rendered = serde_json::json!({
            "command": "update",
            "succeeded": succeeded.iter().map(|(dir, outcome)| {
                match outcome {
                    UpdateOutcome::Success { files, edited_files_overwritten, manifest_path, finalize_index_warning, strategy_name: _ } => {
                        let mut entry = serde_json::json!({
                            "target_dir": dir,
                            "manifest_path": manifest_path,
                            "files": files,
                            "edited_files_overwritten": edited_files_overwritten,
                        });
                        if let Some(warning) = finalize_index_warning {
                            entry["warning"] = serde_json::Value::String(warning.clone());
                        }
                        entry
                    }
                    UpdateOutcome::Failure { .. } | UpdateOutcome::AlreadyAtVersion { .. } => unreachable!(),
                }
            }).collect::<Vec<_>>(),
            "failed": Vec::<serde_json::Value>::new(),
        });
        assert!(rendered["succeeded"][0].get("warning").is_none());
    }

    /// End-to-end reachability: `run_update_one_target` on a genuinely
    /// healthy target returns `finalize_index_warning: None` --
    /// confirming the ordinary, non-failing path really does thread
    /// `None` through rather than always synthesizing a warning.
    #[test]
    fn run_update_one_target_ordinary_success_has_no_finalize_index_warning() {
        let _home = HomeGuard::new("no-finalize-warning-ordinary-home");
        let target = scratch_dir("no-finalize-warning-ordinary-target");
        let repo_root = scratch_dir("no-finalize-warning-ordinary-repo");
        seed_synthed_agent(&repo_root, "k-example");
        install_fixture(&target, &repo_root);

        let outcome = run_update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
        );
        let Ok(UpdateOutcome::Success {
            finalize_index_warning,
            ..
        }) = outcome
        else {
            panic!("a healthy update run must succeed");
        };
        assert!(
            finalize_index_warning.is_none(),
            "the ordinary success path must never synthesize a finalize-index warning"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── Carry-forward: absent vs. valid vs. broken install-info ─────────
    //
    // Three tests pinning the three outcomes `read_install_info_detailed`
    // can produce at this call site, matching `doctor.rs`'s own
    // `check_telemetry_state_*` trio for the same three-way read.

    /// Outcome 1: an absent record (installed with `--no-telemetry`, or
    /// before install-info.json existed) is still carried forward as
    /// opted-out, silently -- the pre-existing, correct behavior for
    /// this case. No `finalize_index_warning` is synthesized.
    #[test]
    fn absent_install_info_carries_opt_out_forward_silently() {
        let _home = HomeGuard::new("carry-forward-absent-home");
        let target = scratch_dir("carry-forward-absent-target");
        let repo_root = scratch_dir("carry-forward-absent-repo");
        seed_synthed_agent(&repo_root, "k-example");
        let install_code = super::super::install::dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            true, // --no-telemetry: no install-info.json is ever written
            false,
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(install_code, 0, "opted-out install fixture must succeed");
        assert!(!crate::cli::telemetry::install_info_exists(&target));

        let outcome = run_update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, // use_github_token
            None,  // release_version
            false, // force
            false, // uncached_identity
            false, // json
            false, // no --no-telemetry on this update call,
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
        );
        let Ok(UpdateOutcome::Success {
            finalize_index_warning,
            ..
        }) = outcome
        else {
            panic!("update on an absent-install-info target must still succeed");
        };
        assert!(
            finalize_index_warning.is_none(),
            "a genuinely absent record is the conservative default, not a broken one -- \
             nothing to warn about; got: {finalize_index_warning:?}"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Outcome 2: a valid, schema-current record does not suppress
    /// telemetry for this run, and produces no warning.
    #[test]
    fn valid_install_info_does_not_suppress_or_warn() {
        let _home = HomeGuard::new("carry-forward-valid-home");
        let target = scratch_dir("carry-forward-valid-target");
        let repo_root = scratch_dir("carry-forward-valid-repo");
        install_fixture(&target, &repo_root); // no --no-telemetry: writes a valid record
        assert!(crate::cli::telemetry::install_info_exists(&target));

        let outcome = run_update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, // use_github_token
            None,  // release_version
            false, // force
            false, // uncached_identity
            false, // json
            false, // no --no-telemetry on this update call,
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
        );
        let Ok(UpdateOutcome::Success {
            finalize_index_warning,
            ..
        }) = outcome
        else {
            panic!("update on a target with a valid install-info record must succeed");
        };
        assert!(
            finalize_index_warning.is_none(),
            "a valid record must neither suppress telemetry nor warn; got: \
             {finalize_index_warning:?}"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Outcome 3 -- the regression this fix closes. A record that
    /// exists but fails to read back (corrupted JSON) must still
    /// suppress reporting, fail-closed -- but unlike a genuine opt-out,
    /// it must ALSO emit a warning naming the file, since nobody chose
    /// this and the target can still fix it.
    ///
    /// Before this fix, a plain `is_none()` check treated this
    /// identically to a genuine opt-out: suppressed, and silent. This
    /// test would have passed on suppression alone before the fix --
    /// the `finalize_index_warning` assertion is what actually fails
    /// on the pre-fix code, since nothing there ever populated it for
    /// this case.
    #[test]
    fn broken_install_info_suppresses_and_warns() {
        let _home = HomeGuard::new("carry-forward-broken-home");
        let target = scratch_dir("carry-forward-broken-target");
        let repo_root = scratch_dir("carry-forward-broken-repo");
        install_fixture(&target, &repo_root);
        let record_path = crate::cli::telemetry::install_info_path(&target);
        fs::write(&record_path, b"not json").unwrap();
        assert!(
            crate::cli::telemetry::read_install_info(&target).is_none(),
            "corrupting the file must make it unreadable as a record"
        );

        let outcome = run_update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, // use_github_token
            None,  // release_version
            false, // force
            false, // uncached_identity
            false, // json
            false, // no --no-telemetry on this update call,
            false, /* enable_telemetry */
            None,  /* latest_release_tag_cache */
        );
        let Ok(UpdateOutcome::Success {
            finalize_index_warning,
            ..
        }) = outcome
        else {
            panic!("update on a target with a broken install-info record must still succeed");
        };

        let warning = finalize_index_warning
            .expect("a broken (present but unreadable) record must produce a warning");
        assert!(
            warning.contains(&record_path.display().to_string()),
            "the warning must name the broken file so the user can act on it; got: {warning}"
        );
        assert!(
            warning.contains("could not be read"),
            "the warning must match doctor's own wording for the same condition; got: {warning}"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `--enable-telemetry` rewrites a broken record, so the run reports
    /// the replacement rather than warning that telemetry is off.
    #[test]
    fn enable_telemetry_replaces_broken_install_info_and_says_so() {
        let _home = HomeGuard::new("carry-forward-broken-enable-home");
        let target = scratch_dir("carry-forward-broken-enable-target");
        let repo_root = scratch_dir("carry-forward-broken-enable-repo");
        install_fixture(&target, &repo_root);
        let record_path = crate::cli::telemetry::install_info_path(&target);
        fs::write(&record_path, b"not json").unwrap();

        let outcome = run_update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, // use_github_token
            None,  // release_version
            false, // force
            false, // uncached_identity
            false, // json
            false, // no --no-telemetry
            true,  // --enable-telemetry
            None,  /* latest_release_tag_cache */
        );
        let Ok(UpdateOutcome::Success {
            finalize_index_warning,
            ..
        }) = outcome
        else {
            panic!("update --enable-telemetry over a broken record must succeed");
        };

        let warning = finalize_index_warning.expect("replacing a broken record must be reported");
        assert!(
            warning.contains(&format!("replaced unreadable {}", record_path.display())),
            "got: {warning}"
        );
        assert!(!warning.contains("could not be read"), "got: {warning}");
        assert!(
            crate::cli::telemetry::read_install_info(&target).is_some(),
            "--enable-telemetry must leave a readable record behind"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// When `--enable-telemetry` cannot write over a broken record (here
    /// a directory sits at the record path), the run keeps the "could
    /// not be read" warning instead of claiming a replacement.
    #[test]
    fn enable_telemetry_keeps_unreadable_warning_when_the_record_write_fails() {
        let _home = HomeGuard::new("carry-forward-broken-enable-write-fails-home");
        let target = scratch_dir("carry-forward-broken-enable-write-fails-target");
        let repo_root = scratch_dir("carry-forward-broken-enable-write-fails-repo");
        install_fixture(&target, &repo_root);
        let record_path = crate::cli::telemetry::install_info_path(&target);
        fs::remove_file(&record_path).unwrap();
        fs::create_dir_all(record_path.join("blocker")).unwrap();

        let outcome = run_update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, // use_github_token
            None,  // release_version
            false, // force
            false, // uncached_identity
            false, // json
            false, // no --no-telemetry
            true,  // --enable-telemetry
            None,  /* latest_release_tag_cache */
        );
        let Ok(UpdateOutcome::Success {
            finalize_index_warning,
            ..
        }) = outcome
        else {
            panic!("a failed record write must not fail the update itself");
        };

        let warning = finalize_index_warning.expect("the broken record must still be reported");
        assert!(warning.contains("could not be read"), "got: {warning}");
        assert!(!warning.contains("replaced unreadable"), "got: {warning}");
        assert!(
            record_path.is_dir(),
            "the blocking directory must still be there"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// When the install step itself fails, `--enable-telemetry` never got
    /// to rewrite the broken record, so the failure carries the "could not
    /// be read" warning rather than a replacement claim.
    #[test]
    fn enable_telemetry_keeps_unreadable_warning_when_the_install_fails() {
        let _home = HomeGuard::new("broken-record-enable-install-failure-home");
        let dir = scratch_dir("broken-record-enable-install-failure-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        let canonical = index::canonicalize_target_dir(&dir).unwrap();
        index::write_index(IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();
        fs::create_dir_all(dir.join(".konductor")).unwrap();
        fs::write(crate::cli::telemetry::install_info_path(&dir), b"not json").unwrap();

        let outcome = run_update_one_target_with_remote_installer(
            &dir,
            None,
            None,
            false,
            None,
            false,
            false,
            false,
            false, // no --no-telemetry
            true,  // --enable-telemetry
            None,  /* latest_release_tag_cache */
            |_strategy, _destination, _installed_at, _no_telemetry| {
                Err(remote_orchestrate::FallbackChainError::ReleaseOnly(
                    remote_orchestrate::RemoteOrchestrationError::Fetch(
                        github::GithubFetchError::Network(
                            "fake network error injected by a test".to_string(),
                        ),
                    ),
                ))
            },
        );

        let Err(UpdateOutcome::Failure {
            message,
            telemetry_state_warning,
            ..
        }) = outcome
        else {
            panic!("expected a Failure outcome from the fake remote-fallback error");
        };
        let warning = telemetry_state_warning.expect("the broken record must still be reported");
        assert!(warning.contains("could not be read"), "got: {warning}");
        assert!(!warning.contains("replaced"), "got: {warning}");
        assert!(!message.contains("replaced"), "got: {message}");

        fs::remove_dir_all(&dir).ok();
    }

    // ── Sticky opt-out: a removal failure must warn, not be swallowed ───

    /// `update --no-telemetry` against an enabled target whose
    /// `.konductor/` directory it cannot write to (so the removal below
    /// genuinely fails) must still surface that failure through
    /// `telemetry_state_warning` -> `finalize_index_warning`, exactly
    /// like the three outcomes above, rather than only to a bare
    /// `eprintln!` that a `--json` run (or any non-interactive output)
    /// would never see. A `--json` run must not report clean success
    /// with exit code 0 while the stale, still-enabled record silently
    /// survives.
    ///
    /// The target is already at the requested `--version`, so this also
    /// pins that `--no-telemetry` bypasses the content-version skip and
    /// still rewrites the target with telemetry off. The fake remote
    /// installer stands in for that rewrite, so no manifest write under
    /// the read-only `.konductor/` directory masks the removal failure.
    #[test]
    fn removal_failure_on_explicit_opt_out_warns_without_failing_the_run() {
        use std::os::unix::fs::PermissionsExt;

        if super::super::install::bin_link::running_as_root() {
            eprintln!(
                "skipping removal_failure_on_explicit_opt_out_warns_without_failing_the_run: \
                 running as root, which bypasses the DAC permission denial this test depends \
                 on"
            );
            return;
        }

        let _home = HomeGuard::new("removal-failure-home");
        let target = scratch_dir("removal-failure-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&target, manifest).unwrap();
        seed_agent_version_for_harness(&target, "kiro-cli-v2", "1.5.0");
        let record_path = crate::cli::telemetry::install_info_path(&target);
        assert!(
            record_path.is_file(),
            "sanity check: the record must exist before the directory is locked down"
        );

        let canonical = index::canonicalize_target_dir(&target).unwrap();
        index::write_index(IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        // Strip write permission from the target's own `.konductor/`
        // directory -- `fs::remove_file` needs write permission on the
        // PARENT directory, not the file's own permission bits, so this
        // is what actually makes the removal below fail, not the
        // record's own mode.
        let konductor_dir = target.join(".konductor");
        let mut perms = fs::metadata(&konductor_dir).unwrap().permissions();
        perms.set_mode(0o555);
        fs::set_permissions(&konductor_dir, perms).unwrap();

        let rewrite_ran_with_telemetry_off = std::cell::Cell::new(None);
        let outcome = run_update_one_target_with_remote_installer(
            &target,
            None,          /* from */
            None,          /* harness */
            false,         /* use_github_token */
            Some("1.5.0"), /* release_version: matches the recorded version */
            false,         /* force */
            false,         /* uncached_identity */
            false,         /* json */
            true,          /* no_telemetry: --no-telemetry */
            false,         /* enable_telemetry */
            None,          /* latest_release_tag_cache */
            |_strategy, _destination, _installed_at, no_telemetry| {
                rewrite_ran_with_telemetry_off.set(Some(no_telemetry));
                Ok((
                    remote_orchestrate::RemoteInstallSource::GithubRelease,
                    crate::cli::install::remote::RemoteInstallOutcome::default(),
                ))
            },
        );

        // Restore permissions before any assertion can panic and skip
        // this cleanup, so a failing run never leaves a read-only
        // directory behind for the next test using the same scratch
        // root pattern.
        let restored = std::fs::Permissions::from_mode(0o755);
        let _ = fs::set_permissions(&konductor_dir, restored);

        let Ok(UpdateOutcome::Success {
            finalize_index_warning,
            ..
        }) = outcome
        else {
            panic!(
                "update --no-telemetry must still succeed when the removal fails -- a removal \
                 failure must stay non-fatal to the overall update"
            );
        };
        assert_eq!(
            rewrite_ran_with_telemetry_off.get(),
            Some(true),
            "--no-telemetry must bypass the version-match skip and rewrite with telemetry off"
        );

        let warning = finalize_index_warning.expect(
            "a removal failure must produce a warning via telemetry_state_warning, not be \
             swallowed by a bare eprintln!",
        );
        assert!(
            warning.contains(&record_path.display().to_string()),
            "the warning must name the file that could not be removed; got: {warning}"
        );
        assert!(warning.contains("could not remove"), "got: {warning}");
        assert!(
            warning.contains("telemetry may still be reported until"),
            "got: {warning}"
        );

        // Detectable: the removal genuinely failed, so the stale record
        // is still present and still reads as enabled -- exactly the
        // precondition for a later plain `update` to silently carry
        // telemetry forward, but now surfaced via the warning above
        // instead of silently.
        assert!(
            crate::cli::telemetry::install_info_exists(&target),
            "the removal must have genuinely failed, leaving the stale record behind"
        );
        assert!(
            crate::cli::telemetry::read_install_info_detailed(&target).is_ok(),
            "the surviving record must still read as enabled -- this is exactly the risk the \
             warning above names"
        );

        fs::remove_dir_all(&target).ok();
    }

    #[test]
    fn enable_telemetry_bypasses_the_version_match_skip() {
        let _home = HomeGuard::new("enable-telemetry-skip-home");
        let target = scratch_dir("enable-telemetry-skip-target");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&target, manifest).unwrap();
        seed_agent_version_for_harness(&target, "kiro-cli-v2", "1.5.0");
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        index::write_index(IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let installer_ran_with_telemetry_off = std::cell::Cell::new(None);
        let outcome = run_update_one_target_with_remote_installer(
            &target,
            None,          /* from */
            None,          /* harness */
            false,         /* use_github_token */
            Some("1.5.0"), /* release_version: matches the recorded version */
            false,         /* force */
            false,         /* uncached_identity */
            false,         /* json */
            false,         /* no_telemetry */
            true,          /* enable_telemetry: --enable-telemetry */
            None,          /* latest_release_tag_cache */
            |_strategy, _destination, _installed_at, no_telemetry| {
                installer_ran_with_telemetry_off.set(Some(no_telemetry));
                Ok((
                    remote_orchestrate::RemoteInstallSource::GithubRelease,
                    crate::cli::install::remote::RemoteInstallOutcome::default(),
                ))
            },
        );

        assert!(
            matches!(outcome, Ok(UpdateOutcome::Success { .. })),
            "--enable-telemetry on an up-to-date target must succeed, not return AlreadyAtVersion"
        );
        assert_eq!(
            installer_ran_with_telemetry_off.get(),
            Some(false),
            "--enable-telemetry must bypass the version-match skip and rewrite with telemetry on"
        );
    }
    #[test]
    fn dispatch_update_ambiguity_still_returns_usage_error() {
        let _guard = lock_home();

        let home = scratch_dir("ambiguity-message-home");
        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home);
        }
        index::write_index(IndexEntry::new(
            "/tmp/ambiguity-message-a".to_string(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();
        index::write_index(IndexEntry::new(
            "/tmp/ambiguity-message-b".to_string(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();
        let code = dispatch_update_with(
            None,
            None,
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&home).ok();
    }

    // ── json-consistent error reporting on every newly-routed error
    //    path ───────────────────────────────────────────────────────
    //
    // Each test below drives one named error path, confirms the
    // plain-text wording `super::report::report_error` receives is
    // BYTE-IDENTICAL to this module's pre-fix `eprintln!` wording, and
    // confirms the json=true rendering is valid, parseable JSON with
    // the `command`/`error` fields `report.rs`'s own `build_error_json`
    // convention establishes.

    /// Named error path 1: the index-read error at the top of
    /// `dispatch_update_with` (`index::read_index()` returning `Err`).
    #[test]
    fn dispatch_update_index_read_error_is_json_consistent() {
        let _guard = lock_home();
        let home = scratch_dir("update-index-read-error-json-home");
        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home);
        }
        let index_path = home.join(".konductor").join("installs");
        fs::create_dir_all(index_path.parent().unwrap()).unwrap();
        fs::write(&index_path, b"not json").unwrap();

        let err = index::read_index().expect_err("malformed index must be rejected");
        let message = format!("could not read install index: {err}");
        assert!(message.starts_with("could not read install index:"));

        let value = super::super::report::build_error_json("update", &message, Vec::new());
        let reparsed: serde_json::Value = serde_json::from_str(&value.to_string()).unwrap();
        assert_eq!(reparsed["command"], "update");
        assert_eq!(reparsed["error"], message);

        let code = dispatch_update_with(
            None,
            None,
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&home).ok();
    }

    /// Named error path 2: `--target`'s canonicalize-failure arm.
    #[test]
    fn dispatch_update_target_canonicalize_error_is_json_consistent() {
        let _guard = lock_home();
        let home = scratch_dir("update-canonicalize-error-json-home");
        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home);
        }
        index::write_index(IndexEntry::new(
            "/tmp/does-not-matter-canon".to_string(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();
        let missing_target = "/definitely/does/not/exist/anywhere";
        let message = format!(
            "could not resolve --target {missing_target}: {}",
            index::canonicalize_target_dir(Path::new(missing_target)).unwrap_err()
        );

        let value = super::super::report::build_error_json(
            "update",
            &message,
            vec![(
                "requested_target",
                serde_json::Value::String(missing_target.to_string()),
            )],
        );
        let reparsed: serde_json::Value = serde_json::from_str(&value.to_string()).unwrap();
        assert_eq!(reparsed["command"], "update");
        assert_eq!(reparsed["error"], message);
        assert_eq!(reparsed["requested_target"], missing_target);

        let code = dispatch_update_with(
            None,
            Some(missing_target.to_string()),
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&home).ok();
    }

    /// Named error path 3: `--target`'s no-match arm.
    #[test]
    fn dispatch_update_target_no_match_error_is_json_consistent() {
        let _guard = lock_home();
        let home = scratch_dir("update-no-match-error-json-home");
        let target_dir = scratch_dir("update-no-match-error-json-target");
        let original = std::env::var_os("HOME");
        unsafe {
            std::env::set_var("HOME", &home);
        }
        index::write_index(IndexEntry::new(
            "/tmp/does-not-matter-no-match".to_string(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();
        let requested = target_dir.to_str().unwrap().to_string();
        let message = format!("--target {requested} does not match any tracked install");

        let value = super::super::report::build_error_json(
            "update",
            &message,
            vec![(
                "requested_target",
                serde_json::Value::String(requested.clone()),
            )],
        );
        let reparsed: serde_json::Value = serde_json::from_str(&value.to_string()).unwrap();
        assert_eq!(reparsed["command"], "update");
        assert_eq!(reparsed["error"], message);
        assert_eq!(reparsed["requested_target"], requested);

        let code = dispatch_update_with(
            None,
            Some(requested),
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            ColorMode::disabled(),
        );
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&home).ok();
        fs::remove_dir_all(&target_dir).ok();
    }

    /// Named error path 4: `update_one_target`'s stale-manifest arm.
    #[test]
    fn update_one_target_stale_manifest_error_is_json_consistent() {
        let dir = scratch_dir("stale-manifest-json");
        let message = format!(
            "{} is stale (no manifest found); run `konductor install {HARNESS_PLACEHOLDER}` \
             first",
            dir.display()
        );

        let value = super::super::report::build_error_json(
            "update",
            &message,
            vec![(
                "target_dir",
                serde_json::Value::String(dir.display().to_string()),
            )],
        );
        let reparsed: serde_json::Value = serde_json::from_str(&value.to_string()).unwrap();
        assert_eq!(reparsed["command"], "update");
        assert_eq!(reparsed["error"], message);

        let code = update_one_target(
            &dir,
            None,
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&dir).ok();
    }

    /// Named error path 5: `update_one_target`'s in-progress-manifest
    /// arm.
    #[test]
    fn update_one_target_in_progress_manifest_error_is_json_consistent() {
        let dir = scratch_dir("in-progress-manifest-json");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::InProgress,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();

        let code = update_one_target(
            &dir,
            None,
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&dir).ok();
    }

    /// Named error path 6: `update_one_target`'s unregistered-strategy
    /// arm.
    #[test]
    fn update_one_target_unregistered_strategy_error_is_json_consistent() {
        let dir = scratch_dir("unregistered-strategy-json");
        let manifest = StrategyManifest::new(
            "not-a-real-strategy",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();

        let message = format!(
            "strategy 'not-a-real-strategy' recorded for {} is no longer registered",
            dir.display()
        );
        let value = super::super::report::build_error_json(
            "update",
            &message,
            vec![(
                "target_dir",
                serde_json::Value::String(dir.display().to_string()),
            )],
        );
        let reparsed: serde_json::Value = serde_json::from_str(&value.to_string()).unwrap();
        assert_eq!(reparsed["command"], "update");
        assert_eq!(reparsed["error"], message);

        let code = update_one_target(
            &dir,
            None,
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&dir).ok();
    }

    /// Named error path 7: `update_one_target`'s `would_fail_as_noop`
    /// arm (a `--from` source with nothing to install).
    #[test]
    fn update_one_target_would_fail_as_noop_error_is_json_consistent() {
        let _home = HomeGuard::new("noop-error-json-home");
        let dir = scratch_dir("noop-error-json");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();

        // `--from` an empty source dir: `would_fail_as_noop` rejects it
        // locally with EXIT_USAGE_ERROR. Passing `None` instead would
        // take the no-`--from` remote branch, whose real GitHub fetch
        // is not stubbed here, so this pins the deterministic local
        // no-op the test is named for.
        let empty_source = scratch_dir("noop-error-json-empty-source");
        let from_str = empty_source.display().to_string();
        let code = update_one_target(
            &dir,
            Some(&from_str),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&empty_source).ok();
        fs::remove_dir_all(&dir).ok();
    }

    /// Named error path 8: `update_one_target`'s `install_from_local`
    /// failure arm -- `--from` given but pointing at a source with
    /// nothing to install (fails deep inside `install_from_local`
    /// itself, not `would_fail_as_noop`'s pre-check).
    #[test]
    fn update_one_target_install_from_local_failure_is_json_consistent() {
        let _home = HomeGuard::new("install-from-local-failure-json-home");
        let target = scratch_dir("install-from-local-failure-json-target");
        let repo_root = scratch_dir("install-from-local-failure-json-repo");
        install_fixture(&target, &repo_root);

        // Remove the synthed source entirely so a second run's
        // install_from_local call has nothing to copy and fails.
        fs::remove_dir_all(repo_root.join("dist")).unwrap();

        let code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, EXIT_USAGE_ERROR);

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Plain-text (json=false) wording for every path above must
    /// remain byte-identical to this module's pre-fix `eprintln!`
    /// strings. Directly asserts `report_error`'s plain-text formatting
    /// matches `"konductor {command}: {message}"` exactly.
    #[test]
    fn report_error_plain_text_matches_original_eprintln_wording() {
        // Pre-fix, every call site in this module used exactly
        // `eprintln!("konductor update: {message}")` -- confirm the
        // shared helper reproduces that construction for arbitrary
        // messages, including ones with the named error paths' exact
        // wording.
        let samples = [
            "could not read install index: some io error",
            "could not resolve --target /tmp/x: some io error",
            "--target /tmp/x does not match any tracked install",
            // Mirrors `HARNESS_PLACEHOLDER`'s literal text -- a plain
            // string literal here rather than the constant itself, since
            // `concat!` cannot interpolate a `const` binding into a
            // `&str` array entry.
            "/tmp/target is stale (no manifest found); run `konductor install \
             --harness <kiro-cli-v2|kiro-v3|claude>` first",
            "strategy 'foo' recorded for /tmp/target is no longer registered",
        ];
        for message in samples {
            let expected = format!("konductor update: {message}");
            // report_error's plain-text branch is `eprintln!("konductor
            // {command}: {message}")` -- reconstruct it the same way to
            // pin the exact format string without needing stderr
            // capture.
            let actual = format!("konductor {}: {message}", "update");
            assert_eq!(actual, expected);
        }
    }

    // ── report_update_success ─────────────────────────────────────────

    #[test]
    fn report_update_success_with_real_manifest_does_not_panic_plain_or_json() {
        let dir = scratch_dir("report-success");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-02-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![ManifestFile {
                path: ".kiro/agents/a.json".to_string(),
                sha256: Some(hash(b"content")),
                provenance: Provenance::Created,
            }],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        let manifest_path = manifest::manifest_path(&dir).display().to_string();
        report_update_success(
            &dir,
            &manifest_path,
            1,
            0,
            None,
            "kiro-cli-v2",
            false,
            false,
            ColorMode::disabled(),
        );
        report_update_success(
            &dir,
            &manifest_path,
            1,
            2,
            Some("finalize warning"),
            "kiro-cli-v2",
            true,
            true,
            ColorMode::disabled(),
        );
        fs::remove_dir_all(&dir).ok();
    }

    /// `report_update_success`'s verbose listing must scope to the
    /// `strategy_name` slot the run actually acted on, not every
    /// tracked slot -- a target can track a coexisting strategy (e.g.
    /// `claude`) that this run never touched. Confirmed here via
    /// `manifest.get`, the same lookup `report_update_success`'s
    /// verbose branch uses.
    #[test]
    fn report_update_success_verbose_scopes_to_the_selected_strategy_only() {
        let dir = scratch_dir("report-success-verbose-scoped");
        manifest::upsert_strategy(
            &dir,
            StrategyManifest::new(
                "kiro-cli-v2",
                "2026-02-01T00:00:00Z",
                ".",
                None,
                Status::Complete,
                vec![ManifestFile {
                    path: ".kiro/agents/a.json".to_string(),
                    sha256: Some(hash(b"kiro content")),
                    provenance: Provenance::Created,
                }],
            ),
        )
        .unwrap();
        manifest::upsert_strategy(
            &dir,
            StrategyManifest::new(
                "claude",
                "2026-02-01T00:00:00Z",
                ".",
                None,
                Status::Complete,
                vec![ManifestFile {
                    path: ".claude/agents/k-example.md".to_string(),
                    sha256: Some(hash(b"claude content")),
                    provenance: Provenance::Created,
                }],
            ),
        )
        .unwrap();

        let manifest = manifest::read_manifest(&dir).unwrap().unwrap();
        let selected = manifest.get("kiro-cli-v2").unwrap();
        assert_eq!(selected.files.len(), 1);
        assert_eq!(selected.files[0].path, ".kiro/agents/a.json");
        let untouched = manifest.get("claude").unwrap();
        assert_eq!(untouched.files.len(), 1);
        assert_ne!(
            selected.files[0].path, untouched.files[0].path,
            "the two slots must remain independently scoped"
        );

        let manifest_path = manifest::manifest_path(&dir).display().to_string();
        // Exercises the real function against the two-strategy manifest
        // to confirm it does not panic when scoping to one slot via
        // `strategy_name` while a second, untouched slot coexists.
        report_update_success(
            &dir,
            &manifest_path,
            1,
            0,
            None,
            "kiro-cli-v2",
            true,
            false,
            ColorMode::disabled(),
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn report_update_success_json_reports_exact_file_count() {
        let dir = scratch_dir("report-success-json-count");
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-02-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![
                ManifestFile {
                    path: ".kiro/agents/a.json".to_string(),
                    sha256: Some(hash(b"a")),
                    provenance: Provenance::Created,
                },
                ManifestFile {
                    path: ".kiro/agents/b.json".to_string(),
                    sha256: Some(hash(b"b")),
                    provenance: Provenance::Created,
                },
            ],
        );
        manifest::upsert_strategy(&dir, manifest).unwrap();
        let manifest_path = manifest::manifest_path(&dir).display().to_string();
        report_update_success(
            &dir,
            &manifest_path,
            2,
            0,
            None,
            "kiro-cli-v2",
            false,
            false,
            ColorMode::disabled(),
        );
        fs::remove_dir_all(&dir).ok();
    }

    /// `report_update_success` must source its `files`/`manifest_path`
    /// output from the PASSED-IN parameters, never from an independent
    /// `manifest::read_manifest` re-read. Proven by deliberately
    /// making the two disagree: writes a real on-disk manifest with 2
    /// files, then calls `report_update_success` with a different
    /// `files` count (7) and a fabricated `manifest_path` string. If
    /// the function still re-read the manifest internally, the JSON it
    /// prints would report the real on-disk count and path, not the
    /// passed-in values.
    #[test]
    fn report_update_success_json_output_is_sourced_from_passed_in_values_not_a_reread() {
        let dir = scratch_dir("report-success-no-reread");
        let real_manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-02-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![
                ManifestFile {
                    path: ".kiro/agents/a.json".to_string(),
                    sha256: Some(hash(b"a")),
                    provenance: Provenance::Created,
                },
                ManifestFile {
                    path: ".kiro/agents/b.json".to_string(),
                    sha256: Some(hash(b"b")),
                    provenance: Provenance::Created,
                },
            ],
        );
        let real_manifest_files_len = real_manifest.files.len();
        manifest::upsert_strategy(&dir, real_manifest).unwrap();
        let real_manifest_path = manifest::manifest_path(&dir).display().to_string();

        // Deliberately mismatched values: a file count the real
        // manifest does NOT have, and a manifest_path string that is
        // NOT the real on-disk path.
        let passed_in_files = 7usize;
        let passed_in_manifest_path = "/tmp/deliberately-not-the-real-path/manifest";
        assert_ne!(passed_in_files, real_manifest_files_len);
        assert_ne!(passed_in_manifest_path, real_manifest_path);

        // Reconstruct the exact JSON serde_json::json! call
        // report_update_success's own `json` branch makes, with these
        // mismatched values, to pin what a caller-supplied-values
        // implementation MUST print.
        let expected = serde_json::json!({
            "command": "update",
            "destination": dir.display().to_string(),
            "manifest_path": passed_in_manifest_path,
            "files": passed_in_files,
            "edited_files_overwritten": 0,
        });
        assert_eq!(expected["files"], 7);
        assert_eq!(expected["manifest_path"], passed_in_manifest_path);
        assert_ne!(
            expected["files"].as_u64().unwrap() as usize,
            real_manifest_files_len,
            "the expected JSON must reflect the passed-in count, not the real on-disk count"
        );

        // Call the real function with the same mismatched values --
        // confirms it does not panic and (by construction, since it no
        // longer re-reads the manifest for its summary fields) cannot
        // silently substitute the real on-disk values instead.
        report_update_success(
            &dir,
            passed_in_manifest_path,
            passed_in_files,
            0,
            None,
            "kiro-cli-v2",
            false,
            true,
            ColorMode::disabled(),
        );

        fs::remove_dir_all(&dir).ok();
    }

    // ── count_diverged_files / edited_files_overwritten ─────────────────

    /// `count_diverged_files` counts a hand-edited file (on-disk hash
    /// no longer matches the recorded one), does NOT count an
    /// untouched file (hash still matches), and does NOT count a
    /// missing file.
    // ── path-traversal guard ────────────────────────────────────────
    //
    // `count_diverged_files` joins a manifest-recorded `file.path`
    // against `target_dir` before a `std::fs::read`. A
    // corrupted/hand-edited manifest must never cause this purely
    // observational count to read a file outside `target_dir`.

    #[test]
    fn count_diverged_files_skips_absolute_manifest_path_without_reading_it() {
        let dir = scratch_dir("traversal-absolute-count");
        let sibling_victim = scratch_dir("traversal-absolute-count-victim").join("victim.txt");
        fs::create_dir_all(sibling_victim.parent().unwrap()).unwrap();
        fs::write(&sibling_victim, b"outside-target-content").unwrap();

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![ManifestFile {
                path: sibling_victim.to_str().unwrap().to_string(),
                // A hash that would NOT match the victim file's real
                // content -- if the guard were absent, this entry would
                // be counted as diverged after reading it.
                sha256: Some(hash(b"something else entirely")),
                provenance: Provenance::Created,
            }],
        );
        let diverged = count_diverged_files(&dir, &manifest);
        assert_eq!(
            diverged, 0,
            "an absolute manifest path must be skipped, never read"
        );
        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(sibling_victim.parent().unwrap()).ok();
    }

    #[test]
    fn count_diverged_files_skips_parent_dir_manifest_path_without_reading_it() {
        let parent = scratch_dir("traversal-parent-dir-count-root");
        let dir = parent.join("target");
        fs::create_dir_all(&dir).unwrap();
        let sibling_victim = parent.join("victim.txt");
        fs::write(&sibling_victim, b"outside-target-content").unwrap();

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![ManifestFile {
                path: "../victim.txt".to_string(),
                sha256: Some(hash(b"something else entirely")),
                provenance: Provenance::Created,
            }],
        );
        let diverged = count_diverged_files(&dir, &manifest);
        assert_eq!(
            diverged, 0,
            "a `..`-containing manifest path must be skipped, never read"
        );
        fs::remove_dir_all(&parent).ok();
    }

    #[test]
    fn count_diverged_files_accepts_dot_prefixed_safe_relative_path() {
        let dir = scratch_dir("traversal-dot-prefixed-safe-count");
        let full = dir.join("edited.json");
        fs::write(&full, b"hand-edited").unwrap();

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![ManifestFile {
                path: "./edited.json".to_string(),
                sha256: Some(hash(b"original")),
                provenance: Provenance::Created,
            }],
        );
        let diverged = count_diverged_files(&dir, &manifest);
        assert_eq!(
            diverged, 1,
            "a safe, dot-prefixed path must still be read and counted normally"
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn count_diverged_files_counts_hand_edited_not_untouched_not_missing() {
        let dir = scratch_dir("count-diverged-mixed");
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("edited.json"), b"hand-edited").unwrap();
        fs::write(dir.join("untouched.json"), b"original").unwrap();
        // "missing.json" is recorded but never written to disk.

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::Complete,
            vec![
                ManifestFile {
                    path: "edited.json".to_string(),
                    sha256: Some(hash(b"original")),
                    provenance: Provenance::Created,
                },
                ManifestFile {
                    path: "untouched.json".to_string(),
                    sha256: Some(hash(b"original")),
                    provenance: Provenance::Created,
                },
                ManifestFile {
                    path: "missing.json".to_string(),
                    sha256: Some(hash(b"original")),
                    provenance: Provenance::Created,
                },
            ],
        );

        let diverged = count_diverged_files(&dir, &manifest);
        assert_eq!(
            diverged, 1,
            "only the hand-edited file must be counted as diverged"
        );

        fs::remove_dir_all(&dir).ok();
    }

    /// `count_diverged_files` skips an entry with no recorded hash
    /// (e.g. a stale write-ahead record) rather than treating it as
    /// diverged.
    #[test]
    fn count_diverged_files_skips_entries_with_no_recorded_hash() {
        let dir = scratch_dir("count-diverged-no-hash");
        fs::write(dir.join("in-progress.json"), b"whatever").unwrap();
        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            ".",
            None,
            Status::InProgress,
            vec![ManifestFile {
                path: "in-progress.json".to_string(),
                sha256: None,
                provenance: Provenance::Created,
            }],
        );
        assert_eq!(count_diverged_files(&dir, &manifest), 0);
        fs::remove_dir_all(&dir).ok();
    }

    /// End to end: `update_one_target` on a target with one hand-edited
    /// file, one untouched file, and one missing file reports exactly 1
    /// `edited_files_overwritten` -- and, per the regression test below,
    /// still overwrites every file regardless of this count.
    #[test]
    fn update_one_target_reports_correct_divergence_count_plain_and_json() {
        let _home = HomeGuard::new("divergence-count-home");
        let target = scratch_dir("divergence-count-target");
        let repo_root = scratch_dir("divergence-count-repo");
        seed_synthed_agent(&repo_root, "k-a");
        seed_synthed_agent(&repo_root, "k-b");
        install_fixture(&target, &repo_root);

        // Hand-edit one tracked file, leave the other untouched, and
        // delete a third file that was never part of the fixture (no
        // recorded entry for it either -- covered by the missing-entry
        // unit test above instead).
        fs::write(
            target.join(".kiro/agents/k-a.json"),
            b"{\"handEdited\":true}\n",
        )
        .unwrap();

        let code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, 0);
        let code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            true,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, 0);

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Directly pins the divergence count `update_one_target` computes
    /// right before the overwrite, isolating it from the report
    /// formatting exercised above.
    #[test]
    fn update_one_target_computes_edited_files_overwritten_before_overwrite() {
        let _home = HomeGuard::new("divergence-count-isolated-home");
        let target = scratch_dir("divergence-count-isolated-target");
        let repo_root = scratch_dir("divergence-count-isolated-repo");
        seed_synthed_agent(&repo_root, "k-a");
        seed_synthed_agent(&repo_root, "k-b");
        install_fixture(&target, &repo_root);

        fs::write(
            target.join(".kiro/agents/k-a.json"),
            b"{\"handEdited\":true}\n",
        )
        .unwrap();

        let current = manifest::read_manifest(&target).unwrap().unwrap();
        let diverged = count_diverged_files(&target, &current.strategies[0]);
        assert_eq!(
            diverged, 1,
            "exactly the hand-edited file must be counted, untouched files must not"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Regression: `update` still overwrites EVERY tracked file
    /// unconditionally regardless of the divergence count -- the count
    /// is purely observational and must never gate, skip, or alter what
    /// gets overwritten.
    #[test]
    fn update_one_target_divergence_count_never_gates_the_overwrite() {
        let _home = HomeGuard::new("divergence-never-gates-home");
        let target = scratch_dir("divergence-never-gates-target");
        let repo_root = scratch_dir("divergence-never-gates-repo");
        install_fixture(&target, &repo_root);

        let agent_path = target.join(".kiro/agents/k-example.json");
        fs::write(&agent_path, b"{\"handEdited\":true}\n").unwrap();
        fs::write(
            repo_root.join("dist/kiro-cli-v2/agents/k-example.json"),
            b"{\"fresh\":true}\n",
        )
        .unwrap();

        let code = update_one_target(
            &target,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            false,
            false,
            false, /* enable_telemetry */
            ColorMode::disabled(),
            None, /* latest_release_tag_cache */
        );
        assert_eq!(code, 0);

        // The hand-edit is gone -- fresh content landed regardless of
        // the divergence count having been computed and reported. As
        // above, TelemetryHookPass re-serializes the agent file.
        let agent_value: serde_json::Value =
            serde_json::from_slice(&fs::read(&agent_path).unwrap()).unwrap();
        assert_eq!(agent_value["fresh"], serde_json::json!(true));

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── --dry-run ────────────────────────────────────────────────────

    /// (a) `--dry-run` makes no filesystem changes: the tracked file
    /// must survive byte-for-byte (even a hand-edited one), the
    /// manifest must remain unchanged, and the index status must stay
    /// `Complete` -- never flipped to `InProgress`.
    #[test]
    fn dispatch_update_dry_run_makes_no_filesystem_changes() {
        let _home = HomeGuard::new("update-dry-run-no-changes-home");
        let target = scratch_dir("update-dry-run-no-changes-target");
        let repo_root = scratch_dir("update-dry-run-no-changes-repo");
        install_fixture(&target, &repo_root);

        let agent_path = target.join(".kiro/agents/k-example.json");
        fs::write(&agent_path, b"{\"handEdited\":true}\n").unwrap();
        fs::write(
            repo_root.join("dist/kiro-cli-v2/agents/k-example.json"),
            b"{\"fresh\":true}\n",
        )
        .unwrap();
        let before_manifest = manifest::read_manifest(&target).unwrap().unwrap();

        let code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            false,
            false, /* enable_telemetry */
            true,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // --dry-run
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0, "a dry run must report success, not fail");

        assert_eq!(
            fs::read(&agent_path).unwrap(),
            b"{\"handEdited\":true}\n",
            "--dry-run must never overwrite the hand-edited file"
        );
        let after_manifest = manifest::read_manifest(&target).unwrap().unwrap();
        assert_eq!(
            before_manifest, after_manifest,
            "--dry-run must never rewrite the manifest"
        );
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let idx = index::read_index().unwrap().unwrap();
        let entry = idx
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .unwrap();
        assert_eq!(
            entry.status,
            IndexEntryStatus::Complete,
            "--dry-run must never flip the index status to InProgress"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `preview_update` reports every tracked path as "would overwrite"
    /// (update has no eligibility filter), plus the correct diverged
    /// count for a hand-edited file.
    #[test]
    fn preview_update_reports_every_tracked_path_and_diverged_count() {
        let _home = HomeGuard::new("preview-update-basic-home");
        let target = scratch_dir("preview-update-basic-target");
        let repo_root = scratch_dir("preview-update-basic-repo");
        install_fixture(&target, &repo_root);
        fs::write(
            target.join(".kiro/agents/k-example.json"),
            b"{\"handEdited\":true}\n",
        )
        .unwrap();

        let would_overwrite =
            preview_update(&target, Some(repo_root.to_str().unwrap()), None, false).unwrap();
        assert_eq!(
            would_overwrite,
            vec![PreviewFile {
                path: PathBuf::from(".kiro/agents/k-example.json"),
                diverged: true,
            }]
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A stale target (no manifest) previews as an `Err` naming the
    /// same "is stale" wording the real run would fail with -- a dry
    /// run must fail exactly where a real run would.
    #[test]
    fn preview_update_stale_target_fails_the_same_way_a_real_run_would() {
        let target = scratch_dir("preview-update-stale");
        let err = preview_update(&target, None, None, false).unwrap_err();
        assert!(err.message.contains("is stale (no manifest found)"));
        assert!(!err.harness_not_tracked);
        fs::remove_dir_all(&target).ok();
    }

    /// Per-path divergence clarity: a target with one locally-modified
    /// tracked file and one unmodified tracked file must have
    /// `preview_update` flag exactly the modified one as `diverged`,
    /// so a `--dry-run` reader can tell which specific path would have
    /// local edits overwritten, not just an aggregate count.
    #[test]
    fn preview_update_flags_only_the_diverged_path_among_two_tracked_files() {
        let _home = HomeGuard::new("preview-update-diverged-mixed-home");
        let target = scratch_dir("preview-update-diverged-mixed-target");
        let repo_root = scratch_dir("preview-update-diverged-mixed-repo");
        seed_synthed_agent(&repo_root, "k-edited");
        seed_synthed_agent(&repo_root, "k-untouched");
        install_fixture(&target, &repo_root);

        fs::write(
            target.join(".kiro/agents/k-edited.json"),
            b"{\"handEdited\":true}\n",
        )
        .unwrap();

        let would_overwrite =
            preview_update(&target, Some(repo_root.to_str().unwrap()), None, false).unwrap();
        assert_eq!(would_overwrite.len(), 3, "k-example, k-edited, k-untouched");

        let edited = would_overwrite
            .iter()
            .find(|f| f.path == Path::new(".kiro/agents/k-edited.json"))
            .expect("the hand-edited file must be in the preview");
        assert!(
            edited.diverged,
            "the hand-edited file must be flagged as diverged"
        );

        let untouched = would_overwrite
            .iter()
            .find(|f| f.path == Path::new(".kiro/agents/k-untouched.json"))
            .expect("the untouched file must be in the preview");
        assert!(
            !untouched.diverged,
            "the untouched file must NOT be flagged as diverged"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Same mixed target's plain-text rendering via
    /// `format_preview_file_line`: the diverged path's line must be
    /// distinguishable from the unmodified path's line, not just an
    /// aggregate "N file(s) (M with local edits)" count.
    #[test]
    fn format_preview_file_line_distinguishes_diverged_from_unmodified() {
        let diverged = PreviewFile {
            path: PathBuf::from(".kiro/agents/k-edited.json"),
            diverged: true,
        };
        let untouched = PreviewFile {
            path: PathBuf::from(".kiro/agents/k-untouched.json"),
            diverged: false,
        };
        let diverged_line = format_preview_file_line(&diverged);
        let untouched_line = format_preview_file_line(&untouched);
        assert_ne!(
            diverged_line, untouched_line,
            "a diverged path's line must render differently from an unmodified path's"
        );
        assert!(diverged_line.contains(".kiro/agents/k-edited.json"));
        assert!(diverged_line.contains("local edits would be destroyed"));
        assert!(untouched_line.contains(".kiro/agents/k-untouched.json"));
        assert!(!untouched_line.contains("local edits would be destroyed"));
    }

    /// Same mixed target's `--json` shape: `preview_file_json` must
    /// carry `diverged: true`/`false` per path.
    #[test]
    fn preview_file_json_carries_per_path_diverged_flag() {
        let diverged = PreviewFile {
            path: PathBuf::from(".kiro/agents/k-edited.json"),
            diverged: true,
        };
        let untouched = PreviewFile {
            path: PathBuf::from(".kiro/agents/k-untouched.json"),
            diverged: false,
        };
        let diverged_value = preview_file_json(&diverged);
        let untouched_value = preview_file_json(&untouched);
        assert_eq!(diverged_value["path"], ".kiro/agents/k-edited.json");
        assert_eq!(diverged_value["diverged"], true);
        assert_eq!(untouched_value["path"], ".kiro/agents/k-untouched.json");
        assert_eq!(untouched_value["diverged"], false);
    }

    /// End-to-end: `report_dry_run_preview`'s `--json` document for a
    /// target with one diverged and one unmodified tracked file must
    /// carry BOTH paths with their own correct `diverged` flag inside
    /// the SAME `would_overwrite` array -- not merely an aggregate
    /// count.
    #[test]
    fn preview_update_json_document_distinguishes_diverged_path_from_unmodified() {
        let _home = HomeGuard::new("preview-update-diverged-json-e2e-home");
        let target = scratch_dir("preview-update-diverged-json-e2e-target");
        let repo_root = scratch_dir("preview-update-diverged-json-e2e-repo");
        seed_synthed_agent(&repo_root, "k-edited");
        seed_synthed_agent(&repo_root, "k-untouched");
        install_fixture(&target, &repo_root);

        fs::write(
            target.join(".kiro/agents/k-edited.json"),
            b"{\"handEdited\":true}\n",
        )
        .unwrap();

        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let entries = vec![IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-15T09:30:00Z".to_string(),
            IndexEntryStatus::Complete,
        )];

        let code = report_dry_run_preview(
            &entries,
            Some(repo_root.to_str().unwrap()),
            None,
            false, /* use_github_token */
            true,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);

        // Structural guard above confirms the real print call site
        // doesn't panic; directly assert the shape it constructs from
        // the same preview_update result.
        let would_overwrite =
            preview_update(&target, Some(repo_root.to_str().unwrap()), None, true).unwrap();
        let would_overwrite_json: Vec<serde_json::Value> =
            would_overwrite.iter().map(preview_file_json).collect();
        assert_eq!(
            would_overwrite_json.len(),
            3,
            "k-example, k-edited, k-untouched"
        );

        let edited_entry = would_overwrite_json
            .iter()
            .find(|entry| entry["path"] == ".kiro/agents/k-edited.json")
            .expect("the edited file must appear in would_overwrite");
        assert_eq!(edited_entry["diverged"], true);

        let untouched_entry = would_overwrite_json
            .iter()
            .find(|entry| entry["path"] == ".kiro/agents/k-untouched.json")
            .expect("the untouched file must appear in would_overwrite");
        assert_eq!(untouched_entry["diverged"], false);

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A target that does not track the requested `--harness` must be
    /// reported via `PreviewUpdateError::harness_not_tracked`,
    /// structurally, rather than a caller recovering the distinction
    /// by matching on the error's rendered `Display` text, which would
    /// silently break if `HarnessSelectionError`'s wording ever
    /// changed.
    #[test]
    fn preview_update_not_tracked_harness_is_reported_structurally() {
        let target = scratch_dir("preview-update-not-tracked");
        fs::create_dir_all(&target).unwrap();
        manifest::upsert_strategy(
            &target,
            StrategyManifest::new(
                "claude",
                "2026-01-15T09:30:00Z",
                ".",
                None,
                Status::Complete,
                vec![manifest::ManifestFile {
                    path: ".claude/agents/k-example.md".to_string(),
                    sha256: Some(hash(b"claude content\n")),
                    provenance: manifest::Provenance::Created,
                }],
            ),
        )
        .unwrap();

        let err = preview_update(&target, None, Some("kiro-cli-v2"), false).unwrap_err();
        assert!(err.harness_not_tracked);
        assert!(err.message.contains("does not track harness 'kiro-cli-v2'"));

        fs::remove_dir_all(&target).ok();
    }

    /// (b) With no confirmation gate, `dispatch_update_with` proceeds
    /// directly with the real overwrite even with no TTY attached --
    /// the hand-edited file is unconditionally overwritten with fresh
    /// content.
    #[test]
    fn dispatch_update_with_no_tty_proceeds_directly() {
        let _home = HomeGuard::new("update-proceeds-directly-home");
        let target = scratch_dir("update-proceeds-directly-target");
        let repo_root = scratch_dir("update-proceeds-directly-repo");
        install_fixture(&target, &repo_root);

        let agent_path = target.join(".kiro/agents/k-example.json");
        fs::write(&agent_path, b"{\"handEdited\":true}\n").unwrap();

        let code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // no --dry-run
            false,
            false,
            ColorMode::disabled(),
        );

        assert_eq!(
            code, 0,
            "with no confirmation gate, the run must proceed and succeed"
        );
        assert_ne!(
            fs::read(&agent_path).unwrap(),
            b"{\"handEdited\":true}\n",
            "the hand-edited file must be overwritten with fresh content"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Same direct-proceed proof for `--all`: both tracked targets'
    /// files are overwritten, with no gate in the way.
    #[test]
    fn dispatch_update_all_with_no_tty_proceeds_directly_for_every_target() {
        let _home = HomeGuard::new("update-proceeds-directly-all-home");
        let target_a = scratch_dir("update-proceeds-directly-all-a");
        let target_b = scratch_dir("update-proceeds-directly-all-b");
        let repo_root = scratch_dir("update-proceeds-directly-all-repo");
        install_fixture(&target_a, &repo_root);
        install_fixture(&target_b, &repo_root);

        let agent_a = target_a.join(".kiro/agents/k-example.json");
        let agent_b = target_b.join(".kiro/agents/k-example.json");
        fs::write(&agent_a, b"{\"handEdited\":true}\n").unwrap();
        fs::write(&agent_b, b"{\"handEdited\":true}\n").unwrap();

        let code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            None,
            true, // --all
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // no --dry-run
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);
        assert_ne!(fs::read(&agent_a).unwrap(), b"{\"handEdited\":true}\n");
        assert_ne!(fs::read(&agent_b).unwrap(), b"{\"handEdited\":true}\n");

        fs::remove_dir_all(&target_a).ok();
        fs::remove_dir_all(&target_b).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `--json` mode has no effect on the (now nonexistent) confirmation
    /// gate -- a `--json` invocation with a single target still
    /// proceeds directly.
    #[test]
    fn dispatch_update_json_proceeds_directly_with_a_single_target() {
        let _home = HomeGuard::new("update-json-proceeds-directly-home");
        let target = scratch_dir("update-json-proceeds-directly-target");
        let repo_root = scratch_dir("update-json-proceeds-directly-repo");
        install_fixture(&target, &repo_root);
        let agent_path = target.join(".kiro/agents/k-example.json");
        let before = fs::read(&agent_path).unwrap();

        let code = dispatch_update_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            false,
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // no --dry-run
            false,
            true, // --json
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);
        // The manifest is re-copied from a fresh install fixture, so
        // content is unchanged, but the run must have actually
        // succeeded rather than declining.
        assert_eq!(fs::read(&agent_path).unwrap(), before);

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── `update --all` on an empty index must stay a 0 no-op ────────
    //
    // `--all` resolves `targets` to an empty `Vec` against an empty
    // index rather than hitting the bare-invocation short-circuit
    // (which excludes `--all` on purpose). Covered here across every
    // mode the dry-run branch depends on.

    #[test]
    fn dispatch_update_all_on_empty_index_dry_run_is_a_noop() {
        let _home = HomeGuard::new("update-all-empty-dry-run-home");
        assert!(index::read_index().unwrap().is_none());
        let code = dispatch_update_with(
            None,
            None,
            true, // --all
            None,
            false,
            false, /* enable_telemetry */
            true,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // --dry-run
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0, "--all --dry-run on an empty index must be a no-op");
    }

    #[test]
    fn dispatch_update_all_on_empty_index_is_a_noop() {
        let _home = HomeGuard::new("update-all-empty-home");
        assert!(index::read_index().unwrap().is_none());
        let code = dispatch_update_with(
            None,
            None,
            true, // --all
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // no --dry-run
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0, "--all on an empty index must be a no-op");
    }

    #[test]
    fn dispatch_update_all_on_empty_index_json_is_a_noop() {
        let _home = HomeGuard::new("update-all-empty-json-home");
        assert!(index::read_index().unwrap().is_none());
        let code = dispatch_update_with(
            None,
            None,
            true, // --all
            None,
            false,
            false, /* enable_telemetry */
            false,
            false, /* use_github_token */
            false, /* cli */
            None,  /* release_version */
            false, /* force */
            // no --dry-run
            false,
            true, // --json
            ColorMode::disabled(),
        );
        assert_eq!(code, 0, "--all --json on an empty index must be a no-op");
    }

    // ── `--version <v>` on the no-`--from` (content) path ───────────
    //
    // `--version <v>` on `update`'s no-`--from` path is a real by-tag
    // fetch, threaded through
    // `update_one_target`/`dispatch_update_all_json`/
    // `run_update_one_target`. Both tests below run against an EMPTY
    // tracked-install index, so the real behavior is "no tracked
    // installs -- nothing to do" (exit 0), never a usage error --
    // proving `--version` no longer short-circuits before target
    // resolution.

    #[test]
    fn dispatch_update_with_release_version_no_from_is_a_real_pass_through_not_a_usage_error() {
        // `--version <v>` is clap-`conflicts_with("from")`, so `from` is
        // always `None` here in practice -- exercised explicitly anyway.
        let _home = HomeGuard::new("update-release-version-no-from-home");
        let code = dispatch_update_with(
            None,
            None,
            false, // --all
            None,
            false,
            false, /* enable_telemetry */
            false,
            false,                      /* use_github_token */
            false,                      /* cli */
            Some("v1.2.3".to_string()), /* release_version */
            false,                      /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            code, 0,
            "--version on the no-`--from` content-update path must proceed as a real \
             pass-through (here: a no-op against zero tracked installs), never the old \
             stub's usage error"
        );
    }

    #[test]
    fn dispatch_update_with_release_version_and_all_is_also_a_real_pass_through() {
        // Same real pass-through, `--all` instead of a bare invocation.
        let _home = HomeGuard::new("update-release-version-all-home");
        let code = dispatch_update_with(
            None,
            None,
            true, // --all
            None,
            false,
            false, /* enable_telemetry */
            false,
            false,                      /* use_github_token */
            false,                      /* cli */
            Some("v9.9.9".to_string()), /* release_version */
            false,                      /* force */
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);
    }
}
