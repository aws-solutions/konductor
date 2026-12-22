// SPDX-License-Identifier: Apache-2.0
//! Run state on disk: `<project root>/.konductor/runs/<run-id>/state.json`, with `workflow.yml` beside it (the exact text
//! of the workflow the run started from), `params.json` (the value of each param the run started with) and
//! `stages/<index>-<stage>.jsonl` for what each stage's session gave back, git-ignored through
//! `.konductor/.gitignore`.
//!
//! Each state write also appends the stage changes it makes to `events.jsonl` in the same folder (see
//! [`crate::run_events`]), after the state is in place. The state is the truth: a failed append is reported on standard
//! error and does not fail the write.
//!
//! Nothing is read or written through a link: `.konductor`, `runs`, a run folder, each file in it, `.gitignore`,
//! `stages` and each stage file must each be what they say, or the store refuses. A state document is replaced as
//! one step: it is written to a new file in the same folder and renamed over the old one.
//!
//! The one thing in a run folder that a process without the workspace lock writes is the stop marker (see
//! [`crate::stop`]). The store only looks at it.

use std::collections::hash_map::RandomState;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::hash::{BuildHasher, Hasher};
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use workflow_core::events::{Event, MAX_RECORD_BYTES};
use workflow_core::json::{self, Json};
use workflow_core::limits::MAX_FILE_BYTES;
use workflow_core::ports::{Clock, PortError, RunStore};
use workflow_core::rules::{is_name, is_param_name};
use workflow_core::run::Run;
use workflow_core::time::is_run_id;

use crate::clock::SystemClock;
use crate::file_source::same_file;
use crate::run_events::{append_missing, read_log, EventSink, NoEvents, EVENTS_FILE};
use crate::stop::StopMarker;

/// The folder under the project root that holds the runs.
pub const RUNS_DIR: &str = ".konductor/runs";
/// The file in each run folder that holds its state.
pub const STATE_FILE: &str = "state.json";
/// The file in each run folder that holds the exact text of the workflow the run started from.
pub const WORKFLOW_FILE: &str = "workflow.yml";
/// The file in each run folder that holds the value of each param the run started with. Values may be secrets, so it
/// is private to the owner and never logged.
pub const PARAMS_FILE: &str = "params.json";
/// The folder in each run folder that holds one output file for each stage whose session ended.
pub const STAGES_DIR: &str = "stages";
/// The line in `.konductor/.gitignore` that keeps the runs out of git.
pub const RUNS_IGNORE_PATTERN: &str = "runs/";

/// A state document bigger than this is not read.
const MAX_STATE_BYTES: u64 = 16 * 1024 * 1024;
/// A `.konductor/.gitignore` bigger than this is not read or changed.
const MAX_GITIGNORE_BYTES: u64 = 1024 * 1024;
/// How many ids [`FileRunStore::reserve`] tries before it gives up.
const RESERVE_ATTEMPTS: usize = 16;
/// How many temp names [`write_replacing`] tries before it gives up.
const TEMP_ATTEMPTS: usize = 16;
const SUFFIX_CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";

/// The run folders of one project.
#[derive(Debug, Clone)]
pub struct FileRunStore {
    runs: PathBuf,
    sink: Arc<dyn EventSink>,
    /// The runs whose failed append this store has already told, so a run that fails at every write tells it once.
    warned: BTreeSet<String>,
}

impl FileRunStore {
    /// Gets `<project_root>/.konductor/runs/` ready: makes sure `.konductor/.gitignore` ignores `runs/` (see
    /// [`ensure_runs_ignored`]) and then makes the folder, so the runs are never there without the ignore line.
    pub fn open(project_root: &Path) -> Result<FileRunStore, PortError> {
        ensure_runs_ignored(project_root)?;
        let runs = project_root.join(RUNS_DIR);
        make_dir(&runs)?;
        Ok(FileRunStore::at(runs))
    }

    /// The store of a project that already has `.konductor/runs/`, or `None` if it has none. Nothing is made, so a
    /// reader does not leave a folder behind in a project that never ran anything.
    pub fn existing(project_root: &Path) -> Result<Option<FileRunStore>, PortError> {
        let runs = project_root.join(RUNS_DIR);
        match fs::symlink_metadata(&runs) {
            Ok(meta) if meta.is_dir() => Ok(Some(FileRunStore::at(runs))),
            Ok(_) => Err(PortError(format!(
                "{} is not a folder (a link is not followed)",
                runs.display()
            ))),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(io_error("could not read", &runs, e)),
        }
    }

    fn at(runs: PathBuf) -> FileRunStore {
        FileRunStore {
            runs,
            sink: Arc::new(NoEvents),
            warned: BTreeSet::new(),
        }
    }

    /// The store with `sink` told about each event it appends and asked for its number.
    pub fn with_sink(mut self, sink: Arc<dyn EventSink>) -> FileRunStore {
        self.sink = sink;
        self
    }

    /// Appends the events that the state of a run has and its log lacks. A write of the state does this itself. This is
    /// for a reader that finds the log behind the state, such as one left by a crash between the two writes. It is safe
    /// to call twice, and a log that is ahead of the state is left as it is.
    ///
    /// Only the holder of the workspace lock may call it. That lock is what keeps another process from appending to the
    /// same run at the same time, and this method does not check it.
    pub fn reconcile_events(&self, run_id: &str) -> Result<(), PortError> {
        let Some(text) = self.read_state(run_id)? else {
            return Ok(());
        };
        let Some(run) = Run::from_text(&text) else {
            return Ok(());
        };
        let dir = self.run_dir(run_id)?;
        append_missing(&dir, run_id, &run, &*self.sink, SystemClock.now_ms())
    }

    /// The loops of the workflow kept for `run`, for the catch-up of its log. A run whose copy cannot be read has none.
    pub fn loop_spans(&self, run: &Run) -> Vec<workflow_core::events::LoopSpan> {
        self.run_dir(&run.run_id)
            .map(|dir| crate::run_events::run_loop_spans(&dir))
            .unwrap_or_default()
    }

    /// The names of the gates of the workflow kept for `run`, for the catch-up of its log.
    pub fn gate_names(&self, run: &Run) -> std::collections::BTreeSet<String> {
        self.run_dir(&run.run_id)
            .map(|dir| crate::run_events::run_gate_names(&dir))
            .unwrap_or_default()
    }

    /// The events in the log of a run, in file order. A line that is not an event is skipped, and so is one whose
    /// number does not rise. A run with no log has none, and a link, a pipe or a file over 1 MiB is an error.
    pub fn read_events(&self, run_id: &str) -> Result<Vec<Event>, PortError> {
        let path = self.run_dir(run_id)?.join(EVENTS_FILE);
        Ok(read_log(&path, false)?.events)
    }

    /// `<project root>/.konductor/runs`.
    pub fn runs_dir(&self) -> &Path {
        &self.runs
    }

    fn run_dir(&self, run_id: &str) -> Result<PathBuf, PortError> {
        if !is_run_id(run_id) {
            return Err(PortError(format!("`{run_id}` is not a run id")));
        }
        let dir = self.runs.join(run_id);
        match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() => Ok(dir),
            Ok(_) => Err(PortError(format!("{} is not a folder", dir.display()))),
            Err(e) => Err(io_error("could not read", &dir, e)),
        }
    }
}

impl RunStore for FileRunStore {
    fn reserve(&mut self, prefix: &str) -> Result<String, PortError> {
        for _ in 0..RESERVE_ATTEMPTS {
            let run_id = format!("{prefix}-{}", random_suffix());
            match create_private_dir(&self.runs.join(&run_id)) {
                Ok(()) => return Ok(run_id),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(io_error("could not make a folder in", &self.runs, e)),
            }
        }
        Err(PortError(format!(
            "could not find a free run id in {}",
            self.runs.display()
        )))
    }

    fn discard(&mut self, run_id: &str) -> Result<(), PortError> {
        let dir = self.run_dir(run_id)?;
        // The copy of the workflow and the params that a start wrote before its state failed go too, but only while
        // there is no state: a run with a state is never lost here. `remove_dir` removes only an empty folder.
        let no_state = fs::symlink_metadata(dir.join(STATE_FILE))
            .is_err_and(|e| e.kind() == ErrorKind::NotFound);
        for name in [WORKFLOW_FILE, PARAMS_FILE] {
            let file = dir.join(name);
            if no_state && fs::symlink_metadata(&file).is_ok_and(|meta| meta.is_file()) {
                let _ = fs::remove_file(&file);
            }
        }
        fs::remove_dir(&dir).map_err(|e| io_error("could not remove", &dir, e))
    }

    fn write_workflow(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        let dir = self.run_dir(run_id)?;
        write_replacing_with(
            &dir.join(WORKFLOW_FILE),
            text.as_bytes(),
            Some(PRIVATE_FILE),
            temp_path,
        )
    }

    /// The copy is read like the state: a link, another kind of file, a file over the size limit of a workflow and a
    /// text that is not UTF-8 are errors, and nothing is read through a link.
    fn read_workflow(&self, run_id: &str) -> Result<Option<String>, PortError> {
        let path = self.run_dir(run_id)?.join(WORKFLOW_FILE);
        read_regular(&path, MAX_FILE_BYTES as u64)
    }

    fn write_params(
        &mut self,
        run_id: &str,
        params: &BTreeMap<String, String>,
    ) -> Result<(), PortError> {
        let dir = self.run_dir(run_id)?;
        let document = Json::Object(
            params
                .iter()
                .map(|(name, value)| (name.clone(), Json::str(value)))
                .collect(),
        );
        write_replacing_with(
            &dir.join(PARAMS_FILE),
            document.compact().as_bytes(),
            Some(PRIVATE_FILE),
            temp_path,
        )
    }

    /// The params are read like the state, and a document that is not an object of param names to strings is an
    /// error. No message holds a value.
    fn read_params(&self, run_id: &str) -> Result<Option<BTreeMap<String, String>>, PortError> {
        let path = self.run_dir(run_id)?.join(PARAMS_FILE);
        let Some(text) = read_regular(&path, MAX_STATE_BYTES)? else {
            return Ok(None);
        };
        let not_params = || PortError(format!("{} is not a params document", path.display()));
        let Ok(Json::Object(entries)) = json::parse(&text) else {
            return Err(not_params());
        };
        entries
            .into_iter()
            .map(|(name, value)| match value {
                Json::Str(value) if is_param_name(&name) => Ok((name, value)),
                _ => Err(not_params()),
            })
            .collect::<Result<_, _>>()
            .map(Some)
    }

    fn write_state(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        let dir = self.run_dir(run_id)?;
        write_replacing_with(
            &dir.join(STATE_FILE),
            text.as_bytes(),
            Some(PRIVATE_FILE),
            temp_path,
        )?;
        remove_stale_temps(&dir);
        if let Some(run) = Run::from_text(text) {
            if let Err(error) =
                append_missing(&dir, run_id, &run, &*self.sink, SystemClock.now_ms())
            {
                if self.warned.insert(run_id.to_string()) {
                    let _ = writeln!(std::io::stderr(), "{}", events_warning(run_id, &error));
                }
            }
        }
        Ok(())
    }

    fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError> {
        let path = self.run_dir(run_id)?.join(STATE_FILE);
        read_regular(&path, MAX_STATE_BYTES)
    }

    fn list(&self) -> Result<Vec<String>, PortError> {
        let entries =
            fs::read_dir(&self.runs).map_err(|e| io_error("could not read", &self.runs, e))?;
        let mut ids = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|e| io_error("could not read", &self.runs, e))?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
            if is_dir && is_run_id(&name) {
                ids.push(name);
            }
        }
        ids.sort();
        Ok(ids)
    }

    fn stop_requested(&self, run_id: &str) -> bool {
        self.run_dir(run_id)
            .is_ok_and(|dir| StopMarker::in_run_dir(&dir).is_requested())
    }

    /// A failed write is one line on standard error, which names the run and the stage.
    fn write_stage_output(
        &mut self,
        run_id: &str,
        index: usize,
        stage: &str,
        text: &str,
    ) -> Result<(), PortError> {
        self.write_stage_pass_output(run_id, index, stage, 1, text)
    }

    fn write_stage_pass_output(
        &mut self,
        run_id: &str,
        index: usize,
        stage: &str,
        iteration: u32,
        text: &str,
    ) -> Result<(), PortError> {
        let written = self.write_stage_file(run_id, index, stage, iteration, text);
        if let Err(error) = &written {
            let _ = writeln!(
                std::io::stderr(),
                "warning: The output of stage `{stage}` of run {run_id} was not kept: {}",
                error.0
            );
        }
        written
    }

    /// A `stages` that is not a plain folder is left alone, and `remove_dir_all` removes a link inside it, never what
    /// the link points to.
    fn prune_stage_outputs(&mut self, keep: usize) {
        let Ok(ids) = self.list() else {
            return;
        };
        let old = ids.len().saturating_sub(keep);
        for run_id in &ids[..old] {
            let stages = self.runs.join(run_id).join(STAGES_DIR);
            if fs::symlink_metadata(&stages).is_ok_and(|meta| meta.is_dir()) {
                let _ = fs::remove_dir_all(&stages);
            }
        }
    }
}

impl FileRunStore {
    /// Writes `<run>/stages/<index>-<stage>.jsonl` (`<index>-<stage>.<iteration>.jsonl` from pass 2) as one step,
    /// private to the owner, through no link.
    fn write_stage_file(
        &self,
        run_id: &str,
        index: usize,
        stage: &str,
        iteration: u32,
        text: &str,
    ) -> Result<(), PortError> {
        if !is_name(stage) {
            return Err(PortError(format!("`{stage}` is not a stage name")));
        }
        let stages = self.run_dir(run_id)?.join(STAGES_DIR);
        // shortcut: `stages` is checked, then written into by path, so a swap in between is not seen, as for
        // `state.json`. Closing it needs `openat` on a folder handle.
        let short = |error: PortError| {
            PortError(error.0.replace(&stages.display().to_string(), STAGES_DIR))
        };
        make_private_dir(&stages).map_err(short)?;
        write_replacing_with(
            &stages.join(stage_file_name(index, stage, iteration)),
            text.as_bytes(),
            Some(PRIVATE_FILE),
            temp_path,
        )
        .map_err(short)
    }

    /// The path of the output file of stage `stage` at `index`, or `None` when the run has no `stages` folder. A
    /// `stage` that is not a name and a `stages` that is not a plain folder are refused.
    fn stage_path(
        &self,
        run_id: &str,
        index: usize,
        stage: &str,
        iteration: u32,
    ) -> Result<Option<PathBuf>, PortError> {
        if !is_name(stage) {
            return Err(PortError(format!("`{stage}` is not a stage name")));
        }
        let stages = self.run_dir(run_id)?.join(STAGES_DIR);
        // shortcut: a `stages` swapped for a link between this check and the open is followed. Only the owner of the run
        // folder can swap it; open by folder handle if that changes.
        match fs::symlink_metadata(&stages) {
            Ok(meta) if meta.is_dir() => {
                Ok(Some(stages.join(stage_file_name(index, stage, iteration))))
            }
            Ok(_) => Err(PortError(format!(
                "{} is not a folder (a link is not followed)",
                stages.display()
            ))),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(io_error("could not read", &stages, e)),
        }
    }

    /// The size in bytes of the output file of pass `iteration` of stage `stage` at `index`, or `None` when it has none
    /// that can be read: no file, or a link or other kind of file where it should be.
    pub fn stage_output_size(
        &self,
        run_id: &str,
        index: usize,
        stage: &str,
        iteration: u32,
    ) -> Option<u64> {
        let path = self.stage_path(run_id, index, stage, iteration).ok()??;
        fs::symlink_metadata(path)
            .ok()
            .filter(fs::Metadata::is_file)
            .map(|meta| meta.len())
    }

    /// Reads whole records of the output file of pass `iteration` of stage `stage` at `index`, from `offset` on, whose
    /// lines add up to at most `limit` bytes. The first record is read even when its line alone is longer, so every read
    /// moves on. An `offset` inside a record moves to the start of the next one, and one past the end reads as the end.
    /// A last line with no newline is left for a later read, unless `ended` says the file will not grow: then it is
    /// read as a whole line. `None` when the pass kept no file. A link at the file or at `stages`, another kind of file,
    /// a line that is not UTF-8 and a line longer than any record are errors.
    // The file is named by run, place, stage and pass, and the read by offset, limit and end: each is one plain value.
    #[allow(clippy::too_many_arguments)]
    pub fn read_stage_output(
        &self,
        run_id: &str,
        index: usize,
        stage: &str,
        iteration: u32,
        offset: u64,
        limit: u64,
        ended: bool,
    ) -> Result<Option<StageOutputRead>, PortError> {
        let Some(path) = self.stage_path(run_id, index, stage, iteration)? else {
            return Ok(None);
        };
        let mut file = match open_no_follow(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io_error("could not open", &path, e)),
        };
        let meta = file
            .metadata()
            .map_err(|e| io_error("could not read", &path, e))?;
        if !meta.is_file() {
            return Err(PortError(format!(
                "{} is not a regular file",
                path.display()
            )));
        }
        let size = meta.len();
        let from = offset.min(size);
        // The byte before `from` says whether `from` is the start of a record.
        let back = u64::from(from > 0);
        // Room for the rest of a record that `from` is inside, then the lines up to `limit` and one more whole line.
        let window = back * (1 + MAX_STAGE_LINE_BYTES) + limit + MAX_STAGE_LINE_BYTES;
        let mut bytes = Vec::new();
        file.seek(SeekFrom::Start(from - back))
            .and_then(|_| file.take(window).read_to_end(&mut bytes))
            .map_err(|e| io_error("could not read", &path, e))?;
        let at_end = from - back + bytes.len() as u64 == size;
        let full = !at_end && bytes.len() as u64 == window;
        // A file that will not grow ends its last line where the file ends.
        if ended && at_end && bytes.last().is_some_and(|&b| b != b'\n') {
            bytes.push(b'\n');
        }
        let too_long = || {
            PortError(format!(
                "{} has a line longer than a record",
                path.display()
            ))
        };
        let newline_from = |at: usize| bytes[at..].iter().position(|&b| b == b'\n');
        let mut at = back as usize;
        if back == 1 && bytes.first() != Some(&b'\n') {
            match newline_from(0) {
                Some(end) if end as u64 > MAX_STAGE_LINE_BYTES => return Err(too_long()),
                Some(end) => at = end + 1,
                None if full => return Err(too_long()),
                // Inside a last line with no newline yet, so the next read begins here again.
                None => {
                    return Ok(Some(StageOutputRead {
                        size,
                        lines: Vec::new(),
                        next_offset: from,
                    }))
                }
            }
        }
        let start = at;
        let mut lines = Vec::new();
        while let Some(length) = newline_from(at) {
            if !lines.is_empty() && (at - start + length + 1) as u64 > limit {
                break;
            }
            let line = std::str::from_utf8(&bytes[at..at + length])
                .map_err(|_| PortError(format!("{} is not UTF-8", path.display())))?;
            lines.push(line.to_string());
            at += length + 1;
        }
        if lines.is_empty() && full {
            return Err(too_long());
        }
        Ok(Some(StageOutputRead {
            size,
            lines,
            next_offset: (from - back + at as u64).min(size),
        }))
    }
}

/// What one [`FileRunStore::read_stage_output`] gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StageOutputRead {
    /// The size of the file in bytes.
    pub size: u64,
    /// The lines of the records read, each without its newline.
    pub lines: Vec<String>,
    /// Where the next read begins: the start of the record after the last one read.
    pub next_offset: u64,
}

/// The longest line a stage record can have: a text of [`MAX_RECORD_BYTES`] that JSON escapes to six bytes each, as a
/// control character is, and the rest of the record.
const MAX_STAGE_LINE_BYTES: u64 = 6 * MAX_RECORD_BYTES as u64 + 64;

/// The name of the output file of the stage `stage` at `index` in run order, in `stages`: pass 1 keeps the name a stage
/// outside a loop has, and pass `k` from 2 on adds `.k`. A stage name has no dot, so the two forms never meet.
fn stage_file_name(index: usize, stage: &str, iteration: u32) -> String {
    if iteration <= 1 {
        format!("{index}-{stage}.jsonl")
    } else {
        format!("{index}-{stage}.{iteration}.jsonl")
    }
}

/// The line that tells a failed append. It names the run and the log file, and no folder.
fn events_warning(run_id: &str, error: &PortError) -> String {
    format!(
        "warning: The events of run {run_id} were not recorded: {}",
        error.0
    )
}

/// Removes the temp files that state writes in `dir` left behind, such as one from a writer that crashed before its
/// rename. Only the holder of the workspace lock writes run state, and its own temp file is gone once the rename is
/// done, so none of these is in use. A file that cannot be removed is left for the next write.
fn remove_stale_temps(dir: &Path) {
    let prefix = format!(".{STATE_FILE}.tmp-");
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let is_temp = entry
            .file_name()
            .to_str()
            .is_some_and(|name| name.starts_with(&prefix));
        if is_temp && entry.file_type().is_ok_and(|t| t.is_file()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Makes sure `<project_root>/.konductor/.gitignore` has the line `runs/`. A missing file is made with that line. A
/// file without it gets it added at the end, and every other line stays as it was. A file that has it is left alone.
/// `.konductor` is made if it is missing.
pub fn ensure_runs_ignored(project_root: &Path) -> Result<(), PortError> {
    let konductor = project_root.join(".konductor");
    make_dir(&konductor)?;
    let path = konductor.join(".gitignore");
    let mut text = read_regular(&path, MAX_GITIGNORE_BYTES)?.unwrap_or_default();
    if text.lines().any(|line| line.trim() == RUNS_IGNORE_PATTERN) {
        return Ok(());
    }
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(RUNS_IGNORE_PATTERN);
    text.push('\n');
    write_replacing(&path, text.as_bytes())
}

/// Makes a folder, or accepts one that is there and is a real folder, not a link.
fn make_dir(dir: &Path) -> Result<(), PortError> {
    accept_dir(dir, fs::create_dir(dir))
}

/// [`make_dir`] for a folder that only its owner can enter.
fn make_private_dir(dir: &Path) -> Result<(), PortError> {
    accept_dir(dir, create_private_dir(dir))
}

/// The folder that `made` tried to make, when it made it or a real folder was there already.
fn accept_dir(dir: &Path, made: std::io::Result<()>) -> Result<(), PortError> {
    match made {
        Ok(()) => return Ok(()),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
        Err(e) => return Err(io_error("could not make", dir, e)),
    }
    match fs::symlink_metadata(dir) {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(PortError(format!(
            "{} is not a folder (a link is not followed)",
            dir.display()
        ))),
        Err(e) => Err(io_error("could not read", dir, e)),
    }
}

/// The text of a regular file, `None` if there is none, and an error for a link, another kind of file, a file over
/// `max` bytes or one that is not UTF-8.
pub(crate) fn read_regular(path: &Path, max: u64) -> Result<Option<String>, PortError> {
    let looked_at = match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => meta,
        Ok(_) => {
            return Err(PortError(format!(
                "{} is not a regular file (a link is not followed)",
                path.display()
            )))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io_error("could not read", path, e)),
    };
    read_after_look(path, max, looked_at)
}

/// How many times a name is looked at and opened when another regular file takes its place in between.
const READ_ATTEMPTS: usize = 3;

/// Reads `path` after a look at it (`looked_at`). A file that is replaced by rename, as a run state is on every write,
/// can be a new file between the look and the open. That is not a swap for something else, so the name is looked at
/// again, a few times. A name that is a pipe or another kind of file when it is opened is refused at once.
fn read_after_look(
    path: &Path,
    max: u64,
    mut looked_at: fs::Metadata,
) -> Result<Option<String>, PortError> {
    for attempt in 1..=READ_ATTEMPTS {
        match read_once(path, max, &looked_at) {
            Ok(read) => return Ok(read),
            Err(Attempt::Failed(error)) => return Err(error),
            Err(Attempt::Replaced(error)) if attempt == READ_ATTEMPTS => return Err(error),
            Err(Attempt::Replaced(_)) => {
                looked_at = match fs::symlink_metadata(path) {
                    Ok(meta) if meta.is_file() => meta,
                    Ok(_) => {
                        return Err(PortError(format!(
                            "{} is not a regular file (a link is not followed)",
                            path.display()
                        )))
                    }
                    Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
                    Err(e) => return Err(io_error("could not read", path, e)),
                };
            }
        }
    }
    unreachable!("the last attempt returns")
}

/// What an attempt to read a name that was looked at gave when it did not read it.
enum Attempt {
    /// The read failed, or the open file is not a regular file.
    Failed(PortError),
    /// The open file is a regular file, but not the one that was looked at.
    Replaced(PortError),
}

/// One attempt of [`read_after_look`], which the tests call alone: opens `path` and reads it, once the open file is the
/// regular file that `looked_at` described. A name that was swapped for a pipe or another file between the look and
/// the open is refused, not read.
#[cfg(test)]
fn read_looked_at(
    path: &Path,
    max: u64,
    looked_at: &fs::Metadata,
) -> Result<Option<String>, PortError> {
    read_once(path, max, looked_at).map_err(|attempt| match attempt {
        Attempt::Failed(error) | Attempt::Replaced(error) => error,
    })
}

fn read_once(path: &Path, max: u64, looked_at: &fs::Metadata) -> Result<Option<String>, Attempt> {
    let file = match open_no_follow(path) {
        Ok(file) => file,
        // Removed since it was looked at.
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(Attempt::Failed(io_error("could not open", path, e))),
    };
    let opened = file
        .metadata()
        .map_err(|e| Attempt::Failed(io_error("could not read", path, e)))?;
    if !opened.is_file() || !same_file(looked_at, &opened) {
        let error = PortError(format!(
            "{} changed while it was being opened",
            path.display()
        ));
        return Err(if opened.is_file() {
            Attempt::Replaced(error)
        } else {
            Attempt::Failed(error)
        });
    }
    let mut bytes = Vec::new();
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| Attempt::Failed(io_error("could not read", path, e)))?;
    if bytes.len() as u64 > max {
        return Err(Attempt::Failed(PortError(format!(
            "{} is over {max} bytes",
            path.display()
        ))));
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| Attempt::Failed(PortError(format!("{} is not UTF-8", path.display()))))
}

/// Replaces `path` with `bytes` as one step: a new file in the same folder, flushed to disk, then renamed over it.
/// A link at `path` is refused, because the rename would replace the link, not what it points to, and the caller
/// asked for the file.
///
/// The folder is not synced after the rename, so if the machine goes down the file may hold what it held before, or
/// be missing if it is new. Each caller can live with that: a run state that is behind reads `running` and the next
/// run to take the lock ends it, a run folder with no state is skipped, and the next [`FileRunStore::open`] adds a
/// lost `.gitignore` line again.
pub(crate) fn write_replacing(path: &Path, bytes: &[u8]) -> Result<(), PortError> {
    write_replacing_with(path, bytes, None, temp_path)
}

/// The mode of a run state file, the params file and a stage output file: the owner reads and writes it, and
/// nobody else. A state holds the goal of a run, the params file its params, and a stage file what its agent said.
pub(crate) const PRIVATE_FILE: u32 = 0o600;
/// The mode of a run folder and of its `stages`: only the owner enters it.
#[cfg(unix)]
const PRIVATE_DIR: u32 = 0o700;

/// Makes a run folder, or its `stages`, that only its owner can enter. The mode applies on Unix only.
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(PRIVATE_DIR).create(dir)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir(dir)
    }
}

/// [`write_replacing`] with the temp names that `temp_name` gives, so a test can choose them. A `mode` is the mode
/// of the new file on Unix (the process mask can only take bits away from it), and `None` leaves it to the default.
fn write_replacing_with(
    path: &Path,
    bytes: &[u8],
    mode: Option<u32>,
    mut temp_name: impl FnMut(&Path) -> PathBuf,
) -> Result<(), PortError> {
    if fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_file()) {
        return Err(PortError(format!(
            "{} is not a regular file (a link is not followed)",
            path.display()
        )));
    }
    for _ in 0..TEMP_ATTEMPTS {
        let temp = temp_name(path);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if let Some(mode) = mode {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(mode);
        }
        #[cfg(not(unix))]
        let _ = mode;
        let mut file = match options.open(&temp) {
            Ok(file) => file,
            // Left by a writer that died, or in use by one with the same PID in another PID namespace. It is left
            // alone, and another name is tried.
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(io_error("could not write", path, e)),
        };
        let written = (|| {
            file.write_all(bytes)?;
            file.sync_all()?;
            fs::rename(&temp, path)
        })();
        return written.map_err(|e| {
            let _ = fs::remove_file(&temp);
            io_error("could not write", path, e)
        });
    }
    Err(PortError(format!(
        "could not find a free temporary name next to {}",
        path.display()
    )))
}

/// A name next to `path` for a new file: the file name, this process's PID and five random characters. The PID alone
/// is not enough: a writer that died can leave its file behind for a later process with the same PID.
pub(crate) fn temp_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
    path.with_file_name(format!(
        ".{name}.tmp-{}-{}",
        std::process::id(),
        random_suffix()
    ))
}

/// Opens a file for reading without following a link at its last component.
// shortcut: only Unix gets `O_NOFOLLOW`; elsewhere a link is followed. Add `FILE_FLAG_OPEN_REPARSE_POINT` if Windows is
// ever supported.
pub(crate) fn open_no_follow(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    options.open(path)
}

pub(crate) fn io_error(what: &str, path: &Path, error: std::io::Error) -> PortError {
    PortError(format!("{what} {}: {error}", path.display()))
}

/// Five characters from `[a-z0-9]`. They need not be secret, only unlikely to repeat: a run id or a temp name that is
/// taken is tried again. The seed of the standard library's hasher differs in each process and each call.
fn random_suffix() -> String {
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u32(std::process::id());
    let mut value = hasher.finish();
    (0..5)
        .map(|_| {
            let c = SUFFIX_CHARS[(value % SUFFIX_CHARS.len() as u64) as usize];
            value /= SUFFIX_CHARS.len() as u64;
            c as char
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_scratch::Scratch;

    #[test]
    fn a_leftover_temp_file_with_this_pid_does_not_block_a_write() {
        let dir = Scratch::new("workflow-run-store-temp");
        let path = dir.join(STATE_FILE);
        // A writer with this PID died and left its temp file. The next name is free.
        let leftover = dir.join(format!(".{STATE_FILE}.tmp-{}-0", std::process::id()));
        fs::write(&leftover, b"theirs").unwrap();
        let mut names = vec![
            leftover.clone(),
            dir.join(format!(".{STATE_FILE}.tmp-{}-1", std::process::id())),
        ];
        names.reverse();
        write_replacing_with(&path, b"mine", None, |_| names.pop().unwrap()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "mine");
        assert_eq!(fs::read_to_string(&leftover).unwrap(), "theirs");
        assert!(names.is_empty());
        // The real names are random, so the leftover never blocks one either.
        write_replacing(&path, b"again").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "again");
    }

    /// A run folder is made for its owner alone, and so is its state. The `.gitignore` is not private: it is a file of
    /// the project.
    #[cfg(unix)]
    #[test]
    fn a_run_folder_and_its_state_are_private_to_the_owner() {
        use std::os::unix::fs::PermissionsExt;
        let mode_of = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        let project = Scratch::new("workflow-run-store-mode");
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        let dir = store.runs_dir().join(&run_id);
        assert_eq!(mode_of(&dir), 0o700);
        store.write_state(&run_id, "{}").unwrap();
        assert_eq!(mode_of(&dir.join(STATE_FILE)), 0o600);
        // A state that was written wider than that is narrowed by the next write.
        fs::set_permissions(dir.join(STATE_FILE), fs::Permissions::from_mode(0o644)).unwrap();
        store.write_state(&run_id, "{}").unwrap();
        assert_eq!(mode_of(&dir.join(STATE_FILE)), 0o600);
        let gitignore = mode_of(&project.join(".konductor/.gitignore"));
        assert_eq!(gitignore & 0o004, 0o004, "{gitignore:o}");
    }

    #[test]
    fn a_state_write_removes_temp_files_that_earlier_writes_left() {
        let project = Scratch::new("workflow-run-store-stale");
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        let dir = store.runs_dir().join(&run_id);
        let stale = dir.join(format!(".{STATE_FILE}.tmp-4242-abcde"));
        fs::write(&stale, b"half").unwrap();
        let other = dir.join("notes.txt");
        fs::write(&other, b"kept").unwrap();
        store.write_state(&run_id, "{}").unwrap();
        assert_eq!(store.read_state(&run_id).unwrap().as_deref(), Some("{}"));
        assert!(!stale.exists());
        assert_eq!(fs::read_to_string(&other).unwrap(), "kept");
        // The .gitignore folder is not a run folder, and its writes take no lock, so it is never swept.
        let gitignore_temp = project.join(".konductor/..gitignore.tmp-4242-abcde");
        fs::write(&gitignore_temp, b"theirs").unwrap();
        store.write_state(&run_id, "{}").unwrap();
        assert!(gitignore_temp.exists());
    }

    /// The marker is the one file that a process without the lock makes, so what the owner does in the folder must leave
    /// it as it is: a state write sweeps only the temp files of a state write, and a list reads folder names.
    #[test]
    fn a_state_write_and_a_list_leave_the_marker_alone() {
        let project = Scratch::new("workflow-run-store-marker");
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        crate::stop::StopMarker::request(&project, &run_id).unwrap();
        let dir = store.runs_dir().join(&run_id);
        // The sweep runs in this folder, and it has work to do.
        let stale = dir.join(format!(".{STATE_FILE}.tmp-4242-abcde"));
        fs::write(&stale, b"half").unwrap();
        store.write_state(&run_id, "{}").unwrap();
        store.write_state(&run_id, "{}").unwrap();
        assert!(!stale.exists());
        assert_eq!(store.list().unwrap(), std::slice::from_ref(&run_id));
        let marker = fs::symlink_metadata(dir.join(crate::stop::STOP_FILE)).unwrap();
        assert!(marker.is_file());
        assert_eq!(marker.len(), 0);
        assert!(store.stop_requested(&run_id));
    }

    #[test]
    fn a_copy_is_kept_read_back_and_private_and_discard_drops_one_that_has_no_state() {
        let project = Scratch::new("workflow-run-store-copy");
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        assert_eq!(store.read_workflow(&run_id).unwrap(), None);
        store.write_workflow(&run_id, "name: a\r\n").unwrap();
        assert_eq!(
            store.read_workflow(&run_id).unwrap().as_deref(),
            Some("name: a\r\n")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(store.runs_dir().join(&run_id).join(WORKFLOW_FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        // A start that failed before its state was written leaves no folder.
        store.discard(&run_id).unwrap();
        assert!(!store.runs_dir().join(&run_id).exists());
        // A run that has a state is not discarded, and its copy stays.
        let kept = store.reserve("20261105-1200").unwrap();
        store.write_workflow(&kept, "name: b\n").unwrap();
        store.write_state(&kept, "{}").unwrap();
        assert!(store.discard(&kept).is_err());
        assert_eq!(
            store.read_workflow(&kept).unwrap().as_deref(),
            Some("name: b\n")
        );
    }

    fn params_of(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn params_are_kept_whole_and_read_back_and_a_run_without_them_reads_none() {
        let project = Scratch::new("workflow-run-store-params");
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        assert_eq!(store.read_params(&run_id).unwrap(), None);
        let params = params_of(&[
            ("goal", "  Add a greeting\nto the README  "),
            ("pr_url", "https://example.com/pull/7"),
            (
                "token",
                &format!("\"quoted\" \\ \u{1f}{}😀", "é".repeat(70_000)),
            ),
            ("empty", ""),
        ]);
        store.write_params(&run_id, &params).unwrap();
        assert_eq!(store.read_params(&run_id).unwrap(), Some(params));
        let state = store.runs_dir().join(&run_id).join(STATE_FILE);
        store.write_state(&run_id, "{}").unwrap();
        assert!(!fs::read_to_string(state).unwrap().contains("pr_url"));
    }

    #[cfg(unix)]
    #[test]
    fn the_params_file_is_private_to_the_owner() {
        use std::os::unix::fs::PermissionsExt;
        let project = Scratch::new("workflow-run-store-params-mode");
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        store
            .write_params(&run_id, &params_of(&[("goal", "g")]))
            .unwrap();
        let path = store.runs_dir().join(&run_id).join(PARAMS_FILE);
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    /// A link where the params file goes is neither written through nor read through, and the file it points at stays
    /// as it was.
    #[cfg(unix)]
    #[test]
    fn the_params_are_never_written_or_read_through_a_link() {
        let project = Scratch::new("workflow-run-store-params-link");
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        let outside = project.join("outside.json");
        fs::write(&outside, "{\"goal\":\"theirs\"}").unwrap();
        let path = store.runs_dir().join(&run_id).join(PARAMS_FILE);
        std::os::unix::fs::symlink(&outside, &path).unwrap();
        assert!(store
            .write_params(&run_id, &params_of(&[("goal", "mine")]))
            .is_err());
        assert!(store.read_params(&run_id).is_err());
        assert_eq!(
            fs::read_to_string(&outside).unwrap(),
            "{\"goal\":\"theirs\"}"
        );
        assert!(fs::symlink_metadata(&path).unwrap().is_symlink());
    }

    #[test]
    fn a_params_file_that_is_not_names_to_strings_is_an_error_that_holds_no_value() {
        let project = Scratch::new("workflow-run-store-params-bad");
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        let path = store.runs_dir().join(&run_id).join(PARAMS_FILE);
        for text in [
            "{\"goal\":\"SECRET-k9\",\"n\":1}",
            "{\"Bad Name\":\"SECRET-k9\"}",
            "[\"SECRET-k9\"]",
            "{\"goal\":\"SECRET-k9\"",
        ] {
            fs::write(&path, text).unwrap();
            let error = store.read_params(&run_id).unwrap_err();
            assert!(!error.0.contains("SECRET-k9"), "{text}: {}", error.0);
        }
    }

    #[test]
    fn a_params_file_over_the_size_cap_is_an_error_that_holds_no_value() {
        let project = Scratch::new("workflow-run-store-params-big");
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        let path = store.runs_dir().join(&run_id).join(PARAMS_FILE);
        let text = format!(
            "{{\"goal\":\"SECRET-k9{}\"}}",
            "x".repeat(MAX_STATE_BYTES as usize)
        );
        fs::write(&path, text).unwrap();
        let error = store.read_params(&run_id).unwrap_err();
        assert!(!error.0.contains("SECRET-k9"), "{}", error.0);
    }

    #[test]
    fn discard_drops_the_params_of_a_start_that_wrote_no_state_and_keeps_those_of_a_run() {
        let project = Scratch::new("workflow-run-store-params-discard");
        let mut store = FileRunStore::open(&project).unwrap();
        let params = params_of(&[("goal", "g")]);
        let failed = store.reserve("20261105-1200").unwrap();
        store.write_params(&failed, &params).unwrap();
        store.discard(&failed).unwrap();
        assert!(!store.runs_dir().join(&failed).exists());
        let kept = store.reserve("20261105-1200").unwrap();
        store.write_params(&kept, &params).unwrap();
        store.write_state(&kept, "{}").unwrap();
        assert!(store.discard(&kept).is_err());
        assert_eq!(store.read_params(&kept).unwrap(), Some(params));
    }

    /// A name that was a regular file when it was looked at and is another file, or a pipe, by the time it is opened is
    /// refused. The look is passed in, so the swap is made by the test and does not depend on timing.
    #[cfg(unix)]
    #[test]
    fn a_name_swapped_after_it_was_looked_at_is_not_read() {
        let dir = Scratch::new("workflow-run-store-swap");
        let (first, second) = (dir.join("first"), dir.join("second"));
        fs::write(&first, "one").unwrap();
        fs::write(&second, "two").unwrap();
        let looked_at = fs::symlink_metadata(&first).unwrap();
        // The same file is read.
        assert_eq!(
            read_looked_at(&first, 100, &looked_at).unwrap().as_deref(),
            Some("one")
        );
        // Another regular file under the name that was looked at is refused.
        let error = read_looked_at(&second, 100, &looked_at).unwrap_err();
        assert!(error.0.contains("changed while"), "{}", error.0);
        // So is a pipe, which opens at once and would read as empty.
        let pipe = dir.join("pipe");
        assert!(std::process::Command::new("mkfifo")
            .arg(&pipe)
            .status()
            .unwrap()
            .success());
        let error = read_looked_at(&pipe, 100, &looked_at).unwrap_err();
        assert!(error.0.contains("changed while"), "{}", error.0);
        // The public read of a name that is a pipe is refused too, by the look.
        assert!(read_regular(&pipe, 100).is_err());
    }

    /// A file that another write replaced by rename between the look and the open is a regular file under the same
    /// name, so it is read, and not refused as a swap. The look is passed in, so the replacement is made by the test.
    #[cfg(unix)]
    #[test]
    fn a_state_replaced_by_rename_after_it_was_looked_at_is_read() {
        let dir = Scratch::new("workflow-run-store-replaced");
        let path = dir.join("state.json");
        fs::write(&path, "old").unwrap();
        let looked_at = fs::symlink_metadata(&path).unwrap();
        write_replacing(&path, b"new").unwrap();
        // The strict read refuses the new file, which is not the one that was looked at.
        assert!(read_looked_at(&path, 100, &looked_at).is_err());
        // The read that looks again reads it.
        assert_eq!(
            read_after_look(&path, 100, looked_at).unwrap().as_deref(),
            Some("new")
        );
    }

    /// A store with one run, and the path of the output file of its stage 0, `plan`.
    fn run_with_stage_path(name: &str) -> (Scratch, FileRunStore, String, PathBuf) {
        let project = Scratch::new(name);
        let mut store = FileRunStore::open(&project).unwrap();
        let run_id = store.reserve("20261105-1200").unwrap();
        let path = store
            .runs_dir()
            .join(&run_id)
            .join(STAGES_DIR)
            .join("0-plan.jsonl");
        (project, store, run_id, path)
    }

    #[test]
    fn pass_one_of_a_stage_keeps_its_name_and_a_later_pass_adds_a_dot_and_its_number() {
        let (_project, mut store, run_id, first) = run_with_stage_path("workflow-run-store-pass");
        store
            .write_stage_pass_output(&run_id, 0, "plan", 1, "one\n")
            .unwrap();
        store
            .write_stage_pass_output(&run_id, 0, "plan", 2, "two\n")
            .unwrap();
        store
            .write_stage_pass_output(&run_id, 0, "plan", 3, "three\n")
            .unwrap();
        let second = first.with_file_name("0-plan.2.jsonl");
        let third = first.with_file_name("0-plan.3.jsonl");
        assert_eq!(fs::read_to_string(&first).unwrap(), "one\n");
        assert_eq!(fs::read_to_string(&second).unwrap(), "two\n");
        assert_eq!(fs::read_to_string(&third).unwrap(), "three\n");
        // The plain write is pass 1, and the readers of a stage that has more than one pass read pass 1.
        store
            .write_stage_output(&run_id, 0, "plan", "again\n")
            .unwrap();
        assert_eq!(fs::read_to_string(&first).unwrap(), "again\n");
        assert_eq!(store.stage_output_size(&run_id, 0, "plan", 1), Some(6));
        // A prune removes every pass with the folder.
        store.prune_stage_outputs(0);
        assert!(!first.exists() && !second.exists() && !third.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_stage_output_is_private_to_the_owner_and_replaced_whole() {
        use std::os::unix::fs::PermissionsExt;
        let mode_of = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        let (_project, mut store, run_id, path) =
            run_with_stage_path("workflow-run-store-stage-mode");
        store
            .write_stage_output(&run_id, 0, "plan", "one\n")
            .unwrap();
        store
            .write_stage_output(&run_id, 0, "plan", "two\n")
            .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "two\n");
        assert_eq!(mode_of(path.parent().unwrap()), 0o700);
        assert_eq!(mode_of(&path), 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_at_a_stage_file_is_not_written_through() {
        let (project, mut store, run_id, path) =
            run_with_stage_path("workflow-run-store-stage-file-link");
        let target = project.join("elsewhere.txt");
        fs::write(&target, "theirs").unwrap();
        create_private_dir(path.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(store
            .write_stage_output(&run_id, 0, "plan", "mine")
            .is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "theirs");
        assert!(fs::symlink_metadata(&path)
            .unwrap()
            .file_type()
            .is_symlink());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_at_the_stages_folder_is_refused() {
        let (project, mut store, run_id, path) =
            run_with_stage_path("workflow-run-store-stages-link");
        let target = project.join("elsewhere");
        fs::create_dir(&target).unwrap();
        std::os::unix::fs::symlink(&target, path.parent().unwrap()).unwrap();
        assert!(store
            .write_stage_output(&run_id, 0, "plan", "mine")
            .is_err());
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_stage_write_names_the_file_under_stages_and_not_its_full_path() {
        let (_project, mut store, run_id, path) =
            run_with_stage_path("workflow-run-store-stage-warning");
        create_private_dir(path.parent().unwrap()).unwrap();
        fs::create_dir(&path).unwrap();
        let error = store
            .write_stage_output(&run_id, 0, "plan", "mine")
            .unwrap_err();
        let stages = path.parent().unwrap().display().to_string();
        assert!(error.0.contains("stages/0-plan.jsonl"), "{}", error.0);
        assert!(!error.0.contains(&stages), "{}", error.0);
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_stages_folder_is_named_stages_and_not_by_its_full_path() {
        let (project, mut store, run_id, path) =
            run_with_stage_path("workflow-run-store-stages-warning");
        let target = project.join("elsewhere");
        fs::create_dir(&target).unwrap();
        std::os::unix::fs::symlink(&target, path.parent().unwrap()).unwrap();
        let error = store
            .write_stage_output(&run_id, 0, "plan", "mine")
            .unwrap_err();
        let run = path
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .display()
            .to_string();
        assert!(error.0.starts_with("stages "), "{}", error.0);
        assert!(!error.0.contains(&run), "{}", error.0);
    }

    #[test]
    fn a_stage_name_that_is_not_a_name_is_refused() {
        let (_project, mut store, run_id, path) =
            run_with_stage_path("workflow-run-store-stage-name");
        for stage in ["../plan", "a/b", ""] {
            assert!(
                store.write_stage_output(&run_id, 0, stage, "x").is_err(),
                "{stage}"
            );
        }
        assert!(!path.parent().unwrap().exists());
    }

    #[test]
    fn a_prune_removes_the_stage_outputs_of_the_oldest_runs_and_keeps_their_state() {
        let project = Scratch::new("workflow-run-store-prune");
        let mut store = FileRunStore::open(&project).unwrap();
        let ids: Vec<String> = (0..21)
            .map(|n| {
                let run_id = store.reserve(&format!("20261105-12{n:02}")).unwrap();
                store.write_state(&run_id, "{}").unwrap();
                store
                    .write_stage_output(&run_id, 0, "plan", "kept\n")
                    .unwrap();
                run_id
            })
            .collect();
        store.prune_stage_outputs(20);
        let dir = |run_id: &str| store.runs_dir().join(run_id);
        assert!(!dir(&ids[0]).join(STAGES_DIR).exists());
        assert!(dir(&ids[0]).join(STATE_FILE).is_file());
        for run_id in &ids[1..] {
            assert!(
                dir(run_id).join(STAGES_DIR).join("0-plan.jsonl").is_file(),
                "{run_id}"
            );
        }
    }

    #[test]
    fn a_prune_of_runs_started_in_the_same_minute_keeps_the_newest_by_run_id() {
        let project = Scratch::new("workflow-run-store-prune-minute");
        let mut store = FileRunStore::open(&project).unwrap();
        let mut ids: Vec<String> = (0..3)
            .map(|_| {
                let run_id = store.reserve("20261105-1200").unwrap();
                store.write_state(&run_id, "{}").unwrap();
                store
                    .write_stage_output(&run_id, 0, "plan", "kept\n")
                    .unwrap();
                run_id
            })
            .collect();
        // Within one minute the run ids sort by their random end, not by start order.
        ids.sort();
        store.prune_stage_outputs(2);
        let stages = |run_id: &str| store.runs_dir().join(run_id).join(STAGES_DIR);
        assert!(!stages(&ids[0]).exists());
        assert!(stages(&ids[1]).is_dir() && stages(&ids[2]).is_dir());
        for run_id in &ids {
            assert!(store.runs_dir().join(run_id).join(STATE_FILE).is_file());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_prune_that_cannot_remove_one_run_still_removes_the_next() {
        use std::os::unix::fs::PermissionsExt;
        let project = Scratch::new("workflow-run-store-prune-stuck");
        let mut store = FileRunStore::open(&project).unwrap();
        let ids: Vec<String> = (0..3)
            .map(|n| {
                let run_id = store.reserve(&format!("20261105-12{n:02}")).unwrap();
                store.write_state(&run_id, "{}").unwrap();
                store
                    .write_stage_output(&run_id, 0, "plan", "kept\n")
                    .unwrap();
                run_id
            })
            .collect();
        // A folder its owner may not write into cannot be emptied, so the remove of the oldest run fails.
        let stuck = store
            .runs_dir()
            .join(&ids[0])
            .join(STAGES_DIR)
            .join("stuck");
        fs::create_dir(&stuck).unwrap();
        fs::write(stuck.join("file"), "x").unwrap();
        fs::set_permissions(&stuck, fs::Permissions::from_mode(0o500)).unwrap();
        if fs::write(stuck.join("probe"), "x").is_ok() {
            // Root writes past the mode, so the remove cannot be made to fail here.
            fs::set_permissions(&stuck, fs::Permissions::from_mode(0o700)).unwrap();
            return;
        }
        store.prune_stage_outputs(1);
        fs::set_permissions(&stuck, fs::Permissions::from_mode(0o700)).unwrap();
        let stages = |run_id: &str| store.runs_dir().join(run_id).join(STAGES_DIR);
        assert!(stages(&ids[0]).exists());
        assert!(!stages(&ids[1]).exists());
        assert!(stages(&ids[2]).join("0-plan.jsonl").is_file());
        for run_id in &ids {
            assert!(store.runs_dir().join(run_id).join(STATE_FILE).is_file());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_prune_follows_no_link() {
        let project = Scratch::new("workflow-run-store-prune-link");
        let mut store = FileRunStore::open(&project).unwrap();
        let outside = project.join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("theirs.txt"), "theirs").unwrap();
        let old = store.reserve("20261105-1200").unwrap();
        std::os::unix::fs::symlink(&outside, store.runs_dir().join(&old).join(STAGES_DIR)).unwrap();
        let older = store.reserve("20261105-1100").unwrap();
        store
            .write_stage_output(&older, 0, "plan", "kept\n")
            .unwrap();
        std::os::unix::fs::symlink(
            &outside,
            store.runs_dir().join(&older).join(STAGES_DIR).join("link"),
        )
        .unwrap();
        store.reserve("20261105-1300").unwrap();
        store.prune_stage_outputs(1);
        assert_eq!(
            fs::read_to_string(outside.join("theirs.txt")).unwrap(),
            "theirs"
        );
        assert!(!store.runs_dir().join(&older).join(STAGES_DIR).exists());
        assert!(fs::symlink_metadata(store.runs_dir().join(&old).join(STAGES_DIR)).is_ok());
    }

    /// Three records of 10, 11 and 10 bytes, newlines included.
    const THREE: &str = "{\"a\":\"1\"}\n{\"b\":\"22\"}\n{\"c\":\"3\"}\n";

    fn read(store: &FileRunStore, run_id: &str, offset: u64, limit: u64) -> StageOutputRead {
        store
            .read_stage_output(run_id, 0, "plan", 1, offset, limit, false)
            .unwrap()
            .unwrap()
    }

    #[test]
    fn a_stage_output_is_read_in_whole_records_from_an_offset() {
        let (_project, mut store, run_id, _path) = run_with_stage_path("workflow-run-store-read");
        store.write_stage_output(&run_id, 0, "plan", THREE).unwrap();
        let all = read(&store, &run_id, 0, 1000);
        assert_eq!(
            all.lines,
            ["{\"a\":\"1\"}", "{\"b\":\"22\"}", "{\"c\":\"3\"}"]
        );
        assert_eq!((all.size, all.next_offset), (31, 31));
        // A limit takes the records that fit, and always the first one.
        let two = read(&store, &run_id, 0, 21);
        assert_eq!((two.lines.len(), two.next_offset), (2, 21));
        let one = read(&store, &run_id, 0, 1);
        assert_eq!((one.lines.len(), one.next_offset), (1, 10));
        // An offset inside a record moves to the next record start.
        for inside in [1, 5, 9] {
            let next = read(&store, &run_id, inside, 1000);
            assert_eq!(next.lines, ["{\"b\":\"22\"}", "{\"c\":\"3\"}"], "{inside}");
        }
        assert_eq!(read(&store, &run_id, 10, 1000).lines.len(), 2);
        let last = read(&store, &run_id, 25, 1000);
        assert_eq!((last.lines.len(), last.next_offset), (0, 31));
        // An offset past the end reads as the end.
        let past = read(&store, &run_id, 500, 1000);
        assert_eq!((past.lines.len(), past.next_offset), (0, 31));
    }

    #[test]
    fn a_last_line_with_no_newline_is_left_for_a_later_read() {
        let (_project, mut store, run_id, _path) =
            run_with_stage_path("workflow-run-store-partial");
        store
            .write_stage_output(&run_id, 0, "plan", "{\"a\":\"1\"}\n{\"b\":")
            .unwrap();
        let first = read(&store, &run_id, 0, 1000);
        assert_eq!((first.lines.len(), first.next_offset), (1, 10));
        let rest = read(&store, &run_id, 10, 1000);
        assert_eq!((rest.lines.len(), rest.next_offset), (0, 10));
        let inside = read(&store, &run_id, 12, 1000);
        assert_eq!((inside.lines.len(), inside.next_offset), (0, 12));
    }

    #[test]
    fn a_last_line_with_no_newline_is_read_once_the_file_will_not_grow() {
        let (_project, mut store, run_id, _path) =
            run_with_stage_path("workflow-run-store-ended-tail");
        store
            .write_stage_output(&run_id, 0, "plan", "{\"a\":\"1\"}\n{\"b\":\"2\"}")
            .unwrap();
        let ended = |offset: u64| {
            store
                .read_stage_output(&run_id, 0, "plan", 1, offset, 1000, true)
                .unwrap()
                .unwrap()
        };
        let all = ended(0);
        assert_eq!(all.lines, ["{\"a\":\"1\"}", "{\"b\":\"2\"}"]);
        assert_eq!((all.size, all.next_offset), (19, 19));
        assert_eq!(ended(10).lines, ["{\"b\":\"2\"}"]);
        let inside = ended(12);
        assert_eq!((inside.lines.len(), inside.next_offset), (0, 19));
    }

    #[test]
    fn a_line_longer_than_any_record_is_refused() {
        let (_project, mut store, run_id, _path) = run_with_stage_path("workflow-run-store-long");
        let long = "x".repeat(MAX_STAGE_LINE_BYTES as usize + 10) + "\n";
        store.write_stage_output(&run_id, 0, "plan", &long).unwrap();
        assert!(store
            .read_stage_output(&run_id, 0, "plan", 1, 0, 1, false)
            .is_err());
        assert!(store
            .read_stage_output(&run_id, 0, "plan", 1, 1, 1, false)
            .is_err());
    }

    #[test]
    fn a_stage_with_no_file_has_no_output_and_no_size() {
        let (_project, mut store, run_id, _path) = run_with_stage_path("workflow-run-store-none");
        assert_eq!(
            store
                .read_stage_output(&run_id, 0, "plan", 1, 0, 10, false)
                .unwrap(),
            None
        );
        assert_eq!(store.stage_output_size(&run_id, 0, "plan", 1), None);
        store
            .write_stage_output(&run_id, 1, "other", THREE)
            .unwrap();
        assert_eq!(
            store
                .read_stage_output(&run_id, 0, "plan", 1, 0, 10, false)
                .unwrap(),
            None
        );
        assert_eq!(store.stage_output_size(&run_id, 1, "other", 1), Some(31));
    }

    #[test]
    fn a_stage_name_that_is_not_a_name_reads_no_file() {
        let (_project, mut store, run_id, path) =
            run_with_stage_path("workflow-run-store-read-name");
        store.write_stage_output(&run_id, 0, "plan", THREE).unwrap();
        let stages = path.parent().unwrap();
        // Files at the names that `..`, `a%2Fb` and `../plan` would make if they were used.
        for name in ["0-...jsonl", "0-a%2Fb.jsonl"] {
            fs::write(stages.join(name), THREE).unwrap();
        }
        for stage in ["..", "a%2Fb", "../plan", ""] {
            assert!(
                store
                    .read_stage_output(&run_id, 0, stage, 1, 0, 10, false)
                    .is_err(),
                "{stage}"
            );
            assert_eq!(
                store.stage_output_size(&run_id, 0, stage, 1),
                None,
                "{stage}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_stage_output_read_follows_no_link() {
        let (project, mut store, run_id, path) =
            run_with_stage_path("workflow-run-store-read-link");
        let target = project.join("elsewhere.txt");
        fs::write(&target, THREE).unwrap();
        store
            .write_stage_output(&run_id, 1, "other", THREE)
            .unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(store
            .read_stage_output(&run_id, 0, "plan", 1, 0, 10, false)
            .is_err());
        assert_eq!(store.stage_output_size(&run_id, 0, "plan", 1), None);
        // A `stages` that is a link is not looked into.
        let stages = path.parent().unwrap();
        fs::remove_dir_all(stages).unwrap();
        let outside = project.join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("0-plan.jsonl"), THREE).unwrap();
        std::os::unix::fs::symlink(&outside, stages).unwrap();
        assert!(store
            .read_stage_output(&run_id, 0, "plan", 1, 0, 10, false)
            .is_err());
        assert_eq!(store.stage_output_size(&run_id, 0, "plan", 1), None);
    }

    /// A record whose text is [`MAX_RECORD_BYTES`] control characters, each escaped to six bytes: the longest line a
    /// record can have.
    fn longest_record() -> String {
        format!(
            "{{\"kind\":\"final\",\"text\":\"{}\"}}\n",
            "\\u0001".repeat(MAX_RECORD_BYTES)
        )
    }

    #[test]
    fn the_longest_record_is_read_whole_from_its_start_and_from_inside_the_one_before() {
        let (_project, mut store, run_id, _path) =
            run_with_stage_path("workflow-run-store-longest");
        let line = longest_record();
        store
            .write_stage_output(&run_id, 0, "plan", &line.repeat(2))
            .unwrap();
        let first = read(&store, &run_id, 0, 1);
        assert_eq!(
            (first.lines.len(), first.next_offset),
            (1, line.len() as u64)
        );
        let next = read(&store, &run_id, 1, 1);
        assert_eq!(
            (next.lines.len(), next.next_offset),
            (1, 2 * line.len() as u64)
        );
    }

    #[test]
    fn a_line_that_is_not_utf8_is_refused() {
        let (_project, mut store, run_id, path) = run_with_stage_path("workflow-run-store-utf8");
        store.write_stage_output(&run_id, 0, "plan", THREE).unwrap();
        fs::write(&path, b"{\"kind\":\"final\",\"text\":\"\xff\"}\n").unwrap();
        assert!(store
            .read_stage_output(&run_id, 0, "plan", 1, 0, 10, false)
            .is_err());
    }

    #[test]
    fn a_folder_where_the_stage_file_should_be_has_no_size() {
        let (_project, mut store, run_id, path) = run_with_stage_path("workflow-run-store-dir");
        store
            .write_stage_output(&run_id, 1, "other", THREE)
            .unwrap();
        fs::create_dir(&path).unwrap();
        assert_eq!(store.stage_output_size(&run_id, 0, "plan", 1), None);
        assert!(store
            .read_stage_output(&run_id, 0, "plan", 1, 0, 10, false)
            .is_err());
    }

    #[test]
    fn a_write_with_no_free_temp_name_gives_up() {
        let dir = Scratch::new("workflow-run-store-full");
        let taken = dir.join("taken");
        fs::write(&taken, b"x").unwrap();
        let error = write_replacing_with(&dir.join(STATE_FILE), b"mine", None, |_| taken.clone())
            .unwrap_err();
        assert!(
            error.0.contains("could not find a free temporary name"),
            "{}",
            error.0
        );
        assert!(!dir.join(STATE_FILE).exists());
    }
}
