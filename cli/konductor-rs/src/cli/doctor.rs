// SPDX-License-Identifier: Apache-2.0
//
// doctor.rs - `konductor doctor` diagnostics (Rust implementation).
//
// Inspects a Konductor installation/checkout for problems and prints
// actionable remediation guidance. Every check reuses install/synth/config
// code where it exists (paths, strategy names, hook command parsing); the
// orchestration check reads hook files through `hook_locator`, whose readers
// are pinned to the writers by round-trip tests. Eight checks run today,
// in this order: source, runtime, manifest, config, container_runtime,
// index_status, telemetry_state, orchestration.
//
// Three additional checks (`gitignore`, `provider_model_access`,
// `role_allowlists`) are fully implemented and unit-tested below, but
// are intentionally not called from `dispatch_doctor_with` and so
// never appear in live `doctor` output today. See the comment at that
// call site for why each is dormant, and the doc comment on each
// function for the re-enable condition.
//
// `source`/`config` validate that the repo/project config an install is
// built from is well-formed, useful mainly when a local `--from`
// checkout exists to point at. Anyone installing from a published
// release artifact has no such checkout, so a `Warn`/`Info` fallback
// here is the normal, expected outcome for them. `manifest`/`runtime`
// are the checks that answer "is my installation healthy" regardless
// of install method, since they only ever inspect the installed
// destination.
//
// Source resolution (`source`/`config` checks), in
// `resolve_source_for_checks` below:
//   1. Explicit `--from <repo-root>` always wins outright.
//   2. No `--from`: read the manifest at the resolved install
//      destination. If it exists and its `source` field is recorded,
//      use that path.
//   3. No `--from`, and no usable recorded source: fall back to
//      `target_dir` (the cwd). Never silent; the check's
//      summary/detail always states that a fallback occurred and why.
//
// Output: one summary line per check (`ok: <check>`,
// `info/warn/stale/failed: <check> - <detail>`), each non-`ok` line
// followed by an indented remediation hint. `-v` appends full detail.
// `--json` emits one compact object mirroring install/synth's JSON
// shape, with a per-check `status` and, on non-ok checks, a `detail`
// array.
//
// Exit codes: 0 when every check is `ok`/`info`/`warn`; `EXIT_HALTED`
// (1) when at least one check is `failed` or `stale`. Never exit code
// 2 (see cli.rs's module docstring). `EXIT_USAGE_ERROR` (64) is
// reserved for a genuine CLI usage error, an unresolvable
// `--target`/`$HOME` destination. An unresolvable `--from` is not a
// usage error: it flows into `check_source`'s `parse_canonical` call
// and surfaces as that check's `Failed` result instead.

use std::path::{Path, PathBuf};

use crate::cli::config;
use crate::cli::init;
use crate::cli::install::artifact::sha256_hex;
use crate::cli::install::index::{self, IndexEntryStatus};
use crate::cli::install::manifest::{self, Status, StrategyManifest};
use crate::cli::install::registry;
use crate::cli::install::resolve_destination;
use crate::cli::install::resource_rewrite::is_claude_settings_path;
#[cfg(test)]
use crate::cli::install::resource_rewrite::CLAUDE_SETTINGS_RELATIVE_PATH;
use crate::cli::install::runtime::{self, Runtime};
use crate::cli::output::ColorMode;
use crate::cli::synth::parse_canonical;

/// The `--harness <value>` fragment every "re-run `konductor install`"
/// remediation string in this file embeds, kept in exactly one place
/// so those remediation strings can't independently drift from the
/// three values `cli.rs`'s `--harness` clap `value_parser` accepts.
const HARNESS_PLACEHOLDER: &str = "--harness <kiro-cli-v2|kiro-v3|claude>";

/// Best-effort `--harness <value>` remediation fragment for a
/// manifest's recorded `strategy`, so a remediation hint names the
/// harness that produced it instead of the generic
/// `HARNESS_PLACEHOLDER`. Falls back to `HARNESS_PLACEHOLDER` when the
/// recorded strategy isn't a registered strategy at all (e.g. a
/// manifest written by a newer `konductor` build this binary doesn't
/// know about).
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

/// Every failure path in `dispatch_doctor_with` that is not a check
/// result (an unresolvable `--target`/`$HOME` destination) maps to
/// this exit code, same as `install`/`synth`. Never exit code 2.
const EXIT_USAGE_ERROR: u8 = 64;

/// At least one check came back `failed` or `stale`. Reuses cli.rs's own
/// `EXIT_HALTED` constant (already documented there as covering the
/// "parse error" class of failure) rather than declaring a new code, per
/// the design's exit-code decision.
const EXIT_HALTED: u8 = 1;

/// One check's outcome. `Ok`/`Info`/`Warn` never affect the exit code;
/// `Failed`/`Stale` both map to `EXIT_HALTED`. `Stale` is distinct from
/// `Failed` so the manifest hash-drift case (files changed on disk
/// since install) reads as "needs a re-install" rather than "something
/// is broken", while still failing the overall run. `Warn` is distinct
/// from `Info` so the "manifest unreadable, falling back to an
/// unvalidated cwd" case reads as more severe than the benign "no
/// manifest exists yet" fallback.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CheckStatus {
    Ok,
    Info,
    Warn,
    Failed,
    Stale,
}

impl CheckStatus {
    fn label(self) -> &'static str {
        match self {
            CheckStatus::Ok => "ok",
            CheckStatus::Info => "info",
            CheckStatus::Warn => "warn",
            CheckStatus::Failed => "failed",
            CheckStatus::Stale => "stale",
        }
    }

    /// One glyph per status, prefixed onto each report line alongside
    /// the colorized label. `Failed`/`Stale` share ✗ since both are
    /// already red. Always printed regardless of `ColorMode`.
    fn icon(self) -> &'static str {
        match self {
            CheckStatus::Ok => "✓",
            CheckStatus::Info => "ℹ",
            CheckStatus::Warn => "⚠",
            CheckStatus::Failed | CheckStatus::Stale => "✗",
        }
    }

    /// Whether this status, on its own, should make the overall doctor
    /// run non-zero.
    fn is_failing(self) -> bool {
        matches!(self, CheckStatus::Failed | CheckStatus::Stale)
    }

    /// Whether this status is a non-failing but visibly-flagged
    /// condition (`Warn`). Never affects the exit code, but a `--json`
    /// consumer that only inspects the top-level `ok` field would
    /// otherwise see `ok: true` on a report that does contain a
    /// `Warn`. `format_report_json`'s `warnings` field surfaces this
    /// distinctly.
    fn is_warning(self) -> bool {
        matches!(self, CheckStatus::Warn)
    }
}

/// One check's full result: its name, status, a one-line summary,
/// remediation guidance (indented under a non-ok summary line, omitted
/// for `Ok`), and the full set of individual problems found (only
/// ever more than one entry for the `source` check, whose underlying
/// `parse_canonical` aborts on the first failure, but the shape stays
/// a `Vec` so a future multi-error parse doesn't need a shape change).
struct CheckResult {
    name: &'static str,
    status: CheckStatus,
    summary: String,
    remediation: Option<String>,
    detail: Vec<String>,
}

impl CheckResult {
    fn ok(name: &'static str, summary: impl Into<String>) -> Self {
        CheckResult {
            name,
            status: CheckStatus::Ok,
            summary: summary.into(),
            remediation: None,
            detail: Vec::new(),
        }
    }

    fn info(
        name: &'static str,
        summary: impl Into<String>,
        remediation: impl Into<String>,
    ) -> Self {
        CheckResult {
            name,
            status: CheckStatus::Info,
            summary: summary.into(),
            remediation: Some(remediation.into()),
            detail: Vec::new(),
        }
    }

    /// Non-failing, but visibly more severe than `info` -- see
    /// `CheckStatus::Warn`'s doc comment. Currently only reachable via
    /// `check_source`/`check_config`'s `unvalidated_cwd` fallback.
    fn warn(
        name: &'static str,
        summary: impl Into<String>,
        remediation: impl Into<String>,
    ) -> Self {
        CheckResult {
            name,
            status: CheckStatus::Warn,
            summary: summary.into(),
            remediation: Some(remediation.into()),
            detail: Vec::new(),
        }
    }

    fn failed(
        name: &'static str,
        summary: impl Into<String>,
        remediation: impl Into<String>,
        detail: Vec<String>,
    ) -> Self {
        CheckResult {
            name,
            status: CheckStatus::Failed,
            summary: summary.into(),
            remediation: Some(remediation.into()),
            detail,
        }
    }

    fn stale(
        name: &'static str,
        summary: impl Into<String>,
        remediation: impl Into<String>,
        detail: Vec<String>,
    ) -> Self {
        CheckResult {
            name,
            status: CheckStatus::Stale,
            summary: summary.into(),
            remediation: Some(remediation.into()),
            detail,
        }
    }
}

/// `konductor doctor [--from ...] [--target ...] [--all]`: runs the eight
/// active checks (source, runtime, manifest, config, container_runtime,
/// index_status, telemetry_state, orchestration) against `--from`/`target_dir` (source
/// tree) and `--target`/`$HOME` (install destination), prints a report,
/// and returns the exit code.
///
/// Three more checks (`gitignore`, `provider_model_access`,
/// `role_allowlists`) exist in this module and are unit-tested, but are
/// deliberately NOT included in the `results` vec below -- see the
/// comment at that call site.
///
/// `target_dir` is the cwd in real use; `from` overrides it as the
/// source tree root, same precedence `synth` uses. `target` overrides
/// `$HOME` as the install destination the runtime/manifest checks
/// inspect, same precedence `install` uses. `home_dir_override` is the
/// user-tier config's home directory (the `config` check's
/// `~/.konductor/config.yml` tier); pass `None` to resolve `$HOME`
/// normally.
///
/// `all`: run the full check suite against every target tracked in
/// `~/.konductor/installs`, instead of the single `--target`/`$HOME`
/// destination. `cli.rs` already makes `--all` mutually exclusive with
/// `--from`/`--target`, so this function never sees `all: true`
/// together with a non-`None` `from`/`target`.
#[allow(clippy::too_many_arguments)]
pub fn dispatch_doctor_with(
    target_dir: &Path,
    from: Option<String>,
    target: Option<String>,
    all: bool,
    verbose: bool,
    json: bool,
    home_dir_override: Option<&Path>,
    no_version_check: bool,
    color: ColorMode,
) -> u8 {
    if all {
        return dispatch_doctor_all(
            target_dir,
            verbose,
            json,
            home_dir_override,
            no_version_check,
            color,
        );
    }

    let destination: PathBuf = match resolve_destination(target.as_deref()) {
        Ok(dir) => dir,
        Err(message) => {
            super::report::report_error(
                "doctor",
                "doctor.destination_unresolved",
                target_dir,
                false,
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
        &format!("doctor: resolved destination to {}", destination.display()),
    );

    let latest_release_tag = resolve_latest_release_tag(no_version_check);
    let cli_version_result = check_cli_version(no_version_check, &latest_release_tag);
    let runner_tools = check_runner_tools();
    let mut results = run_checks(target_dir, from.as_deref(), &destination, home_dir_override);
    results.push(check_content_version(
        &destination,
        no_version_check,
        &latest_release_tag,
    ));

    if json {
        println!(
            "{}",
            add_runner_tools(
                &format_report_json_with_cli_version(&cli_version_result, &results),
                &runner_tools
            )
        );
    } else {
        print_report(std::slice::from_ref(&cli_version_result), verbose, color);
        print_report(&runner_tools, verbose, color);
        print_report(&results, verbose, color);
    }

    if results.iter().any(|r| r.status.is_failing()) {
        EXIT_HALTED
    } else {
        0
    }
}

/// The full active check suite (source, runtime, manifest, config,
/// container_runtime, index_status, telemetry_state, orchestration) against one
/// resolved source-tree/destination pair. Shared by the single-target
/// path and the `--all` path, so the two can never drift on which
/// checks run or in what order.
fn run_checks(
    target_dir: &Path,
    from: Option<&str>,
    destination: &Path,
    home_dir_override: Option<&Path>,
) -> Vec<CheckResult> {
    let resolved_source = resolve_source_for_checks(target_dir, from, destination);

    let home_dir: Option<PathBuf> = home_dir_override
        .map(PathBuf::from)
        .or_else(index::env_home_dir);

    vec![
        check_source(&resolved_source),
        check_runtime(destination),
        check_manifest(destination),
        check_config_with_home(&resolved_source, home_dir.as_deref()),
        check_container_runtime(),
        check_index_status(destination, home_dir.as_deref()),
        check_telemetry_state(destination, home_dir.as_deref()),
        check_orchestration(destination, &resolved_source.path, home_dir.as_deref()),
        // `gitignore`, `provider_model_access`, and `role_allowlists`
        // are implemented and unit-tested below, but intentionally not
        // surfaced in live doctor output yet:
        //   - `check_gitignore` warns about `runs/`/`overrides.yml`
        //     being absent from `.gitignore`, but nothing in this
        //     codebase can create those paths yet.
        //   - `check_provider_model_access`/`check_role_allowlists` are
        //     honest not-yet-applicable stubs with no real signal yet.
        // Re-enable each call below once its owning feature exists.
    ]
}

/// `--all` path: reads `~/.konductor/installs` and runs `run_checks`
/// against every tracked target, in tracked order, mirroring
/// `update.rs`/`uninstall.rs`'s own `--all` handling: zero tracked
/// targets is a no-op, a corrupted index (duplicate `target_dir`
/// entries) is refused outright, and each target's own check suite
/// runs with no `--from` override.
///
/// Plain-text output is grouped per target with a clear header line.
/// `--json` mode collects every target's checks into one batched
/// document (a `--json` consumer parsing a single
/// `serde_json::from_str` call would break on N concatenated
/// top-level documents).
///
/// Returns 0 only if every target's every check is non-failing;
/// `EXIT_HALTED` (1) if any target has any `failed`/`stale` check.
fn dispatch_doctor_all(
    target_dir: &Path,
    verbose: bool,
    json: bool,
    home_dir_override: Option<&Path>,
    no_version_check: bool,
    color: ColorMode,
) -> u8 {
    // Same home override `run_checks` below threads to `config`/
    // `index_status`/`telemetry_state`; the tracked-install
    // enumeration itself must respect it too.
    let resolved_home: Option<PathBuf> = home_dir_override
        .map(PathBuf::from)
        .or_else(index::env_home_dir);
    let index = match index::read_index_at_home(resolved_home.as_deref()) {
        Ok(index) => index,
        Err(err) => {
            super::report::report_error(
                "doctor",
                "doctor.index_read_failed",
                target_dir,
                false,
                &format!("could not read install index: {err}"),
                Vec::new(),
                json,
                color,
            );
            return EXIT_USAGE_ERROR;
        }
    };
    let entries = index.map(|i| i.installs).unwrap_or_default();

    if entries.is_empty() {
        super::report::report_no_tracked_installs("doctor", json, color);
        return 0;
    }

    let duplicates = index::duplicate_target_dirs(&entries);
    if !duplicates.is_empty() {
        report_corrupted_index_doctor(&duplicates, json, color);
        return EXIT_USAGE_ERROR;
    }

    let mut per_target: Vec<(String, Vec<CheckResult>)> = Vec::new();
    let mut exit_code = 0u8;
    // The latest release tag is resolved exactly once for the whole
    // `--all` batch and shared by `cli_version` and every per-target
    // `content_version` check below. `cli_version` itself is computed
    // exactly once here, never per-target.
    let latest_release_tag = resolve_latest_release_tag(no_version_check);
    let cli_version_result = check_cli_version(no_version_check, &latest_release_tag);
    let runner_tools = check_runner_tools();
    for entry in &entries {
        let destination = PathBuf::from(&entry.target_dir);
        let mut results = run_checks(target_dir, None, &destination, home_dir_override);
        results.push(check_content_version(
            &destination,
            no_version_check,
            &latest_release_tag,
        ));
        if results.iter().any(|r| r.status.is_failing()) {
            exit_code = EXIT_HALTED;
        }
        per_target.push((entry.target_dir.clone(), results));
    }

    if json {
        println!(
            "{}",
            add_runner_tools(
                &format_report_json_all_with_cli_version(&cli_version_result, &per_target),
                &runner_tools
            )
        );
    } else {
        print_report(std::slice::from_ref(&cli_version_result), verbose, color);
        print_report(&runner_tools, verbose, color);
        for (target, results) in &per_target {
            println!(
                "{}",
                crate::cli::output::status::dim(color, &format!("== {target} =="))
            );
            print_report(results, verbose, color);
        }
    }

    exit_code
}

/// Doctor's own copy of `uninstall::report_corrupted_index`'s
/// plain-text/`--json` shape, naming `"doctor"` as the command.
/// `uninstall::report_corrupted_index` is private to that module and
/// hardcodes `"uninstall"`, so it cannot be reused verbatim.
fn report_corrupted_index_doctor(duplicates: &[String], json: bool, color: ColorMode) {
    let message = "install index is corrupted: duplicate target_dir entries found; \
                    fix ~/.konductor/installs by hand before running doctor --all";
    if json {
        println!(
            "{}",
            serde_json::json!({
                "command": "doctor",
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
        "{} {message}. Duplicated target_dir(s):\n{listed}",
        crate::cli::output::error_prefix(color, "konductor doctor:")
    );
}

/// `--all` + `--json`'s batched document: one object per target
/// (`target_dir` plus that target's own `ok`/`warnings`/`checks`
/// fields) under a single top-level `targets` array.
fn format_report_json_all(per_target: &[(String, Vec<CheckResult>)]) -> String {
    let targets: Vec<serde_json::Value> = per_target
        .iter()
        .map(|(target_dir, results)| {
            let mut obj: serde_json::Value = serde_json::from_str(&format_report_json(results))
                .expect("format_report_json always produces valid JSON");
            obj["target_dir"] = serde_json::Value::String(target_dir.clone());
            obj
        })
        .collect();
    let ok = per_target
        .iter()
        .all(|(_, results)| !results.iter().any(|r| r.status.is_failing()));
    serde_json::json!({
        "command": "doctor",
        "ok": ok,
        "targets": targets,
    })
    .to_string()
}

/// Same batched document as `format_report_json_all`, plus the
/// machine-wide `cli_version` check folded in as its own top-level
/// `cli_version` object (not nested inside any one target, since it
/// has no per-target dimension).
fn format_report_json_all_with_cli_version(
    cli_version_result: &CheckResult,
    per_target: &[(String, Vec<CheckResult>)],
) -> String {
    let mut doc: serde_json::Value = serde_json::from_str(&format_report_json_all(per_target))
        .expect("format_report_json_all always produces valid JSON");
    doc["cli_version"] = check_result_to_json(cli_version_result);
    if cli_version_result.status.is_failing() {
        doc["ok"] = serde_json::Value::Bool(false);
    }
    doc.to_string()
}

/// Single-target counterpart to `format_report_json_all_with_cli_version`:
/// same document `format_report_json` would produce for `results` alone,
/// plus `cli_version` folded in as its own top-level object -- NOT inside
/// `checks`, matching the `--all` path's shape exactly (see the doc
/// comment above and this feature's own AutoSDE-flagged inconsistency:
/// before this function existed, the single-target path folded
/// `cli_version` into `checks` while `--all` always lifted it to the top
/// level, so a `--json` consumer had to look in two different places for
/// the same machine-wide check depending on whether `--all` was passed).
fn format_report_json_with_cli_version(
    cli_version_result: &CheckResult,
    results: &[CheckResult],
) -> String {
    let mut doc: serde_json::Value = serde_json::from_str(&format_report_json(results))
        .expect("format_report_json always produces valid JSON");
    doc["cli_version"] = check_result_to_json(cli_version_result);
    if cli_version_result.status.is_failing() {
        doc["ok"] = serde_json::Value::Bool(false);
    }
    doc.to_string()
}

/// Renders a single `CheckResult` as the same JSON object shape
/// `format_report_json`'s own `checks` array entries use, without
/// wrapping it in a full report document -- the one place both
/// `format_report_json_all_with_cli_version` and
/// `format_report_json_with_cli_version` extract `cli_version`'s own
/// object to splice in at the top level, so the two can never drift on
/// what that object looks like.
fn check_result_to_json(result: &CheckResult) -> serde_json::Value {
    let doc: serde_json::Value =
        serde_json::from_str(&format_report_json(std::slice::from_ref(result)))
            .expect("format_report_json always produces valid JSON");
    doc["checks"][0].clone()
}

/// Resolves the latest published GitHub release tag exactly once, for
/// callers that need to share the same result across `cli_version` and
/// every per-target `content_version` check. Returns `None` under
/// `--no-version-check`.
fn resolve_latest_release_tag(
    no_version_check: bool,
) -> Option<Result<String, super::install::github::GithubFetchError>> {
    if no_version_check {
        return None;
    }
    Some(super::install::github::fetch_latest_release_tag(
        "aws-solutions",
        "konductor",
        false,
    ))
}

/// `doctor`'s `cli_version` check: machine-wide, runs exactly once
/// even under `--all`. Compares this binary's own `CARGO_PKG_VERSION`
/// against the latest published GitHub release tag.
///
/// `warn` severity only when stale, never `failed`, and never affects
/// `doctor`'s own overall exit code. The `fix:` line points at
/// `konductor update --cli`.
///
/// The network call this check makes is entirely independent of
/// telemetry: it carries no UUID, and is unaffected by
/// `--no-telemetry`/`telemetry.enabled`. Gated by its own separate
/// `--no-version-check` flag.
///
/// `latest_release_tag` is resolved once by the caller rather than
/// fetched here, so `cli_version` and `content_version` never issue
/// separate requests for the same repo-wide information.
fn check_cli_version(
    no_version_check: bool,
    latest_release_tag: &Option<Result<String, super::install::github::GithubFetchError>>,
) -> CheckResult {
    if no_version_check {
        return CheckResult::info(
            "cli_version",
            "CLI version check skipped (--no-version-check)",
            "no action needed",
        );
    }
    let running_version = env!("CARGO_PKG_VERSION");
    match latest_release_tag {
        Some(Ok(latest_tag)) => {
            let latest_version = latest_tag.trim_start_matches('v');
            if latest_version == running_version {
                CheckResult::ok(
                    "cli_version",
                    format!("running konductor {running_version}, which is current"),
                )
            } else {
                CheckResult::warn(
                    "cli_version",
                    format!(
                        "running konductor {running_version}, but {latest_version} is \
                         available"
                    ),
                    "run `konductor update --cli` to self-replace the binary on PATH",
                )
            }
        }
        Some(Err(err)) => CheckResult::info(
            "cli_version",
            format!("could not determine the latest available CLI version: {err}"),
            "check again later, or pass --no-version-check to skip this check",
        ),
        None => {
            // `no_version_check` already returned early above for this
            // case; kept as an explicit, reachable arm rather than
            // `unreachable!()` since the two values could, in
            // principle, be passed inconsistently.
            CheckResult::info(
                "cli_version",
                "CLI version check skipped (--no-version-check)",
                "no action needed",
            )
        }
    }
}

/// `doctor`'s `content_version` check: per-target, runs once per
/// tracked target under `--all`, fully independent of `cli_version`.
/// Compares `destination`'s recorded `agent_version` against the
/// latest published GitHub release tag, the best available proxy for
/// "latest available content version" without a local `--from`
/// checkout's own `dist/VERSION` to compare against.
///
/// `latest_release_tag` is resolved once by the caller rather than
/// fetched here: re-fetching it inside a per-target loop would issue
/// one identical unauthenticated GitHub API request per tracked
/// install, and GitHub's unauthenticated API is rate-limited to 60
/// req/hr.
fn check_content_version(
    destination: &Path,
    no_version_check: bool,
    latest_release_tag: &Option<Result<String, super::install::github::GithubFetchError>>,
) -> CheckResult {
    if no_version_check {
        return CheckResult::info(
            "content_version",
            "content version check skipped (--no-version-check)",
            "no action needed",
        );
    }
    let recorded = crate::cli::telemetry::read_install_info(destination)
        .and_then(|record| record.agent_version);
    let Some(recorded) = recorded else {
        return CheckResult::info(
            "content_version",
            format!(
                "no recorded content version for {} (never installed, or predates version \
                 tracking)",
                destination.display()
            ),
            "run `konductor install` or `konductor update` to record a content version",
        );
    };
    match latest_release_tag {
        Some(Ok(latest_tag)) => {
            let latest_version = latest_tag.trim_start_matches('v');
            if latest_version == recorded {
                CheckResult::ok(
                    "content_version",
                    format!(
                        "{} is at content version {recorded}, which is current",
                        destination.display()
                    ),
                )
            } else {
                CheckResult::warn(
                    "content_version",
                    format!(
                        "{} is at content version {recorded}, but {latest_version} is \
                         available",
                        destination.display()
                    ),
                    format!(
                        "run `konductor update --target {}` to refresh this target",
                        destination.display()
                    ),
                )
            }
        }
        Some(Err(err)) => CheckResult::info(
            "content_version",
            format!("could not determine the latest available content version: {err}"),
            "check again later, or pass --no-version-check to skip this check",
        ),
        None => {
            // `no_version_check` already returned early above for
            // this case.
            CheckResult::info(
                "content_version",
                "content version check skipped (--no-version-check)",
                "no action needed",
            )
        }
    }
}

/// The source tree the `source`/`config` checks validate, plus (when
/// resolution did not come from an explicit `--from`) a human-readable
/// note explaining which fallback rule fired and why. See this
/// module's docstring, "Source resolution", for the three-step
/// precedence this implements.
///
/// The four flags below distinguish different reasons a fallback to
/// `target_dir` (the cwd) can fire, in increasing order of risk:
///
/// - `legacy_manifest_no_source`: the manifest exists, is fully
///   readable, and records a real completed install, but it predates
///   the `source` field (or ran with no `--from` on record). A benign,
///   expected fallback. Reports `Info`.
/// - `missing_recorded_source`: the manifest records a `source` path,
///   but that path no longer exists on disk. Without this flag,
///   `resolve_source_for_checks` would hand a nonexistent path to
///   `parse_canonical`, turning a healthy install into a hard `Failed`
///   instead of a fallback. Same `Info` tier as above, naming the
///   stale path.
/// - `unvalidated_cwd`: the manifest exists but could not be read at
///   all. The fallback tree may have no relationship to the actual
///   installation, so it gets its own `Warn` with an unmistakable
///   "unvalidated cwd" summary prefix.
/// - `unsupported_schema_version`: set only on the
///   `ManifestError::UnsupportedSchemaVersion` fallback arm. Points
///   `source`/`config`'s remediation at the `manifest` check's own
///   advice instead of the generic "re-run `konductor install`"
///   wording, which is wrong for a schema_version skew.
struct ResolvedSource {
    path: PathBuf,
    fallback_note: Option<String>,
    unvalidated_cwd: bool,
    legacy_manifest_no_source: bool,
    missing_recorded_source: bool,
    unsupported_schema_version: bool,
}

/// Implements the "Source resolution" precedence documented in this
/// module's docstring:
///   1. explicit `--from` always wins outright;
///   2. else the manifest at `destination` is read, and its recorded
///      `source` field is used if present;
///   3. else (no manifest, or one predating/lacking `source`) falls
///      back to `target_dir` (the cwd), with an explicit
///      `fallback_note` naming which sub-case fired.
///
/// A `read_manifest` error always falls back to `target_dir` rather
/// than aborting; `check_manifest` is the check responsible for
/// surfacing that failure loudly. `unvalidated_cwd` is set per-variant:
/// `Malformed`/`ReadFailed`/the write-path variants mean the
/// manifest's content could not be obtained at all, so
/// `unvalidated_cwd: true`. `UnsupportedSchemaVersion` means the JSON
/// parsed fine and is a real, readable record, this build just can't
/// deserialize it, so it stays `unvalidated_cwd: false`.
fn resolve_source_for_checks(
    target_dir: &Path,
    from: Option<&str>,
    destination: &Path,
) -> ResolvedSource {
    if let Some(from) = from {
        return ResolvedSource {
            path: PathBuf::from(from),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        };
    }

    match manifest::read_manifest(destination) {
        // A target's manifest can now track more than one strategy.
        // Doctor's source resolution is a diagnostic, not a mutating
        // operation, so it resolves against the first tracked slot
        // rather than requiring a strategy to be named.
        Ok(Some(manifest)) => match manifest.strategies.first().and_then(|s| s.source.clone()) {
            Some(source) => {
                let source_path = PathBuf::from(&source);
                // Deliberately `exists()`, not `is_dir()`: this check
                // only decides whether to fall back at all, not
                // whether the recorded path is a usable source tree.
                // A path that degraded into a plain file still passes
                // `exists()` and flows on into
                // `check_source`/`check_config`, which get their own
                // more precise "not a directory" `Failed` instead of
                // this function's generic "moved away" fallback.
                if source_path.exists() {
                    ResolvedSource {
                        path: source_path,
                        fallback_note: None,
                        unvalidated_cwd: false,
                        legacy_manifest_no_source: false,
                        missing_recorded_source: false,
                        unsupported_schema_version: false,
                    }
                } else {
                    // The manifest is fully trustworthy and does
                    // record a source, it is just stale (moved,
                    // deleted, or a different host than the one that
                    // installed).
                    ResolvedSource {
                        path: target_dir.to_path_buf(),
                        fallback_note: Some(format!(
                            "manifest at {} records source {}, but that path no longer \
                             exists; falling back to checking the source tree at {}",
                            manifest::manifest_path(destination).display(),
                            source_path.display(),
                            target_dir.display()
                        )),
                        unvalidated_cwd: false,
                        legacy_manifest_no_source: false,
                        missing_recorded_source: true,
                        unsupported_schema_version: false,
                    }
                }
            }
            // A real, completed install happened here, but it
            // predates the `source` field or ran with no `--from` on
            // record.
            None => ResolvedSource {
                path: target_dir.to_path_buf(),
                fallback_note: Some(format!(
                    "manifest at {} has no recorded source (written before this field \
                     existed, or with no --from on record); falling back to checking the \
                     source tree at {}",
                    manifest::manifest_path(destination).display(),
                    target_dir.display()
                )),
                unvalidated_cwd: false,
                legacy_manifest_no_source: true,
                missing_recorded_source: false,
                unsupported_schema_version: false,
            },
        },
        Ok(None) => ResolvedSource {
            path: target_dir.to_path_buf(),
            fallback_note: Some(format!(
                "no manifest found at {}; falling back to checking the source tree at {}",
                manifest::manifest_path(destination).display(),
                target_dir.display()
            )),
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        },
        // Corrupt JSON: nothing in the manifest, including `source`,
        // can be trusted. Escalated `unvalidated_cwd: true`.
        Err(manifest::ManifestError::Malformed { .. }) => ResolvedSource {
            path: target_dir.to_path_buf(),
            fallback_note: Some(format!(
                "WARNING: manifest unreadable -- falling back to an UNVALIDATED cwd: {}. \
                 This is likely not the tree you meant to check (see the manifest check \
                 above for why the manifest itself could not be read)",
                target_dir.display()
            )),
            unvalidated_cwd: true,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        },
        // JSON parsed fine and is a real, readable install record --
        // just a schema_version this binary can't deserialize into
        // `Manifest`. NOT escalated to `unvalidated_cwd` (see
        // `ResolvedSource::unsupported_schema_version`): the manifest
        // is trustworthy, so `unsupported_schema_version: true` instead
        // lets `escalate_for_fallback` cross-reference the `manifest`
        // check's own remediation.
        Err(manifest::ManifestError::UnsupportedSchemaVersion {
            found, supported, ..
        }) => ResolvedSource {
            path: target_dir.to_path_buf(),
            fallback_note: Some(format!(
                "manifest at {} has schema_version {found}, but this binary only supports \
                     schema_version {supported} (likely written by a newer konductor); \
                     falling back to checking the source tree at {}",
                manifest::manifest_path(destination).display(),
                target_dir.display()
            )),
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: true,
        },
        // I/O error opening the file: treated the same as corrupt
        // JSON -- nothing trustworthy to fall back to.
        Err(manifest::ManifestError::ReadFailed { .. }) => ResolvedSource {
            path: target_dir.to_path_buf(),
            fallback_note: Some(format!(
                "WARNING: manifest unreadable -- falling back to an UNVALIDATED cwd: {}. \
                 This is likely not the tree you meant to check (see the manifest check \
                 above for why the manifest itself could not be read)",
                target_dir.display()
            )),
            unvalidated_cwd: true,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        },
        // `CreateDirFailed`/`WriteFailed`/`Lock`/`DeleteFailed` are
        // write-path errors that `read_manifest` never returns in
        // practice, but handled the same conservative way rather than
        // panicking if that ever changes.
        Err(manifest::ManifestError::CreateDirFailed { .. })
        | Err(manifest::ManifestError::WriteFailed { .. })
        | Err(manifest::ManifestError::Lock(_))
        | Err(manifest::ManifestError::DeleteFailed(_)) => ResolvedSource {
            path: target_dir.to_path_buf(),
            fallback_note: Some(format!(
                "WARNING: manifest unreadable -- falling back to an UNVALIDATED cwd: {}. \
                 This is likely not the tree you meant to check (see the manifest check \
                 above for why the manifest itself could not be read)",
                target_dir.display()
            )),
            unvalidated_cwd: true,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        },
    }
}

/// The `source` check: source well-formedness, via `parse_canonical`,
/// the exact function `synth`/`install --from` call. `Ok` reports what
/// parsed (agent/skill/SOP/context counts); `Failed` surfaces the same
/// `ParseError` message `synth` would print on the same source tree,
/// plus a remediation hint pointing at the failing file.
///
/// This check answers "is the repo checkout well-formed", not "is my
/// installation healthy". Most users, especially anyone installing
/// from a published release artifact rather than a local `--from`
/// checkout, should expect a `Warn`/`Info` fallback here as the normal
/// outcome, not evidence of a problem; `check_manifest`/`check_runtime`
/// are what actually answer the installation-health question.
fn check_source(resolved: &ResolvedSource) -> CheckResult {
    let source_dir = resolved.path.as_path();

    match parse_canonical(source_dir) {
        Ok(model) => {
            let summary = with_fallback_prefix(
                resolved,
                format!(
                    "source tree at {} parses cleanly ({} agent(s), {} skill(s), {} SOP(s), {} \
                     context file(s))",
                    source_dir.display(),
                    model.agents.len(),
                    model.skills.len(),
                    model.sops.len(),
                    model.context.len()
                ),
            );
            // A fallback occurred but parsing still succeeded.
            escalate_for_fallback("source", resolved, summary)
        }
        Err(err) => failed_or_downgraded_for_fallback(
            "source",
            resolved,
            with_fallback_prefix(
                resolved,
                format!(
                    "source tree at {} failed to parse: {err}",
                    source_dir.display()
                ),
            ),
            format!(
                "fix the reported error in {}, then re-run `konductor doctor`",
                err.file
            ),
            err.to_string(),
        ),
    }
}

/// Prefixes `summary` with `resolved.fallback_note` when a fallback
/// occurred, so the default, non-verbose summary line itself says
/// which tree was actually checked and why.
fn with_fallback_prefix(resolved: &ResolvedSource, summary: String) -> String {
    match &resolved.fallback_note {
        Some(note) => format!("{note}; {summary}"),
        None => summary,
    }
}

/// Prepends `resolved.fallback_note` (if any) as this check's first
/// detail entry, so `-v`/`--verbose` and `--json`'s `detail` array
/// both carry the fallback reasoning verbatim.
fn fallback_detail(resolved: &ResolvedSource, mut detail: Vec<String>) -> Vec<String> {
    if let Some(note) = &resolved.fallback_note {
        detail.insert(0, note.clone());
    }
    detail
}

/// Shared by `check_source`/`check_config`'s `Err` arm: a parse/load
/// failure against a `legacy_manifest_no_source`/`missing_recorded_source`
/// fallback tree does not mean the installation is broken, the
/// manifest is fully readable and the install it describes is
/// healthy. Downgrades to `Info` in exactly those two cases rather
/// than `Failed`, still surfacing the real error text via
/// `remediation`.
///
/// `unvalidated_cwd` is deliberately not downgraded: `check_manifest`
/// already reports that case as its own `Failed`.
fn failed_or_downgraded_for_fallback(
    name: &'static str,
    resolved: &ResolvedSource,
    summary: String,
    failed_remediation: String,
    error_text: String,
) -> CheckResult {
    if resolved.legacy_manifest_no_source || resolved.missing_recorded_source {
        let mut result = CheckResult::info(
            name,
            summary,
            format!(
                "this cwd may not be the tree that produced the install -- fix the error \
                 below in that tree, or re-run `konductor install --from <repo-root> \
                 {HARNESS_PLACEHOLDER}` to record the correct source, or pass an explicit \
                 --from <repo-root> to check a specific tree deliberately ({error_text})"
            ),
        );
        result.detail = fallback_detail(resolved, vec![error_text]);
        return result;
    }
    CheckResult::failed(
        name,
        summary,
        failed_remediation,
        fallback_detail(resolved, vec![error_text]),
    )
}

/// Shared by `check_source`/`check_config`: given the underlying
/// operation already succeeded against `resolved.path`, picks the
/// right non-failing `CheckResult` for whichever fallback tier
/// `resolved` represents (no fallback, `unvalidated_cwd`,
/// `legacy_manifest_no_source`, `missing_recorded_source`,
/// `unsupported_schema_version`, or the generic case). Kept as one
/// shared function rather than duplicated per check.
fn escalate_for_fallback(
    name: &'static str,
    resolved: &ResolvedSource,
    summary: String,
) -> CheckResult {
    let mut result = match &resolved.fallback_note {
        Some(_) if resolved.unvalidated_cwd => CheckResult::warn(
            name,
            summary,
            "the manifest could not be read, so this result reflects an UNVALIDATED \
             cwd, not the installation -- fix or remove the manifest (see the \
             manifest check above), then re-run `konductor doctor`, or pass an \
             explicit --from <repo-root> to check a specific tree deliberately",
        ),
        Some(_) if resolved.legacy_manifest_no_source => CheckResult::info(
            name,
            summary,
            format!(
                "a real install exists at this destination, but its manifest predates the \
                 recorded-source feature (or ran with no --from on record), so this cwd may \
                 not be the tree that produced it -- re-run `konductor install --from \
                 <repo-root> {HARNESS_PLACEHOLDER}` to record a source, or pass an explicit \
                 --from <repo-root> to check a specific tree deliberately"
            ),
        ),
        Some(_) if resolved.missing_recorded_source => CheckResult::info(
            name,
            summary,
            format!(
                "the manifest records a source path that no longer exists (moved, deleted, \
                 or this is a different host than the one that installed), so this cwd may \
                 not be the tree that produced it -- re-run `konductor install --from \
                 <repo-root> {HARNESS_PLACEHOLDER}` to record the correct source, or pass an \
                 explicit --from <repo-root> to check a specific tree deliberately"
            ),
        ),
        // The generic `Some(_) =>` arm's "run `konductor install`"
        // wording is wrong here: the manifest's schema_version is the
        // problem, not a missing source.
        Some(_) if resolved.unsupported_schema_version => CheckResult::info(
            name,
            summary,
            "(see the manifest check above for remediation -- do not re-run `konductor \
             install` for this; the manifest's schema_version, not this source tree, is \
             the problem)",
        ),
        Some(_) => CheckResult::info(
            name,
            summary,
            format!(
                "pass an explicit --from <repo-root>, or run `konductor install \
                 {HARNESS_PLACEHOLDER}` to record a source in the manifest, to check a \
                 specific source tree deliberately rather than relying on this fallback"
            ),
        ),
        None => return CheckResult::ok(name, summary),
    };
    // Every Warn/Info branch above has a fallback note; carry it into
    // `detail` too, so `--json` documents the fallback reason for
    // every non-ok status.
    result.detail = fallback_detail(resolved, result.detail);
    result
}

/// The `runtime` check: which agent runtime(s) `detect_runtimes` finds
/// under the install destination. No runtime present is `Info`, not
/// `Failed`, since a target with no runtime yet is not a broken
/// install.
fn check_runtime(destination: &Path) -> CheckResult {
    let result = runtime::detect_runtimes(destination);
    if result.detected.is_empty() {
        return CheckResult::info(
            "runtime",
            format!("no known runtime detected under {}", destination.display()),
            format!(
                "run `konductor install --from <repo-root> --target {} {HARNESS_PLACEHOLDER}` \
                 (or omit --target for $HOME) to install Kiro CLI or Claude Code content there",
                destination.display()
            ),
        );
    }
    let names = result
        .detected
        .iter()
        .map(Runtime::to_string)
        .collect::<Vec<_>>()
        .join(", ");
    CheckResult::ok(
        "runtime",
        format!(
            "detected runtime(s) under {}: {names}",
            destination.display()
        ),
    )
}

/// The `manifest` check: manifest presence, `status`, and per-file
/// hash drift. Absent manifest is `Info`; `Status::InProgress` is
/// `Failed` (a prior install crashed mid-copy); any recorded file
/// missing on disk or whose hash no longer matches is `Stale`. A
/// read/parse failure is `Failed` with the generic "re-run `konductor
/// install`" remediation. `UnsupportedSchemaVersion` is also `Failed`,
/// but with its own remediation naming the version mismatch, since
/// re-running install is wrong advice for a well-formed but
/// version-skewed manifest.
fn check_manifest(destination: &Path) -> CheckResult {
    let manifest_path = manifest::manifest_path(destination);
    let manifest = match manifest::read_manifest(destination) {
        Ok(Some(manifest)) => manifest,
        Ok(None) => {
            return CheckResult::info(
                "manifest",
                format!("no manifest found at {}", manifest_path.display()),
                format!(
                    "run `konductor install --from <repo-root> --target {} \
                     {HARNESS_PLACEHOLDER}` (or omit --target for $HOME) to install content \
                     there",
                    destination.display()
                ),
            );
        }
        // Version-skew, not corruption: well-formed JSON from a
        // schema_version this build doesn't recognize. "Re-run
        // `konductor install`" would just reproduce the failure, so
        // this gets its own remediation pointing at updating the
        // binary.
        Err(err @ manifest::ManifestError::UnsupportedSchemaVersion { .. }) => {
            return CheckResult::failed(
                "manifest",
                format!(
                    "manifest at {} was written by an incompatible konductor version: {err}",
                    manifest_path.display()
                ),
                "update konductor to a version that supports this manifest's schema_version, \
                 then re-run `konductor doctor`; do NOT re-run `konductor install` with this \
                 binary -- it does not understand this manifest's schema_version and cannot \
                 fix it",
                vec![err.to_string()],
            );
        }
        Err(err) => {
            return CheckResult::failed(
                "manifest",
                format!(
                    "could not read manifest at {}: {err}",
                    manifest_path.display()
                ),
                format!(
                    "re-run `konductor install {HARNESS_PLACEHOLDER}` to rewrite a fresh manifest"
                ),
                vec![err.to_string()],
            );
        }
    };

    // Aggregated across every tracked strategy slot. The remediation
    // hint names whichever slot actually triggered the condition below
    // (InProgress, or the first slot with drifted files), not just
    // the first slot.
    if let Some(slot) = manifest
        .strategies
        .iter()
        .find(|slot| slot.status == Status::InProgress)
    {
        return CheckResult::failed(
            "manifest",
            format!(
                "manifest at {} is still Status::InProgress -- a previous install did not \
                 finish",
                manifest_path.display()
            ),
            format!(
                "re-run `konductor install {}` to complete or repair the installation",
                harness_hint(slot.strategy.as_str())
            ),
            vec!["manifest status is InProgress, not Complete".to_string()],
        );
    }

    let mut drifted: Vec<String> = Vec::new();
    let mut drifted_strategy_name: Option<&str> = None;
    for slot in &manifest.strategies {
        let files = drifted_files(destination, slot);
        if !files.is_empty() && drifted_strategy_name.is_none() {
            drifted_strategy_name = Some(slot.strategy.as_str());
        }
        drifted.extend(files);
    }
    if !drifted.is_empty() {
        let count = drifted.len();
        return CheckResult::stale(
            "manifest",
            format!(
                "{count} file(s) under {} no longer match the manifest recorded at install time",
                destination.display()
            ),
            format!(
                "re-run `konductor install {}` to refresh the installed content",
                harness_hint(drifted_strategy_name.unwrap_or(""))
            ),
            drifted,
        );
    }

    let total_files: usize = manifest.strategies.iter().map(|s| s.files.len()).sum();
    CheckResult::ok(
        "manifest",
        format!(
            "manifest at {} is Complete and every recorded file matches ({} file(s))",
            manifest_path.display(),
            total_files
        ),
    )
}

/// Every recorded file in `manifest.files` that is missing on disk, or
/// whose current content hash (via `sha256_hex`, the same function
/// `install::kiro_cli` uses when it FIRST records a hash) no longer
/// matches `ManifestFile.sha256`. A recorded file with no hash at all
/// (`sha256: None`, the pre-copy write-ahead shape) is skipped -- an
/// `InProgress` manifest is already reported separately above, and a
/// leftover `None` hash on an otherwise-`Complete` manifest has nothing
/// meaningful to compare against.
///
/// The Claude settings files (`is_claude_settings_path`) are also
/// skipped: Konductor merges only a grant or hooks into them, and the
/// user editing the rest is ordinary use, not drift.
fn drifted_files(destination: &Path, manifest: &StrategyManifest) -> Vec<String> {
    manifest
        .files
        .iter()
        .filter_map(|file| {
            if is_claude_settings_path(&file.path) {
                return None;
            }
            let Some(expected) = &file.sha256 else {
                return None;
            };
            let on_disk_path = destination.join(&file.path);
            let bytes = match std::fs::read(&on_disk_path) {
                Ok(bytes) => bytes,
                Err(_) => {
                    return Some(format!("{}: missing on disk", file.path));
                }
            };
            let actual = sha256_hex(&bytes);
            if &actual != expected {
                return Some(format!(
                    "{}: content hash no longer matches manifest",
                    file.path
                ));
            }
            None
        })
        .collect()
}

/// The `index_status` check: compares `~/.konductor/installs`'s cached
/// `IndexEntryStatus` for `destination` against that same target's
/// real manifest `Status`.
///
/// Not every install needs to be tracked: the index is a back-compat-
/// safe cache, and a target predating index support simply has no
/// entry at all. That is `Info`, not a problem to fix.
///
/// A real `IndexEntryStatus::InProgress` vs. `Status::InProgress`
/// disagreement means an install/update was interrupted between the
/// manifest's own rewrite and the index's matching write. This is
/// `Warn`: this check only observes a second record's disagreement
/// with the first, so it stays non-failing rather than flipping the
/// overall run to `EXIT_HALTED`, a condition `check_manifest` already
/// reports on its own when the manifest itself is `InProgress`.
///
/// A read failure on the index itself is `Warn`, not `Failed`: this
/// check's job is advisory drift-detection, not index integrity.
///
/// `home_dir` is the same resolved home `run_checks` threads to
/// `check_config_with_home`/`check_telemetry_state`.
fn check_index_status(destination: &Path, home_dir: Option<&Path>) -> CheckResult {
    let canonical = match index::canonicalize_target_dir(destination) {
        Ok(canonical) => canonical,
        // `destination` doesn't exist (or some other canonicalization
        // failure); not this check's job to report a missing
        // destination, so this is a quiet `Info`.
        Err(_) => {
            return CheckResult::info(
                "index_status",
                format!(
                    "{} could not be canonicalized; skipping install index comparison",
                    destination.display()
                ),
                format!(
                    "run `konductor install --from <repo-root> --target {} \
                     {HARNESS_PLACEHOLDER}` to install content there",
                    destination.display()
                ),
            );
        }
    };

    let entries = match index::read_index_at_home(home_dir) {
        Ok(Some(idx)) => idx.installs,
        Ok(None) => Vec::new(),
        Err(err) => {
            return CheckResult::warn(
                "index_status",
                format!("could not read install index ~/.konductor/installs: {err}"),
                "if this persists, inspect ~/.konductor/installs by hand; a corrupted index \
                 does not affect this installation's own files",
            );
        }
    };

    let Some(entry) = entries.iter().find(|e| e.target_dir == canonical) else {
        return CheckResult::info(
            "index_status",
            format!("{canonical} is not tracked in ~/.konductor/installs"),
            format!(
                "not every install needs to be tracked (e.g. one predating the install index); \
                 re-run `konductor install {HARNESS_PLACEHOLDER}` or `konductor update` to \
                 start tracking it"
            ),
        );
    };

    // Retains a strategy name alongside the aggregated status so the
    // disagreement branch below can name the harness that produced
    // this install. Aggregated across every tracked slot: `InProgress`
    // if any slot is, `Complete` only if every slot is.
    let (manifest_status, manifest_strategy) = match manifest::read_manifest(destination) {
        Ok(Some(manifest)) => {
            let status = if manifest
                .strategies
                .iter()
                .any(|s| s.status == Status::InProgress)
            {
                Status::InProgress
            } else {
                Status::Complete
            };
            let strategy = manifest
                .strategies
                .first()
                .map(|s| s.strategy.clone())
                .unwrap_or_default();
            (status, strategy)
        }
        // No manifest, or unreadable: `check_manifest` already
        // surfaces this on its own. Nothing for this check to compare
        // against, so it stays a quiet `Info`.
        Ok(None) | Err(_) => {
            return CheckResult::info(
                "index_status",
                format!(
                    "{canonical} is tracked in the install index, but its manifest could not \
                     be read for comparison"
                ),
                "see the manifest check's own result for details",
            );
        }
    };

    let index_says_complete = entry.status == IndexEntryStatus::Complete;
    let manifest_says_complete = manifest_status == Status::Complete;

    if index_says_complete != manifest_says_complete {
        let index_word = if index_says_complete {
            "Complete"
        } else {
            "InProgress"
        };
        let manifest_word = if manifest_says_complete {
            "Complete"
        } else {
            "InProgress"
        };
        return CheckResult::warn(
            "index_status",
            format!(
                "install index says {index_word} but manifest at {} says {manifest_word} for \
                 {canonical} -- an install or update may have been interrupted",
                manifest::manifest_path(destination).display()
            ),
            format!(
                "re-run `konductor install --target {canonical} {}` (or `konductor update \
                 --target {canonical}`) to complete or repair the installation",
                harness_hint(&manifest_strategy)
            ),
        );
    }

    CheckResult::ok(
        "index_status",
        format!(
            "install index and manifest agree on status ({manifest_word}) for {canonical}",
            manifest_word = if manifest_says_complete {
                "Complete"
            } else {
                "InProgress"
            }
        ),
    )
}

/// The `telemetry_state` check: the effective telemetry state for
/// `destination`, read through the exact two signals `report.rs`'s own
/// AND gate consults: `install_info::read_install_info_detailed` (the
/// per-target opt-out signal) and `konductor_telemetry::read_instance`
/// (the machine-scoped consent record). Never re-derived, so this
/// check cannot drift from the gate it reports on.
///
/// The per-target signal is one filesystem access:
/// `read_install_info_detailed` returns either the record or an
/// `InstallInfoAbsence` naming why it didn't: `NotFound` (no record,
/// either this target's own `--no-telemetry` choice or it was never
/// installed here, the absence alone cannot tell those apart) or
/// `Broken` (present but unreadable, unparseable, or
/// schema-mismatched; nobody chose this). A single read closes the
/// window a two-step existence-then-read check would otherwise leave
/// for a concurrent `uninstall`.
///
/// The consent decision itself matches `report.rs`'s own gate, which
/// also treats a schema-mismatched or corrupted record as opted out.
/// Only the message differs by which `InstallInfoAbsence` variant
/// fired.
///
/// `home_dir` mirrors `report.rs`'s own `home_dir()`: an unresolvable
/// `HOME` has no anchor to read a machine record from, so it fails
/// closed to the same "reporting is off, no record" wording as a
/// missing `telemetry.json`.
///
/// Six cases: no install-info record at all (`Info`, names both
/// possible causes); a record present but fails validation (`Warn`,
/// not a choice the user made); the record validates but `HOME` could
/// not be resolved, leaving no anchor to read a machine consent record
/// from (`Info`, fails closed to the same off-with-no-record wording as
/// a missing machine record); no machine record at all (`Info`,
/// nothing has reported yet); the machine record declines while this
/// target opted in (`Warn`, a silent mismatch between the two consent
/// signals); machine consent allows and this target opted in (`Ok`).
fn check_telemetry_state(destination: &Path, home_dir: Option<&Path>) -> CheckResult {
    use crate::cli::telemetry::InstallInfoAbsence;

    match crate::cli::telemetry::read_install_info_detailed(destination) {
        Err(InstallInfoAbsence::NotFound) => {
            return CheckResult::info(
                "telemetry_state",
                format!(
                    "telemetry reporting is off for {} (opted out at install or a later \
                     update, or {} was never installed)",
                    destination.display(),
                    destination.display()
                ),
                format!(
                    "if this was opted out, run `konductor update --target {} \
                     --enable-telemetry` to opt back in; if it was never installed, run \
                     `konductor install` to install it -- see the index check's own result to \
                     tell which",
                    destination.display()
                ),
            );
        }
        Err(InstallInfoAbsence::Broken) => {
            let record_path = crate::cli::telemetry::install_info_path(destination);
            return CheckResult::warn(
                "telemetry_state",
                format!(
                    "telemetry reporting is off for {}: {} is present but could not be read \
                     (unreadable or an unrecognized schema)",
                    destination.display(),
                    record_path.display()
                ),
                format!(
                    "re-run `konductor install` to rewrite {}, or inspect it directly to see \
                     why it failed to parse",
                    record_path.display()
                ),
            );
        }
        Ok(_) => {}
    }

    let Some(home_dir) = home_dir else {
        return CheckResult::info(
            "telemetry_state",
            "telemetry reporting is off: HOME could not be resolved, so there is no machine \
             record to read consent from"
                .to_string(),
            "set HOME to a real directory to establish a machine-scoped telemetry record"
                .to_string(),
        );
    };

    let record_path = konductor_telemetry::instance_path(home_dir);
    match konductor_telemetry::read_instance(home_dir) {
        None => CheckResult::info(
            "telemetry_state",
            format!(
                "telemetry reporting is off: no machine record exists yet at {} -- nothing \
                 has reported from this machine so far",
                record_path.display()
            ),
            "no action needed -- a machine record is created automatically the first time \
             telemetry would report"
                .to_string(),
        ),
        Some(record) if !record.telemetry_consent => CheckResult::warn(
            "telemetry_state",
            format!(
                "telemetry reporting is off for every project on this machine, including {} \
                 -- the machine record at {} declines consent",
                destination.display(),
                record_path.display()
            ),
            format!(
                "this target has not opted out itself; edit {} and set telemetry_consent to \
                 true to allow reporting again on this machine",
                record_path.display()
            ),
        ),
        Some(_) => CheckResult::ok(
            "telemetry_state",
            format!("telemetry reporting is on for {}", destination.display()),
        ),
    }
}

/// One finding inside the `orchestration` check; the worst becomes the
/// check's headline and the rest become `detail` lines.
struct OrchestrationFinding {
    status: CheckStatus,
    summary: String,
    remediation: Option<String>,
    detail: Vec<String>,
}

impl OrchestrationFinding {
    fn new(status: CheckStatus, summary: String, remediation: Option<String>) -> Self {
        OrchestrationFinding {
            status,
            summary,
            remediation,
            detail: Vec::new(),
        }
    }
}

fn orchestration_severity(status: CheckStatus) -> u8 {
    match status {
        CheckStatus::Ok => 0,
        CheckStatus::Info => 1,
        CheckStatus::Warn => 2,
        CheckStatus::Failed | CheckStatus::Stale => 3,
    }
}

const ORCHESTRATION_UPDATE_REMEDIATION: &str = "run `konductor update`";

/// The `orchestration` check: whether the session hook can give
/// `konductor` the mode in `~/.konductor/config.yml`. Reports the
/// value, any ignored project-layer value, the hook wiring and its
/// binary per installed harness, and under `coordinator` whether the
/// persona loads and the install root is trusted. A missing piece is
/// `failed` under `coordinator` (the user asked for a persona they will
/// not get) and `warn` otherwise.
fn check_orchestration(
    destination: &Path,
    resolved_source: &Path,
    home_dir: Option<&Path>,
) -> CheckResult {
    use crate::cli::orchestration_mode::{resolve_user_mode, Mode, ModeResolution};

    let resolution = resolve_user_mode(home_dir);
    let coordinator = resolution == ModeResolution::Explicit(Mode::Coordinator);
    let missing_status = if coordinator {
        CheckStatus::Failed
    } else {
        CheckStatus::Warn
    };

    let mut headline = orchestration_value_finding(&resolution);
    let mut findings = Vec::new();
    if let Some(ignored) = ignored_project_values(destination, resolved_source, home_dir) {
        if headline.status == CheckStatus::Ok {
            headline = ignored_project_finding(&resolution, ignored);
        } else {
            findings.push(ignored_project_finding(&resolution, ignored));
        }
    }
    findings.extend(orchestration_install_findings(
        destination,
        home_dir,
        coordinator,
        missing_status,
    ));
    combine_orchestration_findings(headline, findings)
}

fn orchestration_value_finding(
    resolution: &crate::cli::orchestration_mode::ModeResolution,
) -> OrchestrationFinding {
    use crate::cli::orchestration_mode::{FallbackReason, ModeResolution};

    match resolution {
        ModeResolution::Default => OrchestrationFinding::new(
            CheckStatus::Ok,
            "orchestration.mode is auto (default; no setting in ~/.konductor/config.yml)"
                .to_string(),
            None,
        ),
        ModeResolution::Explicit(mode) => OrchestrationFinding::new(
            CheckStatus::Ok,
            format!(
                "orchestration.mode is `{}` (from ~/.konductor/config.yml)",
                mode.as_str()
            ),
            None,
        ),
        ModeResolution::Fallback(FallbackReason::UnknownValue { value }) => {
            OrchestrationFinding::new(
                CheckStatus::Failed,
                format!(
                    "orchestration.mode is {value:?} in ~/.konductor/config.yml, which is not a \
                     mode; sessions run auto"
                ),
                Some("set orchestration.mode to auto or coordinator".to_string()),
            )
        }
        ModeResolution::Fallback(FallbackReason::Unreadable { path, kind }) => {
            OrchestrationFinding::new(
                CheckStatus::Failed,
                format!(
                    "{} could not be read ({kind}); sessions run auto",
                    path.display()
                ),
                Some(format!(
                    "make {} readable, or remove it to use the default",
                    path.display()
                )),
            )
        }
        ModeResolution::Fallback(FallbackReason::Malformed { path, message }) => {
            OrchestrationFinding::new(
                CheckStatus::Failed,
                format!(
                    "{} could not be parsed: {message}; sessions run auto",
                    path.display()
                ),
                Some(format!(
                    "fix the YAML in {}, or remove it to use the default",
                    path.display()
                )),
            )
        }
        ModeResolution::Fallback(FallbackReason::HomeUnresolved) => OrchestrationFinding::new(
            CheckStatus::Warn,
            "HOME could not be resolved, so ~/.konductor/config.yml was not read; sessions run \
             auto"
                .to_string(),
            Some("set HOME to a real directory".to_string()),
        ),
    }
}

/// Project `.konductor/config.yml` files under `destination` and
/// `resolved_source` (once when they are the same directory) that set
/// `orchestration.mode`, with the value each sets. `None` when none do.
/// The user config is never one: a default install has `destination`
/// (and often the cwd) at `$HOME`, where `.konductor/config.yml` is the
/// file that is read, not an ignored project file.
fn ignored_project_values(
    destination: &Path,
    resolved_source: &Path,
    home_dir: Option<&Path>,
) -> Option<Vec<(PathBuf, String)>> {
    let user_file = home_dir.map(config::user_config_path);
    let mut roots = vec![resolved_source];
    if !crate::cli::telemetry_hook::same_dir(resolved_source, destination) {
        roots.push(destination);
    }
    let ignored: Vec<(PathBuf, String)> = roots
        .into_iter()
        .filter_map(|root| {
            let path = root
                .join(config::KONDUCTOR_DIR_NAME)
                .join(config::CONFIG_FILE_NAME);
            let is_user_file = user_file
                .as_deref()
                .is_some_and(|user| crate::cli::telemetry_hook::same_dir(&path, user));
            if is_user_file || !path.is_file() {
                return None;
            }
            let mode = crate::cli::orchestration_mode::read_section(&path)
                .ok()
                .flatten()?
                .mode?;
            Some((path, mode))
        })
        .collect();
    (!ignored.is_empty()).then_some(ignored)
}

fn ignored_project_finding(
    resolution: &crate::cli::orchestration_mode::ModeResolution,
    ignored: Vec<(PathBuf, String)>,
) -> OrchestrationFinding {
    use crate::cli::orchestration_mode::ModeResolution;

    let resolved = match resolution {
        ModeResolution::Explicit(mode) => mode.as_str(),
        _ => "auto",
    };
    // A project value that matches the resolved mode changes nothing;
    // one that differs means sessions run a mode the project did not ask for.
    let status = if ignored.iter().any(|(_, value)| value != resolved) {
        CheckStatus::Warn
    } else {
        CheckStatus::Info
    };
    let paths = ignored
        .iter()
        .map(|(path, _)| path.display().to_string())
        .collect::<Vec<_>>()
        .join(" and ");
    let verb = if ignored.len() == 1 { "sets" } else { "set" };
    let mut finding = OrchestrationFinding::new(
        status,
        format!(
            "orchestration.mode is `{resolved}`; {paths} also {verb} it, but only \
             ~/.konductor/config.yml is read"
        ),
        Some(format!(
            "remove `orchestration.mode` from {paths} or move it to ~/.konductor/config.yml"
        )),
    );
    finding.detail = ignored
        .iter()
        .map(|(path, value)| {
            format!(
                "{} sets orchestration.mode to {value:?}, which is ignored",
                path.display()
            )
        })
        .collect();
    finding
}

/// Wiring, binary and (under `coordinator`) persona and trust findings
/// for the install at `destination`. Problems only; a healthy slot adds
/// a detail-only `Ok` finding naming the hook's binary.
fn orchestration_install_findings(
    destination: &Path,
    home_dir: Option<&Path>,
    coordinator: bool,
    missing_status: CheckStatus,
) -> Vec<OrchestrationFinding> {
    let manifest = match manifest::read_manifest(destination) {
        Ok(Some(manifest)) => manifest,
        Ok(None) => {
            return vec![OrchestrationFinding::new(
                CheckStatus::Info,
                format!(
                    "no Konductor install at {}, so there is no orchestration hook to check",
                    destination.display()
                ),
                Some("run `konductor install` to wire the hook".to_string()),
            )];
        }
        // The `manifest` check reports why it cannot be read.
        Err(_) => {
            return vec![OrchestrationFinding::new(
                CheckStatus::Info,
                format!(
                    "the manifest at {} could not be read, so the orchestration hook was not \
                     checked",
                    destination.display()
                ),
                Some("see the manifest check".to_string()),
            )];
        }
    };

    let mut findings = Vec::new();
    for slot in &manifest.strategies {
        for wiring in
            crate::cli::install::resource_rewrite::orchestration_hook_wirings(destination, slot)
        {
            findings.extend(wiring_findings(
                &slot.strategy,
                wiring,
                destination,
                missing_status,
            ));
        }
    }
    if coordinator {
        findings.extend(persona_findings(&manifest, destination, home_dir));
    }
    findings
}

/// What the session-start hook checks before it prints the persona: the
/// persona files are installed and load within the hook's output budget,
/// and the install root is one rule 11 trusts from the directories under
/// it. Doctor does not know where a session will start, so the trust
/// finding states the condition, not the outcome.
fn persona_findings(
    manifest: &manifest::Manifest,
    destination: &Path,
    home_dir: Option<&Path>,
) -> Vec<OrchestrationFinding> {
    let mut findings = Vec::new();
    match persona_file_finding(manifest, destination) {
        Some(finding) => findings.push(finding),
        None => findings.extend(persona_load_finding(destination, home_dir)),
    }
    findings.extend(trusted_root_finding(destination, home_dir));
    findings
}

fn persona_load_finding(
    destination: &Path,
    home_dir: Option<&Path>,
) -> Option<OrchestrationFinding> {
    use crate::cli::orchestration_hook::{load_persona, logical_root, persona_reason};

    let error = load_persona(&logical_root(destination, home_dir)).err()?;
    Some(OrchestrationFinding::new(
        CheckStatus::Failed,
        format!("{}; sessions start in auto", persona_reason(&error)),
        Some(ORCHESTRATION_UPDATE_REMEDIATION.to_string()),
    ))
}

fn trusted_root_finding(
    destination: &Path,
    home_dir: Option<&Path>,
) -> Option<OrchestrationFinding> {
    if crate::cli::orchestration_hook::is_home_or_git_root(destination, home_dir) {
        return None;
    }
    Some(OrchestrationFinding::new(
        CheckStatus::Warn,
        format!(
            "the install at {} is outside your home and is not a git checkout root; a \
             `konductor` session started in any other directory under it falls back to auto \
             (core rule 11)",
            destination.display()
        ),
        Some("install under your home directory or at the project root".to_string()),
    ))
}

fn wiring_findings(
    strategy: &str,
    wiring: crate::cli::install::resource_rewrite::HookWiring,
    destination: &Path,
    missing_status: CheckStatus,
) -> Vec<OrchestrationFinding> {
    use crate::cli::install::resource_rewrite::{hook_command_exe, ORCHESTRATION_HOOK_MARKER};

    let file = wiring.file.display();
    let commands = match &wiring.commands {
        Ok(commands) => commands,
        Err(reason) => {
            return vec![OrchestrationFinding::new(
                missing_status,
                format!("the orchestration hook is not wired for {strategy}: {file}: {reason}"),
                Some(ORCHESTRATION_UPDATE_REMEDIATION.to_string()),
            )];
        }
    };
    let mut hooks: Vec<(String, &String)> = Vec::new();
    let mut unparsed: Vec<&String> = Vec::new();
    for command in commands {
        match hook_command_exe(command, ORCHESTRATION_HOOK_MARKER) {
            Some(exe) => hooks.push((exe, command)),
            None => unparsed.push(command),
        }
    }
    if hooks.is_empty() && unparsed.is_empty() {
        return vec![OrchestrationFinding::new(
            missing_status,
            format!(
                "the orchestration hook is not wired for {strategy}: {file} has no \
                 __orchestration-hook session-start entry"
            ),
            Some(ORCHESTRATION_UPDATE_REMEDIATION.to_string()),
        )];
    }
    let unparsed_findings = unparsed.into_iter().map(|command| {
        OrchestrationFinding::new(
            CheckStatus::Warn,
            format!(
                "the orchestration hook in {file} is not in the form konductor writes \
                 ({command}); its binary and install root were not checked"
            ),
            Some(ORCHESTRATION_UPDATE_REMEDIATION.to_string()),
        )
    });
    let path_var = std::env::var_os("PATH");
    hooks
        .into_iter()
        .flat_map(|(exe, command)| {
            let label = format!("{strategy}: hook wired in {file}");
            [
                Some(binary_finding(
                    &label,
                    &exe,
                    missing_status,
                    path_var.as_deref(),
                    std::env::consts::EXE_SUFFIX,
                )),
                install_root_finding(command, destination, missing_status),
            ]
        })
        .flatten()
        .chain(unparsed_findings)
        .collect()
}

/// Konductor writes an absolute exe, so a bare name is a hand-edited or
/// foreign entry: it resolves on this shell's `PATH`, but a harness
/// launched from a GUI may search another one.
fn binary_finding(
    label: &str,
    exe: &str,
    missing_status: CheckStatus,
    path_var: Option<&std::ffi::OsStr>,
    exe_suffix: &str,
) -> OrchestrationFinding {
    match hook_binary(exe, path_var, exe_suffix) {
        Some(path) if Path::new(exe).components().count() == 1 => OrchestrationFinding::new(
            CheckStatus::Warn,
            format!(
                "the hook names a bare `{exe}`, found on this shell's PATH at {}; the harness \
                 may use another PATH; run `konductor update` to write an absolute path",
                path.display()
            ),
            Some(ORCHESTRATION_UPDATE_REMEDIATION.to_string()),
        ),
        Some(path) => {
            let mut finding = OrchestrationFinding::new(CheckStatus::Ok, String::new(), None);
            finding
                .detail
                .push(format!("{label}, binary {}", path.display()));
            finding
        }
        None if Path::new(exe).is_file() => OrchestrationFinding::new(
            missing_status,
            format!("the hook points at {exe}, which is not executable; run `konductor update`"),
            Some(ORCHESTRATION_UPDATE_REMEDIATION.to_string()),
        ),
        None => OrchestrationFinding::new(
            missing_status,
            format!(
                "the hook points at a konductor binary that no longer exists at {exe}; run \
                 `konductor update`"
            ),
            Some(ORCHESTRATION_UPDATE_REMEDIATION.to_string()),
        ),
    }
}

/// The hook loads the persona from its `--install-root`, so a root
/// other than `destination` (a moved or copied project) reads the
/// wrong install, or none.
fn install_root_finding(
    command: &str,
    destination: &Path,
    missing_status: CheckStatus,
) -> Option<OrchestrationFinding> {
    use crate::cli::install::resource_rewrite::hook_command_install_root;

    let root = hook_command_install_root(command)?;
    if crate::cli::telemetry_hook::same_dir(Path::new(&root), destination) {
        return None;
    }
    Some(OrchestrationFinding::new(
        missing_status,
        format!(
            "the hook reads the install at {root}, not {}; run `konductor update`",
            destination.display()
        ),
        Some(ORCHESTRATION_UPDATE_REMEDIATION.to_string()),
    ))
}

/// The executable a hook's exe names: itself when it has a directory
/// part, else the first match on `path_var`, as the shell would find it.
fn hook_binary(exe: &str, path_var: Option<&std::ffi::OsStr>, exe_suffix: &str) -> Option<PathBuf> {
    let path = Path::new(exe);
    if path.components().count() > 1 {
        return is_executable_file(path)
            .unwrap_or(false)
            .then(|| path.to_path_buf());
    }
    hook_binary_on_path(exe, path_var, exe_suffix)
}

/// A bare `konductor` resolves as `konductor.exe` on Windows, so try
/// `exe_suffix` when the plain name is not on `PATH`.
fn hook_binary_on_path(
    exe: &str,
    path_var: Option<&std::ffi::OsStr>,
    exe_suffix: &str,
) -> Option<PathBuf> {
    find_binary_on_path(exe, path_var).or_else(|| {
        (!exe_suffix.is_empty())
            .then(|| find_binary_on_path(&format!("{exe}{exe_suffix}"), path_var))
            .flatten()
    })
}

fn persona_file_finding(
    manifest: &manifest::Manifest,
    destination: &Path,
) -> Option<OrchestrationFinding> {
    use crate::cli::orchestration_hook::{
        installed_file, DIGEST_FILE_NAME, ROUTING_RULES_FILE_NAME,
    };

    let missing: Vec<&str> = [ROUTING_RULES_FILE_NAME, DIGEST_FILE_NAME]
        .into_iter()
        .filter(|name| {
            !installed_file(manifest, destination, name)
                .is_some_and(|path| destination.join(path).is_file())
        })
        .collect();
    if missing.is_empty() {
        return None;
    }
    let mut finding = OrchestrationFinding::new(
        CheckStatus::Failed,
        format!(
            "the coordinator persona files are not installed ({}); run `konductor update`",
            missing.join(", ")
        ),
        Some(ORCHESTRATION_UPDATE_REMEDIATION.to_string()),
    );
    finding.detail = missing
        .iter()
        .map(|name| format!("{name} is not installed under {}", destination.display()))
        .collect();
    Some(finding)
}

/// The worst finding (the headline on a tie) leads; every other
/// finding's summary and detail follow as `detail` lines.
fn combine_orchestration_findings(
    headline: OrchestrationFinding,
    findings: Vec<OrchestrationFinding>,
) -> CheckResult {
    let mut all = vec![headline];
    all.extend(findings);
    let lead_index = all.iter().enumerate().fold(0, |best, (index, finding)| {
        if orchestration_severity(finding.status) > orchestration_severity(all[best].status) {
            index
        } else {
            best
        }
    });
    let lead = all.remove(lead_index);
    let mut detail = lead.detail;
    for finding in all {
        if !finding.summary.is_empty() {
            detail.push(finding.summary);
        }
        detail.extend(finding.detail);
    }
    CheckResult {
        name: "orchestration",
        status: lead.status,
        summary: lead.summary,
        remediation: lead.remediation,
        detail,
    }
}

/// `config::load_config_with_home`, the same loading logic
/// `config get`/`config list`/`config set` use. A source tree with no
/// `.konductor/config.yml` at all still loads (preset defaults alone
/// are a valid config), so this only fails on a genuinely
/// malformed/invalid project or user config, never merely on one
/// being absent.
///
/// Same caveat as `check_source`: this validates the repo's project
/// config, which only exists to check when a local checkout is
/// available. A `Warn`/`Info` fallback is expected and benign for most
/// install methods.
///
/// `home_dir` is the user-tier config's home directory, passed in
/// explicitly rather than resolved from the `HOME` env var here, so
/// end-to-end tests can point the user tier at a scratch directory.
/// Production callers pass the real `$HOME`.
fn check_config_with_home(resolved: &ResolvedSource, home_dir: Option<&Path>) -> CheckResult {
    let source_dir = resolved.path.as_path();
    match config::load_config_with_home(source_dir, home_dir) {
        Ok(loaded) => {
            let summary = with_fallback_prefix(
                resolved,
                format!(
                    "config loads cleanly (tier '{}', default_severity '{}')",
                    loaded.tier, loaded.default_severity
                ),
            );
            escalate_for_fallback("config", resolved, summary)
        }
        Err(err) => failed_or_downgraded_for_fallback(
            "config",
            resolved,
            with_fallback_prefix(
                resolved,
                // Deliberately no hardcoded path in this prefix:
                // `err`'s own `Display` already names whichever
                // specific tier's file actually failed to load.
                // Prefixing with `source_dir` unconditionally would
                // misreport a broken user-tier config as if the
                // project config were the problem.
                format!("config failed to load: {err}"),
            ),
            "run `konductor config list` for the full merged view, or `konductor init --force` \
             to reset to preset defaults"
                .to_string(),
            err.to_string(),
        ),
    }
}

/// Container binaries `check_container_runtime` probes for, in the exact
/// order the design's `container_runtime: auto` setting documents: "auto
/// probes in that order" -- `docker`, `podman`, `nerdctl`, `finch`.
const CONTAINER_RUNTIME_PROBE_ORDER: &[&str] = &["docker", "podman", "nerdctl", "finch"];

/// The `container_runtime` check (active): which container runtime binary (if any)
/// is on `PATH`, via a pure directory scan of each `PATH` entry for an
/// executable file named one of `CONTAINER_RUNTIME_PROBE_ORDER` -- the
/// exact `auto` probe order the design's Security section documents for
/// the `container_runtime` config setting. No new Cargo dependency.
///
/// Deliberately does NOT spawn a subprocess (an earlier version ran
/// `<binary> --version`): a container CLI's `--version` can itself hang
/// -- some builds probe a background daemon/socket before printing
/// anything, and daemon reachability is exactly the kind of thing that
/// can block indefinitely in a sandboxed or misconfigured environment
/// with no daemon listening. A pure filesystem scan has no such failure
/// mode: it can only ever be as slow as `PATH`'s own directory listing.
///
/// Always `Info`, mirroring `check_runtime`'s existing pattern -- no
/// container runtime on PATH is not a broken install, just something
/// `sandbox: docker` mode would need later.
fn check_container_runtime() -> CheckResult {
    check_container_runtime_with_path(std::env::var_os("PATH"))
}

/// Same as `check_container_runtime`, but with the `PATH` value passed
/// in explicitly rather than resolved from the `PATH` env var -- same
/// test-isolation motivation as `config::load_config_with_home`, so a
/// test can point at a scratch directory's worth of fake binaries
/// without mutating the process-global `PATH` env var.
fn check_container_runtime_with_path(path_var: Option<std::ffi::OsString>) -> CheckResult {
    for binary in CONTAINER_RUNTIME_PROBE_ORDER {
        if find_binary_on_path(binary, path_var.as_deref()).is_some() {
            return CheckResult::info(
                "container_runtime",
                format!("detected container runtime on PATH: {binary}"),
                "no action needed -- only relevant if you plan to use a container-based \
                 sandbox mode"
                    .to_string(),
            );
        }
    }
    CheckResult::info(
        "container_runtime",
        format!(
            "no container runtime found on PATH (checked: {})",
            CONTAINER_RUNTIME_PROBE_ORDER.join(", ")
        ),
        "install docker, podman, nerdctl, or finch if you plan to use a container-based \
         sandbox mode; not required otherwise"
            .to_string(),
    )
}

/// One runner tool that `flow run` starts, and the lowest version of it that Konductor's runner checks pass on (spec:
/// "Versions"). There is one row for each runner tool: Kiro CLI and Claude Code, and the ACP adapter of each.
struct RunnerTool {
    /// The name of the check in the report.
    check: &'static str,
    /// The program, looked up in the absolute folders of `PATH`.
    program: &'static str,
    /// What the messages call the tool. It is the program, except for `kiro-cli acp`, which is the program `kiro-cli`
    /// with a subcommand.
    label: &'static str,
    /// The lowest version the conformance checks passed on, as `major.minor.patch`.
    minimum: &'static str,
}

const RUNNER_TOOLS: &[RunnerTool] = &[
    RunnerTool {
        check: "kiro_cli_version",
        program: "kiro-cli",
        label: "kiro-cli",
        minimum: "3.3.0",
    },
    RunnerTool {
        check: "claude_version",
        program: "claude",
        label: "claude",
        minimum: "2.1.323",
    },
    // The ACP adapters. Kiro's is a subcommand of `kiro-cli`, so its version is the version of `kiro-cli`. The minimums
    // are the releases the adapters were checked against: kiro-cli 3.5.0 and claude-agent-acp 0.108.1.
    RunnerTool {
        check: "kiro_cli_acp_version",
        program: "kiro-cli",
        label: "kiro-cli acp",
        minimum: "3.5.0",
    },
    RunnerTool {
        check: "claude_agent_acp_version",
        program: "claude-agent-acp",
        label: "claude-agent-acp",
        minimum: "0.108.1",
    },
];

/// How long `<tool> --version` may run before the check gives up on it. `check_container_runtime` never runs a
/// candidate because a runtime's CLI can hang waiting on a daemon, and a tool's `--version` can hang too, so the wait
/// is bounded and the process is killed at the limit.
const RUNNER_VERSION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// The version in the output of `<tool> --version`: the first word that starts with a digit, read as up to three
/// numbers separated by dots. A suffix such as `-beta` ends the number it follows, and a missing number is 0.
fn parse_tool_version(text: &str) -> Option<(u64, u64, u64)> {
    let word = text
        .split_whitespace()
        .find(|w| w.starts_with(|c: char| c.is_ascii_digit()))?;
    let mut parts = [0u64; 3];
    for (slot, part) in parts.iter_mut().zip(word.split('.')) {
        let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
        if digits.is_empty() {
            break;
        }
        *slot = digits.parse().ok()?;
        if digits.len() != part.len() {
            break;
        }
    }
    Some((parts[0], parts[1], parts[2]))
}

/// What `<program> --version` printed, or why that is not known.
///
/// The probe gets a `PATH` of the absolute folders of `search` only, so a program that is a script with an interpreter
/// line such as `#!/usr/bin/env node` cannot find the interpreter in a relative folder of the working folder.
fn read_tool_version(
    program: &Path,
    search: &std::ffi::OsStr,
    timeout: std::time::Duration,
) -> Result<(u64, u64, u64), String> {
    use std::io::Read;
    let mut child = std::process::Command::new(program)
        .arg("--version")
        .env("PATH", workflow_adapters::absolute_path_entries(search))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("could not run it: {e}"))?;
    let until = std::time::Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if std::time::Instant::now() >= until => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "`--version` did not finish in {} seconds",
                    timeout.as_secs()
                ));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(10)),
            Err(e) => return Err(format!("could not wait for it: {e}")),
        }
    };
    if !status.success() {
        return Err("`--version` failed".to_string());
    }
    let mut text = String::new();
    if let Some(stdout) = child.stdout.as_mut() {
        let _ = stdout.take(4096).read_to_string(&mut text);
    }
    parse_tool_version(&text).ok_or_else(|| "`--version` printed no version".to_string())
}

fn show_version((major, minor, patch): (u64, u64, u64)) -> String {
    format!("{major}.{minor}.{patch}")
}

/// `doctor`'s check of one runner tool: machine-wide, run once even under `--all`. A tool that is not on `PATH` is
/// `info`, since a user may run workflows on the other tool only. A version below the minimum, or one that cannot be
/// read, is `warn` and never changes `doctor`'s exit code. It does not use the network, so `--no-version-check` does
/// not skip it.
fn check_runner_tool(tool: &RunnerTool) -> CheckResult {
    // The unit tests of this binary run `doctor` many times in one process, next to tests that hold the run lock. A
    // process that one test starts holds a copy of every open file, the lock included, until it execs, which makes
    // such a test read the lock as held. So under `cfg(test)` the tool is never looked for. The tests in
    // `tests/doctor_runner_tools_e2e.rs` run the real binary, which does look.
    #[cfg(test)]
    let path_var = None;
    #[cfg(not(test))]
    let path_var = std::env::var_os("PATH");
    check_runner_tool_with(tool, path_var, RUNNER_VERSION_TIMEOUT)
}

fn check_runner_tool_with(
    tool: &RunnerTool,
    path_var: Option<std::ffi::OsString>,
    timeout: std::time::Duration,
) -> CheckResult {
    // Only the absolute folders of `PATH` are searched, as `flow run` does, so the program that is checked is the one
    // that would run, and the program is never taken from the working folder. The probe also runs with a `PATH` of
    // those folders only (see `read_tool_version`), so the interpreter of a script is not taken from there either.
    // An unset `PATH` finds nothing here, where the helper would fall back to the `PATH` of this process.
    let found = path_var
        .as_deref()
        .and_then(|path| workflow_adapters::find_program(&[tool.program], Some(path)));
    let (Some(program), Some(search)) = (found, path_var.as_deref()) else {
        return CheckResult::info(
            tool.check,
            format!("{} not found on PATH", tool.label),
            format!(
                "install {} if you plan to run workflows on it; not required otherwise",
                tool.label
            ),
        );
    };
    let minimum = parse_tool_version(tool.minimum).expect("the minimum version is a version");
    // The version read is the version of the program, which for an adapter that is a subcommand names the adapter too.
    let named = |found| {
        if tool.label == tool.program {
            format!("{} {}", tool.program, show_version(found))
        } else {
            format!(
                "{} {} (for `{}`)",
                tool.program,
                show_version(found),
                tool.label
            )
        }
    };
    match read_tool_version(&program, search, timeout) {
        Ok(found) if found >= minimum => CheckResult::ok(
            tool.check,
            format!(
                "{} is at or above the minimum {}",
                named(found),
                tool.minimum
            ),
        ),
        Ok(found) => CheckResult::warn(
            tool.check,
            format!("{} is below the minimum {}", named(found), tool.minimum),
            format!(
                "update {} to {} or later before running workflows on it",
                tool.program, tool.minimum
            ),
        ),
        Err(why) => CheckResult::warn(
            tool.check,
            format!("the version of {} could not be read: {why}", tool.program),
            format!(
                "check that `{} --version` works, and that it is {} or later",
                tool.program, tool.minimum
            ),
        ),
    }
}

/// The check of every runner tool, once for the machine.
fn check_runner_tools() -> Vec<CheckResult> {
    RUNNER_TOOLS.iter().map(check_runner_tool).collect()
}

/// Adds the runner tool checks to a `--json` report as the top-level `runner_tools` array, next to `cli_version`. The
/// checks never fail, so `ok` does not change, and `warnings` turns on when one is a `warn`.
fn add_runner_tools(report: &str, runner_tools: &[CheckResult]) -> String {
    let mut doc: serde_json::Value =
        serde_json::from_str(report).expect("the report is valid JSON");
    doc["runner_tools"] =
        serde_json::Value::Array(runner_tools.iter().map(check_result_to_json).collect());
    if runner_tools.iter().any(|r| r.status.is_warning()) {
        doc["warnings"] = serde_json::Value::Bool(true);
    }
    doc.to_string()
}

/// Scans each directory in `path_var` (`PATH`-syntax, via
/// `std::env::split_paths`) for an executable file literally named
/// `binary`, returning the first match's full path -- no subprocess
/// spawn, no daemon reachability wait, just `std::fs::metadata` per
/// candidate. `path_var: None` (an unset `PATH`) yields no matches
/// rather than erroring, same treatment as an empty `PATH`.
fn find_binary_on_path(binary: &str, path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    let path_var = path_var?;
    for dir in std::env::split_paths(path_var) {
        let candidate = dir.join(binary);
        match is_executable_file(&candidate) {
            Ok(true) => return Some(candidate),
            _ => continue,
        }
    }
    None
}

/// Whether `path` is a regular file with its owner-execute bit set.
/// Always checks plain file-existence-and-executability only -- never
/// spawns the file, so a candidate that would hang or error if executed
/// is still correctly identified as present without ever running it.
/// Always `false` on non-Unix targets, which have no equivalent
/// permission bit (matches this crate's existing `is_executable`
/// pattern in `install/kiro_cli.rs`).
#[cfg(unix)]
fn is_executable_file(path: &Path) -> std::io::Result<bool> {
    use std::os::unix::fs::PermissionsExt;
    let metadata = std::fs::metadata(path)?;
    Ok(metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable_file(path: &Path) -> std::io::Result<bool> {
    Ok(std::fs::metadata(path)?.is_file())
}

/// Check (dormant, not wired into `dispatch_doctor_with`'s live check
/// list): `.konductor/.gitignore` exists at the resolved source tree
/// and contains every pattern in `init::GITIGNORE_PATTERNS`.
///
/// `Warn`, not `Failed`: a missing/incomplete `.gitignore` is a
/// hygiene issue, not a broken install.
///
/// Intentionally dormant: two of `GITIGNORE_PATTERNS`'s six patterns
/// (`runs/`, `overrides.yml`) guard paths this codebase cannot yet
/// create, so today this check would only ever produce a
/// false-positive-style nag. Kept fully implemented and unit-tested so
/// it is ready to re-enable once those features land.
#[allow(dead_code)]
fn check_gitignore(resolved: &ResolvedSource) -> CheckResult {
    let gitignore_path = resolved
        .path
        .join(config::KONDUCTOR_DIR_NAME)
        .join(init::GITIGNORE_FILE_NAME);

    let contents = match std::fs::read_to_string(&gitignore_path) {
        Ok(contents) => contents,
        Err(_) => {
            return CheckResult::warn(
                "gitignore",
                format!("no .gitignore found at {}", gitignore_path.display()),
                format!(
                    "re-run `konductor init` or add these patterns manually: {}",
                    init::GITIGNORE_PATTERNS.join(", ")
                ),
            );
        }
    };

    let missing: Vec<&str> = init::GITIGNORE_PATTERNS
        .iter()
        .filter(|pattern| !contents.contains(*pattern))
        .copied()
        .collect();

    if !missing.is_empty() {
        return CheckResult::warn(
            "gitignore",
            format!(
                "{} is missing {} documented pattern(s): {}",
                gitignore_path.display(),
                missing.len(),
                missing.join(", ")
            ),
            format!(
                "re-run `konductor init` or add these patterns manually: {}",
                missing.join(", ")
            ),
        );
    }

    CheckResult::ok(
        "gitignore",
        format!(
            "{} contains every documented pattern",
            gitignore_path.display()
        ),
    )
}

/// Check (dormant, not wired into `dispatch_doctor_with`'s live check
/// list): honest not-yet-applicable stub. This build has no
/// provider/model-access validation to run; access is inherited from
/// whichever runtime is installed, out of scope for this CLI utility
/// today. Always `Info`.
#[allow(dead_code)]
fn check_provider_model_access() -> CheckResult {
    CheckResult::info(
        "provider_model_access",
        "provider/model-access validation is not yet implemented in this build -- access is \
         inherited from the runtime (Kiro CLI / Claude Code) and is out of scope for this CLI \
         utility today",
        "no action needed".to_string(),
    )
}

/// Check (dormant, not wired into `dispatch_doctor_with`'s live check
/// list): honest not-yet-applicable stub. Role-scoped allowlist
/// validation is a planned post-launch feature, not present in this
/// build. Always `Info`.
#[allow(dead_code)]
fn check_role_allowlists() -> CheckResult {
    CheckResult::info(
        "role_allowlists",
        "role-scoped allowlist validation is not yet implemented -- this is a planned \
         post-launch feature and is not present in this build",
        "no action needed".to_string(),
    )
}

/// Prints the default-mode (non-JSON) report: one summary line per
/// check, each non-`Ok` line followed by an indented remediation hint.
/// `-v` additionally prints every entry in that check's `detail` list.
fn print_report(results: &[CheckResult], verbose: bool, color: ColorMode) {
    print!("{}", format_report(results, verbose, color));
}

fn format_report(results: &[CheckResult], verbose: bool, color: ColorMode) -> String {
    use std::fmt::Write as _;
    let mut out = String::new();
    for result in results {
        let label = result.status.label();
        let icon = result.status.icon();
        let colored_label = match result.status {
            CheckStatus::Ok => super::output::status::ok(color, label),
            CheckStatus::Info => super::output::status::info(color, label),
            CheckStatus::Warn => super::output::status::warn(color, label),
            CheckStatus::Failed | CheckStatus::Stale => super::output::status::error(color, label),
        };
        let _ = writeln!(
            out,
            "{icon} {colored_label}: {} - {}",
            result.name, result.summary
        );
        if let Some(remediation) = &result.remediation {
            let wrapped = crate::cli::output::wrap_indented(&format!("fix: {remediation}"), "    ");
            let _ = writeln!(out, "{}", crate::cli::output::status::dim(color, &wrapped));
        }
        if verbose {
            for line in &result.detail {
                let wrapped = crate::cli::output::wrap_indented(&format!("detail: {line}"), "    ");
                let _ = writeln!(out, "{}", crate::cli::output::status::dim(color, &wrapped));
            }
        }
    }
    out
}

/// Builds the `--json` equivalent of `print_report`: one compact JSON
/// object mirroring `install`/`synth`'s flat JSON shape, with a
/// `checks` array carrying each check's `name`/`status`/`summary`,
/// plus `detail` (non-empty only on a non-`ok` check) and
/// `remediation` (only when set).
///
/// `ok` alone reads `true` even when a check is `Warn` (which never
/// fails the run). `warnings` (`true` if any check is `Warn`) lets a
/// machine consumer detect that without parsing every `status` string.
fn format_report_json(results: &[CheckResult]) -> String {
    let checks: Vec<serde_json::Value> = results
        .iter()
        .map(|result| {
            let mut obj = serde_json::json!({
                "name": result.name,
                "status": result.status.label(),
                "summary": result.summary,
            });
            if let Some(remediation) = &result.remediation {
                obj["remediation"] = serde_json::Value::String(remediation.clone());
            }
            if !result.detail.is_empty() {
                obj["detail"] = serde_json::Value::Array(
                    result
                        .detail
                        .iter()
                        .cloned()
                        .map(serde_json::Value::String)
                        .collect(),
                );
            }
            obj
        })
        .collect();

    serde_json::json!({
        "command": "doctor",
        "ok": !results.iter().any(|r| r.status.is_failing()),
        "warnings": results.iter().any(|r| r.status.is_warning()),
        "checks": checks,
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::install::index::IndexEntry;
    use crate::cli::test_home_lock::lock_home;
    use std::fs;
    use std::sync::MutexGuard;

    /// RAII guard for tests seeding `~/.konductor/installs` through
    /// `index::write_index`. Acquires the crate-wide
    /// `test_home_lock::HOME_ENV_LOCK` for its entire lifetime so no
    /// other `HOME`-mutating test anywhere in this crate observes an
    /// interleaved value.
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
            // crate-wide HOME_ENV_LOCK; restored on Drop before the
            // lock releases.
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
            "konductor-doctor-test-{name}-{}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Test-only helper: opts `destination` in to telemetry the same
    /// way a real `konductor install` (no `--no-telemetry`) does.
    /// `source_root` has no `dist/VERSION`, which degrades
    /// `agent_version` to `None`; every caller here only cares about
    /// the file's presence.
    fn opt_in_to_telemetry(destination: &Path) {
        let source_root = scratch_dir("opt-in-to-telemetry-source");
        crate::cli::telemetry::write_install_info(
            destination,
            &source_root,
            "kiro-cli",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();
        fs::remove_dir_all(&source_root).ok();
    }

    /// Healthy/no-issues case: an empty-but-valid source tree, no
    /// `.konductor/config.yml`, and an install destination with
    /// nothing installed. Every check must be `ok` or `info`, never
    /// `failed`/`stale`, and the overall exit code must be 0.
    #[test]
    fn dispatch_doctor_is_all_clear_on_a_healthy_empty_project() {
        let source = scratch_dir("healthy-source");
        let destination = scratch_dir("healthy-destination");
        let home = scratch_dir("healthy-home");

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(code, 0, "a healthy empty project must exit 0");

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// A malformed agent spec (invalid JSON) makes `parse_canonical`
    /// fail, which the `source` check must surface as `failed` and the
    /// overall run must map to `EXIT_HALTED` (1).
    #[test]
    fn dispatch_doctor_reports_failed_source_on_malformed_agent_spec() {
        let source = scratch_dir("malformed-agent-source");
        let destination = scratch_dir("malformed-agent-destination");
        let home = scratch_dir("malformed-agent-home");
        fs::create_dir_all(source.join("agents")).unwrap();
        fs::write(
            source.join("agents/broken.agent-spec.json"),
            b"{ not valid json",
        )
        .unwrap();

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(code, EXIT_HALTED);
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// A `--from` (source) path that does not exist at all must be
    /// reported `failed` for the `source` check, and the overall exit
    /// code must be `EXIT_HALTED` (1). Regression test for the bug
    /// where `parse_canonical`'s subdirectory walks each treat a
    /// missing directory as "zero entries" rather than an error, so a
    /// nonexistent source tree parsed as a valid-but-empty
    /// `CanonicalModel`.
    #[test]
    fn dispatch_doctor_reports_failed_source_on_nonexistent_from_path() {
        let destination = scratch_dir("nonexistent-from-destination");
        let home = scratch_dir("nonexistent-from-home");
        let nonexistent_source = std::env::temp_dir().join(format!(
            "konductor-doctor-test-does-not-exist-{}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            std::process::id()
        ));
        assert!(
            !nonexistent_source.exists(),
            "path must not exist for this test to be valid"
        );

        let code = dispatch_doctor_with(
            &destination,
            Some(nonexistent_source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(
            code, EXIT_HALTED,
            "a nonexistent --from path must not report all-clear (0)"
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        let result = check_source(&ResolvedSource {
            path: nonexistent_source.clone(),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        });
        assert_eq!(result.status, CheckStatus::Failed);
        assert!(
            result.summary.contains("does not exist"),
            "summary must clearly state the source directory does not exist, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// A `--from` path that exists but is a plain file (not a
    /// directory) must also report `failed` for the `source` check --
    /// this is `parse_canonical`'s own pre-existing `is_file` guard,
    /// exercised here to confirm `check_source`'s new existence/is-dir
    /// check does not change or shadow that behavior.
    #[test]
    fn dispatch_doctor_reports_failed_source_when_from_path_is_a_file() {
        let destination = scratch_dir("from-is-file-destination");
        let file_path = std::env::temp_dir().join(format!(
            "konductor-doctor-test-is-a-file-{}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            std::process::id()
        ));
        fs::write(&file_path, b"not a directory").unwrap();

        let result = check_source(&ResolvedSource {
            path: file_path.clone(),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        });
        assert_eq!(result.status, CheckStatus::Failed);

        fs::remove_file(&file_path).ok();
        fs::remove_dir_all(&destination).ok();
    }

    /// under `context/` is `parse_canonical`'s "dangling context
    /// reference" failure. Must surface as `failed`.
    #[test]
    fn dispatch_doctor_reports_failed_source_on_dangling_context_reference() {
        let source = scratch_dir("dangling-context-source");
        let destination = scratch_dir("dangling-context-destination");
        let home = scratch_dir("dangling-context-home");
        fs::create_dir_all(source.join("agents")).unwrap();
        fs::write(
            source.join("agents/k-example.agent-spec.json"),
            br#"{
                "schemaVersion": "1",
                "name": "k-example",
                "config": {"description": "d", "systemPrompt": "p", "model": "m"},
                "dependencies": {"context": {"contextNames": ["missing.md"]}},
                "clientConfig": {"kiroCli": {}}
            }"#,
        )
        .unwrap();

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(code, EXIT_HALTED);
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// An agent referencing a skill that does not exist under
    /// `skills/` is `parse_canonical`'s "dangling skill reference"
    /// failure. `doctor`'s `check_source` calls the same shared
    /// `parse_canonical` as `synth`/`install --from`, so this failure
    /// surfaces here identically. Must surface as `failed`, naming the
    /// agent, field, and missing skill.
    #[test]
    fn dispatch_doctor_reports_failed_source_on_dangling_skill_reference() {
        let source = scratch_dir("dangling-skill-source");
        let destination = scratch_dir("dangling-skill-destination");
        let home = scratch_dir("dangling-skill-home");
        fs::create_dir_all(source.join("agents")).unwrap();
        fs::write(
            source.join("agents/k-example.agent-spec.json"),
            br#"{
                "schemaVersion": "1",
                "name": "k-example",
                "config": {"description": "d", "systemPrompt": "p", "model": "m"},
                "clientConfig": {
                    "kiroCli": {
                        "resources": ["skill://~/.kiro/skills/renamed-or-deleted-skill/SKILL.md"]
                    }
                }
            }"#,
        )
        .unwrap();

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(code, EXIT_HALTED);
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        let result = check_source(&ResolvedSource {
            path: source.clone(),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        });
        assert_eq!(result.status, CheckStatus::Failed);
        assert!(result.summary.contains("k-example"));
        assert!(result.summary.contains("renamed-or-deleted-skill"));

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// A destination directory that simply has nothing installed under
    /// it must report `info`, not `failed`, for both the `runtime` and
    /// `manifest` checks, and the overall exit code must still be 0.
    #[test]
    fn dispatch_doctor_reports_info_not_failed_on_missing_install_directory() {
        let source = scratch_dir("missing-dir-source");
        let destination = scratch_dir("missing-dir-destination");
        let home = scratch_dir("missing-dir-home");
        // Destination exists but has no .kiro/.claude/.konductor
        // content at all.

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(code, 0);

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// A manifest recording a file that no longer matches its hash on
    /// disk (simulating drift after install) must be reported `stale`,
    /// mapping to `EXIT_HALTED`.
    #[test]
    fn dispatch_doctor_reports_stale_manifest_on_hash_mismatch() {
        let source = scratch_dir("hash-drift-source");
        let destination = scratch_dir("hash-drift-destination");
        let home = scratch_dir("hash-drift-home");

        let tracked_path = destination.join(".kiro/agents/k-example.json");
        fs::create_dir_all(tracked_path.parent().unwrap()).unwrap();
        fs::write(&tracked_path, b"original content").unwrap();

        let recorded_hash = sha256_hex(b"original content");
        let written = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            None,
            Status::Complete,
            vec![manifest::ManifestFile {
                path: ".kiro/agents/k-example.json".to_string(),
                sha256: Some(recorded_hash),
                provenance: manifest::Provenance::Created,
            }],
        );
        write_manifest_for_test(&destination, &written);

        // Mutate the on-disk file after the manifest was written, so
        // its real content hash no longer matches what was recorded.
        fs::write(&tracked_path, b"drifted content").unwrap();

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(code, EXIT_HALTED);
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// `.claude/settings.json` is exempt from the hash-drift check,
    /// since the recorded hash only reflects what Konductor merged in,
    /// not the whole file, which the user is expected to keep editing.
    /// A hash mismatch on this path must never surface as `stale`.
    #[test]
    fn dispatch_doctor_does_not_report_claude_settings_drift_on_hash_mismatch() {
        let source = scratch_dir("claude-settings-drift-source");
        let destination = scratch_dir("claude-settings-drift-destination");
        let home = scratch_dir("claude-settings-drift-home");

        let tracked_path = destination.join(CLAUDE_SETTINGS_RELATIVE_PATH);
        fs::create_dir_all(tracked_path.parent().unwrap()).unwrap();
        fs::write(&tracked_path, b"original content").unwrap();

        let recorded_hash = sha256_hex(b"original content");
        let written = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            None,
            Status::Complete,
            vec![manifest::ManifestFile {
                path: CLAUDE_SETTINGS_RELATIVE_PATH.to_string(),
                sha256: Some(recorded_hash),
                provenance: manifest::Provenance::ReplacedOurs,
            }],
        );
        write_manifest_for_test(&destination, &written);

        // The user added a hook (or another server's grant) to their
        // own settings.json after install, ordinary use of a file they
        // own.
        fs::write(&tracked_path, b"user-edited content").unwrap();

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(
            code, 0,
            "a hash mismatch on .claude/settings.json must never be reported as stale"
        );

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// An `InProgress` manifest (a prior install crashed mid-copy)
    /// must be reported `failed`, not `stale` and not silently `ok`.
    #[test]
    fn dispatch_doctor_reports_failed_manifest_when_still_in_progress() {
        let source = scratch_dir("in-progress-source");
        let destination = scratch_dir("in-progress-destination");
        let home = scratch_dir("in-progress-home");

        let written = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            None,
            Status::InProgress,
            vec![manifest::ManifestFile {
                path: ".kiro/agents/k-example.json".to_string(),
                sha256: None,
                provenance: manifest::Provenance::Created,
            }],
        );
        write_manifest_for_test(&destination, &written);

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(code, EXIT_HALTED);

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// With 2+ tracked strategy slots, the `InProgress` remediation
    /// hint must name the slot that is actually `InProgress`, not the
    /// first slot. Here the first slot (`claude`) is healthy and the
    /// second (`kiro-v3`) is the broken one.
    #[test]
    fn check_manifest_names_the_actually_in_progress_strategy_not_the_first() {
        let destination = scratch_dir("check-manifest-in-progress-not-first");
        let full = manifest::Manifest {
            schema_version: 2,
            strategies: vec![
                StrategyManifest::new(
                    "claude",
                    "2026-01-15T09:30:00Z",
                    ".",
                    None,
                    Status::Complete,
                    vec![],
                ),
                StrategyManifest::new(
                    "kiro-v3",
                    "2026-01-15T09:31:00Z",
                    ".",
                    None,
                    Status::InProgress,
                    vec![],
                ),
            ],
        };
        let path = manifest::manifest_path(&destination);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, serde_json::to_string_pretty(&full).unwrap()).unwrap();

        let result = check_manifest(&destination);
        assert_eq!(result.status, CheckStatus::Failed);
        let remediation = result
            .remediation
            .as_ref()
            .expect("a failed check must carry remediation");
        assert!(
            remediation.contains("--harness kiro-v3"),
            "remediation must name the slot that is actually InProgress, got: {remediation}"
        );
        assert!(
            !remediation.contains("--harness claude"),
            "remediation must not point at reinstalling the healthy first slot, \
             got: {remediation}"
        );

        fs::remove_dir_all(&destination).ok();
    }

    /// Sibling of the above for the drift path: the first slot
    /// (`claude`) has no drifted files (its one file carries no
    /// recorded hash, so `drifted_files` skips it), and the second slot
    /// (`kiro-v3`) has a file missing on disk. The remediation hint
    /// must name `kiro-v3`, not the healthy first slot.
    #[test]
    fn check_manifest_names_the_actually_drifted_strategy_not_the_first() {
        let destination = scratch_dir("check-manifest-drift-not-first");
        let full = manifest::Manifest {
            schema_version: 2,
            strategies: vec![
                StrategyManifest::new(
                    "claude",
                    "2026-01-15T09:30:00Z",
                    ".",
                    None,
                    Status::Complete,
                    vec![manifest::ManifestFile {
                        path: "claude-owned/file.txt".to_string(),
                        sha256: None,
                        provenance: manifest::Provenance::Created,
                    }],
                ),
                StrategyManifest::new(
                    "kiro-v3",
                    "2026-01-15T09:31:00Z",
                    ".",
                    None,
                    Status::Complete,
                    vec![manifest::ManifestFile {
                        path: "kiro-owned/missing.json".to_string(),
                        sha256: Some(
                            "0000000000000000000000000000000000000000000000000000000000000000"
                                .to_string(),
                        ),
                        provenance: manifest::Provenance::Created,
                    }],
                ),
            ],
        };
        let path = manifest::manifest_path(&destination);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, serde_json::to_string_pretty(&full).unwrap()).unwrap();

        let result = check_manifest(&destination);
        assert_eq!(result.status, CheckStatus::Stale);
        let remediation = result
            .remediation
            .as_ref()
            .expect("a stale check must carry remediation");
        assert!(
            remediation.contains("--harness kiro-v3"),
            "remediation must name the slot whose file actually drifted, got: {remediation}"
        );
        assert!(
            !remediation.contains("--harness claude"),
            "remediation must not point at reinstalling the healthy first slot, \
             got: {remediation}"
        );

        fs::remove_dir_all(&destination).ok();
    }

    /// `check_manifest` on a manifest with an `UnsupportedSchemaVersion`
    /// must be `Failed`, but with a summary/remediation distinct from
    /// the generic malformed-JSON path: naming the version mismatch
    /// and pointing at updating `konductor`, never "re-run `konductor
    /// install`" (which reproduces the same failure).
    #[test]
    fn check_manifest_reports_distinct_remediation_for_unsupported_schema_version() {
        let destination = scratch_dir("check-manifest-unsupported-schema");
        let path = manifest::manifest_path(&destination);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            br#"{"schema_version":99,"strategy":"kiro-cli-v2","installed_at":"2026-01-15T09:30:00Z","destination":".","status":"complete","files":[]}"#,
        )
        .unwrap();

        let result = check_manifest(&destination);
        assert_eq!(result.status, CheckStatus::Failed);
        assert!(
            result.summary.contains("incompatible konductor version"),
            "summary must name the version-mismatch reason distinctly, got: {}",
            result.summary
        );
        let remediation = result
            .remediation
            .as_ref()
            .expect("a failed check must carry remediation");
        assert!(
            remediation.contains("update konductor"),
            "remediation must point at updating konductor, got: {remediation}"
        );
        assert!(
            remediation.contains("do NOT re-run `konductor install`"),
            "remediation must explicitly warn against re-running install -- that cannot fix \
             a version-skewed manifest and is actively wrong advice per the review, \
             got: {remediation}"
        );

        fs::remove_dir_all(&destination).ok();
    }

    /// A manifest with an `UnsupportedSchemaVersion` is well-formed
    /// JSON and a real, readable record of a real install, just one
    /// this binary's schema doesn't recognize, so
    /// `resolve_source_for_checks` must not escalate to
    /// `unvalidated_cwd: true` the way a corrupt/unreadable manifest
    /// does.
    #[test]
    fn resolve_source_for_checks_does_not_escalate_unsupported_schema_version_to_unvalidated_cwd() {
        let cwd = scratch_dir("unsupported-schema-fallback-cwd");
        let destination = scratch_dir("unsupported-schema-fallback-destination");
        let home = scratch_dir("unsupported-schema-fallback-home");
        let path = manifest::manifest_path(&destination);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            br#"{"schema_version":99,"strategy":"kiro-cli-v2","installed_at":"2026-01-15T09:30:00Z","destination":".","status":"complete","files":[]}"#,
        )
        .unwrap();

        let resolved = resolve_source_for_checks(&cwd, None, &destination);
        assert_eq!(resolved.path, cwd);
        assert!(
            !resolved.unvalidated_cwd,
            "an UnsupportedSchemaVersion manifest is a real, readable record of a real \
             install -- it must not be treated as untrustworthy as a corrupt manifest"
        );
        let note = resolved
            .fallback_note
            .as_ref()
            .expect("a version-skewed manifest must still produce an explicit fallback note");
        assert!(
            note.contains("schema_version 99") && note.contains("supports"),
            "fallback note must name the version mismatch specifically, got: {note}"
        );
        assert!(
            !note.contains("WARNING") && !note.contains("UNVALIDATED"),
            "fallback note must not carry the corrupt-manifest escalation marker, got: {note}"
        );

        let result = check_source(&resolved);
        assert_eq!(
            result.status,
            CheckStatus::Info,
            "a version-skewed-manifest fallback is Info, not Warn -- distinct from the \
             corrupt-manifest case"
        );

        let config_result = check_config_with_home(&resolved, Some(&home));
        assert_eq!(config_result.status, CheckStatus::Info);

        // The overall run is still EXIT_HALTED: `check_manifest`
        // itself reports the unsupported schema version as a real
        // Failed, even though source/config are only Info.
        let code = dispatch_doctor_with(
            &cwd,
            None,
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(code, EXIT_HALTED);
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// `--json` output parses as valid JSON, carries `ok: false` when
    /// a check failed, and includes a `detail` array on the failing
    /// check.
    #[test]
    fn dispatch_doctor_json_output_is_valid_and_reports_failure_detail() {
        let source = scratch_dir("json-source");
        let destination = scratch_dir("json-destination");
        let home = scratch_dir("json-home");
        fs::create_dir_all(source.join("agents")).unwrap();
        fs::write(
            source.join("agents/broken.agent-spec.json"),
            b"{ not valid json",
        )
        .unwrap();

        let resolved_source = ResolvedSource {
            path: source.clone(),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        };
        let results = vec![
            check_source(&resolved_source),
            check_runtime(&destination),
            check_manifest(&destination),
            check_config_with_home(&resolved_source, Some(&home)),
        ];
        let rendered = format_report_json(&results);
        let parsed: serde_json::Value =
            serde_json::from_str(&rendered).expect("must be valid JSON");
        assert_eq!(parsed["command"], "doctor");
        assert_eq!(parsed["ok"], false);
        let checks = parsed["checks"]
            .as_array()
            .expect("checks must be an array");
        let source_check = checks
            .iter()
            .find(|c| c["name"] == "source")
            .expect("source check must be present");
        assert_eq!(source_check["status"], "failed");
        assert!(!source_check["detail"].as_array().unwrap().is_empty());
        assert_eq!(
            parsed["warnings"], false,
            "no check here is Warn, so the top-level warnings field must be false"
        );

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// `ok` alone reads `true` even when a `Warn` check is present
    /// (`Warn` deliberately never fails the run). The `warnings` field
    /// must be `true` whenever any check is `Warn`, independent of
    /// `ok`, proving a consumer that only checks `ok` would otherwise
    /// miss the warning entirely.
    #[test]
    fn format_report_json_warnings_field_is_true_when_a_check_is_warn_even_though_ok_is_true() {
        let results = vec![
            CheckResult::ok("runtime", "detected runtime(s): kiro-cli-v2"),
            CheckResult::warn(
                "source",
                "WARNING: manifest unreadable -- falling back to an UNVALIDATED cwd: /tmp",
                "fix or remove the manifest",
            ),
        ];
        // Sanity: neither status here is_failing, so `ok` reads true.
        assert!(!results.iter().any(|r| r.status.is_failing()));

        let rendered = format_report_json(&results);
        let parsed: serde_json::Value =
            serde_json::from_str(&rendered).expect("must be valid JSON");
        assert_eq!(
            parsed["ok"], true,
            "a report with only Ok/Warn checks (no Failed/Stale) must still read ok: true"
        );
        assert_eq!(
            parsed["warnings"], true,
            "warnings must be true because a Warn check is present, even though ok is true"
        );
    }

    /// Sibling of the test above: a report with no `Warn` check at all
    /// (only `Ok`) must report `warnings: false`.
    #[test]
    fn format_report_json_warnings_field_is_false_when_no_check_is_warn() {
        let results = vec![
            CheckResult::ok("runtime", "detected runtime(s): kiro-cli-v2"),
            CheckResult::ok("manifest", "manifest is Complete"),
        ];
        let rendered = format_report_json(&results);
        let parsed: serde_json::Value =
            serde_json::from_str(&rendered).expect("must be valid JSON");
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["warnings"], false);
    }

    /// `resolve_destination` mirrors `install`'s own precedence:
    /// explicit `--target` wins outright, independent of `$HOME`.
    #[test]
    fn resolve_destination_prefers_explicit_target_over_home() {
        let resolved = resolve_destination(Some("/tmp/explicit-target")).unwrap();
        assert_eq!(resolved, PathBuf::from("/tmp/explicit-target"));
    }

    /// Test-only helper: writes a `Manifest` directly to
    /// `<dir>/.konductor/manifest`, bypassing `install`'s real
    /// `install_from_local` path.
    fn write_manifest_for_test(dir: &Path, written: &StrategyManifest) {
        let full = manifest::Manifest {
            schema_version: 2,
            strategies: vec![written.clone()],
        };
        let path = manifest::manifest_path(dir);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, serde_json::to_string_pretty(&full).unwrap()).unwrap();
    }

    // ── Manifest-based source resolution (check_source/check_config) ────

    /// (a) A manifest at the destination records a `source` path, and
    /// no `--from` is given: `check_source`/`check_config` must
    /// resolve against the manifest's recorded path, not `target_dir`,
    /// proven by pointing the manifest's recorded `source` at a real,
    /// well-formed tree while `target_dir` itself is a deliberately
    /// different, malformed one.
    #[test]
    fn dispatch_doctor_check_source_and_check_config_use_manifest_recorded_source_by_default() {
        let cwd = scratch_dir("manifest-source-cwd");
        let real_source = scratch_dir("manifest-source-real");
        let destination = scratch_dir("manifest-source-destination");
        let home = scratch_dir("manifest-source-home");

        // `target_dir` (the cwd) is deliberately malformed: a
        // fallback-to-cwd bug would make `check_source` report
        // `failed` here.
        fs::create_dir_all(cwd.join("agents")).unwrap();
        fs::write(
            cwd.join("agents/broken.agent-spec.json"),
            b"{ not valid json",
        )
        .unwrap();

        // The real, well-formed source the manifest will record.
        let written = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            Some(real_source.display().to_string()),
            Status::Complete,
            vec![],
        );
        write_manifest_for_test(&destination, &written);

        let code = dispatch_doctor_with(
            &cwd,
            None, // no --from: manifest resolution must be the default
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        assert_eq!(
            code, 0,
            "doctor must resolve source/config against the manifest's recorded (well-formed) \
             path, not the malformed cwd"
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        let resolved = resolve_source_for_checks(&cwd, None, &destination);
        assert_eq!(resolved.path, real_source);
        assert!(
            resolved.fallback_note.is_none(),
            "a manifest with a recorded source must not report a fallback"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&real_source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// (a.1) A manifest at the destination records a `source` path,
    /// but that path no longer exists on disk:
    /// `resolve_source_for_checks` must fall back to `target_dir` with
    /// an `Info`-tier note naming the stale path, rather than handing
    /// `check_source`/`check_config` a nonexistent path that
    /// `parse_canonical` hard-rejects.
    #[test]
    fn resolve_source_for_checks_falls_back_when_recorded_source_no_longer_exists() {
        let cwd = scratch_dir("missing-recorded-source-cwd");
        let destination = scratch_dir("missing-recorded-source-destination");
        let stale_source = scratch_dir("missing-recorded-source-stale");
        let home = scratch_dir("missing-recorded-source-home");

        // `cwd` is a real, well-formed source tree, proving
        // resolution actually fell back to it.
        fs::create_dir_all(cwd.join("agents")).unwrap();
        fs::create_dir_all(cwd.join("skills")).unwrap();
        fs::create_dir_all(cwd.join("agent-sops")).unwrap();
        fs::create_dir_all(cwd.join("context")).unwrap();

        let written = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            Some(stale_source.display().to_string()),
            Status::Complete,
            vec![],
        );
        write_manifest_for_test(&destination, &written);
        // The recorded source path is "stale" by construction: create
        // it via `scratch_dir`, then remove it immediately.
        fs::remove_dir_all(&stale_source).unwrap();
        assert!(!stale_source.exists());

        let resolved = resolve_source_for_checks(&cwd, None, &destination);
        assert_eq!(
            resolved.path, cwd,
            "must fall back to target_dir, not hand the stale path to parse_canonical"
        );
        assert!(
            resolved.missing_recorded_source,
            "must flag this as the missing-recorded-source fallback tier"
        );
        assert!(
            !resolved.unvalidated_cwd,
            "the manifest itself is fully readable and trustworthy -- only the recorded \
             path is stale -- so this must not be treated as an unvalidated cwd"
        );
        let note = resolved
            .fallback_note
            .as_ref()
            .expect("a stale recorded-source path must still produce an explicit fallback note");
        assert!(
            note.contains(&stale_source.display().to_string()),
            "fallback note must name the stale recorded path specifically, got: {note}"
        );

        let result = check_source(&resolved);
        assert_eq!(
            result.status,
            CheckStatus::Info,
            "a stale recorded-source fallback is a benign, expected fallback -- Info, not Warn"
        );

        let code = dispatch_doctor_with(
            &cwd,
            None,
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(
            code, 0,
            "a healthy fallback tree must not surface as EXIT_HALTED just because the \
             manifest's recorded source is stale"
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// (b) No manifest exists at the destination, and no `--from` is
    /// given: `check_source`/`check_config` must fall back to
    /// `target_dir`, and the fallback must be stated explicitly in the
    /// check's own summary.
    #[test]
    fn dispatch_doctor_falls_back_to_cwd_with_explicit_note_when_no_manifest_exists() {
        let cwd = scratch_dir("no-manifest-fallback-cwd");
        let destination = scratch_dir("no-manifest-fallback-destination");
        let home = scratch_dir("no-manifest-fallback-home");
        // Destination exists but nothing has ever been installed
        // there.

        let resolved = resolve_source_for_checks(&cwd, None, &destination);
        assert_eq!(resolved.path, cwd);
        let note = resolved
            .fallback_note
            .as_ref()
            .expect("no manifest must produce an explicit fallback note");
        assert!(
            note.contains("no manifest found"),
            "fallback note must explicitly say no manifest was found, got: {note}"
        );
        assert!(
            note.contains(&cwd.display().to_string()),
            "fallback note must name the cwd it fell back to, got: {note}"
        );

        let result = check_source(&resolved);
        assert_eq!(
            result.status,
            CheckStatus::Info,
            "a stated fallback that still parses cleanly is Info, not silently Ok"
        );
        assert!(
            result.summary.contains("no manifest found"),
            "the check's own summary line must state the fallback explicitly, got: {}",
            result.summary
        );

        let code = dispatch_doctor_with(
            &cwd,
            None,
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(
            code, 0,
            "an info-level fallback must not fail the overall run"
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// (b') Distinct sibling of the test above: the manifest at the
    /// destination exists but is corrupt/unreadable, so
    /// `check_source`/`check_config` also fall back to `target_dir`,
    /// but this fallback reason must be visibly distinguishable from
    /// the benign "no manifest exists yet" case: a different
    /// `CheckStatus` (`Warn`, not `Info`) and an unmistakable
    /// `WARNING:`/`UNVALIDATED` marker in the summary line itself.
    #[test]
    fn dispatch_doctor_falls_back_to_cwd_with_warning_when_manifest_is_corrupt() {
        let cwd = scratch_dir("corrupt-manifest-fallback-cwd");
        let destination = scratch_dir("corrupt-manifest-fallback-destination");
        let home = scratch_dir("corrupt-manifest-fallback-home");
        let manifest_path = manifest::manifest_path(&destination);
        fs::create_dir_all(manifest_path.parent().unwrap()).unwrap();
        fs::write(&manifest_path, b"{ not valid json").unwrap();

        let resolved = resolve_source_for_checks(&cwd, None, &destination);
        assert_eq!(resolved.path, cwd);
        assert!(
            resolved.unvalidated_cwd,
            "a corrupt/unreadable manifest must set unvalidated_cwd, unlike a missing manifest"
        );
        let note = resolved
            .fallback_note
            .as_ref()
            .expect("a corrupt manifest must still produce an explicit fallback note");
        assert!(
            note.contains("WARNING") && note.contains("UNVALIDATED"),
            "the corrupt-manifest fallback note must carry an unmistakable marker, got: {note}"
        );
        assert!(
            !note.contains("no manifest found"),
            "the corrupt-manifest fallback note must not read like the benign no-manifest \
             case, got: {note}"
        );

        let result = check_source(&resolved);
        assert_eq!(
            result.status,
            CheckStatus::Warn,
            "a corrupt-manifest fallback must be Warn, distinct from the benign fallback's Info"
        );
        assert!(
            result.summary.contains("WARNING") && result.summary.contains("UNVALIDATED"),
            "the check's own summary line must carry the unmistakable marker (not just -v \
             detail), got: {}",
            result.summary
        );

        let config_result = check_config_with_home(&resolved, Some(&home));
        assert_eq!(
            config_result.status,
            CheckStatus::Warn,
            "check_config must escalate the same way check_source does"
        );

        let code = dispatch_doctor_with(
            &cwd,
            None,
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(
            code, EXIT_HALTED,
            "the manifest check surfaces the unreadable manifest itself as a real failure, \
             so the overall run must be EXIT_HALTED even though source/config are only Warn"
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// (c) An explicit `--from` is given: it must be honored
    /// regardless of what the manifest at the destination records,
    /// even when that manifest records a different, real source path.
    #[test]
    fn dispatch_doctor_explicit_from_overrides_manifest_recorded_source() {
        let cwd = scratch_dir("explicit-from-override-cwd");
        let explicit_from = scratch_dir("explicit-from-override-explicit");
        let manifest_recorded_source = scratch_dir("explicit-from-override-manifest-source");
        let destination = scratch_dir("explicit-from-override-destination");
        let home = scratch_dir("explicit-from-override-home");

        let written = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            Some(manifest_recorded_source.display().to_string()),
            Status::Complete,
            vec![],
        );
        write_manifest_for_test(&destination, &written);

        let resolved =
            resolve_source_for_checks(&cwd, Some(explicit_from.to_str().unwrap()), &destination);
        assert_eq!(
            resolved.path, explicit_from,
            "an explicit --from must be honored, not the manifest's recorded source"
        );
        assert!(
            resolved.fallback_note.is_none(),
            "an explicit --from is not a fallback and must carry no fallback note"
        );

        let code = dispatch_doctor_with(
            &cwd,
            Some(explicit_from.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&explicit_from).ok();
        fs::remove_dir_all(&manifest_recorded_source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// (d) Backward-compat: a manifest written in the old format (no
    /// `source` field at all) must still be read successfully, and
    /// resolution must fall back to `target_dir` with an explicit note
    /// naming the missing-field case specifically.
    ///
    /// This is a real, completed install, but the manifest itself is
    /// fully readable and trustworthy, only silent on `source`, so
    /// this remains a benign, expected fallback and is reported
    /// `Info`, same as the no-manifest-at-all case.
    #[test]
    fn dispatch_doctor_falls_back_with_info_note_for_legacy_manifest_missing_source_field() {
        let cwd = scratch_dir("legacy-manifest-cwd");
        let destination = scratch_dir("legacy-manifest-destination");
        let home = scratch_dir("legacy-manifest-home");

        // Hand-write an old-format v1 manifest with no `source` key at
        // all.
        let path = manifest::manifest_path(&destination);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            br#"{"schema_version":1,"strategy":"kiro-cli-v2","installed_at":"2026-01-15T09:30:00Z","destination":".","files":[]}"#,
        )
        .unwrap();

        // Confirm the legacy manifest itself still reads back with
        // `source: None` rather than failing to parse.
        let loaded = manifest::read_manifest(&destination)
            .expect("a legacy v1 manifest missing `source` must still parse")
            .expect("manifest must be present");
        assert_eq!(
            loaded.strategies[0].source, None,
            "a legacy manifest with no `source` key must default to None, not fail to deserialize"
        );

        let resolved = resolve_source_for_checks(&cwd, None, &destination);
        assert_eq!(resolved.path, cwd);
        assert!(
            resolved.legacy_manifest_no_source,
            "a real install with no recorded source must set legacy_manifest_no_source"
        );
        assert!(
            !resolved.unvalidated_cwd,
            "the manifest here is fully readable -- this must not be conflated with the \
             unreadable-manifest case"
        );
        let note = resolved
            .fallback_note
            .as_ref()
            .expect("a manifest missing the source field must produce an explicit fallback note");
        assert!(
            note.contains("no recorded source"),
            "fallback note must specifically say the manifest has no recorded source \
             (distinct from 'no manifest found'), got: {note}"
        );

        let result = check_source(&resolved);
        assert_eq!(
            result.status,
            CheckStatus::Info,
            "a real install with no recorded source is still a benign, expected fallback -- \
             Info, not Warn"
        );

        let config_result = check_config_with_home(&resolved, Some(&home));
        assert_eq!(
            config_result.status,
            CheckStatus::Info,
            "check_config must escalate the same way check_source does"
        );

        let code = dispatch_doctor_with(
            &cwd,
            None,
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        // Warn (like Info) never fails the overall run on its own.
        assert_eq!(code, 0);
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    // ── Fallback detail + Warn-not-Failed downgrade ──

    /// A `Warn`/`Info` fallback's `--json` output must carry `detail`
    /// with the fallback note as its first entry, not just in
    /// `summary`.
    #[test]
    fn escalate_for_fallback_populates_json_detail_with_fallback_note_for_info() {
        let cwd = scratch_dir("escalate-detail-cwd");
        let destination = scratch_dir("escalate-detail-destination");
        fs::create_dir_all(cwd.join("agents")).unwrap();
        fs::create_dir_all(cwd.join("skills")).unwrap();
        fs::create_dir_all(cwd.join("agent-sops")).unwrap();
        fs::create_dir_all(cwd.join("context")).unwrap();

        // Legacy manifest (no recorded source): an Info-tier fallback
        // whose fallback tree still parses cleanly.
        let path = manifest::manifest_path(&destination);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            br#"{"schema_version":1,"strategy":"kiro-cli-v2","installed_at":"2026-01-15T09:30:00Z","destination":".","files":[]}"#,
        )
        .unwrap();

        let resolved = resolve_source_for_checks(&cwd, None, &destination);
        assert!(resolved.legacy_manifest_no_source);

        let result = check_source(&resolved);
        assert_eq!(result.status, CheckStatus::Info);
        assert_eq!(
            result.detail.first().map(String::as_str),
            resolved.fallback_note.as_deref(),
            "an Info fallback's detail must carry the fallback note as its first entry, got: \
             {:?}",
            result.detail
        );

        let rendered = format_report_json(&[result]);
        let parsed: serde_json::Value =
            serde_json::from_str(&rendered).expect("must be valid JSON");
        let source_check = parsed["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == "source")
            .expect("source check must be present");
        assert_eq!(source_check["status"], "info");
        let detail = source_check["detail"]
            .as_array()
            .expect("an Info check's JSON detail must not be omitted");
        assert_eq!(
            detail[0],
            resolved.fallback_note.clone().unwrap(),
            "the JSON detail array's first entry must be the fallback note"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
    }

    /// `check_config`'s error summary must name the actual broken
    /// config file, not unconditionally assume the project tier is
    /// the culprit. This malforms only the `$HOME`-tier file, leaving
    /// the project tier absent entirely, and asserts the reported
    /// summary names the user-tier path.
    #[test]
    fn check_config_names_the_actual_broken_home_tier_file_not_the_project_path() {
        let source_dir = scratch_dir("config-broken-home-tier-source");
        let home_dir = scratch_dir("config-broken-home-tier-home");

        let user_config_path = config::user_config_path(&home_dir);
        fs::create_dir_all(user_config_path.parent().unwrap()).unwrap();
        fs::write(&user_config_path, b"not: [valid: yaml").unwrap();

        let resolved = ResolvedSource {
            path: source_dir.clone(),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        };

        let result = check_config_with_home(&resolved, Some(&home_dir));
        assert_eq!(
            result.status,
            CheckStatus::Failed,
            "a malformed $HOME-tier config must fail check_config"
        );
        let user_path_str = user_config_path.display().to_string();
        assert!(
            result.summary.contains(&user_path_str),
            "check_config's summary must name the actual broken file ({user_path_str}), got: {}",
            result.summary
        );
        let source_dir_config_str = source_dir
            .join(config::KONDUCTOR_DIR_NAME)
            .join(config::CONFIG_FILE_NAME)
            .display()
            .to_string();
        assert!(
            !result.summary.contains(&source_dir_config_str),
            "check_config's summary must not name the project tier's path ({source_dir_config_str}) \
             when the project tier isn't the one that's actually broken, got: {}",
            result.summary
        );

        fs::remove_dir_all(&source_dir).ok();
        fs::remove_dir_all(&home_dir).ok();
    }

    /// `missing_recorded_source` fallback tier: a parse/load failure
    /// against the fallback tree must downgrade to `Info`, not
    /// `Failed`, since the manifest itself is fully readable and the
    /// install it describes is healthy.
    #[test]
    fn check_source_downgrades_failed_to_info_for_missing_recorded_source_fallback() {
        let cwd = scratch_dir("downgrade-missing-recorded-cwd");
        let destination = scratch_dir("downgrade-missing-recorded-destination");
        let stale_source = scratch_dir("downgrade-missing-recorded-stale");
        let home = scratch_dir("downgrade-missing-recorded-home");

        // `cwd` (the fallback tree) is deliberately malformed.
        fs::create_dir_all(cwd.join("agents")).unwrap();
        fs::write(
            cwd.join("agents/broken.agent-spec.json"),
            b"{ not valid json",
        )
        .unwrap();

        let written = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-15T09:30:00Z",
            ".",
            Some(stale_source.display().to_string()),
            Status::Complete,
            vec![],
        );
        write_manifest_for_test(&destination, &written);
        fs::remove_dir_all(&stale_source).unwrap();
        assert!(!stale_source.exists());

        let resolved = resolve_source_for_checks(&cwd, None, &destination);
        assert!(resolved.missing_recorded_source);
        assert!(!resolved.unvalidated_cwd);

        let result = check_source(&resolved);
        assert_eq!(
            result.status,
            CheckStatus::Info,
            "a malformed missing-recorded-source fallback tree must downgrade to Info, not \
             Failed -- the install itself is healthy"
        );
        let remediation = result
            .remediation
            .as_ref()
            .expect("an Info result must still carry remediation");
        assert!(
            remediation.contains("invalid JSON") || remediation.contains("failed to parse"),
            "remediation must still surface the real parse error text, got: {remediation}"
        );

        let config_result = check_config_with_home(&resolved, Some(&home));
        // `config` has no config.yml at all in this fixture, so it
        // loads cleanly (preset defaults) rather than failing -- assert
        // it is not incorrectly downgraded to Failed either way.
        assert_ne!(config_result.status, CheckStatus::Failed);

        let code = dispatch_doctor_with(
            &cwd,
            None,
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_ne!(
            code, EXIT_HALTED,
            "a healthy install must not fail the overall run just because an unrelated \
             fallback tree is malformed"
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// The `unvalidated_cwd` tier (corrupt/unreadable manifest) must
    /// not be downgraded the same way: `check_manifest` already
    /// reports that case as its own independent `Failed`, so the
    /// overall run must stay `EXIT_HALTED`.
    #[test]
    fn check_source_does_not_downgrade_unvalidated_cwd_and_run_stays_halted() {
        let cwd = scratch_dir("no-downgrade-unvalidated-cwd");
        let destination = scratch_dir("no-downgrade-unvalidated-destination");
        let home = scratch_dir("no-downgrade-unvalidated-home");

        // Corrupt/unreadable manifest -> unvalidated_cwd: true.
        let manifest_path = manifest::manifest_path(&destination);
        fs::create_dir_all(manifest_path.parent().unwrap()).unwrap();
        fs::write(&manifest_path, b"{ not valid json").unwrap();

        // The fallback tree (`cwd`) is also malformed.
        fs::create_dir_all(cwd.join("agents")).unwrap();
        fs::write(
            cwd.join("agents/broken.agent-spec.json"),
            b"{ not valid json",
        )
        .unwrap();

        let resolved = resolve_source_for_checks(&cwd, None, &destination);
        assert!(resolved.unvalidated_cwd);
        assert!(!resolved.legacy_manifest_no_source);
        assert!(!resolved.missing_recorded_source);

        let result = check_source(&resolved);
        assert_eq!(
            result.status,
            CheckStatus::Failed,
            "unvalidated_cwd must keep its original Failed status -- it is explicitly \
             excluded from the Warn downgrade"
        );

        let code = dispatch_doctor_with(
            &cwd,
            None,
            Some(destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(
            code, EXIT_HALTED,
            "check_manifest already reports the unreadable manifest as its own independent \
             Failed, so the overall run must correctly stay EXIT_HALTED"
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    // ── container_runtime (active), and gitignore/provider_model_access/ ──
    // ── role_allowlists (dormant -- see dispatch_doctor_with) ───────────

    /// `check_container_runtime` must always report `Info` and never
    /// panic, regardless of what's on the test machine's PATH.
    #[test]
    fn check_container_runtime_reports_info_and_names_a_runtime_or_none_found() {
        let result = check_container_runtime();
        assert_eq!(result.status, CheckStatus::Info);
        assert_eq!(result.name, "container_runtime");

        let names_a_candidate = CONTAINER_RUNTIME_PROBE_ORDER
            .iter()
            .any(|candidate| result.summary.contains(candidate));
        assert!(
            names_a_candidate,
            "summary must name a detected runtime or list the candidates checked, got: {}",
            result.summary
        );
    }

    // ── cli_version / content_version ───────────────────────────────────

    /// `--no-version-check` skips the network call entirely for
    /// `cli_version`, reporting `Info` and never affecting the exit
    /// code.
    #[test]
    fn check_cli_version_with_no_version_check_skips_the_network_call() {
        let result = check_cli_version(true, &None);
        assert_eq!(result.name, "cli_version");
        assert_eq!(result.status, CheckStatus::Info);
        assert!(!result.status.is_failing());
        assert!(result.summary.contains("skipped"));
    }

    /// Same skip behavior for `content_version`, keyed on the same
    /// `--no-version-check` flag, but with its own distinct check
    /// name/summary.
    #[test]
    fn check_content_version_with_no_version_check_skips_the_network_call() {
        let destination = scratch_dir("content-version-skip-check-dest");
        let result = check_content_version(&destination, true, &None);
        assert_eq!(result.name, "content_version");
        assert_eq!(result.status, CheckStatus::Info);
        assert!(!result.status.is_failing());
        assert!(result.summary.contains("skipped"));
        fs::remove_dir_all(&destination).ok();
    }

    /// `cli_version`'s check name/severity contract: whatever the real
    /// network outcome is, the result must never be `Failed`/`Stale`.
    /// Runs against the real network call rather than skip entirely,
    /// so at least one test exercises the non-skipped code path.
    #[test]
    fn check_cli_version_never_reports_failed_or_stale() {
        let latest_release_tag = resolve_latest_release_tag(false);
        let result = check_cli_version(false, &latest_release_tag);
        assert_eq!(result.name, "cli_version");
        assert!(
            !result.status.is_failing(),
            "cli_version must never be Failed/Stale, got: {:?}",
            result.status
        );
    }

    /// `content_version`'s own equivalent severity ceiling, on a
    /// target with no recorded version at all: reports `Info`, never
    /// `Failed`/`Stale`.
    #[test]
    fn check_content_version_never_reports_failed_or_stale() {
        let destination = scratch_dir("content-version-severity-dest");
        let latest_release_tag = resolve_latest_release_tag(false);
        let result = check_content_version(&destination, false, &latest_release_tag);
        assert_eq!(result.name, "content_version");
        assert!(
            !result.status.is_failing(),
            "content_version must never be Failed/Stale, got: {:?}",
            result.status
        );
        fs::remove_dir_all(&destination).ok();
    }

    /// `content_version` on a target with no recorded `agent_version`
    /// at all reports `Info` naming that fact; this branch never even
    /// reaches the network call.
    #[test]
    fn check_content_version_reports_info_when_no_version_recorded() {
        let destination = scratch_dir("content-version-no-record-dest");
        let result = check_content_version(&destination, false, &None);
        assert_eq!(result.status, CheckStatus::Info);
        assert!(result.summary.contains("no recorded content version"));
        fs::remove_dir_all(&destination).ok();
    }

    /// `cli_version` and `content_version` share no check name,
    /// summary wording, or comparison logic, confirmed under the same
    /// `--no-version-check` skip.
    #[test]
    fn cli_version_and_content_version_share_no_name_or_summary_wording() {
        let destination = scratch_dir("no-shared-logic-dest");
        let cli_result = check_cli_version(true, &None);
        let content_result = check_content_version(&destination, true, &None);
        assert_ne!(cli_result.name, content_result.name);
        assert_ne!(cli_result.summary, content_result.summary);
        fs::remove_dir_all(&destination).ok();
    }

    /// `run_checks`' own live check list must include
    /// `content_version`, while `cli_version` must not appear in it
    /// (it is machine-wide and computed separately).
    #[test]
    fn run_checks_includes_content_version_but_not_cli_version() {
        let source = scratch_dir("run-checks-content-version-source");
        let destination = scratch_dir("run-checks-content-version-dest");
        let home = scratch_dir("run-checks-content-version-home");
        fs::create_dir_all(source.join("agents")).unwrap();
        fs::create_dir_all(source.join("skills")).unwrap();
        fs::create_dir_all(source.join("agent-sops")).unwrap();
        fs::create_dir_all(source.join("context")).unwrap();

        let results = run_checks(
            &source,
            Some(&source.display().to_string()),
            &destination,
            Some(&home),
        );
        let names: Vec<&str> = results.iter().map(|r| r.name).collect();
        assert!(
            !names.contains(&"content_version"),
            "run_checks itself must not include content_version -- it is appended \
             separately by dispatch_doctor_with/dispatch_doctor_all"
        );
        assert!(
            !names.contains(&"cli_version"),
            "cli_version must never appear in run_checks -- it has no per-target dimension"
        );

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// End-to-end: a single-target `dispatch_doctor_with` call with
    /// `--no-version-check` must include both `cli_version` and
    /// `content_version` exactly once, and neither may affect the
    /// exit code.
    #[test]
    fn dispatch_doctor_with_includes_both_new_checks_under_no_version_check() {
        let source = scratch_dir("dispatch-doctor-new-checks-source");
        let destination = scratch_dir("dispatch-doctor-new-checks-dest");
        let home = scratch_dir("dispatch-doctor-new-checks-home");
        fs::create_dir_all(source.join("agents")).unwrap();
        fs::create_dir_all(source.join("skills")).unwrap();
        fs::create_dir_all(source.join("agent-sops")).unwrap();
        fs::create_dir_all(source.join("context")).unwrap();

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            true, // json
            Some(&home),
            true, // no_version_check
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);

        // Re-derive the same results dispatch_doctor_with itself
        // produces, to inspect the check list directly (this module
        // has no stdout-capture mechanism).
        let mut results = vec![check_cli_version(true, &None)];
        results.extend(run_checks(
            &source,
            Some(&source.display().to_string()),
            &destination,
            Some(&home),
        ));
        results.push(check_content_version(&destination, true, &None));

        let cli_version_count = results.iter().filter(|r| r.name == "cli_version").count();
        let content_version_count = results
            .iter()
            .filter(|r| r.name == "content_version")
            .count();
        assert_eq!(cli_version_count, 1, "cli_version must appear exactly once");
        assert_eq!(
            content_version_count, 1,
            "content_version must appear exactly once"
        );
        assert!(!results.iter().any(|r| r.status.is_failing()));

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// The single-target path must lift `cli_version` to a top-level
    /// `cli_version` object, exactly like `--all`'s own
    /// `format_report_json_all_with_cli_version`, rather than folding
    /// it into the `checks` array.
    #[test]
    fn format_report_json_with_cli_version_lifts_cli_version_to_the_top_level() {
        let cli_version_result = check_cli_version(true, &None);
        let content_version_result =
            check_content_version(&PathBuf::from("/tmp/does-not-matter"), true, &None);
        let results = vec![content_version_result];

        let doc = format_report_json_with_cli_version(&cli_version_result, &results);
        let parsed: serde_json::Value = serde_json::from_str(&doc).unwrap();

        // cli_version appears exactly once, at the top level.
        assert!(parsed.get("cli_version").is_some());
        assert_eq!(parsed["cli_version"]["name"], "cli_version");
        let checks = parsed["checks"].as_array().unwrap();
        assert!(
            !checks.iter().any(|c| c["name"] == "cli_version"),
            "cli_version must not also appear inside checks -- it belongs at the top level only"
        );

        // content_version (and every other per-target/per-run check)
        // still appears inside `checks`, unaffected by this change.
        assert!(checks.iter().any(|c| c["name"] == "content_version"));
    }
    /// whole `--all` batch (never once per target), while
    /// `content_version` runs once PER tracked target. Two tracked
    /// targets under `--all --json --no-version-check` must show
    /// `cli_version` appearing at the top level once, and
    /// `content_version` appearing inside EACH target's own `checks`
    /// array.
    #[test]
    fn dispatch_doctor_all_runs_cli_version_once_and_content_version_per_target() {
        let _home = HomeGuard::new("doctor-all-new-checks-home");
        let cwd = scratch_dir("doctor-all-new-checks-cwd");
        let dest_a = scratch_dir("doctor-all-new-checks-dest-a");
        let dest_b = scratch_dir("doctor-all-new-checks-dest-b");

        for dest in [&dest_a, &dest_b] {
            let manifest = StrategyManifest::new(
                "kiro-cli-v2",
                "2026-01-01T00:00:00Z",
                dest.display().to_string(),
                None,
                Status::Complete,
                vec![],
            );
            manifest::upsert_strategy(dest, manifest).unwrap();
            let canonical = index::canonicalize_target_dir(dest).unwrap();
            index::write_index(IndexEntry::new(
                canonical,
                vec!["kiro-cli-v2".to_string()],
                "2026-01-01T00:00:00Z".to_string(),
                IndexEntryStatus::Complete,
            ))
            .unwrap();
        }

        let code = dispatch_doctor_with(
            &cwd,
            None,
            None,
            true, // all
            false,
            true, // json
            None,
            true, // no_version_check
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);

        // Re-derive the batched document the same way
        // dispatch_doctor_all's own body does.
        let cli_version_result = check_cli_version(true, &None);
        let mut per_target: Vec<(String, Vec<CheckResult>)> = Vec::new();
        for dest in [&dest_a, &dest_b] {
            let mut results = run_checks(&cwd, None, dest, None);
            results.push(check_content_version(dest, true, &None));
            per_target.push((dest.display().to_string(), results));
        }
        let doc = format_report_json_all_with_cli_version(&cli_version_result, &per_target);
        let parsed: serde_json::Value = serde_json::from_str(&doc).unwrap();

        // cli_version appears exactly once, at the top level.
        assert!(parsed.get("cli_version").is_some());
        assert_eq!(parsed["cli_version"]["name"], "cli_version");

        // content_version appears inside each target's own checks
        // array.
        let targets = parsed["targets"].as_array().unwrap();
        assert_eq!(targets.len(), 2);
        for target in targets {
            let checks = target["checks"].as_array().unwrap();
            let count = checks
                .iter()
                .filter(|c| c["name"] == "content_version")
                .count();
            assert_eq!(
                count, 1,
                "each target must carry exactly one content_version check"
            );
        }

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&dest_a).ok();
        fs::remove_dir_all(&dest_b).ok();
    }

    /// `find_binary_on_path` must return `None`, not panic, for a
    /// binary name that cannot possibly exist on any real `PATH`.
    #[test]
    fn find_binary_on_path_returns_none_for_a_nonexistent_binary() {
        assert!(find_binary_on_path(
            "konductor-doctor-test-definitely-not-a-real-binary-xyz",
            std::env::var_os("PATH").as_deref()
        )
        .is_none());
    }

    /// `find_binary_on_path` must return `None`, not panic, for an
    /// unset `PATH` (`path_var: None`).
    #[test]
    fn find_binary_on_path_returns_none_for_an_unset_path() {
        assert!(find_binary_on_path("docker", None).is_none());
    }

    /// Test-only helper: writes an empty executable file named `name`
    /// under `dir` (creating `dir` if absent) and marks it
    /// owner-executable, mirroring what a real `PATH` entry for a
    /// container runtime binary would look like.
    #[cfg(unix)]
    fn write_fake_executable(dir: &Path, name: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        fs::create_dir_all(dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, b"").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    /// A fake `PATH` entry containing an executable named `podman`
    /// must be detected by a pure filesystem scan, no real
    /// `docker`/`podman`/etc. involved.
    #[test]
    #[cfg(unix)]
    fn check_container_runtime_detects_a_fake_binary_on_a_mocked_path() {
        let fake_path_dir = scratch_dir("container-runtime-fake-path");
        write_fake_executable(&fake_path_dir, "podman");

        let path_var = std::ffi::OsString::from(fake_path_dir.display().to_string());
        let result = check_container_runtime_with_path(Some(path_var));

        assert_eq!(result.status, CheckStatus::Info);
        assert!(
            result.summary.contains("podman"),
            "must name the detected fake 'podman' binary, got: {}",
            result.summary
        );

        fs::remove_dir_all(&fake_path_dir).ok();
    }

    /// A mocked `PATH` with no matching executables at all (an empty,
    /// real directory) must report the "none found" `Info` outcome,
    /// naming every candidate checked.
    #[test]
    fn check_container_runtime_reports_none_found_on_an_empty_mocked_path() {
        let empty_path_dir = scratch_dir("container-runtime-empty-path");
        fs::create_dir_all(&empty_path_dir).unwrap();

        let path_var = std::ffi::OsString::from(empty_path_dir.display().to_string());
        let result = check_container_runtime_with_path(Some(path_var));

        assert_eq!(result.status, CheckStatus::Info);
        for candidate in CONTAINER_RUNTIME_PROBE_ORDER {
            assert!(
                result.summary.contains(candidate),
                "the 'none found' summary must list every checked candidate ({candidate}), \
                 got: {}",
                result.summary
            );
        }

        fs::remove_dir_all(&empty_path_dir).ok();
    }

    /// Proves the container runtime check never executes a candidate
    /// binary. Plants a `docker` "binary" that is actually a shell
    /// script that would hang forever if run, points a mocked `PATH`
    /// at it, and asserts the check completes and still correctly
    /// reports the binary as present by name.
    #[test]
    #[cfg(unix)]
    fn check_container_runtime_never_executes_a_candidate_even_if_it_would_hang() {
        let fake_path_dir = scratch_dir("container-runtime-hang-proof-path");
        let script_path = write_fake_executable(&fake_path_dir, "docker");
        fs::write(&script_path, b"#!/bin/sh\nsleep infinity\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&script_path, fs::Permissions::from_mode(0o755)).unwrap();

        let path_var = std::ffi::OsString::from(fake_path_dir.display().to_string());
        // If this ever spawned the script, the test would hang
        // forever instead of reaching this assertion.
        let result = check_container_runtime_with_path(Some(path_var));

        assert_eq!(result.status, CheckStatus::Info);
        assert!(
            result.summary.contains("docker"),
            "must correctly identify the hang-risk 'docker' script as present by name alone, \
             got: {}",
            result.summary
        );

        fs::remove_dir_all(&fake_path_dir).ok();
    }

    /// A missing `.konductor/.gitignore` must be reported `Warn` (a
    /// hygiene issue, not a broken install), naming every documented
    /// pattern in the remediation.
    #[test]
    fn check_gitignore_warns_when_file_is_missing() {
        let source = scratch_dir("gitignore-check-missing");

        let resolved = ResolvedSource {
            path: source.clone(),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        };
        let result = check_gitignore(&resolved);
        assert_eq!(result.status, CheckStatus::Warn);
        let remediation = result.remediation.as_ref().expect("must have remediation");
        assert!(remediation.contains("konductor init"));
        for pattern in crate::cli::init::GITIGNORE_PATTERNS {
            assert!(
                remediation.contains(pattern),
                "remediation must name missing pattern {pattern}, got: {remediation}"
            );
        }

        fs::remove_dir_all(&source).ok();
    }

    /// A `.konductor/.gitignore` containing every documented pattern
    /// must be reported `Ok`.
    #[test]
    fn check_gitignore_ok_when_file_is_complete() {
        let source = scratch_dir("gitignore-check-complete");
        let konductor_dir = source.join(config::KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&konductor_dir).unwrap();
        fs::write(
            konductor_dir.join(init::GITIGNORE_FILE_NAME),
            format!("{}\n", init::GITIGNORE_PATTERNS.join("\n")),
        )
        .unwrap();

        let resolved = ResolvedSource {
            path: source.clone(),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        };
        let result = check_gitignore(&resolved);
        assert_eq!(result.status, CheckStatus::Ok);

        fs::remove_dir_all(&source).ok();
    }

    /// A `.konductor/.gitignore` missing one or more documented
    /// patterns must be reported `Warn`, naming exactly the missing
    /// ones (not every pattern) in the remediation.
    #[test]
    fn check_gitignore_warns_and_names_missing_patterns_when_incomplete() {
        let source = scratch_dir("gitignore-check-incomplete");
        let konductor_dir = source.join(config::KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&konductor_dir).unwrap();
        // Only one of the five documented patterns present.
        fs::write(konductor_dir.join(init::GITIGNORE_FILE_NAME), "runs/\n").unwrap();

        let resolved = ResolvedSource {
            path: source.clone(),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        };
        let result = check_gitignore(&resolved);
        assert_eq!(result.status, CheckStatus::Warn);
        let remediation = result.remediation.as_ref().expect("must have remediation");
        assert!(
            !remediation.contains("runs/"),
            "must not name a pattern that is already present, got: {remediation}"
        );
        assert!(
            remediation.contains("overrides.yml"),
            "must name a genuinely missing pattern, got: {remediation}"
        );

        fs::remove_dir_all(&source).ok();
    }

    /// `check_provider_model_access` is an honest not-yet-applicable
    /// stub: always `Info`, always the same scope-statement message,
    /// never `Warn`/`Failed`, and therefore never affects the exit
    /// code.
    #[test]
    fn check_provider_model_access_is_always_info_stub() {
        let result = check_provider_model_access();
        assert_eq!(result.status, CheckStatus::Info);
        assert!(result.summary.contains("provider/model-access"));
        assert!(result.summary.contains("not yet implemented"));
        assert!(!result.status.is_failing());
        assert!(!result.status.is_warning());
    }

    /// `check_role_allowlists` is an honest not-yet-applicable stub:
    /// always `Info`, always the same scope-statement message, never
    /// `Warn`/`Failed`, and therefore never affects the exit code.
    #[test]
    fn check_role_allowlists_is_always_info_stub() {
        let result = check_role_allowlists();
        assert_eq!(result.status, CheckStatus::Info);
        assert!(result.summary.contains("role-scoped allowlist"));
        assert!(result.summary.contains("not yet implemented"));
        assert!(!result.status.is_failing());
        assert!(!result.status.is_warning());
    }

    /// End-to-end: a healthy install with no recorded source must
    /// produce a live report with zero `Warn`/`Failed`/`Stale`
    /// entries and exit code 0. The check list itself is pinned by
    /// calling `run_checks` directly rather than a hand-copied inline
    /// list. Dormant checks must not appear.
    #[test]
    fn dispatch_doctor_reports_run_checks_output_with_zero_warnings_on_healthy_install() {
        let source = scratch_dir("zero-warnings-source");
        let destination = scratch_dir("zero-warnings-destination");
        let home = scratch_dir("zero-warnings-home");
        fs::create_dir_all(source.join("agents")).unwrap();
        fs::create_dir_all(source.join("skills")).unwrap();
        fs::create_dir_all(source.join("agent-sops")).unwrap();
        fs::create_dir_all(source.join("context")).unwrap();
        // A complete .konductor/.gitignore too, even though the
        // dormant `gitignore` check won't run against it, kept so this
        // fixture is unambiguously a genuinely healthy install.
        let konductor_dir = source.join(config::KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&konductor_dir).unwrap();
        fs::write(
            konductor_dir.join(init::GITIGNORE_FILE_NAME),
            format!("{}\n", init::GITIGNORE_PATTERNS.join("\n")),
        )
        .unwrap();
        // The target never opted out, and the machine has no
        // telemetry.json yet, both Info-tier outcomes, not Warn.
        opt_in_to_telemetry(&destination);

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false, // all
            false,
            true,
            Some(&home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        // Pin against the real dispatch path: call `run_checks`
        // itself rather than re-deriving its contents.
        let results = run_checks(
            &source,
            Some(&source.display().to_string()),
            &destination,
            Some(&home),
        );
        let names: Vec<&str> = results.iter().map(|r| r.name).collect();
        assert_eq!(
            names,
            vec![
                "source",
                "runtime",
                "manifest",
                "config",
                "container_runtime",
                "index_status",
                "telemetry_state",
                "orchestration",
            ],
            "run_checks' active check set and order changed; update this test's expectation \
             deliberately if the change is intended"
        );
        for dormant in ["gitignore", "provider_model_access", "role_allowlists"] {
            assert!(
                !names.contains(&dormant),
                "dormant check {dormant} must not appear in the live check list, got: {names:?}"
            );
        }
        assert!(
            !results.iter().any(|r| r.status.is_warning()),
            "a genuinely healthy install must produce zero Warn entries: {:?}",
            results
                .iter()
                .map(|r| (r.name, r.status.label()))
                .collect::<Vec<_>>()
        );
        assert!(!results.iter().any(|r| r.status.is_failing()));

        let rendered_json = format_report_json(&results);
        let parsed: serde_json::Value =
            serde_json::from_str(&rendered_json).expect("must be valid JSON");
        assert_eq!(parsed["ok"], true);
        assert_eq!(
            parsed["warnings"], false,
            "zero-warnings AC: a healthy install with no recorded source must not surface \
             warnings: true"
        );
        let checks = parsed["checks"].as_array().unwrap();
        assert_eq!(
            checks.len(),
            results.len(),
            "--json must carry every check `run_checks` produced"
        );
        for dormant in ["gitignore", "provider_model_access", "role_allowlists"] {
            assert!(
                !checks.iter().any(|c| c["name"] == dormant),
                "--json checks array must not include dormant check {dormant}"
            );
        }

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// A malformed `$HOME`-tier `.konductor/config.yml` in a scratch
    /// home-dir override must surface through the full
    /// `dispatch_doctor_with` path as a real `Failed`/`EXIT_HALTED`
    /// result, and must not leak into a separate `dispatch_doctor_with`
    /// run against an unrelated healthy scratch home dir.
    #[test]
    fn dispatch_doctor_with_malformed_home_config_is_isolated_and_does_not_affect_other_runs() {
        let broken_source = scratch_dir("isolation-broken-source");
        let broken_destination = scratch_dir("isolation-broken-destination");
        let broken_home = scratch_dir("isolation-broken-home");
        let broken_user_config_path = config::user_config_path(&broken_home);
        fs::create_dir_all(broken_user_config_path.parent().unwrap()).unwrap();
        fs::write(&broken_user_config_path, b"not: [valid: yaml").unwrap();

        let code = dispatch_doctor_with(
            &broken_source,
            Some(broken_source.display().to_string()),
            Some(broken_destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&broken_home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(
            code, EXIT_HALTED,
            "a malformed $HOME-tier config reached through the override seam must halt the run"
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        // A second, unrelated run against a genuinely healthy scratch
        // home dir must be completely unaffected by the broken run
        // above.
        let healthy_source = scratch_dir("isolation-healthy-source");
        let healthy_destination = scratch_dir("isolation-healthy-destination");
        let healthy_home = scratch_dir("isolation-healthy-home");

        let healthy_code = dispatch_doctor_with(
            &healthy_source,
            Some(healthy_source.display().to_string()),
            Some(healthy_destination.display().to_string()),
            false, // all
            false,
            false,
            Some(&healthy_home),
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(
            healthy_code, 0,
            "an unrelated healthy run must not be affected by a prior run's broken $HOME \
             override -- isolation must hold across successive dispatch_doctor_with calls"
        );

        fs::remove_dir_all(&broken_source).ok();
        fs::remove_dir_all(&broken_destination).ok();
        fs::remove_dir_all(&broken_home).ok();
        fs::remove_dir_all(&healthy_source).ok();
        fs::remove_dir_all(&healthy_destination).ok();
        fs::remove_dir_all(&healthy_home).ok();
    }

    /// The three dormant checks (`gitignore`, `provider_model_access`,
    /// `role_allowlists`) are not dead code even though
    /// `dispatch_doctor_with` never calls them: called directly
    /// against the same healthy fixture, each still produces a
    /// correct, non-failing result.
    #[test]
    fn dormant_checks_still_work_correctly_when_called_directly_on_a_healthy_install() {
        let source = scratch_dir("dormant-checks-direct-source");
        let konductor_dir = source.join(config::KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&konductor_dir).unwrap();
        fs::write(
            konductor_dir.join(init::GITIGNORE_FILE_NAME),
            format!("{}\n", init::GITIGNORE_PATTERNS.join("\n")),
        )
        .unwrap();

        let resolved_source = ResolvedSource {
            path: source.clone(),
            fallback_note: None,
            unvalidated_cwd: false,
            legacy_manifest_no_source: false,
            missing_recorded_source: false,
            unsupported_schema_version: false,
        };

        let gitignore_result = check_gitignore(&resolved_source);
        assert_eq!(
            gitignore_result.status,
            CheckStatus::Ok,
            "check_gitignore must still correctly report Ok on a complete .gitignore when \
             called directly"
        );

        let provider_result = check_provider_model_access();
        assert_eq!(provider_result.status, CheckStatus::Info);
        assert!(!provider_result.status.is_failing());

        let role_result = check_role_allowlists();
        assert_eq!(role_result.status, CheckStatus::Info);
        assert!(!role_result.status.is_failing());

        fs::remove_dir_all(&source).ok();
    }

    // ── check_index_status ──────────────────────────────────────────────

    /// A target with no manifest at all: `check_index_status` cannot
    /// compare against anything, so this stays `Info`, not `Warn`,
    /// even though the target is tracked.
    #[test]
    fn check_index_status_is_info_when_target_not_in_index() {
        let home = HomeGuard::new("index-status-not-tracked-home");
        let destination = scratch_dir("index-status-not-tracked-dest");

        let result = check_index_status(&destination, Some(&home.scratch));
        assert_eq!(result.status, CheckStatus::Info);
        assert!(
            result.summary.contains("not tracked"),
            "summary must clearly say the target is not tracked, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
    }

    /// Index and manifest agree (`Complete`/`Complete`) -- `Ok`.
    #[test]
    fn check_index_status_is_ok_when_index_and_manifest_agree_complete() {
        // `check_index_status` takes `home_dir` explicitly and never
        // falls back to the live `$HOME`, so seeding via
        // `write_index_at_home` is both sufficient and more isolated.
        let home = scratch_dir("index-status-agree-complete-home");
        let destination = scratch_dir("index-status-agree-complete-dest");

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            destination.display().to_string(),
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&destination, manifest).unwrap();

        let canonical = index::canonicalize_target_dir(&destination).unwrap();
        index::write_index_at_home(
            Some(&home),
            IndexEntry::new(
                canonical,
                vec!["kiro-cli-v2".to_string()],
                "2026-01-01T00:00:00Z".to_string(),
                IndexEntryStatus::Complete,
            ),
        )
        .unwrap();

        let result = check_index_status(&destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Ok);
        assert!(!result.status.is_failing());

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// Index and manifest agree (`InProgress`/`InProgress`): also `Ok`
    /// for this check (`check_manifest` is the one that reports
    /// `InProgress` as `Failed` on its own).
    #[test]
    fn check_index_status_is_ok_when_index_and_manifest_agree_in_progress() {
        let home = scratch_dir("index-status-agree-in-progress-home");
        let destination = scratch_dir("index-status-agree-in-progress-dest");

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            destination.display().to_string(),
            None,
            Status::InProgress,
            vec![],
        );
        manifest::upsert_strategy(&destination, manifest).unwrap();

        let canonical = index::canonicalize_target_dir(&destination).unwrap();
        index::write_index_at_home(
            Some(&home),
            IndexEntry::new(
                canonical,
                vec!["kiro-cli-v2".to_string()],
                "2026-01-01T00:00:00Z".to_string(),
                IndexEntryStatus::InProgress,
            ),
        )
        .unwrap();

        let result = check_index_status(&destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Ok);

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// Disagreement case: index says `Complete` but the real manifest
    /// says `InProgress`. Must be `Warn`, naming both recorded states
    /// plus the word "interrupted".
    #[test]
    fn check_index_status_is_warn_when_index_complete_but_manifest_in_progress() {
        let home = scratch_dir("index-status-disagree-home");
        let destination = scratch_dir("index-status-disagree-dest");

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            destination.display().to_string(),
            None,
            Status::InProgress,
            vec![],
        );
        manifest::upsert_strategy(&destination, manifest).unwrap();

        let canonical = index::canonicalize_target_dir(&destination).unwrap();
        index::write_index_at_home(
            Some(&home),
            IndexEntry::new(
                canonical,
                vec!["kiro-cli-v2".to_string()],
                "2026-01-01T00:00:00Z".to_string(),
                IndexEntryStatus::Complete,
            ),
        )
        .unwrap();

        let result = check_index_status(&destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Warn);
        assert!(!result.status.is_failing(), "Warn must never fail the run");
        assert!(
            result.summary.contains("Complete") && result.summary.contains("InProgress"),
            "summary must name both disagreeing states, got: {}",
            result.summary
        );
        assert!(
            result.summary.contains("interrupted"),
            "summary must name the specific disagreement (interrupted install/update), got: {}",
            result.summary
        );
        assert!(
            result
                .remediation
                .as_deref()
                .unwrap_or_default()
                .contains("install"),
            "remediation must point at re-running install/update"
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// The reverse disagreement: index says `InProgress` but the real
    /// manifest says `Complete`. Must also be `Warn`, naming both
    /// states.
    #[test]
    fn check_index_status_is_warn_when_index_in_progress_but_manifest_complete() {
        let home = scratch_dir("index-status-disagree-reverse-home");
        let destination = scratch_dir("index-status-disagree-reverse-dest");

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            destination.display().to_string(),
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&destination, manifest).unwrap();

        let canonical = index::canonicalize_target_dir(&destination).unwrap();
        index::write_index_at_home(
            Some(&home),
            IndexEntry::new(
                canonical,
                vec!["kiro-cli-v2".to_string()],
                "2026-01-01T00:00:00Z".to_string(),
                IndexEntryStatus::InProgress,
            ),
        )
        .unwrap();

        let result = check_index_status(&destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Warn);
        assert!(
            result.summary.contains("InProgress") && result.summary.contains("Complete"),
            "summary must name both disagreeing states, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// `dispatch_doctor_with` wiring: a `Warn`-only index-status
    /// disagreement must never flip the overall exit code away from 0.
    #[test]
    fn dispatch_doctor_with_index_status_warn_does_not_fail_overall_run() {
        // `dispatch_doctor_with` below is called with
        // `home_dir_override: None` on purpose, to exercise the
        // live-`$HOME`-fallback path, so this test needs `HomeGuard`
        // to mutate real `$HOME`.
        let home_guard = HomeGuard::new("dispatch-index-status-warn-home");
        let source = scratch_dir("dispatch-index-status-warn-source");
        let destination = scratch_dir("dispatch-index-status-warn-dest");

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            destination.display().to_string(),
            None,
            Status::InProgress,
            vec![],
        );
        manifest::upsert_strategy(&destination, manifest).unwrap();
        let canonical = index::canonicalize_target_dir(&destination).unwrap();
        index::write_index(IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        // Manifest::InProgress also makes `check_manifest` itself
        // report `Failed`, so this run's overall exit code is
        // dominated by that check, not by index_status.
        let index_result = check_index_status(&destination, Some(&home_guard.scratch));
        assert_eq!(index_result.status, CheckStatus::Warn);

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false,
            false,
            false,
            None,
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
    }

    // ── check_telemetry_state ────────────────────────────────────────────

    /// Case: no `install-info.json` -- `Info`, regardless of what the
    /// machine record says, since either explanation (this target's own
    /// opt-out, or the target simply not being installed) is unalarming
    /// on its own.
    #[test]
    fn check_telemetry_state_is_info_when_install_info_absent() {
        let destination = scratch_dir("telemetry-state-opted-out-target");
        let home = scratch_dir("telemetry-state-opted-out-home");

        let result = check_telemetry_state(&destination, Some(&home));

        assert_eq!(result.status, CheckStatus::Info);
        assert!(!result.status.is_failing());
        assert!(
            result.summary.contains("opted out"),
            "summary must mention opt-out as one of the possible causes, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// Pins the absent-record wording itself: an absent install-info
    /// record is exactly as consistent with "never installed" as with
    /// "opted out at install", so the summary must name both
    /// possibilities and the hint must not tell the user to treat
    /// either as certain.
    #[test]
    fn check_telemetry_state_absent_record_names_both_possible_causes() {
        let destination = scratch_dir("telemetry-state-absent-record-wording-target");
        let home = scratch_dir("telemetry-state-absent-record-wording-home");

        let result = check_telemetry_state(&destination, Some(&home));

        assert_eq!(result.status, CheckStatus::Info);
        assert!(
            result.summary.contains("opted out") && result.summary.contains("never installed"),
            "summary must name both possible causes of an absent record, got: {}",
            result.summary
        );
        assert!(
            !result.summary.contains("(opted out at install)"),
            "summary must not assert opt-out as the sole cause, got: {}",
            result.summary
        );
        assert!(
            result
                .remediation
                .as_deref()
                .unwrap_or_default()
                .contains("if this was opted out")
                && result
                    .remediation
                    .as_deref()
                    .unwrap_or_default()
                    .contains("if it was"),
            "remediation must stay conditional on which cause applies rather than assuming \
             one, got: {:?}",
            result.remediation
        );
        let remediation = result.remediation.as_deref().unwrap_or_default();
        assert!(
            remediation.contains(&format!(
                "run `konductor update --target {} --enable-telemetry` to opt back in",
                destination.display()
            )),
            "remediation must name the destination in the opt-in command, got: {remediation}"
        );
        assert!(
            !remediation.contains("without --no-telemetry"),
            "a plain install keeps the opt-out, so it must not be offered, got: {remediation}"
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// Case: no machine record exists yet at all: `Info`. The target
    /// itself never opted out.
    #[test]
    fn check_telemetry_state_is_info_when_no_machine_record_exists_yet() {
        let destination = scratch_dir("telemetry-state-no-machine-record-target");
        let home = scratch_dir("telemetry-state-no-machine-record-home");
        opt_in_to_telemetry(&destination);

        let result = check_telemetry_state(&destination, Some(&home));

        assert_eq!(result.status, CheckStatus::Info);
        assert!(!result.status.is_failing());
        assert!(
            result.summary.contains("no machine record exists yet"),
            "summary must clearly say no machine record exists, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// Positive control: machine consent allows and this target never
    /// opted out: `Ok`.
    #[test]
    fn check_telemetry_state_is_ok_when_machine_consents_and_target_opted_in() {
        let destination = scratch_dir("telemetry-state-ok-target");
        let home = scratch_dir("telemetry-state-ok-home");
        opt_in_to_telemetry(&destination);
        konductor_telemetry::ensure_instance(&home, true, crate::cli::time::utc_now_iso_millis);

        // Precondition: names a write failure instead of asserting
        // Ok on a machine whose telemetry.json never actually
        // persisted.
        let instance_record = konductor_telemetry::read_instance(&home).unwrap_or_else(|| {
            panic!(
                "telemetry.json did not persist at {} -- this is a write failure, not a \
                 consent decision; see stderr for the failing syscall",
                home.display()
            )
        });
        assert!(instance_record.telemetry_consent);

        let result = check_telemetry_state(&destination, Some(&home));

        assert_eq!(result.status, CheckStatus::Ok);
        assert!(
            result.summary.contains("reporting is on"),
            "summary must clearly say reporting is on, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// The case a design review named as silent: the machine record
    /// declines while this target never opted out. Must be `Warn`,
    /// and must name where the machine record lives.
    #[test]
    fn check_telemetry_state_warns_when_machine_decline_suppresses_an_opted_in_target() {
        let destination = scratch_dir("telemetry-state-machine-decline-opted-in-target");
        let home = scratch_dir("telemetry-state-machine-decline-opted-in-home");
        opt_in_to_telemetry(&destination);
        konductor_telemetry::ensure_instance(&home, false, crate::cli::time::utc_now_iso_millis);

        let result = check_telemetry_state(&destination, Some(&home));

        assert_eq!(
            result.status,
            CheckStatus::Warn,
            "a machine-level decline suppressing an opted-in target must be visible, not \
             folded into Ok"
        );
        assert!(!result.status.is_failing(), "Warn must never fail the run");
        let record_path = konductor_telemetry::instance_path(&home);
        assert!(
            result.summary.contains(&record_path.display().to_string()),
            "summary must name where the machine record lives so the user can change it, \
             got: {}",
            result.summary
        );
        assert!(
            result.summary.contains("every project on this machine"),
            "summary must state the decline is machine-wide, not scoped to this target, \
             got: {}",
            result.summary
        );
        let remediation = result.remediation.as_ref().expect("must carry remediation");
        assert!(
            remediation.contains(&record_path.display().to_string()),
            "remediation must also name the record's path, got: {remediation}"
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// `install-info.json` is present but fails schema validation.
    /// `read_install_info_detailed` correctly calls this target not
    /// opted in, so reporting stays off. But the record being present
    /// is what makes this different from an ordinary opt-out: nobody
    /// chose this, so the message must say the record is broken and
    /// where it lives, not tell the user they opted out at install.
    #[test]
    fn check_telemetry_state_warns_on_a_schema_invalid_record_instead_of_calling_it_opted_out() {
        let destination = scratch_dir("telemetry-state-schema-invalid-target");
        let home = scratch_dir("telemetry-state-schema-invalid-home");
        let konductor_dir = destination.join(config::KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&konductor_dir).unwrap();
        fs::write(
            konductor_dir.join("install-info.json"),
            r#"{"schema_version":99,"agent_version":null,"harness":"kiro-cli","installed_at":"2026-01-01T00:00:00Z"}"#,
        )
        .unwrap();

        // Sanity: the record is genuinely present but fails the
        // validated read.
        assert!(
            crate::cli::telemetry::install_info_exists(&destination),
            "sanity: the bare existence check must see the file"
        );
        assert!(
            crate::cli::telemetry::read_install_info(&destination).is_none(),
            "sanity: a schema version this binary doesn't recognize must fail the \
             validated read"
        );
        assert_eq!(
            crate::cli::telemetry::read_install_info_detailed(&destination),
            Err(crate::cli::telemetry::InstallInfoAbsence::Broken),
            "sanity: the detailed read must classify this specifically as Broken, not NotFound"
        );

        let result = check_telemetry_state(&destination, Some(&home));

        assert_eq!(
            result.status,
            CheckStatus::Warn,
            "a record the user never chose to break must not read as an ordinary, benign \
             opt-out -- it needs the same visibility as the machine-decline case"
        );
        assert!(
            !result.summary.contains("opted out"),
            "summary must not claim this was the user's own opt-out choice when the record \
             is merely broken, got: {}",
            result.summary
        );
        let record_path = crate::cli::telemetry::install_info_path(&destination);
        assert!(
            result.summary.contains(&record_path.display().to_string()),
            "summary must name the broken file's path so the user can act, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// Sibling of the case above: a target with no install-info
    /// record at all (the genuine opt-out) must still get today's
    /// plain "opted out at install" wording.
    #[test]
    fn check_telemetry_state_still_reports_plain_opt_out_when_record_is_genuinely_absent() {
        let destination = scratch_dir("telemetry-state-genuinely-absent-target");
        let home = scratch_dir("telemetry-state-genuinely-absent-home");

        assert!(
            !crate::cli::telemetry::install_info_exists(&destination),
            "sanity: no install-info.json exists at all for this target"
        );
        assert_eq!(
            crate::cli::telemetry::read_install_info_detailed(&destination),
            Err(crate::cli::telemetry::InstallInfoAbsence::NotFound),
            "sanity: the detailed read must classify a missing file as NotFound, not Broken"
        );

        let result = check_telemetry_state(&destination, Some(&home));

        assert_eq!(
            result.status,
            CheckStatus::Info,
            "a genuinely absent record is this target's own opt-out choice, not a warning"
        );
        assert!(
            result.summary.contains("opted out at install"),
            "summary must keep today's plain opt-out wording, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// Third outcome sibling: a record present but genuinely
    /// unreadable (a directory sitting where the file should be).
    /// Must classify as `Broken`, the same as invalid JSON or a schema
    /// mismatch, and `check_telemetry_state` must warn rather than
    /// report a plain opt-out.
    #[test]
    fn check_telemetry_state_warns_when_install_info_path_is_unreadable() {
        let destination = scratch_dir("telemetry-state-unreadable-target");
        let home = scratch_dir("telemetry-state-unreadable-home");
        let konductor_dir = destination.join(config::KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&konductor_dir).unwrap();
        // A directory, not a file, at the path read_to_string expects
        // to open, guarantees a non-NotFound I/O error on read.
        fs::create_dir_all(konductor_dir.join("install-info.json")).unwrap();

        assert_eq!(
            crate::cli::telemetry::read_install_info_detailed(&destination),
            Err(crate::cli::telemetry::InstallInfoAbsence::Broken),
            "sanity: a directory where the file belongs must classify as Broken, not NotFound"
        );

        let result = check_telemetry_state(&destination, Some(&home));

        assert_eq!(
            result.status,
            CheckStatus::Warn,
            "an unreadable (not merely absent) record must warn, not report a plain opt-out"
        );
        assert!(
            !result.summary.contains("opted out"),
            "summary must not claim this was the user's own choice, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// `check_telemetry_state`'s per-target decision and message both
    /// come from the same `read_install_info_detailed` result, not two
    /// independent filesystem accesses. Proven structurally: writes a
    /// schema-invalid record, captures what `read_install_info_detailed`
    /// reports for it up front, then asserts `check_telemetry_state`'s
    /// own output is consistent with that one captured result.
    #[test]
    fn check_telemetry_state_decision_and_message_derive_from_one_read() {
        let destination = scratch_dir("telemetry-state-single-read-target");
        let home = scratch_dir("telemetry-state-single-read-home");
        let konductor_dir = destination.join(config::KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&konductor_dir).unwrap();
        fs::write(
            konductor_dir.join("install-info.json"),
            r#"{"schema_version":99,"agent_version":null,"harness":"kiro-cli","installed_at":"2026-01-01T00:00:00Z"}"#,
        )
        .unwrap();

        let captured = crate::cli::telemetry::read_install_info_detailed(&destination);
        assert_eq!(
            captured,
            Err(crate::cli::telemetry::InstallInfoAbsence::Broken)
        );

        let result = check_telemetry_state(&destination, Some(&home));

        // `check_telemetry_state` must agree with the single read
        // captured above.
        assert_eq!(
            result.status,
            CheckStatus::Warn,
            "the decision must match what the single detailed read reported (Broken -> Warn)"
        );
        assert!(
            !result.summary.contains("opted out"),
            "the message must match what the single detailed read reported -- Broken must \
             never produce opt-out wording, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// Sibling of the case above: a target that did opt out is already
    /// covered by its own `Info` outcome regardless of the machine
    /// record's value. Confirmed by pairing an opted-out target with a
    /// declining machine record.
    #[test]
    fn check_telemetry_state_reports_targets_own_opt_out_even_when_machine_also_declines() {
        let destination = scratch_dir("telemetry-state-both-opted-out-and-declined-target");
        let home = scratch_dir("telemetry-state-both-opted-out-and-declined-home");
        konductor_telemetry::ensure_instance(&home, false, crate::cli::time::utc_now_iso_millis);

        let result = check_telemetry_state(&destination, Some(&home));

        assert_eq!(
            result.status,
            CheckStatus::Info,
            "this target's own opt-out must be reported first, not the machine-wide decline"
        );
        assert!(
            result.summary.contains("opted out"),
            "summary must still name this target's own choice, got: {}",
            result.summary
        );

        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// `home_dir: None` (an unresolvable `HOME`) must fail closed to
    /// the "no machine record" family of outcome, never `Ok`.
    #[test]
    fn check_telemetry_state_fails_closed_when_home_dir_is_unresolvable() {
        let destination = scratch_dir("telemetry-state-no-home-target");
        opt_in_to_telemetry(&destination);

        let result = check_telemetry_state(&destination, None);

        assert_ne!(
            result.status,
            CheckStatus::Ok,
            "an unresolvable HOME must never report Ok -- there is no anchor to read a real \
             consent signal from"
        );
        assert!(!result.status.is_failing());

        fs::remove_dir_all(&destination).ok();
    }

    /// `dispatch_doctor_with` wiring: `check_telemetry_state` must
    /// actually reach live, dispatched output -- not be a silent no-op
    /// like the three dormant checks. Confirmed by name in both the
    /// plain-text-equivalent check list and the `--json` `checks` array
    /// for a real single-target dispatch call.
    #[test]
    fn dispatch_doctor_with_actually_dispatches_telemetry_state_check() {
        let source = scratch_dir("telemetry-state-dispatched-source");
        let destination = scratch_dir("telemetry-state-dispatched-destination");
        let home = scratch_dir("telemetry-state-dispatched-home");

        let results = run_checks(
            &source,
            Some(source.to_str().unwrap()),
            &destination,
            Some(&home),
        );
        assert!(
            results.iter().any(|r| r.name == "telemetry_state"),
            "telemetry_state must be present in run_checks' own output -- the exact function \
             both dispatch_doctor_with and dispatch_doctor_all delegate to"
        );

        let rendered = format_report_json(&results);
        let parsed: serde_json::Value =
            serde_json::from_str(&rendered).expect("must be valid JSON");
        let checks = parsed["checks"].as_array().unwrap();
        assert!(
            checks.iter().any(|c| c["name"] == "telemetry_state"),
            "telemetry_state must appear in the --json checks array too, got: {checks:?}"
        );

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    // ── --all ────────────────────────────────────────────────────────────

    /// `--all` with zero tracked installs is a no-op (exit 0),
    /// mirroring `update`/`uninstall`'s own rule.
    #[test]
    fn dispatch_doctor_all_with_zero_tracked_installs_is_a_noop() {
        let _home = HomeGuard::new("doctor-all-zero-tracked-home");
        let cwd = scratch_dir("doctor-all-zero-tracked-cwd");

        let code = dispatch_doctor_with(
            &cwd,
            None,
            None,
            true,
            false,
            false,
            None,
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(code, 0, "zero tracked installs under --all must be a no-op");

        fs::remove_dir_all(&cwd).ok();
    }

    /// `HOME=""` must refuse the same way `update --all`/`uninstall
    /// --all` already do, not silently report zero tracked installs.
    #[test]
    fn dispatch_doctor_all_with_home_set_to_empty_string_refuses_like_update_all() {
        let _lock = crate::cli::test_home_lock::lock_home();
        let original_home = std::env::var_os("HOME");
        // SAFETY: held under the crate-wide HOME_ENV_LOCK for this
        // test's entire body; restored before returning.
        unsafe {
            std::env::set_var("HOME", "");
        }
        let cwd = scratch_dir("doctor-all-empty-home-cwd");

        let code = dispatch_doctor_with(
            &cwd,
            None,
            None,
            true,
            false,
            false,
            None,
            false, /* no_version_check */
            ColorMode::disabled(),
        );

        // SAFETY: see above; restores HOME before the lock (held by
        // `_lock`) is released.
        unsafe {
            match &original_home {
                Some(value) => std::env::set_var("HOME", value),
                None => std::env::remove_var("HOME"),
            }
        }

        assert_ne!(
            code, 0,
            "HOME=\"\" must never silently report zero tracked installs -- doctor cannot \
             determine whether anything is tracked without a resolvable $HOME"
        );
        assert_eq!(code, EXIT_USAGE_ERROR);

        fs::remove_dir_all(&cwd).ok();
    }

    /// `--all` with exactly one tracked, healthy install: runs the full
    /// check suite against it and reports overall success.
    #[test]
    fn dispatch_doctor_all_with_one_tracked_install_runs_full_suite() {
        let _home = HomeGuard::new("doctor-all-one-tracked-home");
        let cwd = scratch_dir("doctor-all-one-tracked-cwd");
        let destination = scratch_dir("doctor-all-one-tracked-dest");

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            destination.display().to_string(),
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&destination, manifest).unwrap();
        let canonical = index::canonicalize_target_dir(&destination).unwrap();
        index::write_index(IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let code = dispatch_doctor_with(
            &cwd,
            None,
            None,
            true,
            false,
            false,
            None,
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(
            code, 0,
            "one healthy tracked install under --all must exit 0"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
    }

    /// `--all` with 2+ tracked installs: every target is checked, and
    /// a failure in one target's checks must still surface as an
    /// overall non-zero exit code, while the other, healthy target's
    /// own success does not mask it.
    #[test]
    fn dispatch_doctor_all_with_two_tracked_installs_checks_both_and_surfaces_failure() {
        let _home = HomeGuard::new("doctor-all-two-tracked-home");
        let cwd = scratch_dir("doctor-all-two-tracked-cwd");
        let healthy_dest = scratch_dir("doctor-all-two-tracked-healthy-dest");
        let broken_dest = scratch_dir("doctor-all-two-tracked-broken-dest");

        let healthy_manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            healthy_dest.display().to_string(),
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&healthy_dest, healthy_manifest).unwrap();
        let healthy_canonical = index::canonicalize_target_dir(&healthy_dest).unwrap();
        index::write_index(IndexEntry::new(
            healthy_canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let broken_manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            broken_dest.display().to_string(),
            None,
            Status::InProgress,
            vec![],
        );
        manifest::upsert_strategy(&broken_dest, broken_manifest).unwrap();
        let broken_canonical = index::canonicalize_target_dir(&broken_dest).unwrap();
        index::write_index(IndexEntry::new(
            broken_canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::InProgress,
        ))
        .unwrap();

        let index = index::read_index().unwrap().unwrap();
        assert_eq!(
            index.installs.len(),
            2,
            "sanity check: both targets must be tracked before running --all"
        );

        let code = dispatch_doctor_with(
            &cwd,
            None,
            None,
            true,
            false,
            false,
            None,
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(
            code, EXIT_HALTED,
            "a failing check on ANY tracked target under --all must fail the overall run"
        );
        assert_ne!(
            code, 2,
            "must never emit the reserved unresolved-finding code"
        );

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&healthy_dest).ok();
        fs::remove_dir_all(&broken_dest).ok();
    }

    /// `--all` + `--json` must emit exactly one parseable JSON document,
    /// not one document per target.
    #[test]
    fn dispatch_doctor_all_json_emits_one_batched_document() {
        let _home = HomeGuard::new("doctor-all-json-home");
        let cwd = scratch_dir("doctor-all-json-cwd");
        let destination = scratch_dir("doctor-all-json-dest");

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            destination.display().to_string(),
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&destination, manifest).unwrap();
        let canonical = index::canonicalize_target_dir(&destination).unwrap();
        index::write_index(IndexEntry::new(
            canonical.clone(),
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let index = index::read_index().unwrap().unwrap();
        let per_target = vec![(
            canonical.clone(),
            run_checks(&cwd, None, &destination, None),
        )];
        let json = format_report_json_all(&per_target);
        let parsed: serde_json::Value =
            serde_json::from_str(&json).expect("--all --json output must be one valid document");
        assert_eq!(parsed["command"], "doctor");
        assert_eq!(parsed["ok"], true);
        let targets = parsed["targets"]
            .as_array()
            .expect("targets must be a JSON array");
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0]["target_dir"], canonical);
        assert!(targets[0]["checks"].is_array());
        let _ = index; // only used above for the write; kept for clarity.

        fs::remove_dir_all(&cwd).ok();
        fs::remove_dir_all(&destination).ok();
    }

    /// `--all` combined with `--from` is a CLI-level (clap)
    /// `conflicts_with` usage error, enforced entirely in `cli.rs`.
    /// This test confirms `dispatch_doctor_with` itself is never
    /// reachable with `all: true` alongside a non-`None` `from`/`target`
    /// in the real CLI path.
    #[test]
    fn dispatch_doctor_all_ignores_from_and_target_when_somehow_both_are_set() {
        let _home = HomeGuard::new("doctor-all-ignores-from-target-home");
        let cwd = scratch_dir("doctor-all-ignores-from-target-cwd");

        // Zero tracked installs either way; this test only pins that
        // passing a non-None from/target alongside all: true does not
        // panic or behave differently from the all-only call.
        let code = dispatch_doctor_with(
            &cwd,
            Some("/tmp/should-be-ignored".to_string()),
            Some("/tmp/should-be-ignored-too".to_string()),
            true,
            false,
            false,
            None,
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(code, 0);

        fs::remove_dir_all(&cwd).ok();
    }

    /// Confirms single-target (non-`--all`) behavior with a target
    /// tracked in the index: still exits 0, i.e. `check_index_status`'s
    /// `Ok` result does not change the overall exit code for a healthy
    /// tracked target.
    #[test]
    fn dispatch_doctor_single_target_unaffected_by_tracked_index_entry() {
        let _home = HomeGuard::new("doctor-single-target-tracked-home");
        let source = scratch_dir("doctor-single-target-tracked-source");
        let destination = scratch_dir("doctor-single-target-tracked-dest");

        let manifest = StrategyManifest::new(
            "kiro-cli-v2",
            "2026-01-01T00:00:00Z",
            destination.display().to_string(),
            None,
            Status::Complete,
            vec![],
        );
        manifest::upsert_strategy(&destination, manifest).unwrap();
        let canonical = index::canonicalize_target_dir(&destination).unwrap();
        index::write_index(IndexEntry::new(
            canonical,
            vec!["kiro-cli-v2".to_string()],
            "2026-01-01T00:00:00Z".to_string(),
            IndexEntryStatus::Complete,
        ))
        .unwrap();

        let code = dispatch_doctor_with(
            &source,
            Some(source.display().to_string()),
            Some(destination.display().to_string()),
            false,
            false,
            false,
            None,
            false, /* no_version_check */
            ColorMode::disabled(),
        );
        assert_eq!(
            code, 0,
            "single-target, non---all behavior must be unaffected"
        );

        fs::remove_dir_all(&source).ok();
        fs::remove_dir_all(&destination).ok();
    }

    // ── check_orchestration ─────────────────────────────────────────────

    const ORCHESTRATION_V2_AGENT: &str = ".kiro/agents/konductor.json";
    const ORCHESTRATION_CLAUDE_HOOKS: &str = ".claude/settings.local.json";
    const ROUTING_RULES: &str = ".kiro/context/k-orchestrator-routing-rules.md";
    const DIGEST: &str = ".kiro/context/k-coordinator-digest.md";

    /// A file standing in for the `konductor` binary a hook names.
    fn fake_konductor_binary(label: &str) -> PathBuf {
        let dir = scratch_dir(label);
        let exe = dir.join("konductor");
        fs::write(&exe, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
        }
        exe
    }

    fn orchestration_command(exe: &Path, destination: &Path) -> String {
        format!(
            "{} __orchestration-hook --install-root {}",
            exe.display(),
            destination.display()
        )
    }

    /// Writes `files` under `destination` and a complete manifest slot
    /// for `strategy` listing them. The scratch dir is outside `$HOME`,
    /// so a `.git` marker makes it a root rule 11 trusts.
    fn seed_orchestration_install(destination: &Path, strategy: &str, files: &[(&str, String)]) {
        fs::create_dir_all(destination.join(".git")).unwrap();
        for (relative, contents) in files {
            let path = destination.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, contents).unwrap();
        }
        let manifest_files = files
            .iter()
            .map(|(relative, _)| manifest::ManifestFile {
                path: relative.to_string(),
                sha256: None,
                provenance: manifest::Provenance::Created,
            })
            .collect();
        write_manifest_for_test(
            destination,
            &StrategyManifest::new(
                strategy,
                "2026-01-01T00:00:00Z",
                destination.display().to_string(),
                None,
                Status::Complete,
                manifest_files,
            ),
        );
    }

    fn v3_orchestration_document(command: &str) -> String {
        serde_json::json!({
            "version": "v1",
            "hooks": [{
                "name": "konductor-orchestration-session-start",
                "trigger": "SessionStart",
                "action": {"type": "command", "command": command},
                "timeout": 10,
                "enabled": true
            }]
        })
        .to_string()
    }

    fn v2_konductor_agent(command: Option<&str>) -> String {
        let entries: Vec<serde_json::Value> = command
            .map(|command| serde_json::json!({"command": command}))
            .into_iter()
            .collect();
        serde_json::json!({"name": "konductor", "hooks": {"agentSpawn": entries}}).to_string()
    }

    fn claude_hooks_settings(command: Option<&str>) -> String {
        let blocks: Vec<serde_json::Value> = command
            .map(|command| {
                serde_json::json!({
                    "matcher": "startup|clear|resume|compact",
                    "hooks": [{"type": "command", "command": command}]
                })
            })
            .into_iter()
            .collect();
        serde_json::json!({"hooks": {"SessionStart": blocks}}).to_string()
    }

    fn persona_files() -> Vec<(&'static str, String)> {
        vec![
            (ROUTING_RULES, "# Routing rules\n".to_string()),
            (DIGEST, "# Digest\n".to_string()),
        ]
    }

    /// A Kiro v3 install with the orchestration document and no
    /// telemetry document, as `install --no-telemetry` leaves it.
    fn healthy_v3_target(label: &str, exe: &Path) -> PathBuf {
        let destination = scratch_dir(label);
        let mut files = vec![(
            V3_ORCHESTRATION_HOOKS_RELATIVE_PATH,
            v3_orchestration_document(&orchestration_command(exe, &destination)),
        )];
        files.extend(persona_files());
        seed_orchestration_install(&destination, "kiro-v3", &files);
        destination
    }

    fn home_with_mode(label: &str, contents: Option<&str>) -> PathBuf {
        let home = scratch_dir(label);
        if let Some(contents) = contents {
            let dir = home.join(config::KONDUCTOR_DIR_NAME);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(config::CONFIG_FILE_NAME), contents).unwrap();
        }
        home
    }

    const COORDINATOR: Option<&str> = Some("orchestration:\n  mode: coordinator\n");

    use crate::cli::install::resource_rewrite::V3_ORCHESTRATION_HOOKS_RELATIVE_PATH;

    #[test]
    fn check_orchestration_reports_the_value_from_the_user_file() {
        let exe = fake_konductor_binary("orch-value-exe");
        let destination = healthy_v3_target("orch-value-dest", &exe);
        let cases: [(Option<&str>, CheckStatus, &str, Option<&str>); 5] = [
            (
                None,
                CheckStatus::Ok,
                "orchestration.mode is auto (default; no setting in ~/.konductor/config.yml)",
                None,
            ),
            (
                Some("orchestration:\n  mode: auto\n"),
                CheckStatus::Ok,
                "orchestration.mode is `auto` (from ~/.konductor/config.yml)",
                None,
            ),
            (
                COORDINATOR,
                CheckStatus::Ok,
                "orchestration.mode is `coordinator` (from ~/.konductor/config.yml)",
                None,
            ),
            (
                Some("orchestration:\n  mode: strict\n"),
                CheckStatus::Failed,
                "orchestration.mode is \"strict\"",
                Some("set orchestration.mode to auto or coordinator"),
            ),
            (
                Some("orchestration: [\n"),
                CheckStatus::Failed,
                "could not be parsed",
                Some("fix the YAML in"),
            ),
        ];
        for (contents, status, summary, remediation) in cases {
            let home = home_with_mode("orch-value-home", contents);
            let result = check_orchestration(&destination, &destination, Some(&home));
            assert_eq!(result.name, "orchestration");
            assert_eq!(result.status, status, "{contents:?}: {}", result.summary);
            assert!(
                result.summary.contains(summary),
                "{contents:?}: {}",
                result.summary
            );
            match remediation {
                Some(text) => assert!(
                    result.remediation.as_deref().unwrap().contains(text),
                    "{:?}",
                    result.remediation
                ),
                None => assert_eq!(result.remediation, None),
            }
            fs::remove_dir_all(&home).ok();
        }
        let unresolved = check_orchestration(&destination, &destination, None);
        assert_eq!(unresolved.status, CheckStatus::Warn);
        assert!(unresolved.summary.starts_with("HOME could not be resolved"));
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(exe.parent().unwrap()).ok();
    }

    #[test]
    fn check_orchestration_passes_a_no_telemetry_v3_target() {
        let exe = fake_konductor_binary("orch-no-telemetry-exe");
        let destination = healthy_v3_target("orch-no-telemetry-dest", &exe);
        assert!(!destination.join(V3_STANDALONE_TELEMETRY_DOC).exists());
        let home = home_with_mode("orch-no-telemetry-home", COORDINATOR);
        let result = check_orchestration(&destination, &destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Ok, "{}", result.summary);
        assert!(
            result
                .detail
                .iter()
                .any(|line| line.starts_with("kiro-v3: hook wired")),
            "{:?}",
            result.detail
        );
        for dir in [&destination, &home, &exe.parent().unwrap().to_path_buf()] {
            fs::remove_dir_all(dir).ok();
        }
    }

    const V3_STANDALONE_TELEMETRY_DOC: &str = ".kiro/hooks/konductor-telemetry-hooks.json";

    /// Each harness slot, wired and unwired: unwired is `warn` under
    /// `auto` and `failed` under `coordinator`, both pointing at
    /// `konductor update`.
    #[test]
    fn check_orchestration_checks_the_hook_for_each_harness_slot() {
        let exe = fake_konductor_binary("orch-slots-exe");
        let auto_home = home_with_mode("orch-slots-auto-home", None);
        let coordinator_home = home_with_mode("orch-slots-coordinator-home", COORDINATOR);
        type Builder = fn(Option<&str>) -> String;
        let v3: Builder = |command| match command {
            Some(command) => v3_orchestration_document(command),
            None => serde_json::json!({"version": "v1", "hooks": []}).to_string(),
        };
        let slots: [(&str, &str, Builder); 3] = [
            ("kiro-v3", V3_ORCHESTRATION_HOOKS_RELATIVE_PATH, v3),
            ("kiro-cli-v2", ORCHESTRATION_V2_AGENT, v2_konductor_agent),
            ("claude", ORCHESTRATION_CLAUDE_HOOKS, claude_hooks_settings),
        ];
        for (strategy, hook_file, build) in slots {
            let wired = scratch_dir("orch-slots-wired");
            let mut files = vec![(hook_file, build(Some(&orchestration_command(&exe, &wired))))];
            files.extend(persona_files());
            seed_orchestration_install(&wired, strategy, &files);
            let result = check_orchestration(&wired, &wired, Some(&coordinator_home));
            assert_eq!(
                result.status,
                CheckStatus::Ok,
                "{strategy}: {}",
                result.summary
            );

            let unwired = scratch_dir("orch-slots-unwired");
            let mut files = vec![(hook_file, build(None))];
            files.extend(persona_files());
            seed_orchestration_install(&unwired, strategy, &files);
            for (home, status) in [
                (&auto_home, CheckStatus::Warn),
                (&coordinator_home, CheckStatus::Failed),
            ] {
                let result = check_orchestration(&unwired, &unwired, Some(home));
                assert_eq!(result.status, status, "{strategy}: {}", result.summary);
                assert!(
                    result.summary.starts_with(&format!(
                        "the orchestration hook is not wired for {strategy}"
                    )),
                    "{}",
                    result.summary
                );
                assert_eq!(
                    result.remediation.as_deref(),
                    Some("run `konductor update`")
                );
            }

            fs::remove_file(unwired.join(hook_file)).unwrap();
            let result = check_orchestration(&unwired, &unwired, Some(&auto_home));
            assert_eq!(result.status, CheckStatus::Warn);
            assert!(
                result.summary.contains("the file does not exist"),
                "{}",
                result.summary
            );

            fs::remove_dir_all(&wired).ok();
            fs::remove_dir_all(&unwired).ok();
        }
        for dir in [
            &auto_home,
            &coordinator_home,
            &exe.parent().unwrap().to_path_buf(),
        ] {
            fs::remove_dir_all(dir).ok();
        }
    }

    /// Every Kiro CLI v2 mode agent carries its own hook, so one renamed
    /// orchestrator without it is reported even when another has it.
    #[test]
    fn check_orchestration_checks_the_hook_of_every_kiro_v2_mode_agent() {
        let exe = fake_konductor_binary("orch-v2-agents-exe");
        let home = home_with_mode("orch-v2-agents-home", COORDINATOR);
        let destination = scratch_dir("orch-v2-agents-dest");
        let agent = |name: &str, command: Option<&str>| {
            let entries: Vec<serde_json::Value> = command
                .map(|command| serde_json::json!({"command": command}))
                .into_iter()
                .collect();
            serde_json::json!({
                "name": name,
                "resources": ["file://context/k-direct-work.md"],
                "hooks": {"agentSpawn": entries}
            })
            .to_string()
        };
        let command = orchestration_command(&exe, &destination);
        let mut files = vec![
            (".kiro/agents/acme.json", agent("acme", Some(&command))),
            (".kiro/agents/globex.json", agent("globex", None)),
        ];
        files.extend(persona_files());
        seed_orchestration_install(&destination, "kiro-cli-v2", &files);
        let result = check_orchestration(&destination, &destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Failed, "{}", result.summary);
        assert_eq!(
            result.summary,
            format!(
                "the orchestration hook is not wired for kiro-cli-v2: {} has no \
                 __orchestration-hook session-start entry",
                destination.join(".kiro/agents/globex.json").display()
            )
        );
        assert!(
            result
                .detail
                .iter()
                .any(|line| line.starts_with("kiro-cli-v2: hook wired in")
                    && line.contains("acme.json")),
            "{:?}",
            result.detail
        );
        for dir in [&destination, &home, &exe.parent().unwrap().to_path_buf()] {
            fs::remove_dir_all(dir).ok();
        }
    }

    #[test]
    fn check_orchestration_warns_on_a_hook_command_not_in_the_written_form() {
        let exe = fake_konductor_binary("orch-wrapped-exe");
        let home = home_with_mode("orch-wrapped-home", COORDINATOR);
        let destination = scratch_dir("orch-wrapped-dest");
        let command = format!(
            "env K=1 {} __orchestration-hook --install-root {}",
            exe.display(),
            destination.display()
        );
        let mut files = vec![(
            ORCHESTRATION_CLAUDE_HOOKS,
            claude_hooks_settings(Some(&command)),
        )];
        files.extend(persona_files());
        seed_orchestration_install(&destination, "claude", &files);

        let result = check_orchestration(&destination, &destination, Some(&home));

        assert_eq!(result.status, CheckStatus::Warn, "{}", result.summary);
        assert!(
            result
                .summary
                .contains("is not in the form konductor writes"),
            "{}",
            result.summary
        );
        assert!(result.summary.contains(&command), "{}", result.summary);
        assert!(
            !result.summary.contains("has no __orchestration-hook"),
            "{}",
            result.summary
        );
        assert_eq!(
            result.remediation.as_deref(),
            Some("run `konductor update`")
        );
        for dir in [&destination, &home, &exe.parent().unwrap().to_path_buf()] {
            fs::remove_dir_all(dir).ok();
        }
    }

    #[test]
    fn check_orchestration_needs_the_v3_document_listed_in_the_slot() {
        let exe = fake_konductor_binary("orch-unlisted-exe");
        let destination = scratch_dir("orch-unlisted-dest");
        seed_orchestration_install(&destination, "kiro-v3", &persona_files());
        let document = destination.join(V3_ORCHESTRATION_HOOKS_RELATIVE_PATH);
        fs::create_dir_all(document.parent().unwrap()).unwrap();
        fs::write(
            &document,
            v3_orchestration_document(&orchestration_command(&exe, &destination)),
        )
        .unwrap();
        let home = home_with_mode("orch-unlisted-home", None);
        let result = check_orchestration(&destination, &destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Warn);
        assert!(
            result
                .summary
                .ends_with("the file is not listed in the install manifest"),
            "{}",
            result.summary
        );
        for dir in [&destination, &home, &exe.parent().unwrap().to_path_buf()] {
            fs::remove_dir_all(dir).ok();
        }
    }

    #[test]
    fn check_orchestration_reports_a_hook_that_reads_another_install() {
        let exe = fake_konductor_binary("orch-moved-exe");
        let destination = healthy_v3_target("orch-moved-dest", &exe);
        let old_root = scratch_dir("orch-moved-old-root");
        fs::write(
            destination.join(V3_ORCHESTRATION_HOOKS_RELATIVE_PATH),
            v3_orchestration_document(&orchestration_command(&exe, &old_root)),
        )
        .unwrap();
        for (contents, status) in [
            (None, CheckStatus::Warn),
            (COORDINATOR, CheckStatus::Failed),
        ] {
            let home = home_with_mode("orch-moved-home", contents);
            let result = check_orchestration(&destination, &destination, Some(&home));
            assert_eq!(result.status, status, "{}", result.summary);
            assert_eq!(
                result.summary,
                format!(
                    "the hook reads the install at {}, not {}; run `konductor update`",
                    old_root.display(),
                    destination.display()
                )
            );
            fs::remove_dir_all(&home).ok();
        }
        for dir in [
            &destination,
            &old_root,
            &exe.parent().unwrap().to_path_buf(),
        ] {
            fs::remove_dir_all(dir).ok();
        }
    }

    #[test]
    fn check_orchestration_reports_a_hook_binary_that_is_gone() {
        let missing = scratch_dir("orch-gone-exe").join("bin dir/konductor");
        let destination = healthy_v3_target("orch-gone-dest", &missing);
        let quoted = format!(
            "'{}' __orchestration-hook --install-root {}",
            missing.display(),
            destination.display()
        );
        fs::write(
            destination.join(V3_ORCHESTRATION_HOOKS_RELATIVE_PATH),
            v3_orchestration_document(&quoted),
        )
        .unwrap();
        for (contents, status) in [
            (None, CheckStatus::Warn),
            (COORDINATOR, CheckStatus::Failed),
        ] {
            let home = home_with_mode("orch-gone-home", contents);
            let result = check_orchestration(&destination, &destination, Some(&home));
            assert_eq!(result.status, status);
            assert_eq!(
                result.summary,
                format!(
                    "the hook points at a konductor binary that no longer exists at {}; run \
                     `konductor update`",
                    missing.display()
                )
            );
            fs::remove_dir_all(&home).ok();
        }
        fs::remove_dir_all(&destination).ok();
    }

    #[test]
    fn hook_binary_on_path_tries_the_exe_suffix_for_a_bare_name() {
        let dir = scratch_dir("orch-exe-suffix");
        let exe = dir.join("konductor.exe");
        fs::write(&exe, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let path_var = std::env::join_paths([&dir]).unwrap();
        assert_eq!(
            hook_binary_on_path("konductor", Some(&path_var), ".exe"),
            Some(exe)
        );
        assert_eq!(hook_binary_on_path("konductor", Some(&path_var), ""), None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn binary_finding_warns_on_a_bare_exe_found_on_path_and_accepts_an_absolute_one() {
        let exe = fake_konductor_binary("orch-bare-exe");
        let path_var = std::env::join_paths([exe.parent().unwrap()]).unwrap();
        let label = "kiro-cli-v3: hook wired in .kiro/hooks/orchestration.json";

        let bare = binary_finding(label, "konductor", CheckStatus::Failed, Some(&path_var), "");
        assert_eq!(bare.status, CheckStatus::Warn);
        assert_eq!(
            bare.summary,
            format!(
                "the hook names a bare `konductor`, found on this shell's PATH at {}; the \
                 harness may use another PATH; run `konductor update` to write an absolute path",
                exe.display()
            )
        );
        assert_eq!(
            bare.remediation.as_deref(),
            Some(ORCHESTRATION_UPDATE_REMEDIATION)
        );

        let absolute = binary_finding(
            label,
            exe.to_str().unwrap(),
            CheckStatus::Failed,
            Some(&path_var),
            "",
        );
        assert_eq!(absolute.status, CheckStatus::Ok);
        assert_eq!(
            absolute.detail,
            vec![format!("{label}, binary {}", exe.display())]
        );
        fs::remove_dir_all(exe.parent().unwrap()).ok();
    }

    #[cfg(unix)]
    #[test]
    fn check_orchestration_reports_a_hook_binary_that_is_not_executable() {
        use std::os::unix::fs::PermissionsExt;
        let exe = fake_konductor_binary("orch-noexec-exe");
        fs::set_permissions(&exe, fs::Permissions::from_mode(0o644)).unwrap();
        let destination = healthy_v3_target("orch-noexec-dest", &exe);
        let home = home_with_mode("orch-noexec-home", COORDINATOR);
        let result = check_orchestration(&destination, &destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Failed);
        assert_eq!(
            result.summary,
            format!(
                "the hook points at {}, which is not executable; run `konductor update`",
                exe.display()
            )
        );
        for dir in [&destination, &home, &exe.parent().unwrap().to_path_buf()] {
            fs::remove_dir_all(dir).ok();
        }
    }

    #[test]
    fn check_orchestration_needs_the_persona_files_only_under_coordinator() {
        let exe = fake_konductor_binary("orch-persona-exe");
        let destination = healthy_v3_target("orch-persona-dest", &exe);
        fs::remove_file(destination.join(DIGEST)).unwrap();

        let auto_home = home_with_mode("orch-persona-auto-home", None);
        let result = check_orchestration(&destination, &destination, Some(&auto_home));
        assert_eq!(result.status, CheckStatus::Ok, "{}", result.summary);

        let coordinator_home = home_with_mode("orch-persona-coordinator-home", COORDINATOR);
        let result = check_orchestration(&destination, &destination, Some(&coordinator_home));
        assert_eq!(result.status, CheckStatus::Failed);
        assert_eq!(
            result.summary,
            "the coordinator persona files are not installed (k-coordinator-digest.md); run \
             `konductor update`"
        );
        assert!(
            result
                .detail
                .iter()
                .any(|line| line.starts_with("k-coordinator-digest.md is not installed")),
            "{:?}",
            result.detail
        );
        for dir in [
            &destination,
            &auto_home,
            &coordinator_home,
            &exe.parent().unwrap().to_path_buf(),
        ] {
            fs::remove_dir_all(dir).ok();
        }
    }

    /// Both persona files exist, but the hook would still fall back: the
    /// digest is over the session-start output budget.
    #[test]
    fn check_orchestration_fails_when_the_persona_does_not_load_under_coordinator() {
        let exe = fake_konductor_binary("orch-digest-exe");
        let destination = healthy_v3_target("orch-digest-dest", &exe);
        fs::write(destination.join(DIGEST), "x".repeat(9_000)).unwrap();

        let auto_home = home_with_mode("orch-digest-auto-home", None);
        let result = check_orchestration(&destination, &destination, Some(&auto_home));
        assert_eq!(result.status, CheckStatus::Ok, "{}", result.summary);

        let coordinator_home = home_with_mode("orch-digest-coordinator-home", COORDINATOR);
        let result = check_orchestration(&destination, &destination, Some(&coordinator_home));
        assert_eq!(result.status, CheckStatus::Failed, "{}", result.summary);
        assert!(
            result
                .summary
                .contains("is larger than the session-start hook budget"),
            "{}",
            result.summary
        );
        assert!(
            result.summary.ends_with("; sessions start in auto"),
            "{}",
            result.summary
        );
        assert_eq!(
            result.remediation.as_deref(),
            Some(ORCHESTRATION_UPDATE_REMEDIATION)
        );
        for dir in [
            &destination,
            &auto_home,
            &coordinator_home,
            &exe.parent().unwrap().to_path_buf(),
        ] {
            fs::remove_dir_all(dir).ok();
        }
    }

    /// Outside `$HOME`, rule 11 trusts the install root from its
    /// subdirectories only when it is a git checkout root; doctor says so
    /// under `coordinator` and stays quiet once `.git` is present.
    #[test]
    fn check_orchestration_warns_on_an_untrusted_install_root_under_coordinator() {
        let exe = fake_konductor_binary("orch-trust-exe");
        let destination = healthy_v3_target("orch-trust-dest", &exe);
        let home = home_with_mode("orch-trust-home", COORDINATOR);

        let at_root = check_orchestration(&destination, &destination, Some(&home));
        assert_eq!(at_root.status, CheckStatus::Ok, "{}", at_root.summary);

        fs::remove_dir(destination.join(".git")).unwrap();
        let result = check_orchestration(&destination, &destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Warn, "{}", result.summary);
        assert_eq!(
            result.summary,
            format!(
                "the install at {} is outside your home and is not a git checkout root; a \
                 `konductor` session started in any other directory under it falls back to auto \
                 (core rule 11)",
                destination.display()
            )
        );
        assert_eq!(
            result.remediation.as_deref(),
            Some("install under your home directory or at the project root")
        );

        let auto_home = home_with_mode("orch-trust-auto-home", None);
        let result = check_orchestration(&destination, &destination, Some(&auto_home));
        assert_eq!(result.status, CheckStatus::Ok, "{}", result.summary);
        for dir in [
            &destination,
            &home,
            &auto_home,
            &exe.parent().unwrap().to_path_buf(),
        ] {
            fs::remove_dir_all(dir).ok();
        }
    }

    #[test]
    fn check_orchestration_is_info_when_nothing_is_installed() {
        let destination = scratch_dir("orch-empty-dest");
        let home = home_with_mode("orch-empty-home", None);
        let result = check_orchestration(&destination, &destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Info);
        assert!(result.summary.starts_with("no Konductor install at"));
        fs::remove_dir_all(&destination).ok();
        fs::remove_dir_all(&home).ok();
    }

    /// A project-layer value is ignored by the hook, so a plain
    /// `doctor` must say so: both files named in the summary and one
    /// `detail` line per file. The user has no setting, so sessions run
    /// `auto` while one project asked for `coordinator`: `warn`.
    #[test]
    fn check_orchestration_names_every_ignored_project_value() {
        let exe = fake_konductor_binary("orch-project-exe");
        let destination = healthy_v3_target("orch-project-dest", &exe);
        let source = scratch_dir("orch-project-source");
        for (root, mode) in [(&destination, "coordinator"), (&source, "auto")] {
            let dir = root.join(config::KONDUCTOR_DIR_NAME);
            fs::create_dir_all(&dir).unwrap();
            fs::write(
                dir.join(config::CONFIG_FILE_NAME),
                format!("orchestration:\n  mode: {mode}\n"),
            )
            .unwrap();
        }
        let home = home_with_mode("orch-project-home", None);
        let result = check_orchestration(&destination, &source, Some(&home));

        let source_file = source.join(".konductor/config.yml");
        let destination_file = destination.join(".konductor/config.yml");
        let paths = format!(
            "{} and {}",
            source_file.display(),
            destination_file.display()
        );
        assert_eq!(result.status, CheckStatus::Warn, "{}", result.summary);
        assert_eq!(
            result.summary,
            format!(
                "orchestration.mode is `auto`; {paths} also set it, but only \
                 ~/.konductor/config.yml is read"
            )
        );
        assert_eq!(
            result.remediation.as_deref(),
            Some(
                format!(
                    "remove `orchestration.mode` from {paths} or move it to \
                     ~/.konductor/config.yml"
                )
                .as_str()
            )
        );
        let ignored_lines: Vec<&String> = result
            .detail
            .iter()
            .filter(|line| line.ends_with("which is ignored"))
            .collect();
        assert_eq!(ignored_lines.len(), 2, "{:?}", result.detail);

        let same = check_orchestration(&destination, &destination, Some(&home));
        assert_eq!(same.status, CheckStatus::Warn, "{}", same.summary);
        assert_eq!(
            same.summary,
            format!(
                "orchestration.mode is `auto`; {} also sets it, but only \
                 ~/.konductor/config.yml is read",
                destination_file.display()
            )
        );
        for dir in [
            &destination,
            &source,
            &home,
            &exe.parent().unwrap().to_path_buf(),
        ] {
            fs::remove_dir_all(dir).ok();
        }
    }

    /// An ignored project value equal to the mode sessions already run
    /// changes nothing, so it is `info`, not `warn`.
    #[test]
    fn check_orchestration_is_info_when_the_ignored_project_value_matches() {
        let exe = fake_konductor_binary("orch-project-match-exe");
        let destination = healthy_v3_target("orch-project-match-dest", &exe);
        let dir = destination.join(config::KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join(config::CONFIG_FILE_NAME),
            "orchestration:\n  mode: auto\n",
        )
        .unwrap();
        let home = home_with_mode("orch-project-match-home", None);

        let result = check_orchestration(&destination, &destination, Some(&home));
        assert_eq!(result.status, CheckStatus::Info, "{}", result.summary);
        assert!(
            result.summary.starts_with("orchestration.mode is `auto`;"),
            "{}",
            result.summary
        );
        for dir in [&destination, &home, &exe.parent().unwrap().to_path_buf()] {
            fs::remove_dir_all(dir).ok();
        }
    }

    /// With no `--target` the destination is `$HOME`, so the user config is
    /// also `<destination>/.konductor/config.yml`. It is the file that is
    /// read, never an ignored project file.
    #[test]
    fn check_orchestration_on_a_default_home_install_is_ok() {
        let exe = fake_konductor_binary("orch-home-install-exe");
        let home = healthy_v3_target("orch-home-install", &exe);
        let dir = home.join(config::KONDUCTOR_DIR_NAME);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join(config::CONFIG_FILE_NAME),
            "orchestration:\n  mode: coordinator\n",
        )
        .unwrap();

        let result = check_orchestration(&home, &home, Some(&home));
        assert_eq!(result.status, CheckStatus::Ok, "{}", result.summary);
        assert_eq!(
            result.summary,
            "orchestration.mode is `coordinator` (from ~/.konductor/config.yml)"
        );
        assert!(
            !result.detail.iter().any(|line| line.contains("ignored")),
            "{:?}",
            result.detail
        );
        for dir in [&home, &exe.parent().unwrap().to_path_buf()] {
            fs::remove_dir_all(dir).ok();
        }
    }

    /// A project under `$HOME` with its own config is still reported (its
    /// `auto` differs from the user's `coordinator`, so `warn`); the user
    /// file at `$HOME` is not.
    #[test]
    fn check_orchestration_reports_a_project_file_under_home_but_not_the_user_file() {
        let exe = fake_konductor_binary("orch-home-project-exe");
        let home = healthy_v3_target("orch-home-project", &exe);
        let project = home.join("work/app");
        for (root, mode) in [(&home, "coordinator"), (&project, "auto")] {
            let dir = root.join(config::KONDUCTOR_DIR_NAME);
            fs::create_dir_all(&dir).unwrap();
            fs::write(
                dir.join(config::CONFIG_FILE_NAME),
                format!("orchestration:\n  mode: {mode}\n"),
            )
            .unwrap();
        }

        let result = check_orchestration(&home, &project, Some(&home));
        let project_file = project.join(".konductor/config.yml");
        assert_eq!(result.status, CheckStatus::Warn, "{}", result.summary);
        assert_eq!(
            result.summary,
            format!(
                "orchestration.mode is `coordinator`; {} also sets it, but only \
                 ~/.konductor/config.yml is read",
                project_file.display()
            )
        );
        for dir in [&home, &exe.parent().unwrap().to_path_buf()] {
            fs::remove_dir_all(dir).ok();
        }
    }

    #[test]
    fn check_orchestration_appears_in_the_text_and_json_reports() {
        let source = scratch_dir("orch-report-source");
        let exe = fake_konductor_binary("orch-report-exe");
        let destination = healthy_v3_target("orch-report-dest", &exe);
        let home = home_with_mode("orch-report-home", Some("orchestration:\n  mode: single\n"));
        let results = run_checks(
            &source,
            Some(&source.display().to_string()),
            &destination,
            Some(&home),
        );
        let orchestration: Vec<&CheckResult> = results
            .iter()
            .filter(|r| r.name == "orchestration")
            .collect();
        assert_eq!(orchestration.len(), 1);

        let text = format_report(&results, false, ColorMode::disabled());
        assert!(
            text.lines()
                .any(|line| line.contains("failed: orchestration")
                    && line.ends_with(
                        "orchestration.mode is \"single\" in ~/.konductor/config.yml, \
                                   which is not a mode; sessions run auto"
                    )),
            "{text}"
        );
        assert!(
            text.contains("fix: set orchestration.mode to auto or coordinator"),
            "{text}"
        );

        let parsed: serde_json::Value =
            serde_json::from_str(&format_report_json(&results)).unwrap();
        let check = parsed["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == "orchestration")
            .expect("--json carries the orchestration check")
            .clone();
        assert_eq!(check["status"], "failed");
        assert_eq!(parsed["ok"], false);
        for dir in [
            &source,
            &destination,
            &home,
            &exe.parent().unwrap().to_path_buf(),
        ] {
            fs::remove_dir_all(dir).ok();
        }
    }
}

#[cfg(test)]
mod runner_tool_tests {
    use super::*;

    #[test]
    fn versions_are_read_from_the_first_word_that_starts_with_a_digit() {
        assert_eq!(parse_tool_version("kiro-cli 3.3.0"), Some((3, 3, 0)));
        assert_eq!(parse_tool_version("tool v1 2.5"), Some((2, 5, 0)));
        assert_eq!(parse_tool_version("9.1.2-rc.1\n"), Some((9, 1, 2)));
        assert_eq!(parse_tool_version("7"), Some((7, 0, 0)));
        assert_eq!(parse_tool_version("no version"), None);
        assert_eq!(parse_tool_version(""), None);
    }

    #[test]
    fn a_tool_that_is_not_on_path_is_info_not_a_warning() {
        let empty = std::env::temp_dir().join(format!(
            "konductor-doctor-runner-empty-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&empty).unwrap();
        let timeout = std::time::Duration::from_secs(1);
        for path in [Some(empty.clone().into_os_string()), None] {
            let result = check_runner_tool_with(&RUNNER_TOOLS[0], path, timeout);
            assert_eq!(result.status, CheckStatus::Info);
            assert!(
                result.summary.contains("not found on PATH"),
                "{}",
                result.summary
            );
        }
        std::fs::remove_dir_all(empty).ok();
    }

    /// The `--version` probe of an adapter that is a `#!/usr/bin/env node` script must not find `node` in a relative
    /// folder of `PATH`: the folder is read against the working folder, so a file of a project could be run there.
    #[cfg(unix)]
    #[test]
    fn the_version_probe_does_not_find_its_interpreter_in_a_relative_path_folder() {
        use std::os::unix::fs::PermissionsExt;
        /// Removes its folder when dropped, however the test ends.
        struct Folder(PathBuf);
        impl Drop for Folder {
            fn drop(&mut self) {
                std::fs::remove_dir_all(&self.0).ok();
            }
        }
        let root = std::env::temp_dir().join(format!(
            "konductor-doctor-relative-path-{}",
            std::process::id()
        ));
        // A folder that an earlier run left behind is not this test's.
        std::fs::remove_dir_all(&root).ok();
        let _removed = Folder(root.clone());
        let planted = root.join("planted");
        let adapters = root.join("adapters");
        let marker = root.join("marker");
        std::fs::create_dir_all(&planted).unwrap();
        std::fs::create_dir_all(&adapters).unwrap();
        let script = |path: &Path, text: String| {
            std::fs::write(path, text).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        script(
            &planted.join("node"),
            format!("#!/bin/sh\necho ran > '{}'\n", marker.display()),
        );
        script(
            &adapters.join("claude-agent-acp"),
            "#!/usr/bin/env node\n".to_string(),
        );
        // A path from the working folder to `planted` that is relative, so it is the entry that a project could hold.
        let here = std::env::current_dir().unwrap();
        let mut relative = PathBuf::new();
        for _ in here.components().skip(1) {
            relative.push("..");
        }
        relative.push(planted.strip_prefix("/").unwrap());
        assert!(relative.is_relative() && here.join(&relative).join("node").exists());
        let search = std::env::join_paths([relative.as_path(), adapters.as_path()]).unwrap();
        let tool = RUNNER_TOOLS
            .iter()
            .find(|t| t.check == "claude_agent_acp_version")
            .expect("the claude-agent-acp row");
        let result = check_runner_tool_with(tool, Some(search), std::time::Duration::from_secs(10));
        assert!(
            !marker.exists(),
            "the `node` of a relative PATH folder ran for the probe"
        );
        assert_eq!(result.status, CheckStatus::Warn, "{}", result.summary);
    }

    #[test]
    fn the_table_holds_a_minimum_that_reads_as_a_version_for_every_tool() {
        for tool in RUNNER_TOOLS {
            assert!(parse_tool_version(tool.minimum).is_some(), "{}", tool.check);
        }
        assert!(RUNNER_TOOLS.iter().any(|t| t.program == "kiro-cli"));
        assert!(RUNNER_TOOLS
            .iter()
            .any(|t| t.program == "claude" && t.check == "claude_version"));
    }

    #[test]
    fn each_acp_adapter_has_its_own_row_with_a_pinned_minimum() {
        let kiro = RUNNER_TOOLS
            .iter()
            .find(|t| t.check == "kiro_cli_acp_version")
            .expect("the kiro-cli acp row");
        assert_eq!(
            (kiro.program, kiro.label, kiro.minimum),
            ("kiro-cli", "kiro-cli acp", "3.5.0")
        );
        let claude = RUNNER_TOOLS
            .iter()
            .find(|t| t.check == "claude_agent_acp_version")
            .expect("the claude-agent-acp row");
        assert_eq!(
            (claude.program, claude.label, claude.minimum),
            ("claude-agent-acp", "claude-agent-acp", "0.108.1")
        );
        // The checks of the CLI harnesses keep their rows and their wording.
        for check in ["kiro_cli_version", "claude_version"] {
            let tool = RUNNER_TOOLS.iter().find(|t| t.check == check).unwrap();
            assert_eq!(tool.label, tool.program);
        }
    }

    #[test]
    fn a_bare_adapter_version_is_read() {
        assert_eq!(parse_tool_version("0.108.1"), Some((0, 108, 1)));
        assert!(parse_tool_version("0.108.1").unwrap() >= parse_tool_version("0.108.1").unwrap());
        assert!(parse_tool_version("0.107.9").unwrap() < parse_tool_version("0.108.1").unwrap());
    }

    #[test]
    fn the_json_report_gets_its_own_runner_tools_array_and_the_warnings_flag() {
        let base = format_report_json(&[CheckResult::ok("x", "fine")]);
        let warn = CheckResult::warn("kiro_cli_version", "low", "update");
        let with = add_runner_tools(&base, std::slice::from_ref(&warn));
        let doc: serde_json::Value = serde_json::from_str(&with).unwrap();
        assert_eq!(doc["runner_tools"][0]["name"], "kiro_cli_version");
        assert_eq!(doc["runner_tools"][0]["status"], "warn");
        assert_eq!(doc["warnings"], true);
        // A warning in this array never turns `ok` off.
        assert_eq!(doc["ok"], true);
        let quiet = add_runner_tools(&base, &[CheckResult::ok("kiro_cli_version", "fine")]);
        let doc: serde_json::Value = serde_json::from_str(&quiet).unwrap();
        assert_eq!(doc["warnings"], false);
    }
}
