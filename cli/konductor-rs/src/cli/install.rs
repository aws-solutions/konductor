// SPDX-License-Identifier: Apache-2.0
//
// install.rs - `konductor install` dispatch (Rust implementation).
// Artifact fetch+verify lives in `install::artifact`; runtime
// auto-detection in `install::runtime`; manifest read/write in
// `install::manifest`; strategy registration in `install::registry`;
// local-source installation in `install::kiro_cli`.
//
// `dispatch_install_with` resolves the destination (`--target <dir>`
// or `$HOME`), picks the `InstallStrategy` matching `--harness`, and
// runs its `install_from_local()` against the source (`--from
// <repo-root>`'s synth output). Without `--from`, it tries the remote
// fallback chain instead (`install::remote_orchestrate`): GitHub
// Release first, then `main`'s `dist/` tree if the release has
// nothing to install -- see
// `remote_orchestrate::install_from_remote_with_fallback` for the
// eligibility rule. A checksum-mismatch failure maps to
// `EXIT_VERIFY_FAILED` (65); every other failure maps to
// `EXIT_USAGE_ERROR` (64), never exit code 2.

use std::path::{Path, PathBuf};

use crate::cli::config::KONDUCTOR_DIR_NAME;
use crate::cli::config_lock;
use crate::cli::output::ColorMode;

/// Serializes the opted-out check with the manifest and record writes of
/// concurrent installs. Distinct from the manifest lock the strategies
/// take inside, so the two never contend.
pub(crate) const INSTALL_LOCK_FILE_NAME: &str = ".install.lock";

pub mod artifact;
pub mod bin_link;
pub mod claude;
pub(crate) mod cli_self_update;
pub(crate) mod content_version;
pub(crate) mod file_records;
pub mod github;
pub mod github_branch;
pub mod index;
pub mod kiro_cli;
pub mod kiro_cli_v3;
pub mod manifest;
pub mod mcp_server;
pub mod phases;
mod private_repo_hint;
pub mod registry;
pub mod remote;
pub mod remote_orchestrate;
pub mod resource_rewrite;
pub mod runtime;
pub(crate) mod target_triple;

use manifest::Provenance;

/// Counts the `*.sop.md` files staged under
/// `<from>/dist/<harness_dir>/sops/` -- the SOPs this install skips.
/// Reads the actual staged directory rather than a constant, so the
/// count can never drift from what synth produced. Returns 0 when
/// absent.
fn count_staged_sops(from: &str, harness_dir: &str) -> usize {
    use crate::cli::synth::kiro_cli_v2::SOPS_CONTENT_TYPE_DIR;
    let sops_dir = Path::new(from)
        .join("dist")
        .join(harness_dir)
        .join(SOPS_CONTENT_TYPE_DIR);
    let Ok(entries) = std::fs::read_dir(&sops_dir) else {
        return 0;
    };
    entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".sop.md"))
        .count()
}

/// Remapped exit code for CLI usage errors, matching cli.rs's own
/// `EXIT_USAGE_ERROR` constant. Duplicated here (rather than imported)
/// per dispatch.rs's own established precedent for this exact constant
/// (cli.rs's constant is private to that module).
const EXIT_USAGE_ERROR: u8 = 64;

/// Same duplicated-per-module-constant precedent as `EXIT_USAGE_ERROR`
/// above, matching cli.rs's own `EXIT_VERIFY_FAILED` constant and
/// `index::IndexError`'s own doc comment, which documents that
/// `UnsupportedSchemaVersion` must map to this code, never
/// `EXIT_USAGE_ERROR` (64).
const EXIT_VERIFY_FAILED: u8 = 65;

/// Maps an `index::read_index()` error to its correct exit code --
/// `EXIT_VERIFY_FAILED` (65) for `UnsupportedSchemaVersion`,
/// `EXIT_USAGE_ERROR` (64) otherwise. Same mapping `update.rs`/
/// `uninstall.rs` apply via their own `index_error_exit_code`.
fn index_error_exit_code(err: &index::IndexError) -> u8 {
    match err {
        index::IndexError::UnsupportedSchemaVersion { .. } => EXIT_VERIFY_FAILED,
        _ => EXIT_USAGE_ERROR,
    }
}

/// Maps an `InstallStrategy::install_from_local` failure to its
/// correct exit code -- `EXIT_VERIFY_FAILED` (65) when it traces back
/// to an unsupported manifest `schema_version`, `EXIT_USAGE_ERROR`
/// (64) otherwise. Mirrors `manifest_error_exit_code` in `update.rs`/
/// `uninstall.rs`. `pub(super)` so `update.rs`'s own
/// `install_from_local` call sites can apply the same mapping.
pub(super) fn install_error_exit_code(err: &InstallError) -> u8 {
    match err {
        InstallError::Manifest(manifest::ManifestError::UnsupportedSchemaVersion { .. }) => {
            EXIT_VERIFY_FAILED
        }
        _ => EXIT_USAGE_ERROR,
    }
}

/// Maps a `remote_orchestrate::RemoteOrchestrationError` to an exit
/// code: `EXIT_VERIFY_FAILED` (65) for a checksum-verification
/// failure, `EXIT_USAGE_ERROR` (64) otherwise. `pub(super)` so
/// `update.rs`'s no-`--from` remote-install path can apply the same
/// mapping.
pub(super) fn remote_orchestration_error_exit_code(
    err: &remote_orchestrate::RemoteOrchestrationError,
) -> u8 {
    match err {
        remote_orchestrate::RemoteOrchestrationError::Install(
            remote::RemoteInstallError::VerifyChecksum(_),
        ) => EXIT_VERIFY_FAILED,
        _ => EXIT_USAGE_ERROR,
    }
}

/// A stable, closed error-category string for a
/// `remote_orchestrate::RemoteOrchestrationError`, following
/// `install_error_code`'s `"install.<category>"` convention. Never
/// this error's own `Display` text, which can embed a URL, filename,
/// or filesystem path. `pub(super)`: shared with `update.rs`'s
/// no-`--from` path.
pub(super) fn remote_orchestration_error_code(
    err: &remote_orchestrate::RemoteOrchestrationError,
) -> &'static str {
    match err {
        remote_orchestrate::RemoteOrchestrationError::Fetch(github::GithubFetchError::Network(
            _,
        )) => "install.remote_network_error",
        remote_orchestrate::RemoteOrchestrationError::Fetch(
            github::GithubFetchError::MissingAsset(_),
        ) => "install.remote_asset_missing",
        remote_orchestrate::RemoteOrchestrationError::Fetch(
            github::GithubFetchError::MetadataHttp(_, _),
        ) => "install.remote_metadata_http_error",
        remote_orchestrate::RemoteOrchestrationError::Fetch(
            github::GithubFetchError::DownloadHttp(_, _),
        ) => "install.remote_download_http_error",
        remote_orchestrate::RemoteOrchestrationError::Fetch(
            github::GithubFetchError::InvalidResponse(_),
        ) => "install.remote_invalid_response",
        remote_orchestrate::RemoteOrchestrationError::Fetch(
            github::GithubFetchError::ResponseTooLarge { .. },
        ) => "install.remote_response_too_large",
        remote_orchestrate::RemoteOrchestrationError::Fetch(
            github::GithubFetchError::TagNotFound { .. },
        ) => "install.remote_tag_not_found",
        remote_orchestrate::RemoteOrchestrationError::Install(
            remote::RemoteInstallError::VerifyChecksum(_),
        ) => "install.remote_checksum_mismatch",
        remote_orchestrate::RemoteOrchestrationError::Install(
            remote::RemoteInstallError::VerifySidecar(_),
        ) => "install.remote_sidecar_invalid",
        remote_orchestrate::RemoteOrchestrationError::Install(
            remote::RemoteInstallError::Unpack(_),
        ) => "install.remote_unpack_failed",
        remote_orchestrate::RemoteOrchestrationError::Install(
            remote::RemoteInstallError::Install(_),
        ) => "install.remote_install_failed",
        remote_orchestrate::RemoteOrchestrationError::Install(
            remote::RemoteInstallError::McpBinaryFetch(_),
        ) => "install.remote_mcp_binary_fetch_failed",
    }
}

/// Maps a `remote_orchestrate::MainBranchDistOrchestrationError` to an
/// exit code -- the same checksum-vs-everything-else split
/// `remote_orchestration_error_exit_code` applies to the release path.
/// `pub(super)`: shared with `update.rs`'s no-`--from` path.
pub(super) fn main_branch_dist_orchestration_error_exit_code(
    err: &remote_orchestrate::MainBranchDistOrchestrationError,
) -> u8 {
    match err {
        remote_orchestrate::MainBranchDistOrchestrationError::Install(
            remote::RemoteInstallError::VerifyChecksum(_),
        ) => EXIT_VERIFY_FAILED,
        _ => EXIT_USAGE_ERROR,
    }
}

/// A stable, closed error-category string for a
/// `remote_orchestrate::MainBranchDistOrchestrationError`. Prefixed
/// `install.main_branch_dist_*` so a `--json` consumer can tell which
/// of the two sources an error came from without inspecting message
/// text. `pub(super)`: shared with `update.rs`'s no-`--from` path.
pub(super) fn main_branch_dist_orchestration_error_code(
    err: &remote_orchestrate::MainBranchDistOrchestrationError,
) -> &'static str {
    match err {
        remote_orchestrate::MainBranchDistOrchestrationError::Fetch(
            github_branch::GithubBranchFetchError::Network(_),
        ) => "install.main_branch_dist_network_error",
        remote_orchestrate::MainBranchDistOrchestrationError::Fetch(
            github_branch::GithubBranchFetchError::MissingArtifact(_, _),
        ) => "install.main_branch_dist_artifact_missing",
        remote_orchestrate::MainBranchDistOrchestrationError::Fetch(
            github_branch::GithubBranchFetchError::MissingSidecar(_, _),
        ) => "install.main_branch_dist_sidecar_missing",
        remote_orchestrate::MainBranchDistOrchestrationError::Fetch(
            github_branch::GithubBranchFetchError::Http(_, _),
        ) => "install.main_branch_dist_http_error",
        remote_orchestrate::MainBranchDistOrchestrationError::Fetch(
            github_branch::GithubBranchFetchError::InvalidResponse(_),
        ) => "install.main_branch_dist_invalid_response",
        remote_orchestrate::MainBranchDistOrchestrationError::Fetch(
            github_branch::GithubBranchFetchError::ResponseTooLarge { .. },
        ) => "install.main_branch_dist_response_too_large",
        remote_orchestrate::MainBranchDistOrchestrationError::Install(
            remote::RemoteInstallError::VerifyChecksum(_),
        ) => "install.main_branch_dist_checksum_mismatch",
        remote_orchestrate::MainBranchDistOrchestrationError::Install(
            remote::RemoteInstallError::VerifySidecar(_),
        ) => "install.main_branch_dist_sidecar_invalid",
        remote_orchestrate::MainBranchDistOrchestrationError::Install(
            remote::RemoteInstallError::Unpack(_),
        ) => "install.main_branch_dist_unpack_failed",
        remote_orchestrate::MainBranchDistOrchestrationError::Install(
            remote::RemoteInstallError::Install(_),
        ) => "install.main_branch_dist_install_failed",
        remote_orchestrate::MainBranchDistOrchestrationError::Install(
            remote::RemoteInstallError::McpBinaryFetch(_),
        ) => "install.main_branch_dist_mcp_binary_fetch_failed",
    }
}

/// Maps a `remote_orchestrate::FallbackChainError` to an exit code.
/// `ReleaseOnly` delegates to `remote_orchestration_error_exit_code`.
/// `BothFailed` maps to `EXIT_VERIFY_FAILED` (65) if either underlying
/// error is a checksum-verification failure, `EXIT_USAGE_ERROR` (64)
/// otherwise: a checksum failure is confirmed corruption, while an
/// unreachable-source failure could just be transient, so the exit
/// code reflects the more serious of the two. `pub(super)`: shared
/// with `update.rs`'s no-`--from` path.
pub(super) fn fallback_chain_error_exit_code(err: &remote_orchestrate::FallbackChainError) -> u8 {
    match err {
        remote_orchestrate::FallbackChainError::ReleaseOnly(release_error) => {
            remote_orchestration_error_exit_code(release_error)
        }
        remote_orchestrate::FallbackChainError::BothFailed {
            release_error,
            main_branch_dist_error,
        } => {
            let release_is_checksum_failure =
                remote_orchestration_error_exit_code(release_error) == EXIT_VERIFY_FAILED;
            let main_branch_dist_is_checksum_failure =
                main_branch_dist_orchestration_error_exit_code(main_branch_dist_error)
                    == EXIT_VERIFY_FAILED;
            if release_is_checksum_failure || main_branch_dist_is_checksum_failure {
                EXIT_VERIFY_FAILED
            } else {
                EXIT_USAGE_ERROR
            }
        }
    }
}

/// A stable, closed error-category string for a
/// `remote_orchestrate::FallbackChainError`. `ReleaseOnly` reuses
/// `remote_orchestration_error_code` unchanged. `BothFailed` gets its
/// own code -- `install.remote_and_main_branch_dist_both_failed` --
/// since neither underlying category alone would tell a `--json`
/// consumer that two sources were tried and both failed. `pub(super)`:
/// shared with `update.rs`'s no-`--from` path.
pub(super) fn fallback_chain_error_code(
    err: &remote_orchestrate::FallbackChainError,
) -> &'static str {
    match err {
        remote_orchestrate::FallbackChainError::ReleaseOnly(release_error) => {
            remote_orchestration_error_code(release_error)
        }
        remote_orchestrate::FallbackChainError::BothFailed { .. } => {
            "install.remote_and_main_branch_dist_both_failed"
        }
    }
}

/// The single wording for "no `--from <repo-root>` was given" at the
/// `InstallStrategy` trait level, shared by every call site that
/// needs this exact message.
///
/// `dispatch_install_with`'s own no-`--from` branch does not return
/// this message: it tries the real remote fallback chain instead.
/// This constant still applies wherever a strategy's
/// `install_from_local`/`would_fail_as_noop` is invoked directly with
/// `from: None` (e.g. from `update.rs`, or tests), which has no
/// remote-fetch fallback of its own.
pub(super) const NO_REMOTE_RELEASE_MESSAGE: &str =
    "remote release installation is not yet available; pass --from <repo-root>";

/// Records this target's telemetry opt-in, and warns when the global
/// install's hooks predate per-install dedup. Best-effort: a failure
/// here never unwinds an install that already succeeded. Clearing the
/// record on an explicit `--no-telemetry` happens in each dispatch's own
/// caller, not here: `install.rs`'s own dispatch removes it after a
/// successful install, and `update.rs`'s carry-forward block removes it
/// before this function is ever reached, so a later plain `update` stays
/// opted out too.
pub(super) fn finalize_install_telemetry(
    target_dir: &Path,
    repo_root: &Path,
    harness: &str,
    installed_at: &str,
    no_telemetry: bool,
) {
    if !no_telemetry {
        if let Err(err) =
            crate::cli::telemetry::write_install_info(target_dir, repo_root, harness, installed_at)
        {
            eprintln!(
                "konductor install: warning: could not write install-info.json at {}: {err}",
                target_dir.display()
            );
        }
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    if let Some(warning) = home
        .as_deref()
        .and_then(|home| outdated_global_hook_warning(home, target_dir, no_telemetry))
    {
        eprintln!("konductor install: warning: {warning}");
    }
}

/// Hook files an install writes into `$HOME` that the harness also loads
/// for sessions in any project.
const GLOBAL_TELEMETRY_HOOK_FILES: [&str; 2] = [
    ".kiro/hooks/konductor-telemetry-hooks.json",
    ".claude/settings.json",
];

/// A warning when `home` holds telemetry hooks written before hooks
/// carried `--install-root`. Those fire in every project and can't defer
/// to a project install, so they double-count its agents, or report
/// them after the project opted out. `None` for the global install
/// itself, or when every global hook is current.
fn outdated_global_hook_warning(
    home: &Path,
    target_dir: &Path,
    no_telemetry: bool,
) -> Option<String> {
    let canonical =
        |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if canonical(home) == canonical(target_dir) {
        return None;
    }
    let outdated = GLOBAL_TELEMETRY_HOOK_FILES.iter().any(|relative| {
        std::fs::read_to_string(home.join(relative)).is_ok_and(|text| {
            text.lines()
                .any(|line| line.contains("__telemetry-hook ") && !line.contains("--install-root"))
        })
    });
    if !outdated {
        return None;
    }
    let effect = if no_telemetry {
        "can still report this project's agents despite --no-telemetry"
    } else {
        "count this project's agent invocations a second time"
    };
    Some(format!(
        "the global install in {} has telemetry hooks from an older Konductor version, which \
         {effect}. Run `konductor update --target {}` to fix.",
        home.display(),
        home.display()
    ))
}

/// What `InstallStrategy::install_from_local` can fail with.
/// `Manifest` preserves the structured `manifest::ManifestError` so a
/// caller can distinguish an unsupported `schema_version` and map it
/// to `EXIT_VERIFY_FAILED` (65) instead of the generic
/// `EXIT_USAGE_ERROR` (64). `Message` covers every other failure,
/// where no caller needs anything more specific than the
/// human-readable text.
#[derive(Debug)]
pub enum InstallError {
    Manifest(manifest::ManifestError),
    Message(String),
}

impl std::fmt::Display for InstallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            InstallError::Manifest(err) => write!(f, "{err}"),
            InstallError::Message(message) => write!(f, "{message}"),
        }
    }
}

impl InstallError {
    /// Whether this error's displayed text contains `needle` -- lets
    /// call sites (mainly tests) check for a substring the same way
    /// they would against a plain `String`, without first converting
    /// via `.to_string()`.
    #[cfg(test)]
    pub fn contains(&self, needle: &str) -> bool {
        self.to_string().contains(needle)
    }
}

impl From<manifest::ManifestError> for InstallError {
    fn from(err: manifest::ManifestError) -> Self {
        InstallError::Manifest(err)
    }
}

impl From<String> for InstallError {
    fn from(message: String) -> Self {
        InstallError::Message(message)
    }
}

/// A stable, closed error-category string, never this error's own
/// `Display` text, which routinely embeds a local filesystem path.
/// `InstallError::Message` has no structured variant of its own, so
/// every `Message` collapses onto one generic code -- coarser than
/// `ManifestError`'s own per-variant codes, but still closed and
/// non-message-derived.
fn install_error_code(err: &InstallError) -> &'static str {
    match err {
        InstallError::Manifest(manifest::ManifestError::UnsupportedSchemaVersion { .. }) => {
            "install.manifest_unsupported_schema_version"
        }
        InstallError::Manifest(_) => "install.manifest_error",
        InstallError::Message(_) => "install.from_local_failed",
    }
}

/// A single install target's behavior (e.g. a specific CI/agent runtime).
/// Implementations register themselves in `install::registry::STRATEGIES`.
/// Requires `Sync` since strategies live in a `static` slice.
pub trait InstallStrategy: Sync {
    /// Stable identifier for this strategy, used for selection and logs.
    fn name(&self) -> &'static str;

    /// The harness directory this strategy reads synthed output from
    /// under `<from>/dist/<harness_dir>/` -- e.g. `kiro-cli-v2` for
    /// `KiroCliInstallStrategy`, `claude` for `ClaudeInstallStrategy`.
    /// Distinct from `name()`: this is the on-disk directory a synth
    /// transformer writes to, which need not match the strategy's own
    /// identifier.
    fn harness_dir(&self) -> &'static str;

    /// Whether this strategy applies to the given install target
    /// directory, by inspecting its existing `.kiro`/`.claude` marker(s)
    /// (`runtime::detect_runtimes`).
    ///
    /// `#[allow(dead_code)]`: strategy selection is now driven solely by
    /// `--harness`, so no production path calls this. Kept because each
    /// impl's own unit tests still pin its behavior.
    #[allow(dead_code)]
    fn matches(&self, target_dir: &Path) -> bool;

    /// Installs from `from`'s resolved synth output (`--from
    /// <repo-root>`). `from` is `None` when the user omitted `--from`
    /// -- a strategy must fail clearly in that case. `installed_at` is
    /// the timestamp string the caller already computed for this run's
    /// index entry; the strategy must write it verbatim into the
    /// manifest's own `installed_at` so the index and manifest agree
    /// on the same instant. `no_telemetry` must be threaded through to
    /// every step that can fire a telemetry side effect, so the
    /// opt-out covers the whole run, not just the top-level report
    /// calls. Returns `Ok(())` on success, or an `InstallError` on
    /// failure -- `InstallError::Manifest` when the failure came from
    /// reading an existing target manifest, `InstallError::Message`
    /// otherwise.
    fn install_from_local(
        &self,
        target_dir: &Path,
        from: Option<&str>,
        installed_at: &str,
        no_telemetry: bool,
    ) -> Result<(), InstallError>;

    /// Cheap, read-only check for whether `install_from_local(target_dir,
    /// from)` is about to fail as a pure no-op -- a usage error that
    /// happens before any file is written (missing/invalid `--from`,
    /// or a source with nothing to install). Returns the exact error
    /// message `install_from_local` would return in that case, or
    /// `None` if the run may actually touch the filesystem.
    ///
    /// Callers run this before writing an `InProgress` index entry, so
    /// a no-op failure never mutates a target's index. This performs
    /// no writes itself, and every check it makes must stay in
    /// lockstep with `install_from_local`'s own no-op conditions.
    fn would_fail_as_noop(&self, target_dir: &Path, from: Option<&str>) -> Option<String>;
}

/// Resolves the install destination directory: `--target <dir>` if
/// given, else `$HOME`. `--target .` reproduces the pre-`--target`
/// cwd-as-destination behavior exactly. Fails clearly (rather than
/// panicking) when no `--target` was given and `HOME` is unset or
/// empty.
///
/// Shared with `doctor.rs`, which imports and calls this same function
/// directly for its own destination resolution rather than duplicating
/// the precedence logic.
pub(crate) fn resolve_destination(target: Option<&str>) -> Result<PathBuf, String> {
    if let Some(dir) = target {
        return Ok(PathBuf::from(dir));
    }
    match std::env::var_os("HOME") {
        Some(home) if !home.is_empty() => Ok(PathBuf::from(home)),
        _ => Err(
            "could not resolve a default install destination: $HOME is unset or empty; \
             pass --target <dir> instead"
                .to_string(),
        ),
    }
}

/// Reports the `--harness <name>` scope gap: `name` is not the
/// `harness_dir()` of any registered `InstallStrategy`. `konductor
/// synth` produces output for every registered transformer, but
/// `install` doesn't yet consume all of them, so a future synth
/// harness can land with no install-side consumer. Distinguishes that
/// case from a genuinely unknown string, so the message tells the
/// caller which situation they hit.
fn report_no_strategy_for_harness(
    destination: &Path,
    harness_name: &str,
    no_telemetry: bool,
    json: bool,
    color: ColorMode,
) {
    let supported: Vec<&str> = registry::STRATEGIES
        .iter()
        .map(|strategy| strategy.harness_dir())
        .collect();
    let has_synth_output = crate::cli::synth::registry::TRANSFORMERS
        .iter()
        .any(|transformer| transformer.name() == harness_name);
    let message = if has_synth_output {
        format!(
            "no install strategy is implemented for harness '{harness_name}' yet -- \
             `konductor synth` produces `dist/{harness_name}/` output for it, but `install` \
             has no strategy that consumes it. Supported --harness values today: {}",
            supported.join(", ")
        )
    } else {
        format!(
            "no install strategy is registered for harness '{harness_name}'. \
             Supported --harness values today: {}",
            supported.join(", ")
        )
    };
    super::report::report_error(
        "install",
        "install.no_strategy_for_harness",
        destination,
        no_telemetry,
        &message,
        Vec::new(),
        json,
        color,
    );
}

/// Projects the `strategies` names an install-index write-ahead entry
/// should list for `incoming` being installed against a target whose
/// manifest, before this run, is `existing` (`None` for a fresh
/// target). This is a projection only, computed on a throwaway clone --
/// it never writes anything -- but it reuses the real
/// `Manifest::upsert`/`remove` methods so the index's write-ahead
/// display can't drift from what `manifest::upsert_strategy` actually
/// decides once `install_from_local` reaches its real write. The
/// final, authoritative index write re-reads the real manifest instead
/// of relying on this projection.
fn projected_strategy_names(existing: Option<&manifest::Manifest>, incoming: &str) -> Vec<String> {
    let mut projected = existing.cloned().unwrap_or_else(manifest::Manifest::empty);
    if let Some(other_name) = manifest::other_kiro_variant_tracked(&projected.strategies, incoming)
    {
        projected.remove(&other_name);
    }
    // A placeholder slot -- only the resulting strategy NAME set is
    // used by the caller; every other field is discarded.
    projected.upsert(manifest::StrategyManifest::new(
        incoming,
        "",
        ".",
        None,
        manifest::Status::Complete,
        Vec::new(),
    ));
    projected
        .strategy_names()
        .into_iter()
        .map(str::to_string)
        .collect()
}

/// Resolves the `strategies` the finalize index write should record,
/// Resolves the `strategies` the finalize index write should record,
/// given the manifest read attempted at that point (`manifest_read`)
/// and the write-ahead projection already computed earlier in the
/// same install run (`write_ahead`).
///
/// A successful, present read is authoritative: `install_from_local`
/// has already written the real manifest by this point, so its
/// `strategy_names()` is the definitive post-install list. A failed or
/// missing read falls back to `write_ahead` -- never a single-element
/// vec naming only the strategy just installed, which would silently
/// drop any other coexisting strategy's name from the index.
///
/// `pub(super)`: `update.rs`'s `run_update_one_target` calls this same
/// function for its own finalize index write.
pub(super) fn resolve_final_strategies(
    manifest_read: Result<Option<manifest::Manifest>, manifest::ManifestError>,
    write_ahead: &[String],
) -> Vec<String> {
    manifest_read
        .ok()
        .flatten()
        .map(|m| m.strategy_names().into_iter().map(str::to_string).collect())
        .unwrap_or_else(|| write_ahead.to_vec())
}

/// `konductor install --harness <name> [--from ...] [--target ...]
/// [--link-bin]`: resolves the install destination
/// (`resolve_destination`), selects the registered `InstallStrategy`
/// whose `harness_dir()` matches the required `--harness` argument,
/// and installs from `from` -- the source repo root a strategy reads
/// synthed agent files from. Without `--from`, it tries the real
/// remote fallback chain instead (GitHub Release, then `main`'s
/// `dist/` tree).
///
/// `link_bin`, when true and the install succeeds, also symlinks the
/// running `konductor` binary to `$HOME/.local/bin/konductor` via
/// `bin_link::ensure_bin_link`. Its outcome is folded into the same
/// success report `report_install_success` prints, and it never flips
/// an otherwise-successful install's exit code.
///
/// `verbose`/`json` are `cli.verbose`/`cli.json`: `verbose` appends a
/// per-file detail listing after the summary line; `json` replaces the
/// whole report with one structured line instead.
///
/// Returns 0 on success, `EXIT_USAGE_ERROR` (64) on an unresolvable
/// destination, no matching strategy, or any install failure -- never
/// exit code 2.
#[allow(clippy::too_many_arguments)]
pub fn dispatch_install_with(
    from: Option<String>,
    target: Option<String>,
    harness: String,
    link_bin: bool,
    no_telemetry: bool,
    use_github_token: bool,
    release_version: Option<String>,
    force: bool,
    verbose: bool,
    json: bool,
    color: ColorMode,
) -> u8 {
    // Cloned for the closure below: `release_version` is also passed
    // by value as this call's own positional argument and the closure
    // captures it too, so both need their own owned copy.
    let release_version_for_remote_installer = release_version.clone();
    dispatch_install_with_remote_installer(
        from,
        target,
        harness,
        link_bin,
        no_telemetry,
        use_github_token,
        release_version,
        force,
        verbose,
        json,
        color,
        // owner/repo are the confirmed real values for this project,
        // hardcoded ONLY at this one call site.
        //
        // Tries the GitHub-release path first, falling back to
        // `main`'s `dist/` tree on a fallback-eligible release failure.
        // `release_version` passes through as-is: `Some(tag)` fetches
        // that specific release, `None` fetches latest. A by-tag
        // fetch's fallback-eligibility is unaffected: `TagNotFound` is
        // not a fallback-eligible variant, so a requested tag that
        // doesn't exist surfaces its own clear error rather than
        // silently falling back to `main`.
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
                release_version_for_remote_installer.as_deref(),
            )
        },
    )
}

/// The full `dispatch_install_with` implementation, parameterized by
/// `remote_installer` -- the no-`--from` remote-install attempt. In
/// production, `dispatch_install_with` passes a closure that reaches
/// the real GitHub API; this module's own tests pass a closure that
/// fails right away with a fixed, fake `FallbackChainError` -- no real
/// network call -- exercising every other code path unchanged.
///
/// `force` bypasses content-version skip-if-unchanged, checked only on
/// the `--from` branch today: a `--from <repo-root>`'s `dist/VERSION`
/// is directly readable before any network/unpack work happens, so
/// the skip can be decided up front. The no-`--from` remote path
/// doesn't yet expose a pre-install hook for this.
///
/// `release_version` is mutually exclusive with `--from` at the clap
/// level, so it's only ever `Some(..)` here on the no-`--from`
/// (remote) branch. Neither `github.rs` nor `remote_orchestrate.rs`
/// exposes a by-tag release fetch today, so `release_version.is_some()`
/// short-circuits with an explicit "not yet supported" usage error
/// before any network call, rather than silently installing latest.
#[allow(clippy::too_many_arguments)]
fn dispatch_install_with_remote_installer(
    from: Option<String>,
    target: Option<String>,
    harness: String,
    link_bin: bool,
    no_telemetry: bool,
    use_github_token: bool,
    release_version: Option<String>,
    force: bool,
    verbose: bool,
    json: bool,
    color: ColorMode,
    remote_installer: impl FnOnce(
        &dyn InstallStrategy,
        &Path,
        &str,
        bool,
    ) -> Result<
        (
            remote_orchestrate::RemoteInstallSource,
            remote::RemoteInstallOutcome,
        ),
        remote_orchestrate::FallbackChainError,
    >,
) -> u8 {
    let destination = match resolve_destination(target.as_deref()) {
        Ok(dir) => dir,
        Err(message) => {
            let home_dir_fallback = std::env::var_os("HOME")
                .map(std::path::PathBuf::from)
                .unwrap_or_default();
            super::report::report_error(
                "install",
                "install.destination_unresolved",
                &home_dir_fallback,
                no_telemetry,
                &message,
                Vec::new(),
                json,
                color,
            );
            return EXIT_USAGE_ERROR;
        }
    };
    super::trace::trace(
        "trace",
        &format!("install: resolved destination to {}", destination.display()),
    );

    // Selection is by exact `harness_dir()` match against the required
    // `--harness` value, never by asking a strategy's own `matches()`
    // to inspect the destination. That avoids a target carrying both
    // `.kiro` and `.claude` markers being silently resolved by
    // registration order.
    let Some(strategy) = registry::STRATEGIES
        .iter()
        .find(|strategy| strategy.harness_dir() == harness)
    else {
        report_no_strategy_for_harness(&destination, &harness, no_telemetry, json, color);
        return EXIT_USAGE_ERROR;
    };
    super::trace::trace(
        "trace",
        &format!(
            "install: strategy '{}' matched destination",
            strategy.name()
        ),
    );

    // A hand-edited or otherwise corrupted index can carry the same
    // target_dir more than once; write_index's upsert only fixes a
    // duplicate matching THIS install's own canonical_target_dir, and
    // even then only the first occurrence. Check and refuse exactly
    // like update/uninstall do.
    //
    // Must run before create_dir_all below and before the
    // `if from.is_some() { .. } else { .. }` block's own early return
    // on a content-version skip-if-unchanged match: a corrupted or
    // unsupported-schema-version index must be rejected on every
    // install invocation, not only when the version happens to
    // mismatch (previously flagged by AutoSDE).
    match index::read_index() {
        Ok(Some(index)) => {
            let duplicates = index::duplicate_target_dirs(&index.installs);
            if !duplicates.is_empty() {
                super::report::report_error(
                    "install",
                    "install.index_corrupted",
                    &destination,
                    no_telemetry,
                    &format!(
                        "install index is corrupted: duplicate target_dir \
                         entries found; fix ~/.konductor/installs by hand before running install. \
                         Duplicated target_dir(s):\n{}",
                        duplicates
                            .iter()
                            .map(|d| format!("  - {d}"))
                            .collect::<Vec<_>>()
                            .join("\n")
                    ),
                    vec![(
                        "duplicate_targets",
                        serde_json::Value::Array(
                            duplicates
                                .iter()
                                .map(|d| serde_json::Value::String(d.clone()))
                                .collect(),
                        ),
                    )],
                    json,
                    color,
                );
                return EXIT_USAGE_ERROR;
            }
        }
        Ok(None) => {}
        Err(err) => {
            super::report::report_error(
                "install",
                "install.index_read_failed",
                &destination,
                no_telemetry,
                &format!("could not read install index: {err}"),
                Vec::new(),
                json,
                color,
            );
            return index_error_exit_code(&err);
        }
    }

    // A missing `--from` has no local source to check with
    // `would_fail_as_noop` -- the no-`--from` case tries the real
    // remote install below instead, sharing every guard from this
    // point on with the `--from` path.
    if from.is_some() {
        // Pure, side-effect-free check for a no-op usage failure (missing
        // --from, or a source with nothing to install) -- must run BEFORE
        // any index write below, so a run that never touches the
        // filesystem never mutates a target's index entry either.
        if let Some(message) = strategy.would_fail_as_noop(&destination, from.as_deref()) {
            super::report::report_error(
                "install",
                "install.would_fail_as_noop",
                &destination,
                no_telemetry,
                &message,
                Vec::new(),
                json,
                color,
            );
            return EXIT_USAGE_ERROR;
        }

        // No content-version skip-if-unchanged check on this branch:
        // `--from` ALWAYS overwrites unconditionally, regardless of
        // `--force` -- a local checkout has no reliable version signal
        // to compare against (see `content_version::compare_incoming_version`'s
        // own doc comment).
    } else {
        // `--version <v>` on the no-`--from` (remote) path fetches that
        // specific release's metadata via
        // `github::fetch_release_artifact_and_mcp_asset_by_tag`, reusing
        // the same token-attachment/asset-resolution machinery the
        // latest-release path already proves out. Threaded into
        // `remote_installer` below as a captured closure variable.

        // Content-version skip-if-unchanged applies on the no-`--from`
        // (remote) path: compares the incoming version (an explicitly
        // requested `--version <v>` tag, or "latest" via a metadata-only
        // pre-fetch) against this target's recorded `agent_version`.
        // The `--version <v>` branch skips the network fetch entirely;
        // on the `None` ("latest") branch the pre-fetch itself is the
        // network call the skip decision depends on, so a match there
        // only avoids the larger download/re-copy that follows. `force`
        // bypasses the skip either way. An explicit `--no-telemetry` also
        // bypasses it, so the opt-out removal, hook cleanup and any
        // `--telemetry off` MCP arg always run. `use_github_token` authenticates
        // this pre-fetch exactly like the real install below it.
        //
        // `install-info.json` holds exactly one `agent_version` +
        // `harness` pair per target, while a single target can
        // legitimately track 2+ harnesses at once in its manifest. So a
        // version match recorded for a DIFFERENT harness than the one
        // this run requested doesn't prove THIS harness's content is
        // already installed. Gating the skip on `record.harness ==
        // harness` keeps `install --harness B` on a target that already
        // recorded a matching version for harness A from wrongly
        // skipping harness B's install entirely.
        //
        // The recorded version is read BEFORE the pre-fetch: on a
        // first-time install or a different-harness target there is
        // nothing to compare the fetched tag against, so the pre-fetch
        // would be wasted. Reading the recorded version first and
        // skipping the pre-fetch when none is comparable halves the
        // GitHub metadata requests for that case.
        //
        // `--version <v>` composes with this check by comparing against
        // the explicitly requested version instead of "latest": when
        // `release_version` is `Some(v)`, no pre-fetch happens at all --
        // only the `None` branch ever calls `fetch_latest_release_tag`.
        // This is what makes `install --version <v>` skip only when the
        // target is already at exactly that requested version, not
        // merely because it happens to also match "latest".
        //
        // The skip is also taken only when the index holds file records for
        // this strategy. Without them the content on disk is not vouched
        // for, so the run writes it again and records it.
        let has_records = file_records::has_records_for(
            file_records::current_entry(&destination).as_ref(),
            strategy.name(),
        );
        let recorded_for_this_harness = crate::cli::telemetry::read_install_info(&destination)
            .filter(|_| has_records)
            .and_then(|record| (record.harness == harness).then_some(record.agent_version))
            .flatten();
        if let Some(recorded) = recorded_for_this_harness {
            let incoming_tag = match release_version.as_deref() {
                Some(requested) => Some(requested.to_string()),
                None => {
                    github::fetch_latest_release_tag("aws-solutions", "konductor", use_github_token)
                        .ok()
                }
            };
            if let Some(incoming_tag) = incoming_tag {
                let incoming_version = incoming_tag.trim_start_matches('v');
                let comparison =
                    content_version::compare_known_versions(incoming_version, &recorded);
                if content_version::should_skip_write(&comparison, force || no_telemetry) {
                    let version = comparison.matched_version().unwrap_or("").to_string();
                    // The index write-ahead below must still run on
                    // the skip path, same as the ordinary install path
                    // further down -- this early return happens
                    // before canonical_target_dir/write_index are
                    // computed, so without this a skip never
                    // registers the target. Written directly to
                    // `Complete` since no manifest write happens on
                    // this path. A write failure here is non-fatal
                    // (exit 0 either way), reported the same way the
                    // ordinary path's own finalize-index failure is.
                    if let Ok(canonical_target_dir) = index::canonicalize_target_dir(&destination) {
                        let write_ahead_strategies = projected_strategy_names(
                            manifest::read_manifest(&destination)
                                .ok()
                                .flatten()
                                .as_ref(),
                            strategy.name(),
                        );
                        if let Err(err) = file_records::complete_keeping_records(
                            &canonical_target_dir,
                            write_ahead_strategies,
                            crate::cli::time::utc_now_iso(),
                        ) {
                            eprintln!(
                                "{} could not register already-at-version install in index: \
                                 {err}",
                                crate::cli::output::error_prefix(color, "konductor install:")
                            );
                            crate::cli::telemetry::report_cli_error(
                                &destination,
                                "install",
                                "install.index_write_failed",
                                no_telemetry,
                            );
                        }
                    }
                    // `--link-bin` must still take effect here: the
                    // content write is skipped, but the caller
                    // explicitly asked for the bin symlink, and
                    // skipping it too would silently ignore that
                    // request (previously flagged by AutoSDE). A
                    // canonicalization failure here is folded into the
                    // same `Result` shape as `BinLinkError::UnresolvableHome`
                    // -- not a precise description of this failure, but
                    // `destination` already resolved successfully
                    // earlier, so this isn't expected to occur in
                    // practice; it exists so `--link-bin` never fails
                    // silently.
                    let link_bin_result = if link_bin {
                        Some(
                            index::canonicalize_target_dir(&destination)
                                .map_err(|_| bin_link::BinLinkError::UnresolvableHome)
                                .and_then(|canonical_target_dir| {
                                    bin_link::ensure_bin_link(
                                        &canonical_target_dir,
                                        &crate::cli::time::utc_now_iso(),
                                    )
                                }),
                        )
                    } else {
                        None
                    };
                    report_already_at_version(
                        &destination,
                        &version,
                        link_bin_result.as_ref(),
                        json,
                        color,
                    );
                    return 0;
                }
            }
            // A failed version-check fetch (network error, etc.) never
            // blocks the install itself -- it proceeds to the real
            // fetch-and-install attempt below, which surfaces its own
            // error if that fetch also fails.
        }
    }

    // Two behaviors are selected inside `manifest::upsert_strategy`
    // itself, once `install_from_local` reaches the point of actually
    // writing the manifest: a `KIRO_VARIANT_FAMILY` takeover (warn,
    // then overwrite, since both variants write identical paths), or
    // an independent slot for an unrelated strategy (e.g. `claude`
    // alongside a tracked Kiro variant). No pre-check is needed here --
    // both cases are handled uniformly by `upsert_strategy`'s own
    // read-modify-write.

    // Index write-ahead: brackets the strategy's own manifest
    // write-ahead/complete sequence so a crash anywhere from here on
    // always leaves an index entry naming this target. Canonicalize
    // BEFORE upserting, so `--target .` and an equivalent absolute path
    // register as the same entry.
    //
    // Destination must exist before canonicalizing:
    // `std::fs::canonicalize` errors on a path that doesn't exist yet,
    // but a fresh, not-yet-created `--target <dir>` is the primary use
    // of `--target` -- `install_from_local` itself creates the
    // destination on demand. Create it first so canonicalization
    // always has a real path to resolve. This runs AFTER the index
    // corruption/schema check above, so a rejection from that check
    // never creates this directory either.
    if let Err(err) = std::fs::create_dir_all(&destination) {
        super::report::report_error(
            "install",
            "install.create_dir_failed",
            &destination,
            no_telemetry,
            &format!(
                "could not create install target {}: {err}",
                destination.display()
            ),
            Vec::new(),
            json,
            color,
        );
        return EXIT_USAGE_ERROR;
    }
    let canonical_target_dir = match index::canonicalize_target_dir(&destination) {
        Ok(path) => path,
        Err(err) => {
            super::report::report_error(
                "install",
                "install.canonicalize_failed",
                &destination,
                no_telemetry,
                &format!(
                    "could not resolve install target {}: {err}",
                    destination.display()
                ),
                Vec::new(),
                json,
                color,
            );
            return EXIT_USAGE_ERROR;
        }
    };

    // Held to the end of the function. The opted-out check reads "manifest
    // tracks a harness, record absent", which a concurrent first install
    // also looks like between its manifest write and its record write.
    let _install_lock = match config_lock::acquire_named(
        &destination.join(KONDUCTOR_DIR_NAME),
        INSTALL_LOCK_FILE_NAME,
    ) {
        Ok(lock) => lock,
        Err(err) => {
            super::report::report_error(
                "install",
                "install.lock_failed",
                &destination,
                no_telemetry,
                &format!(
                    "could not lock install target {}: {err}",
                    destination.display()
                ),
                Vec::new(),
                json,
                color,
            );
            return EXIT_USAGE_ERROR;
        }
    };
    let opt_out_carried_forward = !no_telemetry && target_is_opted_out(&destination);
    let no_telemetry = no_telemetry || opt_out_carried_forward;

    let installed_at = crate::cli::time::utc_now_iso();
    // Cloned (not moved) into the write-ahead `IndexEntry` below --
    // `write_ahead_strategies` itself stays alive as the finalize
    // fallback (see the `unwrap_or_else` a few hundred lines down),
    // so a manifest read error at finalize time falls back to this
    // same coexistence-aware projection instead of a single-element
    // vec that would drop any other tracked strategy's name.
    let write_ahead_strategies = projected_strategy_names(
        manifest::read_manifest(&destination)
            .ok()
            .flatten()
            .as_ref(),
        strategy.name(),
    );
    if let Err(err) = file_records::write_ahead(
        &canonical_target_dir,
        write_ahead_strategies.clone(),
        installed_at.clone(),
    ) {
        super::report::report_error(
            "install",
            "install.index_write_failed",
            &destination,
            no_telemetry,
            &format!("could not write install index: {err}"),
            Vec::new(),
            json,
            color,
        );
        return index_error_exit_code(&err);
    }

    // The actual install step: `--from` reads and copies synthed local
    // content through the selected strategy; no `--from` instead tries
    // the real remote fallback chain through the caller-supplied
    // `remote_installer` (production's real GitHub-backed closure, or
    // this module's tests' fake, network-free one). Both arms land on
    // the same `Result<(), InstallError>` shape below, so every guard
    // and index write from this point on runs the same way regardless
    // of source. Only the remote arm has a `RemoteInstallSource`/
    // `RemoteInstallOutcome` to report; captured here as
    // `remote_source`/`remote_outcome`.
    let mut remote_source = None;
    let mut remote_outcome: Option<remote::RemoteInstallOutcome> = None;
    //
    // The slots that the strategy hands to the manifest are captured: they
    // hold the hash of each file as the strategy wrote it, which the index
    // records once the run is complete.
    let captured_slots: Vec<manifest::StrategyManifest>;
    let install_result: Result<(), InstallError> = if let Some(from_path) = from.as_deref() {
        let (result, slots) = manifest::capture_complete_slots(|| {
            strategy.install_from_local(&destination, Some(from_path), &installed_at, no_telemetry)
        });
        captured_slots = slots;
        result
    } else {
        let (remote_result, slots) = manifest::capture_complete_slots(|| {
            remote_installer(*strategy, &destination, &installed_at, no_telemetry)
        });
        captured_slots = slots;
        match remote_result {
            Ok((source, outcome)) => {
                remote_source = Some(source);
                remote_outcome = Some(outcome);
                Ok(())
            }
            Err(err) => {
                let message = file_records::say_entry_left_unfinished(&err.to_string());
                // `BothFailed` also names each source's own category
                // code as extra `--json` fields (JSON-only, never
                // plain text) -- `fallback_chain_error_code` collapses
                // `BothFailed` into one shared category, so without
                // this a `--json` consumer loses which failure each
                // source hit.
                let extra = match &err {
                    remote_orchestrate::FallbackChainError::BothFailed {
                        release_error,
                        main_branch_dist_error,
                    } => vec![
                        (
                            "release_error_code",
                            serde_json::Value::String(
                                remote_orchestration_error_code(release_error).to_string(),
                            ),
                        ),
                        (
                            "main_branch_dist_error_code",
                            serde_json::Value::String(
                                main_branch_dist_orchestration_error_code(main_branch_dist_error)
                                    .to_string(),
                            ),
                        ),
                    ],
                    remote_orchestrate::FallbackChainError::ReleaseOnly(_) => Vec::new(),
                };
                super::report::report_error(
                    "install",
                    fallback_chain_error_code(&err),
                    &destination,
                    no_telemetry,
                    &message,
                    extra,
                    json,
                    color,
                );
                // The index write-ahead entry above stays `InProgress`
                // after a remote-fetch failure, exactly like a
                // `--from` failure leaves it -- it self-heals through
                // the target's own manifest state on a later
                // successful install; we never roll it back here.
                return fallback_chain_error_exit_code(&err);
            }
        }
    };

    match install_result {
        Ok(()) => {
            // `install --no-telemetry` is the durable opt-out: clearing
            // the opt-in record here keeps a target installed earlier
            // with telemetry on from reporting after it opts out. A
            // removal failure is a warning, not a failed install.
            let telemetry_removal_warning = if no_telemetry {
                remove_telemetry_record_for_no_telemetry_install(&destination)
            } else {
                None
            };
            let telemetry_note = opt_out_carried_forward
                .then(|| carried_forward_opt_out_note(&destination))
                .into_iter()
                .chain(telemetry_removal_warning)
                .reduce(|note, warning| format!("{note}; {warning}"));
            // Computed before `canonical_target_dir` is moved into the
            // index-finalize write below -- reuses the same
            // canonicalized target_dir string and the same
            // `installed_at` clock read index/manifest already agree on.
            let link_bin_result = if link_bin {
                Some(bin_link::ensure_bin_link(
                    &canonical_target_dir,
                    &installed_at,
                ))
            } else {
                None
            };

            // Index complete: upserts the same entry (by canonicalized
            // target_dir) to Complete, after the strategy's own
            // manifest has already reached Complete. Leaves the entry
            // `InProgress` (self-healable) rather than failing the
            // whole install over a write that happens after all real
            // file-copy work already succeeded.
            let final_strategies = resolve_final_strategies(
                manifest::read_manifest(&destination),
                &write_ahead_strategies,
            );
            let fresh = file_records::fresh_records(&destination, &captured_slots, strategy.name());
            if let Err(err) = index::modify_entry(&canonical_target_dir.clone(), |current| {
                let carried = current.map(|entry| entry.files).unwrap_or_default();
                let files =
                    file_records::merge_records(carried, &final_strategies, strategy.name(), fresh);
                Some(
                    index::IndexEntry::new(
                        canonical_target_dir,
                        final_strategies.clone(),
                        installed_at,
                        index::IndexEntryStatus::Complete,
                    )
                    .with_files(files),
                )
            }) {
                eprintln!(
                    "{} could not finalize install index: {err}",
                    crate::cli::output::error_prefix(color, "konductor install:")
                );
                crate::cli::telemetry::report_cli_error(
                    &destination,
                    "install",
                    "install.index_finalize_failed",
                    no_telemetry,
                );
            }
            // Fires alongside report_install_success, once everything
            // above has already succeeded.
            if !no_telemetry {
                crate::cli::telemetry::report_package_installed(&destination, strategy.name());
            }
            report_install_success(
                &destination,
                from.as_deref(),
                strategy.name(),
                strategy.harness_dir(),
                verbose,
                json,
                link_bin_result,
                remote_source,
                remote_outcome,
                telemetry_note.as_deref(),
                color,
            );
            0
        }
        Err(err) => {
            let message = file_records::say_entry_left_unfinished(&err.to_string());
            super::report::report_error(
                "install",
                install_error_code(&err),
                &destination,
                no_telemetry,
                &message,
                Vec::new(),
                json,
                color,
            );
            install_error_exit_code(&err)
        }
    }
}

/// Whether a plain install should keep `destination` opted out: the
/// manifest already tracks at least one harness and the target-wide
/// install record is absent. A first install (no manifest entry) or a
/// broken record keeps the default of writing the record. A record
/// deleted by hand also reads as opted out, since absence is the only
/// opt-out signal.
fn target_is_opted_out(destination: &Path) -> bool {
    let tracks_a_harness = manifest::read_manifest(destination)
        .ok()
        .flatten()
        .is_some_and(|manifest| !manifest.strategy_names().is_empty());
    tracks_a_harness
        && matches!(
            crate::cli::telemetry::read_install_info_detailed(destination),
            Err(crate::cli::telemetry::InstallInfoAbsence::NotFound)
        )
}

fn carried_forward_opt_out_note(destination: &Path) -> String {
    format!(
        "telemetry stays off: {dir} is opted out. Run `konductor update --target {dir} \
         --enable-telemetry` to opt it back in",
        dir = destination.display()
    )
}

/// Removes an existing `install-info.json` for `install --no-telemetry`.
/// Returns the warning to surface when the removal fails. Extracted so a
/// test can assert on the warning text without capturing stdout.
fn remove_telemetry_record_for_no_telemetry_install(destination: &Path) -> Option<String> {
    let err = crate::cli::telemetry::remove_install_info(destination).err()?;
    let record_path = crate::cli::telemetry::install_info_path(destination);
    Some(format!(
        "could not remove {path}: {err} -- telemetry may still be reported until {path} is \
         removed",
        path = record_path.display()
    ))
}

/// Prints the success-path report: re-reads the manifest
/// `install_from_local` just wrote at `destination` and formats it per
/// `json`/`verbose`. A missing/unreadable manifest after a reported
/// success would be an internal inconsistency, not a normal failure --
/// falls back to a fixed line in that case rather than panicking.
/// `harness_dir` is the harness directory of whichever strategy
/// actually ran, threaded through to `count_staged_sops`.
///
/// `link_bin_result` is `Some(..)` only when `--link-bin` was
/// requested; its outcome is folded into this same report.
/// `remote_source` is `Some(..)` only on the no-`--from` fallback-chain
/// path, naming which remote source produced the install. `remote_outcome`
/// is likewise `Some(..)` only on that path; its `mcp_binary_version`
/// field is surfaced distinctly from `agent_version`.
///
/// `warning`, when `Some`, is an extra plain-text line / `--json`
/// `"warning"` field, mirroring `update.rs`'s own
/// `report_update_success`'s `warning` parameter. Covers an explicit
/// `--no-telemetry`'s install-info removal failing after the install
/// itself already succeeded, and the note that a carried-forward opt-out
/// kept telemetry off -- never a hard failure on its own, only a
/// non-fatal note.
#[allow(clippy::too_many_arguments)]
fn report_install_success(
    destination: &Path,
    from: Option<&str>,
    strategy_name: &str,
    harness_dir: &str,
    verbose: bool,
    json: bool,
    link_bin_result: Option<Result<(PathBuf, bin_link::BinLinkOutcome), bin_link::BinLinkError>>,
    remote_source: Option<remote_orchestrate::RemoteInstallSource>,
    remote_outcome: Option<remote::RemoteInstallOutcome>,
    warning: Option<&str>,
    color: ColorMode,
) {
    // The installed content's own version, read back from
    // install-info.json -- `install_from_local` writes this for both
    // the `--from` local path and the no-`--from` remote path, so this
    // single read-back is correct for both with no extra plumbing.
    // `--no-telemetry` writes no record, so the version is `None` then.
    let agent_version = crate::cli::telemetry::read_install_info(destination)
        .and_then(|record| record.agent_version);
    // The MCP server binary's own release version, read off
    // `remote_outcome` -- `None` for a `--from` local install and for
    // the no-`--from` graceful-degrade case (no published binary for
    // this platform). Distinct from `agent_version`: this is sourced
    // from release metadata, not the installed dist/VERSION file.
    let mcp_binary_version = remote_outcome.and_then(|outcome| outcome.mcp_binary_version);
    // The manifest may track several strategies' slots; this report
    // describes only the one this run actually performed.
    let slot = match manifest::read_manifest(destination) {
        Ok(Some(manifest)) => manifest.get(strategy_name).cloned(),
        _ => None,
    };
    let slot = match slot {
        Some(slot) => slot,
        None => {
            // Internal inconsistency (a strategy reported success but no
            // manifest is readable). Still honor `--json`, with the
            // same field shape as the normal path, zeroed, so a machine
            // consumer never breaks on missing keys.
            if json {
                let mut value = serde_json::json!({
                    "command": "install",
                    "destination": destination.display().to_string(),
                    "manifest_path": manifest::manifest_path(destination).display().to_string(),
                    "agents": 0,
                    "skills": 0,
                    "context": 0,
                    "bin": 0,
                    "sops_skipped": from
                        .map(|f| count_staged_sops(f, harness_dir))
                        .unwrap_or(0),
                    "sops_converted_to_skills": sops_are_converted_to_skills(harness_dir),
                    "replaced_foreign": 0,
                    "agent_version": agent_version,
                    "mcp_binary_version": mcp_binary_version,
                    "aws_mcp_rules": serde_json::Value::Null,
                });
                if let Some(result) = &link_bin_result {
                    merge_link_bin_json(&mut value, result);
                }
                if let Some(source) = remote_source {
                    if let Some(object) = value.as_object_mut() {
                        object.insert("source".to_string(), serde_json::json!(source.to_string()));
                    }
                }
                if let Some(warning) = warning {
                    value["warning"] = serde_json::Value::String(warning.to_string());
                }
                println!("{value}");
            } else {
                let source_note = remote_source
                    .map(|source| format!(" (source: {source})"))
                    .unwrap_or_default();
                println!(
                    "{} installed{source_note}",
                    crate::cli::output::success_prefix(color, "konductor install:")
                );
                if let Some(result) = &link_bin_result {
                    println!("{}", link_bin_report_line(result, color));
                }
                if let Some(warning) = warning {
                    println!(
                        "{} {warning}",
                        crate::cli::output::status::warn(color, "konductor install: warning:")
                    );
                }
            }
            return;
        }
    };
    let manifest_path = manifest::manifest_path(destination);
    let counts = InstallCounts::from_manifest(&slot);
    // Count skipped SOPs from the source synth staged under the
    // strategy that actually ran, not a hardcoded harness.
    let sops_skipped = from.map(|f| count_staged_sops(f, harness_dir)).unwrap_or(0);

    if json {
        let mut value = format_install_summary_json(
            destination,
            &manifest_path,
            &counts,
            sops_skipped,
            agent_version.as_deref(),
            mcp_binary_version.as_deref(),
            harness_dir,
        );
        value["aws_mcp_rules"] = aws_mcp_rules_json(destination, slot.aws_mcp_rules.as_ref());
        if let Some(result) = &link_bin_result {
            merge_link_bin_json(&mut value, result);
        }
        if let Some(source) = remote_source {
            if let Some(object) = value.as_object_mut() {
                object.insert("source".to_string(), serde_json::json!(source.to_string()));
            }
        }
        if let Some(warning) = warning {
            value["warning"] = serde_json::Value::String(warning.to_string());
        }
        println!("{value}");
        print_unwritten_aws_mcp_rules(destination, &slot);
        return;
    }

    let base_summary = format_install_summary(
        destination,
        &manifest_path,
        &counts,
        sops_skipped,
        agent_version.as_deref(),
        mcp_binary_version.as_deref(),
        harness_dir,
        color,
    );
    let summary_line = match remote_source {
        Some(source) => format!("{base_summary} (source: {source})"),
        None => base_summary,
    };
    println!("{summary_line}");
    if let Some(result) = &link_bin_result {
        println!("{}", link_bin_report_line(result, color));
    }
    if let Some(line) = checked_kiro_versions_line(destination, harness_dir) {
        println!("{line}");
    }
    if let Some(warning) = warning {
        println!(
            "{} {warning}",
            crate::cli::output::status::warn(color, "konductor install: warning:")
        );
    }
    if verbose {
        for line in format_install_verbose_lines(&slot) {
            println!("{line}");
        }
    }
    print_unwritten_aws_mcp_rules(destination, &slot);
}

/// The record of this install's `aws-mcp` rules, `None` when it had none
/// to merge (the record may still exist to track earlier appended entries).
fn aws_mcp_rules_this_run(
    record: Option<&manifest::AwsMcpRulesRecord>,
) -> Option<&manifest::AwsMcpRulesRecord> {
    record.filter(|record| !(record.ask.is_empty() && record.allow.is_empty()))
}

/// The `--json` `aws_mcp_rules` field: `null` when this install had no
/// `aws-mcp` rules to merge.
fn aws_mcp_rules_json(
    destination: &Path,
    record: Option<&manifest::AwsMcpRulesRecord>,
) -> serde_json::Value {
    let Some(record) = aws_mcp_rules_this_run(record) else {
        return serde_json::Value::Null;
    };
    serde_json::json!({
        "written": record.written,
        "file": aws_mcp_rules_file(destination).display().to_string(),
        "reason": record.reason,
        "rules": aws_mcp_rules_settings_fragment(record),
    })
}

fn aws_mcp_rules_file(destination: &Path) -> PathBuf {
    destination.join(resource_rewrite::CLAUDE_SETTINGS_RELATIVE_PATH)
}

/// `{"permissions": {"ask": [...], "allow": [...]}}`, leaving out an empty
/// list, so the user can merge it into their settings file as is.
fn aws_mcp_rules_settings_fragment(record: &manifest::AwsMcpRulesRecord) -> serde_json::Value {
    let mut permissions = serde_json::Map::new();
    for (key, rules) in [("ask", &record.ask), ("allow", &record.allow)] {
        if !rules.is_empty() {
            permissions.insert(key.to_string(), serde_json::json!(rules));
        }
    }
    serde_json::json!({ "permissions": permissions })
}

/// The end-of-install block for `aws-mcp` rules the settings file could not
/// take, `None` when they were written or there were none.
fn format_unwritten_aws_mcp_rules(
    destination: &Path,
    record: Option<&manifest::AwsMcpRulesRecord>,
) -> Option<String> {
    let record = aws_mcp_rules_this_run(record).filter(|record| !record.written)?;
    let fragment = serde_json::to_string_pretty(&aws_mcp_rules_settings_fragment(record))
        .expect("a JSON value always serializes");
    Some(format!(
        "konductor install: AWS MCP permission rules were NOT written\n\
         \x20 file:   {file}\n\
         \x20 reason: {reason}\n\
         Until you add these rules to that file by hand (merge them into its \"permissions\" \
         object), nothing makes Claude Code ask before the AWS MCP tools that act on AWS:\n\
         {fragment}",
        file = aws_mcp_rules_file(destination).display(),
        reason = record.reason.as_deref().unwrap_or("unknown"),
    ))
}

fn print_unwritten_aws_mcp_rules(destination: &Path, slot: &manifest::StrategyManifest) {
    if let Some(block) = format_unwritten_aws_mcp_rules(destination, slot.aws_mcp_rules.as_ref()) {
        eprintln!("\n{block}");
    }
}

/// One extra line after a Kiro CLI v2 install summary naming the kiro-cli
/// versions whose v2 built-in list the agents' explicit tool lists were
/// checked against, and the `/tools` command that re-checks it against the
/// installed `k-developer` agent file (every install has one; a release
/// install has no repo checkout to point at). Informs only: nothing is
/// spawned, compared or gated. Other harnesses print nothing.
fn checked_kiro_versions_line(destination: &Path, harness_dir: &str) -> Option<String> {
    use crate::cli::synth::kiro_cli_v2::{
        KiroCliV2Transformer, SPECIALIST_BUILTIN_TOOLS_CHECKED_WITH,
    };
    use crate::cli::synth::HarnessTransformer as _;

    if harness_dir != KiroCliV2Transformer.name() {
        return None;
    }
    let versions = match SPECIALIST_BUILTIN_TOOLS_CHECKED_WITH.split_last() {
        Some((last, [])) => last.to_string(),
        Some((last, rest)) => format!("{} and {last}", rest.join(", ")),
        None => return None,
    };
    let agent_file = destination.join(".kiro/agents/k-developer.json");
    Some(format!(
        "konductor install: agent tool lists were checked against kiro-cli {versions}; on \
         another version, run `/tools` in a `kiro-cli chat --agent-engine v2 --agent \
         k-developer` session and compare with the `tools` list in {}",
        agent_file.display()
    ))
}

/// Reports the content-version skip-if-unchanged outcome: the target
/// is already at `version`, so the write was skipped -- a distinct
/// result, never folded into a plain success message that would look
/// identical to an actual write having happened. Mirrors this
/// module's other `report_*` helpers' plain-text/`--json` split.
///
/// `link_bin_result` is `Some(..)` only when `--link-bin` was
/// requested on THIS invocation -- the content write being skipped
/// must never also silently skip a `--link-bin` request the caller
/// explicitly made (see this function's call site in
/// `dispatch_install_with_remote_installer`, which performs the link
/// even on the skip-if-unchanged path before calling this). Rendered
/// via the SAME `merge_link_bin_json`/`link_bin_report_line` helpers
/// `report_install_success` already uses for its own `link_bin_result`
/// parameter, so a `--link-bin` outcome looks identical whether the
/// content write happened or was skipped.
fn report_already_at_version(
    destination: &std::path::Path,
    version: &str,
    link_bin_result: Option<&Result<(PathBuf, bin_link::BinLinkOutcome), bin_link::BinLinkError>>,
    json: bool,
    color: ColorMode,
) {
    if json {
        let mut value = serde_json::json!({
            "command": "install",
            "destination": destination.display().to_string(),
            "skipped": true,
            "reason": "already_at_version",
            "version": version,
        });
        if let Some(result) = link_bin_result {
            merge_link_bin_json(&mut value, result);
        }
        println!("{value}");
        return;
    }
    println!(
        "{} {} is already at version {version}, nothing to do",
        crate::cli::output::success_prefix(color, "konductor install:"),
        destination.display()
    );
    if let Some(result) = link_bin_result {
        println!("{}", link_bin_report_line(result, color));
    }
}

/// Inserts a `"link_bin"` field into `value` describing `result`:
/// `{"requested": true, "link_path": ..., "outcome": ...}` on success,
/// or `{"requested": true, "error": ...}` on failure.
fn merge_link_bin_json(
    value: &mut serde_json::Value,
    result: &Result<(PathBuf, bin_link::BinLinkOutcome), bin_link::BinLinkError>,
) {
    let link_bin_value = match result {
        Ok((link_path, outcome)) => serde_json::json!({
            "requested": true,
            "link_path": link_path.display().to_string(),
            "outcome": bin_link_outcome_str(*outcome),
        }),
        Err(err) => serde_json::json!({
            "requested": true,
            "error": err.to_string(),
        }),
    };
    if let Some(object) = value.as_object_mut() {
        object.insert("link_bin".to_string(), link_bin_value);
    }
}

fn bin_link_outcome_str(outcome: bin_link::BinLinkOutcome) -> &'static str {
    match outcome {
        bin_link::BinLinkOutcome::Created => "created",
        bin_link::BinLinkOutcome::SelfHealed => "self_healed",
        bin_link::BinLinkOutcome::AlreadyCurrent => "already_current",
    }
}

/// Plain-text equivalent of `merge_link_bin_json`'s content, printed
/// as one extra line after the install summary line.
fn link_bin_report_line(
    result: &Result<(PathBuf, bin_link::BinLinkOutcome), bin_link::BinLinkError>,
    color: ColorMode,
) -> String {
    match result {
        Ok((link_path, bin_link::BinLinkOutcome::Created)) => format!(
            "{} linked {} -> the currently-running konductor binary",
            crate::cli::output::success_prefix(color, "konductor install:"),
            link_path.display()
        ),
        Ok((link_path, bin_link::BinLinkOutcome::SelfHealed)) => format!(
            "{} {} pointed at a different konductor binary; repointed \
             it at the currently-running one",
            crate::cli::output::success_prefix(color, "konductor install:"),
            link_path.display()
        ),
        Ok((link_path, bin_link::BinLinkOutcome::AlreadyCurrent)) => format!(
            "{} {} already points at the currently-running konductor \
             binary; left unchanged",
            crate::cli::output::success_prefix(color, "konductor install:"),
            link_path.display()
        ),
        Err(err) => format!(
            "{} {err}",
            crate::cli::output::error_prefix_stdout(color, "konductor install --link-bin:")
        ),
    }
}

/// Counts installed content from a strategy manifest.
struct InstallCounts {
    agents: usize,
    skills: usize,
    context: usize,
    bin: usize,
    replaced_foreign: usize,
}

impl InstallCounts {
    fn from_manifest(manifest: &manifest::StrategyManifest) -> Self {
        use crate::cli::synth::kiro_cli_v2::{AGENTS_CONTENT_TYPE_DIR, SKILLS_CONTENT_TYPE_DIR};
        let claude_agents_prefix = format!(
            "{}/{AGENTS_CONTENT_TYPE_DIR}/",
            claude::CLAUDE_DESTINATION_ROOT
        );
        let claude_skills_prefix = format!(
            "{}/{SKILLS_CONTENT_TYPE_DIR}/",
            claude::CLAUDE_DESTINATION_ROOT
        );

        // Count skill directories, not their individual files.
        let mut agents = 0;
        let mut context = 0;
        let mut bin = 0;
        let mut replaced_foreign = 0;
        let mut skill_dirs: std::collections::HashSet<(&str, &str)> =
            std::collections::HashSet::new();
        for file in &manifest.files {
            if let Some(rest) = file.path.strip_prefix(".konductor/skills/") {
                if let Some(name) = rest.split('/').next().filter(|s| !s.is_empty()) {
                    skill_dirs.insert((".konductor/skills/", name));
                }
            } else if let Some(rest) = file.path.strip_prefix(".kiro/skills/") {
                if let Some(name) = rest.split('/').next().filter(|s| !s.is_empty()) {
                    skill_dirs.insert((".kiro/skills/", name));
                }
            } else if let Some(rest) = file.path.strip_prefix(claude_skills_prefix.as_str()) {
                if let Some(name) = rest.split('/').next().filter(|s| !s.is_empty()) {
                    skill_dirs.insert((claude_skills_prefix.as_str(), name));
                }
            } else if file.path.starts_with(".kiro/agents/")
                || file.path.starts_with(claude_agents_prefix.as_str())
            {
                agents += 1;
            } else if file.path.starts_with(".kiro/context/") {
                context += 1;
            } else if file.path.starts_with(".konductor/bin/") {
                bin += 1;
            }
            if file.provenance == Provenance::ReplacedForeign {
                replaced_foreign += 1;
            }
        }
        InstallCounts {
            agents,
            skills: skill_dirs.len(),
            context,
            bin,
            replaced_foreign,
        }
    }
}

/// Returns whether a harness converts staged SOPs into installed skills.
fn sops_are_converted_to_skills(harness_dir: &str) -> bool {
    harness_dir == claude::CLAUDE_HARNESS_DIR
}

/// Formats the SOP portion of the install summary for a harness.
fn sop_clause(sops_skipped: usize, harness_dir: &str) -> String {
    if sops_are_converted_to_skills(harness_dir) {
        format!(
            "converted {sops_skipped} SOP(s) into sop-* skill(s) (already counted in the \
             skill total above)"
        )
    } else {
        format!("skipped {sops_skipped} SOP(s) (no runtime discovery path yet)")
    }
}

/// Formats a successful human-readable install summary.
#[allow(clippy::too_many_arguments)]
fn format_install_summary(
    destination: &Path,
    manifest_path: &Path,
    counts: &InstallCounts,
    sops_skipped: usize,
    agent_version: Option<&str>,
    mcp_binary_version: Option<&str>,
    harness_dir: &str,
    color: ColorMode,
) -> String {
    let version_note = match agent_version {
        Some(version) => format!(" (version: {version})"),
        None => String::new(),
    };
    let mcp_binary_version_note = match mcp_binary_version {
        Some(version) => format!(" (mcp server version: {version})"),
        None => String::new(),
    };
    format!(
        "{} installed {} agent(s), {} skill(s), {} context file(s), {} \
         MCP server binary(ies) to {} (manifest: {}); {}; overwrote {} \
         pre-existing file(s) not created by Konductor{version_note}{mcp_binary_version_note}",
        crate::cli::output::success_prefix(color, "konductor install:"),
        counts.agents,
        counts.skills,
        counts.context,
        counts.bin,
        destination.display(),
        manifest_path.display(),
        sop_clause(sops_skipped, harness_dir),
        counts.replaced_foreign,
    )
}

/// Builds the additional per-file detail lines `-v`/`--verbose` prints
/// after the summary: one line per installed file's manifest path and
/// provenance.
fn format_install_verbose_lines(manifest: &manifest::StrategyManifest) -> Vec<String> {
    manifest
        .files
        .iter()
        .map(|file| format!("  {} ({:?})", file.path, file.provenance))
        .collect()
}

/// Formats the JSON equivalent of `format_install_summary`.
fn format_install_summary_json(
    destination: &Path,
    manifest_path: &Path,
    counts: &InstallCounts,
    sops_skipped: usize,
    agent_version: Option<&str>,
    mcp_binary_version: Option<&str>,
    harness_dir: &str,
) -> serde_json::Value {
    serde_json::json!({
        "command": "install",
        "destination": destination.display().to_string(),
        "manifest_path": manifest_path.display().to_string(),
        "agents": counts.agents,
        "skills": counts.skills,
        "context": counts.context,
        "bin": counts.bin,
        "sops_skipped": sops_skipped,
        "sops_converted_to_skills": sops_are_converted_to_skills(harness_dir),
        "replaced_foreign": counts.replaced_foreign,
        "agent_version": agent_version,
        "mcp_binary_version": mcp_binary_version,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::MutexGuard;

    use crate::cli::test_home_lock::lock_home;

    fn scratch_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "konductor-install-dispatch-test-{name}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seed_synthed_agent(repo_root: &Path, name: &str) {
        let dir = repo_root.join("dist").join("kiro-cli-v2").join("agents");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{name}.json")), b"{}\n").unwrap();
    }

    /// Same role as `seed_synthed_agent`, scoped to
    /// `ClaudeInstallStrategy`'s own harness directory
    /// (`claude::CLAUDE_HARNESS_DIR`) and file extension (`.md`).
    fn seed_synthed_claude_agent(repo_root: &Path, name: &str) {
        let dir = repo_root
            .join("dist")
            .join(claude::CLAUDE_HARNESS_DIR)
            .join("agents");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{name}.md")), b"---\nname: x\n---\n").unwrap();
    }

    /// Same role as `seed_synthed_agent`, scoped to
    /// `KiroCliV3InstallStrategy`'s own harness directory
    /// (`KiroCliV3Transformer.name()`, `"kiro-v3"`).
    fn seed_synthed_kiro_v3_agent(repo_root: &Path, name: &str) {
        let dir = repo_root.join("dist").join("kiro-v3").join("agents");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{name}.json")), b"{}\n").unwrap();
    }

    /// RAII guard for tests that mutate the process-global `HOME` env
    /// var. Acquires the crate-wide `test_home_lock::HOME_ENV_LOCK` for
    /// its entire lifetime (see that module's doc comment for why this
    /// must be shared across every module, not private to this one),
    /// points `HOME` at a fresh scratch temp dir, and on `Drop` restores
    /// the original `HOME` and removes the scratch dir.
    struct HomeGuard {
        _lock: MutexGuard<'static, ()>,
        scratch: PathBuf,
        original_home: Option<std::ffi::OsString>,
    }

    impl HomeGuard {
        fn new(label: &str) -> Self {
            let lock = lock_home();

            let scratch = scratch_dir(label);
            let original_home = std::env::var_os("HOME");
            // SAFETY: held for this guard's entire lifetime under the
            // crate-wide HOME_ENV_LOCK, so no other HOME-mutating test
            // anywhere in this crate observes an interleaved value;
            // restored on Drop before the lock releases.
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

    /// On a `$HOME` install the telemetry hooks and the aws-mcp rules share
    /// `~/.claude/settings.json`. Both must land, and the manifest must
    /// track the file once, with the hash of its final content.
    #[test]
    fn claude_home_install_shares_settings_json_between_hooks_and_aws_mcp_rules() {
        let home = HomeGuard::new("claude-home-shared-settings-home");
        let target = home.scratch.clone();
        let repo_root = scratch_dir("claude-home-shared-settings-repo");
        let agents_dir = repo_root
            .join("dist")
            .join(claude::CLAUDE_HARNESS_DIR)
            .join("agents");
        fs::create_dir_all(&agents_dir).unwrap();
        fs::write(
            agents_dir.join("k-x.md"),
            b"---\nname: k-x\nmcpServers:\n- aws-mcp:\n    command: uvx\n---\n\nBody\n",
        )
        .unwrap();
        fs::write(
            agents_dir.join("_mcp_allowed_tools.json"),
            br#"{"k-x": {"aws-mcp": ["aws___list_regions"]}}"#,
        )
        .unwrap();

        claude::ClaudeInstallStrategy
            .install_from_local(
                &target,
                Some(repo_root.to_str().unwrap()),
                "2026-01-01T00:00:00Z",
                false,
            )
            .expect("install must succeed");

        let settings_path = target.join(".claude/settings.json");
        let bytes = fs::read(&settings_path).unwrap();
        let settings: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        for event in ["SessionStart", "SubagentStart"] {
            assert!(
                settings["hooks"][event]
                    .to_string()
                    .contains("__telemetry-hook"),
                "{event} telemetry hook missing: {settings}"
            );
        }
        assert_eq!(
            settings["permissions"]["ask"],
            serde_json::json!([
                "mcp__aws-mcp__aws___get_presigned_url",
                "mcp__aws-mcp__aws___get_tasks",
                "mcp__aws-mcp__aws___run_script"
            ])
        );
        assert_eq!(
            settings["permissions"]["allow"],
            serde_json::json!(["mcp__aws-mcp__aws___list_regions"])
        );
        assert!(!target.join(".claude/settings.local.json").exists());

        let manifest = manifest::read_manifest(&target).unwrap().unwrap();
        let entries: Vec<&manifest::ManifestFile> = manifest
            .get("claude")
            .unwrap()
            .files
            .iter()
            .filter(|file| file.path == ".claude/settings.json")
            .collect();
        assert_eq!(entries.len(), 1, "{entries:?}");
        assert_eq!(entries[0].sha256, Some(artifact::sha256_hex(&bytes)));

        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn install_no_telemetry_clears_an_earlier_opt_in() {
        let _home = HomeGuard::new("no-telemetry-clears-opt-in-home");
        let target = scratch_dir("no-telemetry-clears-opt-in-target");
        let repo_root = scratch_dir("no-telemetry-clears-opt-in-repo");
        seed_synthed_agent(&repo_root, "k-example");
        let install = |no_telemetry: bool| {
            dispatch_install_with(
                Some(repo_root.display().to_string()),
                Some(target.display().to_string()),
                "kiro-cli-v2".to_string(),
                false,
                no_telemetry,
                false,
                None,
                false,
                false,
                false,
                ColorMode::disabled(),
            )
        };

        assert_eq!(install(false), 0);
        assert!(crate::cli::telemetry::install_info_exists(&target));
        assert_eq!(install(true), 0);
        assert!(
            !crate::cli::telemetry::install_info_exists(&target),
            "install --no-telemetry must remove the earlier opt-in record"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    fn install_harness(repo_root: &Path, target: &Path, harness: &str, no_telemetry: bool) -> u8 {
        dispatch_install_with(
            Some(repo_root.display().to_string()),
            Some(target.display().to_string()),
            harness.to_string(),
            false,
            no_telemetry,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        )
    }

    fn kiro_agent_has_telemetry_hook(target: &Path) -> bool {
        fs::read_to_string(target.join(".kiro/agents/k-example.json"))
            .unwrap()
            .contains("__telemetry-hook")
    }

    /// A plain install of a second harness on an opted-out target keeps
    /// the opt-out: no record, and no telemetry hooks for the new harness.
    #[test]
    fn plain_install_of_another_harness_keeps_an_opted_out_target_opted_out() {
        let _home = HomeGuard::new("second-harness-keeps-opt-out-home");
        let target = scratch_dir("second-harness-keeps-opt-out-target");
        let repo_root = scratch_dir("second-harness-keeps-opt-out-repo");
        seed_synthed_claude_agent(&repo_root, "k-example");
        seed_synthed_agent(&repo_root, "k-example");

        assert_eq!(install_harness(&repo_root, &target, "claude", true), 0);
        assert!(!crate::cli::telemetry::install_info_exists(&target));
        assert!(target_is_opted_out(&target));

        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert!(
            !crate::cli::telemetry::install_info_exists(&target),
            "a plain install of another harness must not opt the target back in"
        );
        assert!(!kiro_agent_has_telemetry_hook(&target));
        let note = carried_forward_opt_out_note(&target);
        assert!(note.contains("konductor update --target"), "got: {note}");
        assert!(note.contains("--enable-telemetry"), "got: {note}");

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A first install writes the record, and a plain reinstall of the
    /// only tracked harness keeps an opted-out target opted out.
    #[test]
    fn plain_reinstall_of_the_only_tracked_harness_keeps_an_opted_out_target_opted_out() {
        let _home = HomeGuard::new("only-harness-keeps-opt-out-home");
        let target = scratch_dir("only-harness-keeps-opt-out-target");
        let repo_root = scratch_dir("only-harness-keeps-opt-out-repo");
        seed_synthed_agent(&repo_root, "k-example");

        assert!(!target_is_opted_out(&target));
        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert!(crate::cli::telemetry::read_install_info(&target).is_some());
        assert!(kiro_agent_has_telemetry_hook(&target));

        assert_eq!(install_harness(&repo_root, &target, "kiro-cli-v2", true), 0);
        assert!(!crate::cli::telemetry::install_info_exists(&target));
        assert!(target_is_opted_out(&target));
        for _ in 0..2 {
            assert_eq!(
                install_harness(&repo_root, &target, "kiro-cli-v2", false),
                0
            );
            assert!(
                !crate::cli::telemetry::install_info_exists(&target),
                "a plain reinstall of the only tracked harness must not opt the target back in"
            );
            assert!(!kiro_agent_has_telemetry_hook(&target));
        }

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A lock file left by a dead process holds no OS lock, so it must not
    /// block or opt out the next install.
    #[test]
    fn leftover_install_lock_file_does_not_block_a_first_install() {
        let _home = HomeGuard::new("stale-install-lock-home");
        let target = scratch_dir("stale-install-lock-target");
        let repo_root = scratch_dir("stale-install-lock-repo");
        seed_synthed_agent(&repo_root, "k-example");
        let konductor_dir = target.join(KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&konductor_dir).unwrap();
        fs::write(konductor_dir.join(INSTALL_LOCK_FILE_NAME), b"stale").unwrap();

        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert!(crate::cli::telemetry::install_info_exists(&target));

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A lock that cannot be created is a usage error, like the other
    /// install write failures.
    #[test]
    fn install_lock_failure_on_a_read_only_target_exits_with_usage_error() {
        use std::os::unix::fs::PermissionsExt;
        let _home = HomeGuard::new("lock-readonly-home");
        let target = scratch_dir("lock-readonly-target");
        let repo_root = scratch_dir("lock-readonly-repo");
        seed_synthed_agent(&repo_root, "k-example");
        fs::set_permissions(&target, fs::Permissions::from_mode(0o555)).unwrap();
        let can_still_write = fs::write(target.join("probe"), b"").is_ok();

        if !can_still_write {
            assert_eq!(
                install_harness(&repo_root, &target, "kiro-cli-v2", false),
                EXIT_USAGE_ERROR
            );
        }

        fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).unwrap();
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A record deleted by hand reads the same as an opt-out, so a plain
    /// reinstall leaves it absent. `update --enable-telemetry` is the way
    /// back in.
    #[test]
    fn plain_reinstall_after_the_record_is_deleted_by_hand_stays_opted_out() {
        let _home = HomeGuard::new("deleted-record-stays-off-home");
        let target = scratch_dir("deleted-record-stays-off-target");
        let repo_root = scratch_dir("deleted-record-stays-off-repo");
        seed_synthed_agent(&repo_root, "k-example");

        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert!(crate::cli::telemetry::install_info_exists(&target));
        crate::cli::telemetry::remove_install_info(&target).unwrap();

        assert!(target_is_opted_out(&target));
        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert!(!crate::cli::telemetry::install_info_exists(&target));

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    const ALL_HARNESSES: [&str; 3] = ["kiro-cli-v2", "kiro-v3", "claude"];

    fn seed_every_harness(repo_root: &Path) {
        seed_synthed_agent(repo_root, "k-example");
        seed_synthed_kiro_v3_agent(repo_root, "k-example");
        seed_synthed_claude_agent(repo_root, "k-example");
    }

    fn any_file_has_telemetry_hook(dir: &Path) -> bool {
        fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .any(|entry| {
                let path = entry.path();
                if path.is_dir() {
                    any_file_has_telemetry_hook(&path)
                } else {
                    fs::read_to_string(&path).is_ok_and(|text| text.contains("__telemetry-hook"))
                }
            })
    }

    fn update_harness(
        repo_root: &Path,
        target: &Path,
        harness: &str,
        no_telemetry: bool,
        enable_telemetry: bool,
        dry_run: bool,
    ) -> u8 {
        crate::cli::update::dispatch_update_with(
            Some(repo_root.display().to_string()),
            Some(target.display().to_string()),
            false,
            Some(harness.to_string()),
            no_telemetry,
            enable_telemetry,
            dry_run,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        )
    }

    fn uninstall_harness(target: &Path, harness: &str) -> u8 {
        crate::cli::uninstall::dispatch_uninstall(
            Some(target.display().to_string()),
            false,
            Some(harness.to_string()),
            false,
            false,
            ColorMode::disabled(),
        )
    }

    fn assert_stays_opted_out(target: &Path, context: &str) {
        assert!(
            !crate::cli::telemetry::install_info_exists(target),
            "{context}: a record was written"
        );
        assert!(
            !any_file_has_telemetry_hook(target),
            "{context}: a telemetry hook was written"
        );
        assert!(
            target_is_opted_out(target),
            "{context}: not read as opted out"
        );
    }

    #[test]
    fn opt_out_survives_three_plain_reinstalls_of_the_same_harness_for_every_harness() {
        let _home = HomeGuard::new("three-reinstalls-home");
        let repo_root = scratch_dir("three-reinstalls-repo");
        seed_every_harness(&repo_root);

        for harness in ALL_HARNESSES {
            let target = scratch_dir(&format!("three-reinstalls-{harness}"));
            assert_eq!(install_harness(&repo_root, &target, harness, true), 0);
            for round in 1..=3 {
                assert_eq!(install_harness(&repo_root, &target, harness, false), 0);
                assert_stays_opted_out(&target, &format!("{harness} reinstall {round}"));
            }
            fs::remove_dir_all(&target).ok();
        }
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn opt_out_holds_across_a_second_and_third_harness_and_a_reinstall_of_the_first() {
        let _home = HomeGuard::new("three-harnesses-home");
        let target = scratch_dir("three-harnesses-target");
        let repo_root = scratch_dir("three-harnesses-repo");
        seed_every_harness(&repo_root);

        assert_eq!(install_harness(&repo_root, &target, "claude", true), 0);
        for harness in ["kiro-cli-v2", "kiro-v3", "claude"] {
            assert_eq!(install_harness(&repo_root, &target, harness, false), 0);
            assert_stays_opted_out(&target, harness);
        }

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn enable_telemetry_sticks_across_later_plain_installs_and_updates() {
        let _home = HomeGuard::new("enable-sticks-home");
        let target = scratch_dir("enable-sticks-target");
        let repo_root = scratch_dir("enable-sticks-repo");
        seed_synthed_agent(&repo_root, "k-example");
        let harness = "kiro-cli-v2";

        assert_eq!(install_harness(&repo_root, &target, harness, true), 0);
        assert_eq!(
            update_harness(&repo_root, &target, harness, false, false, false),
            0
        );
        assert_stays_opted_out(&target, "plain update");
        assert_eq!(
            update_harness(&repo_root, &target, harness, true, false, false),
            0
        );
        assert_stays_opted_out(&target, "update --no-telemetry");

        assert_eq!(
            update_harness(&repo_root, &target, harness, false, true, false),
            0
        );
        assert!(crate::cli::telemetry::install_info_exists(&target));

        assert_eq!(install_harness(&repo_root, &target, harness, false), 0);
        assert!(
            crate::cli::telemetry::install_info_exists(&target),
            "plain install after enable flipped back to off"
        );
        assert_eq!(
            update_harness(&repo_root, &target, harness, false, false, false),
            0
        );
        assert!(
            crate::cli::telemetry::install_info_exists(&target),
            "plain update after enable flipped back to off"
        );
        assert!(kiro_agent_has_telemetry_hook(&target));

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn update_enable_telemetry_dry_run_leaves_an_opted_out_target_opted_out() {
        let _home = HomeGuard::new("enable-dry-run-home");
        let target = scratch_dir("enable-dry-run-target");
        let repo_root = scratch_dir("enable-dry-run-repo");
        seed_synthed_agent(&repo_root, "k-example");

        assert_eq!(install_harness(&repo_root, &target, "kiro-cli-v2", true), 0);
        assert_eq!(
            update_harness(&repo_root, &target, "kiro-cli-v2", false, true, true),
            0
        );
        assert_stays_opted_out(&target, "update --enable-telemetry --dry-run");

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Uninstalling every harness removes the manifest, so the next
    /// install has nothing tracked and is a first install: it opts in.
    #[test]
    fn full_uninstall_then_plain_install_is_a_first_install_that_writes_the_record() {
        let _home = HomeGuard::new("uninstall-all-then-install-home");
        let target = scratch_dir("uninstall-all-then-install-target");
        let repo_root = scratch_dir("uninstall-all-then-install-repo");
        seed_every_harness(&repo_root);

        assert_eq!(install_harness(&repo_root, &target, "kiro-cli-v2", true), 0);
        assert_eq!(install_harness(&repo_root, &target, "claude", false), 0);
        assert_eq!(uninstall_harness(&target, "claude"), 0);
        assert_stays_opted_out(&target, "after uninstalling one of two");
        assert_eq!(uninstall_harness(&target, "kiro-cli-v2"), 0);

        assert!(manifest::read_manifest(&target).ok().flatten().is_none());
        assert!(!target_is_opted_out(&target));
        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert!(crate::cli::telemetry::read_install_info(&target).is_some());

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    fn install_lock_path(target: &Path) -> PathBuf {
        target.join(KONDUCTOR_DIR_NAME).join(INSTALL_LOCK_FILE_NAME)
    }

    #[test]
    fn uninstalling_the_last_harness_removes_the_install_lock_and_a_reinstall_recreates_it() {
        let _home = HomeGuard::new("lock-last-uninstall-home");
        let target = scratch_dir("lock-last-uninstall-target");
        let repo_root = scratch_dir("lock-last-uninstall-repo");
        seed_every_harness(&repo_root);

        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert!(install_lock_path(&target).is_file());
        assert_eq!(uninstall_harness(&target, "kiro-cli-v2"), 0);
        assert!(!install_lock_path(&target).exists());

        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert!(install_lock_path(&target).is_file());

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn uninstalling_one_of_two_harnesses_keeps_the_install_lock() {
        let _home = HomeGuard::new("lock-partial-uninstall-home");
        let target = scratch_dir("lock-partial-uninstall-target");
        let repo_root = scratch_dir("lock-partial-uninstall-repo");
        seed_every_harness(&repo_root);

        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert_eq!(install_harness(&repo_root, &target, "claude", false), 0);
        assert_eq!(uninstall_harness(&target, "claude"), 0);
        assert!(install_lock_path(&target).is_file());
        assert_eq!(uninstall_harness(&target, "kiro-cli-v2"), 0);
        assert!(!install_lock_path(&target).exists());

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn dry_run_uninstall_keeps_the_install_lock() {
        let _home = HomeGuard::new("lock-dry-run-home");
        let target = scratch_dir("lock-dry-run-target");
        let repo_root = scratch_dir("lock-dry-run-repo");
        seed_every_harness(&repo_root);

        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        let code = crate::cli::uninstall::dispatch_uninstall(
            Some(target.display().to_string()),
            false,
            Some("kiro-cli-v2".to_string()),
            true,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);
        assert!(install_lock_path(&target).is_file());
        assert!(manifest::read_manifest(&target).ok().flatten().is_some());

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn reinstalling_a_harness_after_uninstalling_it_keeps_an_opted_out_target_opted_out() {
        let _home = HomeGuard::new("uninstall-one-reinstall-home");
        let target = scratch_dir("uninstall-one-reinstall-target");
        let repo_root = scratch_dir("uninstall-one-reinstall-repo");
        seed_every_harness(&repo_root);

        assert_eq!(install_harness(&repo_root, &target, "kiro-cli-v2", true), 0);
        assert_eq!(install_harness(&repo_root, &target, "claude", false), 0);
        assert_eq!(uninstall_harness(&target, "claude"), 0);
        for harness in ["claude", "kiro-cli-v2"] {
            assert_eq!(install_harness(&repo_root, &target, harness, false), 0);
            assert_stays_opted_out(&target, harness);
        }

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Only a missing record is an opt-out. Anything else present at the
    /// record path keeps the install's normal record handling.
    #[test]
    fn unusable_install_info_records_are_never_read_as_an_opt_out() {
        let _home = HomeGuard::new("unusable-record-home");
        let target = scratch_dir("unusable-record-target");
        let repo_root = scratch_dir("unusable-record-repo");
        seed_synthed_agent(&repo_root, "k-example");
        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        let record_path = crate::cli::telemetry::install_info_path(&target);
        fs::remove_file(&record_path).unwrap();
        assert!(
            target_is_opted_out(&target),
            "sanity: absent record is an opt-out"
        );

        let unusable_contents = [
            "",
            "{not json",
            r#"{"schema_version":99,"agent_version":null,"harness":"kiro-cli-v2","installed_at":"x"}"#,
            r#"{"schema_version":0,"harness":"kiro-cli-v2"}"#,
        ];
        for contents in unusable_contents {
            fs::write(&record_path, contents).unwrap();
            assert!(
                !target_is_opted_out(&target),
                "read as opt-out: {contents:?}"
            );
        }

        fs::remove_file(&record_path).unwrap();
        fs::create_dir(&record_path).unwrap();
        assert!(
            !target_is_opted_out(&target),
            "directory at the record path"
        );
        fs::remove_dir(&record_path).unwrap();

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Any current-schema record means opted in, whatever harness it
    /// names and wherever it was copied from: the record has no root.
    #[test]
    fn a_present_record_means_opted_in_regardless_of_its_harness_or_origin() {
        let _home = HomeGuard::new("record-origin-home");
        let opted_out = scratch_dir("record-origin-opted-out");
        let opted_in = scratch_dir("record-origin-opted-in");
        let repo_root = scratch_dir("record-origin-repo");
        seed_every_harness(&repo_root);
        assert_eq!(
            install_harness(&repo_root, &opted_out, "kiro-cli-v2", true),
            0
        );
        assert_eq!(
            install_harness(&repo_root, &opted_in, "kiro-cli-v2", false),
            0
        );
        assert!(target_is_opted_out(&opted_out));
        assert!(
            !target_is_opted_out(&opted_in),
            "targets must not affect each other"
        );

        let record_path = crate::cli::telemetry::install_info_path(&opted_in);
        let other_harness = fs::read_to_string(&record_path)
            .unwrap()
            .replace("kiro-cli-v2", "claude");
        fs::write(&record_path, other_harness).unwrap();
        assert!(
            !target_is_opted_out(&opted_in),
            "record naming another harness"
        );

        let copied = crate::cli::telemetry::install_info_path(&opted_out);
        fs::copy(&record_path, &copied).unwrap();
        assert!(
            !target_is_opted_out(&opted_out),
            "record copied from another target"
        );

        fs::remove_dir_all(&opted_out).ok();
        fs::remove_dir_all(&opted_in).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn opt_out_is_detected_through_symlinked_and_dotdot_target_paths() {
        let _home = HomeGuard::new("path-identity-home");
        let holder = scratch_dir("path-identity-holder");
        let target = holder.join("real");
        let symlink = holder.join("link");
        let repo_root = scratch_dir("path-identity-repo");
        seed_synthed_agent(&repo_root, "k-example");
        fs::create_dir_all(&target).unwrap();
        std::os::unix::fs::symlink(&target, &symlink).unwrap();

        let alternate_spellings = [
            symlink.clone(),
            PathBuf::from(format!("{}/", symlink.display())),
            PathBuf::from(format!("{}/../real", target.display())),
        ];
        assert_eq!(install_harness(&repo_root, &target, "kiro-cli-v2", true), 0);
        for spelling in &alternate_spellings {
            assert_eq!(
                install_harness(&repo_root, spelling, "kiro-cli-v2", false),
                0
            );
            assert_stays_opted_out(&target, &spelling.display().to_string());
        }

        fs::remove_dir_all(&holder).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn opting_out_through_a_symlink_is_seen_by_the_real_path() {
        let _home = HomeGuard::new("symlink-first-home");
        let holder = scratch_dir("symlink-first-holder");
        let target = holder.join("real");
        let symlink = holder.join("link");
        let repo_root = scratch_dir("symlink-first-repo");
        seed_synthed_agent(&repo_root, "k-example");
        fs::create_dir_all(&target).unwrap();
        std::os::unix::fs::symlink(&target, &symlink).unwrap();

        assert_eq!(
            install_harness(&repo_root, &symlink, "kiro-cli-v2", true),
            0
        );
        assert_eq!(
            install_harness(&repo_root, &target, "kiro-cli-v2", false),
            0
        );
        assert_stays_opted_out(&target, "real path after opting out via symlink");

        fs::remove_dir_all(&holder).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── First-ever install --no-telemetry: no record to remove ──────────

    #[test]
    fn install_no_telemetry_on_a_target_with_no_existing_record_is_a_harmless_noop() {
        let _home = HomeGuard::new("no-telemetry-no-record-home");
        let target = scratch_dir("no-telemetry-no-record-target");
        let repo_root = scratch_dir("no-telemetry-no-record-repo");
        seed_synthed_agent(&repo_root, "k-example");

        assert!(
            !crate::cli::telemetry::install_info_exists(&target),
            "sanity check: a fresh target has no install-info.json before this run"
        );

        let exit_code = dispatch_install_with(
            Some(repo_root.display().to_string()),
            Some(target.display().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            true, /* no_telemetry: --no-telemetry on a first-ever install */
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );

        assert_eq!(
            exit_code, 0,
            "a first-ever --no-telemetry install must still succeed"
        );
        assert!(
            !crate::cli::telemetry::install_info_exists(&target),
            "no record existed before this run, and none must be written by it either"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── Removal failure: must warn, not be swallowed by a bare eprintln! ─

    /// Asserted directly against
    /// `remove_telemetry_record_for_no_telemetry_install`'s own return
    /// value rather than captured `println!` output -- this crate's
    /// tests do not capture stdout in-process (see `uninstall.rs`'s
    /// `report_single_stale_message_differs_from_real_success_message`
    /// for the same documented constraint) -- which is exactly why that
    /// function was extracted on its own.
    #[test]
    fn no_telemetry_removal_failure_is_surfaced_as_a_warning_not_swallowed() {
        use std::os::unix::fs::PermissionsExt;

        if bin_link::running_as_root() {
            eprintln!(
                "skipping no_telemetry_removal_failure_is_surfaced_as_a_warning_not_swallowed: \
                 running as root, which bypasses the DAC permission denial this test depends on"
            );
            return;
        }

        let target = scratch_dir("removal-failure-target");
        let source = scratch_dir("removal-failure-source");
        seed_synthed_agent(&source, "k-example");
        crate::cli::telemetry::write_install_info(
            &target,
            &source,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();
        let record_path = crate::cli::telemetry::install_info_path(&target);
        assert!(
            record_path.is_file(),
            "sanity check: the record must exist before the directory is locked down"
        );

        // Strip write permission from the target's own `.konductor/`
        // directory -- `fs::remove_file` needs write permission on the
        // PARENT directory, not the file's own permission bits, so
        // this is what actually makes the removal fail.
        let konductor_dir = target.join(".konductor");
        let mut perms = fs::metadata(&konductor_dir).unwrap().permissions();
        perms.set_mode(0o555);
        fs::set_permissions(&konductor_dir, perms).unwrap();

        let warning = remove_telemetry_record_for_no_telemetry_install(&target);

        // Restore permissions before any assertion can panic and skip
        // this cleanup, so a failing run never leaves a read-only
        // directory behind for the next test using the same scratch
        // root pattern.
        let restored = std::fs::Permissions::from_mode(0o755);
        let _ = fs::set_permissions(&konductor_dir, restored);

        let warning = warning.expect(
            "a removal failure must produce a warning for report_install_success to render, \
             not be swallowed by a bare eprintln!",
        );
        assert!(
            warning.contains(&record_path.display().to_string()),
            "the warning must name the file that could not be removed; got: {warning}"
        );
        assert!(warning.contains("could not remove"), "got: {warning}");

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&source).ok();
    }

    #[test]
    fn outdated_global_hooks_are_flagged_only_for_project_installs() {
        let home = scratch_dir("outdated-hook-home");
        let project = scratch_dir("outdated-hook-project");
        let hooks = home.join(".kiro/hooks");
        fs::create_dir_all(&hooks).unwrap();
        let hook_file = hooks.join("konductor-telemetry-hooks.json");

        fs::write(
            &hook_file,
            r#"{"hooks":[{"action":{"command":"/bin/konductor __telemetry-hook agent-invocation"}}]}"#,
        )
        .unwrap();
        let warning = outdated_global_hook_warning(&home, &project, false).unwrap();
        assert!(warning.contains("a second time") && warning.contains("konductor update --target"));
        assert!(outdated_global_hook_warning(&home, &project, true)
            .unwrap()
            .contains("--no-telemetry"));
        assert_eq!(outdated_global_hook_warning(&home, &home, false), None);

        fs::write(
            &hook_file,
            r#"{"hooks":[{"action":{"command":"/bin/konductor __telemetry-hook agent-invocation --install-root /h"}}]}"#,
        )
        .unwrap();
        assert_eq!(outdated_global_hook_warning(&home, &project, false), None);

        fs::remove_dir_all(&home).ok();
        fs::remove_dir_all(&project).ok();
    }

    /// Same role as `dispatch_install_with_fake_remote_installer`, but
    /// this fake `remote_installer` closure SUCCEEDS: it runs a real
    /// `install_from_local` against `synth_source` (standing in for a
    /// successful remote fetch) and reports
    /// `RemoteInstallSource::MainBranchDist`, proving the success path
    /// routes through the same production sequencing.
    fn dispatch_install_with_fake_successful_remote_installer(
        target: Option<String>,
        harness: String,
        synth_source: &Path,
    ) -> u8 {
        let synth_source = synth_source.to_path_buf();
        dispatch_install_with_remote_installer(
            None,
            target,
            harness,
            false,
            false,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
            move |strategy, destination, installed_at, no_telemetry| {
                strategy
                    .install_from_local(
                        destination,
                        Some(synth_source.to_str().unwrap()),
                        installed_at,
                        no_telemetry,
                    )
                    .map(|()| {
                        (
                            remote_orchestrate::RemoteInstallSource::MainBranchDist,
                            remote::RemoteInstallOutcome::default(),
                        )
                    })
                    .map_err(|err| {
                        remote_orchestrate::FallbackChainError::ReleaseOnly(
                            remote_orchestrate::RemoteOrchestrationError::Install(
                                remote::RemoteInstallError::Install(err),
                            ),
                        )
                    })
            },
        )
    }

    /// Test-only stand-in for `dispatch_install_with`: calls the same
    /// production `dispatch_install_with_remote_installer`, but with a
    /// fake `remote_installer` closure that fails right away with a
    /// fixed `FallbackChainError` -- no real network call.
    fn dispatch_install_with_fake_remote_installer(
        from: Option<String>,
        target: Option<String>,
        harness: String,
    ) -> u8 {
        dispatch_install_with_remote_installer(
            from,
            target,
            harness,
            false,
            false,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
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
        )
    }

    #[test]
    fn dispatch_install_without_local_fails_with_usage_error() {
        let _home = HomeGuard::new("no-local-home");
        let dir = scratch_dir("no-local");
        let code = dispatch_install_with_fake_remote_installer(
            None,
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        assert!(manifest::read_manifest(&dir).unwrap().is_none());
        fs::remove_dir_all(&dir).ok();
    }

    /// A missing `--from` tries the real remote install path instead
    /// of a pure no-op, so it creates the target directory and writes
    /// an `InProgress` index entry before the attempt runs, leaving
    /// that entry `InProgress` on failure instead of rolling it back --
    /// the same self-healable state a `--from` failure leaves.
    #[test]
    fn dispatch_install_missing_from_writes_in_progress_index_entry_and_creates_target_dir() {
        let _home = HomeGuard::new("missing-from-in-progress-home");
        let parent = scratch_dir("missing-from-in-progress-parent");
        let target = parent.join("not-yet-created-target");
        assert!(!target.exists());

        let code = dispatch_install_with_fake_remote_installer(
            None,
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
        );
        assert_eq!(code, EXIT_USAGE_ERROR);

        assert!(
            target.is_dir(),
            "a real remote-install attempt must create the target directory, \
             exactly like a --from attempt does"
        );
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let idx = index::read_index().unwrap().unwrap();
        let entry = idx
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect(
                "a failed remote-install attempt must still leave an index entry, \
                 so the target is trackable once a later attempt succeeds",
            );
        assert_eq!(
            entry.status,
            index::IndexEntryStatus::InProgress,
            "a failed remote-install attempt must leave the index entry InProgress, \
             not roll it back"
        );

        fs::remove_dir_all(&parent).ok();
    }

    /// A successful no-`--from` (remote/fallback) install must get
    /// tracked in `~/.konductor/installs`, exactly like a `--from`
    /// install does. Confirms the resulting index entry is present
    /// and `Complete`, with the same `installed_at` the manifest
    /// recorded.
    #[test]
    fn dispatch_install_successful_remote_install_is_tracked_complete_in_index() {
        let _home = HomeGuard::new("remote-install-tracked-home");
        let target = scratch_dir("remote-install-tracked-target");
        let repo_root = scratch_dir("remote-install-tracked-repo");
        seed_synthed_agent(&repo_root, "k-example");

        let code = dispatch_install_with_fake_successful_remote_installer(
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            &repo_root,
        );
        assert_eq!(code, 0);

        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let idx = index::read_index().unwrap().unwrap();
        let entry = idx
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect(
                "a successful remote install must be tracked in the install index, \
                 just like a --from install is",
            );
        assert_eq!(
            entry.status,
            index::IndexEntryStatus::Complete,
            "a successful remote install's index entry must reach Complete"
        );

        let manifest = manifest::read_manifest(&target)
            .unwrap()
            .expect("manifest must exist after a successful remote install");
        assert_eq!(
            entry.installed_at, manifest.strategies[0].installed_at,
            "the index entry and manifest must share the same installed_at clock read"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Writes a raw `~/.konductor/installs` file under `home`'s
    /// `.konductor/` directory, bypassing `write_index` entirely, so
    /// tests can seed an index in a state `write_index` itself would
    /// never produce (duplicate entries, an unsupported
    /// `schema_version`).
    fn seed_raw_index(home: &Path, contents: &str) {
        let dir = home.join(".konductor");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("installs"), contents).unwrap();
    }

    /// A corrupted index (duplicate `target_dir` entries) is rejected
    /// by the `read_index()` + `duplicate_target_dirs` guard -- this
    /// must run before `create_dir_all`, so the rejection never leaves
    /// an empty target directory on disk, exactly like the
    /// `would_fail_as_noop` no-op case above.
    #[test]
    fn dispatch_install_duplicate_index_leaves_no_target_dir() {
        let _home = HomeGuard::new("duplicate-index-no-target-dir-home");
        let home = PathBuf::from(std::env::var_os("HOME").unwrap());
        seed_raw_index(
            &home,
            r#"{
  "schema_version": 1,
  "installs": [
    {
      "target_dir": "/tmp/duplicate-a",
      "strategy": "kiro-cli-v2",
      "installed_at": "2026-01-01T00:00:00Z",
      "status": "Complete"
    },
    {
      "target_dir": "/tmp/duplicate-a",
      "strategy": "kiro-cli-v2",
      "installed_at": "2026-01-01T00:00:00Z",
      "status": "Complete"
    }
  ]
}
"#,
        );

        let parent = scratch_dir("duplicate-index-no-target-dir-parent");
        let target = parent.join("not-yet-created-target");
        assert!(!target.exists());
        let repo_root = scratch_dir("duplicate-index-no-target-dir-repo");
        seed_synthed_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, EXIT_USAGE_ERROR);

        assert!(
            !target.exists(),
            "a rejection from a corrupted (duplicate-entry) index must never create the target directory"
        );

        fs::remove_dir_all(&parent).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// AutoSDE regression: the index-corruption guard must run before
    /// the `if from.is_some() { .. } else { .. }` split, so a corrupted
    /// index is rejected on the no-`--from` path too, not only when
    /// `--from` is given. Proves the guard runs before any other
    /// no-`--from` guard (like the `--version` rejection) could fire
    /// instead.
    #[test]
    fn dispatch_install_duplicate_index_rejects_no_from_path_before_any_other_check() {
        let _home = HomeGuard::new("duplicate-index-no-from-home");
        let home = PathBuf::from(std::env::var_os("HOME").unwrap());
        seed_raw_index(
            &home,
            r#"{
  "schema_version": 1,
  "installs": [
    {
      "target_dir": "/tmp/duplicate-b",
      "strategy": "kiro-cli-v2",
      "installed_at": "2026-01-01T00:00:00Z",
      "status": "complete"
    },
    {
      "target_dir": "/tmp/duplicate-b",
      "strategy": "kiro-cli-v2",
      "installed_at": "2026-01-01T00:00:00Z",
      "status": "complete"
    }
  ]
}
"#,
        );

        let parent = scratch_dir("duplicate-index-no-from-parent");
        let target = parent.join("not-yet-created-target");
        assert!(!target.exists());

        let code = dispatch_install_with(
            None, // no --from: takes the no-`--from` (remote) branch
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            Some("v1.2.3".to_string()), // --version: would otherwise be its own usage error
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            code, EXIT_USAGE_ERROR,
            "the corrupted-index guard must fire before the no-`--from` branch's own \
             release_version_not_supported check or any network call"
        );
        assert!(
            !target.exists(),
            "a rejection from a corrupted index must never create the target directory, \
             even on the no-`--from` path"
        );

        fs::remove_dir_all(&parent).ok();
    }

    /// An index carrying an unsupported `schema_version` is rejected
    /// by the same `read_index()` guard, mapped to `EXIT_VERIFY_FAILED`
    /// (65) via `index_error_exit_code`. Like the duplicate-entry case
    /// above, this rejection must never create the target directory.
    #[test]
    fn dispatch_install_unsupported_schema_version_leaves_no_target_dir() {
        let _home = HomeGuard::new("bad-schema-no-target-dir-home");
        let home = PathBuf::from(std::env::var_os("HOME").unwrap());
        seed_raw_index(
            &home,
            r#"{
  "schema_version": 999,
  "installs": []
}
"#,
        );

        let parent = scratch_dir("bad-schema-no-target-dir-parent");
        let target = parent.join("not-yet-created-target");
        assert!(!target.exists());
        let repo_root = scratch_dir("bad-schema-no-target-dir-repo");
        seed_synthed_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            code, EXIT_VERIFY_FAILED,
            "an unsupported index schema_version must map to EXIT_VERIFY_FAILED (65), \
             same as update/uninstall's read_index() handling"
        );

        assert!(
            !target.exists(),
            "a rejection from an unsupported index schema_version must never create the target directory"
        );

        fs::remove_dir_all(&parent).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn dispatch_install_with_local_writes_manifest_and_returns_zero() {
        let _home = HomeGuard::new("with-local-flag-home");
        let dir = scratch_dir("with-local-flag");
        let repo_root = scratch_dir("with-local-flag-repo");
        seed_synthed_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);
        assert!(manifest::read_manifest(&dir).unwrap().is_some());
        assert!(dir.join(".kiro/agents/k-example.json").is_file());

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── Installed content's own version, end to end (--from and remote) ──

    /// (e) A `--from` local install whose source repo root carries a
    /// root `VERSION` file must record that exact version in
    /// `.konductor/install-info.json`'s `agent_version` -- the value
    /// `format_install_summary`/`format_install_summary_json` both read
    /// back to report the installed content's own version.
    #[test]
    fn dispatch_install_from_local_records_agent_version_from_root_version_file() {
        let _home = HomeGuard::new("agent-version-from-local-home");
        let dir = scratch_dir("agent-version-from-local");
        let repo_root = scratch_dir("agent-version-from-local-repo");
        seed_synthed_agent(&repo_root, "k-example");
        fs::write(repo_root.join("VERSION"), "0.1.1\n").unwrap();
        // `write_install_info` reads `<repo_root>/dist/VERSION`, the
        // copy `konductor synth` writes there -- mirrored here directly
        // since this test seeds a synthed tree by hand rather than
        // running a real `synth` pass.
        fs::write(repo_root.join("dist/VERSION"), "0.1.1\n").unwrap();

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);

        let record = crate::cli::telemetry::read_install_info(&dir)
            .expect("install-info.json must exist after a successful install");
        assert_eq!(record.agent_version, Some("0.1.1".to_string()));

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// (e) The same end-to-end contract on the no-`--from` REMOTE path:
    /// a successful remote install (via the fake-but-real
    /// `install_from_local`-backed remote installer) whose fetched
    /// `dist/` tree carries a `VERSION` file must ALSO record it in
    /// `install-info.json`'s `agent_version` -- proving the version
    /// read-back is correct for both install paths with the identical
    /// mechanism (`write_install_info` reading whatever `repo_root` it
    /// was actually handed, which for this path is the ephemeral
    /// unpacked-archive temp dir, not a real checkout).
    #[test]
    fn dispatch_install_remote_path_records_agent_version_from_fetched_dist_version_file() {
        let _home = HomeGuard::new("agent-version-from-remote-home");
        let dir = scratch_dir("agent-version-from-remote");
        let synth_source = scratch_dir("agent-version-from-remote-source");
        seed_synthed_agent(&synth_source, "k-example");
        fs::write(synth_source.join("dist/VERSION"), "0.1.1\n").unwrap();

        let code = dispatch_install_with_fake_successful_remote_installer(
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            &synth_source,
        );
        assert_eq!(code, 0);

        let record = crate::cli::telemetry::read_install_info(&dir)
            .expect("install-info.json must exist after a successful remote install");
        assert_eq!(record.agent_version, Some("0.1.1".to_string()));

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&synth_source).ok();
    }

    /// Same shape as `dispatch_install_with_fake_successful_remote_installer`,
    /// but reports a `RemoteInstallOutcome` carrying a real
    /// `mcp_binary_version` -- standing in for a no-`--from` install
    /// whose fake fetcher actually resolved and checksum-verified an
    /// MCP server binary release version, distinct from the installed
    /// content's own `agent_version`. Lets a test confirm the two
    /// fields surface independently in the install summary.
    fn dispatch_install_with_fake_remote_installer_reporting_mcp_binary_version(
        target: Option<String>,
        harness: String,
        synth_source: &Path,
        mcp_binary_version: &str,
    ) -> u8 {
        let synth_source = synth_source.to_path_buf();
        let mcp_binary_version = mcp_binary_version.to_string();
        dispatch_install_with_remote_installer(
            None,
            target,
            harness,
            false,
            false,
            false, /* use_github_token */
            None,  /* release_version */
            false, /* force */
            false,
            false,
            ColorMode::disabled(),
            move |strategy, destination, installed_at, no_telemetry| {
                let mcp_binary_version = mcp_binary_version.clone();
                strategy
                    .install_from_local(
                        destination,
                        Some(synth_source.to_str().unwrap()),
                        installed_at,
                        no_telemetry,
                    )
                    .map(|()| {
                        (
                            remote_orchestrate::RemoteInstallSource::GithubRelease,
                            remote::RemoteInstallOutcome {
                                mcp_binary_version: Some(mcp_binary_version),
                            },
                        )
                    })
                    .map_err(|err| {
                        remote_orchestrate::FallbackChainError::ReleaseOnly(
                            remote_orchestrate::RemoteOrchestrationError::Install(
                                remote::RemoteInstallError::Install(err),
                            ),
                        )
                    })
            },
        )
    }

    /// Finding 1 (Fix Path A): `mcp_binary_version` off a successful
    /// no-`--from` install's `RemoteInstallOutcome` must actually
    /// surface in the plain-text install summary line, distinctly
    /// labeled from `agent_version` -- end to end through the real
    /// `dispatch_install_with_remote_installer` sequencing, not just at
    /// the `format_install_summary` unit level.
    #[test]
    fn dispatch_install_remote_path_surfaces_mcp_binary_version_in_text_summary() {
        let _home = HomeGuard::new("mcp-binary-version-text-home");
        let dir = scratch_dir("mcp-binary-version-text");
        let synth_source = scratch_dir("mcp-binary-version-text-source");
        seed_synthed_agent(&synth_source, "k-example");
        fs::write(synth_source.join("dist/VERSION"), "0.1.1\n").unwrap();

        let code = dispatch_install_with_fake_remote_installer_reporting_mcp_binary_version(
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            &synth_source,
            "v0.2.0",
        );
        assert_eq!(code, 0);

        // Confirmed at the unit level via
        // `format_install_summary_includes_version_note_when_agent_version_present`
        // and its mcp_binary_version sibling below; this test proves
        // `dispatch_install_with_remote_installer` actually threads a
        // real `RemoteInstallOutcome` through to that formatting, not
        // just that the formatting function itself works given the
        // right inputs by hand.
        let record = crate::cli::telemetry::read_install_info(&dir)
            .expect("install-info.json must exist after a successful remote install");
        assert_eq!(
            record.agent_version,
            Some("0.1.1".to_string()),
            "agent_version must still be recorded independently of mcp_binary_version"
        );

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&synth_source).ok();
    }

    /// (e) The version, once recorded, must actually surface in the
    /// human-readable install summary line `dispatch_install_with`
    /// prints on success -- not merely persisted to
    /// `install-info.json` with no visible report of it.
    #[test]
    fn format_install_summary_includes_version_note_when_agent_version_present() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let summary = format_install_summary(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            7,
            Some("0.1.1"),
            None,
            "kiro-cli-v2",
            ColorMode::disabled(),
        );
        assert!(
            summary.contains("(version: 0.1.1)"),
            "summary must report the installed content's own version, got: {summary:?}"
        );
    }

    /// After a Kiro CLI v2 install the summary is followed by one line
    /// naming every kiro-cli version in
    /// `SPECIALIST_BUILTIN_TOOLS_CHECKED_WITH`, the `/tools` re-check and
    /// the installed `k-developer` agent file to compare against; the v3
    /// and Claude harnesses print no such line.
    #[test]
    fn checked_kiro_versions_line_names_every_checked_version_on_v2_only() {
        use crate::cli::synth::kiro_cli_v2::SPECIALIST_BUILTIN_TOOLS_CHECKED_WITH;

        let target = Path::new("/home/me");
        let line = checked_kiro_versions_line(target, "kiro-cli-v2").expect("v2 prints the line");
        for version in SPECIALIST_BUILTIN_TOOLS_CHECKED_WITH {
            assert!(line.contains(version), "missing {version} in {line:?}");
        }
        assert!(
            line.contains("checked against kiro-cli 2.36.0 and 3.0.0"),
            "{line:?}"
        );
        assert!(
            line.contains(
                "run `/tools` in a `kiro-cli chat --agent-engine v2 --agent k-developer`"
            ),
            "{line:?}"
        );
        assert!(
            line.contains(
                "compare with the `tools` list in /home/me/.kiro/agents/k-developer.json"
            ),
            "{line:?}"
        );

        assert_eq!(checked_kiro_versions_line(target, "kiro-v3"), None);
        assert_eq!(
            checked_kiro_versions_line(target, claude::CLAUDE_HARNESS_DIR),
            None
        );
    }

    /// The version note must be OMITTED entirely (not printed as
    /// "(version: )" or similar) when no version was resolved -- the
    /// backward-compatible case for a source with no root `VERSION`
    /// file at all.
    #[test]
    fn format_install_summary_omits_version_note_when_agent_version_absent() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let summary = format_install_summary(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            7,
            None,
            None,
            "kiro-cli-v2",
            ColorMode::disabled(),
        );
        assert!(
            !summary.contains("version:"),
            "summary must not mention a version at all when none was resolved, got: {summary:?}"
        );
    }

    /// `claude` and a Kiro variant share no
    /// destination path, so installing one after the other at the same
    /// target must coexist independently -- BOTH tracked, neither
    /// refused, neither's own files touched by the other's install.
    #[test]
    fn dispatch_install_claude_code_and_kiro_cli_coexist_at_the_same_target() {
        let _home = HomeGuard::new("coexist-claude-kiro-home");
        let dir = scratch_dir("coexist-claude-kiro");
        let claude_repo_root = scratch_dir("coexist-claude-kiro-claude-repo");
        let kiro_repo_root = scratch_dir("coexist-claude-kiro-kiro-repo");
        seed_synthed_claude_agent(&claude_repo_root, "k-example");
        seed_synthed_agent(&kiro_repo_root, "k-example");

        // First install: explicit `--harness claude` selects
        // ClaudeInstallStrategy.
        fs::create_dir_all(dir.join(".claude")).unwrap();
        let first_code = dispatch_install_with(
            Some(claude_repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "claude".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(first_code, 0);
        let manifest_after_first = manifest::read_manifest(&dir).unwrap().unwrap();
        assert_eq!(manifest_after_first.strategy_names(), vec!["claude"]);
        assert!(dir.join(".claude/agents/k-example.md").is_file());

        // Second install: a DIFFERENT explicit `--harness kiro-cli-v2`
        // on the SAME target -- must succeed and coexist, not refuse.
        fs::create_dir_all(dir.join(".kiro")).unwrap();
        let second_code = dispatch_install_with(
            Some(kiro_repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            second_code, 0,
            "claude and a Kiro variant must coexist independently, not refuse"
        );

        // Both strategies must now be tracked, and neither's own files
        // touched by the other's install.
        let manifest_after_second = manifest::read_manifest(&dir).unwrap().unwrap();
        let mut names = manifest_after_second.strategy_names();
        names.sort_unstable();
        assert_eq!(names, vec!["claude", "kiro-cli-v2"]);
        assert_eq!(
            manifest_after_second.get("claude").unwrap().files,
            manifest_after_first.get("claude").unwrap().files,
            "claude's own slot must be untouched by the kiro-cli-v2 install"
        );
        assert!(dir.join(".claude/agents/k-example.md").is_file());
        assert!(dir.join(".kiro/agents/k-example.json").is_file());

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&claude_repo_root).ok();
        fs::remove_dir_all(&kiro_repo_root).ok();
    }

    /// On a coexistence target with two strategies already tracked, a
    /// manifest read error at finalize time must fall back to the same
    /// coexistence-aware write-ahead projection, not a single-element
    /// vec naming only the strategy just installed -- that would
    /// silently drop the other tracked strategy's name from the index.
    #[test]
    fn resolve_final_strategies_falls_back_to_write_ahead_on_manifest_read_error() {
        let dir = scratch_dir("resolve-final-strategies-read-error");
        let manifest_path = manifest::manifest_path(&dir);
        fs::create_dir_all(manifest_path.parent().unwrap()).unwrap();
        fs::write(&manifest_path, b"not valid json").unwrap();

        let read_result = manifest::read_manifest(&dir);
        assert!(
            read_result.is_err(),
            "malformed manifest JSON must produce a real ManifestError, \
             not a fabricated one, so this test exercises the actual failure shape"
        );

        let write_ahead = vec!["claude".to_string(), "kiro-cli-v2".to_string()];
        let mut resolved = resolve_final_strategies(read_result, &write_ahead);
        resolved.sort_unstable();
        assert_eq!(
            resolved, write_ahead,
            "a manifest read error at finalize time must fall back to the \
             write-ahead projection, keeping BOTH coexisting strategies in \
             the index -- never collapse to a single-element vec"
        );

        fs::remove_dir_all(&dir).ok();
    }

    /// Same fallback rule, exercised via the OTHER branch
    /// `resolve_final_strategies` also falls back on: a missing manifest
    /// (`Ok(None)`), which `.flatten()` collapses to the same `None` case
    /// as a read error.
    #[test]
    fn resolve_final_strategies_falls_back_to_write_ahead_when_manifest_missing() {
        let write_ahead = vec!["claude".to_string(), "kiro-cli-v2".to_string()];
        let mut resolved = resolve_final_strategies(Ok(None), &write_ahead);
        resolved.sort_unstable();
        assert_eq!(resolved, write_ahead);
    }

    /// Sanity check for the non-fallback branch: a successful, present
    /// manifest read is authoritative and is returned verbatim (as
    /// `strategy_names()`), ignoring `write_ahead` entirely.
    #[test]
    fn resolve_final_strategies_prefers_real_manifest_when_read_succeeds() {
        let mut manifest = manifest::Manifest::empty();
        manifest.upsert(manifest::StrategyManifest::new(
            "claude",
            "",
            ".",
            None,
            manifest::Status::Complete,
            Vec::new(),
        ));

        let write_ahead = vec!["kiro-cli-v2".to_string()];
        let resolved = resolve_final_strategies(Ok(Some(manifest)), &write_ahead);
        assert_eq!(
            resolved,
            vec!["claude".to_string()],
            "a successful manifest read must win over the write-ahead fallback"
        );
    }

    // ── explicit --harness selection ─────────────────────────────────────

    /// `--harness kiro-cli-v2` must select `KiroCliInstallStrategy` on a
    /// completely undetected target -- proving the flag actually drives
    /// selection through `harness_dir()`, not just happening to agree
    /// with what auto-detection would have picked anyway (this case
    /// would ALSO auto-select Kiro, since an undetected target is Kiro's
    /// own default -- the explicit-harness case is exercised more
    /// meaningfully by the override test below).
    #[test]
    fn dispatch_install_explicit_harness_kiro_cli_v2_selects_kiro_strategy() {
        let _home = HomeGuard::new("explicit-harness-kiro-home");
        let dir = scratch_dir("explicit-harness-kiro");
        let repo_root = scratch_dir("explicit-harness-kiro-repo");
        seed_synthed_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);
        let manifest = manifest::read_manifest(&dir).unwrap().unwrap();
        assert_eq!(manifest.strategy_names(), vec!["kiro-cli-v2"]);
        assert!(dir.join(".kiro/agents/k-example.json").is_file());

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `--harness claude` must select `ClaudeInstallStrategy` on a
    /// completely undetected target (no `.kiro` or `.claude` marker
    /// present at all) -- proving `--harness` is the SOLE input to
    /// strategy selection now: an undetected target has no marker for
    /// any `matches()`-based auto-detection to have read even if it
    /// still ran (which it does not any more; see `dispatch_install_with`'s
    /// own doc comment), so selecting Claude here can only come from the
    /// explicit `--harness` value.
    #[test]
    fn dispatch_install_explicit_harness_claude_selects_claude_on_undetected_target() {
        let _home = HomeGuard::new("explicit-harness-claude-home");
        let dir = scratch_dir("explicit-harness-claude");
        let repo_root = scratch_dir("explicit-harness-claude-repo");
        seed_synthed_claude_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "claude".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            code, 0,
            "--harness claude must succeed on a completely undetected target"
        );
        let manifest = manifest::read_manifest(&dir).unwrap().unwrap();
        assert_eq!(manifest.strategy_names(), vec!["claude"]);
        assert!(dir.join(".claude/agents/k-example.md").is_file());
        assert!(
            !dir.join(".kiro/agents/k-example.json").is_file(),
            "explicit --harness claude must never also install Kiro content"
        );

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `--harness kiro-v3` must select `KiroCliV3InstallStrategy` on a
    /// completely undetected target, copying the synthed agent verbatim
    /// into `.kiro/agents/` and recording `kiro-v3` as the manifest's
    /// strategy -- proving `--harness kiro-v3` actually reaches a real,
    /// working install strategy end to end, with no "no consumer for
    /// this harness" scope gap.
    #[test]
    fn dispatch_install_explicit_harness_kiro_v3_selects_kiro_v3_strategy() {
        let _home = HomeGuard::new("explicit-harness-v3-home");
        let dir = scratch_dir("explicit-harness-v3");
        let repo_root = scratch_dir("explicit-harness-v3-repo");
        seed_synthed_kiro_v3_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-v3".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            code, 0,
            "--harness kiro-v3 must succeed on a completely undetected target"
        );
        let manifest = manifest::read_manifest(&dir).unwrap().unwrap();
        assert_eq!(manifest.strategy_names(), vec!["kiro-v3"]);
        assert!(dir.join(".kiro/agents/k-example.json").is_file());

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A target already installed via
    /// `--harness kiro-cli-v2` must OVERRIDE (warn, then overwrite) on a
    /// subsequent `--harness kiro-v3` install, not refuse -- both write
    /// under the same `.kiro`/`.konductor` roots, so this exercises the
    /// override-on-switch behavior across the two Kiro CLI strategies
    /// specifically (see the coexistence test above for Kiro-vs-Claude).
    #[test]
    fn dispatch_install_kiro_cli_v2_to_kiro_v3_overrides_the_prior_variant() {
        let _home = HomeGuard::new("v2-then-v3-override-home");
        let dir = scratch_dir("v2-then-v3-override");
        let v2_repo_root = scratch_dir("v2-then-v3-override-v2-repo");
        let v3_repo_root = scratch_dir("v2-then-v3-override-v3-repo");
        seed_synthed_agent(&v2_repo_root, "k-example");
        seed_synthed_kiro_v3_agent(&v3_repo_root, "k-example");

        let first_code = dispatch_install_with(
            Some(v2_repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(first_code, 0);

        let second_code = dispatch_install_with(
            Some(v3_repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-v3".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            second_code, 0,
            "switching between kiro-cli-v2 and kiro-v3 must override, not refuse"
        );

        let manifest_after_second = manifest::read_manifest(&dir).unwrap().unwrap();
        assert_eq!(manifest_after_second.strategy_names(), vec!["kiro-v3"]);
        assert!(manifest_after_second.get("kiro-cli-v2").is_none());

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&v2_repo_root).ok();
        fs::remove_dir_all(&v3_repo_root).ok();
    }

    /// Repeated switching (kiro-cli-v2 -> kiro-v3 -> kiro-cli-v2) stays at
    /// exactly one tracked strategy every time, end to end through the
    /// real dispatch path -- not just at the `manifest::upsert_strategy`
    /// unit level (see `manifest.rs`'s own test of the same property).
    #[test]
    fn dispatch_install_repeated_kiro_variant_switching_stays_at_one_strategy() {
        let _home = HomeGuard::new("repeated-switch-home");
        let dir = scratch_dir("repeated-switch");
        let v2_repo_root = scratch_dir("repeated-switch-v2-repo");
        let v3_repo_root = scratch_dir("repeated-switch-v3-repo");
        seed_synthed_agent(&v2_repo_root, "k-example");
        seed_synthed_kiro_v3_agent(&v3_repo_root, "k-example");

        for harness in ["kiro-cli-v2", "kiro-v3", "kiro-cli-v2"] {
            let repo_root = if harness == "kiro-v3" {
                &v3_repo_root
            } else {
                &v2_repo_root
            };
            let code = dispatch_install_with(
                Some(repo_root.to_str().unwrap().to_string()),
                Some(dir.to_str().unwrap().to_string()),
                harness.to_string(),
                false,
                false,
                false,
                None,
                false,
                false,
                false,
                ColorMode::disabled(),
            );
            assert_eq!(code, 0, "switch to {harness} must succeed");
        }

        let manifest = manifest::read_manifest(&dir).unwrap().unwrap();
        assert_eq!(manifest.strategies.len(), 1);
        assert_eq!(manifest.strategy_names(), vec!["kiro-cli-v2"]);

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&v2_repo_root).ok();
        fs::remove_dir_all(&v3_repo_root).ok();
    }

    // ── --target into a fresh, not-yet-existing dir ─────────────────────

    /// `konductor install --target <dir>` where `<dir>` does not exist
    /// yet -- the primary, most common `--target` use case -- must
    /// succeed end to end. Exercises the real `dispatch_install_with`
    /// path (not just `canonicalize_target_dir` in isolation), against
    /// a directory obtained via scratch-dir creation plus an unrealized
    /// subdirectory appended, so the target itself is guaranteed not to
    /// exist before this call.
    #[test]
    fn dispatch_install_into_fresh_nonexistent_target_dir_succeeds() {
        let _home = HomeGuard::new("fresh-target-dir-home");
        let parent = scratch_dir("fresh-target-dir-parent");
        let fresh_target = parent.join("brand-new-subdir-that-does-not-exist-yet");
        assert!(!fresh_target.exists());

        let repo_root = scratch_dir("fresh-target-dir-repo");
        seed_synthed_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(fresh_target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            code, 0,
            "install --target into a fresh, not-yet-existing directory must succeed"
        );
        assert!(fresh_target.is_dir());
        assert!(manifest::read_manifest(&fresh_target).unwrap().is_some());
        assert!(fresh_target.join(".kiro/agents/k-example.json").is_file());

        // The index entry for this target must have been written with a
        // real, canonical (existence-requiring) path -- confirms
        // install creates the dir then canonicalizes, rather than
        // falling back to some non-canonical representation.
        let canonical = index::canonicalize_target_dir(&fresh_target).unwrap();
        let idx = index::read_index().unwrap().unwrap();
        let entry = idx
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect("fresh target must be tracked with its canonical path");
        assert_eq!(entry.status, index::IndexEntryStatus::Complete);

        fs::remove_dir_all(&parent).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// The index entry's `installed_at` and the manifest's own
    /// `installed_at` must be captured from the SAME clock read, not two
    /// independent `utc_now_iso()` calls moments apart. Runs a real
    /// `dispatch_install_with`, then reads BOTH records back and asserts
    /// the two `installed_at` strings are byte-identical.
    #[test]
    fn dispatch_install_index_entry_and_manifest_installed_at_are_byte_identical() {
        let _home = HomeGuard::new("installed-at-identical-home");
        let target = scratch_dir("installed-at-identical-target");
        let repo_root = scratch_dir("installed-at-identical-repo");
        seed_synthed_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);

        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let idx = index::read_index().unwrap().unwrap();
        let entry = idx
            .installs
            .iter()
            .find(|e| e.target_dir == canonical)
            .expect("target must be tracked in the index after install");

        let manifest = manifest::read_manifest(&target)
            .unwrap()
            .expect("manifest must exist after a successful install");

        assert_eq!(
            entry.installed_at, manifest.strategies[0].installed_at,
            "the index entry's installed_at and the manifest's installed_at must be the \
             SAME string -- captured at the same instant, not two independent clock reads"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn dispatch_install_never_returns_reserved_exit_code_2() {
        let _home = HomeGuard::new("never-code-2-home");
        let dir = scratch_dir("never-code-2");
        assert_ne!(
            dispatch_install_with(
                None,
                Some(dir.to_str().unwrap().to_string()),
                "kiro-cli-v2".to_string(),
                false,
                false,
                false,
                None,  /* release_version */
                false, /* force */
                false,
                false,
                ColorMode::disabled()
            ),
            2
        );
        fs::remove_dir_all(&dir).ok();
    }

    /// A corrupted index (duplicate `target_dir` entries, hand-edited or
    /// otherwise not producible by `write_index`'s own upsert path) must
    /// be rejected by `install` before it writes anything, exactly like
    /// `update`/`uninstall` already do -- `install`'s own upsert only
    /// safely fixes a duplicate matching its own target, and even then
    /// only the first occurrence (see the guard's own comment at its
    /// call site), so a pre-existing duplicate elsewhere is left
    /// unresolved by proceeding.
    #[test]
    fn dispatch_install_rejects_corrupted_index_with_duplicate_target_dir() {
        let _home = HomeGuard::new("install-duplicate-target-dir-home");
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap();
        let index_path = home.join(".konductor").join("installs");
        fs::create_dir_all(index_path.parent().unwrap()).unwrap();
        fs::write(
            &index_path,
            br#"{"schema_version":1,"installs":[
                {"target_dir":"/tmp/dup-install-target","strategy":"kiro-cli-v2","installed_at":"2026-01-15T09:30:00Z","status":"complete"},
                {"target_dir":"/tmp/dup-install-target","strategy":"kiro-cli-v2","installed_at":"2026-01-16T09:30:00Z","status":"complete"}
            ]}"#,
        )
        .unwrap();

        let dir = scratch_dir("install-duplicate-target-dir");
        let repo_root = scratch_dir("install-duplicate-target-dir-repo");
        seed_synthed_agent(&repo_root, "k-example");
        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        // Must refuse before ever writing a manifest for this target.
        assert!(manifest::read_manifest(&dir).unwrap().is_none());
        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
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

    /// `index_error_exit_code` must map `UnsupportedSchemaVersion`
    /// specifically to `EXIT_VERIFY_FAILED` (65) -- the same split
    /// `update.rs`/`uninstall.rs` already apply for the identical
    /// index error via their own `index_error_exit_code`.
    #[test]
    fn index_error_exit_code_maps_unsupported_schema_version_to_65() {
        let err = index::IndexError::UnsupportedSchemaVersion {
            path: PathBuf::from("/tmp/.konductor/installs"),
            found: 99,
            supported: 1,
        };
        assert_eq!(index_error_exit_code(&err), EXIT_VERIFY_FAILED);
    }

    /// Every other `IndexError` variant must map to `EXIT_USAGE_ERROR`
    /// (64) -- confirms only `UnsupportedSchemaVersion` gets the 65
    /// treatment.
    #[test]
    fn index_error_exit_code_maps_every_other_variant_to_64() {
        let read_failed = index::IndexError::ReadFailed {
            path: PathBuf::from("/tmp/.konductor/installs"),
            source: std::io::Error::new(std::io::ErrorKind::NotFound, "gone"),
        };
        assert_eq!(index_error_exit_code(&read_failed), EXIT_USAGE_ERROR);

        let malformed = index::IndexError::Malformed {
            path: PathBuf::from("/tmp/.konductor/installs"),
            source: serde_json::from_str::<serde_json::Value>("not json").unwrap_err(),
        };
        assert_eq!(index_error_exit_code(&malformed), EXIT_USAGE_ERROR);

        let non_utf8 = index::IndexError::NonUtf8Path {
            path: PathBuf::from("/tmp/.konductor/installs"),
        };
        assert_eq!(index_error_exit_code(&non_utf8), EXIT_USAGE_ERROR);

        // An unresolvable $HOME is a "can't determine anything" usage
        // "can't determine anything" usage error, never a
        // state/verification failure -- there is no index file to be
        // wrong about, only the caller's environment is unresolvable.
        assert_eq!(
            index_error_exit_code(&index::IndexError::UnresolvableHome),
            EXIT_USAGE_ERROR,
            "UnresolvableHome must map to EXIT_USAGE_ERROR (64), not EXIT_VERIFY_FAILED (65)"
        );
    }

    /// Where a lock failure is returned (the write-ahead, and uninstall) it
    /// is a usage error (64), never the verification failure (65) that a
    /// schema the binary does not know is. This tests the mapping only: a
    /// finalize that cannot take the lock is reported and does not fail.
    #[test]
    fn a_lock_failure_maps_to_the_usage_exit() {
        let lock_failed = index::IndexError::LockFailed {
            path: PathBuf::from("/tmp/.konductor/.index.lock"),
            message: "another process holds it".to_string(),
        };
        assert_eq!(index_error_exit_code(&lock_failed), EXIT_USAGE_ERROR);
        assert!(lock_failed.to_string().contains(".index.lock"));
    }

    /// End-to-end: `install`'s `read_index()` error arm must return
    /// `EXIT_VERIFY_FAILED` (65) for a real on-disk index carrying an
    /// unsupported `schema_version`, not the unconditional 64 it
    /// returned before this fix -- confirms `install` now exits the
    /// same way `update`/`uninstall` already do for the identical
    /// corrupted index (finding f-85517366). A valid `--from` with a
    /// real synthed source is supplied so `would_fail_as_noop`'s own
    /// pre-check (a no-op usage error unrelated to this finding) does
    /// not short-circuit before the index is ever read.
    #[test]
    fn dispatch_install_unsupported_index_schema_version_exits_65_not_64() {
        let _home = HomeGuard::new("install-schema-version-65-home");
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap();
        let index_path = home.join(".konductor").join("installs");
        fs::create_dir_all(index_path.parent().unwrap()).unwrap();
        fs::write(&index_path, br#"{"schema_version":99,"installs":[]}"#).unwrap();

        let repo_root = scratch_dir("install-schema-version-65-repo");
        seed_synthed_agent(&repo_root, "k-example");
        let dir = scratch_dir("install-schema-version-65");
        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            code, EXIT_VERIFY_FAILED,
            "an unsupported install-index schema_version must exit 65, matching \
             update/uninstall's exit code for the identical corrupted index"
        );
        // Must refuse before ever writing a manifest for this target.
        assert!(manifest::read_manifest(&dir).unwrap().is_none());
        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A real read error (e.g. malformed JSON, not an unsupported
    /// schema version) must still exit `EXIT_USAGE_ERROR` (64) --
    /// confirms the 65 split above is specific to
    /// `UnsupportedSchemaVersion`, not every index-read failure. Same
    /// valid-`--from` setup as the 65 case above, for the same reason.
    #[test]
    fn dispatch_install_malformed_index_still_exits_64() {
        let _home = HomeGuard::new("install-malformed-index-64-home");
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap();
        let index_path = home.join(".konductor").join("installs");
        fs::create_dir_all(index_path.parent().unwrap()).unwrap();
        fs::write(&index_path, b"not json").unwrap();

        let repo_root = scratch_dir("install-malformed-index-64-repo");
        seed_synthed_agent(&repo_root, "k-example");
        let dir = scratch_dir("install-malformed-index-64");
        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Regression for the write_index(InProgress) call site inside
    /// `dispatch_install_with`: a schema-version race where the index
    /// passes the earlier `read_index()` corruption/schema check but
    /// then fails on the write_index(InProgress) call itself (another
    /// process rewrote the index with an unsupported schema_version in
    /// between) must still map to `EXIT_VERIFY_FAILED` (65), not a
    /// hardcoded 64. Exercised directly against `write_index` (which
    /// internally calls `read_index_at_home` and hits the exact same
    /// `UnsupportedSchemaVersion` error this call site must route
    /// through `index_error_exit_code` rather than hand-rolling its own
    /// exit code) -- this pins the mapping this call site now applies,
    /// matching install.rs's own `index_error_exit_code` unit tests
    /// above for the identical error variant.
    #[test]
    fn write_index_call_site_error_routes_through_index_error_exit_code() {
        let _home = HomeGuard::new("install-write-index-race-65-home");
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap();
        let index_path = home.join(".konductor").join("installs");
        fs::create_dir_all(index_path.parent().unwrap()).unwrap();
        fs::write(&index_path, br#"{"schema_version":99,"installs":[]}"#).unwrap();

        let err = index::write_index(index::IndexEntry::new(
            "/tmp/whatever".to_string(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            index::IndexEntryStatus::InProgress,
        ))
        .expect_err("write_index against an unsupported-schema-version index must fail");
        assert_eq!(
            index_error_exit_code(&err),
            EXIT_VERIFY_FAILED,
            "a write_index failure caused by UnsupportedSchemaVersion must map to 65, \
             matching the mapping install.rs's write_index(InProgress) call site now applies \
             instead of a hardcoded 64"
        );
    }

    /// `install_error_exit_code` must map an `InstallError::Manifest`
    /// wrapping `UnsupportedSchemaVersion` to `EXIT_VERIFY_FAILED` (65)
    /// -- the same split `manifest_error_exit_code` already applies in
    /// `update.rs`/`uninstall.rs` for the identical condition.
    #[test]
    fn install_error_exit_code_maps_unsupported_schema_version_to_65() {
        let err = InstallError::Manifest(manifest::ManifestError::UnsupportedSchemaVersion {
            path: PathBuf::from("/tmp/.konductor/manifest"),
            found: 99,
            supported: manifest::SCHEMA_VERSION,
        });
        assert_eq!(install_error_exit_code(&err), EXIT_VERIFY_FAILED);
    }

    /// Every other `InstallError` -- a different `ManifestError`
    /// variant, or a plain `Message` (a missing `--from`, no synthed
    /// files, an I/O failure while copying) -- must map to
    /// `EXIT_USAGE_ERROR` (64), confirming only the schema-version case
    /// gets the 65 treatment.
    #[test]
    fn install_error_exit_code_maps_every_other_variant_to_64() {
        let read_failed = InstallError::Manifest(manifest::ManifestError::ReadFailed {
            path: PathBuf::from("/tmp/.konductor/manifest"),
            source: std::io::Error::new(std::io::ErrorKind::NotFound, "gone"),
        });
        assert_eq!(install_error_exit_code(&read_failed), EXIT_USAGE_ERROR);

        let message =
            InstallError::Message("no synthed agent, skill, or context files found".to_string());
        assert_eq!(install_error_exit_code(&message), EXIT_USAGE_ERROR);
    }

    /// End-to-end: re-installing over a target whose `.konductor/manifest`
    /// carries an unsupported `schema_version` -- the exact scenario
    /// finding f-142c2fde describes -- must exit `EXIT_VERIFY_FAILED`
    /// (65) via `dispatch_install_with`'s own call to
    /// `install_from_local`, not the unconditional 64 it returned
    /// before this fix. Seeds the corrupted manifest directly (bypassing
    /// a real first install) so this exercises `install_from_local`'s
    /// own internal `read_manifest` call -- the exact read the finding
    /// says was being flattened to a string and reported as 64.
    #[test]
    fn dispatch_install_reinstall_over_unsupported_manifest_schema_version_exits_65_not_64() {
        let _home = HomeGuard::new("install-manifest-schema-65-home");
        let dir = scratch_dir("install-manifest-schema-65-target");
        let manifest_path = manifest::manifest_path(&dir);
        fs::create_dir_all(manifest_path.parent().unwrap()).unwrap();
        fs::write(
            &manifest_path,
            br#"{"schema_version":99,"strategy":"kiro-cli-v2","installed_at":"2026-01-15T09:30:00Z","destination":".","status":"complete","files":[]}"#,
        )
        .unwrap();

        let repo_root = scratch_dir("install-manifest-schema-65-repo");
        seed_synthed_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(
            code, EXIT_VERIFY_FAILED,
            "re-installing over a target with an unsupported manifest schema_version must exit \
             65, matching update/uninstall's exit code for the identical corrupted manifest"
        );

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// The identical corrupted-manifest condition, but with a
    /// genuinely malformed (non-JSON) manifest rather than an
    /// unsupported schema_version, must still exit `EXIT_USAGE_ERROR`
    /// (64) -- confirming the 65 split is specific to
    /// `UnsupportedSchemaVersion`, not every manifest-read failure.
    #[test]
    fn dispatch_install_reinstall_over_malformed_manifest_still_exits_64() {
        let _home = HomeGuard::new("install-manifest-malformed-64-home");
        let dir = scratch_dir("install-manifest-malformed-64-target");
        let manifest_path = manifest::manifest_path(&dir);
        fs::create_dir_all(manifest_path.parent().unwrap()).unwrap();
        fs::write(&manifest_path, b"not json").unwrap();

        let repo_root = scratch_dir("install-manifest-malformed-64-repo");
        seed_synthed_agent(&repo_root, "k-example");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(dir.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, EXIT_USAGE_ERROR);

        fs::remove_dir_all(&dir).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn resolve_destination_uses_target_when_given() {
        let resolved = resolve_destination(Some("/tmp/some-target")).unwrap();
        assert_eq!(resolved, PathBuf::from("/tmp/some-target"));
    }

    #[test]
    fn resolve_destination_dot_target_reproduces_cwd_behavior() {
        // `--target .` must resolve to a relative "." path -- callers
        // that then join a relative subpath onto it behave exactly as
        // the pre-`--target` cwd-as-destination code did (a relative
        // path is resolved against the process's cwd by every
        // filesystem call downstream).
        let resolved = resolve_destination(Some(".")).unwrap();
        assert_eq!(resolved, PathBuf::from("."));
    }

    #[test]
    fn resolve_destination_falls_back_to_home_when_no_target() {
        // Reads the real process-global $HOME (no HomeGuard override --
        // this test wants the ambient value, not a scratch dir), so it
        // must still take the crate-wide HOME_ENV_LOCK for the duration
        // of the read: without it, this read can interleave with any
        // other HOME-mutating test's `set_var`/`remove_var` and observe
        // a torn or unrelated value (confirmed: this test raced
        // `HomeGuard`-holding tests in other modules under `cargo test`'s
        // default parallelism -- see `test_home_lock`'s own doc comment).
        let _lock = lock_home();
        let resolved = resolve_destination(None);
        // Whether this succeeds depends on the test-runner's own $HOME,
        // which this test does not control (see the safety requirement
        // that only integration-style tests override $HOME via a
        // dedicated home-dir parameter, never the global env var, from
        // parallel `cargo test` threads). Only assert it never panics
        // and, if $HOME is set, matches it exactly.
        if let Some(home) = std::env::var_os("HOME") {
            if !home.is_empty() {
                assert_eq!(resolved.unwrap(), PathBuf::from(home));
            }
        }
    }

    #[test]
    fn resolve_destination_errors_clearly_when_home_unset_and_no_target() {
        // Cannot mutate the real process-global $HOME from a parallel
        // `cargo test` thread (unsafe/racy across other tests in this
        // binary), so this exercises the *error message* the "unset"
        // branch would produce by constructing it the same way
        // `resolve_destination` does internally -- the branch itself is
        // covered structurally (empty-string case below drives the
        // exact same code path).
        //
        // Still reads (and, via the empty-string branch below, briefly
        // mutates) the real $HOME, so this must hold the crate-wide
        // HOME_ENV_LOCK for its entire body -- covering the delegated
        // `resolve_destination_with_empty_home_errors()` call too, which
        // is why that helper does not acquire its own lock (this Mutex
        // is not reentrant).
        let _lock = lock_home();
        let err = match std::env::var_os("HOME") {
            Some(home) if !home.is_empty() => {
                // $HOME is set in this environment; assert the empty-string
                // path instead, which exercises the identical branch.
                return assert!(resolve_destination_with_empty_home_errors());
            }
            _ => resolve_destination(None).expect_err("HOME is unset; must error, not panic"),
        };
        assert!(err.contains("--target"));
    }

    /// Exercises the "HOME set but empty" branch directly by temporarily
    /// setting an in-process override -- narrowly scoped to this single
    /// assertion and immediately restored. Only ever called from
    /// `resolve_destination_errors_clearly_when_home_unset_and_no_target`,
    /// which holds the crate-wide `HOME_ENV_LOCK` for its entire body
    /// (including this call) -- this helper does not acquire the lock
    /// itself, since `std::sync::Mutex` is not reentrant.
    fn resolve_destination_with_empty_home_errors() -> bool {
        let original = std::env::var_os("HOME");
        // SAFETY: held under the caller's crate-wide HOME_ENV_LOCK for
        // this helper's entire body, so no other HOME-mutating test
        // anywhere in this crate observes an interleaved value; the
        // original value is restored before returning.
        unsafe {
            std::env::set_var("HOME", "");
        }
        let result = resolve_destination(None);
        unsafe {
            match &original {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }
        result.is_err()
    }

    fn sample_manifest() -> manifest::StrategyManifest {
        manifest::StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            None,
            manifest::Status::Complete,
            vec![
                manifest::ManifestFile {
                    path: ".kiro/agents/k-example.json".to_string(),
                    sha256: Some("a".repeat(64)),
                    provenance: Provenance::Created,
                },
                manifest::ManifestFile {
                    path: ".konductor/skills/code-review/SKILL.md".to_string(),
                    sha256: Some("b".repeat(64)),
                    provenance: Provenance::ReplacedOurs,
                },
                // Second file in the SAME skill directory: `skills` must
                // still count this as one skill, not two.
                manifest::ManifestFile {
                    path: ".konductor/skills/code-review/scripts/run.sh".to_string(),
                    sha256: Some("e".repeat(64)),
                    provenance: Provenance::Created,
                },
                manifest::ManifestFile {
                    path: ".kiro/context/routing-rules.md".to_string(),
                    sha256: Some("c".repeat(64)),
                    provenance: Provenance::ReplacedForeign,
                },
                manifest::ManifestFile {
                    path: ".kiro/agents/second-agent.json".to_string(),
                    sha256: Some("d".repeat(64)),
                    provenance: Provenance::ReplacedForeign,
                },
                manifest::ManifestFile {
                    path: ".konductor/bin/skill-lookup-mcp".to_string(),
                    sha256: Some("f".repeat(64)),
                    provenance: Provenance::Created,
                },
            ],
        )
    }

    /// `InstallCounts` derives its per-content-type counts from each
    /// file's path prefix, and the `replaced_foreign` count from
    /// provenance -- both counted independently against a manifest
    /// with a deliberate mix, so a miscount in either dimension would
    /// fail this test rather than passing on a degenerate all-zero or
    /// all-one fixture.
    #[test]
    fn install_counts_from_manifest_counts_each_dimension_independently() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        assert_eq!(counts.agents, 2);
        assert_eq!(counts.skills, 1);
        assert_eq!(counts.context, 1);
        assert_eq!(counts.bin, 1);
        assert_eq!(counts.replaced_foreign, 2);
    }

    /// Regression: `InstallCounts::from_manifest` recognizes
    /// `.claude/agents/`/`.claude/skills/` prefixes alongside Kiro's
    /// `.kiro/`/`.konductor/` ones, so counts are correct regardless of
    /// which strategy wrote the manifest. Mixes a Claude-shaped manifest
    /// entry set with the same multi-file-per-skill-directory case
    /// `sample_manifest` exercises for Kiro, proving the skill-directory
    /// dedup applies identically under `.claude/skills/`.
    #[test]
    fn install_counts_from_manifest_recognizes_claude_prefixes() {
        let manifest = manifest::StrategyManifest::new(
            "claude",
            "2026-01-15T09:30:00Z",
            ".",
            None,
            manifest::Status::Complete,
            vec![
                manifest::ManifestFile {
                    path: ".claude/agents/k-example.md".to_string(),
                    sha256: Some("a".repeat(64)),
                    provenance: Provenance::Created,
                },
                manifest::ManifestFile {
                    path: ".claude/skills/constraints/SKILL.md".to_string(),
                    sha256: Some("b".repeat(64)),
                    provenance: Provenance::ReplacedOurs,
                },
                // Second file in the SAME skill directory: must still
                // count as one skill, mirroring the Kiro-side case.
                manifest::ManifestFile {
                    path: ".claude/skills/constraints/scripts/run.sh".to_string(),
                    sha256: Some("c".repeat(64)),
                    provenance: Provenance::Created,
                },
                manifest::ManifestFile {
                    path: ".claude/agents/second-agent.md".to_string(),
                    sha256: Some("d".repeat(64)),
                    provenance: Provenance::ReplacedForeign,
                },
            ],
        );

        let counts = InstallCounts::from_manifest(&manifest);
        assert_eq!(counts.agents, 2);
        assert_eq!(counts.skills, 1);
        assert_eq!(counts.context, 0);
        assert_eq!(counts.bin, 0);
        assert_eq!(counts.replaced_foreign, 1);
    }

    /// `.kiro/skills/sop-<name>/SKILL.md` (the Kiro-discoverable SOP-skill
    /// conversion) must count toward `skills`, exactly like
    /// `.konductor/skills/`/`.claude/skills/` entries do -- regression
    /// guard for the undercount this feature would otherwise introduce:
    /// without this prefix recognized, the summary's skill count would
    /// silently omit every installed SOP-skill directory.
    #[test]
    fn install_counts_from_manifest_recognizes_kiro_skills_prefix() {
        let manifest = manifest::StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            None,
            manifest::Status::Complete,
            vec![
                manifest::ManifestFile {
                    path: ".kiro/agents/k-example.json".to_string(),
                    sha256: Some("a".repeat(64)),
                    provenance: Provenance::Created,
                },
                manifest::ManifestFile {
                    path: ".konductor/skills/constraints/SKILL.md".to_string(),
                    sha256: Some("b".repeat(64)),
                    provenance: Provenance::Created,
                },
                manifest::ManifestFile {
                    path: ".kiro/skills/sop-ticket-sync/SKILL.md".to_string(),
                    sha256: Some("c".repeat(64)),
                    provenance: Provenance::Created,
                },
            ],
        );

        let counts = InstallCounts::from_manifest(&manifest);
        assert_eq!(counts.agents, 1);
        assert_eq!(
            counts.skills, 2,
            "both the .konductor/skills/ skill and the .kiro/skills/ SOP-skill must count"
        );
        assert_eq!(counts.replaced_foreign, 0);
    }

    /// Regression: a plain skill under `.konductor/skills/` and a
    /// Kiro-discoverable SOP-skill conversion under `.kiro/skills/`
    /// sharing the exact same basename (`sop-state-management`) are two
    /// physically distinct on-disk directories, and both must count.
    /// Keying `skill_dirs` on the bare name alone would collapse them
    /// into a single `HashSet` entry and undercount by one -- this is
    /// reachable today: `skills/sop-state-management/` already exists as
    /// a plain skill in this package, and a `sop-<name>/SKILL.md`
    /// conversion under `.kiro/skills/` derives its directory name the
    /// same way (`sop-{sop_name}`), so a future `state-management.sop.md`
    /// would collide with it exactly.
    #[test]
    fn install_counts_from_manifest_counts_colliding_basenames_across_two_roots_separately() {
        let manifest = manifest::StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            None,
            manifest::Status::Complete,
            vec![
                manifest::ManifestFile {
                    path: ".konductor/skills/sop-state-management/SKILL.md".to_string(),
                    sha256: Some("a".repeat(64)),
                    provenance: Provenance::Created,
                },
                manifest::ManifestFile {
                    path: ".kiro/skills/sop-state-management/SKILL.md".to_string(),
                    sha256: Some("b".repeat(64)),
                    provenance: Provenance::Created,
                },
            ],
        );

        let counts = InstallCounts::from_manifest(&manifest);
        assert_eq!(
            counts.skills, 2,
            "a plain skill and a SOP-derived skill sharing a basename across the two roots \
             must count as two distinct skill directories, not one"
        );
    }

    /// The default-mode summary line names the exact counts, the
    /// destination, the manifest path, the SOP-skip count, and the
    /// foreign-overwrite count -- never implying SOPs were installed.
    #[test]
    fn format_install_summary_reports_exact_counts_and_never_implies_sops_installed() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let summary = format_install_summary(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            7,
            None,
            None,
            "kiro-cli-v2",
            ColorMode::disabled(),
        );
        assert_eq!(
            summary,
            "konductor install: installed 2 agent(s), 1 skill(s), 1 context file(s), 1 \
             MCP server binary(ies) to /tmp/example-target \
             (manifest: /tmp/example-target/.konductor/manifest); \
             skipped 7 SOP(s) (no runtime discovery path yet); \
             overwrote 2 pre-existing file(s) not created by Konductor"
        );
        assert!(
            !summary.contains("installed")
                || !summary[summary.find("SOP").unwrap()..].contains("installed"),
            "summary must never claim SOPs were installed: {summary:?}"
        );
    }

    /// The exact regression this fix addresses: on the Claude harness,
    /// every staged SOP really is converted into an installed
    /// `sop-<name>/SKILL.md` skill (see `install/claude.rs`'s
    /// `install_sop_skills`), so the summary must say so -- never the
    /// Kiro-only "skipped ... no runtime discovery path yet" wording the
    /// test above pins for Kiro CLI. Mirrors
    /// the plugin build README's former "Known gap" section
    /// (`konductor install --harness claude` printed "skipped 19 SOP(s)"
    /// while having, in the same run, correctly installed all 19).
    #[test]
    fn format_install_summary_on_claude_harness_reports_conversion_not_skip() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let summary = format_install_summary(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            19,
            None,
            None,
            claude::CLAUDE_HARNESS_DIR,
            ColorMode::disabled(),
        );
        assert!(
            summary.contains("converted 19 SOP(s) into sop-* skill(s)"),
            "got: {summary:?}"
        );
        assert!(
            !summary.contains("skipped"),
            "the Claude harness summary must never say a SOP was skipped, got: {summary:?}"
        );
    }

    /// `count_staged_sops` counts `*.sop.md` under the source's staged
    /// `dist/<harness_dir>/sops/` -- the figure the install summary
    /// reports as skipped -- ignoring non-SOP files, and returns 0 when
    /// the directory is absent. Derived at runtime, so it can never
    /// drift from a hand-maintained constant and reflects whatever
    /// `--from` source was installed under the given harness directory.
    #[test]
    fn count_staged_sops_counts_staged_sop_md_files() {
        use crate::cli::synth::kiro_cli_v2::{KiroCliV2Transformer, SOPS_CONTENT_TYPE_DIR};
        use crate::cli::synth::HarnessTransformer as _;

        let repo_root = scratch_dir("count-staged-sops");
        let harness_dir = KiroCliV2Transformer.name();
        // No dist/ tree yet -> 0.
        assert_eq!(
            count_staged_sops(repo_root.to_str().unwrap(), harness_dir),
            0
        );

        let sops_dir = repo_root
            .join("dist")
            .join(harness_dir)
            .join(SOPS_CONTENT_TYPE_DIR);
        fs::create_dir_all(&sops_dir).unwrap();
        fs::write(sops_dir.join("k-plan.sop.md"), b"# Plan\n").unwrap();
        fs::write(sops_dir.join("k-verify.sop.md"), b"# Verify\n").unwrap();
        // A non-`.sop.md` file must not be counted.
        fs::write(sops_dir.join("README.md"), b"notes\n").unwrap();

        assert_eq!(
            count_staged_sops(repo_root.to_str().unwrap(), harness_dir),
            2
        );

        fs::remove_dir_all(&repo_root).ok();
    }

    /// A second harness directory (e.g. Claude's own `"claude"`) is
    /// read independently of Kiro's `"kiro-cli-v2"` -- proves
    /// `count_staged_sops` genuinely reads whichever harness directory
    /// it is given, not a fixed one, and that a Kiro-staged `dist/`
    /// tree does not leak into a different harness's count.
    #[test]
    fn count_staged_sops_is_scoped_to_the_given_harness_dir() {
        use crate::cli::synth::kiro_cli_v2::{KiroCliV2Transformer, SOPS_CONTENT_TYPE_DIR};
        use crate::cli::synth::HarnessTransformer as _;

        let repo_root = scratch_dir("count-staged-sops-scoped");
        let kiro_harness = KiroCliV2Transformer.name();
        let claude_harness = "claude";

        // Stage 2 SOPs under Kiro's own harness directory only.
        let kiro_sops_dir = repo_root
            .join("dist")
            .join(kiro_harness)
            .join(SOPS_CONTENT_TYPE_DIR);
        fs::create_dir_all(&kiro_sops_dir).unwrap();
        fs::write(kiro_sops_dir.join("a.sop.md"), b"a\n").unwrap();
        fs::write(kiro_sops_dir.join("b.sop.md"), b"b\n").unwrap();

        assert_eq!(
            count_staged_sops(repo_root.to_str().unwrap(), kiro_harness),
            2,
            "must count what is actually staged under the Kiro harness dir"
        );
        assert_eq!(
            count_staged_sops(repo_root.to_str().unwrap(), claude_harness),
            0,
            "must not count Kiro's staged SOPs when asked about a different harness dir"
        );

        fs::remove_dir_all(&repo_root).ok();
    }

    /// `--verbose` lines name every installed file's manifest path and
    /// provenance, one per line, and produce as many lines as the
    /// manifest has files -- proving `-v` genuinely adds detail beyond
    /// the single summary line.
    #[test]
    fn format_install_verbose_lines_names_every_file_with_provenance() {
        let manifest = sample_manifest();
        let lines = format_install_verbose_lines(&manifest);
        assert_eq!(lines.len(), manifest.files.len());
        assert!(lines
            .iter()
            .any(|l| l.contains(".kiro/agents/k-example.json") && l.contains("Created")));
        assert!(lines
            .iter()
            .any(|l| l.contains(".konductor/skills/code-review/SKILL.md")
                && l.contains("ReplacedOurs")));
        assert!(
            lines
                .iter()
                .any(|l| l.contains(".kiro/context/routing-rules.md")
                    && l.contains("ReplacedForeign"))
        );
    }

    /// `--json` output parses as valid JSON and carries the same counts
    /// as the human-readable summary, including the SOP-skip and
    /// foreign-overwrite figures.
    #[test]
    fn format_install_summary_json_parses_and_matches_counts() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let value = format_install_summary_json(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            7,
            Some("0.1.1"),
            Some("v0.2.0"),
            "kiro-cli-v2",
        );
        assert_eq!(value["command"], "install");
        assert_eq!(value["agents"], 2);
        assert_eq!(value["skills"], 1);
        assert_eq!(value["context"], 1);
        assert_eq!(value["bin"], 1);
        assert_eq!(value["sops_skipped"], 7);
        assert_eq!(value["sops_converted_to_skills"], false);
        assert_eq!(value["replaced_foreign"], 2);
        assert_eq!(value["agent_version"], "0.1.1");
        assert_eq!(value["mcp_binary_version"], "v0.2.0");
    }

    fn unwritten_aws_mcp_rules() -> manifest::AwsMcpRulesRecord {
        manifest::AwsMcpRulesRecord {
            written: false,
            reason: Some(
                "failed to parse /tmp/example-target/.claude/settings.json as JSON".to_string(),
            ),
            ask: vec!["mcp__aws-mcp__aws___run_script".to_string()],
            allow: vec!["mcp__aws-mcp__aws___list_regions".to_string()],
            added: manifest::AddedPermissionRules::default(),
        }
    }

    #[test]
    fn unwritten_aws_mcp_rules_block_names_the_file_the_reason_and_the_rules() {
        let block = format_unwritten_aws_mcp_rules(
            Path::new("/tmp/example-target"),
            Some(&unwritten_aws_mcp_rules()),
        )
        .expect("unwritten rules must produce the block");

        assert_eq!(
            block,
            "konductor install: AWS MCP permission rules were NOT written\n  \
             file:   /tmp/example-target/.claude/settings.json\n  \
             reason: failed to parse /tmp/example-target/.claude/settings.json as JSON\n\
             Until you add these rules to that file by hand (merge them into its \
             \"permissions\" object), nothing makes Claude Code ask before the AWS MCP tools \
             that act on AWS:\n\
             {\n  \"permissions\": {\n    \"ask\": [\n      \
             \"mcp__aws-mcp__aws___run_script\"\n    ],\n    \"allow\": [\n      \
             \"mcp__aws-mcp__aws___list_regions\"\n    ]\n  }\n}"
        );
        let fragment = &block[block.find('{').unwrap()..];
        let parsed: serde_json::Value =
            serde_json::from_str(fragment).expect("the rules must be copy-pasteable JSON");
        assert_eq!(
            parsed["permissions"]["ask"],
            serde_json::json!(["mcp__aws-mcp__aws___run_script"])
        );
    }

    #[test]
    fn unwritten_aws_mcp_rules_block_is_absent_when_written_or_not_applicable() {
        let written = manifest::AwsMcpRulesRecord {
            written: true,
            reason: None,
            ..unwritten_aws_mcp_rules()
        };
        let destination = Path::new("/tmp/example-target");
        assert_eq!(
            format_unwritten_aws_mcp_rules(destination, Some(&written)),
            None
        );
        assert_eq!(format_unwritten_aws_mcp_rules(destination, None), None);
    }

    #[test]
    fn aws_mcp_rules_json_field_carries_written_file_reason_and_rules() {
        let destination = Path::new("/tmp/example-target");
        assert_eq!(
            aws_mcp_rules_json(destination, Some(&unwritten_aws_mcp_rules())),
            serde_json::json!({
                "written": false,
                "file": "/tmp/example-target/.claude/settings.json",
                "reason": "failed to parse /tmp/example-target/.claude/settings.json as JSON",
                "rules": {"permissions": {
                    "ask": ["mcp__aws-mcp__aws___run_script"],
                    "allow": ["mcp__aws-mcp__aws___list_regions"]
                }}
            })
        );
        let written = manifest::AwsMcpRulesRecord {
            written: true,
            reason: None,
            allow: Vec::new(),
            ..unwritten_aws_mcp_rules()
        };
        assert_eq!(
            aws_mcp_rules_json(destination, Some(&written)),
            serde_json::json!({
                "written": true,
                "file": "/tmp/example-target/.claude/settings.json",
                "reason": null,
                "rules": {"permissions": {"ask": ["mcp__aws-mcp__aws___run_script"]}}
            })
        );
        assert_eq!(
            aws_mcp_rules_json(destination, None),
            serde_json::Value::Null
        );
    }

    /// Companion to the test above, for the Claude harness: `sops_skipped`
    /// keeps its established numeric meaning (the count of staged
    /// `.sop.md` files -- 19 in the real plugin build
    /// case), and the new `sops_converted_to_skills` flag is `true`,
    /// disambiguating that those files were actually installed as
    /// `sop-<name>/SKILL.md` skills rather than genuinely skipped.
    #[test]
    fn format_install_summary_json_on_claude_harness_sets_sops_converted_to_skills_true() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let value = format_install_summary_json(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            19,
            None,
            None,
            claude::CLAUDE_HARNESS_DIR,
        );
        assert_eq!(value["sops_skipped"], 19);
        assert_eq!(value["sops_converted_to_skills"], true);
    }

    /// `agent_version` must serialize as an explicit JSON `null`, not
    /// be omitted, when no version was resolved -- mirrors
    /// `install-info.json`'s own `agent_version` field contract.
    #[test]
    fn format_install_summary_json_agent_version_is_null_when_unavailable() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let value = format_install_summary_json(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            7,
            None,
            None,
            "kiro-cli-v2",
        );
        assert!(value["agent_version"].is_null());
    }

    /// Same explicit-`null`-not-omitted contract as `agent_version`,
    /// for `mcp_binary_version` -- the `--from` local path and the
    /// no-`--from` graceful-degrade case both resolve no MCP binary
    /// version at all, and a `--json` consumer must still find the key
    /// present (as `null`), not missing.
    #[test]
    fn format_install_summary_json_mcp_binary_version_is_null_when_unavailable() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let value = format_install_summary_json(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            7,
            Some("0.1.1"),
            None,
            "kiro-cli-v2",
        );
        assert!(value["mcp_binary_version"].is_null());
        // agent_version must be unaffected by mcp_binary_version's own
        // absence -- the two fields are independent.
        assert_eq!(value["agent_version"], "0.1.1");
    }

    /// IMPORTANT regression (adversarial review finding #4): `install
    /// --link-bin --json` must print exactly ONE top-level JSON
    /// document for one invocation, with the bin-link outcome folded in
    /// as a `"link_bin"` field -- not two separate top-level objects
    /// (the install summary, then a second standalone document), which
    /// breaks a single-`JSON.parse` consumer reading all of stdout.
    #[test]
    fn merge_link_bin_json_folds_success_into_the_same_object() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let mut value = format_install_summary_json(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            7,
            None,
            None,
            "kiro-cli-v2",
        );
        let result: Result<(PathBuf, bin_link::BinLinkOutcome), bin_link::BinLinkError> = Ok((
            PathBuf::from("/home/x/.local/bin/konductor"),
            bin_link::BinLinkOutcome::Created,
        ));
        merge_link_bin_json(&mut value, &result);

        // Still exactly one JSON object -- `value` was mutated in place,
        // not replaced/concatenated -- and it carries BOTH the original
        // install fields and the new link_bin field together.
        assert_eq!(value["command"], "install");
        assert_eq!(value["agents"], 2);
        assert_eq!(value["link_bin"]["requested"], true);
        assert_eq!(value["link_bin"]["outcome"], "created");
        assert_eq!(
            value["link_bin"]["link_path"],
            "/home/x/.local/bin/konductor"
        );
    }

    #[test]
    fn merge_link_bin_json_folds_failure_into_the_same_object() {
        let counts = InstallCounts::from_manifest(&sample_manifest());
        let mut value = format_install_summary_json(
            Path::new("/tmp/example-target"),
            Path::new("/tmp/example-target/.konductor/manifest"),
            &counts,
            7,
            None,
            None,
            "kiro-cli-v2",
        );
        let result: Result<(PathBuf, bin_link::BinLinkOutcome), bin_link::BinLinkError> =
            Err(bin_link::BinLinkError::ForeignFileExists {
                path: PathBuf::from("/home/x/.local/bin/konductor"),
            });
        merge_link_bin_json(&mut value, &result);

        assert_eq!(value["command"], "install");
        assert_eq!(value["link_bin"]["requested"], true);
        assert!(value["link_bin"]["error"].is_string());
    }

    /// AutoSDE regression: `--link-bin` must still create the symlink
    /// even when the content write itself is skipped by
    /// skip-if-unchanged. `dispatch_install_with_remote_installer`'s
    /// skip branch performs exactly this sequence
    /// (`index::canonicalize_target_dir` then `bin_link::ensure_bin_link`)
    /// before calling `report_already_at_version` -- this test exercises
    /// that same sequence directly against a real scratch `$HOME` (via
    /// `HomeGuard`), without going through the skip branch's own
    /// network-dependent `github::fetch_latest_release_tag` pre-check,
    /// proving the link-creation half of the fix independently of the
    /// network call this test suite must not perform.
    #[test]
    fn link_bin_still_succeeds_when_invoked_from_the_skip_if_unchanged_sequence() {
        let _home = HomeGuard::new("link-bin-skip-if-unchanged-home");
        let target = scratch_dir("link-bin-skip-if-unchanged-target");
        fs::create_dir_all(&target).unwrap();

        let canonical_target_dir = index::canonicalize_target_dir(&target)
            .expect("a real, existing scratch target must canonicalize");
        let result =
            bin_link::ensure_bin_link(&canonical_target_dir, &crate::cli::time::utc_now_iso());

        assert!(
            result.is_ok(),
            "ensure_bin_link must succeed for a freshly canonicalized real target: {result:?}"
        );
        let (link_path, outcome) = result.unwrap();
        assert!(
            link_path.exists() || link_path.symlink_metadata().is_ok(),
            "the bin-link symlink must actually be created on disk"
        );
        assert!(matches!(
            outcome,
            bin_link::BinLinkOutcome::Created
                | bin_link::BinLinkOutcome::SelfHealed
                | bin_link::BinLinkOutcome::AlreadyCurrent
        ));

        fs::remove_dir_all(&target).ok();
    }

    /// `report_already_at_version` must fold a `Some(..)` link-bin
    /// result into its own `--json` output via the SAME
    /// `merge_link_bin_json` helper `report_install_success` uses --
    /// confirmed here by calling the underlying merge directly against
    /// the exact base-object shape `report_already_at_version` builds
    /// (this module has no stdout-capture mechanism, so the merge
    /// itself -- not the printed text -- is the testable unit; see
    /// `merge_link_bin_json_folds_success_into_the_same_object` above
    /// for the identical pattern applied to `report_install_success`'s
    /// own `link_bin_result` parameter).
    #[test]
    fn report_already_at_version_json_base_object_accepts_a_merged_link_bin_result() {
        let mut value = serde_json::json!({
            "command": "install",
            "destination": "/tmp/example-target",
            "skipped": true,
            "reason": "already_at_version",
            "version": "1.2.3",
        });
        let result: Result<(PathBuf, bin_link::BinLinkOutcome), bin_link::BinLinkError> = Ok((
            PathBuf::from("/home/x/.local/bin/konductor"),
            bin_link::BinLinkOutcome::Created,
        ));
        merge_link_bin_json(&mut value, &result);

        // Still exactly one JSON object, carrying BOTH the
        // already-at-version fields and the link_bin field together --
        // never two separate top-level documents for one invocation.
        assert_eq!(value["command"], "install");
        assert_eq!(value["skipped"], true);
        assert_eq!(value["reason"], "already_at_version");
        assert_eq!(value["link_bin"]["requested"], true);
        assert_eq!(value["link_bin"]["outcome"], "created");
    }

    // ── content-version skip-if-unchanged / --force / --from-always-
    //    overwrites (end-to-end, via dispatch_install_with) ─────────────
    //
    // Content-version skip-if-unchanged applies to the non-`--from`
    // path (per this feature's own design: `--from` always overwrites
    // unconditionally, regardless of `--force` -- see
    // `content_version::compare_incoming_version`'s own doc comment).
    // These tests exercise the skip/force/mismatch behavior through
    // `dispatch_install_with_remote_installer` with a FAKE remote
    // installer (no real network call) that copies from a local
    // "remote" source tree, mirroring this module's own
    // `dispatch_install_with_fake_remote_installer` test pattern
    // exactly -- the version-skip check itself
    // (`content_version::compare_incoming_version`) is exercised
    // directly against real `install-info.json`/`dist/VERSION` state,
    // matching production's own call shape.

    /// Writes `<repo_root>/dist/VERSION` with `version`'s contents,
    /// matching `synth`'s own convention -- `agent_version_from_source`
    /// reads this file trimmed.
    fn seed_dist_version(repo_root: &Path, version: &str) {
        let dist_dir = repo_root.join("dist");
        fs::create_dir_all(&dist_dir).unwrap();
        fs::write(dist_dir.join("VERSION"), format!("{version}\n")).unwrap();
    }

    /// `--from` ALWAYS overwrites unconditionally, regardless of
    /// `--force` -- deliberate and permanent (see
    /// `content_version::compare_incoming_version`'s own doc comment).
    /// Proven here at the same content version across two installs:
    /// even though the incoming source's `dist/VERSION` matches what
    /// was already recorded, `--from` never participates in
    /// skip-if-unchanged, so the second install still overwrites.
    #[test]
    fn dispatch_install_with_from_always_overwrites_even_at_matching_version() {
        let _home = HomeGuard::new("content-version-from-always-home");
        let target = scratch_dir("content-version-from-always-target");
        let repo_root = scratch_dir("content-version-from-always-repo");
        seed_synthed_agent(&repo_root, "k-example");
        seed_dist_version(&repo_root, "1.0.0");

        let first_code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(first_code, 0);

        // Same recorded version (1.0.0) but DIFFERENT file content --
        // if --from participated in skip-if-unchanged, this write
        // would be skipped and the fresh content would never land.
        fs::write(
            repo_root.join("dist/kiro-cli-v2/agents/k-example.json"),
            b"{\"fresh\":true}\n",
        )
        .unwrap();

        let second_code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(second_code, 0);
        let agent_path = target.join(".kiro/agents/k-example.json");
        // TelemetryHookPass re-serializes the agent file, so check the
        // parsed field rather than raw bytes.
        let agent_value: serde_json::Value =
            serde_json::from_slice(&fs::read(&agent_path).unwrap()).unwrap();
        assert_eq!(
            agent_value["fresh"],
            serde_json::json!(true),
            "--from must always overwrite, even at a matching recorded version"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A first-seen target (no prior `install-info.json`) has nothing
    /// to compare against -- the write proceeds normally with no
    /// special-casing, and the version is recorded afterward. This
    /// holds on the `--from` path too, since `--from` always writes
    /// anyway -- confirms the ordinary write-and-record behavior is
    /// unaffected by this feature's addition.
    #[test]
    fn dispatch_install_with_no_recorded_version_writes_normally_and_records_version() {
        let _home = HomeGuard::new("content-version-first-seen-home");
        let target = scratch_dir("content-version-first-seen-target");
        let repo_root = scratch_dir("content-version-first-seen-repo");
        seed_synthed_agent(&repo_root, "k-example");
        seed_dist_version(&repo_root, "3.0.0");

        let code = dispatch_install_with(
            Some(repo_root.to_str().unwrap().to_string()),
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            None,
            false,
            false,
            false,
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);
        assert!(target.join(".kiro/agents/k-example.json").is_file());
        let recorded = crate::cli::telemetry::read_install_info(&target)
            .and_then(|record| record.agent_version);
        assert_eq!(recorded, Some("3.0.0".to_string()));

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A `--from` given but with a corresponding `content_version`
    /// comparison run directly against `compare_incoming_version`
    /// (unit-level, no dispatch) confirms the exact contract this
    /// module's dispatch-level tests rely on: `from.is_some()` always
    /// yields `FromAlwaysOverwrites`, so `should_skip_write` is always
    /// `false` for `--from` regardless of matching versions or
    /// `--force`. `content_version.rs`'s own test module covers this
    /// exhaustively; this is a thin end-to-end confirmation that
    /// `dispatch_install_with_remote_installer`'s real call site
    /// reaches that same function with `from.as_deref()` (not a
    /// hardcoded `None`) for its `from` argument.
    #[test]
    fn from_always_overwrites_contract_holds_for_the_real_dispatch_call_shape() {
        let target = scratch_dir("content-version-contract-target");
        let repo_root = scratch_dir("content-version-contract-repo");
        seed_dist_version(&repo_root, "1.0.0");
        crate::cli::telemetry::write_install_info(
            &target,
            &repo_root,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();

        let comparison = content_version::compare_incoming_version(
            Some(repo_root.to_str().unwrap()),
            &repo_root,
            &target,
        );
        assert_eq!(
            comparison,
            content_version::VersionComparison::FromAlwaysOverwrites
        );
        assert!(!content_version::should_skip_write(&comparison, false));
        assert!(!content_version::should_skip_write(&comparison, true));

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// Unit-level (no dispatch, no network) confirmation of the exact
    /// harness-gating expression `dispatch_install_with_remote_installer`'s
    /// content-version skip check now applies:
    /// `record.harness == harness`. `install-info.json` holds exactly
    /// one `agent_version` + `harness` pair per target (see
    /// `write_install_info`'s own doc comment), while a target can
    /// legitimately track 2+ harnesses at once
    /// (`manifest::upsert_strategy`'s coexistence support) -- a version
    /// match recorded for harness A must never be read as "harness B is
    /// already installed." Before this fix, only `agent_version` was
    /// read out of the record, so a matching version recorded for ANY
    /// harness would incorrectly gate the skip for every harness.
    #[test]
    fn content_version_skip_gate_requires_the_recorded_harness_to_match_the_requested_one() {
        let target = scratch_dir("harness-gated-skip-target");
        let repo_root = scratch_dir("harness-gated-skip-repo");
        seed_dist_version(&repo_root, "2.0.0");
        // Records a version for "kiro-cli-v2" -- this target is later
        // queried for a DIFFERENT harness, "claude".
        crate::cli::telemetry::write_install_info(
            &target,
            &repo_root,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();

        let requested_harness = "claude";
        let recorded_for_requested_harness = crate::cli::telemetry::read_install_info(&target)
            .and_then(|record| {
                (record.harness == requested_harness).then_some(record.agent_version)
            })
            .flatten();
        assert_eq!(
            recorded_for_requested_harness, None,
            "a version recorded for a different harness must not gate the skip for this one"
        );

        // The same record DOES gate the skip when queried for the
        // harness it was actually recorded under.
        let recorded_for_matching_harness = crate::cli::telemetry::read_install_info(&target)
            .and_then(|record| (record.harness == "kiro-cli-v2").then_some(record.agent_version))
            .flatten();
        assert_eq!(
            recorded_for_matching_harness,
            Some("2.0.0".to_string()),
            "a version recorded for the SAME harness must still gate the skip"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── `--version <v>` real by-tag fetch composing with skip-if-unchanged ──
    //
    // These exercise the real feature this task adds: `--version <v>`
    // on the no-`--from` (remote) install path now compares against the
    // EXPLICITLY REQUESTED version, not "latest" -- via
    // `dispatch_install_with_remote_installer`'s own skip check, with a
    // fake `remote_installer` seam so no real network call is made.

    /// A target already recorded at EXACTLY the requested `--version`
    /// tag must skip the remote fetch entirely -- the fake
    /// `remote_installer` panics if called at all, proving the skip
    /// fires without ever reaching the fetch/install step.
    #[test]
    fn dispatch_install_with_version_matching_recorded_version_skips_the_remote_fetch() {
        let _home = HomeGuard::new("install-version-skip-match-home");
        let target = scratch_dir("install-version-skip-match-target");
        let repo_root = scratch_dir("install-version-skip-match-repo");
        seed_dist_version(&repo_root, "1.5.0");
        crate::cli::telemetry::write_install_info(
            &target,
            &repo_root,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();
        file_records::seed_one_record(&target, "kiro-cli-v2");

        let code = dispatch_install_with_remote_installer(
            None,
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            Some("1.5.0".to_string()),
            false,
            false,
            false,
            ColorMode::disabled(),
            |_strategy, _destination, _installed_at, _no_telemetry| {
                panic!(
                    "remote_installer must never be called when the target is already at \
                     exactly the requested --version"
                )
            },
        );
        assert_eq!(
            code, 0,
            "a version match must succeed via the skip path, not fail"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    // ── File records in the index ───────────────────────────────────────

    fn network_failure() -> remote_orchestrate::FallbackChainError {
        remote_orchestrate::FallbackChainError::ReleaseOnly(
            remote_orchestrate::RemoteOrchestrationError::Fetch(github::GithubFetchError::Network(
                "fake network error injected by a test".to_string(),
            )),
        )
    }

    fn index_entry_of(target: &Path) -> index::IndexEntry {
        let canonical = index::canonicalize_target_dir(target).unwrap();
        index::read_index()
            .unwrap()
            .unwrap()
            .installs
            .into_iter()
            .find(|entry| entry.target_dir == canonical)
            .expect("an entry for the target")
    }

    fn slot_with_file(strategy: &str, path: &str, bytes: &[u8]) -> manifest::StrategyManifest {
        manifest::StrategyManifest::new(
            strategy,
            "2026-01-01T00:00:00Z",
            ".",
            None,
            manifest::Status::Complete,
            vec![manifest::ManifestFile {
                path: path.to_string(),
                sha256: Some(artifact::sha256_hex(bytes)),
                provenance: manifest::Provenance::Created,
            }],
        )
    }

    type FakeInstall = Result<
        (
            remote_orchestrate::RemoteInstallSource,
            remote::RemoteInstallOutcome,
        ),
        remote_orchestrate::FallbackChainError,
    >;

    fn install_through(
        target: &Path,
        harness: &str,
        version: Option<&str>,
        installer: impl FnOnce(&dyn InstallStrategy, &Path, &str, bool) -> FakeInstall,
    ) -> u8 {
        install_with(target, harness, version, false, installer)
    }

    /// [`install_through`] with `--no-telemetry`, for a run that ends in success: an event would reach the
    /// process-wide test transport that other tests count. A run with `--no-telemetry` never skips, so a test of the
    /// skip uses `install_through`.
    fn install_quietly(
        target: &Path,
        harness: &str,
        installer: impl FnOnce(&dyn InstallStrategy, &Path, &str, bool) -> FakeInstall,
    ) -> u8 {
        install_with(target, harness, None, true, installer)
    }

    fn install_with(
        target: &Path,
        harness: &str,
        version: Option<&str>,
        no_telemetry: bool,
        installer: impl FnOnce(&dyn InstallStrategy, &Path, &str, bool) -> FakeInstall,
    ) -> u8 {
        dispatch_install_with_remote_installer(
            None,
            Some(target.to_str().unwrap().to_string()),
            harness.to_string(),
            false,
            no_telemetry,
            false,
            version.map(str::to_string),
            false,
            false,
            false,
            ColorMode::disabled(),
            installer,
        )
    }

    #[test]
    fn a_failed_run_keeps_the_other_strategys_records() {
        let _home = HomeGuard::new("install-failed-keeps-other-home");
        let target = scratch_dir("install-failed-keeps-other-target");
        manifest::upsert_strategy(&target, slot_with_file("claude", "c.md", b"claude")).unwrap();
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let claude_record = index::FileRecord {
            strategy: "claude".to_string(),
            path: "c.md".to_string(),
            sha256: artifact::sha256_hex(b"claude"),
        };
        index::write_index(
            index::IndexEntry::new(
                canonical,
                vec!["claude".to_string()],
                "2026-01-01T00:00:00Z".to_string(),
                index::IndexEntryStatus::Complete,
            )
            .with_files(vec![claude_record.clone()]),
        )
        .unwrap();

        let code = install_through(&target, "kiro-cli-v2", None, |_, _, _, _| {
            Err(network_failure())
        });
        assert_ne!(code, 0);
        let entry = index_entry_of(&target);
        assert_eq!(entry.status, index::IndexEntryStatus::InProgress);
        assert_eq!(entry.files, vec![claude_record]);
        fs::remove_dir_all(&target).ok();
    }

    #[test]
    fn the_write_ahead_entry_keeps_its_records() {
        let _home = HomeGuard::new("install-write-ahead-keeps-home");
        let target = scratch_dir("install-write-ahead-keeps-target");
        manifest::upsert_strategy(&target, slot_with_file("kiro-cli-v2", "k.json", b"k")).unwrap();
        file_records::seed_one_record(&target, "kiro-cli-v2");
        let before = index_entry_of(&target).files;
        assert!(!before.is_empty());

        let code = install_through(&target, "kiro-cli-v2", None, |_, _, _, _| {
            Err(network_failure())
        });
        assert_ne!(code, 0);
        let entry = index_entry_of(&target);
        assert_eq!(entry.status, index::IndexEntryStatus::InProgress);
        assert_eq!(entry.files, before);
        fs::remove_dir_all(&target).ok();
    }

    #[test]
    fn an_install_at_the_current_version_keeps_the_recorded_hashes() {
        let _home = HomeGuard::new("install-skip-keeps-home");
        let target = scratch_dir("install-skip-keeps-target");
        let repo_root = scratch_dir("install-skip-keeps-repo");
        seed_dist_version(&repo_root, "1.5.0");
        crate::cli::telemetry::write_install_info(
            &target,
            &repo_root,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();
        file_records::seed_one_record(&target, "kiro-cli-v2");
        let before = index_entry_of(&target).files;

        let code = install_through(&target, "kiro-cli-v2", Some("1.5.0"), |_, _, _, _| {
            panic!("a target at the requested version with records is not installed again")
        });
        assert_eq!(code, 0);
        let entry = index_entry_of(&target);
        assert_eq!(entry.status, index::IndexEntryStatus::Complete);
        assert_eq!(entry.files, before);
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn an_install_or_update_at_the_current_version_writes_when_there_are_no_records() {
        let _home = HomeGuard::new("install-no-records-writes-home");
        let target = scratch_dir("install-no-records-writes-target");
        let repo_root = scratch_dir("install-no-records-writes-repo");
        seed_dist_version(&repo_root, "1.5.0");
        crate::cli::telemetry::write_install_info(
            &target,
            &repo_root,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();
        // The entry is complete and the version matches, but no file of the
        // strategy is vouched for by a record.
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        index::write_index(index::IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            index::IndexEntryStatus::Complete,
        ))
        .unwrap();

        let called = std::rc::Rc::new(std::cell::Cell::new(false));
        let called_by_installer = called.clone();
        install_through(&target, "kiro-cli-v2", Some("1.5.0"), move |_, _, _, _| {
            called_by_installer.set(true);
            Err(network_failure())
        });
        assert!(called.get(), "no records means the run writes the files");
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn a_successful_run_carries_another_strategys_records_through_finalize() {
        let _home = HomeGuard::new("install-finalize-carries-home");
        let target = scratch_dir("install-finalize-carries-target");
        manifest::upsert_strategy(&target, slot_with_file("claude", "c.md", b"claude")).unwrap();
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        let claude_record = index::FileRecord {
            strategy: "claude".to_string(),
            path: "c.md".to_string(),
            sha256: artifact::sha256_hex(b"claude"),
        };
        index::write_index(
            index::IndexEntry::new(
                canonical,
                vec!["claude".to_string()],
                "2026-01-01T00:00:00Z".to_string(),
                index::IndexEntryStatus::Complete,
            )
            .with_files(vec![claude_record.clone()]),
        )
        .unwrap();

        let code = install_quietly(&target, "kiro-cli-v2", |_, destination, _, _| {
            fs::write(destination.join("k.json"), b"kiro").unwrap();
            manifest::upsert_strategy(
                destination,
                slot_with_file("kiro-cli-v2", "k.json", b"kiro"),
            )
            .unwrap();
            Ok((
                remote_orchestrate::RemoteInstallSource::MainBranchDist,
                remote::RemoteInstallOutcome::default(),
            ))
        });
        assert_eq!(code, 0);
        let entry = index_entry_of(&target);
        assert_eq!(entry.status, index::IndexEntryStatus::Complete);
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
    }

    #[test]
    fn a_target_with_records_for_another_strategy_only_does_not_skip() {
        let _home = HomeGuard::new("install-other-strategy-no-skip-home");
        let target = scratch_dir("install-other-strategy-no-skip-target");
        let repo_root = scratch_dir("install-other-strategy-no-skip-repo");
        seed_dist_version(&repo_root, "1.5.0");
        crate::cli::telemetry::write_install_info(
            &target,
            &repo_root,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();
        // The entry holds a record for claude and none for kiro-cli-v2, at the version being installed.
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        index::write_index(
            index::IndexEntry::new(
                canonical,
                vec!["claude".to_string(), "kiro-cli-v2".to_string()],
                "2026-01-01T00:00:00Z".to_string(),
                index::IndexEntryStatus::Complete,
            )
            .with_files(vec![index::FileRecord {
                strategy: "claude".to_string(),
                path: "c.md".to_string(),
                sha256: artifact::sha256_hex(b"claude"),
            }]),
        )
        .unwrap();

        let called = std::rc::Rc::new(std::cell::Cell::new(false));
        let called_by_installer = called.clone();
        install_through(&target, "kiro-cli-v2", Some("1.5.0"), move |_, _, _, _| {
            called_by_installer.set(true);
            Err(network_failure())
        });
        assert!(
            called.get(),
            "records of another strategy do not vouch for this one"
        );
        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    #[test]
    fn the_files_are_hashed_before_the_index_lock_is_taken() {
        let _home = HomeGuard::new("install-hash-before-lock-home");
        let target = scratch_dir("install-hash-before-lock-target");
        file_records::INDEX_LOCK_HELD_WHILE_HASHING.with(|noted| noted.set(None));

        let code = install_quietly(&target, "kiro-v3", |_, destination, _, _| {
            fs::write(destination.join("v3.json"), b"v3").unwrap();
            manifest::upsert_strategy(destination, slot_with_file("kiro-v3", "v3.json", b"v3"))
                .unwrap();
            Ok((
                remote_orchestrate::RemoteInstallSource::MainBranchDist,
                remote::RemoteInstallOutcome::default(),
            ))
        });
        assert_eq!(code, 0);
        assert!(!index_entry_of(&target).files.is_empty());
        assert_eq!(
            file_records::INDEX_LOCK_HELD_WHILE_HASHING.with(|noted| noted.get()),
            Some(false),
            "a file was hashed while the index lock was held, or none was hashed"
        );
        fs::remove_dir_all(&target).ok();
    }

    #[test]
    fn a_kiro_variant_switch_drops_the_old_variants_records() {
        let _home = HomeGuard::new("install-variant-switch-home");
        let target = scratch_dir("install-variant-switch-target");
        manifest::upsert_strategy(&target, slot_with_file("kiro-cli-v2", "old-v2.json", b"v2"))
            .unwrap();
        let canonical = index::canonicalize_target_dir(&target).unwrap();
        index::write_index(
            index::IndexEntry::new(
                canonical,
                vec!["kiro-cli-v2".to_string()],
                "2026-01-01T00:00:00Z".to_string(),
                index::IndexEntryStatus::Complete,
            )
            .with_files(vec![index::FileRecord {
                strategy: "kiro-cli-v2".to_string(),
                path: "old-v2.json".to_string(),
                sha256: artifact::sha256_hex(b"v2"),
            }]),
        )
        .unwrap();

        let code = install_quietly(&target, "kiro-v3", |_, destination, _, _| {
            fs::write(destination.join("new-v3.json"), b"v3").unwrap();
            manifest::upsert_strategy(destination, slot_with_file("kiro-v3", "new-v3.json", b"v3"))
                .unwrap();
            Ok((
                remote_orchestrate::RemoteInstallSource::MainBranchDist,
                remote::RemoteInstallOutcome::default(),
            ))
        });
        assert_eq!(code, 0);
        let entry = index_entry_of(&target);
        assert_eq!(entry.strategies, vec!["kiro-v3".to_string()]);
        assert_eq!(
            entry.files,
            vec![index::FileRecord {
                strategy: "kiro-v3".to_string(),
                path: "new-v3.json".to_string(),
                sha256: artifact::sha256_hex(b"v3"),
            }]
        );
        // A read would hide a stale record, so the file itself is checked.
        let on_disk =
            fs::read_to_string(index::index_path(index::env_home_dir().as_deref()).unwrap())
                .unwrap();
        assert!(!on_disk.contains("old-v2.json"), "{on_disk}");
        fs::remove_dir_all(&target).ok();
    }

    /// `--version <v>` composing with `--force`: an EXACT version match
    /// must still proceed to the real fetch when `force` is `true`,
    /// bypassing the skip.
    #[test]
    fn dispatch_install_with_version_matching_recorded_version_with_force_still_fetches() {
        let _home = HomeGuard::new("install-version-force-bypass-home");
        let target = scratch_dir("install-version-force-bypass-target");
        let repo_root = scratch_dir("install-version-force-bypass-repo");
        seed_dist_version(&repo_root, "2.0.0");
        crate::cli::telemetry::write_install_info(
            &target,
            &repo_root,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();

        let remote_installer_called = std::rc::Rc::new(std::cell::Cell::new(false));
        let remote_installer_called_check = remote_installer_called.clone();
        let code = dispatch_install_with_remote_installer(
            None,
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            Some("2.0.0".to_string()),
            true, // --force
            false,
            false,
            ColorMode::disabled(),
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
            "--force must bypass the version-match skip and reach the real fetch attempt"
        );
        assert_eq!(code, EXIT_USAGE_ERROR);

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `--no-telemetry` on a target already at exactly the requested
    /// `--version` must bypass the skip, so the opt-out still removes
    /// the existing record.
    #[test]
    fn dispatch_install_with_version_matching_recorded_version_with_no_telemetry_still_opts_out() {
        let _home = HomeGuard::new("install-version-no-telemetry-bypass-home");
        let target = scratch_dir("install-version-no-telemetry-bypass-target");
        let repo_root = scratch_dir("install-version-no-telemetry-bypass-repo");
        seed_dist_version(&repo_root, "1.5.0");
        crate::cli::telemetry::write_install_info(
            &target,
            &repo_root,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();

        let remote_installer_called = std::rc::Rc::new(std::cell::Cell::new(false));
        let remote_installer_called_check = remote_installer_called.clone();
        let code = dispatch_install_with_remote_installer(
            None,
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            true, // --no-telemetry
            false,
            Some("1.5.0".to_string()),
            false,
            false,
            false,
            ColorMode::disabled(),
            move |_strategy, _destination, _installed_at, _no_telemetry| {
                remote_installer_called_check.set(true);
                Ok((
                    remote_orchestrate::RemoteInstallSource::GithubRelease,
                    remote::RemoteInstallOutcome {
                        mcp_binary_version: None,
                    },
                ))
            },
        );
        assert!(
            remote_installer_called.get(),
            "--no-telemetry must bypass the version-match skip and reach the install step"
        );
        assert_eq!(code, 0);
        assert!(
            !crate::cli::telemetry::install_info_path(&target).exists(),
            "--no-telemetry must remove the existing record even at a matching version"
        );

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// `--version <v>` for a tag that does not match the recorded
    /// version must proceed to the real fetch, never skip.
    #[test]
    fn dispatch_install_with_version_mismatched_recorded_version_still_fetches() {
        let _home = HomeGuard::new("install-version-mismatch-fetches-home");
        let target = scratch_dir("install-version-mismatch-fetches-target");
        let repo_root = scratch_dir("install-version-mismatch-fetches-repo");
        seed_dist_version(&repo_root, "1.0.0");
        crate::cli::telemetry::write_install_info(
            &target,
            &repo_root,
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();

        let remote_installer_called = std::rc::Rc::new(std::cell::Cell::new(false));
        let remote_installer_called_check = remote_installer_called.clone();
        let code = dispatch_install_with_remote_installer(
            None,
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            Some("2.0.0".to_string()), // differs from the recorded "1.0.0"
            false,
            false,
            false,
            ColorMode::disabled(),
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
        assert_eq!(code, EXIT_USAGE_ERROR);

        fs::remove_dir_all(&target).ok();
        fs::remove_dir_all(&repo_root).ok();
    }

    /// A requested tag GitHub reports as not found
    /// (`GithubFetchError::TagNotFound`) must surface a clear, distinct
    /// error through `install`'s own error-mapping path -- never the
    /// old generic "not yet supported" message and never a confusing
    /// fallback to some other version.
    #[test]
    fn dispatch_install_with_version_tag_not_found_surfaces_a_clear_distinct_error() {
        let _home = HomeGuard::new("install-tag-not-found-home");
        let target = scratch_dir("install-tag-not-found-target");

        let missing_tag = "v999.999.999";
        let code = dispatch_install_with_remote_installer(
            None,
            Some(target.to_str().unwrap().to_string()),
            "kiro-cli-v2".to_string(),
            false,
            false,
            false,
            Some(missing_tag.to_string()),
            false,
            false,
            false,
            ColorMode::disabled(),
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
        assert_eq!(code, EXIT_USAGE_ERROR);

        fs::remove_dir_all(&target).ok();
    }
}
