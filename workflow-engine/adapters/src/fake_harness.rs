// SPDX-License-Identifier: Apache-2.0
//! The `fake` harness, for tests only. It runs no agent: it replays a scripted reply for each stage from a JSON file.
//!
//! The script is an object with one key, `stages`, that maps a stage name to an entry:
//!
//! ```json
//! {"stages": {"plan": {"reply": "...", "exit_status": 0, "duration_ms": 1000}}}
//! ```
//!
//! - `reply` (required) is the session's final message.
//! - `exit_status` (default 0) is the session's exit status, 0 to 255.
//! - `stderr` (default empty) is the tail of the session's standard error.
//! - `duration_ms` (default 0) is how long the session takes. The fake moves the [`SimulatedClock`] forward by it, so
//!   no one waits. A duration past the session's time limit stands for a session that hangs: the fake stops it at the
//!   limit, as a real harness would, and reports that it timed out.
//! - `wait_for` (optional) is a path the fake reads to its end before it replies. A test points it at a named pipe to
//!   hold a session open until the test writes to the pipe. The fake waits at most the session's time limit, in real
//!   time, and then reports that the session timed out, so a pipe that no one writes to cannot hold a run forever.
//!
//! - `console` (optional) is the list of lines the session prints before it replies, to the console tap of the harness
//!   if it has one. Without the key a stage prints two lines, `Working on the <stage> stage.` and `Writing the result
//!   of the <stage> stage.`. `[]` prints none. The lines come after `wait_for` is read and before the reply, so a
//!   session that is held has printed none.
//! - `writes` (optional) is a list of files the session writes, so a test can show a stage that leaves its declared
//!   outputs behind. Each is `{"path": "DESIGN.md", "content": "text"}` with a path that follows the path rules, relative
//!   to the project root. The files are written in order after the wait and before the reply, and their folders are
//!   made. A path with a link on it ends the session as one that could not start. `mtime_secs` (test only) sets the
//!   file's modification time to that many seconds since the Unix epoch after the write, so a rewrite can look as old
//!   as the file it replaces. `writes` makes the fake harness write files, so a script is code you run, and it needs
//!   [`FakeHarness::with_root`].
//!
//! A stage's entry may also be a list of such objects, one for each pass of a stage that a loop repeats: the first is
//! the first session of the stage, the next the second, and the last is used again for every later session.
//!
//! The entry of a gate, a `human_review` or `human_input` stage, has the fields of the body of the canvas route that answers
//! it, or `defer`, and no `reply`: `{"decision": "approve"}` or `{"decision": "reject"}` answers a review, and `{"defer":
//! true}` leaves the answer to a person. A gate in a loop body is asked again on each pass, so its entry may be a list of
//! such objects, one for each pass in order, and the last is used again. An entry that has a key of a gate and that the rules of
//! the route refuse blocks the stage with `NEEDS_PERSON`, as does a gate with no entry. The script is read before the
//! workflow is known, so an entry that has no key of a gate is read as a session: one that is neither shape, or a
//! list that mixes the entries of a gate with others, refuses the script when it loads. An entry of a gate's shape for a stage that is not a gate is not
//! read, and that stage is a session that could not start.
//!
//! A stage with no entry is a session that could not start.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

use workflow_core::events::ConsoleTaps;
use workflow_core::json::{self, Json};
use workflow_core::model::GateKind;
use workflow_core::ports::{
    GateAnswer, GateAnswers, GateAsk, GateOpen, GatePoll, Harness, Session, SessionEnd,
    SessionOutcome,
};
use workflow_core::rules::path_problem;

use crate::clock::SimulatedClock;
use crate::run_store::read_regular;
use crate::stop::{StopCheck, STOP_POLL};

/// A script bigger than this is refused. It is larger than the 1 MiB the runner keeps, so a test can send more.
pub const MAX_SCRIPT_BYTES: u64 = 16 * 1024 * 1024;

/// One scripted session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub reply: String,
    pub exit_status: i32,
    pub stderr: String,
    pub duration_ms: u64,
    pub wait_for: Option<PathBuf>,
    /// The lines the session prints. `None` is the two lines every stage prints by default.
    pub console: Option<Vec<String>>,
    pub writes: Vec<FileWrite>,
}

/// A file that a scripted session writes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileWrite {
    /// Relative to the project root, and it follows the path rules.
    pub path: String,
    pub content: String,
    /// The modification time to set after the write, in seconds since the Unix epoch.
    pub mtime_secs: Option<u64>,
}

impl Entry {
    /// A session that replies `reply`, exits 0 at once, waits for nothing, prints the default lines and writes no file.
    pub fn new(reply: impl Into<String>) -> Entry {
        Entry {
            reply: reply.into(),
            exit_status: 0,
            stderr: String::new(),
            duration_ms: 0,
            wait_for: None,
            console: None,
            writes: Vec::new(),
        }
    }
}

/// The scripted sessions, by stage name.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Script {
    /// The first session of each stage.
    pub stages: BTreeMap<String, Entry>,
    /// The sessions after the first, by stage name, for a stage whose entry is a list. The last is used again.
    pub later: BTreeMap<String, Vec<Entry>>,
    /// The answer to each gate on its first pass, by stage name.
    pub gates: BTreeMap<String, GateEntry>,
    /// The answers after the first, by stage name, for a gate whose entry is a list, one for each later pass of a loop.
    /// The last is used again.
    pub later_gates: BTreeMap<String, Vec<GateEntry>>,
}

/// The scripted answer of a gate: the fields of the body of the canvas route that answers it, or a deferral.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GateEntry {
    /// The gate waits for a person, where the run was started.
    Defer,
    /// An entry that the rules of the route refuse: a decision or note that is not a string, no decision, a key that the
    /// route does not take, both a `defer` and another key, or `answers` with another key or a text that is not a string.
    Refused,
    /// The texts of a `human_input` gate, by the name of its output.
    Input { answers: BTreeMap<String, String> },
    /// `decision` as written, and the note if there is one. The rules of the route judge them when the gate asks.
    Review {
        decision: String,
        note: Option<String>,
    },
}

impl Script {
    /// Reads a script file. The error says what is wrong with it. A link is not followed, and anything but a regular
    /// file is refused, so a pipe cannot hold the run before it starts.
    pub fn load(path: &Path) -> Result<Script, String> {
        let shown = path.display();
        let text = read_regular(path, MAX_SCRIPT_BYTES)
            .map_err(|error| error.0)?
            .ok_or_else(|| format!("cannot read {shown}: there is no such file"))?;
        Script::parse(&text).map_err(|why| format!("{shown}: {why}"))
    }

    /// Reads the text of a script.
    pub fn parse(text: &str) -> Result<Script, String> {
        let root = json::parse(text).map_err(|_| "is not valid JSON".to_string())?;
        let Json::Object(top) = &root else {
            return Err("must be a JSON object".to_string());
        };
        if let Some(key) = top.keys().find(|k| *k != "stages") {
            return Err(format!("has an unknown key `{key}`"));
        }
        let Some(Json::Object(stages)) = root.get("stages") else {
            return Err("must have `stages`, an object of stage names".to_string());
        };
        let mut script = Script::default();
        for (name, entry) in stages {
            if let Some(gate) = parse_gate_entry(entry) {
                script.gates.insert(name.clone(), gate);
                continue;
            }
            if let Some(mut bodies) =
                parse_gate_list(entry).map_err(|why| format!("stage `{name}` {why}"))?
            {
                script.gates.insert(name.clone(), bodies.remove(0));
                if !bodies.is_empty() {
                    script.later_gates.insert(name.clone(), bodies);
                }
                continue;
            }
            let mut entries = match entry {
                Json::Array(list) if !list.is_empty() => list.iter().collect::<Vec<_>>(),
                Json::Array(_) => return Err(format!("stage `{name}` has an empty list")),
                entry => vec![entry],
            }
            .into_iter()
            .map(|entry| parse_entry(entry).map_err(|why| format!("stage `{name}` {why}")))
            .collect::<Result<Vec<_>, _>>()?;
            let first = entries.remove(0);
            script.stages.insert(name.clone(), first);
            if !entries.is_empty() {
                script.later.insert(name.clone(), entries);
            }
        }
        Ok(script)
    }
}

/// The bodies of a gate in a loop: a list in which each item is the entry of a gate, used in pass order. `None` for a list
/// that has no entry of a gate, which is read as the sessions of a stage. A list that mixes the two is refused.
fn parse_gate_list(value: &Json) -> Result<Option<Vec<GateEntry>>, String> {
    let Json::Array(items) = value else {
        return Ok(None);
    };
    let bodies: Vec<Option<GateEntry>> = items.iter().map(parse_gate_entry).collect();
    if bodies.iter().all(Option::is_none) {
        return Ok(None);
    }
    bodies
        .into_iter()
        .collect::<Option<Vec<_>>>()
        .map(Some)
        .ok_or_else(|| "has a list that mixes the entries of a gate with others".to_string())
}

/// The entry of a gate, or `None` for an entry that has none of the keys of one. The keys are those of the body of the
/// canvas route that answers a gate, and `defer`. An entry that the rules of the route would refuse, a key of a session
/// among them, is kept as [`GateEntry::Refused`] and blocks its stage when it asks, so a test can script a bad answer.
fn parse_gate_entry(value: &Json) -> Option<GateEntry> {
    let Json::Object(map) = value else {
        return None;
    };
    const GATE_KEYS: [&str; 4] = ["defer", "decision", "note", "answers"];
    if !map.keys().any(|k| GATE_KEYS.contains(&k.as_str())) {
        return None;
    }
    // Any other key is one that the route refuses in a body.
    if map.keys().any(|k| !GATE_KEYS.contains(&k.as_str())) {
        return Some(GateEntry::Refused);
    }
    if map.contains_key("defer") {
        let alone = map.len() == 1 && value.get("defer") == Some(&Json::Bool(true));
        return Some(if alone {
            GateEntry::Defer
        } else {
            GateEntry::Refused
        });
    }
    if let Some(answers) = value.get("answers") {
        // The body of a `human_input` gate has `answers` and nothing else, and a text for each question.
        let texts = match answers {
            Json::Object(texts) if map.len() == 1 => texts
                .iter()
                .map(|(name, text)| text.as_str().map(|text| (name.clone(), text.to_string())))
                .collect::<Option<BTreeMap<_, _>>>(),
            _ => None,
        };
        return Some(texts.map_or(GateEntry::Refused, |answers| GateEntry::Input { answers }));
    }
    let decision = value.get("decision").and_then(Json::as_str);
    let note = match value.get("note") {
        None => Some(None),
        Some(text) => text.as_str().map(|text| Some(text.to_string())),
    };
    Some(match (decision, note) {
        (Some(decision), Some(note)) => GateEntry::Review {
            decision: decision.to_string(),
            note,
        },
        _ => GateEntry::Refused,
    })
}

/// The answers of a script to the gates of a run. A deferred gate is left to a person: a source with no person to ask
/// blocks it like a gate with no usable entry.
#[derive(Debug, Clone, Default)]
pub struct ScriptAnswers {
    /// The bodies of each gate in pass order.
    gates: BTreeMap<String, Vec<GateEntry>>,
}

impl ScriptAnswers {
    pub fn new(script: &Script) -> ScriptAnswers {
        let mut gates = BTreeMap::new();
        for (name, first) in &script.gates {
            let mut bodies = vec![first.clone()];
            bodies.extend(script.later_gates.get(name).cloned().unwrap_or_default());
            gates.insert(name.clone(), bodies);
        }
        ScriptAnswers { gates }
    }

    /// The body for the pass of a gate: the first on the first pass, and the last again after the list ends.
    fn body(&self, stage: &str, iteration: u32) -> Option<&GateEntry> {
        let bodies = self.gates.get(stage)?;
        let pass = usize::try_from(iteration.max(1) - 1).unwrap_or(usize::MAX);
        bodies.get(pass.min(bodies.len() - 1))
    }

    /// Whether the entry for this pass hands the gate to a person.
    pub fn defers(&self, stage: &str, iteration: u32) -> bool {
        matches!(self.body(stage, iteration), Some(GateEntry::Defer))
    }
}

impl GateAnswers for ScriptAnswers {
    // A `defer` entry is blocked here as one with nobody to ask. The terminal and the canvas route give it a person.
    fn open(&mut self, ask: &GateAsk<'_>) -> GateOpen {
        // The checks of the body of the route are the runner's: a refused answer is not usable there.
        match (ask.gate.kind, self.body(ask.stage, ask.iteration)) {
            (GateKind::Review, Some(GateEntry::Review { decision, note })) => {
                match decision.as_str() {
                    "approve" | "reject" => GateOpen::Answered(GateAnswer::Review {
                        approve: decision == "approve",
                        note: note.clone(),
                    }),
                    _ => GateOpen::Unusable,
                }
            }
            (GateKind::Input, Some(GateEntry::Input { answers })) => {
                GateOpen::Answered(GateAnswer::Input {
                    answers: answers.clone(),
                })
            }
            // A deferred entry, a refused one, one of the other kind, and none at all have no usable answer.
            _ => GateOpen::Unusable,
        }
    }

    fn poll(&mut self, _: &GateAsk<'_>) -> GatePoll {
        GatePoll::Closed
    }
}

fn parse_entry(value: &Json) -> Result<Entry, String> {
    let Json::Object(map) = value else {
        return Err("must be an object".to_string());
    };
    let known = [
        "reply",
        "exit_status",
        "stderr",
        "duration_ms",
        "wait_for",
        "console",
        "writes",
    ];
    if let Some(key) = map.keys().find(|k| !known.contains(&k.as_str())) {
        return Err(format!("has an unknown key `{key}`"));
    }
    let reply = value
        .get("reply")
        .and_then(Json::as_str)
        .ok_or("needs `reply`, a string")?
        .to_string();
    let exit_status = match value.get("exit_status") {
        None => 0,
        Some(status) => status
            .as_u64()
            .filter(|n| *n <= 255)
            .ok_or("has an `exit_status` that is not a number from 0 to 255")?
            as i32,
    };
    let stderr = match value.get("stderr") {
        None => String::new(),
        Some(text) => text
            .as_str()
            .ok_or("has a `stderr` that is not a string")?
            .to_string(),
    };
    let duration_ms = match value.get("duration_ms") {
        None => 0,
        Some(ms) => ms
            .as_u64()
            .ok_or("has a `duration_ms` that is not a whole number")?,
    };
    let wait_for = match value.get("wait_for") {
        None => None,
        Some(path) => Some(PathBuf::from(
            path.as_str()
                .ok_or("has a `wait_for` that is not a string")?,
        )),
    };
    let console = match value.get("console") {
        None => None,
        Some(lines) => Some(
            lines
                .as_array()
                .and_then(|items| {
                    items
                        .iter()
                        .map(|item| item.as_str().map(str::to_string))
                        .collect::<Option<Vec<_>>>()
                })
                .ok_or("has a `console` that is not a list of strings")?,
        ),
    };
    let writes = match value.get("writes") {
        None => Vec::new(),
        Some(list) => parse_writes(list)?,
    };
    Ok(Entry {
        reply,
        exit_status,
        stderr,
        duration_ms,
        wait_for,
        console,
        writes,
    })
}

fn parse_writes(list: &Json) -> Result<Vec<FileWrite>, String> {
    let items = list.as_array().ok_or("has `writes` that is not a list")?;
    items
        .iter()
        .map(|item| {
            let Json::Object(map) = item else {
                return Err("has a `writes` item that is not an object".to_string());
            };
            if let Some(key) = map
                .keys()
                .find(|k| !["path", "content", "mtime_secs"].contains(&k.as_str()))
            {
                return Err(format!("has a `writes` item with an unknown key `{key}`"));
            }
            let path = item
                .get("path")
                .and_then(Json::as_str)
                .ok_or("has a `writes` item with no `path`, a string")?;
            if path_problem(path).is_some() {
                return Err("has a `writes` path that is not a path inside the project".to_string());
            }
            let content = item
                .get("content")
                .and_then(Json::as_str)
                .ok_or("has a `writes` item with no `content`, a string")?;
            let mtime_secs = match item.get("mtime_secs") {
                None => None,
                Some(secs) => Some(secs.as_u64().ok_or(
                    "has a `writes` item with an `mtime_secs` that is not a whole number",
                )?),
            };
            Ok(FileWrite {
                path: path.to_string(),
                content: content.to_string(),
                mtime_secs,
            })
        })
        .collect()
}

/// Writes the files of a session under `root`. A link anywhere on a path, a file where a folder should be, and a folder
/// where a file should be, all fail it.
fn apply_writes(root: &Path, writes: &[FileWrite]) -> Result<(), String> {
    for write in writes {
        let mut current = root.to_path_buf();
        let parts: Vec<&str> = write.path.split('/').collect();
        for (index, part) in parts.iter().enumerate() {
            current.push(part);
            let last = index + 1 == parts.len();
            match std::fs::symlink_metadata(&current) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    return Err(format!("`{}` has a link on its path", write.path));
                }
                Ok(meta) if last && !meta.is_file() => {
                    return Err(format!("`{}` is not a regular file", write.path));
                }
                Ok(meta) if !last && !meta.is_dir() => {
                    return Err(format!(
                        "`{}` has a file where a folder should be",
                        write.path
                    ));
                }
                Ok(_) => {}
                Err(_) if last => {}
                Err(_) => std::fs::create_dir(&current).map_err(|e| e.to_string())?,
            }
        }
        std::fs::write(&current, &write.content).map_err(|e| e.to_string())?;
        if let Some(secs) = write.mtime_secs {
            let time = UNIX_EPOCH + Duration::from_secs(secs);
            std::fs::File::options()
                .write(true)
                .open(&current)
                .and_then(|file| file.set_modified(time))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// The fake harness. It shares the [`SimulatedClock`] with the runner.
#[derive(Debug)]
pub struct FakeHarness {
    script: Script,
    clock: Rc<SimulatedClock>,
    console: Option<ConsoleTaps>,
    root: Option<PathBuf>,
    stop: Option<StopCheck>,
    stop_poll: Duration,
    /// Set by a signal. A session that has not started does not start, and one that waits ends as `Interrupted`.
    interrupt: Option<Arc<AtomicBool>>,
    /// How many sessions of each stage have started, by stage name.
    started: BTreeMap<String, usize>,
}

impl FakeHarness {
    pub fn new(script: Script, clock: Rc<SimulatedClock>) -> FakeHarness {
        FakeHarness {
            script,
            clock,
            console: None,
            root: None,
            stop: None,
            stop_poll: STOP_POLL,
            interrupt: None,
            started: BTreeMap::new(),
        }
    }

    /// The entry for the next session of `stage`: the first, then each later one in turn, then the last again.
    fn next_entry(&mut self, stage: &str) -> Option<Entry> {
        let count = self.started.entry(stage.to_string()).or_default();
        let nth = *count;
        *count += 1;
        let first = self.script.stages.get(stage)?;
        if nth == 0 {
            return Some(first.clone());
        }
        match self.script.later.get(stage) {
            Some(later) => later.get(nth - 1).or(later.last()).cloned(),
            None => Some(first.clone()),
        }
    }

    /// The harness ends a session with `Stopped` once `check` says a stop was requested, before it starts or while it
    /// waits on a `wait_for` path.
    pub fn with_stop_check(mut self, check: StopCheck) -> FakeHarness {
        self.stop = Some(check);
        self
    }

    /// The harness ends a session with `Interrupted` once `flag` is set, before it starts or while it waits. A run that
    /// handles signals itself (one that asks at a terminal) gives it the flag the handler sets.
    pub fn with_interrupt(mut self, flag: Arc<AtomicBool>) -> FakeHarness {
        self.interrupt = Some(flag);
        self
    }

    /// Looks for a stop request every `poll` while a session waits. A test uses a short one.
    pub fn with_stop_poll(mut self, poll: Duration) -> FakeHarness {
        self.stop_poll = poll;
        self
    }

    /// The harness gives the lines of each session to the tap that `console` makes for the stage.
    pub fn with_console(mut self, console: Option<ConsoleTaps>) -> FakeHarness {
        self.console = console;
        self
    }

    /// The project root that a script's `writes` are made under. A session with `writes` and no root could not start.
    pub fn with_root(mut self, root: impl Into<PathBuf>) -> FakeHarness {
        self.root = Some(root.into());
        self
    }

    fn interrupted(&self) -> bool {
        self.interrupt
            .as_deref()
            .is_some_and(|flag| flag.load(Ordering::SeqCst))
    }

    /// Prints the lines of a session to its tap, and closes the tap.
    fn print(&self, stage: &str, entry: &Entry) {
        let Some(taps) = &self.console else {
            return;
        };
        let tap = taps.tap(stage);
        match &entry.console {
            Some(lines) => lines.iter().for_each(|line| tap.line(line)),
            None => {
                tap.line(&format!("Working on the {stage} stage."));
                tap.line(&format!("Writing the result of the {stage} stage."));
            }
        }
        tap.close();
    }
}

impl Harness for FakeHarness {
    fn run_session(&mut self, session: &Session) -> SessionOutcome {
        let Some(entry) = self.next_entry(session.stage) else {
            return ended(SessionEnd::NotStarted);
        };
        let entry = &entry;
        if self.interrupted() {
            return ended(SessionEnd::Interrupted);
        }
        if self.stop.as_ref().is_some_and(StopCheck::look) {
            return ended(SessionEnd::Stopped);
        }
        if let Some(path) = &entry.wait_for {
            let stop = self.stop.as_ref().map(|check| (check, self.stop_poll));
            let interrupt = self.interrupt.as_deref();
            match wait_for(path, session.time_limit_ms, stop, interrupt, self.stop_poll) {
                Waited::Read => {}
                Waited::Interrupted => {
                    return ended(SessionEnd::Interrupted);
                }
                Waited::Stopped => {
                    return ended(SessionEnd::Stopped);
                }
                Waited::Failed => {
                    return ended(SessionEnd::NotStarted);
                }
                Waited::OutOfTime => {
                    self.clock.advance(session.time_limit_ms);
                    return ended(SessionEnd::TimedOut);
                }
            }
        }
        self.print(session.stage, entry);
        if entry.duration_ms > session.time_limit_ms {
            self.clock.advance(session.time_limit_ms);
            return ended(SessionEnd::TimedOut);
        }
        if !entry.writes.is_empty() {
            let written = self
                .root
                .as_deref()
                .ok_or_else(|| {
                    "the script writes files and the harness has no project root".to_string()
                })
                .and_then(|root| apply_writes(root, &entry.writes));
            if written.is_err() {
                return ended(SessionEnd::NotStarted);
            }
        }
        self.clock.advance(entry.duration_ms);
        SessionOutcome {
            end: SessionEnd::Exited(entry.exit_status),
            final_message: entry.reply.clone(),
            errors_tail: entry.stderr.clone(),
            notes: Vec::new(),
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: Vec::new(),
        }
    }
}

/// An outcome with no message, tail or note.
fn ended(end: SessionEnd) -> SessionOutcome {
    SessionOutcome {
        end,
        final_message: String::new(),
        errors_tail: String::new(),
        notes: Vec::new(),
        stream: Vec::new(),
        final_cut: false,
        errors_cut: false,
        turn_outputs: Vec::new(),
    }
}

/// How a wait on a `wait_for` path ended.
enum Waited {
    Read,
    Failed,
    OutOfTime,
    Stopped,
    Interrupted,
}

/// Reads `path` to its end, for at most `limit_ms` of real time. The read runs on its own thread, because opening a
/// pipe blocks until a writer opens it. A thread still reading at the limit or at a stop is left behind and ends with
/// the process. With a stop check, the wait comes back every `poll` to look at it.
fn wait_for(
    path: &Path,
    limit_ms: u64,
    stop: Option<(&StopCheck, Duration)>,
    interrupt: Option<&AtomicBool>,
    poll: Duration,
) -> Waited {
    let (sender, receiver) = mpsc::channel();
    let path = path.to_path_buf();
    let spawned = std::thread::Builder::new()
        .name("fake-wait-for".to_string())
        .spawn(move || {
            let read = std::fs::File::open(&path)
                .and_then(|mut file| std::io::copy(&mut file, &mut std::io::sink()));
            let _ = sender.send(read.is_ok());
        });
    if spawned.is_err() {
        return Waited::Failed;
    }
    let deadline = Instant::now() + Duration::from_millis(limit_ms);
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let slice = if stop.is_some() || interrupt.is_some() {
            poll.min(left)
        } else {
            left
        };
        match receiver.recv_timeout(slice) {
            Ok(true) => return Waited::Read,
            Ok(false) | Err(RecvTimeoutError::Disconnected) => return Waited::Failed,
            Err(RecvTimeoutError::Timeout) => {
                if interrupt.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
                    return Waited::Interrupted;
                }
                if stop.is_some_and(|(check, _)| check.look()) {
                    return Waited::Stopped;
                }
                if Instant::now() >= deadline {
                    return Waited::OutOfTime;
                }
            }
        }
    }
}
