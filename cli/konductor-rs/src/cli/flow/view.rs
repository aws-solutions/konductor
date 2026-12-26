// SPDX-License-Identifier: Apache-2.0
//
// view.rs: `konductor flow view [<name>] [--harness h] [--port n]`.
//
// It starts the canvas server (`workflow_adapters::canvas`) on the loopback address, on `--port` or else on a port the
// system picks, and prints the launch address on one line. A port that cannot be bound is found before the trust
// question is asked. It finds the workflow, and keeps the run lock, the run state and the sessions of a run, in the
// project root that `flow run` finds, so that the two cannot run in one checkout at once. Where no root can be found it
// works on the working folder as `flow check` and `flow show` do, needs no `$HOME` and never exits 64 or 77 for the
// root. A workflow with errors does not stop the server, so that it can be fixed in the Designer. Only a file that is
// not there is a usage error.
//
// A run that the canvas starts goes through the same checks as `flow run`: the trust gate, the workspace lock, the
// harness and the runner. No call of the canvas grants trust. If the workflow needs confirmation and there is a
// terminal, the question is asked here, before the server starts, with the summary `flow trust` shows. A Run from the
// page for a workflow that is still not trusted puts the question to the same terminal (`trust_ask.rs`), with the
// prompts as well, and a person who answers there is the only way the page gets trust.
//
// Exit codes: 0 when the server was stopped, 64 for a usage error (a bad name, a shipped workflow, a harness that cannot
// be chosen, a name that matches no file), 74 when the page folder is missing or the port cannot be bound.

use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use workflow_adapters::canvas::{
    new_secret, probe_port, CanvasAnswers, CanvasConfig, CanvasError, CanvasServer, OpenRoot,
    QuestionSlot, RunEntry, StartRefusal, StartRequest, StartedRun, TrustAnswer, TrustState,
    MAX_WAITS_IN_ALL, MAX_WAITS_PER_RUN, OWNER_CHECK, WAIT_TICK,
};
use workflow_adapters::process::current_owner;
use workflow_adapters::run_events::RunEvents;
use workflow_adapters::run_lock::Peek;
use workflow_adapters::{
    check_ports, config_folders, find_program, resolve_harness, FileAgentCatalog, FileRunLock,
    FileRunStore, FileSource, FileTrustStore, HarnessChoice, HarnessRefusal, InstalledFiles,
    Library, ProjectDir, Scope, Script, ScriptAnswers, SimulatedClock, Status, StdTerminal,
    StopCheck, StopMarker, SystemClock, SystemLauncher, NO_TIMEOUT_WARNING,
};
use workflow_core::checks::Project;
use workflow_core::events::ConsoleTaps;
use workflow_core::input::StageInputs;
use workflow_core::ports::{RunLock, Terminal, TrustStore};
use workflow_core::run::Run;
use workflow_core::runner::{execute_with_answers, start, GuardedHarness, StartError};
use workflow_core::trust::{decide, ConfigFile, Verdict};
use workflow_core::{parse_reference, Reference, ReferenceError};

use super::trust_ask::{self, TerminalAsker, TrustAsker};
use super::{
    blocked_detail_line, build_harness, config_unchanged, confirmed, find, halt_message, repo_key,
    run_assessment, summary_text, usage_error, Assessment, Context, Programs, Subject, TrustPorts,
    EXIT_RECORD,
};
use super::{find_project_root, RootError};
use crate::cli::flow_harness::installed_runners;
use crate::cli::output::{self, ColorMode};

/// The environment variable that names the folder of the built page.
const CANVAS_DIR_ENV: &str = "KONDUCTOR_CANVAS_DIR";
/// What the stop line says about a second signal: the handlers of `flow view` run the default action on it.
const SECOND_SIGNAL_NOTE: &str =
    "A second signal ends this program at once and leaves the session to end by its own \
     time limit, and the run stays `running` until the next `flow view` or `flow run` looks at it.";
/// The launch code for the browser tests. It is read only with the `fake` harness, which is for tests, so a real
/// session always gets a code from the random source.
const TEST_LAUNCH_CODE_ENV: &str = "KONDUCTOR_LAUNCH_CODE";
/// How long a live run gets to end its session after the server is told to stop.
const STOP_GRACE: Duration = Duration::from_secs(20);

/// Why a built-in workflow cannot be opened. A root of the canvas is a project file that the page can save and trust.
const SHIPPED_IS_NOT_A_ROOT: &str = "A built-in workflow cannot be the root of a canvas session.";

/// What `flow view` says of a built-in workflow it refuses. Only a ready entry can be copied from the Library page and
/// run, so only a ready entry is sent there. A planned one says why it waits, since the page lists it as planned and
/// both a copy and a run refuse it.
fn shipped_is_not_a_root(library: &Library, stem: &str) -> String {
    match library.get(stem) {
        Some(entry) if entry.status == Status::Ready => format!(
            "{SHIPPED_IS_NOT_A_ROOT} Start `flow view` on a workflow of your own, then copy this one from the Library \
             page, or run it with `flow run`."
        ),
        Some(entry) => format!(
            "{SHIPPED_IS_NOT_A_ROOT} `library/{stem}` is planned and cannot be copied or run yet. {}",
            entry.waits.as_deref().unwrap_or("This build cannot use it yet.")
        ),
        None => SHIPPED_IS_NOT_A_ROOT.to_string(),
    }
}

/// The inputs of `flow view` besides the folders.
pub(super) struct Args {
    /// The workflow to open. Without one the page starts with nothing open.
    pub name: Option<String>,
    pub harness: Option<String>,
    pub fake_script: Option<PathBuf>,
    pub fake_script_env: Option<OsString>,
    /// `--end-leftovers`: a run started from the canvas also ends a marked process that left the group of an abandoned run
    /// that nothing has settled yet. The settle that lists the runs does not carry it.
    pub end_leftovers: bool,
    /// `--port`: the port of `127.0.0.1` to listen on. Without it the system picks one. There is no way to name an
    /// address.
    pub port: Option<u16>,
}

/// What `flow view` says when the port that `--port` named cannot be bound. The same words come from the check made
/// before the trust question and from the bind itself.
fn port_message(port: u16, why: &std::io::Error) -> String {
    format!("{why}: the canvas server could not bind 127.0.0.1:{port}. Pick another port.")
}

/// What `flow view` says when a bind that named no port fails. It keeps its own words, so that a person who gave no
/// port is not told to pick another one.
fn bind_message(why: &std::io::Error) -> String {
    format!("The canvas server could not start: {why}.")
}

/// The refusal for a `--port` that cannot be bound now, made before anything is asked of the person or recorded. The
/// bind in `CanvasServer::start` still decides: this only keeps a question from being asked about a server that will
/// not start.
fn probe_requested_port(port: Option<u16>) -> Option<String> {
    match probe_port(port?) {
        Err(CanvasError::PortBind(port, why)) => Some(port_message(port, &why)),
        _ => None,
    }
}

/// The built page that `build.rs` packed into this program, empty when it was built without one.
const PACKED_PAGE: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/canvas-page.tar.gz"));

/// The folder of the built page: `KONDUCTOR_CANVAS_DIR`, else `dist/` next to this program when it holds a page, else
/// the page packed into this program. An error is a packed page that could not be unpacked.
fn page_dir(home: Option<&Path>) -> Result<Option<PathBuf>, String> {
    if let Some(dir) = std::env::var_os(CANVAS_DIR_ENV).filter(|v| !v.is_empty()) {
        return Ok(Some(PathBuf::from(dir)));
    }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| Some(exe.parent()?.join("dist")));
    find_page(beside, home, PACKED_PAGE)
}

fn find_page(
    beside: Option<PathBuf>,
    home: Option<&Path>,
    packed: &[u8],
) -> Result<Option<PathBuf>, String> {
    if let Some(dir) = beside.filter(|dir| dir.join("index.html").is_file()) {
        return Ok(Some(dir));
    }
    match home {
        Some(home) if !packed.is_empty() => unpack_packed_page(home, packed).map(Some),
        _ => Ok(None),
    }
}

/// Unpacks `packed` once into `~/.konductor/canvas/<version>-<hash>/dist`, a folder only the user can open, and gives
/// that folder. The hash keeps two builds of one version apart. The page lands by a rename of a whole folder, so a
/// second `flow view` never sees half of it. A version folder with no page in it is moved aside and replaced.
// shortcut: folders of older builds (about 3 MB each) and `.unpack-*` or `.stale-*` folders of a killed start stay
// in `~/.konductor/canvas/`, and uninstall leaves them; remove them on start or uninstall when users report the space.
fn unpack_packed_page(home: &Path, packed: &[u8]) -> Result<PathBuf, String> {
    use std::os::unix::fs::DirBuilderExt;
    let hash = crate::cli::install::artifact::sha256_hex(packed);
    let root = home.join(".konductor").join("canvas");
    let dir = root.join(format!("{}-{}", env!("CARGO_PKG_VERSION"), &hash[..12]));
    let page = dir.join("dist");
    let failed = |at: &Path, why: String| {
        format!(
            "The canvas page in this program could not be unpacked to {}: {why}. Remove {} and run `flow view` \
             again, or set {CANVAS_DIR_ENV} to the folder of a built page.",
            dir.display(),
            at.display()
        )
    };
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true).mode(0o700);
    builder
        .create(&root)
        .map_err(|e| failed(&root, e.to_string()))?;
    only_mine(&root).map_err(|why| failed(&root, why))?;
    // A version folder moved aside between the two checks counts as no page, so this start unpacks it again.
    let ready = || -> Result<bool, String> {
        Ok(page.join("index.html").is_file()
            && mine_unless_gone(&dir).map_err(|why| failed(&dir, why))?)
    };
    // No start moves aside a folder that holds a page, so one found here is served without the lock.
    if ready()? {
        return Ok(page);
    }
    // Without it, a start can move aside and delete a page another start has just landed and is serving.
    let konductor = home.join(".konductor");
    let _one_start = crate::cli::config_lock::acquire_named(&konductor, ".canvas-unpack.lock")
        .map_err(|e| match e {
            crate::cli::config_lock::ConfigLockError::Contended { .. } => format!(
                "Another `flow view` was still unpacking the canvas page to {} after {} s. Run `flow view` again.",
                dir.display(),
                crate::cli::config_lock::LOCK_WAIT.as_secs()
            ),
            crate::cli::config_lock::ConfigLockError::Unavailable { path, source } => {
                failed(&path, format!("could not open {}: {source}", path.display()))
            }
        })?;
    if ready()? {
        return Ok(page);
    }
    builder.recursive(false);
    let staging = unique_name(&root, ".unpack");
    builder
        .create(&staging)
        .map_err(|e| failed(&root, e.to_string()))?;
    let landed = crate::cli::install::remote::unpack_dist_archive(packed, &staging)
        .map_err(|e| e.to_string())
        .and_then(|()| {
            if staging.join("dist/index.html").is_file() {
                Ok(())
            } else {
                Err("it has no index.html".to_string())
            }
        })
        .and_then(|()| land(&staging, &root, &dir));
    let _ = std::fs::remove_dir_all(&staging);
    landed.map_err(|why| failed(&dir, why))?;
    Ok(page)
}

/// Renames `staging` to `dir`. A `dir` that is ours but holds no page, such as one whose `dist/` was deleted, is
/// moved aside inside `root`, the rename is tried once more, and the moved folder is removed.
fn land(staging: &Path, root: &Path, dir: &Path) -> Result<(), String> {
    let mut moved = Vec::new();
    let landed = land_moving_aside(staging, root, dir, &mut moved);
    for aside in moved {
        let _ = std::fs::remove_dir_all(aside);
    }
    landed
}

/// The tries of `land`. Starts take turns, but something else can move the same folder aside, so a step that finds
/// `dir` gone starts over.
fn land_moving_aside(
    staging: &Path,
    root: &Path,
    dir: &Path,
    moved: &mut Vec<PathBuf>,
) -> Result<(), String> {
    let mut why = String::new();
    for _ in 0..3 {
        match std::fs::rename(staging, dir) {
            Ok(()) => return Ok(()),
            Err(e) => why = e.to_string(),
        }
        if !mine_unless_gone(dir)? {
            continue;
        }
        // Another `flow view` unpacked the same page first.
        if dir.join("dist/index.html").is_file() {
            return Ok(());
        }
        let aside = unique_name(root, ".stale");
        match std::fs::rename(dir, &aside) {
            Ok(()) => moved.push(aside),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Err(why)
}

/// A name in `root` that no other start of this or another process picks: `<prefix>-<pid>-<count>-<nanos>`.
fn unique_name(root: &Path, prefix: &str) -> PathBuf {
    static NAMES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    root.join(format!(
        "{prefix}-{}-{}-{}",
        std::process::id(),
        NAMES.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos())
    ))
}

/// Refuses a link, or a folder that other users can open. An open folder is not closed and then used, since a page
/// put in it while it was open would still be served.
fn only_mine(dir: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(dir).map_err(|e| e.to_string())?;
    mine(dir, &meta)
}

/// `only_mine`, but `Ok(false)` when `dir` is not there, so a caller racing a move can try again.
fn mine_unless_gone(dir: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
        Ok(meta) => mine(dir, &meta).map(|()| true),
    }
}

fn mine(dir: &Path, meta: &std::fs::Metadata) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    if !meta.is_dir() {
        return Err(format!("{} is a link or not a folder", dir.display()));
    }
    if meta.permissions().mode() & 0o077 != 0 {
        return Err(format!("{} is open to other users", dir.display()));
    }
    Ok(())
}

/// The most files and folders of the page folder that are looked at.
const MAX_SCANNED_PAGE_ENTRIES: usize = 10_000;

/// Why the page folder is not served, and the file or folder in it that this is about.
struct Unsafe {
    path: PathBuf,
    reason: &'static str,
}

/// The first file or folder under `dir`, `dir` included, that every user can write to, or that cannot be checked: an
/// entry that cannot be read, or more than `max_scanned` entries. Whatever cannot be shown safe is refused. Links are
/// not followed. A `dir` that is not there is not this function's concern.
fn unsafe_page_entry(dir: &Path, max_scanned: usize) -> Option<Unsafe> {
    use std::os::unix::fs::PermissionsExt;
    let mut pending = vec![dir.to_path_buf()];
    let mut seen = 0;
    while let Some(path) = pending.pop() {
        seen += 1;
        if seen > max_scanned {
            return Some(Unsafe {
                path,
                reason: "is in a folder with more entries than can be checked",
            });
        }
        let meta = match std::fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && path == dir => return None,
            Err(_) => {
                return Some(Unsafe {
                    path,
                    reason: "cannot be read",
                })
            }
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.permissions().mode() & 0o002 != 0 {
            return Some(Unsafe {
                path,
                reason: "can be written by every user",
            });
        }
        if !meta.is_dir() {
            continue;
        }
        match std::fs::read_dir(&path) {
            Ok(entries) => {
                for entry in entries {
                    match entry {
                        Ok(entry) => pending.push(entry.path()),
                        Err(_) => {
                            return Some(Unsafe {
                                path,
                                reason: "cannot be read",
                            })
                        }
                    }
                }
            }
            Err(_) => {
                return Some(Unsafe {
                    path,
                    reason: "cannot be read",
                })
            }
        }
    }
    None
}

/// A refusal when the page folder `dir` was found, not named by the variable, and every user can write to it or to a
/// file in it, since they could change the page that runs in the browser with a session token. Only the
/// world-writable bit counts: with a umask of 002 a group-writable folder is the normal result of a build, and the
/// group is the user's own. A folder named by the variable is the user's choice.
fn writable_by_others(dir: &Path) -> Option<String> {
    if std::env::var_os(CANVAS_DIR_ENV).is_some_and(|v| !v.is_empty()) {
        return None;
    }
    let found = unsafe_page_entry(dir, MAX_SCANNED_PAGE_ENTRIES)?;
    Some(format!(
        "The page folder {} holds {}, which {}, so it is not served. Fix that, or set {CANVAS_DIR_ENV}.",
        dir.display(),
        found.path.display(),
        found.reason
    ))
}

pub(super) fn view(
    args: Args,
    cwd: &Path,
    home: Option<&Path>,
    json: bool,
    color: ColorMode,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    let context = Context {
        cwd,
        project_root: cwd,
        home,
        json,
        color,
        library: Library::builtin(),
    };
    view_in(args, context, out, err)
}

/// The workflow that `flow view <name>` opens: found as `flow run` finds it, checked, and not a built-in one.
struct NamedRoot {
    name: String,
    found: workflow_adapters::Found,
    checked: workflow_core::Checked,
}

/// Looks up the named workflow. The exit code is the one to return when it cannot be the root.
fn named_root(
    given: &str,
    lookup: &Context<'_>,
    context: &Context<'_>,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<NamedRoot, u8> {
    let (name, found, _skipped) = find(lookup, given, out, err)?;
    // A bare name that only the binary has is a shipped workflow too, and has no file the canvas could save.
    if found.scope == Scope::Shipped {
        let message = shipped_is_not_a_root(context.library, &name);
        return Err(usage_error(&message, context, out, err));
    }
    let checked = workflow_core::check_text(&name, &found.text, &found.source, None);
    if !checked.is_valid() && !context.json {
        let _ = writeln!(
            err,
            "note: The workflow has {} error(s). The page cannot draw it, and a run is refused. Fix the file by \
             hand, then reload the page.",
            checked.errors()
        );
    }
    Ok(NamedRoot {
        name,
        found,
        checked,
    })
}

/// `flow view` over a given table of built-in workflows, so a test can give it a ready entry.
fn view_in(args: Args, context: Context<'_>, out: &mut dyn Write, err: &mut dyn Write) -> u8 {
    let (cwd, home, json, color) = (context.cwd, context.home, context.json, context.color);
    // A bad name is refused before anything else. A `library/<name>` is looked up by the shared `find`, which says
    // whether the name is unknown, planned or built in, and a built-in one is refused below.
    if let Some(given) = &args.name {
        match parse_reference(given) {
            Ok(Reference::Local(_) | Reference::Shipped(_)) => {}
            Err(ReferenceError::InvalidName) => {
                let message = format!("A workflow name {}.", workflow_core::rules::NAME_RULE);
                return usage_error(&message, &context, out, err);
            }
        }
    }
    let choice = match resolve_harness(
        args.harness.as_deref(),
        installed_runners(home),
        args.fake_script.as_deref(),
        args.fake_script_env.as_deref(),
    ) {
        Ok(choice) => choice,
        Err(refusal) => return usage_error(&refusal.to_string(), &context, out, err),
    };
    // The canvas lists no ACP harness, so a run from the page never uses one.
    if choice.is_acp() {
        let refusal = HarnessRefusal::NotForView(args.harness.clone().unwrap_or_default());
        return usage_error(&refusal.to_string(), &context, out, err);
    }
    let script = match &choice {
        HarnessChoice::Fake { script } => match Script::load(script) {
            Ok(script) => Some(script),
            Err(why) => {
                let message = format!("The fake script cannot be used: {why}.");
                return usage_error(&message, &context, out, err);
            }
        },
        _ => {
            // A session starts in the project root, which is the working folder or above it, so a working folder that
            // is not UTF-8 is refused here. A path that is not UTF-8 cannot be given to the launcher.
            if cwd.to_str().is_none() {
                return usage_error(
                    "The working folder is not valid UTF-8, so a session cannot start in it.",
                    &context,
                    out,
                    err,
                );
            }
            None
        }
    };
    // The workflow is looked up from the project root, through the same `find` that `flow run` uses, so the file that
    // the canvas shows, saves and runs is the one `flow run` would run. Without a project root a run is refused anyway,
    // and the lookup stays in the working folder, as for `flow check`.
    let run_root = run_root(cwd, home);
    let lookup = lookup_context(&context, &run_root);
    // With no name nothing is looked up: the page starts with nothing open, and the trust question waits for a workflow
    // that the person opens. A later open from the page goes through the same run-time trust gate as a named one.
    let named = match &args.name {
        Some(given) => match named_root(given, &lookup, &context, out, err) {
            Ok(named) => Some(named),
            Err(code) => return code,
        },
        None => None,
    };

    let page_dir = match page_dir(home) {
        Ok(dir) => dir,
        Err(message) => return fail(&message, EXIT_RECORD, &context, out, err),
    };
    if let Some(message) = page_dir.as_deref().and_then(writable_by_others) {
        return fail(&message, EXIT_RECORD, &context, out, err);
    }
    let Some(page_dir) = page_dir.filter(|dir| dir.join("index.html").is_file()) else {
        let message = format!(
            "The canvas page was not found. Set {CANVAS_DIR_ENV} to the folder of a built page, which \
             `npm run build` in workflow-canvas/ makes as dist/."
        );
        return fail(&message, EXIT_RECORD, &context, out, err);
    };

    // A port that is taken ends the command here, before a trust question that the person would answer for nothing.
    if let Some(message) = probe_requested_port(args.port) {
        return fail(&message, EXIT_RECORD, &context, out, err);
    }

    // A workflow that is not in a project is refused a run, as `flow run` refuses it, so asking about trust would
    // record nothing that a run could use.
    match &run_root {
        Err(fix) if !json => {
            let _ = writeln!(
                err,
                "note: {fix} Until then a run from the canvas is refused."
            );
        }
        Err(_) => {}
        Ok(root) => {
            if let Some(named) = &named {
                // The question reads the files that the run will read, so it is made from the project root, as the
                // question of `flow trust` is.
                let trust_context = Context {
                    project_root: root,
                    ..context
                };
                ask_to_trust(
                    &trust_context,
                    &choice,
                    &named.name,
                    &named.checked,
                    &named.found,
                );
            }
        }
    }

    let test_code = std::env::var(TEST_LAUNCH_CODE_ENV)
        .ok()
        .filter(|code| !code.is_empty() && matches!(choice, HarnessChoice::Fake { .. }));
    let launch_code = match test_code.map_or_else(new_secret, Ok) {
        Ok(code) => code,
        Err(_) => {
            return fail(
                "No random source could be read.",
                EXIT_RECORD,
                &context,
                out,
                err,
            )
        }
    };
    // Set by the first Ctrl+C, terminate signal or hangup. The loop below ends the server on it, and the launcher of a
    // live run ends that run's session on it, as the launcher of `flow run` does.
    let stop = Arc::new(AtomicBool::new(false));
    // Set by Ctrl+C alone, before `stop`, so a question that is open can tell the person's Ctrl+C from the server
    // being ended by the terminate signal or a hangup.
    let ctrl_c = Arc::new(AtomicBool::new(false));
    let entry = ViewEntry {
        interrupt: Arc::clone(&stop),
        cwd: cwd.to_path_buf(),
        home: home.map(Path::to_path_buf),
        choice: choice.clone(),
        end_leftovers: args.end_leftovers,
        script,
        color,
        run_root: run_root.clone(),
        asker: Box::new(
            TerminalAsker::new(
                Box::new(StdTerminal),
                Box::new(FileTrustStore::new(home)),
                Arc::clone(&stop),
            )
            .with_ctrl_c(Arc::clone(&ctrl_c)),
        ),
    };
    let config = CanvasConfig {
        root: named.as_ref().map(|named| OpenRoot {
            name: named.name.clone(),
            source: named.found.source.clone(),
            scope: named.found.scope,
        }),
        // A new file is always a project file, whatever folder the opened one came from. Without a project the page is
        // told how to get one when it tries.
        new_files: new_files(cwd, home, &run_root),
        library: Library::builtin(),
        // Where the run state is read. With no project root no run starts, so the working folder only has to be a
        // place where there is nothing to read.
        project_root: run_root.unwrap_or_else(|_| cwd.to_path_buf()),
        home: home.map(Path::to_path_buf),
        harness: choice.name().to_string(),
        konductor_version: env!("CARGO_PKG_VERSION").to_string(),
        page_dir,
        port: args.port,
        launch_code,
        entry: Arc::new(entry),
        clock: Arc::new(SystemClock),
        wait_tick: WAIT_TICK,
        owner_check: OWNER_CHECK,
        max_waits_per_run: MAX_WAITS_PER_RUN,
        max_waits_in_all: MAX_WAITS_IN_ALL,
    };
    let server = match CanvasServer::start(config) {
        Ok(server) => server,
        Err(CanvasError::Page(why)) => return fail(&why, EXIT_RECORD, &context, out, err),
        Err(CanvasError::PortBind(port, why)) => {
            return fail(&port_message(port, &why), EXIT_RECORD, &context, out, err)
        }
        Err(CanvasError::Bind(why)) => {
            return fail(&bind_message(&why), EXIT_RECORD, &context, out, err);
        }
    };
    if let Err(error) = stop_on_signal(&stop, &ctrl_c) {
        server.stop(Duration::ZERO);
        let message = format!("The signal handlers could not be set: {error}.");
        return fail(&message, EXIT_RECORD, &context, out, err);
    }
    // The only line on standard output. It holds the launch code, and nothing else does.
    let _ = writeln!(out, "{}", server.launch_address());
    let _ = out.flush();
    while !stop.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(50));
    }
    server.stop(STOP_GRACE);
    0
}

fn fail(
    message: &str,
    code: u8,
    context: &Context,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    super::runtime_error(message, context, out, err);
    code
}

/// What the trust rules make of the workflow on this harness, with the agent catalog that the run will use, as
/// `flow run` makes it: the summary, the ambiguity check and the hash all read the files that the harness reads.
fn assess_for(
    context: &Context,
    choice: &HarnessChoice,
    checked: &workflow_core::Checked,
    found: &workflow_adapters::Found,
) -> Assessment {
    // The one function `flow run` uses, so the two cannot drift apart.
    run_assessment(context, checked, found, choice)
}

/// The question of `flow trust`, asked before the server starts, for a workflow that needs it. A no, a missing
/// terminal and a record that cannot be kept leave the workflow untrusted, and the server starts anyway: a run then
/// answers `trust_required`.
fn ask_to_trust(
    context: &Context,
    choice: &HarnessChoice,
    name: &str,
    checked: &workflow_core::Checked,
    found: &workflow_adapters::Found,
) {
    if !checked.is_valid() {
        return;
    }
    let assessment = assess_for(context, choice, checked, found);
    let Some(hash) = assessment.hash.as_deref() else {
        return;
    };
    if !assessment.needed || !assessment.ambiguous_agents.is_empty() {
        return;
    }
    let Ok(key) = repo_key(context) else { return };
    let mut store = FileTrustStore::new(context.home);
    let mut terminal = StdTerminal;
    let recorded = store.recorded(&key, name);
    if !matches!(
        decide(hash, recorded.as_deref(), None),
        Verdict::Unconfirmed
    ) || !terminal.is_available()
        || store.can_record().is_err()
    {
        return;
    }
    let subject = Subject {
        name,
        checked,
        found,
        assessment: &assessment,
    };
    let Some(summary) = summary_text(&subject) else {
        return;
    };
    let mut ports = TrustPorts {
        store: &mut store,
        terminal: &mut terminal,
    };
    // `flow view` runs nothing at this point, so the question does not say it will.
    if confirmed(&mut ports, name, &summary, hash, false) {
        if let Err(error) = ports.store.record(&key, name, hash) {
            let _ = writeln!(
                std::io::stderr(),
                "warning: The trust record was not kept: {}",
                error.0
            );
        }
    } else {
        let _ = writeln!(
            std::io::stderr(),
            "Not trusted: a run is refused until you run `konductor flow trust {name}`."
        );
    }
}

/// What the server calls to start a run: the checks of `flow run`, in the order of the contract.
struct ViewEntry {
    /// Set when the server is told to stop. The launcher of each session watches it.
    interrupt: Arc<AtomicBool>,
    cwd: PathBuf,
    home: Option<PathBuf>,
    choice: HarnessChoice,
    /// Whether the sweep of an abandoned run, made when a run starts, also ends a marked process that left the group.
    end_leftovers: bool,
    script: Option<Script>,
    color: ColorMode,
    /// The project root, where the run lock, the run store and the sessions are, as for `flow run`. Or the fix to
    /// show when the run would be refused as a run of `flow run` is: the workflow is not in a project.
    run_root: Result<PathBuf, String>,
    /// The person at the terminal, for a Run from the page of a workflow that is not trusted.
    asker: Box<dyn TrustAsker>,
}

/// The context that a workflow is looked up with: the project root when there is one, as in `flow run`, else the
/// working folder.
fn lookup_context<'a>(base: &Context<'a>, root: &'a Result<PathBuf, String>) -> Context<'a> {
    Context {
        project_root: root.as_deref().unwrap_or(base.cwd),
        ..*base
    }
}

/// Where a new file goes: the project's workflow folder, or the sentence for the `fix` of a create that has no such
/// folder. The sentence says what to do about the cause, which is not the one that a refused run gives.
fn new_files(
    cwd: &Path,
    home: Option<&Path>,
    run_root: &Result<PathBuf, String>,
) -> Result<FileSource, String> {
    match run_root {
        Ok(root) => Ok(FileSource::under(root)),
        Err(_) => Err(match find_project_root(cwd, home) {
            Err(RootError::HomeUnusable) => {
                "Set HOME to an absolute path, then start `flow view` again.".to_string()
            }
            _ => {
                "Start `flow view` in a project, a folder that has a .konductor folder.".to_string()
            }
        }),
    }
}

/// The folder that holds the run lock, the run store and the sessions of a run from the canvas: the project root, found
/// as `flow run` finds it, up to the git top folder, so that a view started in a subfolder and a run started in the
/// project contend for one lock. Or the sentence for the `fix` of a run that is refused because the workflow is not in
/// a project: with no `.konductor/` at or above the working folder, with no usable `HOME`, or with a root that is the
/// home folder, there is nothing a trust record could be keyed by.
fn run_root(cwd: &Path, home: Option<&Path>) -> Result<PathBuf, String> {
    match find_project_root(cwd, home) {
        Ok(root) => Ok(root),
        Err(RootError::HomeUnusable) => Err(
            "HOME must be set to an absolute path before the workflow can be trusted. Set it and start flow view \
             again."
                .to_string(),
        ),
        Err(RootError::IsHome) => Err(
            "The workflow is in your home folder. Move it into a project, a folder that has a .konductor folder, and \
             start flow view there."
                .to_string(),
        ),
        Err(RootError::NoKonductor) => Err(
            "The workflow must be in a project, a folder that has a .konductor folder. Start flow view there."
                .to_string(),
        ),
    }
}

impl ViewEntry {
    fn context<'a>(&'a self, root: &'a Path) -> Context<'a> {
        Context {
            cwd: &self.cwd,
            project_root: root,
            home: self.home.as_deref(),
            json: false,
            color: self.color,
            library: Library::builtin(),
        }
    }

    /// The name of the program that the harness starts, if it is a real one.
    fn program(&self) -> Option<&'static str> {
        match self.choice {
            HarnessChoice::KiroCli | HarnessChoice::KiroCliAcp => Some("kiro-cli"),
            HarnessChoice::Claude => Some("claude"),
            HarnessChoice::ClaudeAcp => Some("claude-agent-acp"),
            HarnessChoice::Fake { .. } => None,
        }
    }
}

impl RunEntry for ViewEntry {
    /// The question for a Run that `start` refused for trust. It is put only where `start` would be satisfied by a yes:
    /// the workflow needs confirmation and nothing else is wrong with it, a record can be keyed and kept, and no run or
    /// verify holds the workspace lock. Anything else is `Unavailable` or `Locked`, and the page gets the answer that it
    /// got before there was a question.
    fn ask_to_trust(&self, request: &StartRequest) -> TrustAnswer {
        let Ok(root) = &self.run_root else {
            return TrustAnswer::Unavailable;
        };
        let context = self.context(root);
        let assessment = assess_for(&context, &self.choice, request.checked, request.found);
        let Some(hash) = assessment.hash.as_deref() else {
            return TrustAnswer::Unavailable;
        };
        if !assessment.needed || !assessment.ambiguous_agents.is_empty() {
            return TrustAnswer::Unavailable;
        }
        let Ok(key) = repo_key(&context) else {
            return TrustAnswer::Unavailable;
        };
        // The record and the question name `library/<name>` for a Library run, as `start` reads it.
        let reference = request.found.reference(request.name);
        let recorded = FileTrustStore::new(context.home).recorded(&key, &reference);
        if !matches!(
            decide(hash, recorded.as_deref(), None),
            Verdict::Unconfirmed
        ) {
            return TrustAnswer::Unavailable;
        }
        // Before anything is shown: a run that holds the lock writes to this terminal, and a `y` for a Run that is then
        // refused would trust a workflow for nothing. The answer is the one of an untrusted file, so the order of the
        // checks reveals nothing.
        match FileRunLock::peek(root) {
            Ok(Peek::Free) => {}
            Ok(Peek::Held(_)) => return TrustAnswer::Locked,
            Err(_) => return TrustAnswer::Unavailable,
        }
        let subject = Subject {
            name: &reference,
            checked: request.checked,
            found: request.found,
            assessment: &assessment,
        };
        let Some(summary) = summary_text(&subject) else {
            return TrustAnswer::Unavailable;
        };
        let offer = trust_ask::offer(
            &reference,
            &key,
            hash,
            recorded.as_deref(),
            &summary,
            request.prepared,
        );
        self.asker.ask(&offer)
    }

    fn begin_question(&self) -> Option<QuestionSlot> {
        self.asker.begin()
    }

    /// What `start` would decide about trust for these bytes, read from the same assessment, hash and record, with
    /// nothing written. Anything that `start` would refuse for trust, and anything that cannot be assessed, is not
    /// trusted. `can_ask` says whether a question could be put about the bytes now, whether or not they are trusted, so
    /// that a client that saves and runs again still knows.
    fn trust_state(
        &self,
        name: &str,
        checked: &workflow_core::Checked,
        found: &workflow_adapters::Found,
    ) -> TrustState {
        let none = TrustState::default();
        let Ok(root) = &self.run_root else {
            return none;
        };
        if !checked.is_valid() {
            return none;
        }
        let context = self.context(root);
        let assessment = assess_for(&context, &self.choice, checked, found);
        let Some(hash) = assessment.hash.as_deref() else {
            return none;
        };
        if !assessment.ambiguous_agents.is_empty() {
            return none;
        }
        if !assessment.needed {
            return TrustState {
                trusted: true,
                can_ask: false,
            };
        }
        let Ok(key) = repo_key(&context) else {
            return none;
        };
        let reference = found.reference(name);
        let recorded = FileTrustStore::new(context.home).recorded(&key, &reference);
        TrustState {
            trusted: matches!(decide(hash, recorded.as_deref(), None), Verdict::Trusted),
            can_ask: self
                .asker
                .can_ask(&trust_ask::BytesId::new(&reference, hash)),
        }
    }

    fn start(&self, request: &StartRequest) -> Result<StartedRun, StartRefusal> {
        // While a person reads a question, no run starts: it would write to the terminal that they are reading, and a
        // stage of it shares that terminal. The start that asked is tried again after the question has ended.
        if self.asker.is_open() {
            return Err(StartRefusal::TrustPending);
        }
        let root = match &self.run_root {
            Ok(root) => root,
            Err(fix) => return Err(StartRefusal::TrustImpossible(fix.clone())),
        };
        let context = self.context(root);
        // Trust is read again from the files as they are now. Only a person at the terminal grants it
        // (`ask_to_trust`), never a call of the page.
        let assessment = assess_for(&context, &self.choice, request.checked, request.found);
        // What the trust record is keyed by and the halt message names: `library/<name>` for a Library run.
        let reference = request.found.reference(request.name);
        let Some(hash) = assessment.hash.clone() else {
            return Err(StartRefusal::TrustRequired);
        };
        if !assessment.ambiguous_agents.is_empty() {
            return Err(StartRefusal::TrustRequired);
        }
        if assessment.needed {
            // A repository that cannot be keyed has no record, so nothing in it is trusted.
            let key = repo_key(&context).map_err(|_| StartRefusal::TrustRequired)?;
            let recorded = FileTrustStore::new(context.home).recorded(&key, &reference);
            if !matches!(decide(&hash, recorded.as_deref(), None), Verdict::Trusted) {
                return Err(StartRefusal::TrustRequired);
            }
        }
        match FileRunLock::peek(root).map_err(|error| StartRefusal::Storage(error.0))? {
            Peek::Held(Some(record)) if record.is_verify() => return Err(StartRefusal::Verifying),
            Peek::Held(record) => {
                return Err(StartRefusal::AlreadyRunning(record.map(|r| r.run_id)))
            }
            Peek::Free => {}
        }
        // `flow run` has no such answer: a program that is missing fails the stage with `SESSION_FAILED`. The canvas
        // contract has `harness_unavailable` for it, so the program is looked for before a run is made.
        // The program is looked for in the absolute folders of `PATH` only, as `flow run` does, and the path found is
        // the one that runs.
        let mut found_program = None;
        if let Some(program) = self.program() {
            found_program =
                find_program(&[program], None).and_then(|path| path.to_str().map(str::to_string));
            if found_program.is_none() {
                return Err(StartRefusal::HarnessUnavailable {
                    error: format!("{program} is not installed."),
                    fix: format!("Install {program} and sign in, then try again."),
                });
            }
        }
        // The server prepared the inputs before it asked for trust, so a bad param is answered before anything else.
        let mut prepared = request.prepared.clone();
        prepared.scope = Some(super::scope_name(request.found.scope).to_string());
        prepared.keep_workflow(&request.found.text);
        let mut store = FileRunStore::open(root)
            .map_err(|error| StartRefusal::Storage(error.0))?
            .with_sink(request.events.clone());
        let mut lock = FileRunLock::new(root);
        let mut launcher = SystemLauncher::new().with_end_leftovers(self.end_leftovers);
        let started = {
            let clock = SimulatedClock::default();
            start(
                &prepared,
                self.choice.name(),
                current_owner(),
                &mut store,
                &mut lock,
                &clock,
                &mut launcher,
            )
        }
        .map_err(|error| match error {
            StartError::AlreadyRunning(holder) if holder.is_verify() => StartRefusal::Verifying,
            StartError::AlreadyRunning(holder) => StartRefusal::AlreadyRunning(Some(holder.run_id)),
            StartError::UnreadableLock => StartRefusal::AlreadyRunning(None),
            StartError::Port(error) => StartRefusal::Storage(error.0),
        })?;
        for swept in &started.swept {
            for line in workflow_adapters::members::swept_lines(
                swept,
                workflow_adapters::members::Audience::Terminal,
                false,
            ) {
                let _ = writeln!(std::io::stderr(), "{line}");
            }
        }
        for ended in &started.recovered {
            let _ = writeln!(
                std::io::stderr(),
                "note: Run {} was left running by process {}, which is gone. It now reads as {}.",
                ended.run_id,
                ended.owner.pid,
                ended.status.as_str()
            );
        }
        for stuck in &started.unrecovered {
            let _ = writeln!(
                std::io::stderr(),
                "warning: Run {} was left running by a process that is gone, but it could not be ended, so it still \
                 reads as running: {}",
                stuck.run_id,
                stuck.error.0
            );
        }
        let run_id = started.run.run_id.clone();
        let console = Some(console_taps(request.events, &started.run));
        let typed = request.inputs.for_run(&run_id);
        // The fake harness answers a gate that its script does not defer. A gate that it defers, and any gate of a real
        // harness, waits for the canvas route.
        let gates = request
            .gates
            .for_run(&run_id, self.script.as_ref().map(ScriptAnswers::new))
            .with_interrupt(Arc::clone(&self.interrupt))
            .with_stop(StopMarker::of_run(root, &run_id));
        let (cwd, home, root) = (self.cwd.clone(), self.home.clone(), root.clone());
        let (choice, script, color) = (self.choice.clone(), self.script.clone(), self.color);
        let interrupt = Arc::clone(&self.interrupt);
        let inputs = request.checked.trust_inputs.clone();
        let (installed, config, needed) =
            (assessment.installed, assessment.config, assessment.needed);
        let name = reference;
        let stop = StopMarker::of_run(&root, &run_id).check();
        let handle = std::thread::spawn(move || {
            run_in_background(
                interrupt,
                stop,
                found_program,
                started.run,
                &prepared,
                &mut store,
                lock,
                &choice,
                script,
                &cwd,
                &root,
                home.as_deref(),
                color,
                &name,
                needed,
                &inputs,
                &installed,
                &config,
                &hash,
                console,
                typed,
                gates,
            );
        });
        Ok(StartedRun { run_id, handle })
    }
}

/// Where the lines of the sessions of a run go: the hub of the server.
fn console_taps(events: &Arc<RunEvents>, run: &Run) -> ConsoleTaps {
    events.taps(
        &run.run_id,
        run.stages.iter().map(|stage| stage.name.clone()).collect(),
    )
}

/// Runs the stages of a started run, as `flow run` does after it has started one. The harness is built here, on the
/// thread that uses it.
#[allow(clippy::too_many_arguments)]
fn run_in_background(
    interrupt: Arc<AtomicBool>,
    stop: StopCheck,
    program: Option<String>,
    mut run: workflow_core::run::Run,
    prepared: &workflow_core::runner::Prepared,
    store: &mut FileRunStore,
    mut lock: FileRunLock,
    choice: &HarnessChoice,
    script: Option<Script>,
    cwd: &Path,
    root: &Path,
    home: Option<&Path>,
    color: ColorMode,
    name: &str,
    needed: bool,
    inputs: &workflow_core::trust::TrustInputs,
    installed: &InstalledFiles,
    confirmed_files: &[ConfigFile],
    confirmed_hash: &str,
    console: Option<ConsoleTaps>,
    typed: StageInputs,
    mut gates: CanvasAnswers,
) {
    // The wait of a gate takes real time here: only the time that the fake harness adds is simulated.
    let clock = Rc::new(SimulatedClock::sleeping());
    // The harness holds a mutable borrow of the launcher below, so the checks get one of their own.
    let mut check_launcher = SystemLauncher::new()
        .with_interrupt(Arc::clone(&interrupt))
        .with_stop_check(stop.clone())
        .with_second_signal_note(SECOND_SIGNAL_NOTE);
    let mut launcher = SystemLauncher::new()
        .with_interrupt(interrupt)
        .with_stop_check(stop.clone())
        .with_second_signal_note(SECOND_SIGNAL_NOTE);
    // Without `timeout` the stage limit lasts only while this process does, as `flow run` says before its first session
    // and before the first check.
    if (matches!(choice, HarnessChoice::KiroCli) || prepared.workflow.has_run_check())
        && !launcher.guards_limit()
    {
        let _ = writeln!(std::io::stderr(), "warning: {NO_TIMEOUT_WARNING}");
    }
    let kiro_catalog = FileAgentCatalog::new(root, home);
    let claude_catalog = FileAgentCatalog::new(root, home)
        .with_folders_above(config_folders(root, home).get(1..).unwrap_or_default());
    let mut inner = build_harness(
        choice,
        script,
        &clock,
        &mut launcher,
        &kiro_catalog,
        &claude_catalog,
        Programs {
            kiro: program.as_deref(),
            claude: program.as_deref(),
            claude_acp: program.as_deref(),
        },
        root,
        color,
        console,
        stop,
        Some(typed),
        None,
    );
    // The runner reads the tool configuration files again before each session, as `flow run` does.
    let context = Context {
        cwd,
        project_root: root,
        home,
        json: false,
        color,
        library: Library::builtin(),
    };
    let unchanged =
        || config_unchanged(&context, installed, inputs, confirmed_files, confirmed_hash);
    let mut harness = GuardedHarness::new(&mut *inner, &unchanged);
    let mut files = ProjectDir::new(root);
    let root_text = root.to_string_lossy();
    let mut project = Project {
        files: &mut files,
        checks: Some(check_ports(&mut check_launcher, &unchanged, &root_text)),
    };
    if let Err(error) = execute_with_answers(
        &mut run,
        prepared,
        &mut harness,
        &*clock,
        store,
        &mut project,
        &mut gates,
        &mut |stage, detail| {
            // The stage keeps what blocked it, cleaned, for the page. The server's log gets the line as well.
            if let Some(detail) = detail {
                let prefix = output::error_prefix(color, "konductor flow:");
                let line = blocked_detail_line(&stage.name, detail);
                let _ = writeln!(std::io::stderr(), "{prefix} {line}");
            }
        },
    ) {
        // The run reads `halted` on the next start, which takes the lock this run gives back.
        let prefix = output::error_prefix(color, "konductor flow:");
        let _ = writeln!(
            std::io::stderr(),
            "{prefix} The run state could not be written: {}",
            error.0
        );
    }
    lock.release();
    if let Some(stage) = harness.refused_stage().map(str::to_string) {
        let prefix = output::error_prefix(color, "konductor flow:");
        let found = harness.refused_cause().unwrap_or_default();
        let message = halt_message(needed, &stage, found, name);
        let _ = writeln!(std::io::stderr(), "{prefix} {message}");
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Signals

/// Makes Ctrl+C, the terminate signal and a closed terminal set `stop`, so that the server ends cleanly instead of the
/// process. A second signal runs the default action, so it ends the process while the first is still waiting for a
/// session to end. The conditional action goes first: it reads the flag before the first signal sets it. `ctrl_c` is
/// set by SIGINT alone, and before `stop`, so whoever sees `stop` set sees which signal it was.
fn stop_on_signal(stop: &Arc<AtomicBool>, ctrl_c: &Arc<AtomicBool>) -> std::io::Result<()> {
    use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
    use signal_hook::flag;
    for signal in [SIGINT, SIGTERM, SIGHUP] {
        flag::register_conditional_default(signal, Arc::clone(stop))?;
        if signal == SIGINT {
            flag::register(signal, Arc::clone(ctrl_c))?;
        }
        flag::register(signal, Arc::clone(stop))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_taken_port_and_a_bind_that_named_no_port_have_their_own_words() {
        let why = std::io::Error::new(std::io::ErrorKind::AddrInUse, "address in use");
        assert_eq!(
            port_message(8123, &why),
            "address in use: the canvas server could not bind 127.0.0.1:8123. Pick another port."
        );
        assert_eq!(
            bind_message(&why),
            "The canvas server could not start: address in use."
        );
    }

    const PROJECT: &str = concat!(
        "format: konductor/1\n",
        "name: x\n",
        "version: 0.1.0\n",
        "intent:\n",
        "  outcome: Project\n",
        "stages:\n",
        "  - name: write\n",
        "    agent: k-developer\n"
    );
    const HOME: &str = concat!(
        "format: konductor/1\n",
        "name: x\n",
        "version: 0.1.0\n",
        "intent:\n",
        "  outcome: Home\n",
        "stages:\n",
        "  - name: write\n",
        "    agent: k-developer\n"
    );

    /// A git checkout with `.konductor/` at its top, a folder below it, and a home folder, each in a scratch folder.
    struct Scratch {
        top: PathBuf,
        repo: PathBuf,
        below: PathBuf,
        home: PathBuf,
    }

    impl Scratch {
        fn new(label: &str, in_project: bool, in_home: bool) -> Scratch {
            let top = std::env::temp_dir().join(format!(
                "konductor-view-lookup-{label}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            let repo = top.join("repo");
            let below = repo.join("sub/deeper");
            let home = top.join("home");
            std::fs::create_dir_all(repo.join(".git")).unwrap();
            std::fs::create_dir_all(repo.join(".konductor/workflows")).unwrap();
            std::fs::create_dir_all(&below).unwrap();
            std::fs::create_dir_all(home.join(".konductor/workflows")).unwrap();
            if in_project {
                std::fs::write(repo.join(".konductor/workflows/x.yml"), PROJECT).unwrap();
            }
            if in_home {
                std::fs::write(home.join(".konductor/workflows/x.yml"), HOME).unwrap();
            }
            Scratch {
                top,
                repo,
                below,
                home,
            }
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.top);
        }
    }

    /// What `flow run` resolves for `x` from `start`: its project root, then the lookup of `run_workflow`.
    fn resolved_by_run(start: &Path, home: &Path) -> Option<(String, String)> {
        let root = find_project_root(start, Some(home)).ok()?;
        let context = Context {
            cwd: start,
            project_root: &root,
            home: Some(home),
            json: true,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let (_, found, _) = find(&context, "x", &mut Vec::new(), &mut Vec::new()).ok()?;
        Some((format!("{:?} {:?}", found.scope, found.source), found.text))
    }

    /// What `flow view` resolves for `x` from `start`: the root and the context of `view`, then the same `find`.
    fn resolved_by_view(start: &Path, home: &Path) -> Option<(String, String)> {
        let base = Context {
            cwd: start,
            project_root: start,
            home: Some(home),
            json: true,
            color: ColorMode::disabled(),
            library: Library::builtin(),
        };
        let root = run_root(start, Some(home));
        let context = lookup_context(&base, &root);
        let (_, found, _) = find(&context, "x", &mut Vec::new(), &mut Vec::new()).ok()?;
        Some((format!("{:?} {:?}", found.scope, found.source), found.text))
    }

    /// Whatever is where, from the root and from a folder below it, `view` and `run` resolve the same file.
    #[test]
    fn view_and_run_resolve_the_same_file_from_every_folder() {
        for (label, in_project, in_home) in [
            ("project-only", true, false),
            ("home-only", false, true),
            ("both", true, true),
        ] {
            let scratch = Scratch::new(label, in_project, in_home);
            for start in [&scratch.repo, &scratch.below] {
                assert_eq!(
                    resolved_by_view(start, &scratch.home),
                    resolved_by_run(start, &scratch.home),
                    "{label} from {}",
                    start.display()
                );
            }
        }
    }

    #[test]
    fn a_project_only_workflow_is_found_from_a_subfolder_by_view_as_by_run() {
        let scratch = Scratch::new("below-project", true, false);
        let found = resolved_by_view(&scratch.below, &scratch.home).expect("view finds it");
        assert_eq!(found.1, PROJECT);
        assert!(
            found.0.contains(scratch.repo.to_str().unwrap()),
            "{}",
            found.0
        );
        assert_eq!(Some(found), resolved_by_run(&scratch.below, &scratch.home));
    }

    /// The project file shadows the home file, so the question of trust and its record belong to the project one.
    #[test]
    fn a_workflow_in_both_the_project_and_home_resolves_to_the_project_one_from_a_subfolder() {
        let scratch = Scratch::new("below-both", true, true);
        let found = resolved_by_view(&scratch.below, &scratch.home).expect("view finds it");
        assert_eq!(found.1, PROJECT);
        assert_eq!(Some(found), resolved_by_run(&scratch.below, &scratch.home));
    }

    /// With no project root, `view` keeps looking in the working folder and the home folder, as `flow check` does.
    #[test]
    fn without_a_project_root_view_looks_in_the_working_folder_and_home() {
        let scratch = Scratch::new("no-root", false, true);
        let found = resolved_by_view(&scratch.top, &scratch.home).expect("the home file");
        assert_eq!(found.1, HOME);
    }

    /// A table with one shipped workflow, `x`.
    fn shipped_x() -> Library {
        let text = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Shipped\nstages:\n  - name: write\n    agent: k-developer\n";
        Library::from_rows(vec![workflow_adapters::Row {
            stem: "x".to_string(),
            title: "X".to_string(),
            summary: "X.".to_string(),
            waits: None,
            text: Some(text.to_string()),
        }])
        .unwrap()
    }

    /// What `find` answers for `x` from the context of `flow run` and from the context of `flow view`: the exit code and
    /// what was said, or the scope that was found.
    fn answers_for_x(scratch: &Scratch, table: &Library) -> [Result<Scope, (u8, String)>; 2] {
        let found_root = find_project_root(&scratch.repo, Some(&scratch.home)).unwrap();
        let by_run = Context {
            cwd: &scratch.repo,
            project_root: &found_root,
            home: Some(&scratch.home),
            json: false,
            color: ColorMode::disabled(),
            library: table,
        };
        let base = Context {
            project_root: &scratch.repo,
            ..by_run
        };
        let root = run_root(&scratch.repo, Some(&scratch.home));
        let by_view = lookup_context(&base, &root);
        [&by_run, &by_view].map(|context| {
            let (mut out, mut err) = (Vec::new(), Vec::new());
            match find(context, "x", &mut out, &mut err) {
                Ok((_, found, _)) => Ok(found.scope),
                Err(code) => Err((code, String::from_utf8(err).unwrap())),
            }
        })
    }

    /// The refusal of a skipped file that shares its name with a shipped workflow is made by the `find` that `flow view`
    /// and `flow run` share, so the two cannot differ.
    #[test]
    fn view_and_run_both_refuse_a_skipped_file_with_a_shipped_name() {
        let table = shipped_x();
        for (label, project_bad, home_bad) in [
            ("project-skipped", true, false),
            ("home-skipped", false, true),
            ("both-skipped", true, true),
        ] {
            let scratch = Scratch::new(label, false, false);
            if project_bad {
                std::fs::write(scratch.repo.join(".konductor/workflows/x.yml"), [0xff_u8]).unwrap();
            }
            if home_bad {
                std::fs::write(scratch.home.join(".konductor/workflows/x.yml"), [0xff_u8]).unwrap();
            }
            let [by_run, by_view] = answers_for_x(&scratch, &table);
            let (code, message) = by_run.clone().expect_err(label);
            assert_eq!(code, super::super::EXIT_USAGE_ERROR, "{label}");
            assert!(
                message.contains("a built-in workflow has the same name"),
                "{label}: {message}"
            );
            assert_eq!(by_run, by_view, "{label}");
        }
        // With nothing in the way, both reach the shipped workflow.
        let scratch = Scratch::new("nothing-skipped", false, false);
        assert_eq!(
            answers_for_x(&scratch, &table),
            [Ok(Scope::Shipped), Ok(Scope::Shipped)]
        );
    }

    #[test]
    fn view_of_a_shipped_name_exits_64_and_starts_no_server() {
        let scratch = Scratch::new("view-shipped", false, false);
        let script = scratch.top.join("script.json");
        std::fs::write(&script, "{\"stages\": {}}").unwrap();
        // A table with a ready entry, a planned one whose text this build cannot read, and one with no text.
        let ready_text = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Shipped\nstages:\n  - name: write\n    agent: k-developer\n";
        let row = |stem: &str, text: Option<&str>| workflow_adapters::Row {
            stem: stem.to_string(),
            title: "A title".to_string(),
            summary: "A summary.".to_string(),
            waits: text.is_none().then(|| "It waits.".to_string()),
            text: text.map(str::to_string),
        };
        let table = Library::from_rows(vec![
            row("ready", Some(ready_text)),
            row("later", Some("format: konductor/1\nstages: not-a-list\n")),
            row("waiting", None),
        ])
        .unwrap();
        // The sentence that sends a user to the Library page and to `flow run` is for a ready entry only.
        let ready = "A built-in workflow cannot be the root of a canvas session. \
             Start `flow view` on a workflow of your own, then copy this one from the Library page, or run it with \
             `flow run`.";
        let planned = "A built-in workflow cannot be the root of a canvas session. \
             `library/later` is planned and cannot be copied or run yet. \
             This build cannot read every key of this workflow yet.";
        let cases = [
            ("library/ready".to_string(), ready.to_string()),
            ("ready".to_string(), ready.to_string()),
            ("library/later".to_string(), planned.to_string()),
            ("later".to_string(), planned.to_string()),
            (
                "library/nope".to_string(),
                "No built-in workflow named `library/nope`.".to_string(),
            ),
            (
                "library/waiting".to_string(),
                "`library/waiting` is planned and not in this build yet.".to_string(),
            ),
        ];
        for (name, sentence) in cases {
            let (mut out, mut err) = (Vec::new(), Vec::new());
            let context = Context {
                cwd: &scratch.repo,
                project_root: &scratch.repo,
                home: Some(&scratch.home),
                json: false,
                color: ColorMode::disabled(),
                library: &table,
            };
            let args = Args {
                name: Some(name.clone()),
                harness: Some("fake".to_string()),
                fake_script: Some(script.clone()),
                fake_script_env: None,
                end_leftovers: false,
                port: None,
            };
            let code = view_in(args, context, &mut out, &mut err);
            let err = String::from_utf8(err).unwrap();
            assert_eq!(code, super::super::EXIT_USAGE_ERROR, "{name}: {err}");
            // A started server prints its launch address on standard output, and nothing else does.
            assert!(out.is_empty(), "{name}");
            assert_eq!(err, format!("konductor flow: {sentence}\n"), "{name}");
        }
    }

    /// The `fix` of a create with no project folder says what to do about its own cause.
    #[test]
    fn a_create_with_no_project_is_told_what_to_do_about_its_cause() {
        let scratch = Scratch::new("new-files", false, false);
        let home = scratch.home.as_path();
        let root = run_root(&scratch.repo, Some(home));
        assert!(new_files(&scratch.repo, Some(home), &root).is_ok());

        let bare = scratch.top.join("bare");
        std::fs::create_dir_all(bare.join(".git")).unwrap();
        let root = run_root(&bare, Some(home));
        assert_eq!(
            new_files(&bare, Some(home), &root).err().as_deref(),
            Some("Start `flow view` in a project, a folder that has a .konductor folder.")
        );

        let root = run_root(&scratch.repo, None);
        assert_eq!(
            new_files(&scratch.repo, None, &root).err().as_deref(),
            Some("Set HOME to an absolute path, then start `flow view` again.")
        );
    }

    fn page_folder(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "konductor-view-page-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("index.html"), "x").unwrap();
        std::fs::write(dir.join("assets/app.js"), "x").unwrap();
        dir
    }

    fn set_mode(path: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn a_page_folder_that_only_its_owner_can_write_is_served() {
        let dir = page_folder("clean");
        assert!(unsafe_page_entry(&dir, 10_000).is_none());
        assert!(unsafe_page_entry(&dir.join("missing"), 10_000).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_world_writable_file_in_the_page_folder_is_refused() {
        let dir = page_folder("writable");
        set_mode(&dir.join("assets/app.js"), 0o666);
        let found = unsafe_page_entry(&dir, 10_000).expect("refused");
        assert_eq!(found.path, dir.join("assets/app.js"));
        assert_eq!(found.reason, "can be written by every user");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// What the scan cannot read, it cannot show safe, so it refuses. A user who can read it anyway (root) skips this.
    #[test]
    fn a_folder_that_cannot_be_read_is_refused() {
        let dir = page_folder("unreadable");
        set_mode(&dir.join("assets"), 0o000);
        if std::fs::read_dir(dir.join("assets")).is_ok() {
            set_mode(&dir.join("assets"), 0o755);
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        let found = unsafe_page_entry(&dir, 10_000).expect("refused");
        assert_eq!(found.path, dir.join("assets"));
        assert_eq!(found.reason, "cannot be read");
        set_mode(&dir.join("assets"), 0o755);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_page_folder_with_more_entries_than_the_scan_takes_is_refused() {
        let dir = page_folder("many");
        assert!(unsafe_page_entry(&dir, 3).is_some());
        assert!(unsafe_page_entry(&dir, 4).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn packed(page: &Path) -> Vec<u8> {
        crate::cli::synth::package::package_dist(page).unwrap()
    }

    #[test]
    fn a_page_next_to_the_program_wins_over_the_packed_page() {
        let beside = page_folder("beside");
        let home = page_folder("beside-home");
        let found = find_page(Some(beside.clone()), Some(&home), &packed(&beside)).unwrap();
        assert_eq!(found, Some(beside.clone()));
        assert!(!home.join(".konductor/canvas").exists());
        let _ = std::fs::remove_dir_all(&beside);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn the_packed_page_is_unpacked_once_into_a_folder_only_the_user_can_open() {
        use std::os::unix::fs::PermissionsExt;
        let source = page_folder("packed-source");
        std::fs::write(source.join("index.html"), "<html>packed</html>").unwrap();
        let home = page_folder("packed-home");
        let no_page_beside = Some(home.join("no-dist"));
        let page = find_page(no_page_beside.clone(), Some(&home), &packed(&source))
            .unwrap()
            .expect("a page");
        assert!(page.starts_with(home.join(".konductor/canvas")));
        assert_eq!(
            std::fs::read_to_string(page.join("index.html")).unwrap(),
            "<html>packed</html>"
        );
        assert_eq!(
            std::fs::read_to_string(page.join("assets/app.js")).unwrap(),
            "x"
        );
        let root_mode = std::fs::metadata(home.join(".konductor/canvas"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(root_mode & 0o777, 0o700);
        assert!(unsafe_page_entry(&page, 10_000).is_none());
        // A second start finds the page already there and does not unpack it again.
        std::fs::write(page.join("index.html"), "kept").unwrap();
        let again = find_page(no_page_beside, Some(&home), &packed(&source)).unwrap();
        assert_eq!(again, Some(page.clone()));
        assert_eq!(
            std::fs::read_to_string(page.join("index.html")).unwrap(),
            "kept"
        );
        let leftovers: Vec<_> = std::fs::read_dir(home.join(".konductor/canvas"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(leftovers.len(), 1, "{leftovers:?}");
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_program_built_without_a_page_finds_none() {
        let home = page_folder("empty-home");
        assert_eq!(
            find_page(Some(home.join("no-dist")), Some(&home), &[]).unwrap(),
            None
        );
        assert!(!home.join(".konductor").exists());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_packed_page_without_an_index_is_refused() {
        let source = page_folder("no-index");
        std::fs::remove_file(source.join("index.html")).unwrap();
        let home = page_folder("no-index-home");
        let error = find_page(None, Some(&home), &packed(&source)).expect_err("refused");
        assert!(
            error.contains("no index.html")
                && error.contains("Remove ")
                && error.contains(CANVAS_DIR_ENV),
            "{error}"
        );
        assert_eq!(
            std::fs::read_dir(home.join(".konductor/canvas"))
                .unwrap()
                .count(),
            0
        );
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_canvas_folder_open_to_others_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let source = page_folder("weak-src");
        let home = page_folder("weak-home");
        let root = home.join(".konductor/canvas");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o777)).unwrap();
        let found = find_page(Some(home.join("no-dist")), Some(&home), &packed(&source));
        let mode = std::fs::metadata(&root).unwrap().permissions().mode() & 0o777;
        let why = found.expect_err("an open canvas folder is refused");
        assert!(why.contains("is open to other users"), "{why}");
        assert_eq!(mode, 0o777, "the folder is left as it was");
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_version_folder_open_to_others_is_refused_even_with_a_page_in_it() {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        let source = page_folder("vopen-src");
        let bytes = packed(&source);
        let home = page_folder("vopen-home");
        let hash = crate::cli::install::artifact::sha256_hex(&bytes);
        let root = home.join(".konductor/canvas");
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&root)
            .unwrap();
        let dir = root.join(format!("{}-{}", env!("CARGO_PKG_VERSION"), &hash[..12]));
        std::fs::create_dir_all(dir.join("dist")).unwrap();
        std::fs::write(dir.join("dist/index.html"), "planted").unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o777)).unwrap();
        let why = find_page(None, Some(&home), &bytes).expect_err("refused");
        assert!(why.contains("is open to other users"), "{why}");
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    fn version_folder(home: &Path, bytes: &[u8]) -> PathBuf {
        use std::os::unix::fs::DirBuilderExt;
        let hash = crate::cli::install::artifact::sha256_hex(bytes);
        let root = home.join(".konductor/canvas");
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&root)
            .unwrap();
        root.join(format!("{}-{}", env!("CARGO_PKG_VERSION"), &hash[..12]))
    }

    #[test]
    fn a_version_folder_with_files_but_no_page_is_replaced() {
        use std::os::unix::fs::DirBuilderExt;
        let source = page_folder("stale-src");
        let bytes = packed(&source);
        let home = page_folder("stale-home");
        let dir = version_folder(&home, &bytes);
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir.join("dist/assets"))
            .unwrap();
        std::fs::write(dir.join("dist/assets/app.js"), "left over").unwrap();
        let page = find_page(None, Some(&home), &bytes)
            .unwrap()
            .expect("a page");
        assert_eq!(page, dir.join("dist"));
        assert_eq!(
            std::fs::read_to_string(page.join("index.html")).unwrap(),
            "x"
        );
        assert_eq!(
            std::fs::read_to_string(page.join("assets/app.js")).unwrap(),
            "x"
        );
        let left: Vec<_> = std::fs::read_dir(home.join(".konductor/canvas"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left.len(), 1, "{left:?}");
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_version_folder_link_with_no_page_is_refused_and_its_target_kept() {
        let source = page_folder("stale-link-src");
        let bytes = packed(&source);
        let home = page_folder("stale-link-home");
        let elsewhere = page_folder("stale-link-elsewhere");
        std::fs::remove_file(elsewhere.join("index.html")).unwrap();
        let dir = version_folder(&home, &bytes);
        std::os::unix::fs::symlink(&elsewhere, &dir).unwrap();
        let why = find_page(None, Some(&home), &bytes).expect_err("refused");
        assert!(why.contains("is a link or not a folder"), "{why}");
        assert!(std::fs::symlink_metadata(&dir)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(
            std::fs::read_to_string(elsewhere.join("assets/app.js")).unwrap(),
            "x"
        );
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
        let _ = std::fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn a_version_folder_that_is_a_link_is_refused() {
        use std::os::unix::fs::DirBuilderExt;
        let source = page_folder("vlink-src");
        let bytes = packed(&source);
        let home = page_folder("vlink-home");
        let elsewhere = page_folder("vlink-elsewhere");
        std::fs::create_dir_all(elsewhere.join("dist")).unwrap();
        std::fs::write(elsewhere.join("dist/index.html"), "planted").unwrap();
        let hash = crate::cli::install::artifact::sha256_hex(&bytes);
        let root = home.join(".konductor/canvas");
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&root)
            .unwrap();
        let dir = root.join(format!("{}-{}", env!("CARGO_PKG_VERSION"), &hash[..12]));
        std::os::unix::fs::symlink(&elsewhere, &dir).unwrap();
        let why = find_page(None, Some(&home), &bytes).expect_err("refused");
        assert!(why.contains("is a link or not a folder"), "{why}");
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
        let _ = std::fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn a_canvas_folder_that_is_a_link_is_refused() {
        let source = page_folder("link-src");
        let bytes = packed(&source);
        let home = page_folder("link-home");
        let elsewhere = page_folder("link-elsewhere");
        let hash = crate::cli::install::artifact::sha256_hex(&bytes);
        let planted = elsewhere.join(format!(
            "{}-{}/dist",
            env!("CARGO_PKG_VERSION"),
            &hash[..12]
        ));
        std::fs::create_dir_all(&planted).unwrap();
        std::fs::write(planted.join("index.html"), "planted").unwrap();
        std::fs::create_dir_all(home.join(".konductor")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, home.join(".konductor/canvas")).unwrap();
        let found = find_page(Some(home.join("no-dist")), Some(&home), &bytes);
        assert!(found.is_err(), "served {found:?}");
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
        let _ = std::fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn first_starts_at_once_all_get_the_page_and_leave_one_folder() {
        for round in 0..5 {
            let source = page_folder(&format!("race-src-{round}"));
            let bytes = std::sync::Arc::new(packed(&source));
            let home = std::sync::Arc::new(page_folder(&format!("race-home-{round}")));
            let threads: Vec<_> = (0..8)
                .map(|_| {
                    let (bytes, home) = (bytes.clone(), home.clone());
                    std::thread::spawn(move || {
                        find_page(Some(home.join("no-dist")), Some(&home), &bytes)
                    })
                })
                .collect();
            for thread in threads {
                assert!(thread.join().unwrap().unwrap().is_some());
            }
            let left = std::fs::read_dir(home.join(".konductor/canvas"))
                .unwrap()
                .count();
            assert_eq!(left, 1);
            let _ = std::fs::remove_dir_all(&source);
            let _ = std::fs::remove_dir_all(&*home);
        }
    }

    #[test]
    fn first_starts_at_once_on_a_folder_with_no_page() {
        let mut errors = Vec::new();
        for round in 0..60 {
            let source = page_folder(&format!("srace-src-{round}"));
            let bytes = std::sync::Arc::new(packed(&source));
            let home = std::sync::Arc::new(page_folder(&format!("srace-home-{round}")));
            let dir = version_folder(&home, &bytes);
            std::fs::create_dir_all(dir.join("dist/assets")).unwrap();
            std::fs::write(dir.join("dist/assets/app.js"), "left over").unwrap();
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
            }
            let threads: Vec<_> = (0..8)
                .map(|_| {
                    let (bytes, home) = (bytes.clone(), home.clone());
                    std::thread::spawn(move || {
                        let page = find_page(None, Some(&home), &bytes)?.unwrap();
                        // `view_in` checks the page next; a later start must not have moved it away.
                        match unsafe_page_entry(&page, MAX_SCANNED_PAGE_ENTRIES) {
                            Some(found) => {
                                Err(format!("{} {}", found.path.display(), found.reason))
                            }
                            None if !page.join("index.html").is_file() => {
                                Err("no index.html".into())
                            }
                            None => Ok(()),
                        }
                    })
                })
                .collect();
            for thread in threads {
                if let Err(e) = thread.join().unwrap() {
                    errors.push(e);
                }
            }
            assert!(dir.join("dist/index.html").is_file());
            let _ = std::fs::remove_dir_all(&source);
            let _ = std::fs::remove_dir_all(&*home);
        }
        assert!(
            errors.is_empty(),
            "{} errors, first: {:?}",
            errors.len(),
            errors.first()
        );
    }

    #[test]
    fn starts_get_the_page_while_another_start_keeps_moving_it_aside() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let source = page_folder("mover-src");
        let bytes = std::sync::Arc::new(packed(&source));
        let home = std::sync::Arc::new(page_folder("mover-home"));
        find_page(None, Some(&home), &bytes).unwrap();
        let dir = version_folder(&home, &bytes);
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let mover = {
            let (dir, stop) = (dir.clone(), stop.clone());
            std::thread::spawn(move || {
                let aside = dir.with_file_name("mover");
                while !stop.load(Ordering::Relaxed) {
                    if std::fs::rename(&dir, &aside).is_ok()
                        && std::fs::rename(&aside, &dir).is_err()
                    {
                        let _ = std::fs::remove_dir_all(&aside);
                    }
                }
            })
        };
        let starts: Vec<_> = (0..4)
            .map(|_| {
                let (bytes, home) = (bytes.clone(), home.clone());
                std::thread::spawn(move || {
                    // A mover that never stops can use up the tries under load; only a lost folder is this race.
                    (0..300)
                        .filter_map(|_| find_page(None, Some(&home), &bytes).err())
                        .filter(|why| why.contains("No such file or directory"))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        let errors: Vec<_> = starts
            .into_iter()
            .flat_map(|start| start.join().unwrap())
            .collect();
        stop.store(true, Ordering::Relaxed);
        mover.join().unwrap();
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&*home);
        assert!(
            errors.is_empty(),
            "{} errors, first: {:?}",
            errors.len(),
            errors.first()
        );
    }

    #[test]
    fn landing_refuses_a_version_folder_link_to_a_page() {
        let home = page_folder("land-link-home");
        let outside = page_folder("land-link-outside");
        std::fs::create_dir_all(outside.join("dist")).unwrap();
        std::fs::write(outside.join("dist/index.html"), "planted").unwrap();
        let root = home.join("canvas");
        let staging = root.join("staging/dist");
        std::fs::create_dir_all(&staging).unwrap();
        std::fs::write(staging.join("index.html"), "x").unwrap();
        let dir = root.join("version");
        std::os::unix::fs::symlink(&outside, &dir).unwrap();
        let why = land(&root.join("staging"), &root, &dir).expect_err("refused");
        assert!(why.contains("is a link"), "{why}");
        assert!(outside.join("dist/index.html").is_file());
        let _ = std::fs::remove_dir_all(&outside);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_page_that_is_there_is_served_while_another_start_holds_the_unpack_lock() {
        let source = page_folder("held-src");
        let bytes = packed(&source);
        let home = page_folder("held-home");
        let page = find_page(None, Some(&home), &bytes).unwrap();
        let konductor = home.join(".konductor");
        let _held =
            crate::cli::config_lock::acquire_named(&konductor, ".canvas-unpack.lock").unwrap();
        // A lock file this start cannot open, such as one left by a run as another user.
        set_mode(&konductor.join(".canvas-unpack.lock"), 0o444);
        let started = std::time::Instant::now();
        assert_eq!(find_page(None, Some(&home), &bytes).unwrap(), page);
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_start_that_cannot_open_the_unpack_lock_names_the_lock_file() {
        let source = page_folder("no-lock-src");
        let bytes = packed(&source);
        let home = page_folder("no-lock-home");
        version_folder(&home, &bytes);
        let lock = home.join(".konductor/.canvas-unpack.lock");
        std::fs::write(&lock, "").unwrap();
        set_mode(&lock, 0o444);
        // Root opens it anyway, so there is nothing to check.
        if std::fs::OpenOptions::new().write(true).open(&lock).is_ok() {
            return;
        }
        let why = find_page(None, Some(&home), &bytes).expect_err("refused");
        assert!(
            why.contains(&format!("Remove {} and run", lock.display())),
            "{why}"
        );
        assert!(!why.contains("config lock"), "{why}");
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_start_that_waits_out_the_unpack_lock_says_another_start_has_it() {
        let source = page_folder("wait-src");
        let bytes = packed(&source);
        let home = page_folder("wait-home");
        version_folder(&home, &bytes);
        let _held =
            crate::cli::config_lock::acquire_named(&home.join(".konductor"), ".canvas-unpack.lock")
                .unwrap();
        let why = find_page(None, Some(&home), &bytes).expect_err("timed out");
        assert!(
            why.starts_with("Another `flow view` was still unpacking"),
            "{why}"
        );
        assert!(!why.contains("Remove "), "{why}");
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn an_open_version_folder_with_no_page_is_refused_and_kept() {
        use std::os::unix::fs::PermissionsExt;
        let source = page_folder("sopen-src");
        let bytes = packed(&source);
        let home = page_folder("sopen-home");
        let dir = version_folder(&home, &bytes);
        std::fs::create_dir_all(dir.join("dist")).unwrap();
        std::fs::write(dir.join("dist/app.js"), "planted").unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        let why = find_page(None, Some(&home), &bytes).expect_err("refused");
        assert!(why.contains("is open to other users"), "{why}");
        assert_eq!(
            std::fs::read_to_string(dir.join("dist/app.js")).unwrap(),
            "planted"
        );
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_file_at_the_version_folder_is_refused_and_kept() {
        let source = page_folder("sfile-src");
        let bytes = packed(&source);
        let home = page_folder("sfile-home");
        let dir = version_folder(&home, &bytes);
        std::fs::write(&dir, "a file").unwrap();
        let why = find_page(None, Some(&home), &bytes).expect_err("refused");
        assert!(why.contains("is a link or not a folder"), "{why}");
        assert_eq!(std::fs::read_to_string(&dir).unwrap(), "a file");
        let _ = std::fs::remove_dir_all(&source);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn two_builds_of_one_version_get_two_folders() {
        let one = page_folder("two-a");
        let two = page_folder("two-b");
        std::fs::write(two.join("index.html"), "<html>b</html>").unwrap();
        let home = page_folder("two-home");
        let a = find_page(None, Some(&home), &packed(&one))
            .unwrap()
            .unwrap();
        let b = find_page(None, Some(&home), &packed(&two))
            .unwrap()
            .unwrap();
        assert_ne!(a, b);
        assert_eq!(
            std::fs::read_to_string(b.join("index.html")).unwrap(),
            "<html>b</html>"
        );
        let _ = std::fs::remove_dir_all(&one);
        let _ = std::fs::remove_dir_all(&two);
        let _ = std::fs::remove_dir_all(&home);
    }
}

/// The question that `flow view` puts for a Run from the page: when it is asked, and what is handed to the person.
#[cfg(test)]
mod ask_tests {
    use super::*;
    use std::sync::Mutex;
    use workflow_core::ports::{Claim, LockRecord, Owner};

    const X: &str = concat!(
        "format: konductor/1\n",
        "name: x\n",
        "version: 0.1.0\n",
        "intent:\n",
        "  outcome: Project\n",
        "stages:\n",
        "  - name: write\n",
        "    agent: k-developer\n",
        "    prompt: PAGE-WRITTEN-PROMPT\n"
    );

    /// What the person was asked about.
    #[derive(Default)]
    struct Heard {
        offers: Mutex<Vec<(String, String, Option<String>)>>,
    }

    struct Person {
        heard: Arc<Heard>,
        answer: TrustAnswer,
    }

    impl TrustAsker for Person {
        fn ask(&self, offer: &trust_ask::TrustOffer) -> TrustAnswer {
            self.heard.offers.lock().unwrap().push((
                offer.name.clone(),
                offer.hash.clone(),
                offer.shown.clone(),
            ));
            self.answer
        }
    }

    struct Bench {
        top: PathBuf,
        repo: PathBuf,
        home: PathBuf,
        heard: Arc<Heard>,
    }

    impl Bench {
        fn new(label: &str) -> Bench {
            let top = std::env::temp_dir().join(format!(
                "konductor-view-ask-{label}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            let repo = top.join("repo");
            let home = top.join("home");
            std::fs::create_dir_all(repo.join(".git")).unwrap();
            std::fs::create_dir_all(repo.join(".konductor/workflows")).unwrap();
            std::fs::create_dir_all(home.join(".konductor")).unwrap();
            std::fs::write(repo.join(".konductor/workflows/x.yml"), X).unwrap();
            Bench {
                top,
                repo,
                home,
                heard: Arc::default(),
            }
        }

        fn entry(&self, run_root: Result<PathBuf, String>, answer: TrustAnswer) -> ViewEntry {
            ViewEntry {
                interrupt: Arc::new(AtomicBool::new(false)),
                cwd: self.repo.clone(),
                home: Some(self.home.clone()),
                choice: HarnessChoice::Fake {
                    script: PathBuf::from("script.json"),
                },
                end_leftovers: false,
                script: None,
                color: ColorMode::disabled(),
                run_root,
                asker: Box::new(Person {
                    heard: Arc::clone(&self.heard),
                    answer,
                }),
            }
        }

        /// What the server hands the entry for `x`, from the one read of the file.
        fn ask(&self, entry: &ViewEntry) -> TrustAnswer {
            let source = FileSource::under(&self.repo);
            let text =
                std::fs::read_to_string(self.repo.join(".konductor/workflows/x.yml")).unwrap();
            let found = workflow_adapters::Found {
                scope: Scope::Project,
                text,
                source,
            };
            let checked = workflow_core::check_text("x", &found.text, &found.source, None);
            assert!(checked.is_valid());
            let prepared = workflow_core::runner::prepare(
                checked.workflow.clone().unwrap(),
                Some("Say hello"),
                &std::collections::BTreeMap::new(),
            )
            .unwrap();
            let events = RunEvents::new(Arc::new(SystemClock));
            let request = StartRequest {
                name: "x",
                checked: &checked,
                found: &found,
                prepared: &prepared,
                events: &events,
                inputs: &workflow_core::input::StageInputs::new(),
                gates: &workflow_adapters::canvas::GateBox::new(),
            };
            entry.ask_to_trust(&request)
        }

        fn hash(&self, entry: &ViewEntry) -> String {
            let found = workflow_adapters::Found {
                scope: Scope::Project,
                text: X.to_string(),
                source: FileSource::under(&self.repo),
            };
            let checked = workflow_core::check_text("x", X, &found.source, None);
            let context = entry.context(&self.repo);
            assess_for(&context, &entry.choice, &checked, &found)
                .hash
                .unwrap()
        }
    }

    impl Drop for Bench {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.top);
        }
    }

    /// An asker with a question open: the person is reading.
    struct Reading;

    impl TrustAsker for Reading {
        fn ask(&self, _: &trust_ask::TrustOffer) -> TrustAnswer {
            TrustAnswer::Unavailable
        }
        fn is_open(&self) -> bool {
            true
        }
        fn begin(&self) -> Option<QuestionSlot> {
            None
        }
    }

    /// An asker that could ask a person now, as a terminal in its first minute would.
    struct Willing;

    impl TrustAsker for Willing {
        fn ask(&self, _: &trust_ask::TrustOffer) -> TrustAnswer {
            TrustAnswer::Unavailable
        }
        fn can_ask(&self, _: &trust_ask::BytesId) -> bool {
            true
        }
    }

    /// What the entry says about `text` as a document of `scope` under `name`. `run_check` adds a `run` check, which
    /// makes a workflow of the user or the Library need trust.
    fn trust_state_of(
        bench: &Bench,
        entry: &ViewEntry,
        name: &str,
        scope: Scope,
        text: &str,
        run_check: bool,
    ) -> TrustState {
        let found = workflow_adapters::Found {
            scope,
            text: text.to_string(),
            source: FileSource::under(&bench.repo),
        };
        let mut checked = workflow_core::check_text(name, text, &found.source, None);
        if run_check {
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
        }
        entry.trust_state(name, &checked, &found)
    }

    fn record_for(bench: &Bench, entry: &ViewEntry, name: &str, hash: &str) {
        let key = repo_key(&entry.context(&bench.repo)).unwrap();
        FileTrustStore::new(Some(&bench.home))
            .record(&key, name, hash)
            .unwrap();
    }

    #[test]
    fn a_project_file_is_trusted_for_the_bytes_that_were_recorded_and_for_no_others() {
        let bench = Bench::new("state-bytes");
        let mut entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::No);
        entry.asker = Box::new(Willing);
        let project = |text: &str| trust_state_of(&bench, &entry, "x", Scope::Project, text, false);
        // No record yet: not trusted, and a person could be asked.
        assert_eq!(
            project(X),
            TrustState {
                trusted: false,
                can_ask: true
            }
        );
        record_for(&bench, &entry, "x", &bench.hash(&entry));
        assert!(project(X).trusted);
        // One byte more or less is other bytes, and the record is for the first.
        assert!(!project(&X.replace("Project", "Projecs")).trusted);
        assert!(!project(&format!("{X}\n")).trusted);
    }

    #[test]
    fn the_state_agrees_with_what_a_start_decides_about_trust() {
        let bench = Bench::new("state-start");
        let entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::No);
        let hash = bench.hash(&entry);
        let found = workflow_adapters::Found {
            scope: Scope::Project,
            text: X.to_string(),
            source: FileSource::under(&bench.repo),
        };
        let checked = workflow_core::check_text("x", X, &found.source, None);
        let prepared = workflow_core::runner::prepare(
            checked.workflow.clone().unwrap(),
            Some("Say hello"),
            &std::collections::BTreeMap::new(),
        )
        .unwrap();
        let events = RunEvents::new(Arc::new(SystemClock));
        let request = StartRequest {
            name: "x",
            checked: &checked,
            found: &found,
            prepared: &prepared,
            events: &events,
            inputs: &workflow_core::input::StageInputs::new(),
            gates: &workflow_adapters::canvas::GateBox::new(),
        };
        let untrusted =
            |entry: &ViewEntry| matches!(entry.start(&request), Err(StartRefusal::TrustRequired));
        assert!(untrusted(&entry));
        assert!(!entry.trust_state("x", &checked, &found).trusted);
        record_for(&bench, &entry, "x", &hash);
        assert!(!untrusted(&entry));
        assert!(entry.trust_state("x", &checked, &found).trusted);
        // A record of another hash does not trust these bytes in either.
        record_for(&bench, &entry, "x", &"ab12cd34".repeat(8));
        assert!(untrusted(&entry));
        assert!(!entry.trust_state("x", &checked, &found).trusted);
    }

    #[test]
    fn the_state_agrees_with_a_start_for_shipped_and_user_files_too() {
        // (label, scope, whether a `run` check is added): a Shipped file and a User file need trust only with a `run`
        // check, and their record is keyed by `found.reference`, which is `library/x` for a Shipped file.
        let cases = [
            ("shipped-run", Scope::Shipped, true),
            ("shipped-plain", Scope::Shipped, false),
            ("user-run", Scope::User, true),
            ("user-plain", Scope::User, false),
        ];
        for (label, scope, run_check) in cases {
            let bench = Bench::new(label);
            let entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::No);
            let found = workflow_adapters::Found {
                scope,
                text: X.to_string(),
                source: FileSource::under(&bench.repo),
            };
            let mut checked = workflow_core::check_text("x", X, &found.source, None);
            if run_check {
                checked.workflow.as_mut().unwrap().intent.accept.push(
                    workflow_core::model::Check {
                        id: "tests-pass".to_string(),
                        kind: workflow_core::model::CheckKind::Run(vec!["make".to_string()]),
                    },
                );
            }
            let prepared = workflow_core::runner::prepare(
                checked.workflow.clone().unwrap(),
                Some("Say hello"),
                &std::collections::BTreeMap::new(),
            )
            .unwrap();
            let events = RunEvents::new(Arc::new(SystemClock));
            let request = StartRequest {
                name: "x",
                checked: &checked,
                found: &found,
                prepared: &prepared,
                events: &events,
                inputs: &workflow_core::input::StageInputs::new(),
                gates: &workflow_adapters::canvas::GateBox::new(),
            };
            let untrusted = |entry: &ViewEntry| {
                matches!(entry.start(&request), Err(StartRefusal::TrustRequired))
            };
            let state = |entry: &ViewEntry| entry.trust_state("x", &checked, &found).trusted;
            // A file that needs no trust starts, and the state says so.
            assert_eq!(untrusted(&entry), !state(&entry), "{label}: no record");
            if !run_check {
                assert!(state(&entry), "{label}: needs no trust");
                continue;
            }
            assert!(!state(&entry), "{label}: a `run` check needs a record");
            // The record of another name does not trust it in either.
            record_for(&bench, &entry, "other", &"ab12cd34".repeat(8));
            assert_eq!(untrusted(&entry), !state(&entry), "{label}: other name");
            assert!(!state(&entry), "{label}: other name");
            let hash = assess_for(&entry.context(&bench.repo), &entry.choice, &checked, &found)
                .hash
                .unwrap();
            record_for(&bench, &entry, &found.reference("x"), &hash);
            assert!(!untrusted(&entry), "{label}: recorded");
            assert!(state(&entry), "{label}: recorded");
        }
    }

    #[test]
    fn a_library_entry_is_trusted_by_the_record_of_library_slash_name() {
        let bench = Bench::new("state-library");
        let entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::No);
        let library = |run_check: bool| {
            trust_state_of(&bench, &entry, "x", Scope::Shipped, X, run_check).trusted
        };
        // A Library entry with no `run` check and no tool configuration needs nothing.
        assert!(library(false));
        // With a `run` check it needs the record that `start` reads, under `library/x`.
        assert!(!library(true));
        record_for(&bench, &entry, "x", &bench.hash(&entry));
        assert!(!library(true), "the record of a project file `x` is not it");
        let found = workflow_adapters::Found {
            scope: Scope::Shipped,
            text: X.to_string(),
            source: FileSource::under(&bench.repo),
        };
        let mut checked = workflow_core::check_text("x", X, &found.source, None);
        checked
            .workflow
            .as_mut()
            .unwrap()
            .intent
            .accept
            .push(workflow_core::model::Check {
                id: "tests-pass".to_string(),
                kind: workflow_core::model::CheckKind::Run(vec!["make".to_string()]),
            });
        let hash = assess_for(&entry.context(&bench.repo), &entry.choice, &checked, &found)
            .hash
            .unwrap();
        record_for(&bench, &entry, "library/x", &hash);
        assert!(library(true));
    }

    #[test]
    fn anything_that_cannot_be_assessed_is_not_trusted_and_the_default_asker_asks_no_one() {
        let bench = Bench::new("state-none");
        let none = TrustState::default();
        // Not in a project: no record can be keyed.
        let no_root = bench.entry(Err("Start in a project.".to_string()), TrustAnswer::No);
        assert_eq!(
            trust_state_of(&bench, &no_root, "x", Scope::Project, X, false),
            none
        );
        // A text that does not check.
        let entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::No);
        let found = workflow_adapters::Found {
            scope: Scope::Project,
            text: "format: konductor/1\n".to_string(),
            source: FileSource::under(&bench.repo),
        };
        let checked = workflow_core::check_text("x", &found.text, &found.source, None);
        assert!(!checked.is_valid());
        assert_eq!(entry.trust_state("x", &checked, &found), none);
        // An asker that does not implement `can_ask` says false.
        assert!(!trust_state_of(&bench, &entry, "x", Scope::Project, X, false).can_ask);
    }

    #[test]
    fn a_state_writes_no_record_and_asks_nobody() {
        let bench = Bench::new("state-reads");
        let entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::Yes);
        let _ = trust_state_of(&bench, &entry, "x", Scope::Project, X, false);
        assert!(bench.heard.offers.lock().unwrap().is_empty());
        let key = repo_key(&entry.context(&bench.repo)).unwrap();
        assert_eq!(
            FileTrustStore::new(Some(&bench.home)).recorded(&key, "x"),
            None
        );
    }

    #[test]
    fn a_start_while_a_question_is_open_is_refused_as_pending_and_starts_nothing() {
        let bench = Bench::new("pending");
        let mut entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::No);
        entry.asker = Box::new(Reading);
        let found = workflow_adapters::Found {
            scope: Scope::Project,
            text: X.to_string(),
            source: FileSource::under(&bench.repo),
        };
        let checked = workflow_core::check_text("x", X, &found.source, None);
        let prepared = workflow_core::runner::prepare(
            checked.workflow.clone().unwrap(),
            Some("Say hello"),
            &std::collections::BTreeMap::new(),
        )
        .unwrap();
        let events = RunEvents::new(Arc::new(SystemClock));
        let request = StartRequest {
            name: "x",
            checked: &checked,
            found: &found,
            prepared: &prepared,
            events: &events,
            inputs: &workflow_core::input::StageInputs::new(),
            gates: &workflow_adapters::canvas::GateBox::new(),
        };
        assert!(matches!(
            entry.start(&request),
            Err(StartRefusal::TrustPending)
        ));
        // The place for another question is taken too, so the server answers `trust_pending` to that start as well.
        assert!(entry.begin_question().is_none());
        assert!(!bench.repo.join(".konductor/runs").exists());
    }

    #[test]
    fn an_untrusted_workflow_is_put_to_the_person_with_its_prompts_and_the_answer_is_theirs() {
        let bench = Bench::new("asks");
        for answer in [TrustAnswer::Yes, TrustAnswer::No, TrustAnswer::TimedOut] {
            let entry = bench.entry(Ok(bench.repo.clone()), answer);
            assert_eq!(bench.ask(&entry), answer);
        }
        let offers = bench.heard.offers.lock().unwrap();
        assert_eq!(offers.len(), 3);
        let (name, hash, shown) = &offers[0];
        assert_eq!(name, "x");
        assert_eq!(hash.len(), 64);
        let shown = shown.as_deref().unwrap();
        assert!(shown.starts_with("First use of 'x'."), "{shown}");
        assert!(shown.contains("PAGE-WRITTEN-PROMPT"), "{shown}");
    }

    #[test]
    fn a_changed_workflow_says_which_hash_it_was_trusted_at() {
        let bench = Bench::new("changed");
        let entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::No);
        let key = repo_key(&entry.context(&bench.repo)).unwrap();
        FileTrustStore::new(Some(&bench.home))
            .record(&key, "x", &"ab12cd34".repeat(8))
            .unwrap();
        assert_eq!(bench.ask(&entry), TrustAnswer::No);
        let offers = bench.heard.offers.lock().unwrap();
        let shown = offers[0].2.as_deref().unwrap();
        assert!(
            shown.starts_with("'x' was trusted at ab12cd34, now changed."),
            "{shown}"
        );
    }

    #[test]
    fn no_question_while_a_run_holds_the_lock() {
        let bench = Bench::new("locked");
        let entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::Yes);
        // A run holds the workspace lock, as a run of this or another process does.
        let _store = FileRunStore::open(&bench.repo).unwrap();
        let mut lock = FileRunLock::new(&bench.repo);
        let record = LockRecord {
            owner: Owner {
                pid: std::process::id(),
                started: "2026-01-01T00:00:00Z".to_string(),
            },
            run_id: "20260101T000000Z-aaaaaaaa".to_string(),
        };
        assert!(matches!(lock.try_claim(&record), Ok(Claim::Acquired)));
        assert_eq!(bench.ask(&entry), TrustAnswer::Locked);
        assert!(bench.heard.offers.lock().unwrap().is_empty());
        // With the lock given back the same call asks.
        lock.release();
        assert_eq!(bench.ask(&entry), TrustAnswer::Yes);
        assert_eq!(bench.heard.offers.lock().unwrap().len(), 1);
    }

    #[test]
    fn no_question_when_nothing_can_key_a_record() {
        let bench = Bench::new("nokey");
        // No project root: the run is refused with the sentence of the root, and nothing is asked.
        let entry = bench.entry(
            Err("Start flow view in a project.".to_string()),
            TrustAnswer::Yes,
        );
        assert_eq!(bench.ask(&entry), TrustAnswer::Unavailable);
        // A repository whose root cannot be written as text cannot key a record.
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            let odd = bench
                .top
                .join(std::ffi::OsStr::from_bytes(b"odd-\xff-repo"));
            // Some file systems refuse such a name with EILSEQ (84 on Linux, 92 on macOS APFS).
            match std::fs::create_dir_all(odd.join(".git")) {
                Err(e) if matches!(e.raw_os_error(), Some(84 | 92)) => {}
                made => {
                    made.unwrap();
                    std::fs::create_dir_all(odd.join(".konductor/workflows")).unwrap();
                    std::fs::write(odd.join(".konductor/workflows/x.yml"), X).unwrap();
                    let mut entry = bench.entry(Ok(odd.clone()), TrustAnswer::Yes);
                    entry.cwd = odd;
                    assert_eq!(bench.ask(&entry), TrustAnswer::Unavailable);
                }
            }
        }
        assert!(bench.heard.offers.lock().unwrap().is_empty());
    }

    #[test]
    fn a_workflow_that_is_trusted_by_a_record_made_elsewhere_is_not_asked_about() {
        let bench = Bench::new("elsewhere");
        let entry = bench.entry(Ok(bench.repo.clone()), TrustAnswer::No);
        assert_eq!(bench.ask(&entry), TrustAnswer::No);
        // `flow trust x` in another terminal.
        let key = repo_key(&entry.context(&bench.repo)).unwrap();
        FileTrustStore::new(Some(&bench.home))
            .record(&key, "x", &bench.hash(&entry))
            .unwrap();
        assert_eq!(bench.ask(&entry), TrustAnswer::Unavailable);
        assert_eq!(bench.heard.offers.lock().unwrap().len(), 1);
    }
}
