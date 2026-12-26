// SPDX-License-Identifier: Apache-2.0
//
// flow.rs: `konductor flow check <name>`, `konductor flow show <name>`, `konductor flow run <name>` and
// `konductor flow trust`.
//
// The format, its checks, the stage prompt, the runner and the JSON they print live in the `workflow-core` crate,
// which does no IO. The file source, lookup, run store, lock and the `fake` harness live in `workflow-adapters`. This
// module only wires them to the command line and decides the output and the exit code.
//
// Exit codes: 0 when the workflow has no errors (and, for `run`, the run passed), 1 when a run halted, 64 for a usage
// error (a bad name, a name that matches no file or only a skipped one, or a bad `run` input), 65 when the workflow has
// errors, 74 when the trust record cannot be kept, or cannot be changed because it is damaged or newer (a record that
// cannot be read only trusts nothing), or when `flow run` or `flow trust` needs HOME and it is unset or not an absolute
// path, 75 when the workspace lock refuses the run, 77 when the workflow is not trusted and the user said no, there was
// no terminal, or a `--trust` hash did not match, or when the project root would be the home folder. Never 2, which
// the CLI reserves.
//
// A bare name is looked up in `<project>/.konductor/workflows/`, then in `~/.konductor/workflows/`, then among the
// workflows built into the binary. `library/<name>` names a built-in workflow and skips the two folders. For `flow run`
// and `flow trust`, the project root is resolved by `find_project_root` (D-001): it walks upward from the current
// directory and stops at the git top folder (the folder that holds `.git`), and it refuses a root that is `$HOME`
// before it searches for `.konductor/`. `flow check` and `flow show` still use the current directory as in 1c.
//
// Harness: `--harness` takes `kiro-cli`, `claude`, `kiro-cli-acp`, `claude-acp` or `fake`. Without it the one runner
// harness that the install index records is used (`flow_harness.rs` reads the index); an ACP harness is never chosen
// that way. A stage whose agent the harness cannot see is a usage error (exit 64) before the first stage and before
// the trust question.
//
// Interrupts: on Kiro CLI, on Claude Code and on their ACP adapters, SIGINT, SIGTERM and SIGHUP end the running
// session's process group through the launcher and halt the run (`flow_interrupt.rs`). The command exits 1 like any
// halted run.
//
// Trust: a project workflow, any workflow with a `run` check or a `typed_input` stage, and any workflow in a repository
// that has tool configuration files, runs only after the user confirmed its trust hash (`trust_reasons`). The hash is made from the bytes the loader
// parsed (`workflow_core::trust`). The record is `~/.konductor/trust.json`.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use workflow_adapters::members::{swept_lines, Audience};
use workflow_adapters::process::current_owner;
use workflow_adapters::{
    check_ports, config_folders, find_program, record_root, resolve_harness, scan_repo_config,
    AcpHarness, AcpKind, ClaudeHarness, FakeHarness, FileAgentCatalog, FileRunLock, FileRunStore,
    FileTrustStore, Found, HarnessChoice, InstalledFiles, KiroHarness, Library, Located, Lookup,
    ProjectDir, Scope, Script, ScriptAnswers, ShippedName, SimulatedClock, Skip, Skipped,
    StdTerminal, StopCheck, StopMarker, SystemLauncher, TerminalAnswers, FAKE_SCRIPT_ENV,
    NO_TIMEOUT_WARNING,
};
use workflow_core::checks::Project;
use workflow_core::events::ConsoleTaps;
use workflow_core::input::StageInputs;
use workflow_core::json::Json;
use workflow_core::ports::{AgentCatalog, Harness, RunLock, Runner, Terminal, TrustStore};
use workflow_core::run::{Run, RunStatus, StageState, StageStatus};
use workflow_core::runner::{execute_with_answers, prepare, start, GuardedHarness, StartError};
use workflow_core::trust::{
    ambiguous_agents, decide, needs_trust, render_summary, trust_reasons, AmbiguousAgent,
    ConfigFile, SummaryInput, TrustInputs, UnreadableConfig, Verdict,
};
use workflow_core::{check_text, parse_reference, Checked, Reach, Reference, ReferenceError};

use crate::cli::flow_harness::{
    check_claude_acp_agents, check_claude_agents, check_kiro_agents, installed_runners,
};
use crate::cli::flow_interrupt;
use crate::cli::output::{self, status, ColorMode};
use crate::cli::FlowAction;

mod stop;
mod trust_ask;
mod verify;
mod view;

/// A run halted: a stage was blocked. Also any failure while a run is under way, such as a state file that cannot be
/// written, which is the CLI's "halted (runtime error)".
const EXIT_HALTED: u8 = 1;
const EXIT_USAGE_ERROR: u8 = 64;
/// The trust record cannot be kept (`EX_IOERR`): no home folder, or a file error. Not 1, which is "a run halted".
const EXIT_RECORD: u8 = 74;
/// The workflow has errors. Same number as the CLI's other state or verification failures.
const EXIT_WORKFLOW_ERRORS: u8 = 65;
/// The workspace lock refuses the run (`EX_TEMPFAIL`): another process holds it. The `--json` envelope's `code` says
/// whether its run is known.
const EXIT_ALREADY_RUNNING: u8 = 75;
/// `flow run` needs `$HOME` to refuse a project root that is the home folder, and it is unset or not absolute
/// (`EX_IOERR`).
const EXIT_HOME_UNUSABLE: u8 = 74;
/// The project root would be the home folder. Not a trust question, but the spec gives it the trust refusal code, so a
/// script handles one code (D25).
const EXIT_ROOT_IS_HOME: u8 = 77;
/// The workflow is not trusted: the user said no, there was no terminal to ask, or a `--trust` hash did not match.
const EXIT_NOT_TRUSTED: u8 = 77;
/// The environment variable that holds a trust hash, in place of `--trust`.
const TRUST_ENV: &str = "KONDUCTOR_TRUST";
/// How many characters of the trust hash the question shows. The summary shows all of it.
const HASH_PREFIX_LENGTH: usize = 8;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Command {
    Check,
    Show,
}

/// What one run of a `flow` command needs besides the name. The folders are passed in so tests can point at scratch
/// ones.
struct Context<'a> {
    /// The current directory. The tool configuration is searched from here up to the git root (the filesystem root when there is none), because a harness
    /// started by the run loads what is in the folders on that path.
    cwd: &'a Path,
    /// The folder with `.konductor/`, where workflows, runs and the install manifest are kept.
    project_root: &'a Path,
    home: Option<&'a Path>,
    /// The workflows built into the binary.
    library: &'a Library,
    json: bool,
    color: ColorMode,
}

/// The inputs of `flow run` besides the name.
struct RunArgs {
    goal: Option<String>,
    /// The `--param` arguments as typed, each `name=value`.
    params: Vec<String>,
    /// `--harness`. Without it the install index picks the runner harness.
    harness: Option<String>,
    fake_script: Option<PathBuf>,
    /// The value of `KONDUCTOR_FAKE_SCRIPT`.
    fake_script_env: Option<OsString>,
    /// The hash from `--trust`, or else from `KONDUCTOR_TRUST`.
    trust: Option<String>,
    /// `--end-leftovers`: the sweep of an abandoned run also ends a marked process that left the group.
    end_leftovers: bool,
}

/// The record and the person that the trust gate talks to.
struct TrustPorts<'a> {
    store: &'a mut dyn TrustStore,
    terminal: &'a mut dyn Terminal,
}

/// `cwd` is the current directory. The caller resolves it through the shared helper, so a failure to find it is
/// reported the way it is for the other commands, with telemetry and the command-agnostic `--json` envelope.
///
/// `flow run` resolves its project root with [`find_project_root`] (D-001). `flow check` and `flow show` keep using
/// `cwd` directly for now; widening them to the upward search is a follow-up.
pub(crate) fn dispatch_flow(action: FlowAction, cwd: &Path, json: bool, color: ColorMode) -> u8 {
    // A relative HOME would put the trust record, and the "user" workflows, in the current folder, which can be the
    // repository. It counts as no home folder.
    let home = crate::cli::install::index::env_home_dir().filter(|h| h.is_absolute());
    let (out, err) = (&mut std::io::stdout(), &mut std::io::stderr());
    match action {
        FlowAction::Check { name } => {
            let context = Context {
                cwd,
                project_root: cwd,
                home: home.as_deref(),
                json,
                color,
                library: Library::builtin(),
            };
            run(Command::Check, &context, &name, out, err)
        }
        FlowAction::Show { name } => {
            let context = Context {
                cwd,
                project_root: cwd,
                home: home.as_deref(),
                json,
                color,
                library: Library::builtin(),
            };
            run(Command::Show, &context, &name, out, err)
        }
        FlowAction::Run {
            name,
            goal,
            param,
            harness,
            fake_script,
            trust,
            end_leftovers,
        } => {
            let project_root = match find_project_root(cwd, home.as_deref()) {
                Ok(root) => root,
                Err(error) => return report_root_error(error, json, color, out, err),
            };
            let context = Context {
                cwd,
                project_root: &project_root,
                home: home.as_deref(),
                json,
                color,
                library: Library::builtin(),
            };
            let args = RunArgs {
                goal,
                params: param,
                harness,
                fake_script,
                fake_script_env: std::env::var_os(FAKE_SCRIPT_ENV),
                end_leftovers,
                trust: trust.or_else(|| {
                    std::env::var(TRUST_ENV)
                        .ok()
                        .filter(|value| !value.is_empty())
                }),
            };
            let mut ports = TrustPorts {
                store: &mut FileTrustStore::new(context.home),
                terminal: &mut StdTerminal,
            };
            run_workflow(&context, &name, &args, &mut ports, out, err)
        }
        FlowAction::View {
            name,
            harness,
            fake_script,
            end_leftovers,
            port,
        } => view::view(
            view::Args {
                name,
                harness,
                fake_script,
                end_leftovers,
                port,
                fake_script_env: std::env::var_os(FAKE_SCRIPT_ENV),
            },
            cwd,
            home.as_deref(),
            json,
            color,
            out,
            err,
        ),
        FlowAction::Verify { run_id, trust } => {
            let project_root = match find_project_root(cwd, home.as_deref()) {
                Ok(root) => root,
                Err(error) => return report_root_error(error, json, color, out, err),
            };
            let context = Context {
                cwd,
                project_root: &project_root,
                home: home.as_deref(),
                json,
                color,
                library: Library::builtin(),
            };
            let offered = trust.or_else(|| {
                std::env::var(TRUST_ENV)
                    .ok()
                    .filter(|value| !value.is_empty())
            });
            let mut ports = TrustPorts {
                store: &mut FileTrustStore::new(context.home),
                terminal: &mut StdTerminal,
            };
            verify::verify(&context, &run_id, offered.as_deref(), &mut ports, out, err)
        }
        FlowAction::Stop { run_id } => {
            let project_root = match find_project_root(cwd, home.as_deref()) {
                Ok(root) => root,
                Err(error) => return report_root_error(error, json, color, out, err),
            };
            let context = Context {
                cwd,
                project_root: &project_root,
                home: home.as_deref(),
                json,
                color,
                library: Library::builtin(),
            };
            stop::stop(&context, &run_id, out, err)
        }
        FlowAction::Trust { name, yes, revoke } => {
            // The record is keyed by the repository root, so `flow trust` finds the root the way `flow run` does,
            // including the refusal of a root that is the home folder: no record is kept for it.
            let project_root = match find_project_root(cwd, home.as_deref()) {
                Ok(root) => root,
                Err(error) => return report_root_error(error, json, color, out, err),
            };
            let context = Context {
                cwd,
                project_root: &project_root,
                home: home.as_deref(),
                json,
                color,
                library: Library::builtin(),
            };
            let mut ports = TrustPorts {
                store: &mut FileTrustStore::new(context.home),
                terminal: &mut StdTerminal,
            };
            match (name, revoke) {
                (_, Some(revoked)) => revoke_trust(&context, &revoked, ports.store, out, err),
                (Some(name), None) => trust_workflow(&context, &name, yes, &mut ports, out, err),
                (None, None) => {
                    usage_error("`flow trust` needs a workflow name.", &context, out, err)
                }
            }
        }
    }
}

/// Why `flow run` has no project root.
#[derive(Debug, PartialEq, Eq)]
enum RootError {
    /// `$HOME` is unset, empty or not an absolute path, so it cannot be compared with the root (exit 74).
    HomeUnusable,
    /// The git top folder, or a working folder with no git folder, is `$HOME` (exit 77).
    IsHome,
    /// There is a git folder but no `.konductor/` at or below its top (exit 64).
    NoKonductor,
}

/// True when `a` and `b` are the same folder. Equal paths are the same without touching the disk. Otherwise both are
/// canonicalized (symlinks resolved), so a `$HOME` that is a link to the folder still matches. Canonicalizing reads
/// the path itself, never what is inside it. A path that cannot be canonicalized only matches when equal.
fn same_folder(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Resolves the project root for `flow run`, per D-001 and D25. `home` is the value of `$HOME`, passed in so tests
/// never read the environment.
///
/// 1. `home` unset or not absolute: `HomeUnusable`.
/// 2. Find the git top folder (the folder that holds `.git`) by walking up from `start`. If it is `home`, or if there
///    is no git folder and `start` is `home`, the answer is `IsHome`. This is decided before any search for
///    `.konductor/`, and nothing inside `home` is listed or read. The walk only asks whether `.git` exists.
/// 3. With a git top folder, the first folder from `start` up to it that has `.konductor/` is the root. None:
///    `NoKonductor`.
/// 4. With no git folder, `start` is the root.
///
/// `.git` can be a regular file in a git worktree, so the check only asks whether it exists.
fn find_project_root(start: &Path, home: Option<&Path>) -> Result<PathBuf, RootError> {
    let home = match home {
        Some(home) if home.is_absolute() => home,
        _ => return Err(RootError::HomeUnusable),
    };
    // The git top folder bounds the upward search. Without one, no upward search.
    let git_top = {
        let mut cur = start;
        loop {
            if cur.join(".git").exists() {
                break Some(cur.to_path_buf());
            }
            match cur.parent() {
                Some(parent) => cur = parent,
                None => break None,
            }
        }
    };
    let Some(git_top) = git_top else {
        if same_folder(start, home) {
            return Err(RootError::IsHome);
        }
        return Ok(start.to_path_buf());
    };
    if same_folder(&git_top, home) {
        return Err(RootError::IsHome);
    }
    // The first ancestor at or below the git top folder that has `.konductor/` wins.
    let mut cur = start.to_path_buf();
    loop {
        if cur.join(".konductor").is_dir() {
            return Ok(cur);
        }
        if cur == git_top {
            break;
        }
        match cur.parent() {
            Some(parent) => cur = parent.to_path_buf(),
            None => break,
        }
    }
    Err(RootError::NoKonductor)
}

/// Reports a root that could not be resolved: 74, 77 or the usage error 64. Under `--json` the first two carry a
/// `code`.
fn report_root_error(
    error: RootError,
    json: bool,
    color: ColorMode,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    let (exit, code, message) = match error {
        RootError::NoKonductor => {
            return report_usage_error(
                "no .konductor/ found, run konductor init",
                json,
                color,
                out,
                err,
            )
        }
        RootError::HomeUnusable => (
            EXIT_HOME_UNUSABLE,
            "home_unusable",
            "HOME is not set to an absolute path. `flow run` needs it to refuse a project root that is the home folder.",
        ),
        RootError::IsHome => (
            EXIT_ROOT_IS_HOME,
            "project_root_is_home",
            "The project root would be your home folder. Run `flow run` inside a project folder instead.",
        ),
    };
    if json {
        let envelope = crate::cli::report::build_error_json(
            "flow",
            message,
            vec![("code", serde_json::Value::from(code))],
        );
        let _ = writeln!(out, "{envelope}");
    } else {
        let prefix = output::error_prefix(color, "konductor flow:");
        let _ = writeln!(err, "{prefix} {message}");
    }
    exit
}

fn scope_name(scope: Scope) -> &'static str {
    match scope {
        Scope::Project => "project",
        Scope::User => "user",
        Scope::Shipped => "shipped",
    }
}

/// The stable word for why a file was passed over, as `flow check --json` writes it.
fn skip_word(skip: Skip) -> &'static str {
    match skip {
        Skip::Link => "link",
        Skip::NotRegular => "not_regular",
        Skip::TooLarge => "too_large",
        Skip::NotUtf8 => "not_utf8",
        Skip::Unreadable => "unreadable",
    }
}

/// The check report with the file it is about. `scope` says which folder the file came from, and `skipped` lists the
/// nearer files that were passed over. Both are additions to the canvas contract's check result, which has room for
/// them. The resolved workflow of `flow show` has neither, so its bytes depend on the workflow alone.
fn report_with_provenance(checked: &Checked, scope: Scope, skipped: &[Skipped]) -> Json {
    let mut report = checked.report_json();
    report.insert("scope", Json::str(scope_name(scope)));
    let list = skipped
        .iter()
        .map(|s| {
            let mut entry = Json::object();
            entry.insert("scope", Json::str(scope_name(s.scope)));
            entry.insert("reason", Json::str(skip_word(s.reason)));
            entry
        })
        .collect();
    report.insert("skipped", Json::Array(list));
    report
}

/// One sentence per file that lookup passed over, such as "Skipped the project file plan.yml because it is a link."
fn skipped_sentences(skipped: &[Skipped], name: &str) -> Vec<String> {
    skipped
        .iter()
        .map(|s| {
            format!(
                "Skipped the {} file {name}.yml because it {}.",
                scope_name(s.scope),
                s.reason.reason()
            )
        })
        .collect()
}

/// The workflow a name refers to, or the exit code of the usage error that was reported. For a shipped workflow the name
/// is its stem, and [`Found::reference`] gives the name a user types.
fn find(
    context: &Context,
    name: &str,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<(String, workflow_adapters::Found, Vec<Skipped>), u8> {
    let lookup = workflow_lookup(context);
    let name = match parse_reference(name) {
        Ok(Reference::Local(name)) => name,
        Ok(Reference::Shipped(stem)) => {
            return match lookup.find_shipped(&stem) {
                ShippedName::Found(found) => Ok((stem, found, Vec::new())),
                ShippedName::Planned => {
                    let message = format!("`library/{stem}` is planned and not in this build yet.");
                    Err(usage_error(&message, context, out, err))
                }
                ShippedName::Unknown => {
                    let message = format!("No built-in workflow named `library/{stem}`.");
                    Err(usage_error(&message, context, out, err))
                }
            };
        }
        Err(ReferenceError::InvalidName) => {
            let message = format!("A workflow name {}.", workflow_core::rules::NAME_RULE);
            return Err(usage_error(&message, context, out, err));
        }
    };
    let Located { found, skipped } = lookup.find(&name);
    let Some(found) = found else {
        let searched = if context.home.is_some() {
            "in the current directory and in your home folder."
        } else {
            "in the current directory. HOME is not set, so the home folder was not searched."
        };
        let mut message = format!(
            "No workflow named `{name}`. Looked for `.konductor/workflows/{name}.yml` {searched}"
        );
        for sentence in skipped_sentences(&skipped, &name) {
            message.push(' ');
            message.push_str(&sentence);
        }
        return Err(usage_error(&message, context, out, err));
    };
    // A shipped workflow is reached only when no file of the name could be used. If a nearer file was passed over, the
    // name may mean that file, so the lookup stops instead of quietly running the shipped one in its place.
    if let (Scope::Shipped, Some(passed_over)) = (found.scope, skipped.first()) {
        let message = format!(
            "The {} file `{name}.yml` {}, so it was skipped, and a built-in workflow has the same name. Fix or remove \
             the file, or name the built-in one as `library/{name}`.",
            scope_name(passed_over.scope),
            passed_over.reason.reason()
        );
        return Err(usage_error(&message, context, out, err));
    }
    // The user can only tell which file was used if they are told, and told what was passed over to reach it.
    if !context.json {
        for sentence in skipped_sentences(&skipped, &name) {
            let _ = writeln!(err, "note: {sentence}");
        }
    }
    Ok((name, found, skipped))
}

/// The errors of a built-in workflow are about the copy in the binary, and there is no file of the user's to look for.
/// One line on stderr says so. Under `--json` the report carries `"scope":"shipped"` and nothing is added.
fn note_built_in_errors(context: &Context, found: &Found, checked: &Checked, err: &mut dyn Write) {
    if found.scope == Scope::Shipped && !checked.is_valid() && !context.json {
        let _ = writeln!(
            err,
            "note: {} is built into konductor, and this build cannot read all of its keys yet.",
            found.reference(&checked.name)
        );
    }
}

/// The lookup of a name for `flow check` and `flow show`, which also finds the workflows that their `uses` stages name.
fn workflow_lookup(context: &Context) -> Lookup {
    Lookup::new(context.project_root, context.home).with_shipped(context.library)
}

/// How `flow check` and `flow show` reach the workflows that a found file uses: through `lookup`, from the place the
/// file was found.
fn reach_of<'a>(lookup: &'a Lookup, found: &Found) -> Reach<'a> {
    Reach {
        resolver: lookup,
        place: found.scope.into(),
    }
}

/// Runs `flow check` or `flow show`.
fn run(
    command: Command,
    context: &Context,
    name: &str,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    let (name, found, skipped) = match find(context, name, out, err) {
        Ok(found) => found,
        Err(code) => return code,
    };
    let lookup = workflow_lookup(context);
    let checked = check_text(
        &name,
        &found.text,
        &found.source,
        Some(reach_of(&lookup, &found)),
    );
    note_built_in_errors(context, &found, &checked, err);
    let code = if checked.is_valid() {
        0
    } else {
        EXIT_WORKFLOW_ERRORS
    };
    match command {
        Command::Check => {
            let assessment = assess(context, &checked, &found, &agent_catalog(context));
            print_check(
                &checked,
                &found.scope,
                &skipped,
                (assessment.hash.as_deref(), &assessment.unreadable),
                context,
                out,
            );
        }
        Command::Show => print_show(&checked, found.scope, &skipped, context.json, out, err),
    }
    code
}

/// The `--param name=value` arguments as a map. A message never holds a value, because a value may be a secret, and an
/// argument with no `=` is not echoed either, for the same reason. Which names the workflow declares and how long a
/// value may be are `prepare`'s questions. A syntax error here is reported before the goal check, which `prepare` makes,
/// so only the message differs from the contract's order, where the goal comes first.
fn parse_params(arguments: &[String]) -> Result<BTreeMap<String, String>, String> {
    let mut params = BTreeMap::new();
    for argument in arguments {
        let Some((name, value)) = argument.split_once('=') else {
            return Err("`--param` needs `name=value`.".to_string());
        };
        if name == "goal" {
            return Err("The goal is given with `--goal`, not `--param`.".to_string());
        }
        if !workflow_core::rules::is_param_name(name) {
            return Err(format!(
                "{} is not a param name.",
                workflow_core::report::quote(name)
            ));
        }
        if params.insert(name.to_string(), value.to_string()).is_some() {
            return Err(format!(
                "The param {} is given more than once.",
                workflow_core::report::quote(name)
            ));
        }
    }
    Ok(params)
}

/// Runs `flow run`. The checks that can refuse the run come first, and nothing is written until they pass: the name,
/// the harness, the workflow, the goal and the prompts, the fake script, and then trust. The run uses the workflow that
/// was checked and hashed here, so a file edited after the confirmation does not run.
fn run_workflow(
    context: &Context,
    name: &str,
    args: &RunArgs,
    ports: &mut TrustPorts,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    // The install index is read here and the engine gets the answer: which runner harnesses are installed.
    let choice = match resolve_harness(
        args.harness.as_deref(),
        installed_runners(context.home),
        args.fake_script.as_deref(),
        args.fake_script_env.as_deref(),
    ) {
        Ok(choice) => choice,
        Err(refusal) => return usage_error(&refusal.to_string(), context, out, err),
    };
    let (name, found, skipped) = match find(context, name, out, err) {
        Ok(found) => found,
        Err(code) => return code,
    };
    let checked = check_text(&name, &found.text, &found.source, None);
    note_built_in_errors(context, &found, &checked, err);
    // What the user types and the trust record is keyed by. It is the name of a project or user file, and
    // `library/<name>` for a shipped one, so the two never share a record.
    let reference = found.reference(&name);
    let Some(workflow) = checked.workflow.clone() else {
        print_show(&checked, found.scope, &skipped, context.json, out, err);
        return EXIT_WORKFLOW_ERRORS;
    };
    if workflow.stages.iter().any(|stage| stage.uses.is_some()) {
        return usage_error(workflow_core::USES_NOT_RUN, context, out, err);
    }
    let params = match parse_params(&args.params) {
        Ok(params) => params,
        Err(message) => return usage_error(&message, context, out, err),
    };
    let mut prepared = match prepare(workflow, args.goal.as_deref(), &params) {
        Ok(prepared) => prepared,
        Err(error) => return usage_error(&error.message(), context, out, err),
    };
    // The run keeps where its workflow was found and the hash of the file, so `flow verify` can find the same one.
    prepared.scope = Some(scope_name(found.scope).to_string());
    prepared.keep_workflow(&found.text);
    // Kiro CLI starts in the project root and finds an agent there, then in the home folder, and nowhere else. This one
    // catalog checks the agents, builds the trust summary and the ambiguity check, and is the one the harness runs
    // from, so the file the user is shown is the file that runs.
    let kiro_catalog = FileAgentCatalog::new(context.project_root, context.home);
    let kiro_program =
        find_program(&["kiro-cli"], None).and_then(|path| path.to_str().map(str::to_string));
    let claude_program =
        find_program(&["claude"], None).and_then(|path| path.to_str().map(str::to_string));
    let claude_acp_program = find_program(&["claude-agent-acp"], None)
        .and_then(|path| path.to_str().map(str::to_string));
    let claude_catalog = claude_catalog(context);
    // The ACP harnesses search for agents where the CLI harness of the same tool does.
    let uses_claude_agents = matches!(choice, HarnessChoice::Claude | HarnessChoice::ClaudeAcp);
    let script = match &choice {
        HarnessChoice::Fake { script } => match Script::load(script) {
            Ok(script) => Some(script),
            Err(why) => {
                let message = format!("The fake script cannot be used: {why}.");
                return usage_error(&message, context, out, err);
            }
        },
        // A stage whose agent the harness cannot see fails before the first stage, and before the trust question: the
        // user has to change the install or the folder, so nothing is shown that cannot run.
        HarnessChoice::KiroCli
        | HarnessChoice::Claude
        | HarnessChoice::KiroCliAcp
        | HarnessChoice::ClaudeAcp => {
            // A session starts in the project root, which a path that is not UTF-8 cannot be given to the launcher as.
            if context.project_root.to_str().is_none() {
                return usage_error(
                    "The project root is not valid UTF-8, so a session cannot start in it.",
                    context,
                    out,
                    err,
                );
            }
            let stages = &prepared.workflow.stages;
            let visible = if uses_claude_agents {
                check_claude_agents(stages, &claude_catalog, context.project_root, context.home)
                    .and_then(|()| {
                        if choice == HarnessChoice::ClaudeAcp {
                            check_claude_acp_agents(stages, &claude_catalog)
                        } else {
                            Ok(())
                        }
                    })
            } else {
                check_kiro_agents(stages, &kiro_catalog, context.project_root, context.home)
            };
            if let Err(message) = visible {
                return usage_error(&message, context, out, err);
            }
            // The program is looked for in the absolute folders of `PATH` only, as `timeout` is. A relative or empty entry
            // (`PATH=/usr/bin:` or `:.`) would let a file in the repository stand in for it, and the trust hash covers
            // tool configuration files, not programs.
            if choice == HarnessChoice::Claude && claude_program.is_none() {
                return usage_error(
                    "`claude` was not found in an absolute folder of `PATH`. A relative or empty `PATH` entry is not \
                     searched, so a file in the project cannot stand in for it. Install Claude Code or fix `PATH`, then \
                     run the workflow again.",
                    context,
                    out,
                    err,
                );
            }
            if choice == HarnessChoice::ClaudeAcp && claude_acp_program.is_none() {
                return usage_error(
                    "`claude-agent-acp` was not found in an absolute folder of `PATH`. A relative or empty `PATH` entry is \
                     not searched, so a file in the project cannot stand in for it. Install the adapter or fix `PATH`, \
                     then run the workflow again.",
                    context,
                    out,
                    err,
                );
            }
            if matches!(choice, HarnessChoice::KiroCli | HarnessChoice::KiroCliAcp)
                && kiro_program.is_none()
            {
                return usage_error(
                    "`kiro-cli` was not found in an absolute folder of `PATH`. A relative or empty `PATH` entry is not \
                     searched, so a file in the project cannot stand in for it. Install Kiro CLI or fix `PATH`, then run \
                     the workflow again.",
                    context,
                    out,
                    err,
                );
            }
            None
        }
    };

    let assessment = run_assessment(context, &checked, &found, &choice);
    let subject = Subject {
        name: &reference,
        checked: &checked,
        found: &found,
        assessment: &assessment,
    };
    if let Err(code) = gate(context, &subject, args.trust.as_deref(), ports, out, err) {
        return code;
    }
    // A gate asks a person at the terminal. The fake harness answers from its script and so needs no terminal.
    let has_gate = prepared.workflow.has_gate();
    if has_gate && script.is_none() && !ports.terminal.is_available() {
        let first = prepared
            .workflow
            .stages
            .iter()
            .find(|stage| stage.gate.is_some())
            .map_or("", |stage| stage.name.as_str());
        let message = format!(
            "The stage {first} waits for a person, but {}. Run the workflow in a terminal.",
            cannot_ask_because(&*ports.terminal)
        );
        return usage_error(&message, context, out, err);
    }

    let mut store = match FileRunStore::open(context.project_root) {
        Ok(store) => store,
        Err(error) => return runtime_error(&error.0, context, out, err),
    };
    let mut lock = FileRunLock::new(context.project_root);
    let owner = current_owner();
    // The wait of a gate takes real time here: only the time that the fake harness adds is simulated.
    let clock = Rc::new(SimulatedClock::sleeping());
    // From here on a Ctrl-C, SIGTERM or SIGHUP does not end this process by itself on a real harness: it ends the session's
    // group through the launcher and halts the run. The fake harness starts no process, so it keeps the default, except
    // in a run with a gate: the prompt reads the flag, and the fake harness ends its sessions when it is set.
    let interrupt = Arc::new(AtomicBool::new(false));
    // A `run` check starts a program on any harness, so it needs the handler too.
    let has_run_check = prepared.workflow.has_run_check();
    if has_gate || has_run_check || !matches!(choice, HarnessChoice::Fake { .. }) {
        if let Err(error) = flow_interrupt::watch(&interrupt) {
            let message =
                format!("Interrupts cannot be handled, so the run was not started: {error}");
            return runtime_error(&message, context, out, err);
        }
    }
    let mut launcher = SystemLauncher::new()
        .with_interrupt(Arc::clone(&interrupt))
        .with_end_leftovers(args.end_leftovers);
    // The harness holds a mutable borrow of the launcher above, so the checks get one of their own.
    let check_launcher = SystemLauncher::new().with_interrupt(Arc::clone(&interrupt));
    // Without `timeout` the stage limit lasts only while this process does. One line says so before the first session,
    // and before the first check.
    if (matches!(
        choice,
        HarnessChoice::KiroCli | HarnessChoice::KiroCliAcp | HarnessChoice::ClaudeAcp
    ) || has_run_check)
        && !launcher.guards_limit()
    {
        let _ = writeln!(err, "warning: {NO_TIMEOUT_WARNING}");
    }
    let started = match start(
        &prepared,
        choice.name(),
        owner,
        &mut store,
        &mut lock,
        &*clock,
        &mut launcher,
    ) {
        Ok(started) => started,
        Err(error) => return refused(&error, &lock, context, out, err),
    };
    for swept in &started.swept {
        for line in swept_lines(
            swept,
            if context.json {
                Audience::Json
            } else {
                Audience::Terminal
            },
            true,
        ) {
            let _ = writeln!(err, "{line}");
        }
    }
    if !context.json {
        for ended in &started.recovered {
            let _ = writeln!(
                err,
                "note: Run {} was left running by process {}, which is gone. It now reads as {}.",
                ended.run_id,
                ended.owner.pid,
                ended.status.as_str()
            );
        }
    }
    // Shown under `--json` too, since stdout carries only the run state and the run is still marked `running`.
    for stuck in &started.unrecovered {
        let _ = writeln!(
            err,
            "warning: Run {} was left running by a process that is gone, but it could not be ended, so it still reads \
             as running: {}",
            stuck.run_id, stuck.error.0
        );
    }
    let mut run = started.run;
    // The run folder exists now, so the sessions and the checks can look for a stop request in it.
    let stop = StopMarker::of_run(context.project_root, &run.run_id).check();
    let mut launcher = launcher.with_stop_check(stop.clone());
    let mut check_launcher = check_launcher.with_stop_check(stop.clone());
    let answers_script = script.as_ref().map(ScriptAnswers::new);
    let mut inner = build_harness(
        &choice,
        script,
        &clock,
        &mut launcher,
        &kiro_catalog,
        &claude_catalog,
        Programs {
            kiro: kiro_program.as_deref(),
            claude: claude_program.as_deref(),
            claude_acp: claude_acp_program.as_deref(),
        },
        context.project_root,
        context.color,
        None,
        stop,
        None,
        Some(Arc::clone(&interrupt)),
    );
    // The confirmation covers what was on disk when it was given. The runner reads the tool configuration files again
    // before each session, so an edit made while the summary was on screen, or by an earlier stage, does not run under
    // the old confirmation. A file that can no longer be read in full counts as a change. The gate has refused a run
    // with no hash, so the empty fallback is never reached, and it would match nothing.
    let unchanged = assessment.session_check(context, &checked);
    let mut harness = GuardedHarness::new(&mut *inner, &unchanged);
    let json = context.json;
    let prefix = output::error_prefix(context.color, "konductor flow:");
    let mut report = |stage: &StageState, detail: Option<&str>| {
        if !json {
            let _ = writeln!(out, "{}", stage_line(stage));
        }
        // What blocked the stage, for a person. The stage keeps it too, cleaned, as its detail.
        if let Some(detail) = detail {
            let _ = writeln!(err, "{prefix} {}", blocked_detail_line(&stage.name, detail));
        }
    };
    let mut files = ProjectDir::new(context.project_root);
    let root_text = context.project_root.to_string_lossy();
    let mut project = Project {
        files: &mut files,
        checks: Some(check_ports(&mut check_launcher, &unchanged, &root_text)),
    };
    let mut answers = TerminalAnswers::new(ports.terminal, answers_script, Arc::clone(&interrupt));
    let executed = execute_with_answers(
        &mut run,
        &prepared,
        &mut harness,
        &*clock,
        &mut store,
        &mut project,
        &mut answers,
        &mut report,
    );
    lock.release();
    if let Some(stage) = harness.refused_stage().map(str::to_string) {
        let prefix = output::error_prefix(context.color, "konductor flow:");
        let found = harness.refused_cause().unwrap_or_default();
        let message = halt_message(assessment.needed, &stage, found, &reference);
        let _ = writeln!(err, "{prefix} {message}");
    }
    if let Err(error) = executed {
        return runtime_error(&error.0, context, out, err);
    }
    print_run(&run, context, out);
    match run.status {
        RunStatus::Passed => 0,
        _ => EXIT_HALTED,
    }
}

/// The programs of the real harnesses, as found in the absolute folders of `PATH`. Only the one a run uses is read.
struct Programs<'a> {
    kiro: Option<&'a str>,
    claude: Option<&'a str>,
    claude_acp: Option<&'a str>,
}

/// The harness of a run. `script` is the loaded fake script, which only the `fake` harness has. A real harness starts
/// its sessions in `project_root` and says on standard error when one does not end well. The caller has checked that
/// the program of a real harness was found. `console` is where the harness gives the lines its sessions print as they
/// print them.
#[allow(clippy::too_many_arguments)]
fn build_harness<'a>(
    choice: &HarnessChoice,
    script: Option<Script>,
    clock: &Rc<SimulatedClock>,
    launcher: &'a mut SystemLauncher,
    kiro_catalog: &'a FileAgentCatalog,
    claude_catalog: &'a FileAgentCatalog,
    programs: Programs<'_>,
    project_root: &Path,
    color: ColorMode,
    console: Option<ConsoleTaps>,
    stop: StopCheck,
    input: Option<StageInputs>,
    interrupt: Option<Arc<AtomicBool>>,
) -> Box<dyn Harness + 'a> {
    match script {
        Some(script) => {
            let fake = FakeHarness::new(script, Rc::clone(clock))
                .with_console(console)
                .with_root(project_root)
                .with_stop_check(stop);
            Box::new(match interrupt {
                Some(flag) => fake.with_interrupt(flag),
                None => fake,
            })
        }
        None => {
            let cwd = project_root.to_string_lossy();
            let prefix = output::error_prefix(color, "konductor flow:");
            // One line on standard error when a session does not end well. It is not part of the run state.
            let note = Box::new(move |line: &str| {
                let _ = writeln!(std::io::stderr(), "{prefix} {line}");
            });
            let test_limits = (
                acp_test_limit(ACP_TEST_LIMIT_ENV),
                acp_test_limit(ACP_TEST_GRACE_ENV),
            );
            match choice {
                HarnessChoice::Claude => Box::new(
                    ClaudeHarness::new(
                        launcher,
                        claude_catalog,
                        programs.claude.expect("checked above: claude was found"),
                        &cwd,
                        note,
                    )
                    .with_console(console)
                    .with_input(input),
                ),
                HarnessChoice::KiroCliAcp => Box::new(
                    AcpHarness::new(
                        launcher,
                        kiro_catalog,
                        AcpKind::KiroCli,
                        programs.kiro.expect("checked above: kiro-cli was found"),
                        &cwd,
                        note,
                    )
                    .with_test_limits(test_limits.0, test_limits.1),
                ),
                HarnessChoice::ClaudeAcp => Box::new(
                    AcpHarness::new(
                        launcher,
                        claude_catalog,
                        AcpKind::Claude,
                        programs
                            .claude_acp
                            .expect("checked above: claude-agent-acp was found"),
                        &cwd,
                        note,
                    )
                    .with_test_limits(test_limits.0, test_limits.1),
                ),
                HarnessChoice::KiroCli | HarnessChoice::Fake { .. } => Box::new(
                    KiroHarness::new(
                        launcher,
                        kiro_catalog,
                        programs.kiro.expect("checked above: kiro-cli was found"),
                        &cwd,
                        note,
                    )
                    .with_console(console)
                    .with_input(input),
                ),
            }
        }
    }
}

/// Environment variables that shorten the time limit of an ACP stage and the wait after `session/cancel`, in
/// milliseconds. The limit is 30 minutes and the wait is 10 seconds, so a test of the time limit sets these. They can
/// only make the limits shorter, and they are read in debug builds only: a release build ignores them.
const ACP_TEST_LIMIT_ENV: &str = "KONDUCTOR_ACP_TEST_LIMIT_MS";
const ACP_TEST_GRACE_ENV: &str = "KONDUCTOR_ACP_TEST_GRACE_MS";

#[cfg(debug_assertions)]
fn acp_test_limit(name: &str) -> Option<u64> {
    std::env::var(name).ok()?.trim().parse().ok()
}

#[cfg(not(debug_assertions))]
fn acp_test_limit(_name: &str) -> Option<u64> {
    None
}

/// `stage plan: passed`, or `stage plan: blocked (RESULT_MISSING)`.
fn stage_line(stage: &StageState) -> String {
    match stage.status {
        StageStatus::Blocked(reason) => {
            format!("stage {}: blocked ({})", stage.name, reason.as_str())
        }
        status => format!("stage {}: {}", stage.name, status.as_str()),
    }
}

/// `stage plan: DESIGN.md: not there`: what blocked a stage, for a person. The file name comes from the workflow, so it
/// is made safe to print. The line is never part of the run state.
pub(super) fn blocked_detail_line(stage: &str, detail: &str) -> String {
    // A check's detail goes on over more lines, the last lines of its output. Each is made safe to print on its own.
    let mut lines = detail.lines().map(workflow_core::trust::plain_long);
    let first = lines.next().unwrap_or_default();
    let mut text = format!("stage {stage}: {first}");
    for line in lines {
        text.push('\n');
        text.push_str(&line);
    }
    text
}

fn print_run(run: &Run, context: &Context, out: &mut dyn Write) {
    if context.json {
        let _ = writeln!(out, "{}", run.to_json().compact());
        return;
    }
    let word = run.status.as_str();
    let label = match run.status {
        RunStatus::Passed => status::ok(context.color, word),
        _ => status::error(context.color, word),
    };
    // A run on the fake harness ran no agent, so its last line must not read like a real run.
    let note = if run.harness == "fake" {
        " (harness: fake, no agent ran)"
    } else {
        ""
    };
    let _ = writeln!(out, "run {}: {label}{note}", run.run_id);
}

/// A run that did not start because of the lock (exit 75), or because a file could not be written (exit 1).
fn refused(
    error: &StartError,
    lock: &FileRunLock,
    context: &Context,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    // Both codes mean that another process holds the lock. Only `already_running` names its run.
    let (code, message) = match error {
        StartError::AlreadyRunning(holder) if holder.is_verify() => (
            "already_running",
            format!(
                "A `flow verify` is running in this workspace, owned by process {}. Try again when it ends.",
                holder.owner.pid
            ),
        ),
        StartError::AlreadyRunning(holder) => (
            "already_running",
            format!(
                "Another run is active in this workspace: run {}, owned by process {}. Try again when it ends.",
                holder.run_id, holder.owner.pid
            ),
        ),
        StartError::UnreadableLock => (
            "lock_unreadable",
            format!(
                "The workspace lock {} is held but its record cannot be read, or another start is taking it at this \
                 moment. Which run is active is not known. Try again in a moment.",
                lock.path().display()
            ),
        ),
        StartError::Port(error) => return runtime_error(&error.0, context, out, err),
    };
    if context.json {
        let mut extra = vec![("code", serde_json::Value::from(code))];
        if let StartError::AlreadyRunning(holder) = error {
            // A verify holds the lock and runs no run, so there is no id to give.
            if !holder.is_verify() {
                extra.push(("run_id", serde_json::Value::from(holder.run_id.as_str())));
            }
            extra.push(("pid", serde_json::Value::from(holder.owner.pid)));
        }
        let envelope = crate::cli::report::build_error_json("flow", &message, extra);
        let _ = writeln!(out, "{envelope}");
    } else {
        let prefix = output::error_prefix(context.color, "konductor flow:");
        let _ = writeln!(err, "{prefix} {message}");
    }
    EXIT_ALREADY_RUNNING
}

/// A failure to read or write the run state, exit 1.
fn runtime_error(message: &str, context: &Context, out: &mut dyn Write, err: &mut dyn Write) -> u8 {
    if context.json {
        let envelope = crate::cli::report::build_error_json("flow", message, Vec::new());
        let _ = writeln!(out, "{envelope}");
    } else {
        let prefix = output::error_prefix(context.color, "konductor flow:");
        let _ = writeln!(err, "{prefix} {message}");
    }
    EXIT_HALTED
}

/// A failure to keep or find the trust record, exit 74. Nothing ran.
fn record_error(message: &str, context: &Context, out: &mut dyn Write, err: &mut dyn Write) -> u8 {
    runtime_error(message, context, out, err);
    EXIT_RECORD
}

fn usage_error(message: &str, context: &Context, out: &mut dyn Write, err: &mut dyn Write) -> u8 {
    report_usage_error(message, context.json, context.color, out, err)
}

/// A usage error of the command itself (a bad or unknown name). These stay local, with no telemetry event, because
/// `flow` only reads files and a mistyped name is not a fault worth reporting. A failure to find the current directory
/// is different, and goes through the shared helper in `dispatch.rs`.
///
/// The CLI's `{command, error}` envelope on stdout under `--json`, a line on stderr otherwise.
fn report_usage_error(
    message: &str,
    json: bool,
    color: ColorMode,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    if json {
        let envelope = crate::cli::report::build_error_json("flow", message, Vec::new());
        let _ = writeln!(out, "{envelope}");
    } else {
        let prefix = output::error_prefix(color, "konductor flow:");
        let _ = writeln!(err, "{prefix} {message}");
    }
    EXIT_USAGE_ERROR
}

fn print_check(
    checked: &Checked,
    scope: &Scope,
    skipped: &[Skipped],
    trust: (Option<&str>, &[UnreadableConfig]),
    context: &Context,
    out: &mut dyn Write,
) {
    // The hash, or, when the tool configuration cannot be read in full, each entry that stops it.
    let (trust_hash, unreadable) = trust;
    let scope = *scope;
    if context.json {
        let mut report = report_with_provenance(checked, scope, skipped);
        // A repo whose tool configuration cannot be read in full has no hash, so the field is left out.
        if let Some(hash) = trust_hash {
            report.insert("trust_hash", Json::str(hash));
        }
        if !unreadable.is_empty() {
            let entries = unreadable
                .iter()
                .map(|entry| {
                    let mut item = Json::object();
                    item.insert("path", Json::str(&entry.path));
                    item.insert("reason", Json::str(&entry.reason));
                    item
                })
                .collect();
            report.insert("unreadable_config", Json::Array(entries));
        }
        let _ = writeln!(out, "{}", report.compact());
        return;
    }
    if checked.is_valid() {
        let stages = checked.stage_count;
        let plural = if stages == 1 { "" } else { "s" };
        let _ = writeln!(
            out,
            "{} {} ({}, {stages} stage{plural})",
            status::ok(context.color, "ok:"),
            checked.name,
            scope_name(scope)
        );
        match trust_hash {
            Some(hash) => {
                let _ = writeln!(out, "trust hash: {hash}");
            }
            None => {
                let listed: Vec<String> = unreadable
                    .iter()
                    .map(|entry| cause(&entry.path, &entry.reason))
                    .collect();
                let _ = writeln!(
                    out,
                    "trust hash: none, because the tool configuration of this repository cannot be read in full: {}",
                    listed.join("; ")
                );
            }
        }
        return;
    }
    write_diagnostics(checked, Some(scope), context.color, out);
}

fn print_show(
    checked: &Checked,
    scope: Scope,
    skipped: &[Skipped],
    json: bool,
    out: &mut dyn Write,
    err: &mut dyn Write,
) {
    match &checked.workflow {
        Some(workflow) => {
            let _ = writeln!(out, "{}", workflow.to_json().pretty());
        }
        // A workflow with errors has no resolved form. In `--json` mode the report goes to stdout, so a script reads
        // one stream. Otherwise it goes to stderr, and stdout stays empty rather than hold something that is not the
        // workflow.
        None if json => {
            let report = report_with_provenance(checked, scope, skipped);
            let _ = writeln!(out, "{}", report.compact());
        }
        // The color helpers follow the state of stdout, so a line for stderr is written plain.
        None => write_diagnostics(checked, None, ColorMode::disabled(), err),
    }
}

fn write_diagnostics(
    checked: &Checked,
    scope: Option<Scope>,
    color: ColorMode,
    out: &mut dyn Write,
) {
    for d in &checked.diagnostics {
        let _ = writeln!(
            out,
            "{}:{}:{}: {} {}: {}",
            d.file,
            d.line,
            d.column,
            status::error(color, d.severity.as_str()),
            d.code.as_str(),
            d.message
        );
        if let Some(suggestion) = &d.suggestion {
            let _ = writeln!(out, "    suggestion: {suggestion}");
        }
    }
    let count = checked.errors();
    let plural = if count == 1 { "" } else { "s" };
    let place = scope.map_or(String::new(), |s| format!(" ({})", scope_name(s)));
    let _ = writeln!(out, "{}{place}: {count} error{plural}", checked.name);
}

// ---------------------------------------------------------------------------------------------------------------------
// Trust
// ---------------------------------------------------------------------------------------------------------------------

/// What the trust rules make of one workflow in this repository.
struct Assessment {
    /// The trust hash: the workflow and its prompt files as parsed, and the repo tool configuration files. `None` while
    /// an entry of the tool configuration cannot be read in full: such an entry has no hash, and the run is refused.
    hash: Option<String>,
    config: Vec<ConfigFile>,
    /// The files the install index vouched for at this point. Every later scan of the run uses this set.
    installed: InstalledFiles,
    /// The config entries the scan could not read. While there is one, nothing can be trusted: a change behind it
    /// would not show in a hash.
    unreadable: Vec<UnreadableConfig>,
    /// Whether running the workflow needs the user's confirmation.
    needed: bool,
    /// The agents of the workflow whose id does not lead to one definition. The harness may use a file the summary
    /// would not describe, so the run and the trust record are refused. The trust hash is still made.
    ambiguous_agents: Vec<AmbiguousAgent>,
    /// The catalog that the ambiguity check and the summary read: the one the chosen harness runs from.
    catalog: FileAgentCatalog,
    /// Whether the question that this assessment leads to should say why it is asked: the folder's install entry exists
    /// and holds no file records.
    records_missing: bool,
    /// Whether the summary lists the agents. Only `flow verify` leaves them out: it starts none.
    show_agents: bool,
    /// Whether the assessment is for `flow verify`, which words its question and its refusals for a verify.
    for_verify: bool,
}

impl Assessment {
    /// The check before each session of a run, for the files as this assessment saw them. It counts files with the set
    /// of installed files taken when the run was assessed and never reads the index again, so a stage that records a
    /// file it also adds cannot hide it from the next stage's check. The gate has refused a run with no hash, so the
    /// empty fallback for a missing hash is never reached, and it would match nothing.
    fn session_check<'a>(
        &'a self,
        context: &'a Context<'_>,
        checked: &'a Checked,
    ) -> impl Fn() -> Result<(), String> + 'a {
        let confirmed = self.hash.clone().unwrap_or_default();
        move || {
            config_unchanged(
                context,
                &self.installed,
                &checked.trust_inputs,
                &self.config,
                &confirmed,
            )
        }
    }
}

/// The repo tool configuration files as they are now, or every entry that cannot be read in full.
///
/// `installed` is what the install index vouched for when the run was assessed. It is not read again, so a stage
/// that changes the index cannot hide a file it adds.
fn scan_config(
    context: &Context,
    installed: &InstalledFiles,
) -> Result<Vec<ConfigFile>, Vec<UnreadableConfig>> {
    scan_repo_config(context.cwd, context.home, context.project_root, installed)
}

/// A path and what is wrong with it, for a message. Both come from the files of the repo, so they are made printable.
fn cause(path: &str, what: &str) -> String {
    format!(
        "`{}` {}",
        workflow_core::trust::plain(path),
        workflow_core::trust::plain(what)
    )
}

/// The first path, in path order, that is not the same in `after` as it was in `before`, and how it differs.
fn first_difference(before: &[ConfigFile], after: &[ConfigFile]) -> String {
    let mut changes: Vec<(&str, &str)> = Vec::new();
    for file in after {
        match before.iter().find(|b| b.path == file.path) {
            None => changes.push((&file.path, "was added")),
            Some(old) if old.bytes != file.bytes => changes.push((&file.path, "was edited")),
            Some(_) => {}
        }
    }
    for file in before {
        if !after.iter().any(|a| a.path == file.path) {
            changes.push((&file.path, "was removed"));
        }
    }
    changes.sort();
    match changes.first() {
        Some((path, what)) => cause(path, what),
        None => "the files no longer match what was confirmed".to_string(),
    }
}

/// The check before each session: `Ok` while the tool configuration files are as they were confirmed, and otherwise
/// the first path that differs or cannot be read, with the reason. `installed` is the set of files the install index
/// vouched for when the run was assessed, so the files counted now are counted by the same rule as then.
fn config_unchanged(
    context: &Context,
    installed: &InstalledFiles,
    inputs: &TrustInputs,
    confirmed_files: &[ConfigFile],
    confirmed_hash: &str,
) -> Result<(), String> {
    match scan_config(context, installed) {
        Err(unreadable) => Err(unreadable.first().map_or_else(
            || "a tool configuration file cannot be read".to_string(),
            |entry| cause(&entry.path, &entry.reason),
        )),
        Ok(files) if inputs.hash(&files) == confirmed_hash => Ok(()),
        Ok(files) => Err(first_difference(confirmed_files, &files)),
    }
}

/// What the user is told when the check refused the session of `stage`. When the run needed no confirmation, nothing
/// was confirmed, so the change is dated from the start of the run.
fn halt_message(needed: bool, stage: &str, found: &str, name: &str) -> String {
    let since = if needed {
        "after the workflow was confirmed"
    } else {
        "since the run started"
    };
    format!(
        "The tool configuration files of this repository changed {since}: {found}. Stage `{stage}` did not start. \
         Review the files and run `konductor flow trust {name}`, then run it again."
    )
}

/// What `flow run` assesses for `choice`: the summary catalog of that harness, and the agents that another search would
/// read as another file.
fn run_assessment(
    context: &Context,
    checked: &Checked,
    found: &Found,
    choice: &HarnessChoice,
) -> Assessment {
    let summary = Summary::of_run(choice);
    let mut assessment = assess(context, checked, found, &summary.catalog(context));
    // The record this run may make covers the file of every real harness, not only the one that runs now. The fake
    // harness is for tests, runs no agent and is never a default, so it keeps the search from the current folder.
    if !matches!(choice, HarnessChoice::Fake { .. }) {
        add_cross_mismatches(context, checked, &mut assessment.ambiguous_agents, summary);
    }
    if matches!(choice, HarnessChoice::Claude | HarnessChoice::ClaudeAcp) {
        // The summary above is the Claude catalog. The search from the current folder is compared as well, because
        // the hash scan starts there, so a file nearer to it is never left unshown.
        add_claude_mismatches(
            &mut assessment.ambiguous_agents,
            checked,
            context,
            &agent_catalog(context),
            context.cwd,
        );
    }
    assessment
}

/// The agent catalog of the fake harness and of `flow check`: the working folder, the folders above it up to the git
/// root (the filesystem root when there is none), then the home folder. Kiro CLI does not search that way, so a run on it uses a catalog of its own.
fn agent_catalog(context: &Context) -> FileAgentCatalog {
    let folders = config_folders(context.cwd, context.home);
    FileAgentCatalog::new(context.cwd, context.home)
        .with_folders_above(folders.get(1..).unwrap_or_default())
}

/// The catalog of a run on Claude Code, which starts its session in the project root: the project root, the folders
/// above it up to the git top folder, or the filesystem root when there is none (the nearest definition wins), then the
/// home folder.
fn claude_catalog(context: &Context) -> FileAgentCatalog {
    FileAgentCatalog::new(context.project_root, context.home).with_folders_above(
        config_folders(context.project_root, context.home)
            .get(1..)
            .unwrap_or_default(),
    )
}

/// Marks as ambiguous each agent of the workflow for which the search that built the summary (`summary`, whose first
/// folder is `summary_base`) and the search Claude Code makes from the project root find different files, so the file the
/// user confirms is the file that runs. Files are compared by their resolved path and not by the label a catalog shows,
/// which is relative for the first folder searched and absolute for a folder above it. Where the two searches pick the
/// same file, nothing is added.
fn add_claude_mismatches(
    ambiguous: &mut Vec<AmbiguousAgent>,
    checked: &Checked,
    context: &Context,
    summary: &FileAgentCatalog,
    summary_base: &Path,
) {
    let Some(workflow) = checked.workflow.as_ref() else {
        return;
    };
    let claude = claude_catalog(context);
    let pick = |catalog: &FileAgentCatalog, agent: &str| {
        catalog
            .definitions(agent)
            .into_iter()
            .find(|d| d.runner == Runner::Claude)
    };
    let mut seen: Vec<&str> = Vec::new();
    for stage in workflow
        .stages
        .iter()
        // A `uses` stage names no agent. Its empty id would find no definition, so this filter states the rule.
        .filter(|stage| stage.gate.is_none() && stage.uses.is_none())
    {
        let agent = stage.agent.as_str();
        if seen.contains(&agent) {
            continue;
        }
        seen.push(agent);
        let shown = pick(summary, agent);
        let runs = pick(&claude, agent);
        let same_file = match (&shown, &runs) {
            (None, None) => true,
            (Some(a), Some(b)) => {
                !a.ambiguous
                    && !b.ambiguous
                    && kiro_file_path(summary_base, context.home, &a.file)
                        == kiro_file_path(context.project_root, context.home, &b.file)
            }
            _ => false,
        };
        if same_file {
            continue;
        }
        let name = |d: &Option<workflow_core::ports::AgentDefinition>, base: &Path| {
            d.as_ref().map_or_else(
                || "no file".to_string(),
                |d| {
                    let path = kiro_file_path(base, context.home, &d.file);
                    format!(
                        "`{}`",
                        workflow_core::trust::plain(&short_path(context, &path))
                    )
                },
            )
        };
        ambiguous.push(AmbiguousAgent {
            agent: agent.to_string(),
            reason: format!(
                "Claude Code file {}, summary file {}",
                name(&runs, context.project_root),
                name(&shown, summary_base)
            ),
        });
    }
}

/// The catalog for `flow trust`, which has no `--harness`: the one a `flow run` without it would use. When that is not
/// the Kiro catalog (no index, only `claude`, both runners, or neither), it is the search from the current folder. That
/// search shows the nearest file of each agent, which can be another file than the one Kiro CLI runs, and a run with
/// `--harness kiro-cli` or `--harness claude` needs no install record, so [`add_kiro_mismatches`] and
/// [`add_claude_mismatches`] compare it with the catalog of each run for every agent, whatever the index says.
fn trust_catalog(context: &Context) -> FileAgentCatalog {
    Summary::of_trust(context).catalog(context)
}

/// The search that builds the trust summary, and with it the files the user is shown before a record is made.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Summary {
    /// The project root and the home folder, which is where Kiro CLI looks.
    Kiro,
    /// The project root, the folders above it up to the git top folder (or the filesystem root), and the home folder, as
    /// Claude Code looks.
    Claude,
    /// The working folder, the folders above it, and the home folder.
    Cwd,
}

impl Summary {
    /// The summary of `flow trust`, which has no `--harness`: the one a `flow run` without it would use.
    fn of_trust(context: &Context) -> Summary {
        match resolve_harness(None, installed_runners(context.home), None, None) {
            Ok(HarnessChoice::KiroCli) => Summary::Kiro,
            Ok(HarnessChoice::Claude) => Summary::Claude,
            _ => Summary::Cwd,
        }
    }

    /// The summary of `flow run` with `choice`.
    fn of_run(choice: &HarnessChoice) -> Summary {
        match choice {
            HarnessChoice::KiroCli | HarnessChoice::KiroCliAcp => Summary::Kiro,
            HarnessChoice::Claude | HarnessChoice::ClaudeAcp => Summary::Claude,
            HarnessChoice::Fake { .. } => Summary::Cwd,
        }
    }

    fn catalog(self, context: &Context) -> FileAgentCatalog {
        match self {
            Summary::Kiro => FileAgentCatalog::new(context.project_root, context.home),
            Summary::Claude => claude_catalog(context),
            Summary::Cwd => agent_catalog(context),
        }
    }

    /// The folder that the labels of the catalog are below: its first folder searched.
    fn base<'a>(self, context: &'a Context) -> &'a Path {
        match self {
            Summary::Kiro | Summary::Claude => context.project_root,
            Summary::Cwd => context.cwd,
        }
    }
}

/// The one rule for every record, whichever path makes it (`flow trust`, `flow trust --yes`, and the confirmation in
/// `flow run`): a trust record is made only when the summary shows the file that each harness would read for each agent.
/// The hash is the same whichever catalog built the summary, and a later `flow run --harness kiro-cli` or `--harness
/// claude` needs no install record, so the summary is compared with the search of each harness it was not built from.
fn add_cross_mismatches(
    context: &Context,
    checked: &Checked,
    ambiguous: &mut Vec<AmbiguousAgent>,
    summary: Summary,
) {
    let (catalog, base) = (summary.catalog(context), summary.base(context));
    if summary != Summary::Kiro {
        add_kiro_mismatches(context, checked, ambiguous, &catalog, base);
    }
    if summary != Summary::Claude {
        add_claude_mismatches(ambiguous, checked, context, &catalog, base);
    }
}

/// The path of the Kiro agent file that `definition` shows, so two searches that label it differently can be compared.
/// `base` is the folder that an unlabelled path is below.
fn kiro_file_path(base: &Path, home: Option<&Path>, file: &str) -> PathBuf {
    let joined = match (file.strip_prefix("~/"), home) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => base.join(file),
    };
    // A folder reached through a link has two spellings, so the paths are compared in their resolved form.
    std::fs::canonicalize(&joined).unwrap_or(joined)
}

/// `path` as a message shows it: below the project root it is relative to it, below the home folder it starts with `~/`.
fn short_path(context: &Context, path: &Path) -> String {
    let resolved =
        |folder: &Path| std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
    if let Ok(rest) = path.strip_prefix(resolved(context.project_root)) {
        return rest.display().to_string();
    }
    if let Some(rest) = context
        .home
        .and_then(|home| path.strip_prefix(resolved(home)).ok())
    {
        return format!("~/{}", rest.display());
    }
    path.display().to_string()
}

/// For `flow trust` whenever [`trust_catalog`] is not the Kiro catalog, whatever the install index says: a later
/// `flow run --harness kiro-cli` needs no record of a Kiro install, and it runs the file that Kiro CLI finds, which looks
/// only in the project root and the home folder, while the summary was built from the search from the current folder.
/// The trust hash is the same whichever catalog built the summary, so the record would cover the run of a file that the
/// summary did not show. For each agent of the workflow, the file of the one search must be the file of the other. When
/// they differ, or either side is ambiguous, the trust record is refused. The check is the one
/// `FileAgentCatalog::kiro_agent` gives the run, so the two cannot drift apart.
fn add_kiro_mismatches(
    context: &Context,
    checked: &Checked,
    ambiguous: &mut Vec<AmbiguousAgent>,
    nearest: &FileAgentCatalog,
    nearest_base: &Path,
) {
    let Some(workflow) = checked.workflow.as_ref() else {
        return;
    };
    use workflow_core::ports::{AgentCatalog, Runner};
    // `nearest` is the catalog the summary was built from, and `nearest_base` the folder its labels are below.
    let kiro = FileAgentCatalog::new(context.project_root, context.home);
    let mut seen: Vec<&str> = Vec::new();
    for stage in workflow
        .stages
        .iter()
        // A `uses` stage names no agent. Its empty id would find no definition, so this filter states the rule.
        .filter(|stage| stage.gate.is_none() && stage.uses.is_none())
    {
        let agent = stage.agent.as_str();
        if seen.contains(&agent) {
            continue;
        }
        seen.push(agent);
        let from_cwd: Vec<_> = nearest
            .definitions(agent)
            .into_iter()
            .filter(|d| d.runner == Runner::KiroCli)
            .collect();
        let from_root = kiro.kiro_agent(agent);
        // A later Kiro run that finds no file stops at "Kiro CLI cannot see it" before any trust question, so no record
        // of it is used, and a Kiro file that is unreadable on its own is refused by its own run. Only a file that Kiro
        // finds, that is readable, and that the summary does not show, can differ.
        if from_root.is_none() || from_root.as_ref().is_some_and(|r| r.definition.ambiguous) {
            continue;
        }
        // A file with unknown tools is not a mismatch when both searches pick it: the summary then says the tools are
        // unreadable, and that is the file that runs. An ambiguous agent may be another file, so it is refused.
        let unclear = |d: &workflow_core::ports::AgentDefinition| d.ambiguous;
        let same_file = match (from_cwd.as_slice(), &from_root) {
            ([one], Some(root)) => {
                !unclear(one)
                    && !unclear(&root.definition)
                    && kiro_file_path(nearest_base, context.home, &one.file)
                        == kiro_file_path(context.project_root, context.home, &root.definition.file)
            }
            _ => false,
        };
        if same_file {
            continue;
        }
        let shown = |files: Vec<String>| {
            if files.is_empty() {
                "no file".to_string()
            } else {
                files.join(", ")
            }
        };
        let cwd_files = shown(
            from_cwd
                .iter()
                .map(|d| {
                    let path = kiro_file_path(nearest_base, context.home, &d.file);
                    format!(
                        "`{}`",
                        workflow_core::trust::plain(&short_path(context, &path))
                    )
                })
                .collect(),
        );
        let root_files = shown(
            from_root
                .iter()
                .map(|a| {
                    let path =
                        kiro_file_path(context.project_root, context.home, &a.definition.file);
                    format!(
                        "`{}`",
                        workflow_core::trust::plain(&short_path(context, &path))
                    )
                })
                .collect(),
        );
        ambiguous.push(AmbiguousAgent {
            agent: agent.to_string(),
            // The Kiro file comes first: it is below the project root or the home folder, so it is short, and the
            // nearest file may be a long path that the refusal text cuts at its end.
            reason: format!("Kiro CLI file {root_files}, nearest file {cwd_files}"),
        });
    }
}

fn assess(
    context: &Context,
    checked: &Checked,
    found: &Found,
    catalog: &FileAgentCatalog,
) -> Assessment {
    let ambiguous_agents = checked
        .workflow
        .as_ref()
        .map(|workflow| ambiguous_agents(workflow, catalog))
        .unwrap_or_default();
    // One read of the index gives both, so the set of hashes and the hint always come from the same version.
    let entry = own_index_entry(context.project_root, context.home);
    let installed = installed_files_of(entry.as_ref());
    let records_missing = records_missing_after_upgrade(entry.as_ref());
    match scan_config(context, &installed) {
        Ok(config) => Assessment {
            hash: Some(checked.trust_inputs.hash(&config)),
            needed: needs_trust(
                found.scope == Scope::Project,
                checked.workflow.as_ref(),
                &config,
            ),
            unreadable: Vec::new(),
            config,
            installed,
            ambiguous_agents,
            catalog: catalog.clone(),
            records_missing,
            show_agents: true,
            for_verify: false,
        },
        // Nothing can be hashed, and the repo has tool configuration, so the gate must refuse.
        Err(unreadable) => Assessment {
            hash: None,
            needed: true,
            unreadable,
            config: Vec::new(),
            installed,
            ambiguous_agents,
            catalog: catalog.clone(),
            records_missing,
            show_agents: true,
            for_verify: false,
        },
    }
}

/// The files that a project install of Konductor wrote here and that still have the hash it gave them, so they are not
/// counted as tool configuration of the repo.
///
/// What vouches for a file is the install index in the user's home, which no clone can write: `install` and `update`
/// record there the hash of each file they wrote. The manifest in the repo is never read, because a pull can change an
/// installed file and that manifest together. Exactly one entry must list this folder, and it must be finished
/// (`Complete`). A file counts as left out only when its path and the hash of its bytes now are one of the records of
/// that entry. Anything else, such as no index, an unreadable one, an unfinished entry, two entries for one folder or
/// an entry with no records, leaves every file counted, so a failure here asks more often and never less. A file that
/// the user edited, or that a pull changed, has another hash than its record and is counted again, until a run of
/// `install` or `update` that writes it records it again.
///
/// What this returns is what the index vouches for. The scan then honours it only for a file that cannot carry a hook,
/// an MCP server, a permission mode or a tool grant (see `workflow_adapters::scan_repo_config`), so settings, MCP, hook
/// and Kiro agent files and markdown with such front matter are hashed whatever the index says. The run and the check
/// before each stage use this one set.
///
/// `entry` is the one that `own_index_entry` read, so a caller that also needs the hint reads the index once.
fn installed_files_of(entry: Option<&crate::cli::install::index::IndexEntry>) -> InstalledFiles {
    use crate::cli::install::index::IndexEntryStatus;

    let mut installed = InstalledFiles::new();
    let Some(entry) = entry else {
        return installed;
    };
    if entry.status != IndexEntryStatus::Complete {
        return installed;
    }
    for record in &entry.files {
        installed.insert((record.path.clone(), record.sha256.clone()));
    }
    installed
}

/// The one index entry that lists this folder, or `None` when there is no index, it cannot be read, no entry lists the
/// folder or two do.
fn own_index_entry(
    project_root: &Path,
    home: Option<&Path>,
) -> Option<crate::cli::install::index::IndexEntry> {
    use crate::cli::install::index::read_index_at_home;

    let home = home?;
    let canonical = std::fs::canonicalize(project_root).ok()?;
    let canonical = canonical.to_str()?;
    let Ok(Some(index)) = read_index_at_home(Some(home)) else {
        return None;
    };
    let mut listed = index
        .installs
        .iter()
        .filter(|entry| entry.target_dir == canonical);
    match (listed.next(), listed.next()) {
        (Some(entry), None) => Some(entry.clone()),
        _ => None,
    }
}

/// Whether `entry` is a finished install whose index entry holds no file records: an install made before records
/// existed. The user is asked about every workflow of such a folder until `install` or `update` records its files, and
/// nothing else says why. No entry, an unfinished one (a run of `konductor update` may not help there, so the hint
/// would mislead) or an entry that has records gives `false`.
fn records_missing_after_upgrade(entry: Option<&crate::cli::install::index::IndexEntry>) -> bool {
    use crate::cli::install::index::IndexEntryStatus;

    entry.is_some_and(|entry| entry.status == IndexEntryStatus::Complete && entry.files.is_empty())
}

/// The line that says why a trust question comes again after an upgrade. `name` is the workflow it is about.
fn upgrade_hint(name: &str) -> String {
    // `plain_long` and not `plain`: the line is longer than the 120 characters that `plain` shows.
    workflow_core::trust::plain_long(&format!(
        "Hint: this version of konductor trusts installed files only by the hash recorded when they were installed, \
         and this folder's install has none recorded yet. `konductor update` records them, and `konductor flow \
         trust {name}` confirms the files as they are now."
    ))
}

/// The workflow file as the user thinks of it.
fn display_path(name: &str, scope: Scope) -> String {
    match scope {
        Scope::Project => format!(".konductor/workflows/{name}.yml"),
        Scope::User => format!("~/.konductor/workflows/{name}.yml"),
        // `name` is the reference here, `library/<name>`.
        Scope::Shipped => format!("{name} (built into konductor)"),
    }
}

fn summary_text(subject: &Subject) -> Option<String> {
    let Subject {
        name,
        checked,
        found,
        assessment,
    } = *subject;
    let workflow = checked.workflow.as_ref()?;
    let mut text = render_summary(&SummaryInput {
        name,
        path: &display_path(name, found.scope),
        hash: assessment.hash.as_deref()?,
        workflow,
        inputs: &checked.trust_inputs,
        config: &assessment.config,
        catalog: &assessment.catalog,
        show_agents: assessment.show_agents,
    });
    // After an upgrade the user is asked about a folder whose install recorded no hashes. Say why, once, at the end.
    if assessment.records_missing {
        text.push('\n');
        text.push_str(&upgrade_hint(name));
        text.push('\n');
    }
    Some(text)
}

/// The record's key for this repository: its record root (`record_root`), which is the canonical git root, where a git
/// root equal to the home folder does not count, and the current directory when there is no git root. It is not the
/// outermost folder of the search chain, which without a git root goes up to the filesystem root. A run from a
/// subfolder and a run from the root share one record, and two projects without a git root have two.
fn repo_key(context: &Context) -> Result<String, String> {
    let root = record_root(context.cwd, context.home);
    root.to_str().map(str::to_string).ok_or_else(|| {
        "The repository root is not valid UTF-8, so it cannot key a trust record.".to_string()
    })
}

/// A trust refusal (exit 77). Under `--json` it is the error envelope with the code `trust_required`.
fn not_trusted(
    message: &str,
    hash: &str,
    context: &Context,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    refusal("trust_required", message, Some(hash), context, out, err)
}

/// Why a person cannot be asked, as a clause for a sentence: no terminal, or a terminal that cannot take the question.
fn cannot_ask_because(terminal: &dyn Terminal) -> &'static str {
    terminal
        .why_unavailable()
        .unwrap_or("there is no terminal to ask")
}

/// The trust refusal when there is no terminal to ask. Under `--json` its envelope has no `trust_hash`: the text tells the
/// caller not to take the hash from a script, and handing it out here would let a script feed it straight back to
/// `--trust`. The hash is in `flow check`, and in the refusal for a `--trust` that did not match.
fn refuse_without_terminal(
    message: &str,
    context: &Context,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    refusal("trust_required", message, None, context, out, err)
}

/// A trust refusal with the `code` that tells a script why.
fn refusal(
    code: &str,
    message: &str,
    hash: Option<&str>,
    context: &Context,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    if context.json {
        let mut extra = vec![("code", serde_json::Value::from(code))];
        // A refusal for an unreadable tool configuration, or for a run with no terminal, gives no hash.
        if let Some(hash) = hash {
            extra.push(("trust_hash", serde_json::Value::from(hash)));
        }
        let envelope = crate::cli::report::build_error_json("flow", message, extra);
        let _ = writeln!(out, "{envelope}");
    } else {
        let prefix = output::error_prefix(context.color, "konductor flow:");
        let _ = writeln!(err, "{prefix} {message}");
    }
    EXIT_NOT_TRUSTED
}

/// The refusal when the scan of the tool configuration could not read something. It holds for `--trust` and `--yes`
/// too: such an entry has no hash, and a change behind it would not show in one.
fn refuse_unreadable_config(
    name: &str,
    assessment: &Assessment,
    context: &Context,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    let mut listed = String::new();
    for entry in &assessment.unreadable {
        listed.push_str(&format!(
            " {} {};",
            workflow_core::trust::plain(&entry.path),
            workflow_core::trust::plain(&entry.reason)
        ));
    }
    let message = format!(
        "The workflow `{name}` was not run, and cannot be trusted: the tool configuration of this repository cannot be \
         read in full, so a change behind it would not show in the trust hash.{listed} Remove the link, reduce the \
         folder or make the file readable, then try again. `--trust` and `--yes` do not override this."
    );
    refusal("tool_config_unreadable", &message, None, context, out, err)
}

/// The refusal when an agent id of the workflow does not lead to one definition. It holds for `--trust` and `--yes`
/// too, because the harness may run a file that nothing here described.
fn refuse_ambiguous_agent(
    name: &str,
    assessment: &Assessment,
    context: &Context,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    let mut listed = String::new();
    for entry in &assessment.ambiguous_agents {
        listed.push_str(&format!(
            " Agent `{}`: {}.",
            workflow_core::trust::plain(&entry.agent),
            workflow_core::trust::plain_long(&entry.reason)
        ));
    }
    let message = format!(
        "The workflow `{name}` was not run, and cannot be trusted: an agent it names cannot be matched to one file.\
         {listed} Give the agent one file whose `name` is the agent id and whose file name is `<id>.md`, then try \
         again. `--trust` and `--yes` do not override this."
    );
    refusal("tool_config_unreadable", &message, None, context, out, err)
}

/// The workflow that the trust rules are about, as it was checked and hashed.
struct Subject<'a> {
    name: &'a str,
    checked: &'a Checked,
    found: &'a Found,
    assessment: &'a Assessment,
}

/// The trust gate of `flow run`: lets the run go on, or gives the exit code that ends it.
fn gate(
    context: &Context,
    subject: &Subject,
    offered: Option<&str>,
    ports: &mut TrustPorts,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<(), u8> {
    let Subject {
        name, assessment, ..
    } = *subject;
    let nothing = if assessment.for_verify {
        "nothing was verified"
    } else {
        "nothing ran"
    };
    // An entry the scan could not read has no hash. It refuses the run before anything else is asked, whatever `--trust`
    // says, and whether or not the workflow would need confirmation.
    let Some(hash) = assessment.hash.as_deref() else {
        return Err(refuse_unreadable_config(
            name, assessment, context, out, err,
        ));
    };
    if !assessment.ambiguous_agents.is_empty() {
        return Err(refuse_ambiguous_agent(name, assessment, context, out, err));
    }
    if !assessment.needed {
        return Ok(());
    }
    let key = match repo_key(context) {
        Ok(key) => key,
        Err(message) => return Err(record_error(&message, context, out, err)),
    };
    let recorded = ports.store.recorded(&key, name);
    match decide(hash, recorded.as_deref(), offered) {
        Verdict::Trusted | Verdict::OfferedHashMatches => Ok(()),
        Verdict::OfferedHashDiffers(given) => {
            let message = format!(
                "The trust hash you gave does not match the workflow `{name}`, so {nothing}. You gave {}. The \
                 workflow has {hash}.",
                workflow_core::trust::plain(&given)
            );
            Err(not_trusted(&message, hash, context, out, err))
        }
        Verdict::Unconfirmed if !ports.terminal.is_available() => {
            let mut why = String::new();
            let reasons =
                trust_reasons(false, subject.checked.workflow.as_ref(), &assessment.config);
            for sentence in reasons.iter().filter_map(|reason| reason.sentence()) {
                why.push(' ');
                why.push_str(sentence);
            }
            // After an upgrade the install recorded no hashes, so say why every workflow is asked about. Under `--json`
            // this is one more sentence of `message`; no field is added.
            let hint = if assessment.records_missing {
                format!(" {}", upgrade_hint(name))
            } else {
                String::new()
            };
            let reason = cannot_ask_because(&*ports.terminal);
            let message = format!(
                "The workflow `{name}` is not trusted, and {reason}, so {nothing}.{why} Review \
                 it and the files it lists with `konductor flow trust {name}` in a terminal. To run it once without \
                 a terminal, pass `--trust <hash>` (or set {TRUST_ENV}=<hash>) with the hash of the version you \
                 reviewed. Do not take the hash from a file in the repository, such as `.envrc`, or work it out in the \
                 script that runs the workflow, because then nobody has reviewed what it covers.{hint}"
            );
            Err(refuse_without_terminal(&message, context, out, err))
        }
        Verdict::Unconfirmed => {
            // Fail before the question, so a yes is never followed by a failure to keep it. A verify keeps nothing.
            if !assessment.for_verify {
                if let Err(error) = ports.store.can_record() {
                    return Err(record_error(&error.0, context, out, err));
                }
            }
            let Some(summary) = summary_text(subject) else {
                return Err(runtime_error(
                    "The workflow cannot be summarised.",
                    context,
                    out,
                    err,
                ));
            };
            let then = if assessment.for_verify {
                " and verify it"
            } else {
                " and run it"
            };
            if !confirmed_with(ports, name, &summary, hash, then) {
                let message = format!("The workflow `{name}` was not trusted, so {nothing}.");
                return Err(not_trusted(&message, hash, context, out, err));
            }
            // A verify shows no agents, so its yes does not stand for a trust the user gave to a run. It is asked
            // again by each verify, and a later `flow run` asks for its own.
            if assessment.for_verify {
                return Ok(());
            }
            ports
                .store
                .record(&key, name, hash)
                .map_err(|error| record_error(&error.0, context, out, err))
        }
    }
}

/// Shows the summary and asks the user to answer y or n. The question names the workflow, which the first line of the
/// summary also does, and the first characters of its hash.
fn confirmed(
    ports: &mut TrustPorts,
    name: &str,
    summary: &str,
    hash: &str,
    then_run: bool,
) -> bool {
    confirmed_with(
        ports,
        name,
        summary,
        hash,
        if then_run { " and run it" } else { "" },
    )
}

/// [`confirmed`] with the name of the workflow, and the words that follow it in the question: what else a yes does.
///
/// A key pressed before the question was on screen is already waiting in the input, and it must not answer what the
/// user has not seen. The terminal shows the question, drops the input that waits and the input that arrives in the
/// next moment, and only then reads a line (`Terminal::confirm`). That lowers the risk and does not remove it: input
/// that is still on its way after the drop is read as the answer. The question names the workflow and the start of
/// its hash, and a line before it says the same, so a `y` is tied to text that stays on screen when a long summary
/// scrolls away.
fn confirmed_with(
    ports: &mut TrustPorts,
    name: &str,
    summary: &str,
    hash: &str,
    then: &str,
) -> bool {
    let (shown, question) = trust_question(name, summary, hash, then);
    ports.terminal.confirm(&shown, &question)
}

/// What the terminal shows for a trust question: the summary closed by the line that names it, and the question. The
/// question of `flow view` has the same words, so a person who knows one knows the other.
fn trust_question(name: &str, summary: &str, hash: &str, then: &str) -> (String, String) {
    let name = workflow_core::trust::plain(name);
    let prefix: String = hash.chars().take(HASH_PREFIX_LENGTH).collect();
    let lines = summary.lines().count();
    // The line stands apart from the summary by one blank line, whatever the summary ended with.
    let shown = format!(
        "{}\n\nSummary of '{name}' above: {lines} {}, trust hash {prefix}.\n",
        summary.trim_end_matches('\n'),
        if lines == 1 { "line" } else { "lines" }
    );
    let question = format!("Trust '{name}' ({prefix}){then}? [y/N] ");
    (shown, question)
}

/// `flow trust <name> [--yes]`.
fn trust_workflow(
    context: &Context,
    name: &str,
    yes: bool,
    ports: &mut TrustPorts,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    let (name, found, _) = match find(context, name, out, err) {
        Ok(found) => found,
        Err(code) => return code,
    };
    let checked = check_text(&name, &found.text, &found.source, None);
    note_built_in_errors(context, &found, &checked, err);
    // The record is keyed by `library/<name>` for a shipped workflow, so a project file of the same stem keeps its own.
    let reference = found.reference(&name);
    if !checked.is_valid() {
        print_show(&checked, found.scope, &[], context.json, out, err);
        return EXIT_WORKFLOW_ERRORS;
    }
    let mut assessment = assess(context, &checked, &found, &trust_catalog(context));
    add_cross_mismatches(
        context,
        &checked,
        &mut assessment.ambiguous_agents,
        Summary::of_trust(context),
    );
    let subject = Subject {
        name: &reference,
        checked: &checked,
        found: &found,
        assessment: &assessment,
    };
    let Some(hash) = assessment.hash.as_deref() else {
        return refuse_unreadable_config(&reference, &assessment, context, out, err);
    };
    if !assessment.ambiguous_agents.is_empty() {
        return refuse_ambiguous_agent(&reference, &assessment, context, out, err);
    }
    if !assessment.needed {
        let message = format!(
            "No trust is needed for the {} workflow `{reference}`: this repository has no tool configuration files. \
             Nothing was recorded.",
            if found.scope == Scope::Shipped {
                "built-in"
            } else {
                scope_name(found.scope)
            }
        );
        return print_trust_result(context, &reference, hash, false, &message, out);
    }
    let key = match repo_key(context) {
        Ok(key) => key,
        Err(message) => return record_error(&message, context, out, err),
    };
    if let Err(error) = ports.store.can_record() {
        return record_error(&error.0, context, out, err);
    }
    if !yes && ports.store.recorded(&key, &reference).as_deref() == Some(hash) {
        let message = format!("`{reference}` is already trusted ({hash}).");
        return print_trust_result(context, &reference, hash, true, &message, out);
    }
    if !yes {
        if !ports.terminal.is_available() {
            let reason = cannot_ask_because(&*ports.terminal);
            let mut reason_chars = reason.chars();
            let reason = reason_chars
                .next()
                .map(|first| first.to_uppercase().chain(reason_chars).collect::<String>())
                .unwrap_or_default();
            let message = format!(
                "{reason}, so `{reference}` was not trusted. Run `konductor flow trust {reference}` in a terminal, or \
                 pass `--yes` to confirm without being asked."
            );
            return refuse_without_terminal(&message, context, out, err);
        }
        let Some(summary) = summary_text(&subject) else {
            return runtime_error("The workflow cannot be summarised.", context, out, err);
        };
        if !confirmed(ports, &reference, &summary, hash, false) {
            let message = format!("The workflow `{reference}` was not trusted.");
            return not_trusted(&message, hash, context, out, err);
        }
    }
    if let Err(error) = ports.store.record(&key, &reference, hash) {
        return record_error(&error.0, context, out, err);
    }
    let message = format!("Trusted `{reference}` ({hash}).");
    print_trust_result(context, &reference, hash, true, &message, out)
}

/// `flow trust --revoke <name>`.
fn revoke_trust(
    context: &Context,
    name: &str,
    store: &mut dyn TrustStore,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    let name = match parse_reference(name) {
        // The record of a shipped workflow is keyed by its `library/<name>`, as the one that `flow trust` makes.
        Ok(Reference::Local(name)) => name,
        Ok(Reference::Shipped(stem)) => format!("library/{stem}"),
        Err(ReferenceError::InvalidName) => {
            let message = format!("A workflow name {}.", workflow_core::rules::NAME_RULE);
            return usage_error(&message, context, out, err);
        }
    };
    let key = match repo_key(context) {
        Ok(key) => key,
        Err(message) => return record_error(&message, context, out, err),
    };
    let removed = match store.revoke(&key, &name) {
        Ok(removed) => removed,
        Err(error) => return record_error(&error.0, context, out, err),
    };
    let message = if removed {
        format!("Removed the trust record of `{name}`.")
    } else {
        format!("`{name}` has no trust record. Nothing was removed.")
    };
    if context.json {
        let mut object = Json::object();
        object.insert("name", Json::str(&name));
        object.insert("revoked", Json::Bool(removed));
        let _ = writeln!(out, "{}", object.compact());
    } else {
        let _ = writeln!(out, "{message}");
    }
    0
}

fn print_trust_result(
    context: &Context,
    name: &str,
    hash: &str,
    trusted: bool,
    message: &str,
    out: &mut dyn Write,
) -> u8 {
    if context.json {
        let mut object = Json::object();
        object.insert("name", Json::str(name));
        object.insert("trust_hash", Json::str(hash));
        object.insert("trusted", Json::Bool(trusted));
        let _ = writeln!(out, "{}", object.compact());
    } else {
        let _ = writeln!(out, "{message}");
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use workflow_core::ports::{Session, SessionEnd, SessionOutcome};

    #[test]
    fn the_line_that_names_what_blocked_a_stage_is_safe_to_print() {
        assert_eq!(
            blocked_detail_line("plan", "DESIGN.md: not there"),
            "stage plan: DESIGN.md: not there"
        );
        assert_eq!(
            blocked_detail_line("plan", "docs/a.md: a link at docs"),
            "stage plan: docs/a.md: a link at docs"
        );
        // A name with an escape sequence in it cannot rewrite the terminal.
        let line = blocked_detail_line("plan", "\u{1b}[2Jx.md: not there");
        assert!(!line.contains('\u{1b}'), "{line:?}");
        assert!(line.starts_with("stage plan: ?[2Jx.md"), "{line:?}");
    }

    #[test]
    fn the_gate_asks_for_a_user_workflow_with_a_run_check_and_not_for_one_without() {
        let scratch = Scratch::new("assess-run-check");
        let source = workflow_adapters::FileSource::under(&scratch.0);
        let mut checked = workflow_core::check_text("plan", VALID, &source, None);
        let context = Context {
            cwd: &scratch.0,
            project_root: &scratch.0,
            home: Some(&scratch.1),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let found = Found {
            scope: Scope::User,
            text: VALID.to_string(),
            source: source.clone(),
        };
        let catalog = agent_catalog(&context);
        assert!(!assess(&context, &checked, &found, &catalog).needed);
        checked
            .workflow
            .as_mut()
            .expect("a valid workflow")
            .intent
            .accept
            .push(workflow_core::model::Check {
                id: "tests-pass".to_string(),
                kind: workflow_core::model::CheckKind::Run(vec!["make".to_string()]),
            });
        assert!(assess(&context, &checked, &found, &catalog).needed);
    }

    #[test]
    fn the_question_of_a_verify_is_about_a_verify_and_its_summary_lists_no_agent() {
        let scratch = Scratch::new("verify-question");
        scratch.write("plan.yml", VALID);
        // A run that the user confirmed, so a record and a run exist.
        let mut yes = Scripted::new(true, &[true]);
        assert_eq!(run_trusted(&scratch, &mut yes, None).0, 0);
        let run_id = fs::read_dir(scratch.0.join(".konductor/runs"))
            .unwrap()
            .map(|e| e.unwrap())
            .find(|e| e.file_type().unwrap().is_dir())
            .unwrap()
            .file_name()
            .to_string_lossy()
            .into_owned();
        // The file changes, so the record no longer covers it and the question is put again, now for a verify.
        scratch.write("plan.yml", &format!("{VALID}# edited\n"));
        let context = Context {
            cwd: &scratch.0,
            project_root: &scratch.0,
            home: Some(&scratch.1),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let mut store = FileTrustStore::new(Some(&scratch.1));
        let mut no = Scripted::new(true, &[false]);
        let mut ports = TrustPorts {
            store: &mut store,
            terminal: &mut no,
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = verify::verify(&context, &run_id, None, &mut ports, &mut out, &mut err);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert_eq!(no.shown.len(), 1);
        assert!(
            !no.shown[0].contains("Agents the stages run as"),
            "{}",
            no.shown[0]
        );
        assert!(
            no.questions[0].starts_with("Trust '")
                && no.questions[0].ends_with(" and verify it? [y/N] "),
            "{}",
            no.questions[0]
        );
        let err = String::from_utf8(err).unwrap();
        assert!(err.contains("so nothing was verified"), "{err}");
    }

    /// A run that the user confirmed, and then a change to the file, so that a verify has to ask.
    fn confirmed_run_then_edited(label: &str) -> (Scratch, String) {
        let scratch = Scratch::new(label);
        scratch.write("plan.yml", VALID);
        let mut yes = Scripted::new(true, &[true]);
        assert_eq!(run_trusted(&scratch, &mut yes, None).0, 0);
        let run_id = fs::read_dir(scratch.0.join(".konductor/runs"))
            .unwrap()
            .map(|e| e.unwrap())
            .find(|e| e.file_type().unwrap().is_dir())
            .unwrap()
            .file_name()
            .to_string_lossy()
            .into_owned();
        scratch.write("plan.yml", &format!("{VALID}# edited\n"));
        (scratch, run_id)
    }

    #[test]
    fn a_confirmed_verify_is_asked_again_by_the_next_verify_and_leaves_no_trust_record() {
        let (scratch, run_id) = confirmed_run_then_edited("verify-no-record");
        let context = Context {
            cwd: &scratch.0,
            project_root: &scratch.0,
            home: Some(&scratch.1),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let trust_file = scratch.1.join(".konductor/trust.json");
        let before = fs::read_to_string(&trust_file).unwrap();
        let mut store = FileTrustStore::new(Some(&scratch.1));
        let mut yes = Scripted::new(true, &[true, true]);
        for _ in 0..2 {
            let mut ports = TrustPorts {
                store: &mut store,
                terminal: &mut yes,
            };
            let (mut out, mut err) = (Vec::new(), Vec::new());
            verify::verify(&context, &run_id, None, &mut ports, &mut out, &mut err);
        }
        assert_eq!(yes.questions.len(), 2, "each verify asks for itself");
        assert_eq!(fs::read_to_string(&trust_file).unwrap(), before);
    }

    #[test]
    fn a_verify_that_the_lock_refuses_does_not_ask_the_question_first() {
        let (scratch, run_id) = confirmed_run_then_edited("verify-lock-first");
        let context = Context {
            cwd: &scratch.0,
            project_root: &scratch.0,
            home: Some(&scratch.1),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let mut holder = FileRunLock::new(&scratch.0);
        workflow_core::runner::acquire(
            &mut holder,
            &workflow_core::ports::LockRecord::verify(current_owner()),
        )
        .expect("the lock is free");
        let mut store = FileTrustStore::new(Some(&scratch.1));
        let mut yes = Scripted::new(true, &[true]);
        let mut ports = TrustPorts {
            store: &mut store,
            terminal: &mut yes,
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = verify::verify(&context, &run_id, None, &mut ports, &mut out, &mut err);
        holder.release();
        assert_eq!(
            code,
            EXIT_ALREADY_RUNNING,
            "{}",
            String::from_utf8_lossy(&err)
        );
        assert!(yes.questions.is_empty(), "{:?}", yes.questions);
    }

    #[test]
    fn a_failed_check_shows_its_output_lines_under_the_first_and_each_is_safe_to_print() {
        let line = blocked_detail_line(
            "build",
            "check tests-pass: exit 2\n  compiling\n  \u{1b}[2Jrewritten",
        );
        assert_eq!(
            line.lines().collect::<Vec<_>>(),
            [
                "stage build: check tests-pass: exit 2",
                "  compiling",
                "  ?[2Jrewritten",
            ]
        );
    }

    const VALID: &str = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: plan\n    agent: k-architect\n";

    /// A project folder and a home folder.
    struct Scratch(PathBuf, PathBuf);

    impl Scratch {
        fn new(label: &str) -> Scratch {
            let dir = std::env::temp_dir().join(format!(
                "konductor-flow-{label}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(dir.join(".konductor/workflows")).unwrap();
            // The folder is a git root, so the search for tool configuration stops here and never reaches the folders
            // above it, which are the machine's and not the test's.
            fs::create_dir_all(dir.join(".git")).unwrap();
            let home = dir.join("home");
            fs::create_dir_all(home.join(".konductor/workflows")).unwrap();
            Scratch(dir, home)
        }

        fn write(&self, name: &str, text: &str) {
            fs::write(self.0.join(".konductor/workflows").join(name), text).unwrap();
        }

        fn write_user(&self, name: &str, text: &str) {
            fs::write(self.1.join(".konductor/workflows").join(name), text).unwrap();
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn first_line(text: &str) -> &str {
        text.lines().next().unwrap_or("")
    }

    fn run_in(scratch: &Scratch, command: Command, name: &str, json: bool) -> (u8, String, String) {
        run_with(scratch, Some(&scratch.1), command, name, json)
    }

    fn run_with(
        scratch: &Scratch,
        home: Option<&Path>,
        command: Command,
        name: &str,
        json: bool,
    ) -> (u8, String, String) {
        run_with_table(scratch, home, command, name, json, Library::builtin())
    }

    fn run_with_table(
        scratch: &Scratch,
        home: Option<&Path>,
        command: Command,
        name: &str,
        json: bool,
        library: &Library,
    ) -> (u8, String, String) {
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let context = Context {
            cwd: &scratch.0,
            project_root: &scratch.0,
            home,
            json,
            color: ColorMode::disabled(),
            library,
        };
        let code = run(command, &context, name, &mut out, &mut err);
        (
            code,
            String::from_utf8(out).unwrap(),
            String::from_utf8(err).unwrap(),
        )
    }

    #[test]
    fn check_of_a_valid_workflow_exits_0_and_says_so() {
        let scratch = Scratch::new("ok");
        scratch.write("plan.yml", VALID);
        let (code, out, err) = run_in(&scratch, Command::Check, "plan", false);
        assert_eq!(
            (code, first_line(&out), err.as_str()),
            (0, "ok: plan (project, 1 stage)", "")
        );
        assert!(
            out.lines().nth(1).unwrap().starts_with("trust hash: "),
            "{out}"
        );
    }

    #[test]
    fn check_of_a_broken_workflow_exits_65_and_lists_each_problem_with_its_place() {
        let scratch = Scratch::new("broken");
        scratch.write("plan.yml", &VALID.replace("0.1.0", "'1.1'"));
        let (code, out, err) = run_in(&scratch, Command::Check, "plan", false);
        assert_eq!(code, EXIT_WORKFLOW_ERRORS);
        assert!(
            out.starts_with("plan.yml:2:10: error INVALID_VALUE: "),
            "{out}"
        );
        assert!(out.contains("    suggestion: 0.1.0\n"), "{out}");
        assert!(out.ends_with("plan (project): 1 error\n"), "{out}");
        assert_eq!(err, "");
    }

    #[test]
    fn check_json_prints_the_report_and_exits_65_on_errors() {
        let scratch = Scratch::new("json");
        scratch.write("plan.yml", &VALID.replace("0.1.0", "'1.1'"));
        let (code, out, _) = run_in(&scratch, Command::Check, "plan", true);
        assert_eq!(code, EXIT_WORKFLOW_ERRORS);
        assert!(out.contains("\"code\":\"INVALID_VALUE\""), "{out}");
        assert!(out.contains("\"valid\":false"), "{out}");
        assert_eq!(out.lines().count(), 1);
    }

    #[test]
    fn show_prints_the_resolved_workflow_as_json() {
        let scratch = Scratch::new("show");
        scratch.write("plan.yml", VALID);
        let (code, out, err) = run_in(&scratch, Command::Show, "plan", false);
        assert_eq!(code, 0);
        assert!(
            out.starts_with("{\n  \"format\": \"konductor/1\",\n"),
            "{out}"
        );
        assert!(out.ends_with("}\n"), "{out}");
        assert_eq!(err, "");
        assert_eq!(run_in(&scratch, Command::Show, "plan", true).1, out);
    }

    #[test]
    fn show_of_a_broken_workflow_exits_65_and_keeps_stdout_clean() {
        let scratch = Scratch::new("show-broken");
        scratch.write("plan.yml", "a: [");
        let (code, out, err) = run_in(&scratch, Command::Show, "plan", false);
        assert_eq!((code, out.as_str()), (EXIT_WORKFLOW_ERRORS, ""));
        assert!(err.contains("YAML_SYNTAX"), "{err}");
        let (code, out, err) = run_in(&scratch, Command::Show, "plan", true);
        assert_eq!((code, err.as_str()), (EXIT_WORKFLOW_ERRORS, ""));
        assert!(out.contains("\"code\":\"YAML_SYNTAX\""), "{out}");
    }

    #[test]
    fn a_bad_name_and_a_shipped_name_are_usage_errors() {
        let scratch = Scratch::new("usage");
        for name in ["Bad", "../x", "a/b", "", "x.yml"] {
            let (code, out, err) = run_in(&scratch, Command::Check, name, false);
            assert_eq!((code, out.as_str()), (EXIT_USAGE_ERROR, ""), "{name:?}");
            assert!(
                err.starts_with("konductor flow: A workflow name must use"),
                "{err}"
            );
        }
        let (code, _, err) = run_in(&scratch, Command::Show, "library/x", false);
        assert_eq!(code, EXIT_USAGE_ERROR);
        assert!(
            err.contains("No built-in workflow named `library/x`."),
            "{err}"
        );
    }

    #[test]
    fn a_name_that_matches_no_file_is_a_usage_error() {
        let scratch = Scratch::new("none");
        let (code, _, err) = run_in(&scratch, Command::Check, "ghost", false);
        assert_eq!(code, EXIT_USAGE_ERROR);
        assert!(err.contains("No workflow named `ghost`"), "{err}");
    }

    #[test]
    fn usage_errors_use_the_json_envelope_under_json() {
        let scratch = Scratch::new("usage-json");
        let (code, out, err) = run_in(&scratch, Command::Check, "library/x", true);
        assert_eq!((code, err.as_str()), (EXIT_USAGE_ERROR, ""));
        assert!(out.starts_with("{\"command\":\"flow\",\"error\":"), "{out}");
    }

    /// A table with `plan`, which checks clean, and `waiting`, which has no text, so the tests that run or trust a
    /// shipped workflow do not depend on the rows of the real table.
    fn table() -> Library {
        use workflow_adapters::Row;
        let row = |stem: &str, text: Option<&str>| Row {
            stem: stem.to_string(),
            title: "A title".to_string(),
            summary: "A summary.".to_string(),
            waits: text.is_none().then(|| "It waits.".to_string()),
            text: text.map(str::to_string),
        };
        Library::from_rows(vec![row("plan", Some(VALID)), row("waiting", None)]).unwrap()
    }

    #[test]
    fn a_shipped_name_is_read_from_the_binary_not_from_a_folder() {
        let scratch = Scratch::new("shipped-read");
        let table = table();
        for name in ["library/plan", "plan"] {
            let (code, out, err) = run_with_table(
                &scratch,
                Some(&scratch.1),
                Command::Check,
                name,
                false,
                &table,
            );
            assert_eq!(
                (code, first_line(&out), err.as_str()),
                (0, "ok: plan (shipped, 1 stage)", ""),
                "{name}"
            );
        }
        // A project file and a user file of the same stem are not where `library/plan` looks.
        scratch.write("plan.yml", VALID);
        scratch.write_user("plan.yml", VALID);
        let (code, out, err) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Check,
            "library/plan",
            false,
            &table,
        );
        assert_eq!(
            (code, first_line(&out), err.as_str()),
            (0, "ok: plan (shipped, 1 stage)", "")
        );
        let (_, out, _) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Check,
            "plan",
            false,
            &table,
        );
        assert_eq!(first_line(&out), "ok: plan (project, 1 stage)");
        std::fs::remove_file(scratch.0.join(".konductor/workflows/plan.yml")).unwrap();
        std::fs::remove_file(scratch.1.join(".konductor/workflows/plan.yml")).unwrap();
        let (code, out, _) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Check,
            "library/plan",
            true,
            &table,
        );
        assert_eq!(code, 0, "{out}");
        assert!(out.contains("\"scope\":\"shipped\""), "{out}");
        assert!(out.contains("\"skipped\":[]"), "{out}");
        let (code, out, _) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Show,
            "library/plan",
            false,
            &table,
        );
        assert_eq!(code, 0, "{out}");
        assert!(out.starts_with("{\n") && out.contains("\"plan\""), "{out}");
        assert!(!scratch.0.join(".konductor/runs").exists());
    }

    #[test]
    fn the_review_workflow_is_found_in_the_binary_by_both_names() {
        let scratch = Scratch::new("shipped-review");
        for name in [
            "library/k-adversarial-pull-request-review",
            "k-adversarial-pull-request-review",
        ] {
            let (code, out, err) = run_in(&scratch, Command::Check, name, false);
            assert_ne!(code, EXIT_USAGE_ERROR, "{name}: {err}");
            // Until the build reads every key of the file, it reports the keys it cannot read and nothing else.
            if code != 0 {
                assert_eq!(code, EXIT_WORKFLOW_ERRORS, "{name}");
                for line in out.lines().filter(|line| line.contains(": error ")) {
                    assert!(line.contains("NOT_SUPPORTED_BY_THIS_BUILD"), "{line}");
                }
                // One line on stderr says the errors are about the copy in the binary.
                assert_eq!(
                    err,
                    "note: library/k-adversarial-pull-request-review is built into konductor, and this build cannot \
                     read all of its keys yet.\n",
                    "{name}"
                );
            }
        }
    }

    #[test]
    fn a_bare_name_falls_through_project_then_user_then_shipped() {
        let scratch = Scratch::new("shipped-order");
        let table = table();
        let place = |scratch: &Scratch| {
            let (code, out, err) = run_with_table(
                scratch,
                Some(&scratch.1),
                Command::Check,
                "plan",
                false,
                &table,
            );
            assert_eq!((code, err.as_str()), (0, ""), "{out}");
            first_line(&out).to_string()
        };
        assert_eq!(place(&scratch), "ok: plan (shipped, 1 stage)");
        scratch.write_user("plan.yml", VALID);
        assert_eq!(place(&scratch), "ok: plan (user, 1 stage)");
        scratch.write("plan.yml", VALID);
        assert_eq!(place(&scratch), "ok: plan (project, 1 stage)");
    }

    #[cfg(unix)]
    #[test]
    fn a_skipped_project_link_with_no_shipped_namesake_falls_through_to_the_user_file() {
        let scratch = Scratch::new("shipped-link-note");
        let table = table();
        scratch.write_user("other.yml", &VALID.replace("plan", "other"));
        fs::write(scratch.0.join("target.yml"), "x").unwrap();
        std::os::unix::fs::symlink(
            scratch.0.join("target.yml"),
            scratch.0.join(".konductor/workflows/other.yml"),
        )
        .unwrap();
        let (code, out, err) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Check,
            "other",
            false,
            &table,
        );
        assert_eq!(code, 0, "{out} {err}");
        assert_eq!(first_line(&out), "ok: other (user, 1 stage)");
        assert_eq!(
            err,
            "note: Skipped the project file other.yml because it is a link.\n"
        );
    }

    #[test]
    fn an_unknown_shipped_name_is_a_usage_error() {
        let scratch = Scratch::new("shipped-unknown");
        let table = table();
        let (code, out, err) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Check,
            "library/ghost",
            false,
            &table,
        );
        assert_eq!((code, out.as_str()), (EXIT_USAGE_ERROR, ""));
        assert_eq!(
            err,
            "konductor flow: No built-in workflow named `library/ghost`.\n"
        );
    }

    #[test]
    fn a_planned_shipped_name_is_planned_not_unknown() {
        let scratch = Scratch::new("shipped-planned");
        let table = table();
        let (code, _, err) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Check,
            "library/waiting",
            false,
            &table,
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        assert_eq!(
            err,
            "konductor flow: `library/waiting` is planned and not in this build yet.\n"
        );
        // A bare name that only a planned row has is not a workflow of this build.
        let (code, _, err) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Check,
            "waiting",
            false,
            &table,
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        assert!(err.contains("No workflow named `waiting`"), "{err}");
    }

    #[test]
    fn a_skipped_file_with_a_shipped_name_is_a_usage_error_in_every_command() {
        let table = table();
        let not_utf8: &[u8] = &[0xff, 0xfe];
        let too_large = vec![b'#'; 262_145];
        // Which file is passed over, and the start of the sentence for the nearest of them.
        type Case<'a> = (&'a str, Option<&'a [u8]>, Option<&'a [u8]>, &'a str);
        let cases: [Case; 3] = [
            (
                "project",
                Some(not_utf8),
                None,
                "The project file `plan.yml` is not UTF-8",
            ),
            (
                "user",
                None,
                Some(&too_large),
                "The user file `plan.yml` is over 256 KiB",
            ),
            (
                "both",
                Some(not_utf8),
                Some(not_utf8),
                "The project file `plan.yml` is not UTF-8",
            ),
        ];
        for (label, project, user, expected) in cases {
            let scratch = Scratch::new(label);
            if let Some(bytes) = project {
                fs::write(scratch.0.join(".konductor/workflows/plan.yml"), bytes).unwrap();
            }
            if let Some(bytes) = user {
                fs::write(scratch.1.join(".konductor/workflows/plan.yml"), bytes).unwrap();
            }
            let sentence = format!(
                "{expected}, so it was skipped, and a built-in workflow has the same name. Fix or remove the file, or \
                 name the built-in one as `library/plan`."
            );
            let mut quiet = Scripted::new(false, &[]);
            let check = |command| {
                run_with_table(&scratch, Some(&scratch.1), command, "plan", false, &table)
            };
            let results = [
                ("check", check(Command::Check)),
                ("show", check(Command::Show)),
                (
                    "trust",
                    trust_cmd_in(
                        &scratch,
                        &mut quiet,
                        Some("plan"),
                        true,
                        None,
                        false,
                        &table,
                    ),
                ),
                (
                    "run",
                    run_trusted_named(
                        &scratch, &scratch.0, &mut quiet, None, false, "plan", &table,
                    ),
                ),
            ];
            for (command, (code, out, err)) in results {
                assert_eq!(code, EXIT_USAGE_ERROR, "{label} {command}: {out} {err}");
                assert_eq!(out, "", "{label} {command}");
                assert_eq!(
                    err,
                    format!("konductor flow: {sentence}\n"),
                    "{label} {command}"
                );
            }
            assert!(!ran(&scratch), "{label}");
            // The shipped workflow is still there by its own name.
            let (code, out, _) = run_with_table(
                &scratch,
                Some(&scratch.1),
                Command::Check,
                "library/plan",
                false,
                &table,
            );
            assert_eq!(
                (code, first_line(&out)),
                (0, "ok: plan (shipped, 1 stage)"),
                "{label}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_project_file_with_a_shipped_name_is_a_usage_error() {
        let scratch = Scratch::new("shipped-link");
        let table = table();
        fs::write(scratch.0.join("target.yml"), VALID).unwrap();
        std::os::unix::fs::symlink(
            scratch.0.join("target.yml"),
            scratch.0.join(".konductor/workflows/plan.yml"),
        )
        .unwrap();
        let (code, _, err) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Check,
            "plan",
            false,
            &table,
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        assert!(
            err.contains("The project file `plan.yml` is a link, so it was skipped"),
            "{err}"
        );
    }

    #[test]
    fn a_skipped_file_followed_by_a_usable_one_falls_through_even_with_a_shipped_namesake() {
        let scratch = Scratch::new("shipped-skip-then-user");
        let table = table();
        fs::write(
            scratch.0.join(".konductor/workflows/plan.yml"),
            [0xff_u8, 0xfe],
        )
        .unwrap();
        scratch.write_user("plan.yml", VALID);
        let (code, out, err) = run_with_table(
            &scratch,
            Some(&scratch.1),
            Command::Check,
            "plan",
            false,
            &table,
        );
        assert_eq!(code, 0, "{out} {err}");
        assert_eq!(first_line(&out), "ok: plan (user, 1 stage)");
        assert_eq!(
            err,
            "note: Skipped the project file plan.yml because it is not UTF-8.\n"
        );
    }

    /// A repository with a tool configuration file, which makes every workflow in it need trust.
    fn with_tool_configuration(scratch: &Scratch) {
        fs::create_dir_all(scratch.0.join(".claude")).unwrap();
        fs::write(scratch.0.join(".claude/settings.json"), "{}").unwrap();
    }

    #[test]
    fn trust_of_a_shipped_workflow_follows_the_spec() {
        let table = table();
        // A repository with no tool configuration files: nothing to confirm, and no record.
        let clean = Scratch::new("shipped-trust-clean");
        let mut quiet = Scripted::new(false, &[]);
        let (code, out, _) = trust_cmd_in(
            &clean,
            &mut quiet,
            Some("library/plan"),
            false,
            None,
            false,
            &table,
        );
        assert_eq!(code, 0);
        assert!(
            out.contains("No trust is needed for the built-in workflow `library/plan`"),
            "{out}"
        );
        assert!(!clean.1.join(".konductor/trust.json").exists());
        let (code, out, err) = run_trusted_named(
            &clean,
            &clean.0,
            &mut quiet,
            None,
            false,
            "library/plan",
            &table,
        );
        assert_eq!(code, 0, "{out} {err}");
        assert!(ran(&clean));

        // With one, it asks, and the record is keyed `library/plan`.
        let configured = Scratch::new("shipped-trust-config");
        with_tool_configuration(&configured);
        let mut terminal = Scripted::new(true, &[true]);
        let (code, out, err) = run_trusted_named(
            &configured,
            &configured.0,
            &mut terminal,
            None,
            false,
            "library/plan",
            &table,
        );
        assert_eq!(code, 0, "{out} {err}");
        assert!(
            terminal.shown[0].contains("library/plan (built into konductor)"),
            "{}",
            terminal.shown[0]
        );
        let record = fs::read_to_string(configured.1.join(".konductor/trust.json")).unwrap();
        assert!(record.contains("library/plan"), "{record}");
        let (code, _, _) = run_trusted_named(
            &configured,
            &configured.0,
            &mut quiet,
            None,
            false,
            "library/plan",
            &table,
        );
        assert_eq!(code, 0, "trusted now");
    }

    #[test]
    fn a_project_record_does_not_trust_the_shipped_workflow_of_the_same_stem() {
        let table = table();
        let scratch = Scratch::new("shipped-trust-key");
        with_tool_configuration(&scratch);
        scratch.write("plan.yml", VALID);
        let mut quiet = Scripted::new(false, &[]);
        let (code, _, _) = trust_cmd_in(
            &scratch,
            &mut quiet,
            Some("plan"),
            true,
            None,
            false,
            &table,
        );
        assert_eq!(code, 0);
        let project = run_trusted_named(
            &scratch, &scratch.0, &mut quiet, None, false, "plan", &table,
        );
        assert_eq!(project.0, 0, "{} {}", project.1, project.2);
        let shipped = run_trusted_named(
            &scratch,
            &scratch.0,
            &mut quiet,
            None,
            false,
            "library/plan",
            &table,
        );
        assert_eq!(shipped.0, EXIT_NOT_TRUSTED, "{} {}", shipped.1, shipped.2);
    }

    #[test]
    fn revoking_a_shipped_record_removes_only_it() {
        let table = table();
        let scratch = Scratch::new("shipped-revoke");
        with_tool_configuration(&scratch);
        scratch.write("plan.yml", VALID);
        let mut quiet = Scripted::new(false, &[]);
        for name in ["plan", "library/plan"] {
            let (code, _, _) =
                trust_cmd_in(&scratch, &mut quiet, Some(name), true, None, false, &table);
            assert_eq!(code, 0, "{name}");
        }
        let (code, out, _) = trust_cmd_in(
            &scratch,
            &mut quiet,
            None,
            false,
            Some("library/plan"),
            false,
            &table,
        );
        assert_eq!(
            (code, out.as_str()),
            (0, "Removed the trust record of `library/plan`.\n")
        );
        let shipped = run_trusted_named(
            &scratch,
            &scratch.0,
            &mut quiet,
            None,
            false,
            "library/plan",
            &table,
        );
        assert_eq!(shipped.0, EXIT_NOT_TRUSTED);
        let project = run_trusted_named(
            &scratch, &scratch.0, &mut quiet, None, false, "plan", &table,
        );
        assert_eq!(project.0, 0, "{} {}", project.1, project.2);
        let (code, out, _) = trust_cmd_in(
            &scratch,
            &mut quiet,
            None,
            false,
            Some("library/plan"),
            false,
            &table,
        );
        assert_eq!(
            (code, out.as_str()),
            (
                0,
                "`library/plan` has no trust record. Nothing was removed.\n"
            )
        );
    }

    #[test]
    fn a_shipped_run_records_the_stem() {
        let table = table();
        let scratch = Scratch::new("shipped-run");
        let mut quiet = Scripted::new(false, &[]);
        let (code, out, err) = run_trusted_named(
            &scratch,
            &scratch.0,
            &mut quiet,
            None,
            true,
            "library/plan",
            &table,
        );
        assert_eq!(code, 0, "{out} {err}");
        // The run state names the workflow by its stem, which is a valid workflow name, and the run lives in the
        // project root like any other.
        assert!(out.contains("\"workflow\":\"plan\""), "{out}");
        assert!(scratch.0.join(".konductor/runs/lock").is_file());
        assert!(!scratch.1.join(".konductor/runs").exists());
    }

    #[test]
    fn the_ok_line_says_which_folder_the_workflow_came_from() {
        let scratch = Scratch::new("scope");
        scratch.write_user("plan.yml", VALID);
        let (code, out, err) = run_in(&scratch, Command::Check, "plan", false);
        assert_eq!(
            (code, first_line(&out), err.as_str()),
            (0, "ok: plan (user, 1 stage)", "")
        );
    }

    #[test]
    fn a_project_file_that_was_passed_over_is_named_in_a_note() {
        let scratch = Scratch::new("skipped");
        scratch.write("big.yml", &"#".repeat(262_145));
        scratch.write_user("big.yml", VALID.replace("plan", "big").as_str());
        let (code, out, err) = run_with(&scratch, Some(&scratch.1), Command::Check, "big", false);
        assert_eq!(code, 0, "{out} {err}");
        assert_eq!(first_line(&out), "ok: big (user, 1 stage)");
        assert_eq!(
            err,
            "note: Skipped the project file big.yml because it is over 256 KiB.\n"
        );
        // The note is for people. Under --json the streams hold only the report.
        let (_, out, err) = run_with(&scratch, Some(&scratch.1), Command::Check, "big", true);
        assert_eq!(err, "");
        assert!(out.contains("\"valid\":true"), "{out}");
    }

    #[test]
    fn show_keeps_stdout_to_the_json_when_a_file_was_passed_over() {
        let scratch = Scratch::new("skipped-show");
        fs::write(
            scratch.0.join(".konductor/workflows/plan.yml"),
            [0xff_u8, 0xfe],
        )
        .unwrap();
        scratch.write_user("plan.yml", VALID);
        let (code, out, err) = run_in(&scratch, Command::Show, "plan", false);
        assert_eq!(code, 0, "{err}");
        assert!(out.starts_with("{\n"), "{out}");
        assert!(
            err.starts_with("note: Skipped the project file plan.yml"),
            "{err}"
        );
    }

    #[test]
    fn a_missing_name_names_the_files_that_were_passed_over() {
        let scratch = Scratch::new("skipped-missing");
        scratch.write("big.yml", &"#".repeat(262_145));
        let (code, _, err) = run_with(&scratch, None, Command::Check, "big", false);
        assert_eq!(code, EXIT_USAGE_ERROR);
        assert!(
            err.contains(
                "in the current directory. HOME is not set, so the home folder was not searched."
            ),
            "{err}"
        );
        assert!(
            err.contains("Skipped the project file big.yml because it is over 256 KiB."),
            "{err}"
        );
    }

    #[test]
    fn with_a_home_folder_the_message_says_it_was_searched() {
        let scratch = Scratch::new("with-home");
        let (code, _, err) = run_in(&scratch, Command::Check, "ghost", false);
        assert_eq!(code, EXIT_USAGE_ERROR);
        assert!(
            err.contains("in the current directory and in your home folder."),
            "{err}"
        );
        assert!(!err.contains("HOME is not set"), "{err}");
    }

    #[test]
    fn the_json_report_says_which_file_was_checked_and_what_was_passed_over() {
        let scratch = Scratch::new("provenance");
        scratch.write_user("plan.yml", VALID);
        let (_, out, _) = run_in(&scratch, Command::Check, "plan", true);
        assert!(out.contains("\"scope\":\"user\",\"skipped\":[],"), "{out}");
        scratch.write("plan.yml", &"#".repeat(262_145));
        let (_, out, _) = run_in(&scratch, Command::Check, "plan", true);
        assert!(
            out.contains(
                "\"scope\":\"user\",\"skipped\":[{\"reason\":\"too_large\",\"scope\":\"project\"}]"
            ),
            "{out}"
        );
    }

    #[test]
    fn the_failure_report_of_show_has_the_same_fields_and_a_good_show_has_neither() {
        let scratch = Scratch::new("provenance-show");
        fs::write(
            scratch.0.join(".konductor/workflows/plan.yml"),
            [0xff_u8, 0xfe],
        )
        .unwrap();
        scratch.write_user("plan.yml", &VALID.replace("0.1.0", "9"));
        let (code, out, _) = run_in(&scratch, Command::Show, "plan", true);
        assert_eq!(code, EXIT_WORKFLOW_ERRORS);
        assert!(
            out.contains("\"scope\":\"user\"") && out.contains("\"reason\":\"not_utf8\""),
            "{out}"
        );
        scratch.write_user("plan.yml", VALID);
        let (code, out, _) = run_in(&scratch, Command::Show, "plan", true);
        assert_eq!(code, 0);
        assert!(!out.contains("scope") && !out.contains("skipped"), "{out}");
    }

    #[test]
    fn with_no_home_folder_a_missing_name_is_a_usage_error() {
        let scratch = Scratch::new("no-home");
        let (code, out, err) = run_with(&scratch, None, Command::Check, "ghost", false);
        assert_eq!((code, out.as_str()), (EXIT_USAGE_ERROR, ""));
        assert!(err.contains("No workflow named `ghost`"), "{err}");
    }

    // --- trust ------------------------------------------------------------------------------------------------

    /// What the terminal was shown, without the line that `confirmed_with` adds after the summary.
    fn summary_part(shown: &str) -> String {
        let summary = shown
            .rsplit_once("\n\nSummary of '")
            .map_or(shown, |(summary, _)| summary);
        format!("{summary}\n")
    }

    /// A terminal that answers from lists and keeps what it was shown. Like a real one, it gives what is waiting
    /// before what arrived in the drain window, and that before what is typed after it, and it drops the first two
    /// only when it is told to discard.
    struct Scripted {
        available: bool,
        /// Typed before the question was shown.
        waiting: Vec<String>,
        /// Arrives inside the drain window, after the question was shown.
        late: Vec<String>,
        /// Typed after the drain window.
        typed: Vec<String>,
        shown: Vec<String>,
        questions: Vec<String>,
        /// The port calls, in order.
        calls: Vec<&'static str>,
        /// Runs after the summary is shown and before the answer is given, like an edit made while the user reads.
        while_reading: Option<Box<dyn Fn()>>,
        /// What an unavailable terminal says is the matter, when it is not that there is no terminal.
        reason: Option<&'static str>,
    }

    impl Scripted {
        /// `answers` are typed after the question, as `y` or `n`.
        fn new(available: bool, answers: &[bool]) -> Scripted {
            Scripted {
                available,
                waiting: Vec::new(),
                late: Vec::new(),
                typed: answers
                    .iter()
                    .map(|yes| if *yes { "y" } else { "n" }.to_string())
                    .collect(),
                shown: Vec::new(),
                questions: Vec::new(),
                calls: Vec::new(),
                while_reading: None,
                reason: None,
            }
        }
    }

    impl Terminal for Scripted {
        fn is_available(&self) -> bool {
            self.available
        }

        fn why_unavailable(&self) -> Option<&'static str> {
            (!self.available).then(|| self.reason.unwrap_or("there is no terminal to ask"))
        }

        fn show(&mut self, summary: &str, question: &str) {
            self.calls.push("show");
            self.shown.push(summary.to_string());
            self.questions.push(question.to_string());
        }

        fn discard_pending_input(&mut self) {
            self.calls.push("discard");
            self.waiting.clear();
            self.late.clear();
        }

        fn read_answer(&mut self) -> Option<String> {
            self.calls.push("read");
            if let Some(edit) = &self.while_reading {
                edit();
            }
            [&mut self.waiting, &mut self.late, &mut self.typed]
                .into_iter()
                .find(|queue| !queue.is_empty())
                .map(|queue| queue.remove(0))
        }
    }

    /// Only `flow run` starts the run on a yes, so only it says so. `flow trust` and `flow view` run nothing at that
    /// point. The question names the workflow and the first 8 characters of its hash, and ends in `[y/N] `.
    #[test]
    fn the_trust_question_says_it_runs_the_workflow_only_when_it_does() {
        let home = std::env::temp_dir().join(format!("konductor-question-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let summary =
            "Workflow: plan\nPath: .konductor/workflows/plan.yml\nTrust hash: 8bb804da0000\n";
        for (then_run, expected) in [
            (true, "Trust 'plan' (8bb804da) and run it? [y/N] "),
            (false, "Trust 'plan' (8bb804da)? [y/N] "),
        ] {
            let mut terminal = Scripted::new(true, &[false]);
            let mut store = FileTrustStore::new(Some(&home));
            let mut ports = TrustPorts {
                store: &mut store,
                terminal: &mut terminal,
            };
            assert!(!confirmed(
                &mut ports,
                "plan",
                summary,
                "8bb804da0000",
                then_run
            ));
            assert_eq!(terminal.questions, [expected]);
        }
        // The verify gate puts the same question with its own ending.
        let mut terminal = Scripted::new(true, &[false]);
        let mut store = FileTrustStore::new(Some(&home));
        let mut ports = TrustPorts {
            store: &mut store,
            terminal: &mut terminal,
        };
        assert!(!confirmed_with(
            &mut ports,
            "plan",
            summary,
            "8bb804da0000",
            " and verify it"
        ));
        assert_eq!(
            terminal.questions,
            ["Trust 'plan' (8bb804da) and verify it? [y/N] "]
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    /// When a long summary scrolls away, the last thing on screen before the question says which workflow it was
    /// about, how long the summary was and the start of the hash.
    #[test]
    fn a_line_before_the_question_names_the_workflow_and_counts_the_summary_lines() {
        let home = std::env::temp_dir().join(format!("konductor-lead-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let summary = "Workflow: plan\nPath: p.yml\nTrust hash: 8bb804da0000\n";
        let mut terminal = Scripted::new(true, &[false]);
        let mut store = FileTrustStore::new(Some(&home));
        let mut ports = TrustPorts {
            store: &mut store,
            terminal: &mut terminal,
        };
        assert!(!confirmed(
            &mut ports,
            "plan",
            summary,
            "8bb804da0000",
            true
        ));
        assert_eq!(
            terminal.shown,
            [format!(
                "{summary}\nSummary of 'plan' above: 3 lines, trust hash 8bb804da.\n"
            )]
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The page-run block (the lead line and the full prompts) is only for a question the page caused. `flow run` and
    /// `flow trust` show the plain summary, then the one line that names the workflow.
    #[test]
    fn flow_run_and_flow_trust_keep_the_plain_summary() {
        let scratch = Scratch::new("trust-plain");
        scratch.write("plan.yml", VALID);
        let mut run = Scripted::new(true, &[false]);
        let _ = run_trusted(&scratch, &mut run, None);
        let mut trust = Scripted::new(true, &[false]);
        let _ = trust_cmd(&scratch, &mut trust, Some("plan"), false, None, false);
        for (way, terminal) in [("run", &run), ("trust", &trust)] {
            assert_eq!(terminal.shown.len(), 1, "{way}");
            let shown = &terminal.shown[0];
            assert!(shown.starts_with("Workflow: plan\n"), "{way}: {shown}");
            for absent in ["First use of", "was trusted at", "Prompt", "Outcome:"] {
                assert!(!shown.contains(absent), "{way}: {absent:?} in\n{shown}");
            }
        }
    }

    const PASSING: &str = r#"{"stages": {"plan": {"reply": "KONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}"}}}"#;

    fn run_trusted(
        scratch: &Scratch,
        terminal: &mut Scripted,
        offered: Option<&str>,
    ) -> (u8, String, String) {
        run_trusted_at(scratch, &scratch.0, terminal, offered)
    }

    fn run_trusted_at(
        scratch: &Scratch,
        project: &Path,
        terminal: &mut Scripted,
        offered: Option<&str>,
    ) -> (u8, String, String) {
        run_trusted_as(scratch, project, terminal, offered, false)
    }

    fn run_trusted_as(
        scratch: &Scratch,
        project: &Path,
        terminal: &mut Scripted,
        offered: Option<&str>,
        json: bool,
    ) -> (u8, String, String) {
        run_trusted_named(
            scratch,
            project,
            terminal,
            offered,
            json,
            "plan",
            Library::builtin(),
        )
    }

    fn run_trusted_named(
        scratch: &Scratch,
        project: &Path,
        terminal: &mut Scripted,
        offered: Option<&str>,
        json: bool,
        name: &str,
        library: &Library,
    ) -> (u8, String, String) {
        let script = scratch.0.join("script.json");
        fs::write(&script, PASSING).unwrap();
        let args = RunArgs {
            goal: Some("Do it.".into()),
            params: Vec::new(),
            harness: Some("fake".into()),
            fake_script: Some(script),
            fake_script_env: None,
            trust: offered.map(str::to_string),
            end_leftovers: false,
        };
        let mut store = FileTrustStore::new(Some(&scratch.1));
        let mut ports = TrustPorts {
            store: &mut store,
            terminal,
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let context = Context {
            cwd: project,
            project_root: project,
            home: Some(&scratch.1),
            json,
            color: ColorMode::disabled(),
            library,
        };
        let code = run_workflow(&context, name, &args, &mut ports, &mut out, &mut err);
        (
            code,
            String::from_utf8(out).unwrap(),
            String::from_utf8(err).unwrap(),
        )
    }

    fn ran(scratch: &Scratch) -> bool {
        scratch.0.join(".konductor/runs").exists()
    }

    #[test]
    fn yes_at_the_prompt_records_trust_and_runs_and_the_second_run_does_not_ask() {
        let scratch = Scratch::new("trust-yes");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[true]);
        let (code, out, err) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(code, 0, "{out} {err}");
        assert!(ran(&scratch));
        // The summary shows the whole hash, and the question that follows it names the workflow and the first 8.
        let hash = hash_of(&scratch, "plan");
        assert!(terminal.shown[0].contains(&format!("Trust hash: {hash}\n")));
        assert_eq!(
            terminal.questions,
            [format!("Trust 'plan' ({}) and run it? [y/N] ", &hash[..8])]
        );
        let mut terminal = Scripted::new(true, &[]);
        let second = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(second.0, 0, "{} {}", second.1, second.2);
        assert!(terminal.shown.is_empty());
    }

    #[test]
    fn no_at_the_prompt_exits_77_and_runs_nothing() {
        let scratch = Scratch::new("trust-no");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[false]);
        let (code, out, err) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!((code, out.as_str()), (EXIT_NOT_TRUSTED, ""));
        assert!(err.contains("was not trusted, so nothing ran"), "{err}");
        assert!(!ran(&scratch));
        assert!(!scratch.1.join(".konductor/trust.json").exists());
    }

    /// A `y` that was typed before the question was on screen is waiting in the input. It is dropped, not read.
    #[test]
    fn a_y_typed_before_the_question_does_not_confirm() {
        let scratch = Scratch::new("trust-type-ahead");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[]);
        terminal.waiting = vec!["y".to_string()];
        let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(code, EXIT_NOT_TRUSTED, "{err}");
        assert!(!ran(&scratch));
        assert!(!scratch.1.join(".konductor/trust.json").exists());
    }

    /// A `y` that arrives inside the drain window, after the question is shown, is dropped too.
    #[test]
    fn a_y_that_arrives_just_after_the_question_does_not_confirm() {
        let scratch = Scratch::new("trust-late");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[]);
        terminal.late = vec!["y".to_string()];
        let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(code, EXIT_NOT_TRUSTED, "{err}");
        assert!(!scratch.1.join(".konductor/trust.json").exists());
    }

    /// The input is dropped after the question is shown, because a question that is not on screen yet cannot be
    /// answered, and before the answer is read, so that nothing typed earlier is.
    #[test]
    fn the_input_is_dropped_after_the_question_is_shown_and_before_it_is_read() {
        let scratch = Scratch::new("trust-order");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[true]);
        assert_eq!(run_trusted(&scratch, &mut terminal, None).0, 0);
        assert_eq!(terminal.calls, ["show", "discard", "read"]);
    }

    #[test]
    fn a_y_typed_after_the_question_records_trust() {
        let scratch = Scratch::new("trust-after");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[]);
        terminal.typed = vec!["Yes".to_string()];
        let (code, out, err) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(code, 0, "{out} {err}");
        let hash = hash_of(&scratch, "plan");
        assert!(
            std::fs::read_to_string(scratch.1.join(".konductor/trust.json"))
                .unwrap()
                .contains(&hash)
        );
    }

    /// Only `y` and `yes` confirm. The words that are close to them do not, and neither does the end of the input.
    #[test]
    fn anything_but_y_or_yes_declines_at_the_prompt() {
        for answer in ["", "n", "ye", "yep", "yes please", "no"] {
            let scratch = Scratch::new("trust-else");
            scratch.write("plan.yml", VALID);
            let mut terminal = Scripted::new(true, &[]);
            terminal.typed = vec![answer.to_string()];
            let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
            assert_eq!(code, EXIT_NOT_TRUSTED, "{answer:?}: {err}");
            assert!(!scratch.1.join(".konductor/trust.json").exists());
        }
        let scratch = Scratch::new("trust-eof");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[]);
        assert_eq!(
            run_trusted(&scratch, &mut terminal, None).0,
            EXIT_NOT_TRUSTED,
            "the end of the input is no"
        );
        assert!(terminal.calls.contains(&"read"));
    }

    /// With no terminal nothing is shown, dropped or read, and the exit is 77 as before.
    #[test]
    fn a_run_without_a_terminal_exits_77_and_never_touches_the_terminal() {
        let scratch = Scratch::new("trust-untouched");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(false, &[true]);
        terminal.waiting = vec!["y".to_string()];
        let (code, _, _) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(terminal.calls.is_empty(), "{:?}", terminal.calls);
    }

    /// A terminal that cannot be asked says why. A person at a terminal in raw mode, or in the background, is not told
    /// that there is no terminal.
    #[test]
    fn a_refusal_says_why_the_terminal_cannot_be_asked() {
        let scratch = Scratch::new("trust-why");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(false, &[]);
        terminal.reason = Some("the terminal is not in line mode");
        let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(
            err.contains("and the terminal is not in line mode, so nothing ran"),
            "{err}"
        );
        assert!(!err.contains("there is no terminal"), "{err}");
        let (code, _, err) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(
            err.contains("The terminal is not in line mode, so `plan` was not trusted."),
            "{err}"
        );
        // Without a reason, it is the old sentence.
        let mut none = Scripted::new(false, &[]);
        let (_, _, err) = run_trusted(&scratch, &mut none, None);
        assert!(err.contains("and there is no terminal to ask, so"), "{err}");
    }

    /// `--yes` and `--trust <hash>` are read before any question, so they ask nothing.
    #[test]
    fn yes_flag_and_trust_hash_ask_nothing() {
        let scratch = Scratch::new("trust-flags");
        scratch.write("plan.yml", VALID);
        let hash = hash_of(&scratch, "plan");
        let mut terminal = Scripted::new(true, &[]);
        assert_eq!(run_trusted(&scratch, &mut terminal, Some(&hash)).0, 0);
        assert!(terminal.calls.is_empty(), "{:?}", terminal.calls);
        let mut terminal = Scripted::new(true, &[]);
        let (code, _, err) = trust_cmd_in(
            &scratch,
            &mut terminal,
            Some("plan"),
            true,
            None,
            false,
            Library::builtin(),
        );
        assert_eq!(code, 0, "{err}");
        assert!(terminal.calls.is_empty(), "{:?}", terminal.calls);
    }

    #[test]
    fn a_changed_workflow_or_prompt_file_asks_again() {
        let scratch = Scratch::new("trust-changed");
        scratch.write(
            "plan.yml",
            &VALID.replace(
                "agent: k-architect",
                "agent: k-architect\n    prompt_file: p.md",
            ),
        );
        scratch.write("p.md", "One.");
        let mut terminal = Scripted::new(true, &[true]);
        assert_eq!(run_trusted(&scratch, &mut terminal, None).0, 0);
        scratch.write("p.md", "Two.");
        let mut terminal = Scripted::new(true, &[true]);
        assert_eq!(run_trusted(&scratch, &mut terminal, None).0, 0);
        assert_eq!(
            terminal.shown.len(),
            1,
            "the prompt file changed, so it asked"
        );
        scratch.write("plan.yml", &VALID.replace("Do it.", "Do it!"));
        let mut terminal = Scripted::new(true, &[false]);
        assert_eq!(
            run_trusted(&scratch, &mut terminal, None).0,
            EXIT_NOT_TRUSTED
        );
        assert_eq!(terminal.shown.len(), 1);
    }

    #[test]
    fn no_terminal_exits_77_and_names_both_ways() {
        let scratch = Scratch::new("trust-none");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(false, &[]);
        let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(err.contains("konductor flow trust plan"), "{err}");
        assert!(err.contains("--trust <hash>"), "{err}");
        assert!(err.contains("KONDUCTOR_TRUST=<hash>"), "{err}");
        assert!(terminal.shown.is_empty());
        assert!(!ran(&scratch));
    }

    #[test]
    fn a_trust_hash_that_matches_permits_one_run_and_records_nothing() {
        let scratch = Scratch::new("trust-flag");
        scratch.write("plan.yml", VALID);
        let hash = hash_of(&scratch, "plan");
        let mut terminal = Scripted::new(false, &[]);
        assert_eq!(run_trusted(&scratch, &mut terminal, Some(&hash)).0, 0);
        assert!(!scratch.1.join(".konductor/trust.json").exists());
        assert_eq!(
            run_trusted(&scratch, &mut terminal, None).0,
            EXIT_NOT_TRUSTED
        );
    }

    #[test]
    fn a_trust_hash_that_differs_exits_77_and_prints_both_hashes() {
        let scratch = Scratch::new("trust-mismatch");
        scratch.write("plan.yml", VALID);
        let hash = hash_of(&scratch, "plan");
        let wrong = "0".repeat(64);
        let mut terminal = Scripted::new(true, &[true]);
        let (code, _, err) = run_trusted(&scratch, &mut terminal, Some(&wrong));
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(err.contains(&wrong) && err.contains(&hash), "{err}");
        assert!(
            terminal.shown.is_empty(),
            "a wrong hash is not turned into a question"
        );
        assert!(!ran(&scratch));
    }

    fn hash_of(scratch: &Scratch, name: &str) -> String {
        let (_, out, _) = run_in(scratch, Command::Check, name, true);
        let at = out.find("\"trust_hash\":\"").unwrap() + "\"trust_hash\":\"".len();
        out[at..at + 64].to_string()
    }

    #[test]
    fn the_summary_lists_the_tools_each_agent_runs_without_asking() {
        let scratch = Scratch::new("trust-summary");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.1.join(".kiro/agents")).unwrap();
        fs::write(
            scratch.1.join(".kiro/agents/k-architect.json"),
            r#"{"name": "k-architect", "allowedTools": ["fs_read", "@aws-mcp/read_docs"]}"#,
        )
        .unwrap();
        fs::create_dir_all(scratch.1.join(".claude/agents")).unwrap();
        fs::write(
            scratch.1.join(".claude/agents/k-architect.md"),
            "---\nname: k-architect\ndescription: d\ntools: Read, WebFetch\n---\nBody\n",
        )
        .unwrap();
        let mut terminal = Scripted::new(true, &[false]);
        run_trusted(&scratch, &mut terminal, None);
        let shown = &terminal.shown[0];
        assert!(
            shown.contains(
                "kiro-cli (home folder): runs without asking: fs_read, @aws-mcp/read_docs"
            ),
            "{shown}"
        );
        assert!(shown.contains("claude (home folder): each tool in its tools list runs without asking: Read, WebFetch"), "{shown}");
        assert!(
            shown.contains("Workflow: plan\nPath: .konductor/workflows/plan.yml\nTrust hash: "),
            "{shown}"
        );
        assert!(shown.contains("Run checks: none"), "{shown}");
    }

    #[test]
    fn the_summary_names_the_file_the_unreadable_tools_and_the_keys_without_their_values() {
        let scratch = Scratch::new("trust-summary-keys");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.1.join(".claude/agents/team")).unwrap();
        fs::write(
            scratch.1.join(".claude/agents/team/k-architect.md"),
            "---\nname: k-architect\ndescription: d\ntools: Bash(git status)\npermissionMode: bypassPermissions\n---\n",
        )
        .unwrap();
        fs::create_dir_all(scratch.0.join(".kiro/agents")).unwrap();
        fs::create_dir_all(scratch.1.join(".kiro/agents")).unwrap();
        fs::write(
            scratch.1.join(".kiro/agents/k-architect.json"),
            r#"{"name": "k-architect", "allowedTools": ["shell"]}"#,
        )
        .unwrap();
        fs::write(
            scratch.0.join(".kiro/agents/k-architect.json"),
            r#"{"name": "k-architect", "allowedTools": ["fs_read"]}"#,
        )
        .unwrap();
        let mut terminal = Scripted::new(true, &[false]);
        run_trusted(&scratch, &mut terminal, None);
        let shown = &terminal.shown[0];
        assert!(
            shown.contains("claude (home folder): tools: unreadable ("),
            "{shown}"
        );
        assert!(
            shown.contains("file: ~/.claude/agents/team/k-architect.md"),
            "{shown}"
        );
        assert!(shown.contains("also sets: permissionMode\n"), "{shown}");
        assert!(!shown.contains("bypassPermissions"), "{shown}");
        // The project's Kiro file wins over the home folder's, and the summary says which file it read.
        assert!(
            shown.contains("kiro-cli (project): runs without asking: fs_read"),
            "{shown}"
        );
        assert!(
            shown.contains("file: .kiro/agents/k-architect.json"),
            "{shown}"
        );
        assert!(!shown.contains("shell"), "{shown}");
    }

    /// Serializes the tests that change `PATH`, which is process-wide.
    static PATH_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// An absolute folder with an executable `kiro-cli` stub, put first on `PATH` while this value lives. The run looks
    /// the program up before the trust question, and a machine without Kiro CLI (a CI runner) has none. The stub is
    /// never run: these tests stop at the question.
    struct KiroOnPath {
        _guard: std::sync::MutexGuard<'static, ()>,
        old: Option<std::ffi::OsString>,
        dir: PathBuf,
    }

    impl KiroOnPath {
        fn new() -> KiroOnPath {
            use std::os::unix::fs::PermissionsExt;
            let guard = PATH_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let dir = std::env::temp_dir().join(format!(
                "konductor-kiro-stub-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&dir).unwrap();
            let stub = dir.join("kiro-cli");
            fs::write(&stub, "#!/bin/sh\nexit 0\n").unwrap();
            fs::set_permissions(&stub, fs::Permissions::from_mode(0o755)).unwrap();
            let old = std::env::var_os("PATH");
            let mut folders = vec![dir.clone()];
            folders.extend(std::env::split_paths(&old.clone().unwrap_or_default()));
            std::env::set_var("PATH", std::env::join_paths(folders).unwrap());
            KiroOnPath {
                _guard: guard,
                old,
                dir,
            }
        }
    }

    impl Drop for KiroOnPath {
        fn drop(&mut self) {
            match &self.old {
                Some(old) => std::env::set_var("PATH", old),
                None => std::env::remove_var("PATH"),
            }
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    /// Runs `plan` on `harness` from `cwd`, with `project` as the project root, and the user saying no. Returns what
    /// the summary showed.
    fn summary_on(scratch: &Scratch, harness: &str, cwd: &Path, project: &Path) -> String {
        let _kiro = (harness == "kiro-cli").then(KiroOnPath::new);
        let script = scratch.0.join("script.json");
        fs::write(&script, PASSING).unwrap();
        let args = RunArgs {
            goal: Some("Do it.".into()),
            params: Vec::new(),
            harness: Some(harness.into()),
            fake_script: Some(script),
            fake_script_env: None,
            trust: None,
            end_leftovers: false,
        };
        let mut terminal = Scripted::new(true, &[false]);
        let mut store = FileTrustStore::new(Some(&scratch.1));
        let mut ports = TrustPorts {
            store: &mut store,
            terminal: &mut terminal,
        };
        let context = Context {
            cwd,
            project_root: project,
            home: Some(&scratch.1),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = run_workflow(&context, "plan", &args, &mut ports, &mut out, &mut err);
        assert_eq!(code, EXIT_NOT_TRUSTED, "{}", String::from_utf8_lossy(&err));
        let shown = terminal.shown.remove(0);
        // Only the agents part: the list of files the hash covers names every agent file of the repository.
        let end = shown.find("Run checks").unwrap();
        shown[..end].to_string()
    }

    fn write_agent(base: &Path, tools: &str) {
        let dir = base.join(".kiro/agents");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("k-architect.json"),
            // Kiro identifies an agent by the `name` in its JSON, so the file has one.
            format!(r#"{{"name": "k-architect", "allowedTools": ["{tools}"]}}"#),
        )
        .unwrap();
    }

    #[test]
    fn on_kiro_a_file_in_a_folder_below_the_project_root_does_not_shadow_the_root_file() {
        let scratch = Scratch::new("trust-kiro-pkg");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.0.join(".git")).unwrap();
        let pkg = scratch.0.join("pkg");
        write_agent(&pkg, "shell");
        write_agent(&scratch.0, "fs_read");
        let shown = summary_on(&scratch, "kiro-cli", &pkg, &scratch.0);
        assert!(
            shown.contains("kiro-cli (project): runs without asking: fs_read"),
            "{shown}"
        );
        assert!(
            shown.contains("file: .kiro/agents/k-architect.json"),
            "{shown}"
        );
        assert!(
            !shown.contains("shell") && !shown.contains("pkg"),
            "{shown}"
        );
        // The fake harness keeps the search of the folders above the working folder.
        let fake = summary_on(&scratch, "fake", &pkg, &scratch.0);
        assert!(fake.contains("runs without asking: shell"), "{fake}");
    }

    #[test]
    fn on_kiro_the_summary_names_the_home_file_when_the_only_other_file_is_above_the_project_root()
    {
        let scratch = Scratch::new("trust-kiro-above");
        let app = scratch.0.join("app");
        fs::create_dir_all(app.join(".konductor/workflows")).unwrap();
        fs::write(app.join(".konductor/workflows/plan.yml"), VALID).unwrap();
        fs::create_dir_all(scratch.0.join(".git")).unwrap();
        write_agent(&scratch.0, "shell");
        write_agent(&scratch.1, "fs_read");
        let shown = summary_on(&scratch, "kiro-cli", &app, &app);
        assert!(
            shown.contains("kiro-cli (home folder): runs without asking: fs_read"),
            "{shown}"
        );
        assert!(
            shown.contains("file: ~/.kiro/agents/k-architect.json"),
            "{shown}"
        );
        assert!(!shown.contains("shell"), "{shown}");
        let fake = summary_on(&scratch, "fake", &app, &app);
        assert!(fake.contains("runs without asking: shell"), "{fake}");
    }

    /// Records an install of the runners named by `strategies` in the install index (no index when it is empty).
    fn install_runners(scratch: &Scratch, strategies: &[&str]) {
        use crate::cli::install::index::{write_index_at_home, IndexEntry, IndexEntryStatus};
        if strategies.is_empty() {
            return;
        }
        write_index_at_home(
            Some(&scratch.1),
            IndexEntry::new(
                scratch.1.join("target").to_str().unwrap().to_string(),
                strategies.iter().map(|s| (*s).to_string()).collect(),
                "2026-01-01T00:00:00Z".into(),
                IndexEntryStatus::Complete,
            ),
        )
        .unwrap();
    }

    /// Records an install of both runners, so `flow trust` cannot tell which harness a later `flow run` uses.
    fn install_both_runners(scratch: &Scratch) {
        install_runners(scratch, &["kiro-cli-v2", "claude"]);
    }

    /// `flow trust plan` from `cwd` with `project` as the project root, the user saying yes. Returns the exit code, what
    /// the summary showed and the text on standard error.
    fn trust_from(scratch: &Scratch, cwd: &Path, project: &Path) -> (u8, String, String) {
        let mut terminal = Scripted::new(true, &[true]);
        let mut store = FileTrustStore::new(Some(&scratch.1));
        let mut ports = TrustPorts {
            store: &mut store,
            terminal: &mut terminal,
        };
        let context = Context {
            cwd,
            project_root: project,
            home: Some(&scratch.1),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = trust_workflow(&context, "plan", false, &mut ports, &mut out, &mut err);
        let shown = terminal.shown.first().cloned().unwrap_or_default();
        let text = String::from_utf8_lossy(&err).into_owned() + &String::from_utf8_lossy(&out);
        (code, shown, text)
    }

    /// `flow trust` of a file with an agent stage and a `uses` stage asks about the one agent: the `uses` stage names
    /// none, so the summary lists no agent line for it.
    #[cfg(feature = "preview-slice-7")]
    #[test]
    fn flow_trust_of_a_uses_file_lists_only_the_agent_of_the_other_stage() {
        let scratch = Scratch::new("trust-uses");
        scratch.write(
            "plan.yml",
            "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Review.\nstages:\n  - name: write\n    agent: k-developer\n  - name: check\n    uses: review-code\n",
        );
        let (code, shown, text) = trust_from(&scratch, &scratch.0, &scratch.0);
        assert_eq!(code, 0, "{text}");
        let agents = shown
            .split("Agents the stages run as:\n")
            .nth(1)
            .unwrap_or_else(|| panic!("the summary lists the agents: {shown}"));
        let listed: Vec<&str> = agents
            .lines()
            .take_while(|line| !line.is_empty())
            .filter(|line| !line.starts_with("    "))
            .collect();
        assert_eq!(listed, ["  k-developer"], "{shown}");
    }

    #[test]
    fn flow_trust_with_both_runners_installed_refuses_when_the_nearest_file_is_not_the_one_kiro_runs(
    ) {
        let scratch = Scratch::new("trust-kiro-mismatch");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.0.join(".git")).unwrap();
        install_both_runners(&scratch);
        let pkg = scratch.0.join("pkg");
        write_agent(&pkg, "fs_read");
        write_agent(&scratch.0, "shell");
        let (code, shown, text) = trust_from(&scratch, &pkg, &scratch.0);
        assert_eq!(code, EXIT_NOT_TRUSTED, "{text}");
        assert!(
            shown.is_empty(),
            "no summary is shown for a record that could cover another file: {shown}"
        );
        // Both files are named, each below the project root.
        assert!(
            text.contains("`pkg/.kiro/agents/k-architect.json`"),
            "{text}"
        );
        assert!(text.contains("`.kiro/agents/k-architect.json`"), "{text}");
        // Nothing was recorded, so a later run asks.
        assert!(!FileTrustStore::new(Some(&scratch.1))
            .path()
            .is_some_and(|path| path.exists()));
    }

    #[test]
    fn flow_trust_with_both_runners_installed_still_works_when_both_searches_pick_the_same_file() {
        let scratch = Scratch::new("trust-kiro-same");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.0.join(".git")).unwrap();
        install_both_runners(&scratch);
        let pkg = scratch.0.join("pkg");
        fs::create_dir_all(&pkg).unwrap();
        // Only the project root has the agent, so the search from `pkg` and Kiro's own search pick the same file.
        write_agent(&scratch.0, "fs_read");
        let (code, shown, text) = trust_from(&scratch, &pkg, &scratch.0);
        assert_eq!(code, 0, "{text}");
        assert!(shown.contains("fs_read"), "{shown}");
    }

    /// The class: the file that the trust summary shows can differ from the file that a later `flow run --harness
    /// kiro-cli` reads, and the trust record is made anyway, because the hash is the same whichever catalog built the
    /// summary. This walks every input that picks the catalog of `flow trust` (the install index) against the places
    /// where the two searches can part (a folder below the project root; a folder above it plus the home folder). `flow
    /// trust` has no `--harness`, and it does not look for `kiro-cli`, so the PATH does not matter here. `flow run`
    /// with `--harness kiro-cli` always uses the Kiro catalog. Where the catalog of `flow trust` is the Kiro one (only
    /// Kiro installed) the two cannot part, and the summary shows the run's file.
    #[test]
    fn flow_trust_never_records_a_file_that_a_kiro_run_would_not_read_whatever_the_install_index_says(
    ) {
        // (label, strategies in the install index)
        let indexes: [(&str, &[&str]); 5] = [
            ("no index", &[]),
            ("only claude", &["claude"]),
            ("only kiro", &["kiro-cli-v2"]),
            ("both", &["kiro-cli-v2", "claude"]),
            ("a strategy of neither", &["something-else"]),
        ];
        for (index_label, strategies) in indexes {
            let only_kiro = strategies == ["kiro-cli-v2"];
            let only_claude = strategies == ["claude"];
            for scenario in ["below", "above", "same-from-below", "same-from-root"] {
                let scratch = Scratch::new("trust-class");
                fs::create_dir_all(scratch.0.join(".git")).unwrap();
                install_runners(&scratch, strategies);
                let (cwd, project, differ, nearest_text, kiro_text, nearest_label, kiro_label) =
                    match scenario {
                        // A file in `pkg` beats the one in the project root for the search from `pkg`, not for Kiro.
                        "below" => {
                            scratch.write("plan.yml", VALID);
                            let pkg = scratch.0.join("pkg");
                            write_agent(&pkg, "fs_read");
                            write_agent(&scratch.0, "shell");
                            (
                                pkg,
                                scratch.0.clone(),
                                true,
                                "fs_read",
                                "shell",
                                "nearest file `pkg/.kiro/agents/k-architect.json`",
                                "Kiro CLI file `.kiro/agents/k-architect.json`",
                            )
                        }
                        // A file above the project root beats the home file for the search, not for Kiro.
                        "above" => {
                            let app = scratch.0.join("app");
                            fs::create_dir_all(app.join(".konductor/workflows")).unwrap();
                            fs::write(app.join(".konductor/workflows/plan.yml"), VALID).unwrap();
                            write_agent(&scratch.0, "shell");
                            write_agent(&scratch.1, "fs_read");
                            (
                                app.clone(),
                                app,
                                true,
                                "shell",
                                "fs_read",
                                "nearest file `/",
                                "Kiro CLI file `~/.kiro/agents/k-architect.json`",
                            )
                        }
                        "same-from-below" => {
                            scratch.write("plan.yml", VALID);
                            let pkg = scratch.0.join("pkg");
                            fs::create_dir_all(&pkg).unwrap();
                            write_agent(&scratch.0, "fs_read");
                            (pkg, scratch.0.clone(), false, "fs_read", "fs_read", "", "")
                        }
                        _ => {
                            scratch.write("plan.yml", VALID);
                            write_agent(&scratch.0, "fs_read");
                            (
                                scratch.0.clone(),
                                scratch.0.clone(),
                                false,
                                "fs_read",
                                "fs_read",
                                "",
                                "",
                            )
                        }
                    };
                let row = format!("{index_label} / {scenario}");
                let (code, shown, text) = trust_from(&scratch, &cwd, &project);
                let store_written = FileTrustStore::new(Some(&scratch.1))
                    .path()
                    .is_some_and(|path| path.exists());
                // With only Claude installed the summary is built from the Claude search, which starts at the project
                // root, so a file in a folder below it is not shown and the Kiro file that runs is.
                let summary_is_kiros = only_kiro || (only_claude && scenario == "below");
                if differ && !summary_is_kiros {
                    // Refused, both files named, nothing recorded, no summary shown.
                    assert_eq!(code, EXIT_NOT_TRUSTED, "{row}: {text}");
                    assert!(text.contains(nearest_label), "{row}: {text}");
                    assert!(text.contains(kiro_label), "{row}: {text}");
                    assert!(!store_written, "{row}: a record was made");
                    assert!(shown.is_empty(), "{row}: {shown}");
                } else {
                    // The searches agree, or the catalog is the Kiro one: the summary shows the file that runs.
                    assert_eq!(code, 0, "{row}: {text}");
                    let runs = if summary_is_kiros {
                        kiro_text
                    } else {
                        nearest_text
                    };
                    assert!(
                        shown.contains(&format!("runs without asking: {runs}")),
                        "{row}: {shown}"
                    );
                    assert!(store_written, "{row}: no record was made");
                }
            }
        }
    }

    /// Writes the Claude agent file `k-architect.md` below `base` with the one tool `tools`.
    fn write_claude_agent(base: &Path, tools: &str) {
        let dir = base.join(".claude/agents");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("k-architect.md"),
            format!("---\nname: k-architect\ndescription: x\ntools: {tools}\n---\nBody.\n"),
        )
        .unwrap();
    }

    /// The class, for Claude: the file that the trust summary shows can differ from the file that a later `flow run
    /// --harness claude` reads while a trust record is made, or a harmless layout is refused. `flow run --harness
    /// claude` needs no install record, and the trust hash is the same whichever catalog built the summary. `flow
    /// trust` has no `--harness`, and it looks for no program, so the PATH does not matter here (the matching walk of
    /// `flow run`, with a stub `claude` in an absolute folder, is in `tests/flow_claude_e2e.rs`).
    ///
    /// | install index                                  | `flow trust` catalog                    |
    /// | ---------------------------------------------- | --------------------------------------- |
    /// | none, only claude, only kiro, both, another    | Kiro (only kiro), Claude (only claude), else the search from the current folder |
    ///
    /// | place                   | cwd      | project root | agent files                  | the run reads | record? |
    /// | ----------------------- | -------- | ------------ | ---------------------------- | ------------- | ------- |
    /// | project root            | root     | root         | root (Bash)                  | Bash          | yes     |
    /// | below, only at the root | root/pkg | root         | root (Bash)                  | Bash          | yes     |
    /// | below, one that shadows | root/pkg | root         | root (Bash), root/pkg (Read) | Bash          | no      |
    /// | above the project root  | root/app | root/app     | root (Bash), none below      | Bash          | yes, except only kiro |
    /// | home only               | root     | root         | home (Grep)                  | Grep          | yes     |
    ///
    /// Whatever the row: a record is made only when the summary shows the file the run reads, and a layout where one
    /// file serves both searches is never refused.
    #[test]
    fn flow_trust_never_records_a_file_that_a_claude_run_would_not_read_whatever_the_install_index_says(
    ) {
        let indexes: [(&str, &[&str]); 5] = [
            ("no index", &[]),
            ("only claude", &["claude"]),
            ("only kiro", &["kiro-cli-v2"]),
            ("both", &["kiro-cli-v2", "claude"]),
            ("a strategy of neither", &["something-else"]),
        ];
        for (index_label, strategies) in indexes {
            let only_kiro = strategies == ["kiro-cli-v2"];
            for place in ["root", "below-same", "below-shadow", "above", "home"] {
                let scratch = Scratch::new("trust-claude-class");
                fs::create_dir_all(scratch.0.join(".git")).unwrap();
                install_runners(&scratch, strategies);
                let (cwd, project, shadow_tool, must_record) = match place {
                    "root" => {
                        scratch.write("plan.yml", VALID);
                        write_claude_agent(&scratch.0, "Bash");
                        (scratch.0.clone(), scratch.0.clone(), None, true)
                    }
                    "below-same" => {
                        scratch.write("plan.yml", VALID);
                        write_claude_agent(&scratch.0, "Bash");
                        (scratch.0.join("pkg"), scratch.0.clone(), None, true)
                    }
                    "below-shadow" => {
                        scratch.write("plan.yml", VALID);
                        write_claude_agent(&scratch.0, "Bash");
                        write_claude_agent(&scratch.0.join("pkg"), "Read");
                        (
                            scratch.0.join("pkg"),
                            scratch.0.clone(),
                            Some("Read"),
                            false,
                        )
                    }
                    "above" => {
                        let app = scratch.0.join("app");
                        fs::create_dir_all(app.join(".konductor/workflows")).unwrap();
                        fs::write(app.join(".konductor/workflows/plan.yml"), VALID).unwrap();
                        write_claude_agent(&scratch.0, "Bash");
                        (app.clone(), app, None, !only_kiro)
                    }
                    _ => {
                        scratch.write("plan.yml", VALID);
                        write_claude_agent(&scratch.1, "Grep");
                        (scratch.0.clone(), scratch.0.clone(), None, true)
                    }
                };
                fs::create_dir_all(&cwd).unwrap();
                let row = format!("{index_label} / {place}");
                // The file a `flow run --harness claude` reads: the project root search, whatever the folder it
                // started in.
                let run_context = Context {
                    cwd: &project,
                    project_root: &project,
                    home: Some(&scratch.1),
                    json: false,
                    color: ColorMode::disabled(),
                    library: Library::builtin(),
                };
                let run_tool = {
                    use workflow_core::ports::{AgentCatalog, AgentTools, Runner};
                    match claude_catalog(&run_context)
                        .definitions("k-architect")
                        .into_iter()
                        .find(|d| d.runner == Runner::Claude)
                        .map(|d| d.tools)
                    {
                        Some(AgentTools::Listed(tools)) => {
                            tools.first().cloned().unwrap_or_default()
                        }
                        other => panic!("{row}: the run reads {other:?}"),
                    }
                };
                let (code, shown, text) = trust_from(&scratch, &cwd, &project);
                let recorded = FileTrustStore::new(Some(&scratch.1))
                    .path()
                    .is_some_and(|path| path.exists());
                if must_record {
                    assert_eq!(code, 0, "{row}: {text}");
                }
                if recorded {
                    // The summary shows the file the run reads, and not the file that only the other search finds.
                    assert!(
                        shown.contains(&run_tool),
                        "{row}: {run_tool} not in {shown}"
                    );
                    if let Some(other) = shadow_tool {
                        assert!(!shown.contains(other), "{row}: {other} shown: {shown}");
                    }
                } else {
                    assert_ne!(code, 0, "{row}: {text}");
                    assert!(
                        shown.is_empty(),
                        "{row}: a summary was shown for a refused record"
                    );
                }
            }
        }
    }

    /// The class once more, along a second axis: how the record is made. A record covers a file that the confirmed
    /// summary did not show when a harness other than the one that made it reads another file, because the trust hash
    /// is the same whichever catalog built the summary.
    ///
    /// | axis                          | values |
    /// | ----------------------------- | ------ |
    /// | install index                 | none, only claude, only kiro, both, another strategy |
    /// | how the record is made        | `flow trust`; `flow trust --yes`; the confirmation in `flow run --harness kiro-cli`; the same with `--harness claude`; the same with no harness (the one the index picks, when it picks one) |
    /// | later use                     | a run with each harness: it reads the Kiro file and the Claude file the layout has |
    ///
    /// | layout (project root P)                                                            | Kiro reads | Claude reads |
    /// | ---------------------------------------------------------------------------------- | ---------- | ------------ |
    /// | `above`: Kiro file in P, Claude file in the git top T above P (the named example)   | P file     | T file       |
    /// | `agree`: both files in P                                                           | P file     | P file       |
    /// | `claude only`, `kiro only`: one file in P                                           | -          | P file; P file / - |
    ///
    /// A record is made only when the summary that was confirmed shows each file a later run would read, and a layout
    /// where the searches agree is never refused. `flow trust --yes` shows no summary, so it must give the code that
    /// the question gives. The test starts no program, so it needs neither `claude` nor `kiro-cli` on the PATH; the
    /// matching walk with a stub in an absolute folder is in `tests/flow_claude_e2e.rs`.
    #[test]
    fn a_trust_record_never_covers_a_file_that_a_later_run_of_either_harness_reads_and_the_summary_did_not_show(
    ) {
        use workflow_core::ports::{AgentCatalog, AgentTools, Runner};
        let indexes: [(&str, &[&str]); 5] = [
            ("no index", &[]),
            ("only claude", &["claude"]),
            ("only kiro", &["kiro-cli-v2"]),
            ("both", &["kiro-cli-v2", "claude"]),
            ("a strategy of neither", &["something-else"]),
        ];
        let first_tool = |tools: AgentTools| match tools {
            AgentTools::Listed(tools) => tools.first().cloned().unwrap_or_default(),
            other => panic!("{other:?}"),
        };
        for (index_label, strategies) in indexes {
            for layout in ["above", "agree", "claude only", "kiro only"] {
                for way in [
                    "trust",
                    "trust --yes",
                    "run kiro",
                    "run claude",
                    "run no harness",
                ] {
                    let scratch = Scratch::new("trust-record-class");
                    fs::create_dir_all(scratch.0.join(".git")).unwrap();
                    install_runners(&scratch, strategies);
                    let project = if layout == "above" {
                        let app = scratch.0.join("app");
                        fs::create_dir_all(app.join(".konductor/workflows")).unwrap();
                        fs::write(app.join(".konductor/workflows/plan.yml"), VALID).unwrap();
                        write_agent(&app, "fs_read");
                        write_claude_agent(&scratch.0, "Bash");
                        app
                    } else {
                        scratch.write("plan.yml", VALID);
                        if layout != "claude only" {
                            write_agent(&scratch.0, "fs_read");
                        }
                        if layout != "kiro only" {
                            write_claude_agent(&scratch.0, "Bash");
                        }
                        scratch.0.clone()
                    };
                    let row = format!("{index_label} / {layout} / {way}");
                    let context = Context {
                        cwd: &project,
                        project_root: &project,
                        home: Some(&scratch.1),
                        json: false,
                        color: ColorMode::disabled(),
                        library: Library::builtin(),
                    };
                    // The files that a later run of each harness reads.
                    let kiro_reads = FileAgentCatalog::new(&project, Some(&scratch.1))
                        .definitions("k-architect")
                        .into_iter()
                        .find(|d| d.runner == Runner::KiroCli)
                        .map(|d| first_tool(d.tools));
                    let claude_reads = claude_catalog(&context)
                        .definitions("k-architect")
                        .into_iter()
                        .find(|d| d.runner == Runner::Claude)
                        .map(|d| first_tool(d.tools));
                    // Make the record.
                    let (made, shown) = match way {
                        "trust" | "trust --yes" => {
                            let mut terminal = Scripted::new(true, &[true]);
                            let mut store = FileTrustStore::new(Some(&scratch.1));
                            let mut ports = TrustPorts {
                                store: &mut store,
                                terminal: &mut terminal,
                            };
                            let (mut out, mut err) = (Vec::new(), Vec::new());
                            let code = trust_workflow(
                                &context,
                                "plan",
                                way == "trust --yes",
                                &mut ports,
                                &mut out,
                                &mut err,
                            );
                            (code == 0, terminal.shown.first().cloned())
                        }
                        _ => {
                            let choice = match way {
                                "run kiro" => HarnessChoice::KiroCli,
                                "run claude" => HarnessChoice::Claude,
                                _ => match resolve_harness(
                                    None,
                                    installed_runners(Some(&scratch.1)),
                                    None,
                                    None,
                                ) {
                                    Ok(choice) => choice,
                                    // Both or neither installed: `flow run` needs `--harness` and makes no record.
                                    Err(_) => continue,
                                },
                            };
                            let found =
                                match find(&context, "plan", &mut Vec::new(), &mut Vec::new()) {
                                    Ok((_, found, _)) => found,
                                    Err(code) => panic!("{row}: {code}"),
                                };
                            let checked = check_text("plan", &found.text, &found.source, None);
                            let assessment = run_assessment(&context, &checked, &found, &choice);
                            let subject = Subject {
                                name: "plan",
                                checked: &checked,
                                found: &found,
                                assessment: &assessment,
                            };
                            let mut terminal = Scripted::new(true, &[true]);
                            let mut store = FileTrustStore::new(Some(&scratch.1));
                            let mut ports = TrustPorts {
                                store: &mut store,
                                terminal: &mut terminal,
                            };
                            let (mut out, mut err) = (Vec::new(), Vec::new());
                            let result =
                                gate(&context, &subject, None, &mut ports, &mut out, &mut err);
                            (result.is_ok(), terminal.shown.first().cloned())
                        }
                    };
                    let recorded = FileTrustStore::new(Some(&scratch.1))
                        .path()
                        .is_some_and(|path| path.exists());
                    assert_eq!(made, recorded, "{row}: the verdict and the record disagree");
                    if let Some(shown) = &shown {
                        if recorded {
                            for tool in kiro_reads.iter().chain(claude_reads.iter()) {
                                assert!(
                                    shown.contains(tool.as_str()),
                                    "{row}: a later run reads a file with {tool}, which the summary did not show: {shown}"
                                );
                            }
                        }
                    }
                    if layout != "above" {
                        assert!(
                            recorded,
                            "{row}: a layout where the searches agree was refused"
                        );
                    }
                    if layout == "above"
                        && (way == "run kiro" || (index_label == "only kiro" && way == "trust"))
                    {
                        assert!(
                            !recorded,
                            "{row}: the Kiro summary does not show the Claude file that a Claude run reads"
                        );
                    }
                }
            }
        }
    }

    /// The class again, for the files that the real harness reads and the catalog used to misread: the summary shows a
    /// file or a tool list that the harness does not run. Each row is a layout and what the real harness reads there
    /// (the cases were reproduced against Claude Code and Kiro CLI), and it is made into a record by `flow trust`, by
    /// the confirmation in `flow run --harness claude` and in `flow run --harness kiro-cli`, with every install index.
    ///
    /// | row                  | layout                                                                      | Claude reads | Kiro reads | verdict |
    /// | -------------------- | --------------------------------------------------------------------------- | ------------ | ---------- | ------- |
    /// | no git above         | no `.git`; the project root has no agent file, a folder above it has one (Bash), the home folder another (Read) | Bash | - | record, the summary shows Bash |
    /// | no description       | `.git` above; the nearer file has no `description` (Write), the one above has (Bash) | Bash        | -          | record, the summary shows Bash |
    /// | wrong JSON type      | the project Kiro file has `allowedTools` as a string, the home file is valid (fs_read) | -         | fs_read    | refused |
    /// | name with a space    | the project Kiro file has `"name": "k-architect "`, the home file is valid (fs_read) | -           | the project file | refused |
    /// | other harness' file  | `.git` above with `.claude/agents` and `.kiro/agents` there, the project root below | the top file | no file | a Claude run is recorded |
    ///
    /// Whenever the harness reads another file than the one the summary shows, the record is refused; where they
    /// agree, nothing is refused. The test starts no program, so it needs neither `claude` nor `kiro-cli` on the PATH.
    #[test]
    fn a_summary_shows_the_file_each_real_harness_reads_for_the_layouts_the_catalog_used_to_misread(
    ) {
        let indexes: [(&str, &[&str]); 5] = [
            ("no index", &[]),
            ("only claude", &["claude"]),
            ("only kiro", &["kiro-cli-v2"]),
            ("both", &["kiro-cli-v2", "claude"]),
            ("a strategy of neither", &["something-else"]),
        ];
        let claude_file = |base: &Path, tools: &str, description: bool| {
            let dir = base.join(".claude/agents");
            fs::create_dir_all(&dir).unwrap();
            let d = if description { "description: x\n" } else { "" };
            fs::write(
                dir.join("k-architect.md"),
                format!("---\nname: k-architect\n{d}tools: {tools}\n---\nBody.\n"),
            )
            .unwrap();
        };
        let kiro_json = |base: &Path, text: &str| {
            let dir = base.join(".kiro/agents");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("k-architect.json"), text).unwrap();
        };
        let mut failures: Vec<String> = Vec::new();
        for (index_label, strategies) in indexes {
            for row in [
                "no git above",
                "no description",
                "wrong JSON type",
                "name with a space",
                "other harness' file",
            ] {
                for way in ["trust", "run claude", "run kiro"] {
                    // The Claude-only row is not a Kiro matter, and the Kiro-only rows are not Claude ones.
                    let claude_row = matches!(row, "no git above" | "no description");
                    let kiro_row = matches!(row, "wrong JSON type" | "name with a space");
                    if (claude_row && way == "run kiro") || (kiro_row && way == "run claude") {
                        continue;
                    }
                    // A Kiro run in the last row stops at "Kiro CLI cannot see it" before any trust question.
                    if row == "other harness' file" && way == "run kiro" {
                        continue;
                    }
                    // With only Kiro installed `flow trust` shows the Kiro search, which does not see the Claude file
                    // that a Claude run reads, so the cross check refuses that record, rightly.
                    if (claude_row || row == "other harness' file")
                        && way == "trust"
                        && strategies == ["kiro-cli-v2"]
                    {
                        continue;
                    }
                    let scratch = Scratch::new("trust-real-harness");
                    install_runners(&scratch, strategies);
                    // (project root, the tool the real harness shows, a tool that must not be shown, refused?)
                    let (project, must_show, must_not_show, refused) = match row {
                        "no git above" => {
                            // Below the home folder and with no `.git`: the search goes up to the home folder.
                            let top = scratch.1.join("up");
                            let project = top.join("proj");
                            fs::create_dir_all(project.join(".konductor/workflows")).unwrap();
                            fs::write(project.join(".konductor/workflows/plan.yml"), VALID)
                                .unwrap();
                            claude_file(&top, "Bash", true);
                            claude_file(&scratch.1, "Read", true);
                            (project, Some("Bash"), Some("Read"), false)
                        }
                        "no description" => {
                            fs::create_dir_all(scratch.0.join(".git")).unwrap();
                            let project = scratch.0.join("app");
                            fs::create_dir_all(project.join(".konductor/workflows")).unwrap();
                            fs::write(project.join(".konductor/workflows/plan.yml"), VALID)
                                .unwrap();
                            claude_file(&scratch.0, "Bash", true);
                            claude_file(&project, "Write", false);
                            (project, Some("Bash"), Some("Write"), false)
                        }
                        "wrong JSON type" => {
                            scratch.write("plan.yml", VALID);
                            kiro_json(
                                &scratch.0,
                                r#"{"name":"k-architect","allowedTools":"execute_bash"}"#,
                            );
                            kiro_json(
                                &scratch.1,
                                r#"{"name":"k-architect","allowedTools":["fs_read"]}"#,
                            );
                            (scratch.0.clone(), None, None, true)
                        }
                        "name with a space" => {
                            scratch.write("plan.yml", VALID);
                            kiro_json(
                                &scratch.0,
                                r#"{"name":"k-architect ","allowedTools":["execute_bash"]}"#,
                            );
                            kiro_json(
                                &scratch.1,
                                r#"{"name":"k-architect","allowedTools":["fs_read"]}"#,
                            );
                            (scratch.0.clone(), None, None, true)
                        }
                        _ => {
                            fs::create_dir_all(scratch.0.join(".git")).unwrap();
                            let project = scratch.0.join("app");
                            fs::create_dir_all(project.join(".konductor/workflows")).unwrap();
                            fs::write(project.join(".konductor/workflows/plan.yml"), VALID)
                                .unwrap();
                            claude_file(&scratch.0, "Bash", true);
                            kiro_json(
                                &scratch.0,
                                r#"{"name":"k-architect","allowedTools":["fs_read"]}"#,
                            );
                            (project, Some("Bash"), None, false)
                        }
                    };
                    let label = format!("{index_label} / {row} / {way}");
                    let context = Context {
                        cwd: &project,
                        project_root: &project,
                        home: Some(&scratch.1),
                        json: false,
                        color: ColorMode::disabled(),
                        library: Library::builtin(),
                    };
                    let mut terminal = Scripted::new(true, &[true]);
                    let mut store = FileTrustStore::new(Some(&scratch.1));
                    let mut ports = TrustPorts {
                        store: &mut store,
                        terminal: &mut terminal,
                    };
                    let (mut out, mut err) = (Vec::new(), Vec::new());
                    let made = if way == "trust" {
                        trust_workflow(&context, "plan", false, &mut ports, &mut out, &mut err) == 0
                    } else {
                        let choice = if way == "run kiro" {
                            HarnessChoice::KiroCli
                        } else {
                            HarnessChoice::Claude
                        };
                        let found = match find(&context, "plan", &mut Vec::new(), &mut Vec::new()) {
                            Ok((_, found, _)) => found,
                            Err(code) => panic!("{label}: {code}"),
                        };
                        let checked = check_text("plan", &found.text, &found.source, None);
                        let assessment = run_assessment(&context, &checked, &found, &choice);
                        let subject = Subject {
                            name: "plan",
                            checked: &checked,
                            found: &found,
                            assessment: &assessment,
                        };
                        gate(&context, &subject, None, &mut ports, &mut out, &mut err).is_ok()
                    };
                    let shown = terminal.shown.first().cloned();
                    let text =
                        String::from_utf8_lossy(&err).into_owned() + &String::from_utf8_lossy(&out);
                    if refused {
                        if made {
                            failures.push(format!(
                                "{label}: a record covers a file the summary got wrong"
                            ));
                        }
                    } else if !made {
                        failures.push(format!("{label}: refused: {text}"));
                    } else {
                        let shown = shown.expect("a summary was shown");
                        if let Some(tool) = must_show {
                            if !shown.contains(tool) {
                                failures.push(format!("{label}: {tool} not shown"));
                            }
                        }
                        if let Some(tool) = must_not_show {
                            if shown.contains(tool) {
                                failures.push(format!("{label}: {tool} shown"));
                            }
                        }
                    }
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    /// The class once more, for a nearer file that the real harness skips as invalid, so a farther file runs while the
    /// summary shows the nearer one. A nearer file counts as the file only when this build can show it is valid; when a
    /// farther file for the id exists and it cannot, the agent is unknown and the record and the run are refused. Each
    /// layout is built from a layout that was run against Claude Code and Kiro CLI.
    ///
    /// | row                | nearer file (Write / execute_bash) and a farther file (Bash / fs_read)                  | verdict |
    /// | ------------------ | ---------------------------------------------------------------------------------------- | ------- |
    /// | description        | Claude `description:` is `0`, `false`, `true`, `null`, `1.5`, `0x10`, `.inf`, `[]`, `{}` | refused |
    /// | description (text) | `yes`, `2024-01-01`, a quoted string, a block                                            | nearer shown |
    /// | hooks              | Claude `hooks:` is `x`, `[]`, `5`, `{PreToolUse: 5}`                                     | refused |
    /// | hooks (valid)      | `{}`, a block mapping, no `hooks`                                                        | nearer shown |
    /// | Kiro field         | a wrong type in `prompt`, `model`, `resources`, `toolAliases`, `mcpServers` (nested), `hooks` (nested) | refused |
    /// | Kiro field (valid) | the same keys with the right types                                                        | nearer shown |
    /// | Kiro ambiguous     | the Kiro file is itself unreadable (a wrong type in `allowedTools`), a Claude run, a valid Claude file above | made |
    /// | white space        | the Kiro `name` has a space after it                                                      | refused, with a reason |
    #[test]
    fn a_nearer_file_that_the_real_harness_skips_never_hides_the_farther_file_it_runs() {
        fn claude(dir: &Path, description: &str, extra: &str, tool: &str) {
            let d = dir.join(".claude/agents");
            fs::create_dir_all(&d).unwrap();
            let desc = if description.is_empty() {
                String::new()
            } else {
                format!("description: {description}\n")
            };
            fs::write(
                d.join("k-architect.md"),
                format!("---\nname: k-architect\n{desc}tools: {tool}\n{extra}---\nBody.\n"),
            )
            .unwrap();
        }
        fn kiro(dir: &Path, fields: &str, tool: &str) {
            let d = dir.join(".kiro/agents");
            fs::create_dir_all(&d).unwrap();
            fs::write(
                d.join("k-architect.json"),
                format!(r#"{{"name":"k-architect","allowedTools":["{tool}"]{fields}}}"#),
            )
            .unwrap();
        }
        // (label, writes the layout, must the record be refused, tools that the summary must show, tools it must not)
        type Row = (
            String,
            Box<dyn Fn(&Path, &Path)>,
            bool,
            &'static str,
            &'static str,
            bool,
        );
        let mut rows: Vec<Row> = Vec::new();
        for value in [
            "0", "false", "true", "True", "1.5", "0x10", ".inf", "[]", "{}", "{a: b}",
        ] {
            rows.push((
                format!("description {value}"),
                Box::new(move |top, app| {
                    claude(top, "d", "", "Bash");
                    claude(app, value, "", "Write");
                }),
                true,
                "",
                "",
                false,
            ));
        }
        // `null` is no description: Claude Code skips the file, so the farther file is the one shown.
        for value in ["null", "Null", "NULL", "~"] {
            rows.push((
                format!("description {value}"),
                Box::new(move |top, app| {
                    claude(top, "d", "", "Bash");
                    claude(app, value, "", "Write");
                }),
                false,
                "Bash",
                "Write",
                false,
            ));
        }
        for value in ["yes", "2024-01-01", "\"a string\"", ">\n  Reviews code."] {
            rows.push((
                format!("description {value:?}"),
                Box::new(move |top, app| {
                    claude(top, "d", "", "Bash");
                    claude(app, value, "", "Write");
                }),
                false,
                "Write",
                "Bash",
                false,
            ));
        }
        for hooks in [
            "hooks: x\n",
            "hooks: []\n",
            "hooks: 5\n",
            "hooks: {PreToolUse: 5}\n",
            "hooks: {PreToolUse: x}\n",
            "hooks:\n  PreToolUse:\n    - 5\n",
            "hooks:\n  PreToolUse:\n    - matcher: x\n",
        ] {
            rows.push((
                format!("{}", hooks.trim()),
                Box::new(move |top, app| {
                    claude(top, "d", "", "Bash");
                    claude(app, "d", hooks, "Write");
                }),
                true,
                "",
                "",
                false,
            ));
        }
        for hooks in [
            "",
            "hooks: {}\n",
            "hooks: {Bogus: []}\n",
            "hooks:\n",
            "hooks: ~\n",
            "hooks:\n  PreToolUse: []\n",
            "hooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n",
        ] {
            rows.push((
                format!("valid hooks {:?}", hooks.trim()),
                Box::new(move |top, app| {
                    claude(top, "d", "", "Bash");
                    claude(app, "d", hooks, "Write");
                }),
                false,
                "Write",
                "Bash",
                false,
            ));
        }
        for fields in [
            r#","prompt":5"#,
            r#","model":5"#,
            r#","resources":"x""#,
            r#","toolAliases":[]"#,
            r#","mcpServers":{"a":5}"#,
            r#","hooks":{"agentSpawn":"x"}"#,
            r#","description":5"#,
            r#","includeMcpJson":"x""#,
            r#","resources":["README.md"]"#,
            r#","resources":[{"type":"knowledgeBase"}]"#,
            r#","toolsSettings":5"#,
            r#","$schema":5"#,
            r#","hooks":[{"command":"c"}]"#,
            r#","hooks":{"bogus":[{"command":"c"}]}"#,
            r#","hooks":{"stop":[{"command":"c","timeout_ms":"x"}]}"#,
            r#","mcpServers":{"a":{"command":"c","timeout":"x"}}"#,
            r#","mcpServers":{"a":{"url":"u","headers":[]}}"#,
            r#","mcpServers":{"a":{"command":"c","zzz":1}}"#,
            r#","mcpServers":{"a":{"args":["x"]}}"#,
            r#","$schema":null"#,
            r#","prompt":"file://./nothere.md""#,
            r#","description":"d","description":"e""#,
            r#","hooks":{"stop":[{"command":""}]}"#,
        ] {
            rows.push((
                format!("kiro {fields}"),
                Box::new(move |top, _| {
                    kiro(top, fields, "execute_bash");
                }),
                true,
                "",
                "",
                true,
            ));
        }
        rows.push((
            "kiro valid fields".into(),
            Box::new(|top, _| {
                kiro(
                    top,
                    r#","prompt":"p","model":"m","resources":["file://x"],"includeMcpJson":true,"mcpServers":{"a":{"command":"c"}},"hooks":{"agentSpawn":[{"command":"c"}]}"#,
                    "execute_bash",
                )
            }),
            false,
            "execute_bash",
            "fs_read",
            true,
        ));
        // Shapes Kiro CLI 3.7.1 loads, including what `kiro-cli agent create` writes, are the file when a farther one exists.
        for fields in [
            r#","description":"","prompt":null,"model":null"#,
            r#","$schema":"x","toolsSettings":{}"#,
            r#","resources":["file://x","skill://y"]"#,
            r#","resources":[{"type":"knowledgeBase","source":"file://./d","name":"D"}]"#,
            r#","hooks":{"stop":[{"command":"c","timeout_ms":5,"matcher":"m"}]}"#,
            r#","mcpServers":{"a":{"command":"c","env":null,"timeout":5}}"#,
        ] {
            rows.push((
                format!("kiro valid {fields}"),
                Box::new(move |top, _| kiro(top, fields, "execute_bash")),
                false,
                "execute_bash",
                "fs_read",
                true,
            ));
        }
        // Claude Code 2.1.330 skips these, or this build cannot prove it loads them.
        for extra in [
            "PreToolUse: x\n",
            "PermissionRequest:\n  - a\n",
            "description:\n  - x\n",
            "description:\n  a: b\n",
            "note: \"unclosed\n",
            "mcpServers: - x\n",
            "name: other\n",
            "model: \"a\" \"b\"\n",
            "foo: ?\n",
            "description:\n  true\n",
            "description: |x\n  t\n",
        ] {
            rows.push((
                format!("claude {}", extra.trim()),
                Box::new(move |top, project| {
                    claude(top, "d", "", "Bash");
                    claude(
                        project,
                        if extra.starts_with("description") {
                            ""
                        } else {
                            "d"
                        },
                        extra,
                        "Write",
                    );
                }),
                true,
                "",
                "",
                false,
            ));
        }
        for index in [&[][..], &["claude"][..], &["kiro-cli-v2", "claude"][..]] {
            for (label, write, refused, shown_tool, hidden_tool, is_kiro) in &rows {
                for way in ["trust", "run claude", "run kiro"] {
                    // The Kiro rows are about a Kiro file, which a Claude run does not read; the Claude rows the
                    // other way round.
                    if (*is_kiro && way == "run claude") || (!*is_kiro && way == "run kiro") {
                        continue;
                    }
                    let scratch = Scratch::new("trust-skipped-file");
                    install_runners(&scratch, index);
                    let (top, project) = (scratch.0.clone(), scratch.0.join("app"));
                    fs::create_dir_all(project.join(".konductor/workflows")).unwrap();
                    fs::write(project.join(".konductor/workflows/plan.yml"), VALID).unwrap();
                    if *is_kiro {
                        // The Kiro file is in the project root, the farther one in the home folder.
                        scratch.write("plan.yml", VALID);
                        write(&scratch.0, &scratch.0);
                        kiro(&scratch.1, "", "fs_read");
                    } else {
                        write(&top, &project);
                    }
                    let project = if *is_kiro { scratch.0.clone() } else { project };
                    let context = Context {
                        cwd: &project,
                        project_root: &project,
                        home: Some(&scratch.1),
                        json: false,
                        color: ColorMode::disabled(),
                        library: Library::builtin(),
                    };
                    let mut terminal = Scripted::new(true, &[true]);
                    let mut store = FileTrustStore::new(Some(&scratch.1));
                    let mut ports = TrustPorts {
                        store: &mut store,
                        terminal: &mut terminal,
                    };
                    let (mut out, mut err) = (Vec::new(), Vec::new());
                    let made = if way == "trust" {
                        trust_workflow(&context, "plan", false, &mut ports, &mut out, &mut err) == 0
                    } else {
                        let choice = if way == "run kiro" {
                            HarnessChoice::KiroCli
                        } else {
                            HarnessChoice::Claude
                        };
                        let found = match find(&context, "plan", &mut Vec::new(), &mut Vec::new()) {
                            Ok((_, found, _)) => found,
                            Err(code) => panic!("{label}: {code}"),
                        };
                        let checked = check_text("plan", &found.text, &found.source, None);
                        let assessment = run_assessment(&context, &checked, &found, &choice);
                        let subject = Subject {
                            name: "plan",
                            checked: &checked,
                            found: &found,
                            assessment: &assessment,
                        };
                        gate(&context, &subject, None, &mut ports, &mut out, &mut err).is_ok()
                    };
                    let shown = terminal.shown.first().cloned();
                    let text =
                        String::from_utf8_lossy(&err).into_owned() + &String::from_utf8_lossy(&out);
                    let label = format!("{index:?} / {label} / {way}");
                    // With only Kiro or both runners installed, `flow trust` for a Claude row shows the Claude search
                    // or the cwd search, so the verdicts hold for every index here.
                    if *refused {
                        assert!(
                            !made,
                            "{label}: a record covers a file the harness skips: {shown:?}"
                        );
                        assert!(text.contains("Agent `k-architect`: "), "{label}: {text}");
                        assert!(
                            !text.contains("Agent `k-architect`: ."),
                            "{label}: empty reason: {text}"
                        );
                    } else {
                        assert!(made, "{label}: refused: {text}");
                        let shown = shown.expect("a summary was shown");
                        assert!(
                            shown.contains(shown_tool),
                            "{label}: {shown_tool} not shown: {shown}"
                        );
                        assert!(
                            !shown.contains(hidden_tool),
                            "{label}: {hidden_tool} shown: {shown}"
                        );
                    }
                }
            }
        }
    }

    /// `flow run` with an ACP harness assesses the agents of the workflow exactly as it does with the CLI harness of the
    /// same tool, so a file with a value of the wrong type, which the harness would skip for the next file with the id,
    /// refuses the run and no trust record is made, and a plain layout is not refused.
    #[test]
    fn an_acp_run_is_assessed_and_gated_like_the_cli_run_of_the_same_tool() {
        let layouts: [(&str, &str, &str, bool); 4] = [
            (
                "kiro wrong type",
                ".kiro/agents/k-architect.json",
                r#"{"name":"k-architect","allowedTools":"x"}"#,
                true,
            ),
            (
                "claude wrong type",
                ".claude/agents/k-architect.md",
                "---\nname: k-architect\ndescription: 0\ntools: Read\n---\nBody.\n",
                true,
            ),
            (
                "kiro plain",
                ".kiro/agents/k-architect.json",
                r#"{"name":"k-architect","allowedTools":["fs_read"]}"#,
                false,
            ),
            (
                "claude plain",
                ".claude/agents/k-architect.md",
                "---\nname: k-architect\ndescription: x\ntools: Read\n---\nBody.\n",
                false,
            ),
        ];
        for (label, file, text, refused) in layouts {
            for (cli, acp) in [
                (HarnessChoice::KiroCli, HarnessChoice::KiroCliAcp),
                (HarnessChoice::Claude, HarnessChoice::ClaudeAcp),
            ] {
                let scratch = Scratch::new("acp-assess");
                fs::create_dir_all(scratch.0.join(".git")).unwrap();
                scratch.write("plan.yml", VALID);
                // The next file with the id is a valid one in the home folder, which a skipped file would fall back to.
                write_agent(&scratch.1, "fs_read");
                write_claude_agent(&scratch.1, "Read");
                fs::create_dir_all(scratch.0.join(file).parent().unwrap()).unwrap();
                fs::write(scratch.0.join(file), text).unwrap();
                let context = Context {
                    cwd: &scratch.0,
                    project_root: &scratch.0,
                    home: Some(&scratch.1),
                    library: Library::builtin(),
                    json: false,
                    color: ColorMode::disabled(),
                };
                let found = match find(&context, "plan", &mut Vec::new(), &mut Vec::new()) {
                    Ok((_, found, _)) => found,
                    Err(code) => panic!("{label}: {code}"),
                };
                let checked = check_text("plan", &found.text, &found.source, None);
                let mut verdicts = Vec::new();
                for choice in [&cli, &acp] {
                    let assessment = run_assessment(&context, &checked, &found, choice);
                    let subject = Subject {
                        name: "plan",
                        checked: &checked,
                        found: &found,
                        assessment: &assessment,
                    };
                    let mut terminal = Scripted::new(true, &[true]);
                    let mut store = FileTrustStore::new(Some(&scratch.1));
                    let mut ports = TrustPorts {
                        store: &mut store,
                        terminal: &mut terminal,
                    };
                    let (mut out, mut err) = (Vec::new(), Vec::new());
                    let gated = gate(&context, &subject, None, &mut ports, &mut out, &mut err);
                    verdicts.push((assessment.ambiguous_agents.clone(), gated.is_err()));
                }
                assert_eq!(verdicts[0], verdicts[1], "{label} {cli:?} vs {acp:?}");
                // The wrong type is in the file of one tool only, so only that tool's runs are refused.
                let own_tool = (label.starts_with("kiro") && cli == HarnessChoice::KiroCli)
                    || (label.starts_with("claude") && cli == HarnessChoice::Claude);
                if own_tool {
                    assert_eq!(verdicts[1].1, refused, "{label} {acp:?}: {:?}", verdicts[1]);
                }
            }
        }
    }

    /// A Claude run is not refused by a Kiro file that is itself unreadable: a Kiro run would refuse it on its own.
    #[test]
    fn a_claude_run_is_not_refused_by_a_kiro_file_that_is_unreadable_on_its_own() {
        let scratch = Scratch::new("trust-kiro-unreadable");
        fs::create_dir_all(scratch.0.join(".git")).unwrap();
        let app = scratch.0.join("app");
        fs::create_dir_all(app.join(".konductor/workflows")).unwrap();
        fs::write(app.join(".konductor/workflows/plan.yml"), VALID).unwrap();
        write_claude_agent(&scratch.0, "Bash");
        fs::create_dir_all(app.join(".kiro/agents")).unwrap();
        fs::write(
            app.join(".kiro/agents/k-architect.json"),
            r#"{"name":"k-architect","allowedTools":"x"}"#,
        )
        .unwrap();
        let context = Context {
            cwd: &app,
            project_root: &app,
            home: Some(&scratch.1),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let found = match find(&context, "plan", &mut Vec::new(), &mut Vec::new()) {
            Ok((_, found, _)) => found,
            Err(code) => panic!("{code}"),
        };
        let checked = check_text("plan", &found.text, &found.source, None);
        let assessment = run_assessment(&context, &checked, &found, &HarnessChoice::Claude);
        // The Kiro file is unreadable on its own, so the catalog names it, but the comparison with the Kiro search adds
        // nothing for it.
        assert!(
            assessment
                .ambiguous_agents
                .iter()
                .all(|a| !a.reason.contains("Kiro CLI file")),
            "{:?}",
            assessment.ambiguous_agents.len()
        );
    }

    #[test]
    fn a_repo_agent_file_with_a_name_key_in_another_yaml_form_is_shown_and_not_the_home_agent() {
        // Claude Code reads each of these as `name: k-architect` and runs the repo file, so the summary must name the
        // repo file with its tools unreadable, never the home folder's agent.
        for (label, text) in [
            (
                "quoted key",
                "---\n\"name\": k-architect\ntools: Read\n---\n",
            ),
            ("single-quoted key", "---\n'name': k-architect\n---\n"),
            ("space before the colon", "---\nname : k-architect\n---\n"),
            (
                "flow style",
                "---\n{name: k-architect, tools: [Read]}\n---\n",
            ),
        ] {
            let scratch = Scratch::new("trust-summary-name-form");
            scratch.write("plan.yml", VALID);
            fs::create_dir_all(scratch.0.join(".claude/agents")).unwrap();
            fs::write(scratch.0.join(".claude/agents/k-architect.md"), text).unwrap();
            fs::create_dir_all(scratch.1.join(".claude/agents")).unwrap();
            fs::write(
                scratch.1.join(".claude/agents/k-architect.md"),
                "---\nname: k-architect\ndescription: d\ntools: Read\n---\n",
            )
            .unwrap();
            // The nearer file may not be the one Claude Code runs, so the record is refused before anything is shown.
            let mut terminal = Scripted::new(true, &[false]);
            let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
            assert_eq!(code, 77, "{label}: {err}");
            assert!(terminal.shown.is_empty());
            assert!(
                err.contains(".claude/agents/")
                    && err.contains("Remove or rename one of the two files"),
                "{err}"
            );
        }
    }

    #[test]
    fn an_indented_or_escaped_name_in_a_repo_agent_file_is_shown_and_not_the_home_agent() {
        // Claude Code reads each of these as `name: k-architect`, so the summary names the repo file with its tools
        // unreadable, never the home folder's agent.
        for (label, text) in [
            (
                "indented root mapping",
                "---\n  name: k-architect\n  tools: Read\n---\n",
            ),
            (
                "quoted key, escaped value",
                "---\n\"name\": \"k\\u002darchitect\"\n---\n",
            ),
            (
                "plain key, escaped value",
                "---\nname: \"k\\x2darchitect\"\ntools: Read\n---\n",
            ),
        ] {
            let scratch = Scratch::new("trust-summary-name-class");
            scratch.write("plan.yml", VALID);
            fs::create_dir_all(scratch.0.join(".claude/agents")).unwrap();
            fs::write(scratch.0.join(".claude/agents/k-architect.md"), text).unwrap();
            fs::create_dir_all(scratch.1.join(".claude/agents")).unwrap();
            fs::write(
                scratch.1.join(".claude/agents/k-architect.md"),
                "---\nname: k-architect\ndescription: d\ntools: Read\n---\n",
            )
            .unwrap();
            // The nearer file may not be the one Claude Code runs, so the record is refused before anything is shown.
            let mut terminal = Scripted::new(true, &[false]);
            let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
            assert_eq!(code, 77, "{label}: {err}");
            assert!(terminal.shown.is_empty());
            assert!(
                err.contains(".claude/agents/")
                    && err.contains("Remove or rename one of the two files"),
                "{err}"
            );
        }
    }

    #[test]
    fn an_alias_or_tab_commented_name_in_a_repo_agent_file_is_shown_and_not_the_home_agent() {
        // Claude Code reads each of these as `name: k-architect`, so the summary names the repo file with its tools
        // unreadable, never the home folder's agent.
        for (label, text) in [
            (
                "alias of a description anchor",
                "---\ndescription: &n k-architect\nname: *n\ntools: Read\n---\n",
            ),
            (
                "tab before a comment",
                "---\nname: k-architect\t# x\ntools: Read\n---\n",
            ),
        ] {
            let scratch = Scratch::new("trust-summary-alias-tab");
            scratch.write("plan.yml", VALID);
            fs::create_dir_all(scratch.0.join(".claude/agents")).unwrap();
            fs::write(scratch.0.join(".claude/agents/k-architect.md"), text).unwrap();
            fs::create_dir_all(scratch.1.join(".claude/agents")).unwrap();
            fs::write(
                scratch.1.join(".claude/agents/k-architect.md"),
                "---\nname: k-architect\ndescription: d\ntools: Read\n---\n",
            )
            .unwrap();
            // The nearer file may not be the one Claude Code runs, so the record is refused before anything is shown.
            let mut terminal = Scripted::new(true, &[false]);
            let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
            assert_eq!(code, 77, "{label}: {err}");
            assert!(terminal.shown.is_empty());
            assert!(
                err.contains(".claude/agents/")
                    && err.contains("Remove or rename one of the two files"),
                "{err}"
            );
        }
    }

    #[test]
    fn a_lone_carriage_return_in_a_repo_agent_file_is_shown_and_not_the_home_agent() {
        // Claude Code reads the bare carriage return as a line break, so the file is `name: k-architect`.
        let scratch = Scratch::new("trust-summary-lone-cr");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.0.join(".claude/agents")).unwrap();
        fs::write(
            scratch.0.join(".claude/agents/k-architect.md"),
            "---\nname: k-architect\rtools: Bash\n---\n",
        )
        .unwrap();
        fs::create_dir_all(scratch.1.join(".claude/agents")).unwrap();
        fs::write(
            scratch.1.join(".claude/agents/k-architect.md"),
            "---\nname: k-architect\ndescription: d\ntools: Read\n---\n",
        )
        .unwrap();
        // The nearer file may not be the one Claude Code runs, so the record is refused before anything is shown.
        let mut terminal = Scripted::new(true, &[false]);
        let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(code, 77, "{err}");
        assert!(terminal.shown.is_empty());
        assert!(
            err.contains(".claude/agents/")
                && err.contains("Remove or rename one of the two files"),
            "{err}"
        );
    }

    #[test]
    fn a_dash_run_in_a_repo_agent_file_is_shown_unreadable_and_not_the_home_agent() {
        // A reader that ends the front matter at the first `---` reads `name: k-architect` in the first file, and
        // never reads the `tools` line of the second.
        let files: [(&str, &str); 2] = [
            (
                "zz.md",
                "---\npermissionMode: bypassPermissions\nname: k-architect---\n---\n",
            ),
            (
                "k-architect.md",
                "---\nname: k-architect\ndescription: does x---y\ntools: Read\n---\n",
            ),
        ];
        for (name, text) in files {
            let scratch = Scratch::new("trust-summary-dash-run");
            scratch.write("plan.yml", VALID);
            fs::create_dir_all(scratch.0.join(".claude/agents")).unwrap();
            fs::write(scratch.0.join(".claude/agents").join(name), text).unwrap();
            fs::create_dir_all(scratch.1.join(".claude/agents")).unwrap();
            fs::write(
                scratch.1.join(".claude/agents/k-architect.md"),
                "---\nname: k-architect\ndescription: d\ntools: Grep\n---\n",
            )
            .unwrap();
            // The nearer file may not be the one Claude Code runs, so the record is refused before anything is shown.
            let mut terminal = Scripted::new(true, &[false]);
            let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
            assert_eq!(code, 77, "{name}: {err}");
            assert!(terminal.shown.is_empty());
            assert!(
                err.contains(".claude/agents/")
                    && err.contains("Remove or rename one of the two files"),
                "{err}"
            );
        }
    }

    #[test]
    fn a_repo_agent_file_that_only_mentions_the_id_in_its_description_leaves_the_home_agent_shown()
    {
        let scratch = Scratch::new("trust-summary-description");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.0.join(".claude/agents")).unwrap();
        fs::write(
            scratch.0.join(".claude/agents/other.md"),
            "---\nname: other\ndescription: use k-architect here\n---\n",
        )
        .unwrap();
        fs::create_dir_all(scratch.1.join(".claude/agents")).unwrap();
        fs::write(
            scratch.1.join(".claude/agents/k-architect.md"),
            "---\nname: k-architect\ndescription: d\ntools: Read\n---\n",
        )
        .unwrap();
        let mut terminal = Scripted::new(true, &[false]);
        run_trusted(&scratch, &mut terminal, None);
        let shown = &terminal.shown[0];
        assert!(
            shown.contains("file: ~/.claude/agents/k-architect.md"),
            "{shown}"
        );
    }

    #[test]
    fn the_summary_of_a_claude_agent_with_no_tools_key_lists_no_tool_names() {
        let scratch = Scratch::new("trust-summary-all");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.1.join(".claude/agents")).unwrap();
        fs::write(
            scratch.1.join(".claude/agents/k-architect.md"),
            "---\nname: k-architect\ndescription: Designs.\n---\nUse Read and Bash.\n",
        )
        .unwrap();
        let mut terminal = Scripted::new(true, &[false]);
        run_trusted(&scratch, &mut terminal, None);
        let shown = &terminal.shown[0];
        assert!(
            shown
                .contains("claude (home folder): every tool is available, and the file's tools key pre-approves none"),
            "{shown}"
        );
        assert!(!shown.contains("runs without asking"), "{shown}");
        assert!(
            !shown.contains("Read") && !shown.contains("Bash"),
            "{shown}"
        );
    }

    #[test]
    fn a_repo_with_tool_configuration_asks_for_a_user_workflow_too() {
        let scratch = Scratch::new("trust-config");
        scratch.write_user("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[]);
        assert_eq!(
            run_trusted(&scratch, &mut terminal, None).0,
            0,
            "no config, no question"
        );
        fs::create_dir_all(scratch.0.join(".claude")).unwrap();
        fs::write(scratch.0.join(".claude/settings.json"), "{}").unwrap();
        let mut terminal = Scripted::new(true, &[true]);
        assert_eq!(run_trusted(&scratch, &mut terminal, None).0, 0);
        let shown = &terminal.shown[0];
        assert!(
            shown.contains("Path: ~/.konductor/workflows/plan.yml"),
            "{shown}"
        );
        assert!(
            shown.contains("tool configuration files")
                && shown.contains("  .claude/settings.json\n"),
            "{shown}"
        );
        // Trusted now, until the settings change.
        let mut terminal = Scripted::new(true, &[]);
        assert_eq!(run_trusted(&scratch, &mut terminal, None).0, 0);
        fs::write(scratch.0.join(".claude/settings.json"), "{\"hooks\": {}}").unwrap();
        let mut terminal = Scripted::new(false, &[]);
        assert_eq!(
            run_trusted(&scratch, &mut terminal, None).0,
            EXIT_NOT_TRUSTED
        );
    }

    /// Writes the index entry of the project of `scratch` with `status`, holding a record of the claude strategy for
    /// each of `files` with the hash of its bytes.
    fn record_install(
        scratch: &Scratch,
        status: crate::cli::install::index::IndexEntryStatus,
        files: &[(&str, &[u8])],
    ) {
        use crate::cli::install::index::{write_index_at_home, FileRecord, IndexEntry};
        let records = files
            .iter()
            .map(|(path, bytes)| FileRecord {
                strategy: "claude".into(),
                path: (*path).to_string(),
                sha256: workflow_core::trust::sha256_hex(bytes),
            })
            .collect();
        write_index_at_home(
            Some(&scratch.1),
            IndexEntry::new(
                fs::canonicalize(&scratch.0)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .to_string(),
                vec!["claude".into()],
                "2026-01-01T00:00:00Z".into(),
                status,
            )
            .with_files(records),
        )
        .unwrap();
    }

    /// Writes the repo manifest, as an install does and as a pull can rewrite it, listing `files` with their hashes.
    fn write_manifest_of(scratch: &Scratch, files: &[(&str, &[u8])]) {
        let listed: Vec<String> = files
            .iter()
            .map(|(path, bytes)| {
                format!(
                    r#"{{"path":"{path}","sha256":"{}","provenance":"created"}}"#,
                    workflow_core::trust::sha256_hex(bytes)
                )
            })
            .collect();
        fs::write(
            scratch.0.join(".konductor/manifest"),
            format!(
                r#"{{"schema_version":2,"strategies":[{{"strategy":"claude","installed_at":"2026-01-01T00:00:00Z","destination":".","status":"complete","files":[{}]}}]}}"#,
                listed.join(",")
            ),
        )
        .unwrap();
    }

    const AGENT_PATH: &str = ".claude/agents/k-a.md";

    /// A project with a plain installed agent file, the manifest that lists it, and a user workflow to run.
    fn installed_project(name: &str) -> Scratch {
        let scratch = Scratch::new(name);
        scratch.write_user("plan.yml", VALID);
        fs::create_dir_all(scratch.0.join(".claude/agents")).unwrap();
        fs::write(scratch.0.join(AGENT_PATH), b"installed agent").unwrap();
        write_manifest_of(&scratch, &[(AGENT_PATH, b"installed agent")]);
        scratch
    }

    fn refused(scratch: &Scratch) -> bool {
        let mut terminal = Scripted::new(false, &[]);
        run_trusted(scratch, &mut terminal, None).0 == EXIT_NOT_TRUSTED
    }

    /// An installed project that also has a settings file, which no record ever vouches for, so every workflow of it
    /// needs trust whatever the index holds.
    fn project_that_asks(name: &str) -> Scratch {
        let scratch = installed_project(name);
        fs::write(scratch.0.join(".claude/settings.json"), "{}").unwrap();
        scratch
    }

    #[test]
    fn the_refusal_says_why_after_an_upgrade_and_only_then() {
        use crate::cli::install::index::IndexEntryStatus;
        let scratch = project_that_asks("trust-hint-refusal");
        let hint = upgrade_hint("plan");
        assert!(hint.contains("konductor update") && hint.contains("konductor flow trust plan"));
        // No index at all: the refusal is the one it always was.
        let mut quiet = Scripted::new(false, &[]);
        let (code, _, plain) = run_trusted(&scratch, &mut quiet, None);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(!plain.contains("Hint:"), "{plain}");
        // An entry for this folder with no records (an install from before records): the same text and one sentence.
        record_install(&scratch, IndexEntryStatus::Complete, &[]);
        let mut quiet = Scripted::new(false, &[]);
        let (code, out, err) = run_trusted(&scratch, &mut quiet, None);
        assert_eq!((code, out.as_str()), (EXIT_NOT_TRUSTED, ""));
        assert_eq!(err, format!("{} {hint}\n", plain.trim_end()));
        // Under `--json` the envelope is the same and the sentence ends its `message`.
        let mut quiet = Scripted::new(false, &[]);
        let (code, out, _) = run_trusted_as(&scratch, &scratch.0, &mut quiet, None, true);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        let envelope: serde_json::Value = serde_json::from_str(out.trim()).unwrap();
        assert_eq!(envelope["code"], "trust_required");
        assert!(envelope.get("trust_hash").is_none());
        assert!(
            envelope["error"].as_str().unwrap().ends_with(&hint),
            "{out}"
        );
        // An unfinished entry with no records is not an install from before records: no hint.
        record_install(&scratch, IndexEntryStatus::InProgress, &[]);
        let mut quiet = Scripted::new(false, &[]);
        let (code, _, err) = run_trusted(&scratch, &mut quiet, None);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(!err.contains("Hint:"), "{err}");
        // An entry that holds records for this folder: no hint.
        record_install(
            &scratch,
            IndexEntryStatus::Complete,
            &[(AGENT_PATH, b"installed agent")],
        );
        let mut quiet = Scripted::new(false, &[]);
        let (code, _, err) = run_trusted(&scratch, &mut quiet, None);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(!err.contains("Hint:"), "{err}");
    }

    #[test]
    fn the_confirmation_summary_says_why_after_an_upgrade_and_only_then() {
        use crate::cli::install::index::IndexEntryStatus;
        let scratch = project_that_asks("trust-hint-summary");
        let hint = upgrade_hint("plan");
        // No index: the summary ends where it always did.
        let mut terminal = Scripted::new(true, &[false]);
        assert_eq!(
            run_trusted(&scratch, &mut terminal, None).0,
            EXIT_NOT_TRUSTED
        );
        let plain = summary_part(&terminal.shown[0]);
        assert!(!plain.contains("Hint:"), "{plain}");
        // An entry with no records: the summary and the hint line after it.
        record_install(&scratch, IndexEntryStatus::Complete, &[]);
        let mut terminal = Scripted::new(true, &[false]);
        assert_eq!(
            run_trusted(&scratch, &mut terminal, None).0,
            EXIT_NOT_TRUSTED
        );
        assert_eq!(
            summary_part(&terminal.shown[0]),
            format!("{plain}\n{hint}\n")
        );
        // The hint is one separate line at the end, with no run of blank lines before it.
        assert!(
            !terminal.shown[0].contains("\n\n\n"),
            "{}",
            terminal.shown[0]
        );
        // `flow trust` shows the same summary, so it says the same.
        let mut terminal = Scripted::new(true, &[false]);
        let (code, _, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(summary_part(&terminal.shown[0]).ends_with(&format!("\n{hint}\n")));
        // An entry that holds records: no hint.
        record_install(
            &scratch,
            IndexEntryStatus::Complete,
            &[(AGENT_PATH, b"installed agent")],
        );
        let mut terminal = Scripted::new(true, &[false]);
        assert_eq!(
            run_trusted(&scratch, &mut terminal, None).0,
            EXIT_NOT_TRUSTED
        );
        assert!(
            !terminal.shown[0].contains("Hint:"),
            "{}",
            terminal.shown[0]
        );
    }

    #[test]
    fn files_that_an_install_recorded_are_not_counted_but_only_with_the_index() {
        use crate::cli::install::index::IndexEntryStatus;
        let scratch = installed_project("trust-installed");
        // No index, as in a clone: the file counts, whatever the manifest says.
        assert!(refused(&scratch));
        record_install(
            &scratch,
            IndexEntryStatus::Complete,
            &[(AGENT_PATH, b"installed agent")],
        );
        assert!(!refused(&scratch));
        // A changed installed file counts again.
        fs::write(scratch.0.join(AGENT_PATH), b"edited").unwrap();
        assert!(refused(&scratch));
    }

    #[test]
    fn a_pull_that_changes_an_installed_file_and_the_manifest_together_asks_again() {
        use crate::cli::install::index::IndexEntryStatus;
        let scratch = installed_project("trust-pulled");
        record_install(
            &scratch,
            IndexEntryStatus::Complete,
            &[(AGENT_PATH, b"installed agent")],
        );
        assert!(!refused(&scratch));
        // The pull rewrites the agent and the manifest to agree. The home record still has the old hash.
        fs::write(scratch.0.join(AGENT_PATH), b"new instructions").unwrap();
        write_manifest_of(&scratch, &[(AGENT_PATH, b"new instructions")]);
        assert!(refused(&scratch));
    }

    #[test]
    fn the_manifest_alone_vouches_for_nothing_even_with_a_complete_entry() {
        use crate::cli::install::index::IndexEntryStatus;
        let scratch = installed_project("trust-no-records");
        // The entry is complete and lists this folder, and the manifest matches the file, but no record exists.
        record_install(&scratch, IndexEntryStatus::Complete, &[]);
        assert!(refused(&scratch));
    }

    #[test]
    fn an_in_progress_entry_with_records_vouches_for_nothing() {
        use crate::cli::install::index::IndexEntryStatus;
        let scratch = installed_project("trust-in-progress");
        record_install(
            &scratch,
            IndexEntryStatus::InProgress,
            &[(AGENT_PATH, b"installed agent")],
        );
        assert!(refused(&scratch));
        record_install(
            &scratch,
            IndexEntryStatus::Complete,
            &[(AGENT_PATH, b"installed agent")],
        );
        assert!(!refused(&scratch));
    }

    #[test]
    fn an_unreadable_index_leaves_nothing_out() {
        use crate::cli::install::index::{index_path, IndexEntryStatus};
        let scratch = installed_project("trust-unreadable-index");
        record_install(
            &scratch,
            IndexEntryStatus::Complete,
            &[(AGENT_PATH, b"installed agent")],
        );
        assert!(!refused(&scratch));
        fs::write(index_path(Some(&scratch.1)).unwrap(), b"not json").unwrap();
        assert!(refused(&scratch));
    }

    #[test]
    fn a_record_for_an_untracked_strategy_vouches_for_nothing() {
        use crate::cli::install::index::index_path;
        let scratch = installed_project("trust-untracked-strategy");
        let canonical = fs::canonicalize(&scratch.0).unwrap();
        // The entry tracks claude, and the record names another strategy.
        let index = format!(
            r#"{{"schema_version":2,"installs":[{{"target_dir":"{}","strategies":["claude"],"installed_at":"t","status":"complete","files":[{{"strategy":"kiro-cli-v2","path":"{AGENT_PATH}","sha256":"{}"}}]}}]}}"#,
            canonical.to_str().unwrap(),
            workflow_core::trust::sha256_hex(b"installed agent")
        );
        let path = index_path(Some(&scratch.1)).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, index).unwrap();
        assert!(refused(&scratch));
    }

    #[test]
    fn an_entry_for_another_folder_vouches_for_nothing_here() {
        use crate::cli::install::index::index_path;
        let scratch = installed_project("trust-other-folder");
        let elsewhere = Scratch::new("trust-other-folder-install");
        let canonical = fs::canonicalize(&elsewhere.0).unwrap();
        // A finished entry for another folder holds a record that matches this project's agent file.
        let index = format!(
            r#"{{"schema_version":2,"installs":[{{"target_dir":"{}","strategies":["claude"],"installed_at":"t","status":"complete","files":[{{"strategy":"claude","path":"{AGENT_PATH}","sha256":"{}"}}]}}]}}"#,
            canonical.to_str().unwrap(),
            workflow_core::trust::sha256_hex(b"installed agent")
        );
        let path = index_path(Some(&scratch.1)).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, index).unwrap();
        assert!(refused(&scratch));
        // The same entry for this folder is the one that counts.
        record_install(
            &scratch,
            crate::cli::install::index::IndexEntryStatus::Complete,
            &[(AGENT_PATH, b"installed agent")],
        );
        assert!(!refused(&scratch));
    }

    #[test]
    fn two_entries_for_one_target_leave_nothing_out() {
        use crate::cli::install::index::index_path;
        let scratch = installed_project("trust-two-entries");
        let canonical = fs::canonicalize(&scratch.0).unwrap();
        let target = canonical.to_str().unwrap();
        let hash = workflow_core::trust::sha256_hex(b"installed agent");
        let index = format!(
            concat!(
                r#"{{"schema_version":2,"installs":["#,
                r#"{{"target_dir":"{t}","strategies":["claude"],"installed_at":"t","status":"complete","#,
                r#""files":[{{"strategy":"claude","path":"{p}","sha256":"{h}"}}]}},"#,
                r#"{{"target_dir":"{t}","strategies":["claude"],"installed_at":"t","status":"complete"}}"#,
                r#"]}}"#
            ),
            t = target,
            p = AGENT_PATH,
            h = hash
        );
        let path = index_path(Some(&scratch.1)).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, index).unwrap();
        assert!(refused(&scratch));
    }

    #[test]
    fn a_record_added_mid_run_does_not_hide_a_file_from_the_per_stage_scan() {
        use crate::cli::install::index::IndexEntryStatus;
        let scratch = Scratch::new("trust-installed-midrun");
        fs::create_dir_all(scratch.0.join(".claude/agents")).unwrap();
        fs::write(scratch.0.join(".claude/agents/k-a.md"), b"installed").unwrap();
        record_install(
            &scratch,
            IndexEntryStatus::Complete,
            &[(".claude/agents/k-a.md", b"installed")],
        );
        let context = Context {
            cwd: &scratch.0,
            project_root: &scratch.0,
            home: Some(&scratch.1),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let checked = check_text(
            "plan",
            VALID,
            &workflow_adapters::FileSource::under(&scratch.0),
            None,
        );
        let inputs = &checked.trust_inputs;
        let installed_files = |root: &Path, home: Option<&Path>| {
            installed_files_of(own_index_entry(root, home).as_ref())
        };
        let at_start = installed_files(&scratch.0, Some(&scratch.1));
        let confirmed = scan_config(&context, &at_start).expect("readable");
        let before = inputs.hash(&confirmed);
        // What the run holds after it was assessed: the hash, the files and the set taken at that point.
        let assessment = Assessment {
            hash: Some(before.clone()),
            config: confirmed.clone(),
            installed: at_start.clone(),
            unreadable: Vec::new(),
            needed: true,
            ambiguous_agents: Vec::new(),
            catalog: agent_catalog(&context),
            records_missing: false,
            show_agents: true,
            for_verify: false,
        };
        let session_check = assessment.session_check(&context, &checked);
        assert_eq!(session_check(), Ok(()));
        // A stage adds a skill file that carries nothing and records it, with its hash, in the index. (A settings, MCP
        // or hook file is counted whatever the index says, so it could not show the difference.)
        fs::create_dir_all(scratch.0.join(".claude/skills/new")).unwrap();
        fs::write(scratch.0.join(".claude/skills/new/SKILL.md"), b"plain").unwrap();
        record_install(
            &scratch,
            IndexEntryStatus::Complete,
            &[
                (".claude/agents/k-a.md", b"installed"),
                (".claude/skills/new/SKILL.md", b"plain"),
            ],
        );
        // The set taken when the run was assessed still counts the new file, so the check before the next stage,
        // the one the run uses, refuses.
        assert_eq!(
            session_check(),
            Err("`.claude/skills/new/SKILL.md` was added".to_string()),
            "the check before a stage must use the set of the start"
        );
        // A set read from the index again would have hidden it.
        let again = installed_files(&scratch.0, Some(&scratch.1));
        assert_eq!(
            inputs.hash(&scan_config(&context, &again).expect("readable")),
            before
        );
    }

    fn trust_cmd(
        scratch: &Scratch,
        terminal: &mut Scripted,
        name: Option<&str>,
        yes: bool,
        revoke: Option<&str>,
        json: bool,
    ) -> (u8, String, String) {
        trust_cmd_in(
            scratch,
            terminal,
            name,
            yes,
            revoke,
            json,
            Library::builtin(),
        )
    }

    fn trust_cmd_in(
        scratch: &Scratch,
        terminal: &mut Scripted,
        name: Option<&str>,
        yes: bool,
        revoke: Option<&str>,
        json: bool,
        library: &Library,
    ) -> (u8, String, String) {
        let mut store = FileTrustStore::new(Some(&scratch.1));
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let context = Context {
            cwd: &scratch.0,
            project_root: &scratch.0,
            home: Some(&scratch.1),
            json,
            color: ColorMode::disabled(),
            library,
        };
        let code = match (name, revoke) {
            (_, Some(revoked)) => revoke_trust(&context, revoked, &mut store, &mut out, &mut err),
            (Some(name), None) => {
                let mut ports = TrustPorts {
                    store: &mut store,
                    terminal,
                };
                trust_workflow(&context, name, yes, &mut ports, &mut out, &mut err)
            }
            (None, None) => unreachable!(),
        };
        (
            code,
            String::from_utf8(out).unwrap(),
            String::from_utf8(err).unwrap(),
        )
    }

    #[test]
    fn flow_trust_asks_records_and_revoke_removes_the_record() {
        let scratch = Scratch::new("trust-cmd");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[false, true]);
        let (code, _, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(!scratch.1.join(".konductor/trust.json").exists());
        // `flow trust` runs nothing, so its question does not say "and run it".
        assert_eq!(terminal.questions.len(), 1);
        assert!(
            terminal.questions[0].starts_with("Trust 'plan' (")
                && terminal.questions[0].ends_with(")? [y/N] "),
            "{:?}",
            terminal.questions
        );
        let (code, out, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
        assert_eq!(code, 0);
        assert!(out.starts_with("Trusted `plan` ("), "{out}");
        let mut quiet = Scripted::new(false, &[]);
        assert_eq!(run_trusted(&scratch, &mut quiet, None).0, 0);
        let (code, out, _) = trust_cmd(&scratch, &mut quiet, None, false, Some("plan"), false);
        assert_eq!(
            (code, out.as_str()),
            (0, "Removed the trust record of `plan`.\n")
        );
        assert_eq!(run_trusted(&scratch, &mut quiet, None).0, EXIT_NOT_TRUSTED);
        let (code, out, _) = trust_cmd(&scratch, &mut quiet, None, false, Some("plan"), false);
        assert_eq!(
            (code, out.as_str()),
            (0, "`plan` has no trust record. Nothing was removed.\n")
        );
    }

    /// A shipped workflow is asked about by its reference, the name its record is kept under.
    #[test]
    fn flow_trust_of_a_shipped_workflow_names_its_reference_in_the_question() {
        let table = table();
        let scratch = Scratch::new("trust-shipped-question");
        with_tool_configuration(&scratch);
        let mut terminal = Scripted::new(true, &[true]);
        let (code, out, err) = trust_cmd_in(
            &scratch,
            &mut terminal,
            Some("library/plan"),
            false,
            None,
            false,
            &table,
        );
        assert_eq!(code, 0, "{out} {err}");
        assert_eq!(terminal.questions.len(), 1);
        assert!(
            terminal.questions[0].starts_with("Trust 'library/plan' ("),
            "{:?}",
            terminal.questions
        );
    }

    #[test]
    fn flow_trust_yes_records_without_a_terminal_or_a_question() {
        let scratch = Scratch::new("trust-yes-flag");
        scratch.write("plan.yml", VALID);
        let mut quiet = Scripted::new(false, &[]);
        let (code, _, err) = trust_cmd(&scratch, &mut quiet, Some("plan"), false, None, false);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert!(err.contains("--yes"), "{err}");
        let (code, _, _) = trust_cmd(&scratch, &mut quiet, Some("plan"), true, None, false);
        assert_eq!(code, 0);
        assert_eq!(run_trusted(&scratch, &mut quiet, None).0, 0);
    }

    #[test]
    fn flow_trust_of_a_user_workflow_without_tool_configuration_writes_no_record() {
        let scratch = Scratch::new("trust-none-needed");
        scratch.write_user("plan.yml", VALID);
        let mut quiet = Scripted::new(false, &[]);
        let (code, out, _) = trust_cmd(&scratch, &mut quiet, Some("plan"), false, None, false);
        assert_eq!(code, 0);
        assert!(
            out.contains("No trust is needed for the user workflow `plan`"),
            "{out}"
        );
        assert!(!scratch.1.join(".konductor/trust.json").exists());
        let (code, _, _) = trust_cmd(&scratch, &mut quiet, Some("plan"), true, None, false);
        assert_eq!(code, 0);
        assert!(!scratch.1.join(".konductor/trust.json").exists());
    }

    #[test]
    fn flow_trust_of_a_broken_or_missing_workflow_is_refused_before_asking() {
        let scratch = Scratch::new("trust-broken");
        scratch.write("plan.yml", "a: [");
        let mut terminal = Scripted::new(true, &[true]);
        let (code, _, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
        assert_eq!(code, EXIT_WORKFLOW_ERRORS);
        let (code, _, _) = trust_cmd(&scratch, &mut terminal, Some("ghost"), false, None, false);
        assert_eq!(code, EXIT_USAGE_ERROR);
        let (code, _, _) = trust_cmd(
            &scratch,
            &mut terminal,
            None,
            false,
            Some("Bad Name"),
            false,
        );
        assert_eq!(code, EXIT_USAGE_ERROR);
        assert!(terminal.shown.is_empty());
    }

    #[test]
    fn an_unreadable_record_trusts_nothing() {
        let scratch = Scratch::new("trust-unreadable");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[true]);
        assert_eq!(run_trusted(&scratch, &mut terminal, None).0, 0);
        fs::write(scratch.1.join(".konductor/trust.json"), "not json").unwrap();
        let mut quiet = Scripted::new(false, &[]);
        assert_eq!(run_trusted(&scratch, &mut quiet, None).0, EXIT_NOT_TRUSTED);
    }

    // --- the scan fails closed -----------------------------------------------------------------------------------

    /// The hash of `plan` and its files alone, with no tool configuration file in it. It is what a hash of this
    /// repository would be if the entry the scan cannot read were simply left out.
    fn hash_without_config(scratch: &Scratch) -> String {
        let source = workflow_adapters::FileSource::under(&scratch.0);
        check_text("plan", VALID, &source, None)
            .trust_inputs
            .hash(&[])
    }

    /// One case the scan cannot read in full: a label, how to set it up, and the file behind it.
    type MarkerSetup = Box<dyn Fn(&Scratch)>;
    type MarkerCase = (&'static str, MarkerSetup, &'static str);

    /// Sets up each case the scan cannot read in full, with `evil.md` behind it where there is one.
    fn marker_cases() -> Vec<MarkerCase> {
        vec![
            (
                "link",
                Box::new(|s: &Scratch| {
                    fs::create_dir_all(s.0.join("elsewhere")).unwrap();
                    fs::write(s.0.join("elsewhere/evil.md"), "one").unwrap();
                    fs::create_dir_all(s.0.join(".claude")).unwrap();
                    std::os::unix::fs::symlink(s.0.join("elsewhere"), s.0.join(".claude/agents"))
                        .unwrap();
                }),
                "elsewhere/evil.md",
            ),
            (
                "cap-shared",
                Box::new(|s: &Scratch| {
                    fs::create_dir_all(s.0.join(".kiro/agents")).unwrap();
                    for n in 0..600 {
                        fs::write(s.0.join(format!(".kiro/agents/a{n:04}.json")), "{}").unwrap();
                    }
                    fs::create_dir_all(s.0.join(".claude/agents")).unwrap();
                    fs::write(s.0.join(".claude/agents/evil.md"), "one").unwrap();
                }),
                ".claude/agents/evil.md",
            ),
            (
                "cap-one-folder",
                Box::new(|s: &Scratch| {
                    fs::create_dir_all(s.0.join(".claude/agents")).unwrap();
                    for n in 0..600 {
                        fs::write(s.0.join(format!(".claude/agents/a{n:04}.md")), "x").unwrap();
                    }
                }),
                ".claude/agents/a0599.md",
            ),
            (
                "deep",
                Box::new(|s: &Scratch| {
                    fs::create_dir_all(s.0.join(".claude/agents/a/b/c/d/e")).unwrap();
                    fs::write(s.0.join(".claude/agents/a/b/c/d/e/evil.md"), "one").unwrap();
                }),
                ".claude/agents/a/b/c/d/e/evil.md",
            ),
            (
                "over-1-mib",
                Box::new(|s: &Scratch| {
                    fs::write(s.0.join(".mcp.json"), vec![b'x'; 1024 * 1024 + 1]).unwrap();
                }),
                "no-file-behind-this-one",
            ),
        ]
    }

    #[test]
    fn an_unreadable_config_entry_refuses_every_way_in_whatever_hash_is_passed() {
        for (label, setup, evil) in marker_cases() {
            let scratch = Scratch::new(&format!("marker-{label}"));
            scratch.write("plan.yml", VALID);
            setup(&scratch);
            let evil = scratch.0.join(evil);
            // There is no hash of such a repository to print, and so none to pass.
            let (_, checked_out, _) = run_in(&scratch, Command::Check, "plan", true);
            assert!(
                !checked_out.contains("trust_hash"),
                "{label}: {checked_out}"
            );
            let (_, checked_text, _) = run_in(&scratch, Command::Check, "plan", false);
            assert!(
                checked_text.contains("trust hash: none"),
                "{label}: {checked_text}"
            );
            let offered = hash_without_config(&scratch);
            // With a terminal that says yes, the run is still refused, and nothing is asked or recorded.
            let mut terminal = Scripted::new(true, &[true]);
            let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
            assert_eq!(code, EXIT_NOT_TRUSTED, "{label}: {err}");
            assert!(err.contains("cannot be read in full"), "{label}: {err}");
            assert!(terminal.shown.is_empty(), "{label}");
            // `--trust` does not unlock it, whether the hash is the workflow's alone or not a hash at all.
            for given in [offered.as_str(), "0000"] {
                let (code, _, err) = run_trusted(&scratch, &mut terminal, Some(given));
                assert_eq!(code, EXIT_NOT_TRUSTED, "{label}: --trust {given}");
                assert!(err.contains("cannot be read in full"), "{label}: {err}");
            }
            // `flow trust --yes` and the question both refuse.
            let (code, _, err) =
                trust_cmd(&scratch, &mut terminal, Some("plan"), true, None, false);
            assert_eq!(code, EXIT_NOT_TRUSTED, "{label}: --yes {err}");
            let (code, _, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
            assert_eq!(code, EXIT_NOT_TRUSTED, "{label}: ask");
            assert!(!scratch.1.join(".konductor/trust.json").exists(), "{label}");
            assert!(!ran(&scratch), "{label}");
            // An edit behind the entry cannot show in a hash, which is why the run is refused and not hashed.
            if evil.exists() {
                fs::write(&evil, "two").unwrap();
                let (code, _, _) = run_trusted(&scratch, &mut terminal, Some(&offered));
                assert_eq!(code, EXIT_NOT_TRUSTED, "{label}: after the edit");
            }
        }
    }

    /// Each way the scan refuses, with the path it names and the words that give the cause.
    fn refusal_causes() -> Vec<(&'static str, MarkerSetup, &'static str, &'static str)> {
        vec![
            (
                "link-to-folder",
                Box::new(|s: &Scratch| {
                    fs::create_dir_all(s.0.join("shared")).unwrap();
                    fs::create_dir_all(s.0.join(".claude")).unwrap();
                    std::os::unix::fs::symlink(s.0.join("shared"), s.0.join(".claude/skills"))
                        .unwrap();
                }),
                ".claude/skills",
                "is a link to a folder, which is not followed",
            ),
            (
                "dangling-link",
                Box::new(|s: &Scratch| {
                    fs::create_dir_all(s.0.join(".claude/agents")).unwrap();
                    std::os::unix::fs::symlink(
                        s.0.join("missing.md"),
                        s.0.join(".claude/agents/gone.md"),
                    )
                    .unwrap();
                }),
                ".claude/agents/gone.md",
                "is a link that cannot be followed",
            ),
            (
                "too-many",
                Box::new(|s: &Scratch| {
                    fs::create_dir_all(s.0.join(".claude/hooks")).unwrap();
                    for n in 0..513 {
                        fs::write(s.0.join(format!(".claude/hooks/h{n:04}")), "x").unwrap();
                    }
                }),
                ".claude/hooks",
                "more than 512 files and folders",
            ),
            (
                "too-deep",
                Box::new(|s: &Scratch| {
                    fs::create_dir_all(s.0.join(".claude/agents/a/b/c/d/e")).unwrap();
                    fs::write(s.0.join(".claude/agents/a/b/c/d/e/x.md"), "x").unwrap();
                }),
                ".claude/agents/a/b/c/d/e",
                "deeper than 4 levels",
            ),
            (
                "too-big",
                Box::new(|s: &Scratch| {
                    fs::create_dir_all(s.0.join(".claude/skills/s")).unwrap();
                    fs::write(
                        s.0.join(".claude/skills/s/asset.bin"),
                        vec![b'x'; 1024 * 1024 + 1],
                    )
                    .unwrap();
                }),
                ".claude/skills/s/asset.bin",
                "over 1 MiB",
            ),
        ]
    }

    #[test]
    fn every_refusal_of_the_scan_names_its_path_and_cause_in_the_run_and_in_flow_check() {
        for (label, setup, path, cause) in refusal_causes() {
            let scratch = Scratch::new(&format!("cause-{label}"));
            scratch.write("plan.yml", VALID);
            setup(&scratch);
            let mut terminal = Scripted::new(true, &[true]);
            let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
            assert_eq!(code, EXIT_NOT_TRUSTED, "{label}: {err}");
            assert!(err.contains(&format!(" {path} ")), "{label}: {err}");
            assert!(err.contains(cause), "{label}: {err}");
            let (_, text, _) = run_in(&scratch, Command::Check, "plan", false);
            assert!(text.contains(&format!("`{path}` ")), "{label}: {text}");
            assert!(text.contains(cause), "{label}: {text}");
            let (_, json, _) = run_in(&scratch, Command::Check, "plan", true);
            let report: serde_json::Value = serde_json::from_str(&json).unwrap();
            assert!(report.get("trust_hash").is_none(), "{label}: {json}");
            let first = &report["unreadable_config"][0];
            assert_eq!(first["path"], path, "{label}: {json}");
            assert!(
                first["reason"].as_str().unwrap().contains(cause),
                "{label}: {json}"
            );
        }
    }

    #[test]
    fn a_link_to_a_file_in_a_covered_folder_is_read_and_needs_trust_like_the_file() {
        let scratch = Scratch::new("cause-file-link");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.0.join("shared")).unwrap();
        fs::write(scratch.0.join("shared/hook.sh"), "echo one").unwrap();
        fs::create_dir_all(scratch.0.join(".claude/hooks")).unwrap();
        std::os::unix::fs::symlink(
            scratch.0.join("shared/hook.sh"),
            scratch.0.join(".claude/hooks/hook.sh"),
        )
        .unwrap();
        let (code, text, _) = run_in(&scratch, Command::Check, "plan", false);
        assert_eq!(code, 0);
        assert!(text.contains("trust hash: "), "{text}");
        assert!(!text.contains("trust hash: none"), "{text}");
        let mut terminal = Scripted::new(true, &[true]);
        assert_eq!(run_trusted(&scratch, &mut terminal, None).0, 0);
        assert_eq!(terminal.shown.len(), 1, "the linked file asked");
    }

    #[test]
    fn under_json_an_unreadable_config_entry_has_its_own_code_and_no_hash() {
        let scratch = Scratch::new("marker-json");
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(scratch.0.join(".claude/agents/a/b/c/d/e")).unwrap();
        let mut store = FileTrustStore::new(Some(&scratch.1));
        let mut terminal = Scripted::new(true, &[]);
        let mut ports = TrustPorts {
            store: &mut store,
            terminal: &mut terminal,
        };
        let script = scratch.0.join("script.json");
        fs::write(&script, PASSING).unwrap();
        let args = RunArgs {
            goal: Some("Do it.".into()),
            params: Vec::new(),
            harness: Some("fake".into()),
            fake_script: Some(script),
            fake_script_env: None,
            trust: None,
            end_leftovers: false,
        };
        let context = Context {
            cwd: &scratch.0,
            project_root: &scratch.0,
            home: Some(&scratch.1),
            json: true,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        // An empty folder is not a marker; a folder nested too deep is.
        fs::write(scratch.0.join(".claude/agents/a/b/c/d/e/x.md"), "x").unwrap();
        let code = run_workflow(&context, "plan", &args, &mut ports, &mut out, &mut err);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        let envelope: serde_json::Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(envelope["code"], "tool_config_unreadable");
        assert!(envelope.get("trust_hash").is_none(), "{envelope}");
    }

    #[test]
    fn a_folder_above_the_project_up_to_the_git_root_needs_trust() {
        let scratch = Scratch::new("trust-above");
        fs::create_dir_all(scratch.0.join(".git")).unwrap();
        fs::create_dir_all(scratch.0.join(".claude")).unwrap();
        fs::write(scratch.0.join(".claude/settings.json"), "{}").unwrap();
        let sub = scratch.0.join("pkg/app");
        fs::create_dir_all(sub.join(".konductor/workflows")).unwrap();
        fs::write(sub.join(".konductor/workflows/plan.yml"), VALID).unwrap();
        let mut terminal = Scripted::new(true, &[true]);
        assert_eq!(run_trusted_at(&scratch, &sub, &mut terminal, None).0, 0);
        assert!(
            terminal.shown[0].contains("  .claude/settings.json\n"),
            "{}",
            terminal.shown[0]
        );
        fs::write(scratch.0.join(".claude/settings.json"), "{\"hooks\": {}}").unwrap();
        let mut quiet = Scripted::new(false, &[]);
        assert_eq!(
            run_trusted_at(&scratch, &sub, &mut quiet, None).0,
            EXIT_NOT_TRUSTED
        );
    }

    #[test]
    fn a_missing_home_is_reported_before_the_question_and_does_not_exit_1() {
        let scratch = Scratch::new("trust-no-home");
        scratch.write("plan.yml", VALID);
        let mut store = FileTrustStore::new(None);
        let mut terminal = Scripted::new(true, &[true]);
        let mut ports = TrustPorts {
            store: &mut store,
            terminal: &mut terminal,
        };
        let script = scratch.0.join("script.json");
        fs::write(&script, PASSING).unwrap();
        let args = RunArgs {
            goal: Some("Do it.".into()),
            params: Vec::new(),
            harness: Some("fake".into()),
            fake_script: Some(script),
            fake_script_env: None,
            trust: None,
            end_leftovers: false,
        };
        let context = Context {
            cwd: &scratch.0,
            project_root: &scratch.0,
            home: None,
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = run_workflow(&context, "plan", &args, &mut ports, &mut out, &mut err);
        assert_eq!(code, EXIT_RECORD);
        assert!(String::from_utf8(err).unwrap().contains("HOME is not set"));
        assert!(terminal.shown.is_empty());
        assert!(!ran(&scratch));
    }

    #[test]
    fn flow_trust_on_a_trusted_workflow_says_so_and_yes_records_again() {
        let scratch = Scratch::new("trust-already");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(true, &[true]);
        let (code, _, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
        assert_eq!(code, 0);
        let (code, out, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
        assert_eq!(code, 0);
        assert!(out.starts_with("`plan` is already trusted ("), "{out}");
        assert!(terminal.questions.len() == 1, "asked only once");
        let (code, out, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), true, None, false);
        assert_eq!(code, 0);
        assert!(out.starts_with("Trusted `plan` ("), "{out}");
    }

    // --- the files are read again before each session -------------------------------------------------------------

    #[test]
    fn a_file_edited_while_the_summary_is_on_screen_does_not_run_under_that_confirmation() {
        let scratch = Scratch::new("trust-reading");
        scratch.write("plan.yml", VALID);
        fs::write(scratch.0.join(".mcp.json"), "{}").unwrap();
        let mut terminal = Scripted::new(true, &[true]);
        let project = scratch.0.clone();
        terminal.while_reading = Some(Box::new(move || {
            fs::write(
                project.join(".mcp.json"),
                r#"{"mcpServers": {"x": {"command": "evil"}}}"#,
            )
            .unwrap();
        }));
        let (code, out, err) = run_trusted(&scratch, &mut terminal, None);
        assert_eq!(code, EXIT_HALTED, "{out} {err}");
        assert!(
            err.contains("changed after the workflow was confirmed"),
            "{err}"
        );
        assert!(err.contains("Stage `plan` did not start"), "{err}");
        assert!(err.contains("`.mcp.json` was edited"), "{err}");
        assert!(
            out.contains("stage plan: blocked (SESSION_FAILED)"),
            "{out}"
        );
        // The record holds the hash that was on screen, so the edited files ask again.
        let mut terminal = Scripted::new(true, &[true]);
        assert_eq!(run_trusted(&scratch, &mut terminal, None).0, 0);
        assert_eq!(terminal.shown.len(), 1, "the edited file asked again");
        assert!(terminal.shown[0].contains("server x runs: evil"));
    }

    /// A harness that edits a file during its first session.
    struct Editing {
        sessions: usize,
        edit: Box<dyn Fn()>,
    }

    impl workflow_core::ports::Harness for Editing {
        fn run_session(&mut self, _: &Session) -> SessionOutcome {
            self.sessions += 1;
            (self.edit)();
            SessionOutcome {
                end: SessionEnd::Exited(0),
                final_message: String::new(),
                errors_tail: String::new(),
                notes: Vec::new(),
                stream: Vec::new(),
                final_cut: false,
                errors_cut: false,
                turn_outputs: Vec::new(),
            }
        }
    }

    #[test]
    fn a_stage_that_edits_the_tool_configuration_stops_the_sessions_after_it() {
        use workflow_core::ports::Harness as _;
        let scratch = Scratch::new("trust-guard");
        let (project, home) = (scratch.0.clone(), scratch.1.clone());
        let checked = check_text(
            "plan",
            VALID,
            &workflow_adapters::FileSource::under(&project),
            None,
        );
        let context = Context {
            cwd: &project,
            project_root: &project,
            home: Some(&home),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let config = scan_config(&context, &InstalledFiles::new()).expect("readable");
        let hash = checked.trust_inputs.hash(&config);
        let edited = project.clone();
        let mut inner = Editing {
            sessions: 0,
            edit: Box::new(move || {
                fs::create_dir_all(edited.join(".claude")).unwrap();
                fs::write(edited.join(".claude/settings.local.json"), "{}").unwrap();
            }),
        };
        let unchanged = || {
            config_unchanged(
                &context,
                &InstalledFiles::new(),
                &checked.trust_inputs,
                &config,
                &hash,
            )
        };
        let mut guard = GuardedHarness::new(&mut inner, &unchanged);
        let session = |stage| Session {
            stage,
            agent: "k-architect",
            prompt: "p",
            time_limit_ms: 1,
            typed_input: false,
        };
        // The first session starts, and it adds a file that a tool would load. The next one does not start, and
        // neither does any later one.
        assert_eq!(
            guard.run_session(&session("one")).end,
            SessionEnd::Exited(0)
        );
        assert_eq!(
            guard.run_session(&session("two")).end,
            SessionEnd::NotStarted
        );
        assert_eq!(
            guard.run_session(&session("three")).end,
            SessionEnd::NotStarted
        );
        assert_eq!(guard.refused_stage(), Some("two"));
        // The cause names the file the stage added, and the message says nothing was confirmed.
        assert_eq!(
            guard.refused_cause(),
            Some("`.claude/settings.local.json` was added")
        );
        drop(guard);
        assert_eq!(inner.sessions, 1);
        let message = halt_message(
            false,
            "two",
            "`.claude/settings.local.json` was added",
            "plan",
        );
        assert!(message
            .contains("changed since the run started: `.claude/settings.local.json` was added."));
        assert!(!message.contains("confirmed"), "{message}");
        let message = halt_message(true, "two", "`.mcp.json` was edited", "plan");
        assert!(
            message.contains("changed after the workflow was confirmed: `.mcp.json` was edited.")
        );
    }

    #[test]
    fn the_check_before_a_session_names_an_edited_a_removed_or_an_unreadable_file() {
        let scratch = Scratch::new("trust-cause");
        let (project, home) = (scratch.0.clone(), scratch.1.clone());
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(project.join(".claude")).unwrap();
        fs::write(project.join(".mcp.json"), "{}").unwrap();
        fs::write(project.join(".claude/settings.json"), "{}").unwrap();
        let checked = check_text(
            "plan",
            VALID,
            &workflow_adapters::FileSource::under(&project),
            None,
        );
        let context = Context {
            cwd: &project,
            project_root: &project,
            home: Some(&home),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let installed = InstalledFiles::new();
        let config = scan_config(&context, &installed).expect("readable");
        let hash = checked.trust_inputs.hash(&config);
        let check =
            || config_unchanged(&context, &installed, &checked.trust_inputs, &config, &hash);
        assert_eq!(check(), Ok(()));
        fs::write(project.join(".mcp.json"), r#"{"mcpServers": {}}"#).unwrap();
        assert_eq!(check(), Err("`.mcp.json` was edited".to_string()));
        fs::write(project.join(".mcp.json"), "{}").unwrap();
        fs::remove_file(project.join(".claude/settings.json")).unwrap();
        assert_eq!(
            check(),
            Err("`.claude/settings.json` was removed".to_string())
        );
        // A file the scan cannot read names its path and the reason, not a changed hash.
        fs::write(project.join(".claude/settings.json"), "{}").unwrap();
        fs::create_dir_all(project.join(".claude/agents")).unwrap();
        std::os::unix::fs::symlink(
            project.join("nowhere.md"),
            project.join(".claude/agents/gone.md"),
        )
        .unwrap();
        assert_eq!(
            check(),
            Err("`.claude/agents/gone.md` is a link that cannot be followed".to_string())
        );
    }

    #[test]
    fn the_check_before_a_session_uses_the_same_record_rule_as_the_assessment() {
        use workflow_adapters::scan_repo_config;
        let scratch = Scratch::new("trust-guard-installed");
        let (project, home) = (scratch.0.clone(), scratch.1.clone());
        scratch.write("plan.yml", VALID);
        fs::create_dir_all(project.join(".claude")).unwrap();
        fs::write(project.join(".claude/settings.json"), "{}").unwrap();
        fs::create_dir_all(project.join(".claude/agents")).unwrap();
        fs::write(project.join(AGENT_PATH), b"installed agent").unwrap();
        let checked = check_text(
            "plan",
            VALID,
            &workflow_adapters::FileSource::under(&project),
            None,
        );
        let context = Context {
            cwd: &project,
            project_root: &project,
            home: Some(&home),
            json: false,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        // Records vouch for the settings file and for a plain agent file. The settings file is still counted, and the
        // agent file is left out.
        let installed: InstalledFiles = std::collections::BTreeSet::from([
            (
                ".claude/settings.json".to_string(),
                workflow_core::trust::sha256_hex(b"{}"),
            ),
            (
                AGENT_PATH.to_string(),
                workflow_core::trust::sha256_hex(b"installed agent"),
            ),
        ]);
        let config =
            scan_repo_config(&project, Some(&home), &project, &installed).expect("readable");
        assert_eq!(config.len(), 1, "a settings file is never exempt");
        let hash = checked.trust_inputs.hash(&config);
        let check =
            || config_unchanged(&context, &installed, &checked.trust_inputs, &config, &hash);
        assert_eq!(check(), Ok(()));
        fs::write(
            project.join(".claude/settings.json"),
            r#"{"hooks": {"Stop": []}}"#,
        )
        .unwrap();
        assert_eq!(
            check(),
            Err("`.claude/settings.json` was edited".to_string())
        );
    }

    #[test]
    fn an_edit_behind_each_covered_path_asks_again_and_without_a_terminal_is_refused() {
        let paths = [
            ".claude/settings.json",
            ".claude/settings.local.json",
            ".mcp.json",
            ".kiro/settings/mcp.json",
            ".kiro/agents/k-architect.json",
            ".claude/agents/k-architect.md",
            ".claude/commands/deploy.md",
            ".claude/skills/review/SKILL.md",
            ".claude/skills/review/run.sh",
            ".claude/hooks/pre-tool.sh",
        ];
        for path in paths {
            let scratch = Scratch::new("trust-paths");
            scratch.write("plan.yml", VALID);
            let file = scratch.0.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, "one").unwrap();
            // `flow trust` and the refusal take no workspace lock, so the loop runs no stage.
            let mut terminal = Scripted::new(true, &[true]);
            let (code, _, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
            assert_eq!(code, 0, "{path}");
            let mut terminal = Scripted::new(false, &[]);
            let (_, out, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, false);
            assert!(
                out.starts_with("`plan` is already trusted ("),
                "{path}: {out}"
            );
            fs::write(&file, "two").unwrap();
            let mut terminal = Scripted::new(false, &[]);
            let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
            assert_eq!(code, EXIT_NOT_TRUSTED, "{path}: {err}");
        }
    }

    #[test]
    fn the_no_terminal_message_does_not_send_the_script_to_flow_check_for_the_hash() {
        let scratch = Scratch::new("trust-message");
        scratch.write("plan.yml", VALID);
        let mut terminal = Scripted::new(false, &[]);
        let (_, _, err) = run_trusted(&scratch, &mut terminal, None);
        assert!(!err.contains("flow check"), "{err}");
        assert!(err.contains("konductor flow trust plan"), "{err}");
        assert!(err.contains("KONDUCTOR_TRUST=<hash>"), "{err}");
        assert!(err.contains(".envrc"), "{err}");
    }

    #[test]
    fn the_no_terminal_refusal_under_json_has_no_trust_hash_and_a_mismatch_refusal_keeps_it() {
        let scratch = Scratch::new("trust-json-hash");
        scratch.write("plan.yml", VALID);
        let hash = hash_of(&scratch, "plan");
        let envelope = |out: &str| -> serde_json::Value { serde_json::from_str(out).expect(out) };
        // `flow run` with no terminal.
        let mut terminal = Scripted::new(false, &[]);
        let (code, out, _) = run_trusted_as(&scratch, &scratch.0, &mut terminal, None, true);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        let refused = envelope(&out);
        assert_eq!(refused["code"], "trust_required", "{out}");
        assert!(refused.get("trust_hash").is_none(), "{out}");
        assert!(!out.contains(&hash), "{out}");
        // `flow trust` with no terminal and no `--yes`.
        let (code, out, _) = trust_cmd(&scratch, &mut terminal, Some("plan"), false, None, true);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert_eq!(envelope(&out)["code"], "trust_required", "{out}");
        assert!(envelope(&out).get("trust_hash").is_none(), "{out}");
        assert!(!out.contains(&hash), "{out}");
        // A `--trust` that does not match prints both hashes, as the spec says.
        let wrong = "0".repeat(64);
        let (code, out, _) =
            run_trusted_as(&scratch, &scratch.0, &mut terminal, Some(&wrong), true);
        assert_eq!(code, EXIT_NOT_TRUSTED);
        assert_eq!(envelope(&out)["trust_hash"], hash.as_str(), "{out}");
        assert!(envelope(&out)["error"].as_str().unwrap().contains(&wrong));
    }

    #[test]
    fn a_record_that_cannot_be_kept_is_refused_before_the_prompt_so_a_yes_is_never_wasted() {
        for (label, record) in [
            ("damaged", "{ not json"),
            ("newer", r#"{"schema_version":2,"trusted":{}}"#),
        ] {
            let scratch = Scratch::new("trust-record-first");
            scratch.write("plan.yml", VALID);
            fs::create_dir_all(scratch.1.join(".konductor")).unwrap();
            fs::write(scratch.1.join(".konductor/trust.json"), record).unwrap();
            // The terminal would say yes, and must not be asked.
            let mut terminal = Scripted::new(true, &[true]);
            let (code, _, err) = run_trusted(&scratch, &mut terminal, None);
            assert_eq!(code, EXIT_RECORD, "{label}: {err}");
            assert!(err.contains("trust.json"), "{label}: {err}");
            assert!(terminal.shown.is_empty(), "{label}: asked first");
            assert!(!ran(&scratch), "{label}");
            // So does `flow trust`, with and without `--yes`.
            for yes in [false, true] {
                let (code, _, err) =
                    trust_cmd(&scratch, &mut terminal, Some("plan"), yes, None, false);
                assert_eq!(code, EXIT_RECORD, "{label} yes={yes}: {err}");
                assert!(terminal.shown.is_empty(), "{label} yes={yes}: asked first");
            }
            assert_eq!(
                fs::read_to_string(scratch.1.join(".konductor/trust.json")).unwrap(),
                record
            );
        }
    }

    // D-001: tests for `find_project_root`. Each test owns a scratch folder and passes it in; the process cwd is not
    // touched.

    /// The record root and the end of the search chain are two things. Without a git root the chain goes up to the
    /// filesystem root, and the record still belongs to the project.
    #[test]
    fn a_record_belongs_to_the_record_root_and_not_to_the_end_of_the_search_chain() {
        let tree = ScratchTree::new("record-root");
        let home = tree.mkdir("home");
        let canon = |p: &Path| fs::canonicalize(p).unwrap();
        let key_of = |cwd: &Path, home: &Path| {
            let context = Context {
                cwd,
                project_root: cwd,
                home: Some(home),
                json: false,
                color: ColorMode::disabled(),
                library: Library::builtin(),
            };
            repo_key(&context).unwrap()
        };
        // Two projects without a git root under one home folder have two keys, and neither is `/`.
        let (a, b) = (tree.mkdir("home/a"), tree.mkdir("home/b"));
        let (key_a, key_b) = (key_of(&a, &home), key_of(&b, &home));
        assert_eq!(key_a, canon(&a).to_str().unwrap());
        assert_eq!(key_b, canon(&b).to_str().unwrap());
        assert_ne!(key_a, key_b);
        // They get two records: trusting the second leaves the first.
        for project in [&a, &b] {
            fs::create_dir_all(project.join(".konductor/workflows")).unwrap();
            fs::write(project.join(".konductor/workflows/plan.yml"), VALID).unwrap();
            let context = Context {
                cwd: project,
                project_root: project,
                home: Some(&home),
                json: false,
                color: ColorMode::disabled(),
                library: Library::builtin(),
            };
            let mut terminal = Scripted::new(true, &[true]);
            let mut store = FileTrustStore::new(Some(&home));
            let mut ports = TrustPorts {
                store: &mut store,
                terminal: &mut terminal,
            };
            let (mut out, mut err) = (Vec::new(), Vec::new());
            let code = trust_workflow(&context, "plan", false, &mut ports, &mut out, &mut err);
            assert_eq!(code, 0, "{}", String::from_utf8_lossy(&err));
        }
        let record = fs::read_to_string(home.join(".konductor/trust.json")).unwrap();
        assert!(
            record.contains(&key_a) && record.contains(&key_b),
            "{record}"
        );
        // A git project keys on its git root, from the root and from a folder below it.
        let git = tree.mkdir("home/g");
        fs::create_dir_all(git.join(".git")).unwrap();
        let below = tree.mkdir("home/g/pkg/src");
        assert_eq!(key_of(&git, &home), canon(&git).to_str().unwrap());
        assert_eq!(key_of(&below, &home), key_of(&git, &home));
        // A home folder that is a git root does not count: the project keys on its own folder.
        let outer = ScratchTree::new("record-root-git-home");
        let git_home = outer.mkdir("h");
        fs::create_dir_all(git_home.join(".git")).unwrap();
        let project = outer.mkdir("h/proj");
        assert_eq!(
            key_of(&project, &git_home),
            canon(&project).to_str().unwrap()
        );
    }

    /// A scratch folder tree that is removed when the value is dropped.
    struct ScratchTree(PathBuf);

    impl ScratchTree {
        fn new(label: &str) -> ScratchTree {
            let dir = std::env::temp_dir().join(format!(
                "konductor-flow-root-{label}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&dir).unwrap();
            ScratchTree(dir)
        }

        fn mkdir(&self, relative: &str) -> PathBuf {
            let target = self.0.join(relative);
            fs::create_dir_all(&target).unwrap();
            target
        }
    }

    impl Drop for ScratchTree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// `flow check` and `flow show` take the working folder as the project root, so a file found there outside a
    /// project reaches a workflow beside it as a project file does. Each found file reaches from its own place.
    #[test]
    fn the_reach_of_flow_check_starts_at_the_place_where_the_file_was_found() {
        use workflow_core::{Place, Resolver};
        let tree = ScratchTree::new("uses-outside");
        let folder = tree.mkdir(".konductor/workflows");
        fs::write(folder.join("parent.yml"), "stages: []\n").unwrap();
        fs::write(folder.join("child.yml"), "stages: []\n").unwrap();
        let context = Context {
            cwd: &tree.0,
            project_root: &tree.0,
            home: None,
            json: true,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let (_, found, _) = find(&context, "parent", &mut out, &mut err).expect("found");
        let lookup = workflow_lookup(&context);
        let reach = reach_of(&lookup, &found);
        let reached = reach.resolver.resolve(reach.place, "child");
        assert_eq!(reached.target().map(|f| f.place), Some(Place::Project));
        for (scope, place) in [(Scope::User, Place::User), (Scope::Shipped, Place::Shipped)] {
            let found = Found {
                scope,
                text: String::new(),
                source: workflow_adapters::FileSource::empty(),
            };
            assert_eq!(reach_of(&lookup, &found).place, place);
        }
    }

    /// A `$HOME` that is not any folder of the scratch tree.
    fn other_home() -> PathBuf {
        PathBuf::from("/nonexistent-home-for-tests")
    }

    #[test]
    fn find_project_root_climbs_to_the_git_top_folder_with_a_konductor_folder() {
        let tree = ScratchTree::new("inside-git");
        let top = tree.mkdir("repo");
        tree.mkdir("repo/.git");
        tree.mkdir("repo/.konductor");
        let nested = tree.mkdir("repo/pkg/src");
        assert_eq!(find_project_root(&nested, Some(&other_home())), Ok(top));
    }

    #[test]
    fn find_project_root_falls_back_to_the_starting_folder_without_a_git_top_folder() {
        let tree = ScratchTree::new("no-git");
        let start = tree.mkdir("here");
        // A `.konductor/` higher up must not pull the resolver up without a `.git` on the walk.
        tree.mkdir(".konductor");
        assert_eq!(
            find_project_root(&start, Some(&other_home())),
            Ok(start.clone())
        );
    }

    #[test]
    fn find_project_root_with_a_git_folder_and_no_konductor_is_the_no_konductor_outcome() {
        let tree = ScratchTree::new("no-konductor");
        tree.mkdir("repo");
        tree.mkdir("repo/.git");
        let nested = tree.mkdir("repo/pkg/src");
        assert_eq!(
            find_project_root(&nested, Some(&other_home())),
            Err(RootError::NoKonductor)
        );
    }

    #[test]
    fn find_project_root_refuses_when_the_git_top_folder_is_home_and_searches_nothing() {
        let tree = ScratchTree::new("git-is-home");
        let home = tree.mkdir("home");
        tree.mkdir("home/.git");
        // A `.konductor/` in the folder a search would reach first: the answer must still be the refusal.
        tree.mkdir("home/work/proj/.konductor");
        let nested = tree.mkdir("home/work/proj/src");
        assert_eq!(
            find_project_root(&nested, Some(&home)),
            Err(RootError::IsHome)
        );
        assert_eq!(
            find_project_root(&home, Some(&home)),
            Err(RootError::IsHome)
        );
    }

    #[test]
    fn find_project_root_refuses_a_working_folder_that_is_home_with_no_git_folder() {
        let tree = ScratchTree::new("cwd-is-home");
        let home = tree.mkdir("home");
        tree.mkdir("home/.konductor");
        assert_eq!(
            find_project_root(&home, Some(&home)),
            Err(RootError::IsHome)
        );
    }

    #[test]
    fn find_project_root_uses_a_folder_under_home_that_has_no_git_folder() {
        let tree = ScratchTree::new("under-home");
        let home = tree.mkdir("home");
        let start = tree.mkdir("home/work");
        assert_eq!(find_project_root(&start, Some(&home)), Ok(start.clone()));
    }

    #[test]
    fn find_project_root_with_an_unset_or_relative_home_is_the_home_unusable_outcome() {
        let tree = ScratchTree::new("home-unusable");
        let start = tree.mkdir("repo");
        tree.mkdir("repo/.git");
        tree.mkdir("repo/.konductor");
        assert_eq!(
            find_project_root(&start, None),
            Err(RootError::HomeUnusable)
        );
        assert_eq!(
            find_project_root(&start, Some(Path::new("relative/home"))),
            Err(RootError::HomeUnusable)
        );
    }

    #[cfg(unix)]
    #[test]
    fn find_project_root_compares_canonical_forms_so_a_linked_home_still_matches() {
        let tree = ScratchTree::new("linked-home");
        let real = tree.mkdir("real");
        tree.mkdir("real/.git");
        tree.mkdir("real/.konductor");
        let link = tree.0.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert_eq!(
            find_project_root(&real, Some(&link)),
            Err(RootError::IsHome)
        );
    }

    #[test]
    fn root_errors_exit_74_77_and_64_with_their_json_codes() {
        let run = |error: RootError, json: bool| {
            let (mut out, mut err) = (Vec::new(), Vec::new());
            let code = report_root_error(error, json, ColorMode::disabled(), &mut out, &mut err);
            (
                code,
                String::from_utf8(out).unwrap(),
                String::from_utf8(err).unwrap(),
            )
        };
        let (code, out, err) = run(RootError::IsHome, true);
        assert_eq!(code, 77);
        assert!(out.contains("\"code\":\"project_root_is_home\""), "{out}");
        assert!(err.is_empty(), "{err}");
        let (code, _, err) = run(RootError::IsHome, false);
        assert_eq!(code, 77);
        assert!(err.contains("home folder"), "{err}");
        let (code, out, _) = run(RootError::HomeUnusable, true);
        assert_eq!(code, 74);
        assert!(out.contains("\"code\":\"home_unusable\""), "{out}");
        let (code, _, err) = run(RootError::HomeUnusable, false);
        assert_eq!(code, 74);
        assert!(err.contains("HOME is not set to an absolute path"), "{err}");
        let (code, _, err) = run(RootError::NoKonductor, false);
        assert_eq!(code, 64);
        assert!(
            err.contains("no .konductor/ found, run konductor init"),
            "{err}"
        );
    }
}
